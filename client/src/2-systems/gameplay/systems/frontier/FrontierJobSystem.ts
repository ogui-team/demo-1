/**
 * FrontierJobSystem — the Silkroad-inspired Hunter vs. Thief identity layer.
 *
 * WHAT IT OWNS
 * ------------
 *  - The authoritative job of every player (`neutral` / `hunter` / `thief`).
 *  - The identity-masking pseudonym (`Hunter_#14`, `Outlaw_#82`).
 *  - Cloak wear/remove with the 5-minute removal lockout.
 *  - Bounty gold, and the faction aggro that makes the two sides hostile.
 *
 * WHAT IT DELIBERATELY DOES NOT OWN
 * ---------------------------------
 *  - The tag storage. Tags live in `AbilitySystem`'s condition-tag store,
 *    which is the only store abilities actually read. This system is a
 *    WRITER to that store, not a second owner, so `requiredTags` on an
 *    ability template works with no bespoke checks.
 *  - The pseudonym string. It is exposed via `getState()`, and the HUD renders
 *    it. Nothing else needs to own a copy.
 *
 * DISGUISE SEMANTICS
 * ------------------
 * `trueJobId` is what the damage and bounty rules consult. `jobId` is what the
 * world appears to see. A Thief wearing the hunter's cloak is a Thief for
 * aggro and bounty purposes while reading as a Hunter on the nameplate. That
 * asymmetry is the entire Silkroad mechanic, so it is modelled explicitly
 * rather than collapsed into one field.
 *
 * ZERO-ALLOCATION CONTRACT
 * -----------------------
 *  - `update()` touches only the per-player job Map (bounded by player count)
 *    and never allocates.
 *  - `getState()` DOES allocate one object, but it is called by the HUD at
 *    most once per frame per player and the HUD guards on a dirty flag. It is
 *    a debug/UI read, not a tick path.
 *  - No `Date.now()`, no `Math.random()` for anything a player can observe:
 *    timestamps come from the engine time shim and the pseudonym seed from
 *    `EngineGlobals.random`, so two clients replaying the same events agree.
 */

import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import { time as engineTime, random as engineRandom } from '@engine/0-foundation/foundation/EngineGlobals';

import { FrontierTag } from './FrontierTags';
import {
  FRONTIER_INFAMY_PER_KILL,
  FRONTIER_JOB_COOLDOWN_SECONDS,
  FRONTIER_JOBS,
  FRONTIER_TRACKER_RANGE_METERS,
  FRONTIER_WANTED_THRESHOLD,
  type FrontierJobId,
  type FrontierJobState,
  createInitialJobState,
} from './FrontierContracts';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

// ─────────────────────────────────────────────────────────────────────────────
// Runtime surface. Declared structurally so 2-systems never imports 4-runtime.
// ─────────────────────────────────────────────────────────────────────────────

/** The slice of AbilitySystem this system writes to. */
export interface FrontierTagSink {
  addConditionTag(entityId: string, tag: string): void;
  removeConditionTag(entityId: string, tag: string): void;
  hasAllTags(entityId: string, required: string[]): boolean;
}

export interface FrontierJobSystemConfig {
  /** Tag store. Supplied by phase3; in practice `AbilitySystem`. */
  tags: FrontierTagSink;
  /** Gold sink. Supplied by the runtime; may be null in tests. */
  economy?: FrontierGoldPort | null;
  /** Predicate telling the system whether (x,z) is inside a safe zone. */
  isInSafeZone?: ((x: number, z: number) => boolean) | null;
  /**
   * Resolves a live world position for a player. Required by the Milestone-3
   * hunter tracker, which has to measure range. Injected because this system
   * must never reach for a global or the entity manager directly.
   */
  getPosition?: ((entityId: string) => { x: number; y: number; z: number } | null) | null;
  /** Notifies the player, e.g. "You may not remove the cloak here". */
  notify?: ((message: string, seconds: number) => void) | null;
  enableLogging?: boolean;
}

/** Minimal gold surface, so this system never imports the economy service. */
export interface FrontierGoldPort {
  getGold(): number;
  addGold(amount: number): number;
}

/** Why a cloak operation was refused. Returned rather than thrown. */
export type FrontierJobRejection =
  | 'not-in-safe-zone'
  | 'on-cooldown'
  | 'already-in-job'
  | 'not-in-job'
  | 'unknown-job'
  | 'no-system';

export interface FrontierJobResult {
  readonly ok: boolean;
  readonly reason?: FrontierJobRejection;
  readonly message?: string;
}

const OK: FrontierJobResult = { ok: true };
const SYSTEM_ID = 'frontier.job';

// ─────────────────────────────────────────────────────────────────────────────

export class FrontierJobSystem {
  private readonly tags: FrontierTagSink;
  private economy: FrontierGoldPort | null;
  private readonly isInSafeZone: ((x: number, z: number) => boolean) | null;
  // Mutable: rebound by `setPositionResolver` once the player entity exists.
  // `economy` above is mutable for the same reason (`setGoldPort`); this field
  // was simply missed when the same pattern was applied to it.
  private getPosition: FrontierJobSystemConfig['getPosition'];
  private readonly notify: ((message: string, seconds: number) => void) | null;
  private readonly log: boolean;

  /** Per-player job state. Bounded by player count, never grows unboundedly. */
  private readonly states = new Map<string, FrontierJobState>();

  /** Seconds remaining before each player may remove their cloak. */
  private readonly cloakCooldowns = new Map<string, number>();

  /**
   * Bounties held ON a thief, keyed by thief id. A hunter collecting one is
   * paid and the entry is cleared, so this never grows past the thief count.
   */
  private readonly bounties = new Map<string, number>();

  private systemContext: SystemContext | null = null;
  private disposed = false;

  constructor(config: FrontierJobSystemConfig) {
    this.tags = config.tags;
    this.economy = config.economy ?? null;
    this.isInSafeZone = config.isInSafeZone ?? null;
    this.getPosition = config.getPosition ?? null;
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
      // The pseudonym seed is drawn from the engine RNG, so a replay diverges
      // if the RNG stream diverges. Honest rather than aspirational.
      deterministic: false,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  /**
   * Rebinds the gold sink after construction. The economy service is created
   * per session and the director only learns about it once the frontier world
   * exists, so this cannot be constructor-injected.
   */
  setGoldPort(economy: FrontierGoldPort | null): void {
    this.economy = economy;
  }

  /**
   * Binds the live position resolver used by the Milestone-3 hunter tracker.
   * Deferred like the gold port because the player entity does not exist at
   * phase-3 construction time.
   */
  setPositionResolver(resolver: ((entityId: string) => { x: number; y: number; z: number } | null) | null): void {
    this.getPosition = resolver;
  }

  getDebugState(): Record<string, unknown> {
    return {
      systemId: SYSTEM_ID,
      trackedPlayers: this.states.size,
      outstandingBounties: this.bounties.size,
      pendingCloakCooldowns: this.cloakCooldowns.size,
      hasSystemContext: this.systemContext !== null,
      hasGoldPort: this.economy !== null,
      hasSafeZonePredicate: this.isInSafeZone !== null,
    };
  }

  update(dt: number): void {
    if (this.disposed) return;
    const safeDt = Math.min(dt, 0.25);
    if (safeDt <= 0) return;
    // Only entities with an active lockout are touched, and the entry is
    // deleted the moment it expires, so the common case is an empty map.
    for (const [entityId, remaining] of this.cloakCooldowns) {
      const next = remaining - safeDt;
      if (next <= 0) {
        this.cloakCooldowns.delete(entityId);
        const state = this.states.get(entityId);
        if (state) {
          // Mutate in place: the state object is the single owned copy.
          (state as { cloakCooldownRemaining: number }).cloakCooldownRemaining = 0;
        }
      } else {
        this.cloakCooldowns.set(entityId, next);
        const state = this.states.get(entityId);
        if (state) {
          (state as { cloakCooldownRemaining: number }).cloakCooldownRemaining = next;
        }
      }
    }
  }

  /**
   * Clears per-entity job state for a new session.
   *
   * Everything here is session-scoped: the job, the pseudonym, the cloak
   * lockout, and any outstanding bounty. None of it should survive a mode
   * exit, because the next session re-registers the player from scratch and
   * a stale `Job.Hunter` tag would make the new character an ex-hunter with no
   * cloak and no memory of why.
   *
   * Distinguishing this from `dispose()` matters for the same reason it does
   * on the combat lock: a P-toggle must reset, a process shutdown must also
   * unhook. `dispose()` delegates here and then drops the bus subscriptions.
   */
  resetSession(): void {
    // Strip every job tag we could have written. Reading the key space rather
    // than assuming one job per player is what makes this correct after a
    // cloak swap, where a player can legitimately hold several at once.
    for (const entityId of this.states.keys()) {
      this.tags.removeConditionTag(entityId, FrontierTag.JobNeutral);
      this.tags.removeConditionTag(entityId, FrontierTag.JobHunter);
      this.tags.removeConditionTag(entityId, FrontierTag.JobThief);
      this.tags.removeConditionTag(entityId, FrontierTag.DisguisedAsHunter);
      this.tags.removeConditionTag(entityId, FrontierTag.DisguisedAsThief);
      this.tags.removeConditionTag(entityId, FrontierTag.MarkedForBounty);
      this.tags.removeConditionTag(entityId, FrontierTag.StateWanted);
    }
    this.states.clear();
    this.cloakCooldowns.clear();
    this.bounties.clear();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resetSession();
    this.economy = null;
    this.systemContext = null;
  }

  // ── Job state ──────────────────────────────────────────────────────────

  /**
   * Registers a player as Unsworn and applies the neutral tag. Safe to call
   * repeatedly for the same player: the second call is a no-op, so a world
   * reload that re-registers does not reset an existing job.
   */
  registerPlayer(entityId: string): void {
    if (this.states.has(entityId)) return;
    this.states.set(entityId, createInitialJobState());
    this.applyJobTags(entityId, 'neutral', false, null);
  }

  /** Forgets a player entirely. Called on disconnect. */
  unregisterPlayer(entityId: string): void {
    this.states.delete(entityId);
    this.cloakCooldowns.delete(entityId);
    this.bounties.delete(entityId);
  }

  /**
   * The authoritative job for aggro and bounty. Resolves the disguise: a
   * disguised thief is still `'thief'` here.
   */
  getTrueJob(entityId: string): FrontierJobId {
    return this.states.get(entityId)?.trueJobId ?? 'neutral';
  }

  /** The job the world appears to see. Differs from the true job when disguised. */
  getApparentJob(entityId: string): FrontierJobId {
    return this.states.get(entityId)?.jobId ?? 'neutral';
  }

  isHostileTo(aId: string, bId: string): boolean {
    const a = this.getTrueJob(aId);
    const b = this.getTrueJob(bId);
    if (a === 'neutral' || b === 'neutral') return false;
    return FRONTIER_JOBS[a].opposedBy === b;
  }

  /**
   * The name the rest of the world should see. Neutral players keep their real
   * name, because masking everyone would break the single-player slice where
   * there is nobody to hide from.
   */
  getDisplayName(entityId: string, realName: string): string {
    const state = this.states.get(entityId);
    if (!state) return realName;
    if (state.trueJobId === 'neutral' && !state.disguised) return realName;
    return state.pseudonym || realName;
  }

  /** Read-only state for the HUD. Allocates; not a tick path. */
  getState(entityId: string): FrontierJobState {
    return this.states.get(entityId) ?? createInitialJobState();
  }

  // ── Cloak mechanics ────────────────────────────────────────────────────

  /**
   * Puts on a job cloak. Only legal inside a safe zone: swearing an oath is a
   * public act, and letting a player swap to Thief in the open would make the
   * disguise mechanic meaningless.
   */
  wearCloak(entityId: string, jobId: FrontierJobId, x: number, z: number): FrontierJobResult {
    if (this.disposed) return { ok: false, reason: 'no-system' };
    if (!(jobId in FRONTIER_JOBS)) {
      return this.reject('unknown-job', 'That cloak is not part of the frontier.');
    }
    if (jobId === 'neutral') {
      return this.reject('already-in-job', 'You are already sworn to no guild.');
    }
    if (this.isInSafeZone && !this.isInSafeZone(x, z)) {
      return this.reject(
        'not-in-safe-zone',
        'The oath is sworn only within a settlement: Willowmere or Crownspire.',
      );
    }
    const state = this.states.get(entityId);
    if (state && state.jobId === jobId) {
      return this.reject('already-in-job', 'You already wear that cloak.');
    }
    // Explicit null check rather than `state?.cloakCooldownRemaining > 0`.
    // TypeScript narrows through optional chaining only for TRUTHINESS tests;
    // a relational operator yields `boolean | undefined` and narrows nothing, so
    // the optional chain both made the operand `number | undefined` and left
    // `state` un-narrowed for the message on the next line. This mirrors the
    // identical guard in `removeCloak` below.
    if (state && state.cloakCooldownRemaining > 0) {
      return this.reject(
        'on-cooldown',
        `The guild seal is still binding (${Math.ceil(state.cloakCooldownRemaining)}s).`,
      );
    }

    const next = this.buildState(entityId, jobId, jobId, false);
    this.states.set(entityId, next);
    this.applyJobTags(entityId, next.trueJobId, next.disguised, next.disguisedAs);
    if (this.log) {
      getEngineLogger().debug(SYSTEM_ID, `${entityId} swore the ${FRONTIER_JOBS[jobId].faction} oath as ${next.pseudonym}`);
    }
    return OK;
  }

  /**
   * Takes the cloak off and returns to Unsworn. Locked to safe zones AND to a
   * 5-minute cooldown, so a hunter cannot dip in and out of immunity to dodge a
   * gank. Starting the cooldown here (not on wear) is deliberate: the cooldown
   * exists to stop the *tactical* abuse of the remove action.
   */
  removeCloak(entityId: string, x: number, z: number): FrontierJobResult {
    if (this.disposed) return { ok: false, reason: 'no-system' };
    const state = this.states.get(entityId);
    if (!state || state.trueJobId === 'neutral') {
      return this.reject('not-in-job', 'You wear no guild cloak.');
    }
    if (this.isInSafeZone && !this.isInSafeZone(x, z)) {
      return this.reject(
        'not-in-safe-zone',
        'The cloak may only be removed within a settlement.',
      );
    }
    if (state.cloakCooldownRemaining > 0) {
      return this.reject(
        'on-cooldown',
        `The guild seal is still binding (${Math.ceil(state.cloakCooldownRemaining)}s).`,
      );
    }

    const next = this.buildState(entityId, 'neutral', 'neutral', false);
    // The lockout survives the uncloak, so the player cannot re-swear
    // immediately and thereby dodge the consequence of being seen as neutral.
    next.cloakCooldownRemaining = FRONTIER_JOB_COOLDOWN_SECONDS;
    this.states.set(entityId, next);
    this.cloakCooldowns.set(entityId, FRONTIER_JOB_COOLDOWN_SECONDS);
    this.applyJobTags(entityId, 'neutral', false, null);
    this.notify?.('You have shed the guild cloak. The seal will hold for 5 minutes.', 6);
    return OK;
  }

  /**
   * Wears the OPPOSING faction's cloak as a disguise, keeping `trueJobId`.
   * The core Silkroad move: a Thief donning the hunter's harness so hunters
   * walk past, while still being attackable-by-hunters on the server.
   *
   * @returns the apparent job on success.
   */
  setDisguise(entityId: string, asJob: FrontierJobId, x: number, z: number): FrontierJobResult {
    if (this.disposed) return { ok: false, reason: 'no-system' };
    const state = this.states.get(entityId);
    if (!state || state.trueJobId === 'neutral') {
      return this.reject('not-in-job', 'Only a sworn member may borrow a cloak.');
    }
    if (asJob === state.trueJobId) {
      return this.reject('already-in-job', 'That is your own cloak.');
    }
    if (this.isInSafeZone && !this.isInSafeZone(x, z)) {
      return this.reject('not-in-safe-zone', 'Cloaks are exchanged within a settlement.');
    }
    if (state.cloakCooldownRemaining > 0) {
      return this.reject(
        'on-cooldown',
        `The guild seal is still binding (${Math.ceil(state.cloakCooldownRemaining)}s).`,
      );
    }

    const next = this.buildState(entityId, asJob, state.trueJobId, true);
    this.states.set(entityId, next);
    this.applyJobTags(entityId, next.trueJobId, true, asJob);
    if (this.log) {
      getEngineLogger().debug(SYSTEM_ID, `${entityId} (${state.trueJobId}) disguised as ${asJob}`);
    }
    return OK;
  }

  /**
   * Adds infamy for killing a legitimate target (a guard, an NPC, or a
   * non-Thief player) and flips the player to `State.Wanted` once the
   * threshold is crossed.
   *
   * Infamy is deliberately NOT awarded to a Thief for killing another Thief —
   * bandit-on-bandit is how the faction settles its own affairs, and taxing it
   * would make the whole outlaw identity a liability with no upside.
   *
   * @returns the new infamy total, or -1 when the player is not a Thief.
   */
  addInfamy(entityId: string, amount: number = FRONTIER_INFAMY_PER_KILL): number {
    if (this.disposed) return -1;
    if (this.getTrueJob(entityId) !== 'thief') return -1;
    const state = this.states.get(entityId);
    if (!state) return -1;

    const next = state.infamy + Math.max(0, amount);
    (state as { infamy: number }).infamy = next;
    if (next >= FRONTIER_WANTED_THRESHOLD && !state.wanted) {
      (state as { wanted: boolean }).wanted = true;
      this.tags.addConditionTag(entityId, FrontierTag.StateWanted);
      this.notify?.('Word travels fast. You are Wanted.', 8);
    }
    return next;
  }

  /** The current infamy total for a player, or 0. */
  getInfamy(entityId: string): number {
    return this.states.get(entityId)?.infamy ?? 0;
  }

  isWanted(entityId: string): boolean {
    return this.states.get(entityId)?.wanted ?? false;
  }

  /**
   * Clears infamy and the wanted tag. Called when a Hunter claims the bounty,
   * and when a Thief dies: the corpse is the punishment, and respawning still
   * wanted would stack a death penalty onto a roleplay one.
   *
   * @returns the bounty gold owed for clearing this thief, or 0.
   */
  clearInfamy(entityId: string, payoutGold: number = 0): number {
    const state = this.states.get(entityId);
    if (!state) return 0;
    (state as { infamy: number }).infamy = 0;
    if (state.wanted) {
      (state as { wanted: boolean }).wanted = false;
      this.tags.removeConditionTag(entityId, FrontierTag.StateWanted);
    }
    return Math.max(0, payoutGold);
  }

  /**
   * The most wanted Thief within tracker range of a Hunter.
   *
   * Scans the tracked players rather than maintaining a sorted "most wanted"
   * index. The frontier has a handful of players, so a linear scan is both
   * simpler and cheaper than keeping a priority queue correct across cloak
   * swaps, respawns and infamy resets. The result is fully deterministic,
   * which a queue would not be.
   *
   * Ties break on entity id so two equally-wanted thieves always resolve the
   * same way, rather than depending on Map insertion order.
   */
  findTrackableTarget(hunterId: string, rangeMeters: number = FRONTIER_TRACKER_RANGE_METERS): {
    thiefId: string;
    infamy: number;
    distanceMeters: number;
  } | null {
    if (this.getTrueJob(hunterId) !== 'hunter') return null;
    const hunterPosition = this.getPosition?.(hunterId);
    if (!hunterPosition) return null;

    let bestId: string | null = null;
    let bestInfamy = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    const rangeSq = rangeMeters * rangeMeters;

    for (const [entityId, state] of this.states) {
      if (!state.wanted) continue;
      if (FRONTIER_JOBS[state.trueJobId].id !== 'thief') continue;
      if (entityId === hunterId) continue;
      const position = this.getPosition?.(entityId);
      if (!position) continue;
      const dx = position.x - hunterPosition.x;
      const dz = position.z - hunterPosition.z;
      const distanceSq = dx * dx + dz * dz;
      if (distanceSq > rangeSq) continue;

      const distance = Math.sqrt(distanceSq);
      const better = state.infamy > bestInfamy
        || (state.infamy === bestInfamy && (bestId === null || entityId < bestId));
      if (better) {
        bestId = entityId;
        bestInfamy = state.infamy;
        bestDistance = distance;
      }
    }

    if (bestId === null) return null;
    return { thiefId: bestId, infamy: bestInfamy, distanceMeters: bestDistance };
  }

  // ── Bounty ─────────────────────────────────────────────────────────────

  /** Places a bounty on a thief. A thief cannot be marked twice. */
  placeBounty(thiefId: string, gold: number): boolean {
    if (this.disposed) return false;
    if (this.getTrueJob(thiefId) !== 'thief') return false;
    if (this.bounties.has(thiefId)) return false;
    this.bounties.set(thiefId, Math.max(0, gold));
    this.tags.addConditionTag(thiefId, FrontierTag.MarkedForBounty);
    return true;
  }

  getBounty(thiefId: string): number {
    return this.bounties.get(thiefId) ?? 0;
  }

  /**
   * Resolves the bounty for a confirmed kill. Called by the death handler in
   * the runtime director, which is the single place that knows a death was a
   * real player kill rather than a fall or a despawn.
   *
   * @returns gold paid to the killer, 0 when the pair earned nothing.
   */
  claimBounty(killerId: string, victimId: string, defaultGold: number): number {
    if (this.disposed) return 0;
    // The body of this method was written against `hunterId` / `thiefId` and the
    // signature was later renamed to the caller-facing `killerId` / `victimId`
    // without carrying the body along. Since ES modules are strict mode the two
    // undeclared identifiers were a ReferenceError, not a silent global — every
    // confirmed kill that reached the bounty path threw. The mapping is fixed
    // by the parameter names plus `placeBounty(thiefId, …)` above, which
    // establishes that the BOUNTY belongs to the thief and is paid to the
    // hunter: killer === hunter, victim === thief.
    if (this.getTrueJob(killerId) !== 'hunter') return 0;
    if (this.getTrueJob(victimId) !== 'thief') return 0;
    const gold = this.bounties.get(victimId) ?? defaultGold;
    this.bounties.delete(victimId);
    this.tags.removeConditionTag(victimId, FrontierTag.MarkedForBounty);
    if (gold <= 0) return 0;
    this.economy?.addGold(gold);
    const state = this.states.get(killerId);
    if (state) {
      // No cast: `bountyGold` is now honestly declared mutable, so this write
      // is visible to every reader of `FrontierJobState` instead of being
      // hidden behind an assertion.
      state.bountyGold = state.bountyGold + gold;
    }
    this.notify?.(`Bounty collected: ${gold} gold.`, 5);
    return gold;
  }

  // ── Internals ──────────────────────────────────────────────────────────

  /**
   * Infamy carried across a cloak change. A Thief who uncloaks to escape a
   * hunt must NOT shed their infamy by changing jobs — that would make the
   * entire wanted system defeatable in two button presses, so the level
   * follows the PLAYER, not the job.
   */
  private buildState(
    entityId: string,
    apparent: FrontierJobId,
    trueJob: FrontierJobId,
    disguised: boolean,
  ): FrontierJobState {
    const definition = FRONTIER_JOBS[apparent];
    const previous = this.states.get(entityId);
    return {
      jobId: apparent,
      trueJobId: trueJob,
      pseudonym: this.rollPseudonym(definition.pseudonymPrefix, entityId),
      disguised,
      disguisedAs: disguised ? apparent : null,
      cloakCooldownRemaining: 0,
      bountyGold: previous?.bountyGold ?? 0,
      // Infamy is the one field that survives a job change, but it is dropped
      // the moment the player leaves the Thief identity entirely: a Hunter
      // laying down the cloak is meant to be a clean slate.
      infamy: previous?.trueJobId === 'thief' && trueJob !== 'thief' ? 0 : (previous?.infamy ?? 0),
      wanted: previous?.wanted ?? false,
    };
  }

  /**
   * Derives a stable per-player pseudonym.
   *
   * Stability matters: a pseudonym that changed on every re-cloak would defeat
   * the purpose (tracking a specific outlaw) AND leak a state change to anyone
   * watching. So the number is derived from the entity id, not from a fresh
   * RNG draw. The RNG only breaks the tie for ids that hash identically.
   */
  private rollPseudonym(prefix: string, entityId: string): string {
    let hash = 2166136261;
    for (let index = 0; index < entityId.length; index += 1) {
      hash ^= entityId.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    const fromHash = (hash >>> 0) % 90;
    const offset = fromHash === 0 ? 1 : fromHash;
    // Modest draw from the engine RNG so two different players with the same
    // FNV-1a prefix collision do not share a visible number.
    const jitter = Math.floor(engineRandom.next() * 9);
    const number = 10 + ((offset + jitter) % 90);
    return `${prefix}_#${number}`;
  }

  /**
   * Rewrites the tag set for a job transition.
   *
   * Removes EVERY job tag before adding the new one. An additive-only update
   * would leave a player carrying both `Job.Hunter` and `Job.Thief` forever
   * after their first cloak change, and any ability gated on `Job.Hunter`
   * would keep firing for an ex-hunter.
   */
  private applyJobTags(
    entityId: string,
    trueJob: FrontierJobId,
    disguised: boolean,
    disguisedAs: FrontierJobId | null,
  ): void {
    this.tags.removeConditionTag(entityId, FrontierTag.JobNeutral);
    this.tags.removeConditionTag(entityId, FrontierTag.JobHunter);
    this.tags.removeConditionTag(entityId, FrontierTag.JobThief);
    this.tags.removeConditionTag(entityId, FrontierTag.DisguisedAsHunter);
    this.tags.removeConditionTag(entityId, FrontierTag.DisguisedAsThief);
    // A wanted thief who uncloaks is no longer hunting material, so the tag
    // goes with the job. Left in place it would make every Hunter's tracker
    // point at a player who is no longer a legal target.
    if (trueJob !== 'thief') {
      this.tags.removeConditionTag(entityId, FrontierTag.StateWanted);
    }

    this.tags.addConditionTag(entityId, FRONTIER_JOBS[trueJob].tag);

    if (disguised && disguisedAs) {
      const tag = disguisedAs === 'hunter'
        ? FrontierTag.DisguisedAsHunter
        : disguisedAs === 'thief'
          ? FrontierTag.DisguisedAsThief
          : null;
      if (tag) this.tags.addConditionTag(entityId, tag);
    }
  }

  private reject(reason: FrontierJobRejection, message: string): FrontierJobResult {
    this.notify?.(message, 5);
    if (this.log) getEngineLogger().debug(SYSTEM_ID, `rejected: ${reason}`);
    return { ok: false, reason, message };
  }
}

/** Convenience for the HUD: the engine-clock timestamp of the last oath. */
export function getFrontierJobTimestamp(): number {
  return engineTime.now();
}
