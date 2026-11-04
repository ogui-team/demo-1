/**
 * FrontierQuestRuntime — quest state, progression and payout. ONE implementation,
 * run by whoever owns the session.
 *
 * WHY THIS IS IN SHARED-CONTRACTS (moved 2026-10-02 from `server/src/actor/`)
 * ---------------------------------------------------------------------------
 * A runtime with all its world access behind injected ports and no engine import
 * is pure rules, and pure rules used by two authorities must be the SAME rules.
 * That is the third move in this area, after the quest shapes and the authored
 * content — and the reason for it is the same each time: a second copy of a
 * progression rule disagrees eventually, most visibly as two players in one
 * session seeing different quest logs.
 *
 * Two owners, one file:
 *
 *   MULTIPLAYER — the server owns it. Kills are credited from the authoritative
 *   pack death (`FrontierPackRuntime.damageMob`), gold and items come from the
 *   server inventory, and the client renders what this pushes.
 *
 *   SINGLEPLAYER — the client owns it, constructed locally with local ports
 *   (the economy service for gold, the inventory grid for items). This is the
 *   reason for the move: before it, singleplayer had NO quests at all, because the
 *   only authority was the server and the panel correctly said "not in a session".
 *   That was honest but it was a hole, and the fix was not a second state
 *   machine — it was letting the client BE an authority with the server's rules.
 *
 * WHICH IS THE POINT
 * ------------------
 * In a connected session the client must NOT construct one of these. Two runtimes
 * accepting kills for one player is exactly the divergence this work removed, and
 * the panel would then have two sources to reconcile. Singleplayer-only is a mode
 * fact, not a preference — the session's answer to "who owns the frontier" is the
 * same answer every other system asks.
 *
 * WHAT IT DELIBERATELY DOES NOT OWN
 * ---------------------------------
 *  - The quests themselves. `FRONTIER_QUESTS` in `frontier-quests.ts` supplies them.
 *  - Killing mobs. `recordKill` is a method the caller invokes; the runtime never
 *    reaches into a pack, a dummy system or an entity manager.
 *  - The clock. `now()` is a port, so a test can pin a day boundary without
 *    `Date.now()` and without the drift a real clock would introduce.
 *  - Any notion of a wire. It returns views and accepts intents; how they travel
 *    is the transport's business.
 */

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
  type QuestProgressRecord,
  type QuestNpcId,
  type QuestProgress,
  type QuestView,
} from './quest-contracts';

/** Everything this runtime needs from the world. Injected, never imported. */
export interface FrontierQuestRuntimePorts {
  /**
   * Wall-clock milliseconds, in the same units as `questDayIndex` expects.
   *
   * A port rather than `Date.now()` for the reason the quest contracts reject
   * calendar-midnight resets: the daily boundary has to be reproducible. A test
   * that cannot drive the clock can only assert the rollover by accident.
   */
  now: () => number;
  /** Can this player afford the price? False when unknown — fail closed. */
  canAfford: (playerId: string, amount: number) => boolean;
  /** Debit gold. False means nothing was removed; the caller must not pay out. */
  spendGold: (playerId: string, amount: number) => boolean;
  /** Grant a stackable item. False means the grid refused it. */
  creditItem: (playerId: string, itemId: string, count: number) => boolean;
  /**
   * Grant plus-tier STEPS to the held weapon.
   *
   * Separate from `creditItem` because a weapon tier is not an item: the reward
   * says "one more step", and only the weapon system knows what a step means for
   * the weapon in hand. Returns false when there is no held weapon.
   */
  grantPlusTierSteps: (playerId: string, steps: number) => boolean;
  /**
   * Grant XP to the claiming player's session character.
   *
   * A port (not an import) so the runtime stays host-agnostic: the game session wires it to
   * the same award path as mob kills (shared curve, credits, level-up broadcast), while a
   * singleplayer host can wire it to its local equivalent. XP failure never blocks the
   * turn-in — items/gold/steps are the claim, XP is the consequence.
   */
  grantXp: (playerId: string, amount: number) => void;
  /** Persist a detached snapshot whenever this player's progress changes. */
  onProgressChanged?: (playerId: string, progress: readonly QuestProgressRecord[]) => void;
  /** Short player-facing message, e.g. "Quest complete: 500 gold". */
  notify?: (playerId: string, message: string, seconds: number) => void;
  enableLogging?: boolean;
}

export class FrontierQuestRuntime {
  private readonly ports: FrontierQuestRuntimePorts;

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

  private disposed = false;

  constructor(ports: FrontierQuestRuntimePorts) {
    this.ports = ports;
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
      console.error(
        `[quest] duplicate quest id '${definition.id}' refused; two quests sharing an id `
        + 'would share one progress map.',
      );
      return false;
    }
    if (definition.objectives.length === 0) {
      console.error(
        `[quest] quest '${definition.id}' has no objectives and would complete on `
        + 'acceptance; refusing rather than authoring it.',
      );
      return false;
    }
    for (const objective of definition.objectives) {
      // `have-item` carries its target in `count`; every other kind uses
      // `required`.
      const target =
        objective.kind === 'have-item' ? objective.count : objective.required;
      if (!Number.isFinite(target) || target <= 0) {
        console.error(
          `[quest] quest '${definition.id}' has a non-positive required count; refusing.`,
        );
        return false;
      }
      // A visit objective with no NPC is a daily the player can never complete,
      // and it would read as a quest that is always one step from done.
      //
      // The EMPTY STRING counts as no NPC, which is the case a type check misses.
      // Whitespace-only is the same failure wearing a disguise, so it goes too.
      if (
        objective.kind === 'visit'
        && (typeof objective.npcId !== 'string' || objective.npcId.trim() === '')
      ) {
        console.error(
          `[quest] quest '${definition.id}' has a visit objective with no npcId; refusing.`,
        );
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

  // ── Accept ──────────────────────────────────────────────────────────────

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
      // so "resets tomorrow" is a promise this system cannot keep and `canAccept`
      // is the only thing standing between the player and a second claim. Two
      // reason codes rather than one shared string, because a panel keying on the
      // reason would render a daily-cooldown message for a permanent ladder rung.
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
    if (definition.cadence === 'daily') entry.dayIndex = questDayIndex(this.ports.now());
    progress.set(questId, entry);
    this.dayByPlayer.set(playerId, questDayIndex(this.ports.now()));
    this.notifyProgressChanged(playerId);
    if (this.ports.enableLogging) {
      console.log(`[quest] ${playerId} accepted '${questId}'`);
    }
    return QUEST_ACTION_OK;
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
   * `enemyFamily: null` matches anything, so a ladder rung is reachable without
   * the player having learned the rosters.
   *
   * @param count how many kills happened. A batched event can credit several at
   *   once where a per-death hook credited one at a time.
   */
  recordKill(playerId: string, enemyFamily: string | null = null, count = 1): void {
    if (this.disposed) return;
    const progress = this.progressByPlayer.get(playerId);
    if (!progress || progress.size === 0) return;
    if (!Number.isFinite(count) || count <= 0) return;

    let playerChanged = false;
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
        this.ports.notify?.(playerId, `${definition.title} — ready to turn in`, 4);
      }
      if (changed) playerChanged = true;
    }
    if (playerChanged) this.notifyProgressChanged(playerId);
  }

  /**
   * Credits a visit to an NPC, which is what a daily quest actually asks for.
   *
   * Separate from `recordKill` because the two hooks are wired to different
   * places in the world: kills come from the combat path, visits from the
   * interaction path. A single entrypoint would have to be told which kind of
   * event it was being handed at every call site, and the one call site that
   * guessed wrong would advance a daily by killing something.
   */
  recordVisit(playerId: string, npcId: QuestNpcId): void {
    if (this.disposed) return;
    const progress = this.progressByPlayer.get(playerId);
    if (!progress || progress.size === 0) return;

    let playerChanged = false;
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
        this.ports.notify?.(playerId, `${definition.title} — ready to turn in`, 4);
      }
      if (changed) playerChanged = true;
    }
    if (playerChanged) this.notifyProgressChanged(playerId);
  }

  /**
   * Credits a zone arrival to every active quest the player holds that wants it.
   *
   * Separate from `recordVisit` because zone arrival and NPC visits are wired to
   * different places in the world: visits come from the interaction path, zone
   * arrivals come from the discovery boundary. A single entrypoint would have to
   * be told which kind of event it was being handed at every call site.
   */
  recordReachZone(playerId: string, zoneId: string): void {
    if (this.disposed) return;
    const progress = this.progressByPlayer.get(playerId);
    if (!progress || progress.size === 0) return;

    let playerChanged = false;
    for (const definition of this.definitions.values()) {
      const entry = progress.get(definition.id);
      if (!entry || entry.state !== 'active') continue;

      let changed = false;
      for (let index = 0; index < definition.objectives.length; index += 1) {
        const objective = definition.objectives[index];
        if (objective.kind !== 'reach-zone' || objective.zoneId !== zoneId) continue;
        const next = Math.min(objective.required, (entry.counts[index] ?? 0) + 1);
        if (next !== entry.counts[index]) {
          entry.counts[index] = next;
          changed = true;
        }
      }

      if (changed && areObjectivesComplete(definition, entry.counts)) {
        entry.state = 'ready';
        this.ports.notify?.(playerId, `${definition.title} — ready to turn in`, 4);
      }
      if (changed) playerChanged = true;
    }
    if (playerChanged) this.notifyProgressChanged(playerId);
  }

  /**
   * Credits gathered resource to every active quest the player holds that wants
   * it. Dual-path gather: foliage melee and kill-enemy both call this with the
   * same `resourceId`, so a "collect N plant X" quest advances on either path.
   */
  recordGather(playerId: string, resourceId: string, amount = 1): void {
    if (this.disposed) return;
    const progress = this.progressByPlayer.get(playerId);
    if (!progress || progress.size === 0) return;
    if (!Number.isFinite(amount) || amount <= 0) return;

    let playerChanged = false;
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
        this.ports.notify?.(playerId, `${definition.title} — ready to turn in`, 4);
      }
      if (changed) playerChanged = true;
    }
    if (playerChanged) this.notifyProgressChanged(playerId);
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
    // Affordability is checked HERE, before anything is handed out, so the payout
    // below can be a sequence rather than a transaction.
    if (definition.rewards.gold > 0 && !this.ports.canAfford(playerId, definition.rewards.gold)) {
      return questRefusal(
        'not-enough-gold',
        `You need ${definition.rewards.gold} gold for ${definition.title}.`,
      );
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
   * NOT transactional across all three ports: a weapon grant that fails after
   * items and gold have gone leaves the player short exactly once, and there is no
   * rollback port to undo the first two. Building one would mean every port grew a
   * compensating operation, which is a real cost for a case only a broken
   * inventory can produce. The alternative — pay nothing when anything fails —
   * would silently eat a completed quest, which is worse: the player has no way
   * to tell it apart from progress that was never recorded.
   */
  claim(playerId: string, questId: QuestId): QuestActionResult {
    const check = this.canClaim(playerId, questId);
    if (!check.ok) return check;
    const definition = this.definitions.get(questId)!;
    const entry = this.progressByPlayer.get(playerId)!.get(questId)!;
    const rewards = definition.rewards;

    for (const item of rewards.items) {
      const granted = this.ports.creditItem(playerId, item.itemId, item.count);
      if (!granted) {
        // NOTHING was marked claimed, so the quest is still claimable once the
        // player frees a grid slot. This is the case that matters most: a quest
        // marked claimed before paying out would strand a finished quest with no
        // way to earn the reward again, and nothing in the world would let them
        // retry.
        return questRefusal(
          'item-grant-failed',
          `Could not give you ${item.count}x ${item.itemId}; nothing was paid out.`,
        );
      }
    }

    if (rewards.gold > 0) {
      // `canClaim` proved the balance. A refusal here means the balance changed
      // between the check and the debit, and it is reported rather than swallowed.
      if (!this.ports.spendGold(playerId, rewards.gold)) {
        console.warn(
          `[quest] '${questId}' gold debit refused after a passing affordability check;`,
          { playerId, amount: rewards.gold },
        );
      }
    }

    if (rewards.weaponPlusTierSteps > 0) {
      const granted = this.ports.grantPlusTierSteps(playerId, rewards.weaponPlusTierSteps);
      if (!granted) {
        // THE QUEST STAYS CLAIMED, and that is deliberate.
        //
        // The obvious alternative — refusing to mark it claimed so the player can
        // retry — is an infinite-item exploit here: the item grants above already
        // succeeded, so a re-claim would hand out the same potions again, forever.
        // §3.3's "a refused payout leaves the quest claimable" applies to a payout
        // that refused BEFORE anything was given. This one refuses after.
        //
        // So the loss is real and has to be REPORTED. It was a bare
        // `console.warn` until now: the player received their items and gold, lost
        // the weapon steps, and the only evidence anywhere was a line in a
        // terminal they never see. That is the silent-failure shape this file
        // exists to avoid — a system doing less than it reported, with nothing
        // observable from the player's side.
        //
        // Both refusal causes are named because they need opposite actions, and a
        // player who is told only "it failed" cannot tell whether to equip a
        // weapon or to stop plusing this one.
        console.warn(
          `[quest] '${questId}' weapon step grant refused after items and gold were paid;`,
          { playerId, steps: rewards.weaponPlusTierSteps },
        );
        this.ports.notify?.(
          playerId,
          `+${rewards.weaponPlusTierSteps} weapon steps did NOT apply: you were not holding a `
          + 'weapon, or the one in your hands is already at +12. Everything else was paid out.',
          8,
        );
      }
    }

    entry.state = 'claimed';
    entry.claimedOnDay = questDayIndex(this.ports.now());
    this.notifyProgressChanged(playerId);
    // XP is the consequence, not the claim: it cannot fail the turn-in, and it flows through
    // the host's award path (shared curve + credits + level-up) rather than a second one.
    if (rewards.xp > 0) {
      this.ports.grantXp(playerId, rewards.xp);
    }
    this.ports.notify?.(playerId, `${definition.title} complete`, 4);
    if (this.ports.enableLogging) {
      console.log(`[quest] ${playerId} claimed '${questId}'`);
    }
    return QUEST_ACTION_OK;
  }

  // ── Reads ──────────────────────────────────────────────────────────────

  /**
   * The full quest list for a player, as read-only views.
   *
   * Allocates one object per registered quest. It is a wire payload and a HUD
   * read, never a tick path — `recordKill` is the tick-adjacent path and it
   * touches only the per-player maps.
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
    return questMillisUntilDailyReset(this.ports.now());
  }

  /** Has this player ever accepted anything? Cheap gate before a full push. */
  hasAnyProgress(playerId: string): boolean {
    const progress = this.progressByPlayer.get(playerId);
    return progress !== undefined && progress.size > 0;
  }

  /** Export one player's accepted/claimed progress as detached JSON-safe records. */
  exportProgress(playerId: string): readonly QuestProgressRecord[] {
    const progress = this.progressByPlayer.get(playerId);
    if (!progress) return [];
    return [...progress.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([questId, entry]) => ({
        questId,
        state: entry.state,
        counts: [...entry.counts],
        dayIndex: entry.dayIndex,
        claimedOnDay: entry.claimedOnDay,
      }));
  }

  /**
   * Restore progress after authored quests have been registered.
   *
   * Removed quests and expired daily entries are discarded. Objective counts are
   * bounded by the current authored definition so content changes cannot restore
   * impossible progress.
   */
  restoreProgress(playerId: string, records: readonly QuestProgressRecord[]): void {
    if (this.disposed) return;
    const today = questDayIndex(this.ports.now());
    const progress = new Map<QuestId, QuestProgress>();
    let rejected = 0;
    let discarded = 0;

    for (const record of records) {
      const definition = this.definitions.get(record.questId);
      if (!definition || progress.has(record.questId)) {
        rejected += 1;
        continue;
      }
      if (record.counts.length !== definition.objectives.length) {
        rejected += 1;
        continue;
      }
      if (!Number.isInteger(record.dayIndex) || !Number.isInteger(record.claimedOnDay)) {
        rejected += 1;
        continue;
      }
      if (definition.cadence === 'daily') {
        if (record.dayIndex < today) {
          discarded += 1;
          continue;
        }
        if (record.dayIndex !== today) {
          rejected += 1;
          continue;
        }
        if (record.state === 'claimed' && record.claimedOnDay !== today) {
          discarded += 1;
          continue;
        }
      } else if (record.dayIndex !== -1) {
        rejected += 1;
        continue;
      }

      const counts: number[] = [];
      let valid = true;
      for (let index = 0; index < definition.objectives.length; index += 1) {
        const rawCount = record.counts[index];
        if (!Number.isInteger(rawCount) || rawCount < 0) {
          valid = false;
          break;
        }
        const objective = definition.objectives[index];
        const required = objective.kind === 'have-item' ? objective.count : objective.required;
        counts.push(Math.min(required, rawCount));
      }
      if (!valid) {
        rejected += 1;
        continue;
      }

      const complete = areObjectivesComplete(definition, counts);
      if ((record.state === 'claimed' || record.state === 'ready') && !complete) {
        rejected += 1;
        continue;
      }
      if (record.state === 'active' && complete) {
        progress.set(record.questId, {
          state: 'ready',
          counts,
          dayIndex: record.dayIndex,
          claimedOnDay: record.claimedOnDay,
        });
      } else {
        progress.set(record.questId, {
          state: record.state,
          counts,
          dayIndex: record.dayIndex,
          claimedOnDay: record.claimedOnDay,
        });
      }
    }

    if (progress.size > 0) this.progressByPlayer.set(playerId, progress);
    else this.progressByPlayer.delete(playerId);
    this.dayByPlayer.set(playerId, today);

    if (rejected > 0) {
      console.error(`[quest] Rejected ${rejected} invalid saved quest progress record(s) for ${playerId}.`);
    }
    if (discarded > 0 || rejected > 0) this.notifyProgressChanged(playerId);
  }

  // ── Tick ───────────────────────────────────────────────────────────────

  /**
   * Rolls daily quests over when the day changes.
   *
   * Called every tick, so it allocates nothing and does one comparison per
   * PLAYER, not per quest. The day is read from the port ONCE here rather than
   * per player, so a long frame cannot roll some players forward and leave others
   * on the previous day.
   */
  update(): void {
    if (this.disposed) return;
    const today = questDayIndex(this.ports.now());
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
    let changed = false;
    for (const [questId, entry] of progress) {
      const definition = this.definitions.get(questId);
      if (!definition || definition.cadence !== 'daily') continue;
      // Only drop the ones actually from a previous day. An entry stamped today
      // cannot exist yet through this path, but checking is free and makes the
      // intent explicit rather than dependent on call ordering.
      if (entry.dayIndex === today) continue;
      progress.delete(questId);
      changed = true;
    }
    // An emptied map is the same fact as no map, and keeping it means every later
    // read has to test for an empty Map before it can test for anything.
    if (progress.size === 0) this.progressByPlayer.delete(playerId);
    if (changed) this.notifyProgressChanged(playerId);
  }

  private notifyProgressChanged(playerId: string): void {
    this.ports.onProgressChanged?.(playerId, this.exportProgress(playerId));
  }

  // ── Derived state ──────────────────────────────────────────────────────

  /**
   * The state of one quest for one player, DERIVED.
   *
   * Not stored, because a stored availability drifts: every completion would have
   * to walk back and rewrite its neighbours' states, and a missed rewrite shows
   * up as a quest that is permanently locked with nothing in the log.
   */
  private resolveState(playerId: string, definition: QuestDefinition): QuestView['state'] {
    const entry = this.progressByPlayer.get(playerId)?.get(definition.id);
    const today = questDayIndex(this.ports.now());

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
   * Called on mode exit as well as on shutdown, and the two must not be
   * conflated: re-entering the frontier should not inherit yesterday's daily
   * counters, but a `dispose()` that only unhooked would leave them behind.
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
      registeredQuests: this.definitions.size,
      trackedPlayers: this.progressByPlayer.size,
      acceptedQuests: accepted,
      currentDayIndex: questDayIndex(this.ports.now()),
      millisUntilDailyReset: questMillisUntilDailyReset(this.ports.now()),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resetSession();
    this.definitions.clear();
  }
}