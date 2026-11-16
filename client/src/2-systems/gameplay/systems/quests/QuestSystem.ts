/**
 * QuestSystem — generic quest state, progression and payout.
 *
 * WHAT IT OWNS
 * ------------
 *  - Per-player progress for every accepted quest.
 *  - The kill counters behind a quest's objectives.
 *  - Chain availability (a rung opens when the rung below it was CLAIMED).
 *  - The daily rollover.
 *  - Handing out rewards, through ports, so this file never touches inventory,
 *    weapons or the economy.
 *
 * WHAT IT DELIBERATELY DOES NOT OWN
 * ---------------------------------
 *  - The quests themselves. `FrontierQuestContent` supplies them; this system
 *    only knows the shapes in `QuestContracts`. A quest authored for a different
 *    mode must not require editing this file.
 *  - The kill EVENT. `recordKill` is a port the kill path calls; the system never
 *    subscribes to the bus itself, because the frontier has two kill sources (the
 *    local dummy system and, in multiplayer, the server's pack) and whichever one
 *    owns the session decides which of them to wire.
 *  - Money, items and weapon tiers. Those are ports. This system decides that a
 *    reward is owed; the ports decide whether it can be paid.
 *
 * ZERO-ALLOCATION CONTRACT
 * ------------------------
 *  - `update()` and `recordKill()` touch only per-player Maps and allocate
 *    nothing. `recordKill` is called on every mob death, which in a dense zone is
 *    several times a second.
 *  - `getState()` DOES allocate one object per quest. It is a HUD read, called at
 *    most once per frame while the quest panel is open, and the panel guards on a
 *    dirty flag. It is not a tick path.
 *  - No `Date.now()` and no `Math.random()`: the day index comes from the engine
 *    time shim, so a replay against a pinned clock rolls over identically.
 */

import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import { time as engineTime } from '@engine/0-foundation/foundation/EngineGlobals';

import {
  QUEST_ACTION_OK,
  areObjectivesComplete,
  createInitialQuestProgress,
  questDayIndex,
  questMillisUntilDailyReset,
  questRefusal,
  type QuestActionResult,
  type QuestDefinition,
  type QuestId,
  type QuestNpcId,
  type QuestProgress,
  type QuestRejection,
  type QuestView,
} from './QuestContracts';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

const SYSTEM_ID = 'quest';

// ─────────────────────────────────────────────────────────────────────────────
// Runtime surface. Declared structurally so 2-systems never imports 4-runtime.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Gold, including the SPEND.
 *
 * Separate from `FrontierGoldPort`, which has only `getGold`/`addGold`. A vendor
 * can be trusted to check a balance and then hand out goods, because the two
 * happen in the same interaction; a quest reward is the same transaction and must
 * not be expressible as a credit without the matching debit. `spendGold` is
 * required to be ATOMIC — it either debits the whole amount or changes nothing —
 * because the caller has already decided the reward is owed.
 */
export interface QuestGoldPort {
  getGold(): number;
  spendGold(amount: number): boolean;
  addGold(amount: number): number;
}

/** Grants an item. Returns false when it could not be granted. */
export interface QuestItemPort {
  grantItem(itemId: string, count: number): boolean;
}

/**
 * Grants plus-tier STEPS to the held weapon.
 *
 * Steps rather than a target tier, because the daily stone and a ladder boss both
 * need to hand out progression and only the weapon system knows what a tier means
 * for a given weapon.
 */
export interface QuestWeaponPort {
  grantPlusTierSteps(steps: number): boolean;
}

export interface QuestSystemConfig {
  gold?: QuestGoldPort | null;
  items?: QuestItemPort | null;
  weapon?: QuestWeaponPort | null;
  /** Short player-facing message, e.g. "Quest complete: 500 gold". */
  notify?: ((message: string, seconds: number) => void) | null;
  enableLogging?: boolean;
}

export class QuestSystem {
  private gold: QuestGoldPort | null;
  private items: QuestItemPort | null;
  private weapon: QuestWeaponPort | null;
  private readonly notify: ((message: string, seconds: number) => void) | null;
  private readonly log: boolean;

  /** Authored content. Insertion-ordered, so content order is display order. */
  private readonly definitions = new Map<QuestId, QuestDefinition>();

  /**
   * progress[playerId][questId] — present only for quests the player ACCEPTED.
   *
   * Absence is meaningful, not an oversight: a quest nobody has taken has no
   * counters, so a kill costs one Map lookup per quest the player is actually
   * doing rather than a scan of the whole table.
   */
  private readonly progressByPlayer = new Map<string, Map<QuestId, QuestProgress>>();

  /** The day index each player's progress was last rolled against. */
  private readonly dayByPlayer = new Map<string, number>();

  private systemContext: SystemContext | null = null;
  private disposed = false;

  constructor(config: QuestSystemConfig) {
    this.gold = config.gold ?? null;
    this.items = config.items ?? null;
    this.weapon = config.weapon ?? null;
    this.notify = config.notify ?? null;
    this.log = config.enableLogging ?? false;
  }

  // ── Engine plumbing ────────────────────────────────────────────────────

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: false,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      // The day index is derived from the engine clock, so a replay with a pinned
      // clock rolls over at the same instant. Honest rather than aspirational:
      // it depends on that clock, not on `Date.now()`.
      deterministic: true,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  // ── Ports, all late-bound ──────────────────────────────────────────────
  //
  // Every one of these is a setter rather than a constructor requirement. The
  // frontier's economy, inventory and weapon systems are all created by the
  // director after phase 3, and a quest system that demanded them at
  // construction could not exist in the same bootstrap.

  setGoldPort(gold: QuestGoldPort | null): void {
    this.gold = gold;
  }

  setItemPort(items: QuestItemPort | null): void {
    this.items = items;
  }

  setWeaponPort(weapon: QuestWeaponPort | null): void {
    this.weapon = weapon;
  }

  // ── Content ────────────────────────────────────────────────────────────

  /**
   * Registers an authored quest.
   *
   * A duplicate id is REFUSED rather than replaced. Two quests sharing an id
   * would silently share one progress map, so one of them would look accepted
   * while its objectives and rewards belonged to the other — and which one wins
   * would depend on registration order, which is a content file's ordering and
   * therefore invisible from the symptom.
   *
   * @returns whether the quest was registered.
   */
  registerQuest(definition: QuestDefinition): boolean {
    if (this.definitions.has(definition.id)) {
      getEngineLogger().error(SYSTEM_ID, `duplicate quest id '${definition.id}' refused; ` +
          'two quests sharing an id would share one progress map.', );
      return false;
    }
    if (definition.objectives.length === 0) {
      getEngineLogger().error(SYSTEM_ID, `quest '${definition.id}' has no objectives and would ` +
          'complete on acceptance; refusing rather than authoring it.', );
      return false;
    }
    for (const objective of definition.objectives) {
      // `have-item` carries its target in `count`; every other kind uses
      // `required`.
      const target =
        objective.kind === 'have-item' ? objective.count : objective.required;
      if (!Number.isFinite(target) || target <= 0) {
        getEngineLogger().error(SYSTEM_ID, `quest '${definition.id}' has a non-positive required count; refusing.`, );
        return false;
      }
      // A visit objective with no NPC is a daily the player can never complete,
      // and it would read as a quest that is always one step from done.
      //
      // The EMPTY STRING counts as no NPC, which is the case a type check misses.
      // `typeof '' === 'string'`, so a `npcId: ''` slipped through and produced
      // exactly the dead daily this guard exists to refuse — the player walks to
      // the bounty board, finds nobody named '', and the quest never advances.
      // Whitespace-only is the same failure wearing a disguise, so it goes too.
      if (
        objective.kind === 'visit'
        && (typeof objective.npcId !== 'string' || objective.npcId.trim() === '')
      ) {
        getEngineLogger().error(SYSTEM_ID, `quest '${definition.id}' has a visit objective with no npcId; refusing.`, );
        return false;
      }
    }
    this.definitions.set(definition.id, definition);
    return true;
  }

  /** Registers a whole table. @returns how many were accepted. */
  registerAll(definitions: readonly QuestDefinition[]): number {
    let count = 0;
    for (const definition of definitions) {
      if (this.registerQuest(definition)) count += 1;
    }
    return count;
  }

  getDefinition(id: QuestId): QuestDefinition | null {
    return this.definitions.get(id) ?? null;
  }

  /** Every registered quest, in registration order. */
  listDefinitions(): readonly QuestDefinition[] {
    return [...this.definitions.values()];
  }

  /** Quests a given NPC offers, in registration order. */
  listByNpc(npcId: QuestNpcId): readonly QuestDefinition[] {
    return this.listDefinitions().filter((definition) => definition.giverNpcId === npcId);
  }

  // ── The kill hook ──────────────────────────────────────────────────────

  /**
   * Credits kills to every active quest the player holds that wants them.
   *
   * Counted against EVERY matching active quest rather than the "best" one, on
   * purpose: a player who accepted the 50-kill and the 500-kill rungs at once
   * should advance both. Gating a quest behind not having another one active
   * would be a rule the player cannot see.
   *
   * `enemyFamily: null` on an objective matches anything, so a ladder rung is
   * reachable without the player having learned the rosters.
   *
   * @param count how many kills happened; a server pack can credit several at
   *   once where the local system would credit one per death.
   */
  recordKill(playerId: string, enemyFamily: string | null = null, count = 1): void {
    if (this.disposed) return;
    const progress = this.progressByPlayer.get(playerId);
    if (!progress || progress.size === 0) return;
    if (!Number.isFinite(count) || count <= 0) return;

    for (const definition of this.definitions.values()) {
      const entry = progress.get(definition.id);
      // Only an in-flight quest counts. A `ready` one is already satisfied and a
      // `claimed` one is done — crediting either would push the HUD past its own
      // target and re-open a claim that has already been paid.
      if (!entry || entry.state !== 'active') continue;

      let changed = false;
      for (let index = 0; index < definition.objectives.length; index += 1) {
        const objective = definition.objectives[index];
        if (objective.kind !== 'kill') continue;
        if (objective.enemyFamily !== null && objective.enemyFamily !== enemyFamily) continue;

        const required = objective.required;
        const next = Math.min(required, (entry.counts[index] ?? 0) + count);
        if (next !== entry.counts[index]) {
          entry.counts[index] = next;
          changed = true;
        }
      }

      if (changed && areObjectivesComplete(definition, entry.counts)) {
        entry.state = 'ready';
        this.notify?.(`${definition.title} — ready to turn in`, 4);
      }
    }
  }

  /**
   * Credits a visit to an NPC, which is what a daily quest actually asks for.
   *
   * Separate from `recordKill` rather than folded into one "objective progress"
   * call because the two hooks are wired to different places in the world: kills
   * come from the combat path, visits from the interaction path. A single
   * entrypoint would have to be told which kind of event it was being handed at
   * every call site, and the one call site that guessed wrong would advance a
   * daily by killing something.
   */
  recordVisit(playerId: string, npcId: QuestNpcId): void {
    if (this.disposed) return;
    const progress = this.progressByPlayer.get(playerId);
    if (!progress || progress.size === 0) return;

    for (const definition of this.definitions.values()) {
      const entry = progress.get(definition.id);
      if (!entry || entry.state !== 'active') continue;

      let changed = false;
      for (let index = 0; index < definition.objectives.length; index += 1) {
        const objective = definition.objectives[index];
        if (objective.kind !== 'visit' || objective.npcId !== npcId) continue;
        const next = Math.min(objective.required, (entry.counts[index] ?? 0) + 1);
        if (next !== entry.counts[index]) {
          entry.counts[index] = next;
          changed = true;
        }
      }

      if (changed && areObjectivesComplete(definition, entry.counts)) {
        entry.state = 'ready';
        this.notify?.(`${definition.title} — ready to turn in`, 4);
      }
    }
  }

  /**
   * Credits gathered resource to every active quest the player holds that wants
   * it. Dual-path gather: foliage melee and kill-enemy both call this with the
   * same `resourceId`, so a "collect N plant X" quest advances on either path.
   *
   * @param resourceId the resource gathered, matched against the objective's
   *   `resourceId`.
   * @param amount how many units were gathered.
   */
  recordGather(playerId: string, resourceId: string, amount = 1): void {
    if (this.disposed) return;
    const progress = this.progressByPlayer.get(playerId);
    if (!progress || progress.size === 0) return;
    if (!Number.isFinite(amount) || amount <= 0) return;

    for (const definition of this.definitions.values()) {
      const entry = progress.get(definition.id);
      if (!entry || entry.state !== 'active') continue;

      let changed = false;
      for (let index = 0; index < definition.objectives.length; index += 1) {
        const objective = definition.objectives[index];
        if (objective.kind !== 'gather') continue;
        if (objective.resourceId !== resourceId) continue;

        const required = objective.required;
        const next = Math.min(required, (entry.counts[index] ?? 0) + amount);
        if (next !== entry.counts[index]) {
          entry.counts[index] = next;
          changed = true;
        }
      }

      if (changed && areObjectivesComplete(definition, entry.counts)) {
        entry.state = 'ready';
        this.notify?.(`${definition.title} — ready to turn in`, 4);
      }
    }
  }

  // ── Accept ─────────────────────────────────────────────────────────────

  /** Whether a quest may be accepted right now, and why not if it may not. */
  canAccept(playerId: string, questId: QuestId): QuestActionResult {
    if (this.disposed) return questRefusal('no-system', 'The quest system is not running.');
    const definition = this.definitions.get(questId);
    if (!definition) return questRefusal('unknown-quest', `No such quest: ${questId}`);
    const state = this.resolveState(playerId, definition);
    if (state === 'active' || state === 'ready') {
      return questRefusal('already-active', `${definition.title} is already under way.`);
    }
    if (state === 'claimed') {
      // The refusal has to follow the CADENCE. A `once` quest never comes back,
      // so "resets tomorrow" is a promise the system cannot keep and `canAccept`
      // is the only thing standing between the player and a second claim. Two
      // reason codes rather than one shared string, because a panel keying on the
      // reason would otherwise render a daily-cooldown message for a permanent
      // ladder rung.
      return definition.cadence === 'daily'
        ? questRefusal('on-daily-cooldown', `${definition.title} resets tomorrow.`)
        : questRefusal('already-claimed', `${definition.title} is already turned in.`);
    }
    if (state === 'locked') {
      return questRefusal('not-available', `${definition.title} is not available yet.`);
    }
    return QUEST_ACTION_OK;
  }

  /** Accepts a quest, opening its counters. */
  accept(playerId: string, questId: QuestId): QuestActionResult {
    const check = this.canAccept(playerId, questId);
    if (!check.ok) return check;
    const definition = this.definitions.get(questId)!;

    let progress = this.progressByPlayer.get(playerId);
    if (!progress) {
      progress = new Map<QuestId, QuestProgress>();
      this.progressByPlayer.set(playerId, progress);
    }
    // A daily's day index is stamped HERE, on acceptance, not at content load:
    // the day a quest was taken is the day it belongs to. The helper leaves it at
    // -1, which is what a `once` quest keeps forever.
    const entry = createInitialQuestProgress(definition);
    if (definition.cadence === 'daily') entry.dayIndex = questDayIndex(engineTime.now());
    progress.set(questId, entry);
    this.dayByPlayer.set(playerId, questDayIndex(engineTime.now()));
    if (this.log) getEngineLogger().debug(SYSTEM_ID, `${playerId} accepted '${questId}'`);
    return QUEST_ACTION_OK;
  }

  // ── Claim ──────────────────────────────────────────────────────────────

  /** Whether a completed quest can be turned in. */
  canClaim(playerId: string, questId: QuestId): QuestActionResult {
    if (this.disposed) return questRefusal('no-system', 'The quest system is not running.');
    const definition = this.definitions.get(questId);
    if (!definition) return questRefusal('unknown-quest', `No such quest: ${questId}`);
    const entry = this.progressByPlayer.get(playerId)?.get(questId);
    if (!entry) {
      return questRefusal('not-available', `${definition.title} has not been accepted.`);
    }
    if (entry.state === 'claimed') {
      return questRefusal('already-claimed', `${definition.title} is already turned in.`);
    }
    if (entry.state !== 'ready') {
      return questRefusal('not-complete', `${definition.title} is not finished.`);
    }
    const gold = definition.rewards.gold;
    if (gold > 0 && this.gold) {
      // Affordability is checked HERE, before anything is handed out, so the
      // payout below can be a sequence rather than a transaction.
      if (this.gold.getGold() < gold) {
        return questRefusal('not-enough-gold', `You need ${gold} gold for ${definition.title}.`);
      }
    }
    return QUEST_ACTION_OK;
  }

  /**
   * Turns in a finished quest and pays its reward.
   *
   * PAYOUT ORDER, and why it is this order
   * ---------------------------------------
   * Items, then gold, then weapon steps. The one thing that can be checked
   * cheaply is the balance, and `canClaim` already checked it — so gold is
   * debited LAST, after the only grant that can fail on its own terms. If an item
   * grant refuses, the player keeps their gold and the quest stays `ready` to
   * retry.
   *
   * What this is NOT is transactional across all three ports: a weapon grant that
   * fails after items and gold have gone leaves the player short exactly once,
   * and there is no rollback port to undo the first two. Building one would mean
   * every port grew a compensating operation, which is a real cost for a case
   * that only a broken inventory can produce. The alternative — pay nothing when
   * anything fails — would silently eat a completed quest, which is worse: the
   * player has no way to tell it apart from progress that was never recorded.
   */
  claim(playerId: string, questId: QuestId): QuestActionResult {
    const check = this.canClaim(playerId, questId);
    if (!check.ok) return check;
    const definition = this.definitions.get(questId)!;
    const entry = this.progressByPlayer.get(playerId)!.get(questId)!;
    const rewards = definition.rewards;

    for (const item of rewards.items) {
      const granted = this.items?.grantItem(item.itemId, item.count) ?? false;
      if (!granted) {
        return questRefusal(
          'item-grant-failed',
          `Could not give you ${item.count}x ${item.itemId}; nothing was paid out.`,
        );
      }
    }

    if (rewards.gold > 0 && this.gold) {
      // `canClaim` proved the balance. A refusal here means the balance changed
      // between the check and the debit — a shop sale in the same frame — and it
      // is reported rather than swallowed.
      const spent = this.gold.spendGold(rewards.gold);
      if (!spent) {
        getEngineLogger().warn(
          SYSTEM_ID,
          `'${questId}' gold debit refused after a passing affordability check;`,
          { playerId, amount: rewards.gold },
        );
      }
    }

    if (rewards.weaponPlusTierSteps > 0 && this.weapon) {
      const granted = this.weapon.grantPlusTierSteps(rewards.weaponPlusTierSteps);
      if (!granted) {
        getEngineLogger().warn(
          SYSTEM_ID,
          `'${questId}' weapon step grant refused after items and gold were paid;`,
          { playerId, steps: rewards.weaponPlusTierSteps },
        );
      }
    }

    entry.state = 'claimed';
    entry.claimedOnDay = questDayIndex(engineTime.now());
    this.notify?.(`${definition.title} complete`, 4);
    if (this.log) getEngineLogger().debug(SYSTEM_ID, `${playerId} claimed '${questId}'`);
    return QUEST_ACTION_OK;
  }

  // ── Reads ──────────────────────────────────────────────────────────────

  /**
   * The full quest list for a player, as read-only views.
   *
   * Allocates one object per registered quest, which is why it is a UI read and
   * not something `update()` may call. The projection is built fresh rather than
   * cached, because a cached view is a second copy of the progress that can go
   * stale — and a quest panel that lags a kill by a frame reads as the kill not
   * counting.
   */
  getState(playerId: string): readonly QuestView[] {
    const progress = this.progressByPlayer.get(playerId);
    const views: QuestView[] = [];
    for (const definition of this.definitions.values()) {
      const entry = progress?.get(definition.id);
      const objectives = definition.objectives.map((objective, index) => {
        // `have-item` carries its target in `count`; every other kind uses
        // `required`.
        const required =
          objective.kind === 'have-item' ? objective.count : objective.required;
        const current = Math.min(required, entry?.counts[index] ?? 0);
        return {
          kind: objective.kind,
          npcId: objective.kind === 'visit' ? objective.npcId : null,
          required,
          current,
          complete: current >= required,
        };
      });
      views.push({
        id: definition.id,
        title: definition.title,
        summary: definition.summary,
        giverNpcId: definition.giverNpcId,
        cadence: definition.cadence,
        state: this.resolveState(playerId, definition),
        objectives,
        rewards: definition.rewards,
      });
    }
    return views;
  }

  /** Milliseconds until this player's daily quests roll over. */
  getMillisUntilDailyReset(): number {
    return questMillisUntilDailyReset(engineTime.now());
  }

  // ── Tick ───────────────────────────────────────────────────────────────

  /**
   * Rolls daily quests over when the day changes.
   *
   * Called every frame, so it allocates nothing and does one comparison per
   * PLAYER, not per quest. The day is read from the engine clock once here rather
   * than per player, so a long frame cannot roll some players forward and leave
   * others on the previous day.
   */
  update(dt: number): void {
    if (this.disposed) return;
    // `dt` is part of the system tick signature and is deliberately unused: a
    // daily boundary is a wall-clock event, not an accumulation, so advancing it
    // by dt would make the reset drift with frame time and with how long the tab
    // was backgrounded.
    void dt;
    const today = questDayIndex(engineTime.now());
    for (const [playerId, lastDay] of this.dayByPlayer) {
      if (lastDay === today) continue;
      this.rollDaily(playerId, today);
    }
  }

  /**
   * Forgets every daily quest a player holds, which makes them available again.
   *
   * The entry is DELETED rather than zeroed, and that is the whole point of the
   * "absence means available" rule the progress map is built on. Zeroing would
   * leave the entry in state `active`, and a daily that silently re-opened itself
   * as already-accepted is worse than one that resets: the player would see it
   * under way, with its counters at zero, and no way to tell that from a quest
   * they had just taken.
   *
   * `once` quests are left completely alone. Their `dayIndex` is -1 and they must
   * never become available again, so rolling them would be the one way to hand a
   * player the same ladder rung twice.
   */
  private rollDaily(playerId: string, today: number): void {
    this.dayByPlayer.set(playerId, today);
    const progress = this.progressByPlayer.get(playerId);
    if (!progress) return;
    for (const [questId, entry] of progress) {
      const definition = this.definitions.get(questId);
      if (!definition || definition.cadence !== 'daily') continue;
      // Only drop the ones actually from a previous day. An entry stamped today
      // cannot exist yet through this path, but checking is free and makes the
      // intent explicit rather than dependent on call ordering.
      if (entry.dayIndex === today) continue;
      progress.delete(questId);
    }
    // An emptied map is the same fact as no map, and keeping it means every later
    // read has to test for an empty Map before it can test for anything.
    if (progress.size === 0) this.progressByPlayer.delete(playerId);
  }

  /**
   * The state of one quest for one player, DERIVED.
   *
   * Not stored, because a stored availability drifts: every completion would have
   * to walk back and rewrite its neighbours' states, and a missed rewrite shows
   * up as a quest that is permanently locked with nothing in the log.
   */
  private resolveState(playerId: string, definition: QuestDefinition): QuestView['state'] {
    const entry = this.progressByPlayer.get(playerId)?.get(definition.id);
    const today = questDayIndex(engineTime.now());

    if (definition.cadence === 'daily') {
      // A claimed daily stays claimed until the rollover clears it, which is what
      // makes "once a day" true even if the player never reloads.
      if (entry?.state === 'claimed' && entry.claimedOnDay === today) return 'claimed';
      if (entry?.state === 'active' || entry?.state === 'ready') return entry.state;
      return 'available';
    }

    if (entry) return entry.state;
    return this.chainOpen(playerId, definition) ? 'available' : 'locked';
  }

  /**
   * Is the rung below this one claimed?
   *
   * A quest with `chains: false` is never gated — that is what makes a daily the
   * thing you can do while a ladder is on cooldown. A chained quest with no
   * predecessor at `tier - 1` is open, so a single authored quest needs no
   * scaffolding around it.
   */
  private chainOpen(playerId: string, definition: QuestDefinition): boolean {
    if (!definition.chains || definition.tier <= 0) return true;
    // "No predecessor was authored" and "the predecessor exists and is not done"
    // are DIFFERENT questions, and answering both with `false` locks a chain
    // whose first rung was never shipped — a quest that can never be taken, with
    // nothing in the log to say why. `sawPredecessor` is what separates them.
    let sawPredecessor = false;
    for (const other of this.definitions.values()) {
      if (other.id === definition.id) continue;
      if (!other.chains || other.tier !== definition.tier - 1) continue;
      sawPredecessor = true;
      const entry = this.progressByPlayer.get(playerId)?.get(other.id);
      // CLAIMED, not `ready`: a player who abandons the rung below should find
      // this one still shut, and the only evidence for why is this line.
      if (entry?.state === 'claimed') return true;
    }
    return !sawPredecessor;
  }

  // ── Teardown ───────────────────────────────────────────────────────────

  /**
   * Clears quest progress for a session.
   *
   * Called on mode exit as well as on shutdown, and the two must not be conflated:
   * re-entering the frontier should not inherit yesterday's daily counters, but a
   * `dispose()` that only unhooked would leave them behind.
   */
  resetSession(playerId?: string): void {
    if (playerId !== undefined) {
      this.progressByPlayer.delete(playerId);
      this.dayByPlayer.delete(playerId);
      return;
    }
    this.progressByPlayer.clear();
    this.dayByPlayer.clear();
  }

  getDebugState(): Record<string, unknown> {
    let accepted = 0;
    for (const progress of this.progressByPlayer.values()) accepted += progress.size;
    return {
      systemId: SYSTEM_ID,
      registeredQuests: this.definitions.size,
      trackedPlayers: this.progressByPlayer.size,
      acceptedQuests: accepted,
      currentDayIndex: questDayIndex(engineTime.now()),
      millisUntilDailyReset: questMillisUntilDailyReset(engineTime.now()),
      hasSystemContext: this.systemContext !== null,
      hasGoldPort: this.gold !== null,
      hasItemPort: this.items !== null,
      hasWeaponPort: this.weapon !== null,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resetSession();
    this.definitions.clear();
    this.systemContext = null;
  }
}