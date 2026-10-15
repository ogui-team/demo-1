/**
 * FrontierPackSystem — organic pack wandering and token-gated aggro diffusion.
 *
 * THE PROBLEM
 * -----------
 * Every dummy in `DummyEnemySystem` chases the local player the moment one
 * exists. The "no player in range" branch is an `else` on
 * `localPlayerPosition`, so a zone of fifty mobs is fifty simultaneous
 * attackers the instant the player is seen. A pack that all reacts at once is
 * not a pack; it is a wall, and the interesting decision — how many of them
 * come — never gets made.
 *
 * THE FIX
 * -------
 * Four states with a leash and a token bucket:
 *
 *   PASSIVE_WANDER  mills around a pack anchor, ignores the player entirely
 *   SENTINEL_WATCH  a couple per pack, alarms its neighbours on close approach
 *   ALERTING        woken, shouting, briefly stationary
 *   CHASING         committed, and heavy enough to shove through its own pack
 *   ATTACKING       inside melee range
 *   KITING          a ranged unit holding its standoff ring
 *   FLEE            a ranged unit backing away from a target inside its flee radius
 *
 * A hit always wakes the mob that was hit. Waking anyone ELSE costs a token
 * from the pack's bucket, which refills on a timer. So a shotgun blast into a
 * dense pack spends the bucket and then does nothing, while single deliberate
 * shots pick off a wedge. That is the "5-mob ripple" — and the cap is what
 * keeps it from being an AoE mechanic.
 *
 * ROLES
 * -----
 * The states above describe INTENT — is this mob hunting? A mob's ROLE
 * (`PackRole`, authored in `FrontierPackManifest`) describes what it is, and
 * the two are orthogonal: a tank chases, a shaman kites, a mask hovers over its
 * pack while the pack chases. The role is resolved once at spawn and lives in a
 * byte array, so the per-tick dispatch is an array index rather than a chain of
 * string comparisons.
 *
 * The FLYING role in particular does not run the ground state machine at all.
 * It is excluded from the 2D crowd grid (a flier has no business being pushed
 * by a mob at its knees), from terrain seating, and from the separation nudge;
 * its altitude is owned outright by {@link resolveFlyMotion} so the hover band
 * tracks the terrain it is actually flying over.
 *
 * WANDERING IS NOT PATHFINDING
 * ---------------------------
 * Wanderers never call `PathfindingSystem`. They steer on a heading against a
 * leash anchor: 2 multiplies, 2 adds and a `cos`/`sin` per mob per tick, with no
 * allocation and no graph. A pack of fifty costs less than one A* query.
 * KITING and FLEE are routed the same way for the same reason — a spitter that
 * repaths every 0.5 s to hold a fixed radius is paying a graph query to compute
 * a circle.
 *
 * DETERMINISM
 * -----------
 * No `Math.random`, and no `engineRandom` either — that is a shared session
 * PRNG, so two peers fed the same events would diverge. Every stochastic
 * decision here comes from `packHash01(entitySlot, tick)`, a pure integer hash,
 * so the same inputs produce the same wander on every machine. This is what
 * keeps `deterministic: true` honest on `getCapabilities()`.
 *
 * ZERO ALLOCATION
 * ---------------
 * The tick path touches only preallocated typed arrays. The one unavoidable
 * heap structure is the `entityId → slot` map, because a string cannot live in a
 * typed array; it is written on registration, not in the tick, and the tick
 * itself is a slot-indexed loop with no object creation, no array literals and
 * no closures.
 *
 * The role layer holds that line too. Two rules make it cheap rather than merely
 * tidy:
 *
 *   - Role CLOCKS tick on the 10 Hz sweep, while role QUERIES arrive once per
 *     rendered frame. A per-frame fire intent would be a 6x-too-fast spitter, so
 *     the intent is latched here and consumed on read — one latch, one read, and
 *     the rate is frame-rate independent without a second timer.
 *   - The two per-frame ports hand back a single shared scratch object. The
 *     caller owns it; nothing here allocates a `{x, y, z}` per call.
 */

import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';

// `FRONTIER_CROWD` is deliberately NOT imported. It was, and nothing in this file
// read it — the crowd solver it configures now lives in `FrontierCrowdSystem`,
// and every remaining mention of the name here is inside a comment. A live import
// for a value that is never used is a false claim about where the crowd
// behaviour is configured, and the next person to change a separation clamp
// would edit the wrong file.
import {
  FRONTIER_PACK,
  FRONTIER_PACK_ABILITY,
  FRONTIER_PACK_FLY,
  FRONTIER_PACK_RANGED,
  FRONTIER_PACK_ROLE,
  FRONTIER_PACK_SUPPORT,
  FrontierAiState,
} from './FrontierContracts';
import { PackRole, PACK_ROLE_COUNT, PACK_ROLE_LABELS } from './FrontierPackManifest';
import type { FrontierCrowdSystem } from './FrontierCrowdSystem';

// ─────────────────────────────────────────────────────────────────────────────
// Sizing
// ─────────────────────────────────────────────────────────────────────────────

const SYSTEM_ID = 'frontier.pack';

const MAX_MOBS = FRONTIER_PACK.maxMobs;
const MAX_PACKS = FRONTIER_PACK.maxPacks;

/** Sentinel for "no mob" / "no pack". Int32Array can hold -1 safely. */
const NO_SLOT = -1;
const NO_PACK = -1;

/** Frame stamp ceiling. Wraps at 65535 and is compared by inequality only. */
const FRAME_STAMP_MODULO = 65536;

// ─────────────────────────────────────────────────────────────────────────────
// Deterministic hash
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Pure integer hash → [0, 1). The only source of randomness in this system.
 *
 * Mixes the mob slot with the tick so a mob's wander evolves over time instead
 * of oscillating on a fixed per-mob constant, and stays a pure function of its
 * inputs so two peers agree without exchanging state.
 */
function packHash01(slot: number, tick: number): number {
  let h = Math.imul(slot + 1, 0x9e3779b1) ^ Math.imul(tick + 1, 0x85ebca6b);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2545f491);
  h ^= h >>> 13;
  h = Math.imul(h, 0x27d4eb2d);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// ─────────────────────────────────────────────────────────────────────────────
// Public surface
// ─────────────────────────────────────────────────────────────────────────────

/** A mob registration request. The pack system owns the returned slot. */
export interface FrontierPackMobInit {
  readonly entityId: string;
  readonly x: number;
  readonly z: number;
  /** The variant's full chase speed, so wander can be a fraction of it. */
  readonly chaseSpeed: number;
  /** Candidate for sentinel duty; the pack picks its own quota from these. */
  readonly sentinelCandidate?: boolean;
  /**
   * Was this mob seeded BY a pack, rather than being a district spawn that is
   * merely alive at the same time?
   *
   * Omitted or false means the mob belongs to no pack. That is the correct
   * state for a zone spawn, and it is load-bearing: the pack system otherwise
   * assigned packs by nearest anchor, so every district mob in the world adopted
   * whichever pack happened to exist. It was then governed by THAT pack's leash
   * — a 28 m circle centred 100 m from the mob — while its own leash was the
   * 150 m district it had spawned into. Aggro it once and the de-aggro tether
   * said "you are 100 m from your anchor", so it turned and walked to a pack it
   * had never joined, fighting its own leash the entire way.
   *
   * A packless mob has no tether and no home anchor, so it is never told to walk
   * anywhere. Its own leash, on the dummy, remains the only boundary it obeys.
   */
  readonly packMember?: boolean;
  /**
   * The boundary this mob may not leave, as the dummy system holds it.
   *
   * Supplied so idle movement can be planned INSIDE the leash rather than
   * discovered from outside it. A mob that picks a shuffle target and only then
   * finds out the target was illegal has already been snapped back and had its
   * path cleared — that snap is the teleport, and it is self-inflicted, not a
   * boundary the player should ever see a mob cross.
   *
   * Omitted, null, or radius 0 means unbounded, which is the correct state for
   * a hand-placed spawn that never opted into a zone.
   */
  readonly leash?: { x: number; z: number; radius: number } | null;
  /**
   * The template role this mob was spawned as, from `FrontierPackManifest`.
   *
   * The role is the pack's whole behavioural contract: it decides the speed
   * scale, the silhouette, the crowd weight, the health multiplier, and whether
   * the mob is airborne. Omitted means SWARMER, which is exactly the
   * historical behaviour for a zone spawn.
   */
  readonly role?: number;
  /**
   * Extra silhouette multiplier actually applied to the mesh at spawn, so the
   * crowd contact radius can follow the real body instead of the authored one.
   * Omitted means 1 (the role's own scale still applies).
   */
  readonly scale?: number;
  /**
   * Body class. Only meaningful for the flying role; recorded so the debug
   * surface can report a mismatch between the role and the mesh that was
   * actually built, which is the failure that looks like "the mask walks".
   */
  readonly enemyType?: 'default' | 'flyingMask';
  /**
   * Excludes the mob from the 2D crowd grid and from terrain seating.
   * @see {@link FrontierPackSystem.isAirborne}
   */
  readonly airborne?: boolean;
  /**
   * Per-mob push authority, overriding the state default. 0 or omitted uses
   * `FRONTIER_PACK.separationWeight[state]`. Tanks want high, kiting units low.
   */
  readonly separationWeight?: number;
}

/**
 * Specialist steering override.
 *
 * The single seam through which a new archetype injects a desired velocity.
 * Returning true means "answered" — the pack system's own steering is not
 * consulted, and the mob does not fall through to the dummy system's A* chase.
 *
 * `slot` is the stable per-mob index; use `entityId` for any per-archetype
 * lookup. The delegate must write a FINITE velocity: a non-finite value is
 * zeroed by the caller rather than trusted.
 */
export type FrontierPackSteerDelegate = (
  entityId: string,
  slot: number,
  state: FrontierAiState,
  x: number,
  z: number,
  out: { x: number; z: number },
) => boolean;

/**
 * Healing surface for the SUPPORT_SHAMAN role.
 *
 * Structural on purpose: the pack system lives in 2-systems and the health
 * records live on the dummy system's kernel, so the concrete implementation is
 * injected by the runtime director exactly like the player resolver. Absent,
 * shamans simply do not pulse — every other role is untouched.
 */
export interface FrontierPackHealPort {
  /**
   * Current hp as a fraction of max.
   *
   * @returns -1 when the entity is unknown to the health authority, which is
   * how a mob that died between two sweeps is skipped rather than healed.
   */
  getHealthRatio(entityId: string): number;
  /** Applies `amount` hp, clamped to max. Returns the amount actually applied. */
  heal(entityId: string, amount: number): number;
}

/**
 * Notified once per SUPPORT_SHAMAN aura pulse.
 *
 * Purely observational: the pack system never reads anything back, so the
 * presentation layer can be absent (an empty build, a headless test) with no
 * behavioural difference at all.
 *
 * @param healed how many mobs the pulse actually restored. Zero is a legitimate
 * pulse — every neighbour was already above the heal ceiling — and the
 * presentation is expected to skip it.
 */
export type FrontierSupportPulseObserver = (
  x: number,
  y: number,
  z: number,
  radius: number,
  healed: number,
) => void;

export interface FrontierPackSystemConfig {
  /**
   * Resolves the local player. A getter, not a captured entity: the player is
   * destroyed and recreated on every respawn.
   */
  getPlayer: () => { x: number; z: number } | null;
  enableLogging?: boolean;
  /**
   * Ground height at a world XZ, for the flying role's hover band.
   *
   * The same query `spawnDummy` applies when it seats a mob, so a mask hovers a
   * fixed 2.5-3.5 m above the ground it is actually seen against rather than
   * 2.5 m above wherever it happened to spawn. Optional: without it the flyer
   * falls back to the ground height cached at registration, which is exact on
   * flat terrain and merely approximate on a slope.
   */
  terrainHeightAt?: ((x: number, z: number) => number | undefined) | null;
  /**
   * Healing surface for SUPPORT_SHAMAN. See {@link FrontierPackHealPort}.
   * Absent means shamans do not pulse and no other role is affected.
   */
  healPort?: FrontierPackHealPort | null;
}

export interface FrontierPackSnapshot {
  readonly mobCount: number;
  readonly packCount: number;
  readonly passive: number;
  readonly sentinel: number;
  readonly alerting: number;
  readonly chasing: number;
  readonly attacking: number;
  /** Mobs that broke off a chase and are walking back to their anchor. */
  readonly returning: number;
  /** Mobs holding a ranged standoff ring. */
  readonly kiting: number;
  /** Mobs backing away from a target that got inside their flee radius. */
  readonly fleeing: number;
  /** Total unspent aggro tokens across all packs. */
  readonly tokensAvailable: number;
  /** Ripples served since construction — the shotgun-spam canary. */
  readonly ripplesServed: number;
  /** Ripples refused because the pack bucket was empty. */
  readonly ripplesRefused: number;
  readonly tick: number;
}

// ─────────────────────────────────────────────────────────────────────────────

export class FrontierPackSystem {
  private getPlayer: () => { x: number; z: number } | null;
  private readonly log: boolean;

  // ── Per-mob SoA ───────────────────────────────────────────────────────
  private readonly mobPackId = new Int16Array(MAX_MOBS);
  private readonly mobState = new Uint8Array(MAX_MOBS);
  private readonly mobWanderHeading = new Float32Array(MAX_MOBS);
  private readonly mobWanderTimer = new Uint8Array(MAX_MOBS);
  /**
   * Idle phase: 0 = standing still, 1 = mid-shuffle.
   *
   * A constant wander velocity is what made a pack look like a field of ice
   * hockey pucks — every mob was always moving in some direction, and a mob
   * pressed against its neighbours never settled. Alternating a motionless
   * phase with a short purposeful one is what makes a sleeping pack read as
   * asleep.
   *
   * Advanced once per sweep, not once per rendered frame, so the timings below
   * are in sweeps and stay independent of frame rate.
   */
  private readonly mobIdlePhase = new Uint8Array(MAX_MOBS);
  private readonly mobIdleTimer = new Uint8Array(MAX_MOBS);
  private readonly mobStepTargetX = new Float32Array(MAX_MOBS);
  private readonly mobStepTargetZ = new Float32Array(MAX_MOBS);
  /**
   * The mob's OWN leash, mirrored from the dummy record.
   *
   * Held here because the pack system is the only thing that decides WHERE an
   * idle mob walks, and it could not ask: a district mob belongs to no pack, so
   * it had no `packAnchor` to stay inside, and a mob picking a shuffle target
   * had no way to know the boundary it would be snapped across if it guessed
   * wrong. Guessing wrong is the teleport: the step target lands outside, the
   * dummy system's `applyLeash` yanks the mob back and wipes its path, and the
   * player sees a snap.
   *
   * Zero radius means "no boundary of its own" — a hand-placed spawn with no
   * leash — and the step is left unbounded, exactly as it was before.
   */
  private readonly mobLeashX = new Float32Array(MAX_MOBS);
  private readonly mobLeashZ = new Float32Array(MAX_MOBS);
  private readonly mobLeashRadius = new Float32Array(MAX_MOBS);
  /**
   * Airborne mobs are excluded from the 2D crowd grid entirely.
   *
   * A flying unit has no business being pushed around on the XZ plane by a
   * solver whose entire model is "bodies standing on the ground": it would be
   * shoved by walkers it passes over, and a pack of fliers would shove each
   * other through the air. Ground separation is meaningless for them, so they
   * simply do not enter the broadphase.
   *
   * The consequences are deliberate: an airborne mob receives no ground
   * separation nudge, and it is not a legal ripple target. Its motion is the
   * specialist delegate's job — see {@link setSteeringDelegate}.
   */
  private readonly mobAirborne = new Uint8Array(MAX_MOBS);
  /**
   * Template role, as `PackRole`. Stored as a byte so the per-tick dispatch is
   * an array index rather than a chain of integer compares.
   */
  private readonly mobRole = new Uint8Array(MAX_MOBS);
  /**
   * Silhouette multiplier actually applied at spawn, cached so the crowd
   * contact radius tracks the real body. Without this a 4.4 m brute occupies
   * the same 0.68 m circle as a grunt and the crowd visibly interpenetrates.
   */
  private readonly mobScale = new Float32Array(MAX_MOBS);
  /**
   * Flight state machine, `FLY_*` below. Only meaningful while airborne.
   *
   * A separate machine rather than extra `FrontierAiState` values on purpose:
   * the pack states describe INTENT (is it hunting?), the flight states
   * describe POSE (is it committed to a dive it cannot abort?). Collapsing the
   * two would make the state switch in `update()` ambiguous about whether a
   * mob teleporting into a dive should also flip its aggro state.
   */
  private readonly mobFlyState = new Uint8Array(MAX_MOBS);
  /** Countdown for TELEGRAPH / DIVE / CLIMB, in seconds. */
  private readonly mobFlyTimer = new Float32Array(MAX_MOBS);
  /** Hover-orbit phase, radians. Advanced every sweep. */
  private readonly mobFlyPhase = new Float32Array(MAX_MOBS);
  /**
   * Committed flight target. Re-latched at the end of a telegraph (the dive
   * point) so a player who sidesteps during the 0.4 s warning is genuinely
   * missed rather than tracked.
   */
  private readonly mobAimX = new Float32Array(MAX_MOBS);
  private readonly mobAimY = new Float32Array(MAX_MOBS);
  private readonly mobAimZ = new Float32Array(MAX_MOBS);
  /**
   * Last resolved world altitude of an airborne mob.
   *
   * Read by the dummy system when a flier is in the spatial-dormant tier,
   * which freezes the whole integration — without this a mask 100 m away would
   * snap down onto the terrain and hover there when it came back into range.
   */
  private readonly mobAltitude = new Float32Array(MAX_MOBS);
  /** Ranged cooldown, seconds. Counts down on the 10 Hz sweep. */
  private readonly mobFireTimer = new Float32Array(MAX_MOBS);
  /**
   * Ability-caster cooldown, seconds. Counts down on the 10 Hz sweep, exactly
   * like {@link mobFireTimer} and for exactly the same reason: this is the
   * RESERVATION gate, and it has to be swept rather than framed because the
   * decision it guards is a per-sweep decision.
   *
   * It is not the ability's cooldown. That one lives in GAS, keyed by
   * `${visualEntityId}::${abilityId}`, and it is the authority on whether the
   * impact may fire. This one only decides how often a mob may BEGIN winding up,
   * and the two are authored to the same 6 s precisely so neither can be the one
   * that silently eats a telegraph — see `FRONTIER_PACK_ABILITY.castCooldownSeconds`.
   */
  private readonly mobAbilityTimer = new Float32Array(MAX_MOBS);
  /**
   * One-shot cast intent, consumed by the first `resolveAbilityCast` call.
   *
   * Same shape and the same reason as {@link mobFirePending}: the timer is swept
   * at 10 Hz and the query arrives once per rendered frame, so a bare
   * `timer <= 0` test would fire six casts per cooldown at 60 fps. Latching the
   * intent here and clearing it on read makes the cast rate independent of frame
   * rate without a per-frame timer.
   */
  private readonly mobAbilityPending = new Uint8Array(MAX_MOBS);
  /**
   * Aim point latched at RESERVATION time, not at impact time.
   *
   * The whole point of a telegraph is that it can be beaten. Re-reading the
   * player's position when the shard actually leaves would make the wind-up a
   * formality and turn a readable threat back into an unavoidable hit — the
   * exact defect the melee swing's latched origin exists to avoid.
   */
  private readonly mobCastX = new Float32Array(MAX_MOBS);
  private readonly mobCastZ = new Float32Array(MAX_MOBS);
  /**
   * Distance that reservation was made at, squared, to avoid the sqrt.
   *
   * The pack side needs it to decide whether the mob is STILL in range after the
   * 0.55 s wind-up. Committing to a point the mob has since walked out of
   * produces a shard thrown at empty air from a mob that looks like it is
   * threatening you, which is the worst of both readings.
   */
  private readonly mobCastRangeSq = new Float32Array(MAX_MOBS);
  /**
   * One-shot fire intent, consumed by the first `resolveRangedFire` call.
   *
   * The cooldown is decremented on the 10 Hz sweep but the query arrives once
   * per RENDERED frame. A plain `timer <= 0` test would therefore fire six
   * projectiles per cooldown at 60 fps. Latching a flag here and clearing it on
   * read makes the rate independent of frame rate without a per-frame timer.
   */
  private readonly mobFirePending = new Uint8Array(MAX_MOBS);
  /** Support-pulse cooldown, seconds. */
  private readonly mobSupportTimer = new Float32Array(MAX_MOBS);
  /** Countdown while a flier stays engaged, so it disengages after a grace. */
  private readonly mobDisengageTimer = new Float32Array(MAX_MOBS);
  /** Per-mob ability ID: 0 = none (melee), 1 = caster ability. */
  private readonly mobAbilityId = new Uint8Array(MAX_MOBS);
  /**
   * Per-slot separation weight override, 0 meaning "use the state default".
   *
   * Lets a tank shove a swarm and a kiter slip through it without the pack
   * system needing a role table. The override is applied in
   * `fillCrowdFrame`, which is the single point where a mob's weight is read.
   */
  private readonly mobSeparationWeight = new Float32Array(MAX_MOBS);
  /**
   * Optional per-mob steering override, consulted before any built-in path.
   *
   * This is the extension seam for the monster-design agent: flight, kiting,
   * aura orbits and ranged spacing all inject a desired velocity here instead
   * of the pack system growing a branch per archetype.
   */
  private steeringDelegate: FrontierPackSteerDelegate | null = null;
  private readonly mobAlertTicks = new Uint8Array(MAX_MOBS);
  private readonly mobChaseSpeed = new Float32Array(MAX_MOBS);
  private readonly mobSlotX = new Float32Array(MAX_MOBS);
  private readonly mobSlotZ = new Float32Array(MAX_MOBS);
  /** Slots carried over from the previous frame, to catch despawns. */
  private readonly mobAlive = new Uint8Array(MAX_MOBS);
  /** Separation nudge resolved by the crowd pass, in m/s. */
  private readonly mobNudgeX = new Float32Array(MAX_MOBS);
  private readonly mobNudgeZ = new Float32Array(MAX_MOBS);
  /** Crowd index this mob occupied at the last fill, or -1. */
  private readonly mobCrowdIndex = new Int32Array(MAX_MOBS);
  /** Per-CROWD-INDEX ai state, for the aggro mask test. */
  private readonly crowdStateMask = new Uint8Array(MAX_MOBS);

  // ── Per-pack SoA ──────────────────────────────────────────────────────
  private readonly packAnchorX = new Float32Array(MAX_PACKS);
  private readonly packAnchorZ = new Float32Array(MAX_PACKS);
  private readonly packLeashRadius = new Float32Array(MAX_PACKS);
  /**
   * Per-pack de-aggro tether, in meters. A pack-template value rather than a
   * global constant, because a flying coven that dives 40 m past its anchor
   * needs a longer leash than a 15 m husk swarm or the mask would break off
   * mid-dive every time.
   */
  private readonly packMaxChase = new Float32Array(MAX_PACKS);
  private readonly packTokens = new Uint8Array(MAX_PACKS);
  private readonly packTokenAccumulator = new Float32Array(MAX_PACKS);
  private readonly packSentinelsAssigned = new Uint8Array(MAX_PACKS);
  private readonly packInUse = new Uint8Array(MAX_PACKS);
  //
  // PATROL: one shared waypoint cursor per PACK, deliberately not per mob.
  // A per-mob cursor would make every member walk its own circuit and the
  // group would fan out, which is the exact opposite of what makes a patrol
  // readable. See `patrolWaypointXZ`.
  private readonly packPatrolIndex = new Uint8Array(MAX_PACKS);
  /** Angular offset so two packs at the same radius are not in lockstep. */
  private readonly packPatrolPhase = new Float32Array(MAX_PACKS);
  /** Tick that last advanced this pack's cursor; see the sweep stamp below. */
  private readonly packPatrolStamp = new Int32Array(MAX_PACKS);
  private readonly patrolWpScratch = { x: 0, z: 0 };

  // ── Slot bookkeeping ──────────────────────────────────────────────────
  /** The only heap structure on the tick path: a string cannot be typed. */
  private readonly slotOfEntity = new Map<string, number>();
  /**
   * Slot → entity id. A free slot holds `undefined` rather than being spliced
   * out, because splicing would renumber every later slot and invalidate the
   * reverse index the crowd bridge keeps.
   */
  private readonly entityIdOfSlot: Array<string | undefined> = [];
  private readonly freeSlots: number[] = [];
  private mobCount = 0;
  private packCount = 0;

  /** Scratch for the neighbour walk. Sized to the ripple cap, never grown. */
  private readonly wakeScratch = new Int32Array(FRONTIER_PACK.maxRippleWakes);
  /**
   * Scratch for the shaman's heal pulse. Separate from `wakeScratch` because the
   * two have different caps (4 vs 12) and a shared buffer would silently cap the
   * heal at the ripple size.
   */
  private readonly supportScratch = new Int32Array(FRONTIER_PACK_SUPPORT.maxTargets);

  /**
   * Injected collaborators. All optional, all re-bindable — the frontier world
   * does not exist at phase-3 construction time, and the local player entity is
   * replaced on every respawn.
   */
  private terrainHeightAt: ((x: number, z: number) => number | undefined) | null;
  private healPort: FrontierPackHealPort | null;
  /**
   * Optional observer for the SUPPORT_SHAMAN aura, called once per pulse.
   *
   * A CALLBACK and not a `gameBus` emit, deliberately: this system declares
   * `usesEventBus: false`, and adding a bus emit to honour that flag would be
   * worse than adding the dependency at all. The seam is also narrower than an
   * event — the observer gets the pulse's world position and radius and nothing
   * else, so the presentation layer cannot reach back into AI state.
   *
   * It exists because a heal with no visual is indistinguishable from the game
   * ignoring your damage: the player watches a tank climb back up with nothing on
   * screen to explain it, and concludes the health system is broken.
   */
  private supportPulseObserver: FrontierSupportPulseObserver | null = null;

  private tick = 0;
  private systemContext: SystemContext | null = null;
  private disposed = false;

  // Diagnostics
  private countPassive = 0;
  private countSentinel = 0;
  private countAlerting = 0;
  private countChasing = 0;
  private countAttacking = 0;
  private countReturning = 0;
  private countKiting = 0;
  private countFleeing = 0;
  private countTokens = 0;
  private countRipplesServed = 0;
  private countRipplesRefused = 0;
  private countDives = 0;
  private countSupportPulses = 0;
  private countSupportHealed = 0;
  /**
   * Casts the pack side authorised, and casts it re-armed after an interrupt.
   *
   * `reserved` vs `interrupted` is the pair the cooldown-sync verification
   * actually needs. `reserved` alone only proves the 10 Hz gate opens; if
   * `interrupted` climbs at the same rate as `reserved`, the GAS side is
   * refusing every cast and the seam is quietly dead while the wind-ups keep
   * playing.
   */
  private countAbilityReserved = 0;
  private countAbilityInterrupted = 0;
  /** Live population per role, indexed by `PackRole`. For the F12 surface. */
  private readonly countByRole = new Uint16Array(PACK_ROLE_COUNT);

  constructor(config: FrontierPackSystemConfig) {
    this.getPlayer = config.getPlayer;
    this.log = config.enableLogging ?? false;
    this.terrainHeightAt = config.terrainHeightAt ?? null;
    this.healPort = config.healPort ?? null;
    this.mobCrowdIndex.fill(NO_SLOT);
    // Roles default to SWARMER, which is the pre-template behaviour, so an
  // uninitialised array is already the right answer.
    this.mobFlyState.fill(FLY_HOVER);
  }

  // ── Engine plumbing ────────────────────────────────────────────────────

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  /**
   * Rebinds the player resolver.
   *
   * A setter, not a constructor argument only, because the director owns the
   * world runtime and the local entity is created and destroyed across respawns
   * and mode changes. Phase 3 constructs this inert with `() => null`, and
   * until something calls this the sentinel alarm can never fire — `hasPlayer`
   * is false on every sweep, silently.
   */
  setPlayerResolver(resolver: () => { x: number; z: number } | null): void {
    this.getPlayer = resolver;
  }

  /**
   * Rebinds the terrain height query used by the flying role.
   *
   * Same contract as {@link setPlayerResolver}: the world's heightfield is only
   * installed once the frontier has actually been built, so the director sets
   * this on mode start rather than in the constructor.
   */
  setTerrainResolver(resolver: ((x: number, z: number) => number | undefined) | null): void {
    this.terrainHeightAt = resolver;
  }

  /**
   * Installs (or clears) the heal port the SUPPORT_SHAMAN role pulses through.
   */
  setHealPort(port: FrontierPackHealPort | null): void {
    this.healPort = port;
  }

  /**
   * Installs (or clears) the SUPPORT_SHAMAN pulse observer.
   *
   * @see FrontierSupportPulseObserver
   */
  setSupportPulseObserver(observer: FrontierSupportPulseObserver | null): void {
    this.supportPulseObserver = observer;
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: false,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      // Every stochastic input is packHash01(slot, tick). No Math.random, no
      // shared PRNG, no clock read: identical state yields identical wander.
      deterministic: true,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      systemId: SYSTEM_ID,
      mobCount: this.mobCount,
      packCount: this.packCount,
      states: {
        passiveWander: this.countPassive,
        sentinelWatch: this.countSentinel,
        alerting: this.countAlerting,
        chasing: this.countChasing,
        attacking: this.countAttacking,
        returning: this.countReturning,
        kiting: this.countKiting,
        fleeing: this.countFleeing,
      },
      roles: this.readRoleCounts(),
      flight: {
        airborne: this.countAirborne(),
        hover: this.countFlyPhase(FLY_HOVER),
        telegraph: this.countFlyPhase(FLY_TELEGRAPH),
        diving: this.countFlyPhase(FLY_DIVE),
        climbing: this.countFlyPhase(FLY_CLIMB),
        divesLaunched: this.countDives,
      },
      support: {
        pulses: this.countSupportPulses,
        healsApplied: this.countSupportHealed,
        hasHealPort: this.healPort !== null,
      },
      ability: {
        reserved: this.countAbilityReserved,
        interrupted: this.countAbilityInterrupted,
        abilityId: FRONTIER_PACK_ABILITY.abilityId,
        packCooldownSeconds: FRONTIER_PACK_ABILITY.castCooldownSeconds,
        windUpSeconds: FRONTIER_PACK_ABILITY.windUpSeconds,
        // `fired` / `gasRefused` live on the DUMMY side, not here: this system
        // never calls GAS, so it cannot know whether a reserved cast landed.
        // Compare this pack-side pair against `DummyEnemySystem.getAbilityCastStats()`
        // — `interrupted` here is what should track `interrupted` there, and the
        // pack timer must never be the reason a cast did not happen.
      },
      aggro: {
        tokensAvailable: this.countTokens,
        ripplesServed: this.countRipplesServed,
        ripplesRefused: this.countRipplesRefused,
        capacity: FRONTIER_PACK.aggroTokenCapacity,
        regenSeconds: FRONTIER_PACK.tokenRegenSeconds,
      },
      airborne: this.countAirborne(),
      hasSteeringDelegate: this.steeringDelegate !== null,
      buffers: {
        maxMobs: MAX_MOBS,
        maxPacks: MAX_PACKS,
        // 12 Float32 + Int16 + 5 Uint8 + Int32 per mob; 5 Float32 + 3 Uint8 per pack.
        mobBytes: MAX_MOBS * (12 * 4 + 2 + 5 + 4),
        packBytes: MAX_PACKS * (3 * 4 + 3),
      },
      tick: this.tick,
      hasPlayer: this.getPlayer() !== null,
    };
  }

  getSnapshot(): FrontierPackSnapshot {
    return {
      mobCount: this.mobCount,
      packCount: this.packCount,
      passive: this.countPassive,
      sentinel: this.countSentinel,
      alerting: this.countAlerting,
      chasing: this.countChasing,
      attacking: this.countAttacking,
      kiting: this.countKiting,
      fleeing: this.countFleeing,
      // Was missing from the snapshot entirely. It is the only number that proves
      // the de-aggro tether fired: a pack whose `chasing` drops to zero looks
      // identical to a pack that stopped thinking, and `returning` is the
      // difference between "they gave up" and "they broke off".
      returning: this.countReturning,
      tokensAvailable: this.countTokens,
      ripplesServed: this.countRipplesServed,
      ripplesRefused: this.countRipplesRefused,
      tick: this.tick,
    };
  }

  /**
   * Live population per role, as a plain object for the F12 surface.
   *
   * Keyed by the role LABEL rather than the numeric value: the console reader
   * has no access to `PackRole`, so `{ TANK_BRUTE: 5 }` is the only form of
   * this that is usable without the module in scope.
   */
  getRoleCounts(): Record<string, number> {
    return this.readRoleCounts();
  }

  /**
   * Read-only accessor for a mob's role, or -1 when it is not tracked.
   *
   * The spawner and the debug surface both need to confirm that a spawned
   * template produced the roles it asked for; without this, a typo in a
   * `PackRole` value would silently spawn a pack of grunts.
   */
  getRole(entityId: string): number {
    const slot = this.slotOfEntity.get(entityId);
    return slot === undefined ? -1 : this.mobRole[slot];
  }

  /**
   * Has this mob noticed the player?
   *
   * Answered from the state machine rather than from distance to the player,
   * because "is it awake" and "is it near you" come apart in two cases a player
   * will notice. A mob that has lost the player and is walking back to its
   * anchor under the de-aggro tether is still RIGHT THERE — every proximity test
   * would keep its arms up while it leaves — and a packless district mob with no
   * state machine at all is chased by the dummy system's own AI from spawn, so
   * it is genuinely awake whatever any pack thinks.
   *
   * Both non-woken states, and only those, mean "not aggro": PASSIVE_WANDER is
   * the sleeping mob and SENTINEL_WATCH is the one on watch. Everything else —
   * ALERTING, CHASING, ATTACKING, KITING, FLEE — means the mob is engaged with
   * the player, and a sentinel that has actually raised the alarm reads as awake
   * because it has.
   *
   * Returns false for an untracked mob rather than throwing: the visual layer
   * asks this per mob per frame and a stale entity id is a normal thing for a
   * despawn to hand it.
   */
  isAggro(entityId: string): boolean {
    const slot = this.slotOfEntity.get(entityId);
    if (slot === undefined) return false;
    const state = this.mobState[slot];
    return state !== FrontierAiState.PASSIVE_WANDER && state !== FrontierAiState.SENTINEL_WATCH;
  }

  private readRoleCounts(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (let role = 0; role < PACK_ROLE_COUNT; role += 1) {
      counts[PACK_ROLE_LABELS[role]] = this.countByRole[role];
    }
    return counts;
  }

  private countFlyPhase(phase: number): number {
    let count = 0;
    for (let slot = 0; slot < this.entityIdOfSlot.length; slot += 1) {
      if (this.entityIdOfSlot[slot] === undefined) continue;
      // The airborne guard is load-bearing: a GROUNDED slot also reads
      // `FLY_HOVER`, because zero is the initial value of the array and a
      // swarmer never writes it. Counting without the guard would report
      // every grunt in the pack as a hovering mask.
      if (this.mobAirborne[slot] !== 1) continue;
      if (this.mobFlyState[slot] === phase) count += 1;
    }
    return count;
  }

  dispose(): void {
    this.disposed = true;
    this.slotOfEntity.clear();
    this.entityIdOfSlot.length = 0;
    this.freeSlots.length = 0;
    this.mobCount = 0;
    this.packCount = 0;
    this.packInUse.fill(0);
    this.steeringDelegate = null;
    this.healPort = null;
    this.terrainHeightAt = null;
    this.countByRole.fill(0);
  }

  // ── Packs ─────────────────────────────────────────────────────────────

  /**
   * Creates a pack anchor. Returns the pack id, or -1 when the table is full.
   *
   * A full pack table is reported rather than silently merged, because merging
   * two packs would make one leash fight the other and neither would hold.
   *
   * FREE SLOTS ARE REUSED. The table is a fixed 64 entries and `packCount` is a
   * high-water mark, not a live count, so a session that spawns and tears down
   * more than 64 packs — which the F12 hook and any editor trigger make trivial
   * — would otherwise exhaust the table permanently and start refusing packs
   * for the rest of the session. Recycling is what makes the pack table a pool
   * rather than a session-long allocator.
   */
  createPack(
    x: number,
    z: number,
    // EXPLICIT `: number` ON BOTH. `FRONTIER_PACK` is `as const`, so
    // `leashRadiusMeters` has a LITERAL type (currently `20`, raised from `15`
    // when the spawn disc widened), and TypeScript infers a parameter's type
    // from its default value — which made the parameter the literal rather than
    // `number`. Every caller that computed a leash at runtime was then a type
    // error, and the error pointed at the CALLER, not at the declaration that
    // caused it.
    //
    // The literal is deliberately not spelled out here: it is the tuning value's
    // business, and duplicating it in a comment is how the "15" in this comment
    // survived the retune to 20.
    leashRadius: number = FRONTIER_PACK.leashRadiusMeters,
    maxChaseDistance: number = FRONTIER_PACK.maxChaseRadiusMeters,
  ): number {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return NO_PACK;
    const packId = this.allocatePackSlot();
    if (packId === NO_PACK) return NO_PACK;

    const radius = Number.isFinite(leashRadius) && leashRadius > 0
      ? leashRadius
      : FRONTIER_PACK.leashRadiusMeters;
    // MUST be strictly greater than the leash: a pack that breaks off at the
    // leash would immediately re-trip the check on its own next step, so a
    // chasing mob would flip RETURNING -> CHASING every sweep and cover no
    // ground at all. Clamped up rather than trusted.
    const tether = Number.isFinite(maxChaseDistance) && maxChaseDistance > radius
      ? maxChaseDistance
      : radius + 1;

    this.packInUse[packId] = 1;
    this.packAnchorX[packId] = x;
    this.packAnchorZ[packId] = z;
    this.packLeashRadius[packId] = radius;
    this.packMaxChase[packId] = tether;
    this.packTokens[packId] = FRONTIER_PACK.aggroTokenCapacity;
    this.packTokenAccumulator[packId] = 0;
    this.packSentinelsAssigned[packId] = 0;
    //
    // Patrol cursor. A RECYCLED pack slot is a NEW pack, so the circuit starts
    // at its first leg and the stamp is set where no tick can equal it —
    // otherwise a first sweep landing on tick 0 would be mistaken for "already
    // advanced" and the cursor would never move. The phase is derived from the
    // id, which is assigned deterministically by `allocatePackSlot`, so two
    // peers holding the same pack table agree on every waypoint.
    this.packPatrolIndex[packId] = 0;
    this.packPatrolPhase[packId] = packHash01(packId, 0x9e37) * Math.PI * 2;
    this.packPatrolStamp[packId] = -1;
    return packId;
  }

  /** First free pack slot, extending the table if there is room. */
  private allocatePackSlot(): number {
    for (let packId = 0; packId < this.packCount; packId += 1) {
      if (this.packInUse[packId] === 0) return packId;
    }
    if (this.packCount >= MAX_PACKS) return NO_PACK;
    const packId = this.packCount;
    this.packCount += 1;
    return packId;
  }

  /**
   * Frees a pack anchor so the slot can be handed to the next `createPack`.
   *
   * Called from the spawner's teardown, which is why it exists at all: the
   * mob teardown is driven by the dummy system, which knows about entities and
   * meshes but nothing about pack anchors, so without this the anchors leaked
   * and the 64-slot table drained away over a long session.
   *
   * Any mob still pointing at this pack is detached rather than left dangling.
   * Those mobs are despawned moments later by `despawnDummiesBySource`, and the
   * next `endMobSync` reclaims their slots — but a slot that survived even one
   * sweep with a stale `packId` would keep walking toward a recycled anchor
   * that now belongs to a different, possibly distant pack.
   *
   * @returns how many mobs were detached.
   */
  releasePack(packId: number): number {
    if (packId < 0 || packId >= this.packCount) return 0;
    if (this.packInUse[packId] === 0) return 0;
    this.packInUse[packId] = 0;
    this.packTokens[packId] = 0;
    this.packTokenAccumulator[packId] = 0;
    this.packSentinelsAssigned[packId] = 0;
    //
    // Reset WITH the rest of the pack's bookkeeping, for the same reason the
    // mobs are detached below: `releasePack` hands this slot to the next
    // `createPack`. A cursor left behind would start the successor mid-circuit,
    // which is the stale-anchor hazard the docblock above names, one field over.
    this.packPatrolIndex[packId] = 0;
    this.packPatrolStamp[packId] = -1;

    let detached = 0;
    for (let slot = 0; slot < this.entityIdOfSlot.length; slot += 1) {
      if (this.entityIdOfSlot[slot] === undefined) continue;
      if (this.mobPackId[slot] !== packId) continue;
      this.mobPackId[slot] = NO_PACK;
      // EVERY state, not just SENTINEL_WATCH.
      //
      // Releasing a pack withdraws the two things a committed mob was relying
      // on: the anchor it was measured against and the territory it was
      // measured in. A mob left in CHASING has neither — `isBeyondChaseRadius`
      // answers false forever for a packless mob, and the tether that would
      // have brought it home is the thing that was just released. It charges
      // indefinitely at a target it can never break off from.
      //
      // Sentinels were the only state demoted here, which left exactly the mob
      // that had the most invested in the pack as the one that hung on longest.
      //
      // The state counters are not touched: `releasePack` is called from outside
      // `update()`, which zeroes them at the top of every sweep.
      this.mobState[slot] = FrontierAiState.PASSIVE_WANDER;
      detached += 1;
    }
    return detached;
  }

  getPackAnchor(packId: number): { x: number; z: number; radius: number } | null {
    if (packId < 0 || packId >= this.packCount || this.packInUse[packId] === 0) return null;
    return {
      x: this.packAnchorX[packId],
      z: this.packAnchorZ[packId],
      radius: this.packLeashRadius[packId],
    };
  }

  // ── Mob registration ──────────────────────────────────────────────────

  /**
   * Registers or refreshes a mob. Returns its stable slot, or -1 when the
   * population is full.
   *
   * Refreshing is the common case: a mob keeps its slot (and therefore its
   * wander heading, state and pack) for its whole life, so nothing resets when
   * it is merely re-observed.
   */
  syncMob(init: FrontierPackMobInit): number {
    if (this.disposed) return NO_SLOT;
    if (!Number.isFinite(init.x) || !Number.isFinite(init.z)) return NO_SLOT;

    const existing = this.slotOfEntity.get(init.entityId);
    const slot = existing ?? this.allocateSlot();
    if (slot === NO_SLOT) return NO_SLOT;
    const fresh = existing === undefined;

    if (fresh) {
      // Fresh mob: give it a pack and an opening heading. The heading is hashed
      // from the slot so a spawn order change does not reshuffle the crowd.
      this.entityIdOfSlot[slot] = init.entityId;
      this.mobSlotX[slot] = init.x;
      this.mobSlotZ[slot] = init.z;
      // Provenance, not proximity. A district mob that borrowed the nearest pack
      // was governed by a leash centred somewhere it had never belonged, and the
      // de-aggro tether then walked it there permanently; see
      // `FrontierPackMobInit.packMember`.
      this.mobPackId[slot] = init.packMember === true ? this.nearestPackId(init.x, init.z) : NO_PACK;
      this.mobState[slot] = FrontierAiState.PASSIVE_WANDER;
      this.mobWanderHeading[slot] = packHash01(slot, 0) * Math.PI * 2;
      this.mobWanderTimer[slot] = this.retargetTicks(slot);
      // Start motionless, standing for a hashed 4-8 s before the first shuffle,
      // so a freshly spawned pack does not fan outward on frame one.
      this.mobIdlePhase[slot] = PHASE_STAND;
      this.mobIdleTimer[slot] = this.sweepsBetween(
        FRONTIER_PACK.idleStandSecondsMin,
        FRONTIER_PACK.idleStandSecondsMax,
        slot,
        0x51ed,
      );
      this.mobStepTargetX[slot] = init.x;
      this.mobStepTargetZ[slot] = init.z;
      this.mobAlertTicks[slot] = 0;
      this.mobCrowdIndex[slot] = NO_SLOT;
      this.mobNudgeX[slot] = 0;
      this.mobNudgeZ[slot] = 0;
      this.mobAlive[slot] = 0;
      this.slotOfEntity.set(init.entityId, slot);
      this.mobCount += 1;
      this.maybePromoteSentinel(slot, init.sentinelCandidate === true);
    }

    // Role FIRST, then speed: a variant that declares no intrinsic speed has to
    // take its base from the role, and the role is not resolved until
    // `applyRole` has run. The previous order forced a hardcoded `?? 1` in front
    // of it, which is how a `moveSpeed: 0` on the caster body became a silent
    // 1 m/s for every shaman, kiter and mask in the game.
    this.applyRole(slot, init, fresh);
    const variantSpeed = init.chaseSpeed;
    this.mobChaseSpeed[slot] = Number.isFinite(variantSpeed) && variantSpeed > 0
      ? variantSpeed
      : FRONTIER_PACK_ROLE.baseSpeed[this.mobRole[slot]];
    this.mobSlotX[slot] = init.x;
    this.mobSlotZ[slot] = init.z;
    // Mirrored on every sync, not only at registration: a mob that is adopted by
    // a pack mid-session, or re-leashed by an editor change, must not keep aiming
    // its shuffle at a boundary it no longer has.
    const leash = init.leash;
    this.mobLeashX[slot] = leash && Number.isFinite(leash.x) ? leash.x : 0;
    this.mobLeashZ[slot] = leash && Number.isFinite(leash.z) ? leash.z : 0;
    this.mobLeashRadius[slot] = leash && Number.isFinite(leash.radius) && leash.radius > 0
      ? leash.radius
      : 0;
    this.mobAlive[slot] = 1;
    return slot;
  }

  /**
   * Binds a mob's template role and initialises every per-role timer.
   *
   * Re-run on every sync rather than only at registration, so a role change
   * (an airborne promotion, a template hot-swap in the editor) takes effect on
   * the next sweep without the mob losing its slot, its pack, or its wander
   * history.
   *
   * Everything here is written from constants and the registration payload —
   * no allocation, no clock, no RNG — so it is safe on the tick path.
   *
   * @param fresh true when the slot was just allocated. A fresh slot always
   * takes the initialiser path, even for the SWARMER role whose stored value is
   * already 0 — otherwise the role census would silently omit every grunt in the
   * pack, which is exactly the number an author checking their template wants
   * to see.
   */
  private applyRole(slot: number, init: FrontierPackMobInit, fresh: boolean): void {
    const rawRole = init.role;
    const role = typeof rawRole === 'number' && rawRole >= 0 && rawRole < PACK_ROLE_COUNT
      ? rawRole
      : PackRole.SWARMER;
    const previousRole = this.mobRole[slot];
    this.mobRole[slot] = role;

    const rawScale = init.scale;
    this.mobScale[slot] = typeof rawScale === 'number' && Number.isFinite(rawScale) && rawScale > 0
      ? rawScale
      : 1;

    // Airborne is DERIVED from the role, so a template cannot hand a
    // ground-seated husk to the flier's motion path by forgetting a flag. An
    // explicit `airborne` still wins, because a scripted phase change (a
    // stalker that ends its ground phase in flight) is not expressible as a
    // role change.
    const flies = FRONTIER_PACK_ROLE.flies[role] === true;
    this.mobAirborne[slot] = init.airborne === true || flies ? 1 : 0;

    // Ability ID: caster roles (shaman, kiter, flying) get the frost lance;
    // melee roles (swarmer, tank) get 0. This is the CASTER GATE read by
    // `reserveAbilityCast` — an archetype with no abilityId is a melee body
    // and never reserves a cast.
    this.mobAbilityId[slot] =
      role === PackRole.SUPPORT_SHAMAN ||
      role === PackRole.RANGED_KITER ||
      role === PackRole.FLYING_HARASSER
        ? 1
        : 0;

    // An explicit weight overrides the role's multiplier entirely, so a scripted
    // archetype can be "heavy for a reason" that is not a template role. 0 (or
    // absent) means "use the role profile".
    const override = init.separationWeight;
    this.mobSeparationWeight[slot] =
      typeof override === 'number' && Number.isFinite(override) && override > 0 ? override : 0;

    if (fresh || previousRole !== role) {
      this.countByRole[previousRole] = fresh
        ? 0
        : Math.max(0, this.countByRole[previousRole] - 1);
      this.countByRole[role] += 1;
      // Timers are per-role, so a role change invalidates every one of them.
      // Leaving a stale dive timer armed on a mob that just became a tank would
      // make the tank sprint at 2.2x chase speed for a tenth of a second.
      this.mobFlyState[slot] = FLY_HOVER;
      this.mobFlyTimer[slot] = 0;
      this.mobFireTimer[slot] = 0;
      this.mobFirePending[slot] = 0;
      this.mobAbilityTimer[slot] = 0;
      this.mobAbilityPending[slot] = 0;
      this.mobCastRangeSq[slot] = 0;
      this.mobSupportTimer[slot] = 0;
      this.mobDisengageTimer[slot] = 0;
    }

    // Hover phase is hashed from the slot so two masks never orbit in lockstep,
    // and a re-registered mob keeps its own phase rather than snapping to 0.
    if (fresh && this.mobFlyPhase[slot] === 0) {
      this.mobFlyPhase[slot] = packHash01(slot, 0x1f3d) * Math.PI * 2;
    }
    // Stagger the first pulse and the first shot across the population, so a
    // freshly spawned coven does not fire ten shots on the same frame. Gated on
    // `fresh` rather than on "timer is zero": a passive spitter's cooldown is
    // pinned at zero by the state gate, and re-rolling it every sweep would
    // mean the stagger was re-rolled with it.
    if (fresh) {
      this.mobFireTimer[slot] = packHash01(slot, 0x77b1) * FRONTIER_PACK_RANGED.fireIntervalSeconds;
      this.mobSupportTimer[slot] = packHash01(slot, 0x2c9e) * FRONTIER_PACK_SUPPORT.pulseIntervalSeconds;
      // Same reason as the two above, and the most important of the three for
      // this prototype: without a stagger every husk in a freshly spawned pack
      // reaches 0 on the same sweep, and the field opens with 50 simultaneous
      // wind-ups. That reads as one enormous attack rather than as fifty mobs
      // with a cooldown between them, and it would also be the first thing the
      // cooldown-sync verification sees — a burst that says nothing about
      // whether the gate works.
      this.mobAbilityTimer[slot] = packHash01(slot, 0x3d1f) * FRONTIER_PACK_ABILITY.castCooldownSeconds;
    }
    // Initial altitude is the cached ground height plus the band floor, so the
    // very first `resolveFlyMotion` before any sweep already has a sane value.
    this.mobAltitude[slot] = this.resolveGroundHeight(init.x, init.z, 0) + FRONTIER_PACK_FLY.hoverMinHeight;
  }

  private allocateSlot(): number {
    const recycled = this.freeSlots.pop();
    if (recycled !== undefined) return recycled;
    if (this.entityIdOfSlot.length >= MAX_MOBS) return NO_SLOT;
    return this.entityIdOfSlot.length;
  }

  /**
   * Promotes a candidate to sentinel duty while the pack is below quota.
   *
   * The quota is per pack and the counter is decremented again in
   * `endMobSync` when a sentinel dies, so a pack that loses its watchers will
   * promote replacements instead of slowly going blind.
   */
  private maybePromoteSentinel(slot: number, candidate: boolean): void {
    if (!candidate) return;
    const packId = this.mobPackId[slot];
    if (packId === NO_PACK) return;
    if (this.packSentinelsAssigned[packId] >= FRONTIER_PACK.sentinelsPerPack) return;
    this.packSentinelsAssigned[packId] += 1;
    this.mobState[slot] = FrontierAiState.SENTINEL_WATCH;
  }

  private nearestPackId(x: number, z: number): number {
    let best = NO_PACK;
    let bestSq = Infinity;
    for (let packId = 0; packId < this.packCount; packId += 1) {
      if (this.packInUse[packId] === 0) continue;
      const dx = x - this.packAnchorX[packId];
      const dz = z - this.packAnchorZ[packId];
      const sq = dx * dx + dz * dz;
      if (sq < bestSq) {
        bestSq = sq;
        best = packId;
      }
    }
    return best;
  }

  /**
   * Frees every mob not marked alive by `syncMob` this frame.
   *
   * Called once at the end of the population sync. The stamp is an inequality
   * test rather than a comparison against a stored frame number, so the
   * 16-bit wrap can never make a stale mob look current.
   */
  endMobSync(): void {
    for (let slot = 0; slot < this.entityIdOfSlot.length; slot += 1) {
      // The id check is the guard, not the alive flag: freeing already clears
      // the id, so a second endMobSync in the same frame is a no-op instead of
      // pushing a duplicate onto the free list and handing the same slot out
      // twice.
      if (this.entityIdOfSlot[slot] === undefined) continue;
      if (this.mobAlive[slot] === 1) continue;
      const entityId = this.entityIdOfSlot[slot];
      if (entityId !== undefined) this.slotOfEntity.delete(entityId);
      // Give the sentinel quota its seat back, so a surviving candidate can be
      // promoted once the pack has room again.
      if (this.mobState[slot] === FrontierAiState.SENTINEL_WATCH) {
        const packId = this.mobPackId[slot];
        if (packId !== NO_PACK && this.packSentinelsAssigned[packId] > 0) {
          this.packSentinelsAssigned[packId] -= 1;
        }
      }
      this.entityIdOfSlot[slot] = undefined;
      this.mobPackId[slot] = NO_PACK;
      this.mobState[slot] = FrontierAiState.PASSIVE_WANDER;
      this.mobCrowdIndex[slot] = NO_SLOT;
      this.mobNudgeX[slot] = 0;
      this.mobNudgeZ[slot] = 0;
      this.mobAlive[slot] = 0;
      this.mobAirborne[slot] = 0;
      this.mobSeparationWeight[slot] = 0;
      this.mobScale[slot] = 1;
      this.mobFlyState[slot] = FLY_HOVER;
      this.mobFlyTimer[slot] = 0;
      this.mobFlyPhase[slot] = 0;
      this.mobFireTimer[slot] = 0;
      this.mobFirePending[slot] = 0;
      this.mobAbilityTimer[slot] = 0;
      this.mobAbilityPending[slot] = 0;
      this.mobCastRangeSq[slot] = 0;
      this.mobSupportTimer[slot] = 0;
      this.mobDisengageTimer[slot] = 0;
      this.mobAltitude[slot] = 0;
      this.countByRole[this.mobRole[slot]] = this.countByRole[this.mobRole[slot]] > 0
        ? this.countByRole[this.mobRole[slot]] - 1
        : 0;
      this.mobRole[slot] = PackRole.SWARMER;
      this.freeSlots.push(slot);
      this.mobCount -= 1;
    }
  }

  // ── Queries used by the dummy movement step ───────────────────────────

  /** The mob slot for an entity, or -1. */
  getSlot(entityId: string): number {
    return this.slotOfEntity.get(entityId) ?? NO_SLOT;
  }

  /**
   * The Y yaw a mob should present, or null to let the visual layer keep its
   * default of facing the player.
   *
   * A milling mob that snaps its head toward the player is the single most
   * obvious tell that it is not actually thinking: fifty of them stare at you
   * like statues. A mob that is only going to notice you when you are close
   * should be looking where it is walking until then.
   *
   * CHASING and ATTACKING return null on purpose — those SHOULD face the
   * player, and that is the existing visual behaviour worth keeping.
   */
  getFacingYaw(entityId: string): number | null {
    const slot = this.slotOfEntity.get(entityId);
    if (slot === undefined) return null;
    // Same rule as `getWanderVelocity`: a mob this system does not own has no
    // pack state, so it has no opinion on where to look.
    //
    // Without this the override kept answering for a horde mob, whose
    // `mobWanderHeading` is only a default seeded from where it spawned. The mob
    // would then walk straight at the player while staring off at some unrelated
    // bearing — moving correctly and looking broken, which is a harder bug to
    // read than either half of it on its own. `null` hands the yaw back to the
    // visual layer, whose default of facing the player is what a chasing mob
    // wants anyway.
    if (this.mobPackId[slot] === NO_PACK) return null;
    const state = this.mobState[slot];
    if (state === FrontierAiState.PASSIVE_WANDER
      || state === FrontierAiState.SENTINEL_WATCH
      || state === FrontierAiState.ALERTING
      || state === FrontierAiState.RETURNING
      || state === FrontierAiState.KITING
      || state === FrontierAiState.FLEE) {
      // Matches the visual layer's convention, which computes yaw as
      // atan2(dx, dz) toward the player. The wander velocity is
      // (cos h, sin h) on (x, z), so the same formula inverts cleanly.
      const heading = this.mobWanderHeading[slot];
      return Math.atan2(Math.cos(heading), Math.sin(heading));
    }
    return null;
  }

  /**
   * Promotes a mob to ATTACKING.
   *
   * Only a mob that is ALREADY chasing can be promoted. A wanderer standing
   * next to the player must never be promoted by proximity — that would undo
   * the entire point of the pack states and collapse back to "everyone
   * converges the moment the player exists".
   */
  markAttacking(entityId: string): void {
    const slot = this.slotOfEntity.get(entityId);
    if (slot === undefined) return;
    const state = this.mobState[slot];
    if (state !== FrontierAiState.CHASING && state !== FrontierAiState.ATTACKING) return;
    this.mobState[slot] = FrontierAiState.ATTACKING;
  }

  /** Current AI state, or -1 when the entity is not tracked. */
  getAiState(entityId: string): number {
    const slot = this.slotOfEntity.get(entityId);
    return slot === undefined ? -1 : this.mobState[slot];
  }

  /**
   * True when this mob is allowed to deal melee damage.
   *
   * Unknown entities answer true: a mob the pack system has not registered has
   * no role, and the caller's contract is that an absent answer means "nothing
   * to say, keep your existing behaviour". Returning false for an unknown id
   * would silently make every unregistered mob harmless.
   *
   * Only the support role is excluded. Everything else, in every state, swings —
   * a mob that is asleep and a mob that is charging both hurt you, and the
   * caller already gates on range and its own cooldown.
   */
  dealsMeleeDamage(entityId: string): boolean {
    const slot = this.slotOfEntity.get(entityId);
    if (slot === undefined) return true;
    return this.mobRole[slot] !== PackRole.SUPPORT_SHAMAN;
  }

  /**
   * True when the mob is moving on pack business rather than hunting, and must
   * not run the dummy system's chase branch.
   *
   * This is the seam that stops fifty mobs converging the instant the player is
   * seen: a passive mob is handed a wander velocity instead of a target.
   *
   * Includes RETURNING: a mob walking home is on pack business, and letting it
   * fall through to the chase branch would make it turn back toward the player
   * the instant it left the chase radius.
   */
  isWandering(entityId: string): boolean {
    const state = this.getAiState(entityId);
    return state === FrontierAiState.PASSIVE_WANDER
      || state === FrontierAiState.SENTINEL_WATCH
      || state === FrontierAiState.RETURNING
      || state === FrontierAiState.KITING
      || state === FrontierAiState.FLEE;
  }

  /**
   * Installs (or clears) the specialist steering delegate.
   *
   * Called once at wiring time, not per mob, so the per-frame call is a
   * reference read rather than a store.
   */
  setSteeringDelegate(delegate: FrontierPackSteerDelegate | null): void {
    this.steeringDelegate = delegate;
  }

  /**
   * True when this mob is airborne, and therefore not in the ground grid.
   *
   * Read by the dummy system to skip terrain re-seating: an airborne unit's
   * altitude is its own business, and snapping it to a ground sample is what
   * makes a flier appear to be walking through the floor.
   */
  isAirborne(entityId: string): boolean {
    const slot = this.slotOfEntity.get(entityId);
    return slot === undefined ? false : this.mobAirborne[slot] === 1;
  }

  /** True when any mob is currently airborne, for the debug snapshot. */
  countAirborne(): number {
    let count = 0;
    for (let slot = 0; slot < this.entityIdOfSlot.length; slot += 1) {
      if (this.entityIdOfSlot[slot] !== undefined && this.mobAirborne[slot] === 1) count += 1;
    }
    return count;
  }

  /**
   * A velocity that keeps the mob OUT of the dummy system's chase branch, and
   * therefore out of A* entirely.
   *
   * Covers four states, not one:
   *   PASSIVE_WANDER  stand-and-shuffle around the leash
   *   SENTINEL_WATCH  the same, but watching
   *   ALERTING        shouting — held to a crawl until the stagger elapses
   *   RETURNING       walking home, aimed straight at the anchor
   *
   * ALERTING is the case that matters for cost. Returning false for it would
   * drop the mob back into the chase branch, which repaths on its own timer —
   * so every woken neighbour would burn a graph query during exactly the
   * window that makes the group read as a wedge.
   *
   * @returns false when the mob should run its normal chase logic.
   */
  /**
   * The patrol waypoint `index` steps of a pack's circuit, written into `out`.
   *
   * PURE: a function of the anchor, the leash radius and the index alone — no
   * clock, no accumulator, no allocation. Two peers holding the same pack state
   * therefore compute the same point, and a member desynced for a second
   * rejoins on its next sweep instead of drifting further off.
   *
   * The radius is the LEASH radius scaled by `patrolRadiusScale`, which is below
   * 1 by construction, so a waypoint is always strictly inside the circle
   * `applyLeash` clamps to. A waypoint on the boundary would be cancelled by the
   * very clamp that keeps the mob inside its territory.
   */
  private patrolWaypointXZ(packId: number, index: number, out: { x: number; z: number }): void {
    const points = FRONTIER_PACK.patrolPoints;
    const angle = ((index % points) / points) * Math.PI * 2 + this.packPatrolPhase[packId];
    const radius = this.packLeashRadius[packId] * FRONTIER_PACK.patrolRadiusScale;
    out.x = this.packAnchorX[packId] + Math.cos(angle) * radius;
    out.z = this.packAnchorZ[packId] + Math.sin(angle) * radius;
  }

  getWanderVelocity(entityId: string, scratch: { x: number; z: number }): boolean {
    const slot = this.slotOfEntity.get(entityId);
    if (slot === undefined) return false;
    const state = this.mobState[slot];

    // A specialist delegate (the monster-design agent's flight, kiting, aura
    // steering) gets first refusal. It is the single seam through which a new
    // archetype injects a velocity WITHOUT the pack system needing to know the
    // archetype exists, and without the mob falling through to A* — a delegate
    // that returns true has answered, and the standard path is not consulted.
    const delegate = this.steeringDelegate;
    if (delegate && delegate(entityId, slot, state, this.mobSlotX[slot], this.mobSlotZ[slot], scratch)) {
      return writeFinite(scratch);
    }

    // A MOB THIS SYSTEM DOES NOT OWN GETS NO ANSWER.
    //
    // `syncMob` registers every living dummy, not just the pack's own: a mob
    // spawned by anything else — a horde wave ring, `spawnArmy`, a hand-placed
    // editor marker — arrives with `packMember: false`, which is stored as
    // `NO_PACK` alongside the default `PASSIVE_WANDER`. The state is the default
    // because it was the right default for a pack; it says nothing about a mob
    // that has no pack, no anchor, no roster and no wake path.
    //
    // Answering for it anyway is what froze the horde. `PASSIVE_WANDER` below
    // returns `(0, 0)` with `true` for the standing phase — correctly, for a
    // sleeper in a pack — and `true` is a claim on the movement, so the dummy
    // system takes it and SKIPS ITS OWN A* CHASE ENTIRELY. A horde mob frozen in
    // its spawn ring is therefore permanent, not stuttering: it never repaths,
    // never re-targets, and the only thing that can restart it is a wake the
    // horde has no way to deliver. `RETURNING` already guards exactly this with
    // its own `NO_PACK` check; this branch was simply missing it.
    //
    // `false` is the honest answer: "no opinion", which hands the mob back to the
    // chase logic that every untracked mob has always run. That is why the
    // pack gate is documented as leaving an untracked mob unaffected — this
    // guard is what makes that true.
    //
    // It sits after the delegate so a specialist archetype keeps its seam even
    // for a packless mob.
    if (this.mobPackId[slot] === NO_PACK) return false;

    if (state === FrontierAiState.PASSIVE_WANDER || state === FrontierAiState.SENTINEL_WATCH) {
      // PATROL. See `FRONTIER_PACK.patrolEnabled`.
      //
      // PASSIVE_WANDER ONLY, never SENTINEL_WATCH — the two share this branch
      // only because they share "not aggro". A sentinel is watching, and a beat
      // would contradict the state's entire reason to exist.
      //
      // The cursor lives on the PACK, so every member steers at the same leg and
      // the group arrives as a body. A per-mob cursor would fan the pack out and
      // leave the patrol unreadable, which is the one thing it exists to be.
      if (state === FrontierAiState.PASSIVE_WANDER && this.mobPackId[slot] !== NO_PACK) {
        const patrolPackId = this.mobPackId[slot];
        this.patrolWaypointXZ(patrolPackId, this.packPatrolIndex[patrolPackId], this.patrolWpScratch);
        let pdx = this.patrolWpScratch.x - this.mobSlotX[slot];
        let pdz = this.patrolWpScratch.z - this.mobSlotZ[slot];
        let pDistSq = pdx * pdx + pdz * pdz;
        const arrivalSq = FRONTIER_PACK.patrolArrivalRadius * FRONTIER_PACK.patrolArrivalRadius;

        // Advance the SHARED cursor, AT MOST ONCE PER SWEEP.
        //
        // The stamp is what stops a pack collapsed on its own waypoint from
        // re-advancing every sweep and spinning through the whole circuit in a
        // second. It also makes a mob that spawns on a waypoint skip that leg
        // exactly once rather than standing on it until the next retarget.
        if (pDistSq < arrivalSq && this.packPatrolStamp[patrolPackId] !== this.tick) {
          this.packPatrolStamp[patrolPackId] = this.tick;
          const next = (this.packPatrolIndex[patrolPackId] + 1) % FRONTIER_PACK.patrolPoints;
          this.packPatrolIndex[patrolPackId] = next;
          this.patrolWaypointXZ(patrolPackId, next, this.patrolWpScratch);
          pdx = this.patrolWpScratch.x - this.mobSlotX[slot];
          pdz = this.patrolWpScratch.z - this.mobSlotZ[slot];
          pDistSq = pdx * pdx + pdz * pdz;
        }

        // On the waypoint with no further leg reachable: stand. Not a fault —
        // it is the one frame a pack is legitimately motionless.
        if (pDistSq < 1e-6) {
          scratch.x = 0;
          scratch.z = 0;
          return true;
        }
        const patrolSpeed = this.roleSpeed(slot) * FRONTIER_PACK.patrolSpeedScale;
        const patrolInv = 1 / Math.sqrt(pDistSq);
        scratch.x = pdx * patrolInv * patrolSpeed;
        scratch.z = pdz * patrolInv * patrolSpeed;
        return writeFinite(scratch);
      }

      // Standing still is the common case and must be EXACTLY zero. Not
      // "small": any non-zero floor velocity here is the slide.
      if (this.mobIdlePhase[slot] !== PHASE_STEP) {
        scratch.x = 0;
        scratch.z = 0;
        return true;
      }
      const dx = this.mobStepTargetX[slot] - this.mobSlotX[slot];
      const dz = this.mobStepTargetZ[slot] - this.mobSlotZ[slot];
      const distSq = dx * dx + dz * dz;
      const arrivalSq = FRONTIER_PACK.idleStepArrivalRadius * FRONTIER_PACK.idleStepArrivalRadius;
      if (distSq < arrivalSq) {
        scratch.x = 0;
        scratch.z = 0;
        return true;
      }
      const invDist = 1 / Math.sqrt(distSq);
      const speed = this.roleSpeed(slot) * FRONTIER_PACK.stepSpeedScale;
      scratch.x = dx * invDist * speed;
      scratch.z = dz * invDist * speed;
      return true;
    }

    // A returning mob steers straight at the anchor every tick, at its own
    // speed scale. It is NOT routed through the wander heading: that heading
    // only retargets every 60-180 ticks, which would make a mob walk home in
    // long lazy arcs — or, worse, spend most of that window heading the wrong
    // way before the leash flipped it back to PASSIVE_WANDER mid-stride.
    if (state === FrontierAiState.RETURNING) {
      const packId = this.mobPackId[slot];
      if (packId === NO_PACK) return false;
      const dx = this.packAnchorX[packId] - this.mobSlotX[slot];
      const dz = this.packAnchorZ[packId] - this.mobSlotZ[slot];
      const distSq = dx * dx + dz * dz;
      // Already on top of the anchor: no velocity, and let the state machine
      // flip it to PASSIVE_WANDER on this same pass.
      if (distSq < 1e-6) {
        scratch.x = 0;
        scratch.z = 0;
        return true;
      }
      const invDist = 1 / Math.sqrt(distSq);
      const speed = this.roleSpeed(slot) * FRONTIER_PACK.returnSpeedScale;
      scratch.x = dx * invDist * speed;
      scratch.z = dz * invDist * speed;
      return true;
    }

    if (state === FrontierAiState.ALERTING) {
      const speed = this.roleSpeed(slot) * FRONTIER_PACK.alertSpeedScale;
      scratch.x = Math.cos(this.mobWanderHeading[slot]) * speed;
      scratch.z = Math.sin(this.mobWanderHeading[slot]) * speed;
      return true;
    }

    // Ranged standoff and its flight both steer on the mob's orbit heading,
    // which `stepKite` re-targets every sweep. They are routed here rather than
    // through `getChaseVelocity` so the dummy system spends no A* query on them
    // — a spitter that repaths every 0.5 s to hold a fixed radius is paying a
    // graph query to compute a circle.
    if (state === FrontierAiState.KITING || state === FrontierAiState.FLEE) {
      const speed = this.roleSpeed(slot) * (state === FrontierAiState.FLEE
        ? FRONTIER_PACK_RANGED.retreatSpeedScale
        : FRONTIER_PACK_RANGED.strafeSpeedScale);
      scratch.x = Math.cos(this.mobWanderHeading[slot]) * speed;
      scratch.z = Math.sin(this.mobWanderHeading[slot]) * speed;
      return true;
    }

    // CHASING and ATTACKING fall through to the direct-sprint port.
    return false;
  }

  /**
   * A mob's effective chase speed for this role.
   *
   * The variant's speed is the base; the role scales it. A tank at 0.65 is the
   * brief's "moves 35 % slower", and a flier's 1.15 keeps a dive from looking
   * sluggish without touching the variant table.
   */
  private roleSpeed(slot: number): number {
    return this.mobChaseSpeed[slot] * FRONTIER_PACK_ROLE.speedScale[this.mobRole[slot]];
  }

  /**
   * The mob's separation weight for this sweep, role included.
   *
   * A role multiplier rather than a role value, so an ASLEEP tank is still a
   * sleeper (0.2 × 2.5 = 0.5): it is the one that refuses to give ground when
   * the shooting starts, not one that bulldozes a sleeping pack.
   */
  private roleSeparationWeight(slot: number): number {
    const override = this.mobSeparationWeight[slot];
    if (override > 0) return override;
    const stateWeight = FRONTIER_PACK.separationWeight[this.mobState[slot]] ?? 1;
    return stateWeight * FRONTIER_PACK_ROLE.separationWeight[this.mobRole[slot]];
  }

  /**
   * Ground height at a world XZ, with a guaranteed finite result.
   *
   * `fallback` is used when no terrain provider is bound (a non-frontier build,
   * or the first frames before the world exists) AND when the provider returns
   * a non-finite value. A NaN altitude would propagate straight into the kernel
   * position buffer, and there is no recovery from that downstream.
   */
  private resolveGroundHeight(x: number, z: number, fallback: number): number {
    const sampler = this.terrainHeightAt;
    if (sampler !== null) {
      const sampled = sampler(x, z);
      if (typeof sampled === 'number' && Number.isFinite(sampled)) return sampled;
    }
    return fallback;
  }

  /**
   * Direct, uninterpolated charge at the player.
   *
   * The pack system's steering is a straight line at full chase speed — no
   * A* waypoint chase, no heading damping. At engagement range (a few metres)
   * a waypoint path is worse than useless: the repath timer means a mob can
   * spend a tenth of a second following a stale waypoint it no longer needs,
   * which is what makes a woken mob look like it is milling rather than
   * sprinting. Obstacle handling is NOT lost — this velocity is added to the
   * movement step BEFORE the walkability test, which still rejects the step and
   * falls back to the edge slide.
   *
   * @returns false for any state that is not committed, so the caller keeps
   * its own pathfinding.
   */
  getChaseVelocity(entityId: string, playerX: number, playerZ: number, scratch: { x: number; z: number }): boolean {
    const slot = this.slotOfEntity.get(entityId);
    if (slot === undefined) return false;
    const state = this.mobState[slot];
    if (state !== FrontierAiState.CHASING && state !== FrontierAiState.ATTACKING) return false;

    // A SUPPORT_SHAMAN answers, with a deliberate zero.
    //
    // `PackRole` documents this role as "never engages directly", and before
    // this guard nothing enforced it. `onMobDamaged` sets CHASING with no role
    // check at all, so the single most obvious thing a player does to a healer —
    // shoot it — was enough to make it walk at them. The whole state machine
    // then treated it like a grunt: the A* fallback ran, `markAttacking`
    // promoted it at 1.8 m, and the melee block fired for 8 damage a swing. A
    // support mob that punishes you for attacking it is not a support mob.
    //
    // Returning TRUE is the important half. It keeps the shaman out of
    // `DummyEnemySystem`'s A* branch entirely, which is what stops the melee
    // promotion and the melee damage — not just the charge. And leaving it in
    // CHASING is deliberate: `stateCanFire` is the predicate that lets a shaman
    // pulse its heal, and it accepts CHASING and ATTACKING. Demoting it to
    // ALERTING or adding a new state would silence the aura along with the
    // charge, which is the opposite of the point of the role.
    //
    // So the shaman is genuinely engaged — it heals, it burns a tether, it can
    // be pulled home — and simply declines to run at anybody.
    //
    // It is a statue while committed, and that is intentional rather than an
    // oversight. Idle shuffling comes from `getWanderVelocity`, which only
    // answers PASSIVE_WANDER and SENTINEL_WATCH; CHASING falls through here.
    // Letting a shaman drift back toward its idle position mid-fight would put
    // it outside its own support bubble, so standing where the fight is — the
    // one place a healer's aura reaches — is the behaviour that makes the role
    // work at all.
    if (this.mobRole[slot] === PackRole.SUPPORT_SHAMAN) {
      scratch.x = 0;
      scratch.z = 0;
      return true;
    }

    const dx = playerX - this.mobSlotX[slot];
    const dz = playerZ - this.mobSlotZ[slot];
    const distSq = dx * dx + dz * dz;
    // Already on top of the player: no velocity, or the divide below is
    // infinite. Standing still is also correct — it is in melee range.
    if (distSq < 1e-6) {
      scratch.x = 0;
      scratch.z = 0;
      return true;
    }
    const dist = Math.sqrt(distSq);
    const invDist = 1 / dist;
    // Role-scaled, and NOT a scale of the speed otherwise. This is the one
    // state in the whole pack AI that is meant to be urgent — a tank is urgent
    // at 65 %, not at 35 %.
    //
    // ARRIVAL RAMP. Below `chaseArrivalRadius` the mob's charge scales linearly
    // with the remaining distance, so it decelerates into melee instead of
    // arriving at full sprint.
    //
    // Without this the mob charged at full speed until it was literally on top
    // of the player, and the crowd separation pushed back with equal force. The
    // two balanced at some fixed radius and the mob settled into a permanent
    // orbit — the whole pack forming a visible ring just out of reach, sliding
    // around the player. It was not a bug in the separation and not a bug in the
    // leash: the mob never *arrived*, so the separation had something to push
    // against forever.
    //
    // The ramp is linear rather than squared because a squared falloff makes a
    // mob crawl through the last two metres and the pack arrives ragged.
    //
    // THE RAMP DELIBERATELY DOES NOT STOP THE MOB, and this port is the wrong
    // place to stop it. It reaches zero only at the player, which is what makes
    // it an ARRIVAL curve: inside the melee reach it is still carrying most of
    // the charge, and that is exactly the room the crowd separation needs to
    // balance against — see `FRONTIER_PACK.chaseArrivalRadius`. Zeroing the
    // vector here would need this file to know the melee range, which belongs to
    // `DummyEnemySystem`; the hard stop lives there instead, where the reach it
    // stops at is also the reach damage is dealt at.
    const arrival = Math.min(1, dist / FRONTIER_PACK.chaseArrivalRadius);
    const speed = this.roleSpeed(slot) * arrival;
    scratch.x = dx * invDist * speed;
    scratch.z = dz * invDist * speed;
    return true;
  }

  /**
   * Should this mob give up because the player has left the district it belongs
   * to?
   *
   * A mob with no pack has no de-aggro tether at all: `isBeyondChaseRadius`
   * measures against a pack anchor, and a district spawn has none, so it returns
   * false forever. Aggro one and it stayed CHASING for the rest of the session.
   * That is not a tuning gap, it is a missing exit — and the one the
   * self-healing shaman turned into a soft-lock, since a district that heals
   * itself indefinitely cannot be cleared at all.
   *
   * The obvious fix is a pack per district, anchored on the zone centre. That
   * works, but it is a structural change across the zone registry, the spawner
   * and the pack system, and it would only be re-deriving something the mob
   * already carries: its district IS a circle, and a district mob is already
   * hard-clamped to it by the dummy system. The leash was the tether all along;
   * it just was not being read as one.
   *
   * So: the player leaving the circle is the give-up condition. It needs no
   * constant of its own — the radius is the district radius, already tuned per
   * zone — and it produces the behaviour a district implies. A husk does not
   * follow you across the map; it goes back to its patch when you are out of it.
   *
   * Pack members are excluded, and they must stay excluded: their leash is
   * centred on a pack anchor 20 m from where they spawned, so "player left my
   * circle" would fire constantly during a normal fight.
   *
   * A mob with no district at all — a freeplay level's own spawner — falls back
   * to plain distance, because it otherwise has no exit from the fight ever.
   */
  private shouldAbandonForLeavingDistrict(
    slot: number,
    state: FrontierAiState,
    hasPlayer: boolean,
    playerX: number,
    playerZ: number,
  ): boolean {
    if (!hasPlayer) return false;
    if (state === FrontierAiState.PASSIVE_WANDER
      || state === FrontierAiState.SENTINEL_WATCH
      || state === FrontierAiState.RETURNING) {
      return false;
    }
    if (this.mobPackId[slot] !== NO_PACK) return false;
    const radius = this.mobLeashRadius[slot];
    if (radius > 0) {
      // The mob has a district: the player leaving it is the give-up condition.
      // Measured from the DISTRICT CENTRE, which is what the leash circle is.
      const ldx = playerX - this.mobLeashX[slot];
      const ldz = playerZ - this.mobLeashZ[slot];
      return ldx * ldx + ldz * ldz > radius * radius;
    }
    // No district and no pack — a freeplay level's own spawner, which carries no
    // `aureliaZoneId` and therefore no leash. Without this, such a mob has no
    // de-aggro path at all: `isBeyondChaseRadius` measures from a pack anchor
    // and `mobLeashRadius` is zero, so once it woke it would follow the player
    // across the map for the rest of the session.
    //
    // It falls back to the pack tether's own number, measured from the MOB to the
    // player — the same question with the only origin available, and it keeps
    // one "how far is too far to keep a fight" constant in the project rather
    // than two.
    //
    // Measured from `mobSlotX/Z`, NOT from `mobLeashX/Z`: with no leash those
    // are left at zero, so reading them would silently measure the distance from
    // the world origin and every mob would give up the moment the player walked
    // more than 30 m from spawn.
    const mdx = playerX - this.mobSlotX[slot];
    const mdz = playerZ - this.mobSlotZ[slot];
    const leashless = FRONTIER_PACK.maxChaseRadiusMeters;
    return mdx * mdx + mdz * mdz > leashless * leashless;
  }

  // ── FLYING ROLE ────────────────────────────────────────────────────────

  /**
   * The flying mask's motion for this frame.
   *
   * SIGNATURE CONTRACT — read before using it. `out.x` and `out.z` are
   * VELOCITIES in m/s; `out.y` is an ABSOLUTE WORLD Y, not a velocity. A
   * flier's altitude is a position the pack system owns outright (it has to
   * track terrain to hover a fixed height above it), so handing back a vertical
   * velocity would force the caller to integrate a second time and the two
   * integrations would drift apart within a few sweeps.
   *
   * @returns false for any mob that is not airborne, so the caller keeps its
   * own orbit behaviour. That fallback is what lets the same `spawnDummy` path
   * serve a non-frontier level with flying masks and no pack system at all.
   */
  resolveFlyMotion(entityId: string, dt: number, out: { x: number; y: number; z: number }): boolean {
    const slot = this.slotOfEntity.get(entityId);
    if (slot === undefined) return false;
    if (this.mobAirborne[slot] !== 1) return false;

    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    const packId = this.mobPackId[slot];
    // The pack anchor is the orbit centre. Falling back to the mob's own
    // position keeps a pack-less flier (spawned by a zone, not a template)
    // hovering around itself rather than flying to the world origin.
    const anchorX = packId !== NO_PACK ? this.packAnchorX[packId] : this.mobSlotX[slot];
    const anchorZ = packId !== NO_PACK ? this.packAnchorZ[packId] : this.mobSlotZ[slot];
    const groundY = this.resolveGroundHeight(this.mobSlotX[slot], this.mobSlotZ[slot], this.mobAltitude[slot] - FRONTIER_PACK_FLY.hoverMidHeight);

    const speed = this.roleSpeed(slot);
    const state = this.mobState[slot];
    const engaged = state === FrontierAiState.CHASING || state === FrontierAiState.ATTACKING;
    const player = engaged ? this.getPlayer() : null;

    switch (this.mobFlyState[slot]) {
      case FLY_TELEGRAPH: {
        this.mobFlyTimer[slot] -= step;
        if (player !== null) {
          // Re-aim every sweep during the warning, but only COMMIT the aim at
          // the end. That is the whole point of the telegraph: a player who
          // watches it line up and steps aside is genuinely missed, and a player
          // who does not is hit. Re-aiming and committing in the same frame
          // would make the warning a lie.
          this.mobAimX[slot] = player.x;
          this.mobAimZ[slot] = player.z;
        }
        this.steerToward(slot, this.mobAimX[slot], this.mobAimZ[slot], speed * FRONTIER_PACK_FLY.telegraphSpeedScale, out);
        if (this.mobFlyTimer[slot] <= 0) {
          this.mobFlyState[slot] = FLY_DIVE;
          // Two phases: the run-in to the aim point, then the blow-past. The
          // clock is what ends the dive, never a proximity test — a proximity
          // test would make the mask hover in the player's face whenever the
          // aim point was a wall or the player had already moved.
          this.mobFlyTimer[slot] = this.computeDiveSeconds(slot, speed);
          this.countDives += 1;
        }
        break;
      }

      case FLY_DIVE: {
        this.mobFlyTimer[slot] -= step;
        this.steerToward(slot, this.mobAimX[slot], this.mobAimZ[slot], speed * FRONTIER_PACK_FLY.diveSpeedScale, out);
        if (this.mobFlyTimer[slot] <= 0) {
          this.mobFlyState[slot] = FLY_CLIMB;
          this.mobFlyTimer[slot] = FRONTIER_PACK_FLY.climbSeconds;
        }
        break;
      }

      case FLY_CLIMB: {
        this.mobFlyTimer[slot] -= step;
        this.steerToward(slot, anchorX, anchorZ, speed * FRONTIER_PACK_FLY.climbSpeedScale, out);
        if (this.mobFlyTimer[slot] <= 0) {
          this.mobFlyState[slot] = FLY_HOVER;
          this.mobDisengageTimer[slot] = 0;
        }
        break;
      }

      case FLY_HOVER:
      default: {
        // Soft 3D sinusoid around the anchor. The phase is advanced HERE rather
        // than in `update()` because this runs per rendered frame while
        // `update()` runs at 10 Hz: advancing both would make the orbit
        // frame-rate dependent, and a mask that circles faster on a good GPU is
        // a mask that desyncs from its own replay.
        this.mobFlyPhase[slot] += FRONTIER_PACK_FLY.orbitSpeed * step;
        if (this.mobFlyPhase[slot] > Math.PI * 2) this.mobFlyPhase[slot] -= Math.PI * 2;

        const orbitX = anchorX + Math.cos(this.mobFlyPhase[slot]) * FRONTIER_PACK_FLY.orbitRadius;
        const orbitZ = anchorZ + Math.sin(this.mobFlyPhase[slot]) * FRONTIER_PACK_FLY.orbitRadius;
        this.steerToward(slot, orbitX, orbitZ, speed, out);
        break;
      }
    }

    if (!Number.isFinite(out.x) || !Number.isFinite(out.z)) {
      out.x = 0;
      out.z = 0;
    }

    // ── Altitude ──────────────────────────────────────────────────────────
    // The band is a sine around its own midpoint, so the mask drifts between
    // 2.5 m and 3.5 m rather than oscillating through a stepped value. During a
    // dive it instead tracks the aim point, clamped to a floor above the
    // terrain, so a dive never sinks into a hill the player is standing behind.
    const band = FRONTIER_PACK_FLY.hoverMidHeight
      + Math.sin(this.mobFlyPhase[slot] * 2.0) * FRONTIER_PACK_FLY.hoverHalfRange
      + Math.sin(this.mobFlyPhase[slot] * 3.1) * FRONTIER_PACK_FLY.bobAmplitude;
    let altitude = groundY + band;
    if (this.mobFlyState[slot] === FLY_TELEGRAPH) {
      // Drop slightly on the wind-up: the nose-down read is what sells it.
      altitude = groundY + FRONTIER_PACK_FLY.hoverMinHeight * 0.75;
    } else if (this.mobFlyState[slot] === FLY_DIVE) {
      const floor = groundY + 0.6;
      altitude = this.mobAimY[slot] > floor ? this.mobAimY[slot] : floor;
    } else if (this.mobFlyState[slot] === FLY_CLIMB) {
      const ceiling = groundY + FRONTIER_PACK_FLY.hoverMaxHeight * 1.2;
      altitude = this.mobAltitude[slot] < ceiling
        ? this.mobAltitude[slot] + FRONTIER_PACK_FLY.climbSpeedScale * step
        : ceiling;
    }
    if (!Number.isFinite(altitude)) altitude = groundY + FRONTIER_PACK_FLY.hoverMinHeight;
    this.mobAltitude[slot] = altitude;
    out.y = altitude;
    return true;
  }

  /** Unit-step steering toward a world XZ, at a given speed. */
  private steerToward(
    slot: number,
    targetX: number,
    targetZ: number,
    speed: number,
    out: { x: number; z: number },
  ): void {
    const dx = targetX - this.mobSlotX[slot];
    const dz = targetZ - this.mobSlotZ[slot];
    const distSq = dx * dx + dz * dz;
    if (distSq < 1e-6) {
      out.x = 0;
      out.z = 0;
      return;
    }
    const invDist = 1 / Math.sqrt(distSq);
    out.x = dx * invDist * speed;
    out.z = dz * invDist * speed;
  }

  /**
   * How long the dive should last.
   *
   * Derived from the distance actually flown, not a constant, so a dive reads
   * the same whether the mask started 6 m or 16 m away: it always overshoots
   * by the same margin and blows past the player rather than stopping on them.
   */
  private computeDiveSeconds(slot: number, speed: number): number {
    const dx = this.mobAimX[slot] - this.mobSlotX[slot];
    const dz = this.mobAimZ[slot] - this.mobSlotZ[slot];
    const distance = Math.sqrt(dx * dx + dz * dz);
    const diveSpeed = speed * FRONTIER_PACK_FLY.diveSpeedScale;
    if (!(diveSpeed > 0)) return 0.2;
    // 1.35x the distance so the run genuinely passes the aim point, and a
    // 0.25 s floor so a dive from on top of the target is still a visible lunge
    // rather than a single-frame twitch.
    return Math.max(0.25, (distance * 1.35) / diveSpeed);
  }

  /**
   * Last resolved altitude of an airborne mob, or 0 for a grounded one.
   *
   * Read by the dummy system when a flier is in the spatial-dormant tier,
   * which freezes the whole integration: without this a mask 100 m away snaps
   * down onto the terrain and hovers there when it comes back into range.
   */
  getAltitude(entityId: string): number {
    const slot = this.slotOfEntity.get(entityId);
    if (slot === undefined) return 0;
    return this.mobAltitude[slot];
  }

  // ── RANGED ROLE ────────────────────────────────────────────────────────

  /**
   * One-shot "fire now" intent for a RANGED_KITER.
   *
   * Returns true AT MOST ONCE per 10 Hz sweep, because the intent is latched
   * during `update()` and cleared here. The query itself arrives once per
   * rendered frame, so a plain cooldown test would fire six projectiles per
   * cooldown at 60 fps and the spitter would be a minigun rather than a
   * harassment role.
   *
   * `out` receives the aim point. `out.x` / `out.z` are world XZ; `out.y` is a
   * HEIGHT ABOVE THE SHOOTER'S OWN GROUND LINE, not an absolute Y. The caller
   * adds it to the mob's seated height, which is what makes a spitter on a
   * slope shoot at the player's chest instead of at the hillside.
   *
   * @returns false for any other role, and for a spitter whose cooldown has
   * not elapsed, so the caller fires nothing.
   */
  resolveRangedFire(entityId: string, out: { x: number; y: number; z: number }): boolean {
    const slot = this.slotOfEntity.get(entityId);
    if (slot === undefined) return false;
    if (this.mobRole[slot] !== PackRole.RANGED_KITER) return false;
    if (this.mobFirePending[slot] !== 1) return false;
    this.mobFirePending[slot] = 0;
    const player = this.getPlayer();
    if (player === null) return false;
    out.x = player.x;
    out.y = RANGED_AIM_CHEST_METERS;
    out.z = player.z;
    return true;
  }

  /**
   * Latches a cast intent for a SWARMER, if it may cast right now.
   *
   * THE ONLY ABILITY DECISION ON THIS SIDE OF THE SEAM. Everything it checks is
   * a question about INTENT — is the mob engaged, is it in range, is its
   * reservation timer up — and none of them is a question about whether the cast
   * will succeed. GAS answers that at the impact frame, and the answer can still
   * be no (a stun landed during the wind-up). That ordering is deliberate: a
   * reservation that pre-committed the cast would have to be cancellable from
   * this side, and the cancellable thing is the wind-up, not the ability.
   *
   * Returns true when an intent was latched, which is what makes the caller
   * rearm the timer. A mob that could not cast this sweep is not a mob whose
   * timer is spent: it stays at 0 and re-evaluates next sweep, so walking into
   * range costs the player nothing in cadence.
   *
   * @returns true when `mobAbilityPending[slot]` was set.
   */
  private reserveAbilityCast(slot: number, playerX: number, playerZ: number, hasPlayer: boolean): boolean {
    // An archetype with no `abilityId` is a melee body and never reserves a cast.
    //
    // THE CASTER GATE, and it reads the ARCHETYPE rather than the role. A role is
    // client AI intent (chase, kite, hover) and says nothing about what a mob
    // carries; `abilityId` is content and does. Gating on the role would have
    // made every SWARMER a caster, which is how the original husk spitter worked
    // and why no other archetype ever cast anything.
    if (this.mobAbilityId[slot] === 0) return false;
    // An already-latched intent is not overwritten. Re-latching a pending cast
    // on every sweep would drag the aim point along with a moving player for as
    // long as the wind-up lasts, which is precisely the tracking telegraph the
    // latched aim exists to prevent.
    if (this.mobAbilityPending[slot] === 1) return false;

    // The same commitment predicate the spitter uses, and it is reused rather
    // than re-expressed: `stateCanFire` already encodes "FLEE only while
    // retreating is allowed to fire", so a second explicit FLEE check here would
    // be a second copy of a rule that lives in one place — and a mob whose
    // retreat behaviour is tuned would then have two answers.
    //
    // A shard thrown by a mob that is walking back to its anchor is a shot
    // nobody had to answer, and a sleeping pack firing at a player who never
    // entered it is the "invisible wall" failure the token bucket exists to
    // prevent.
    if (!this.stateCanFire(this.mobState[slot])) return false;
    if (!hasPlayer) return false;

    const dx = playerX - this.mobSlotX[slot];
    const dz = playerZ - this.mobSlotZ[slot];
    const distSq = dx * dx + dz * dz;
    if (distSq < FRONTIER_PACK_ABILITY.minRange * FRONTIER_PACK_ABILITY.minRange) return false;
    if (distSq > FRONTIER_PACK_ABILITY.maxRange * FRONTIER_PACK_ABILITY.maxRange) return false;

    this.mobCastX[slot] = playerX;
    this.mobCastZ[slot] = playerZ;
    // Squared, because the impact-side check asks "is the mob still in range"
    // once per wind-up and a sqrt for a boolean is a waste in the 60 Hz path.
    this.mobCastRangeSq[slot] = distSq;
    this.mobAbilityPending[slot] = 1;
    this.countAbilityReserved += 1;
    return true;
  }

  /**
   * One-shot cast intent for a SWARMER, consumed by the first call.
   *
   * Mirrors `resolveRangedFire` in every respect that matters, and the shared
   * shape is the point: the latched intent is what makes the cast rate
   * independent of the frame rate, and re-deriving that from scratch for the
   * second ability caller is how the two paths would come to disagree.
   *
   * `out.y` is a height ABOVE THE MOB'S OWN GROUND LINE, for the same reason as
   * in `resolveRangedFire`: a husk on a slope must aim at the player's chest
   * rather than at the hillside.
   *
   * The CONSUMPTION is unconditional and happens before the player check, so a
   * mob whose latch is drained by a player who has since died does not keep a
   * cast queued for a target that no longer exists.
   */
  resolveAbilityCast(
    entityId: string,
    out: { abilityId: string; x: number; y: number; z: number; rangeSq: number; windUp: number; recovery: number },
  ): boolean {
    const slot = this.slotOfEntity.get(entityId);
    if (slot === undefined) return false;
    if (this.mobRole[slot] !== PackRole.SWARMER) return false;
    if (this.mobAbilityPending[slot] !== 1) return false;
    this.mobAbilityPending[slot] = 0;
    const player = this.getPlayer();
    if (player === null) return false;
    out.abilityId = FRONTIER_PACK_ABILITY.abilityId;
    out.x = this.mobCastX[slot];
    out.y = FRONTIER_PACK_ABILITY.aimChestMeters;
    out.z = this.mobCastZ[slot];
    out.rangeSq = this.mobCastRangeSq[slot];
    // The phase lengths travel WITH the intent, because they are content and
    // this system is where content is read. The dummy system's own constants are
    // fallbacks for a mode with no pack bound — shipping the numbers in the
    // latch is what stops the two from being one value plus a second copy of it.
    out.windUp = FRONTIER_PACK_ABILITY.windUpSeconds;
    out.recovery = FRONTIER_PACK_ABILITY.recoverySeconds;
    return true;
  }

  /**
   * Reports a cast that was begun and then did not land — cancelled, whiffed or
   * refused by GAS at the impact frame.
   *
   * The pack side needs this for one reason only: `FRONTIER_PACK_ABILITY.cooldownOnInterrupt`
   * means an interrupted mob must not be handed a free cast the instant the
   * stun wears off. Rearming the reservation timer from here is what makes the
   * interrupt actually cost the mob its turn rather than just costing the player
   * their reaction time.
   */
  onAbilityCastEnded(entityId: string, rearmCooldown: boolean): void {
    if (!rearmCooldown) return;
    // The flag is read here rather than baked into the caller's decision, so
    // "does an interrupt cost the mob its turn" is answerable by reading one
    // line of content. A field that exists and is never consulted is worse than
    // an absent one: it invites an author to tune it and see nothing happen.
    if (!FRONTIER_PACK_ABILITY.cooldownOnInterrupt) return;
    const slot = this.slotOfEntity.get(entityId);
    if (slot === undefined) return;
    this.mobAbilityPending[slot] = 0;
    this.mobCastRangeSq[slot] = 0;
    this.mobAbilityTimer[slot] = FRONTIER_PACK_ABILITY.castCooldownSeconds;
    this.countAbilityInterrupted += 1;
  }

  /**
   * The crowd solver's resolved nudge for this mob, in m/s —
   * separation plus the flocking forces, which share one clamped
   * output channel.
   *
   * Divided out of the crowd system's per-tick displacement clamp and scaled by
   * `separationFollowScale`, so the crowd solver's hard 0.45 m/frame cap is
   * preserved as a velocity the movement step adds to its own intent.
   */
  getSeparationVelocity(entityId: string, scratch: { x: number; z: number }): boolean {
    const slot = this.slotOfEntity.get(entityId);
    if (slot === undefined) return false;
    const x = this.mobNudgeX[slot];
    const z = this.mobNudgeZ[slot];
    if (x === 0 && z === 0) return false;
    scratch.x = x;
    scratch.z = z;
    return true;
  }

  // ── The tick ──────────────────────────────────────────────────────────

  /**
   * Advances the state machine and the wander steering.
   *
   * Slot-indexed throughout: no map lookups, no iteration over a Map, no object
   * creation. `dt` only drives token regen; wander motion is consumed by the
   * movement step as a velocity, so this never writes a position.
   */
  update(dt: number): void {
    if (this.disposed) return;
    this.tick = (this.tick + 1) % FRAME_STAMP_MODULO;

    this.countPassive = 0;
    this.countSentinel = 0;
    this.countAlerting = 0;
    this.countChasing = 0;
    this.countAttacking = 0;
    this.countReturning = 0;
    this.countKiting = 0;
    this.countFleeing = 0;
    this.countTokens = 0;

    this.regenerateTokens(dt);

    const player = this.getPlayer();
    const playerX = player ? player.x : 0;
    const playerZ = player ? player.z : 0;
    const hasPlayer = player !== null;
    const sentinelRadiusSq = FRONTIER_PACK.sentinelAlarmRadius * FRONTIER_PACK.sentinelAlarmRadius;
    const awarenessRadiusSq = FRONTIER_PACK.awarenessRadius * FRONTIER_PACK.awarenessRadius;
    const sentinelInterval = FRONTIER_PACK.sentinelScanIntervalTicks;
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;

    for (let slot = 0; slot < this.entityIdOfSlot.length; slot += 1) {
      if (this.entityIdOfSlot[slot] === undefined) continue;

      const state = this.mobState[slot];
      if (this.shouldAbandonForLeavingDistrict(slot, state, hasPlayer, playerX, playerZ)) {
        // Direct state write, NOT `transition()`.
        //
        // `transition` decrements the counter for the state the mob is leaving,
        // and that is correct for its other caller — `applyKiteDistance` — which
        // runs from inside a switch case that has already counted the mob. This
        // runs BEFORE the switch, so nothing has been counted yet and
        // `transition` would decrement a counter that is still zero: a district
        // mob that abandons its chase would report `chasing: -1` in the F12
        // hook, every sweep, for as long as it kept abandoning.
        //
        // This mirrors the `RETURNING -> PASSIVE_WANDER` path below, which also
        // moves the counters by hand rather than through the helper.
        this.mobState[slot] = FrontierAiState.PASSIVE_WANDER;
        this.countPassive += 1;
        // Rejoin the stand/shuffle cycle standing still, exactly as a mob that
        // walked home from RETURNING does. Dropping straight into a shuffle
        // would send a mob that has just given up the chase into another stride.
        this.mobIdlePhase[slot] = PHASE_STAND;
        this.mobIdleTimer[slot] = this.sweepsBetween(
          FRONTIER_PACK.idleStandSecondsMin,
          FRONTIER_PACK.idleStandSecondsMax,
          slot,
          0x51ed,
        );
        this.mobWanderTimer[slot] = 0;
        // A flier's dive is latched, not re-aimed every sweep, so abandoning the
        // chase has to cancel the dive explicitly. Skipping the role clocks below
        // would otherwise defer that by one sweep, and the mask would spend
        // 100 ms gliding toward a stale aim point at dive speed with no player
        // to dive at.
        if (this.mobAirborne[slot] === 1) {
          this.mobFlyState[slot] = FLY_HOVER;
          this.mobFlyTimer[slot] = 0;
          this.mobDisengageTimer[slot] = 0;
        }
        // Same reason as the dive: this `continue` skips the role clocks below,
        // so a latched cast intent would survive the mob's departure and be
        // picked up a sweep later by a mob that is no longer committed to
        // anything. It is drained here rather than in `onAbilityCastEnded`
        // because that call re-arms a timer this branch has just decided is
        // meaningless — a mob walking home needs no cooldown, it needs silence.
        this.mobAbilityPending[slot] = 0;
        this.mobCastRangeSq[slot] = 0;
        // The switch below would recount this mob as PASSIVE_WANDER, so stop
        // here rather than letting one mob be counted twice in one sweep.
        continue;
      }
      if (state === FrontierAiState.PASSIVE_WANDER
        || state === FrontierAiState.SENTINEL_WATCH) {
        // Stand/shuffle cycle. Replaces the old heading-retarget wander, which
        // gave every mob a non-zero velocity at all times.
        this.stepIdlePhase(slot);
      } else if (state === FrontierAiState.ALERTING) {
        // ALERTING still steers on a heading: it is a short, deliberate twitch
        // in place, not a walk.
        this.stepWander(slot);
      } else if (state === FrontierAiState.KITING || state === FrontierAiState.FLEE) {
        // Re-aim the standoff orbit. Ten times a second is the right cadence
        // here: a spitter that re-decides its ring every frame oscillates on the
        // band edge, and one that re-decides every half second overshoots it.
        this.stepKite(slot, playerX, playerZ, hasPlayer);
      }
      // RETURNING is deliberately excluded: it steers straight at the anchor
      // every tick in getWanderVelocity, not on a wander retarget timer.

      // ── Role clocks ───────────────────────────────────────────────────
      // All three count down on the sweep, not the frame, so a role's real-time
      // cadence does not change with the machine's frame rate.
      const role = this.mobRole[slot];
      if (role === PackRole.RANGED_KITER) {
        this.mobFireTimer[slot] -= step;
        if (this.mobFireTimer[slot] <= 0 && this.stateCanFire(this.mobState[slot])) {
          this.mobFireTimer[slot] = FRONTIER_PACK_RANGED.fireIntervalSeconds;
          this.mobFirePending[slot] = 1;
        } else if (this.mobFireTimer[slot] < 0) {
          this.mobFireTimer[slot] = 0;
        }
      } else if (role === PackRole.SUPPORT_SHAMAN) {
        this.mobSupportTimer[slot] -= step;
        if (this.mobSupportTimer[slot] <= 0) {
          this.mobSupportTimer[slot] = FRONTIER_PACK_SUPPORT.pulseIntervalSeconds;
          this.pulseSupport(slot, step);
        }
      } else if (role === PackRole.FLYING_HARASSER) {
        this.stepFlyEngagement(slot, playerX, playerZ, hasPlayer, step);
      }

      // ── SWARMER ability reservation ───────────────────────────────────
      // The FIRST of the three layers, and the only decision made here: may
      // this mob begin winding up, and if so, at which point does it commit?
      //
      // The wind-up itself runs frame-accurately in `DummyEnemySystem` and the
      // payload is fired by GAS on the impact frame. What does NOT happen here
      // is a cast. A reservation latches an intent and an aim point; nothing
      // is fired, nothing is charged, and GAS's own cooldown is not consulted
      // until the impact asks it to be.
      if (role === PackRole.SWARMER) {
        this.mobAbilityTimer[slot] -= step;
        if (this.mobAbilityTimer[slot] < 0) this.mobAbilityTimer[slot] = 0;
        if (this.mobAbilityTimer[slot] === 0 && this.reserveAbilityCast(slot, playerX, playerZ, hasPlayer)) {
          this.mobAbilityTimer[slot] = FRONTIER_PACK_ABILITY.castCooldownSeconds;
        }
      }

      switch (this.mobState[slot]) {
        case FrontierAiState.PASSIVE_WANDER:
          this.countPassive += 1;
          // Sleepers do not look up on their own. A mob with no reason to notice
          // the player is what the token bucket protects; if PASSIVE_WANDER
          // alarmed for free, walking through a pack would aggro all fifty.
          //
          // It was not free, though — it was ABSENT, and the only automatic
          // aggro source in the entire system was two sentinels inside 9 m. A
          // fifty-mob pack therefore had two 9 m bubbles in it and forty-eight
          // blind spots, which reads as an invisible wall rather than as a
          // sleeping horde: the whole field would stand there facing you and
          // refuse to move.
          //
          // So proximity wakes, but it PAYS. One token, the same currency a
          // ripple costs, which is the entire reason the bucket is there: the
          // handful nearest you stir and the rest stay down. Waking to ALERTING
          // rather than straight to CHASING keeps the stagger — they shout, then
          // charge, as a visible wedge instead of arriving as a wall.
          if (hasPlayer) {
            const adx = playerX - this.mobSlotX[slot];
            const adz = playerZ - this.mobSlotZ[slot];
            if (adx * adx + adz * adz < awarenessRadiusSq) {
              this.raiseAwareness(slot);
              // `raiseAwareness` may have moved this mob to ALERTING. The switch
              // counted it as passive a line ago, so the counter has to be handed
              // over or the F12 snapshot reports a mob in two states at once.
              // This is the same trap `RETURNING` has to handle below.
              if (this.mobState[slot] !== FrontierAiState.PASSIVE_WANDER) {
                this.countPassive -= 1;
                this.countAlerting += 1;
              }
            }
          }
          break;
        case FrontierAiState.SENTINEL_WATCH:
          this.countSentinel += 1;
          // A sentinel wakes its whole pack for free, which is a stronger claim
          // than a lone sleeper noticing you — it is bounded by `maxRippleWakes`
          // instead of by the token bucket, and staggered across the sentinel
          // budget so two sentinels do not both scan on the same tick.
          if (hasPlayer && (this.tick + slot) % sentinelInterval === 0) {
            const dx = playerX - this.mobSlotX[slot];
            const dz = playerZ - this.mobSlotZ[slot];
            if (dx * dx + dz * dz < sentinelRadiusSq) {
              this.raiseSentinelAlarm(slot);
            }
          }
          break;
        case FrontierAiState.ALERTING:
          this.countAlerting += 1;
          if (this.mobAlertTicks[slot] > 0) {
            this.mobAlertTicks[slot] -= 1;
            if (this.mobAlertTicks[slot] === 0) {
              this.mobState[slot] = FrontierAiState.CHASING;
            }
          } else {
            this.mobState[slot] = FrontierAiState.CHASING;
          }
          break;
        case FrontierAiState.CHASING:
          this.countChasing += 1;
          // De-aggro tether. A mob that has been pulled too far from its anchor
          // stops chasing and walks home; otherwise the frontier drains into a
          // trail of enemies that never return.
          if (this.isBeyondChaseRadius(slot)) {
            this.mobState[slot] = FrontierAiState.RETURNING;
            this.countChasing -= 1;
            this.countReturning += 1;
          } else if (this.mobRole[slot] === PackRole.RANGED_KITER && hasPlayer) {
            // A spitter does not charge to melee range. It closes until it is
            // inside its own ring and then stops, which is the entire
            // difference between a ranged unit and a slow melee one.
            this.applyKiteDistance(slot, playerX, playerZ);
          }
          break;
        case FrontierAiState.RETURNING:
          this.countReturning += 1;
          // Home again: the RE-AGGRO radius, not the leash and not the anchor
          // point. A mob that has broken off has to walk all the way back inside
          // the hysteresis band before it counts as a threat again, which is what
          // stops it from flickering between CHASING and RETURNING on the leash
          // line — the leash radius is wider, so a mob reaching it was
          // immediately re-wakeable and crossed the break-off line again on the
          // next sweep.
          if (this.isWithinReAggroRange(slot)) {
            this.mobState[slot] = FrontierAiState.PASSIVE_WANDER;
            this.countReturning -= 1;
            this.countPassive += 1;
            this.mobWanderTimer[slot] = 0;
            // Rejoin the stand/shuffle cycle standing still. Dropping straight
            // into a shuffle would send a mob that just walked 30 m home into
            // another stride on arrival.
            this.mobIdlePhase[slot] = PHASE_STAND;
            this.mobIdleTimer[slot] = this.sweepsBetween(
              FRONTIER_PACK.idleStandSecondsMin,
              FRONTIER_PACK.idleStandSecondsMax,
              slot,
              0x51ed,
            );
          }
          break;
        case FrontierAiState.ATTACKING:
          this.countAttacking += 1;
          // ATTACKING needs the tether too, not just CHASING. A mob that reached
          // melee range next to a player who then sprinted 30 m away is exactly
          // the case the de-aggro rule exists for, and leaving it out meant a
          // mob could latch on at the far edge of the map and never come back.
          if (this.isBeyondChaseRadius(slot)) {
            this.mobState[slot] = FrontierAiState.RETURNING;
            this.countAttacking -= 1;
            this.countReturning += 1;
          } else if (this.mobRole[slot] === PackRole.RANGED_KITER && hasPlayer) {
            // Reached "melee range" means the player walked into the kiter's
            // face, which is precisely the FLEE trigger.
            this.applyKiteDistance(slot, playerX, playerZ);
          }
          break;
        case FrontierAiState.KITING:
          this.countKiting += 1;
          if (this.isBeyondChaseRadius(slot)) {
            this.mobState[slot] = FrontierAiState.RETURNING;
            this.countKiting -= 1;
            this.countReturning += 1;
          } else if (hasPlayer) {
            this.applyKiteDistance(slot, playerX, playerZ);
          }
          break;
        case FrontierAiState.FLEE:
          this.countFleeing += 1;
          if (this.isBeyondChaseRadius(slot)) {
            this.mobState[slot] = FrontierAiState.RETURNING;
            this.countFleeing -= 1;
            this.countReturning += 1;
          } else if (hasPlayer) {
            this.applyKiteDistance(slot, playerX, playerZ);
          }
          break;
        default:
          // Every state is handled explicitly above. This exists only so a state
          // added to the enum later cannot silently fall through uncounted — it
          // must NOT increment a counter, because there is no state it could
          // honestly be counted as.
          break;
      }
    }

    if (this.log && this.tick % 60 === 0) {
      console.log(
        `[FrontierPack] t=${this.tick} mobs=${this.mobCount} packs=${this.packCount} ` +
        `passive=${this.countPassive} sentinel=${this.countSentinel} ` +
        `alerting=${this.countAlerting} chasing=${this.countChasing} tokens=${this.countTokens}`,
      );
    }
  }

  /**
   * One wander step: retarget on a timer, then leash back toward the anchor.
   *
   * This is the "2 multiplies and 2 adds" budget. `cos`/`sin` are the honest
   * cost of a heading representation and are still far cheaper than a graph
   * query — the alternative, a cached unit vector, would need its own drift
   * correction.
   */
  private stepWander(slot: number): void {
    // Timer counts DOWN and is a Uint8, so the retarget window is clamped to
    // 255 ticks. A wider window would wrap to a small value and cause a burst
    // of retargets rather than a longer interval.
    if (this.mobWanderTimer[slot] > 0) {
      this.mobWanderTimer[slot] -= 1;
    } else {
      const jitter = (packHash01(slot, this.tick) - 0.5) * FRONTIER_PACK.wanderTurnRadians;
      let heading = this.mobWanderHeading[slot] + jitter;

      // Leash: blend the heading toward the anchor once past the radius, so the
      // mob arcs back rather than snapping and visibly teleporting its facing.
      const packId = this.mobPackId[slot];
      if (packId !== NO_PACK) {
        const anchorX = this.packAnchorX[packId];
        const anchorZ = this.packAnchorZ[packId];
        const dx = anchorX - this.mobSlotX[slot];
        const dz = anchorZ - this.mobSlotZ[slot];
        const radius = this.packLeashRadius[packId];
        if (dx * dx + dz * dz > radius * radius) {
          heading = blendAngle(heading, Math.atan2(dz, dx), FRONTIER_PACK.leashTurnStrength);
        }
      }

      // Normalise into [-PI, PI] so the heading cannot drift toward 2^53 over
      // a long session, where float32 storage would start quantising it.
      this.mobWanderHeading[slot] = normaliseAngle(heading);
      this.mobWanderTimer[slot] = this.retargetTicks(slot);
    }
  }

  private retargetTicks(slot: number): number {
    const span = FRONTIER_PACK.wanderRetargetMaxTicks - FRONTIER_PACK.wanderRetargetMinTicks;
    const raw = FRONTIER_PACK.wanderRetargetMinTicks + packHash01(slot, this.tick) * span;
    return Math.min(255, Math.max(1, Math.floor(raw)));
  }

  /**
   * Advances one mob's stand/shuffle cycle by a single sweep.
   *
   * Deterministic throughout: the phase length and the chosen step are both
   * hashed from `(slot, tick)`, so two peers walk the same path, and a mob
   * never desyncs from its own history on a respawn.
   */
  private stepIdlePhase(slot: number): void {
    if (this.mobIdlePhase[slot] === PHASE_STEP) {
      if (this.mobIdleTimer[slot] > 0) {
        this.mobIdleTimer[slot] -= 1;
        return;
      }
      // Step window elapsed: stand still again. The heading is deliberately
      // left where the shuffle left it, so a standing mob keeps facing the
      // direction it last intended to walk rather than spinning on the spot.
      this.mobIdlePhase[slot] = PHASE_STAND;
      this.mobIdleTimer[slot] = this.sweepsBetween(
        FRONTIER_PACK.idleStandSecondsMin,
        FRONTIER_PACK.idleStandSecondsMax,
        slot,
        0x51ed,
      );
      return;
    }

    if (this.mobIdleTimer[slot] > 0) {
      this.mobIdleTimer[slot] -= 1;
      return;
    }

    // Pick a point ahead and shuffle toward it, kept INSIDE the leash.
    const angle = packHash01(slot, this.tick) * Math.PI * 2;
    const distance = FRONTIER_PACK.idleStepDistanceMin
      + packHash01(slot, this.tick * 7 + 13) * (FRONTIER_PACK.idleStepDistanceMax - FRONTIER_PACK.idleStepDistanceMin);
    let targetX = this.mobSlotX[slot] + Math.cos(angle) * distance;
    let targetZ = this.mobSlotZ[slot] + Math.sin(angle) * distance;

    // Clamp the step target into the boundary rather than picking a point and
    // letting the boundary object.
    //
    // This is the difference between a mob that patrols its district and a mob
    // that appears to be stuck. The step is a straight line from where the mob
    // stands, so a step chosen without reference to the leash can land outside
    // it — and the dummy system's `applyLeash` responds by snapping the mob
    // radially back onto the boundary and wiping its path. That is a teleport,
    // and it is self-inflicted: the mob was never asked to leave.
    //
    // A pack member is bounded by its pack, a district mob by the zone it
    // spawned into. Both are circles, so one clamp covers both, and the kiter
    // path already does the same thing with a 0.85 safety margin.
    const leash = this.leashCircleFor(slot);
    if (leash !== null) {
      const lx = leash.x;
      const lz = leash.z;
      const dx = targetX - lx;
      const dz = targetZ - lz;
      const distSq = dx * dx + dz * dz;
      if (distSq > leash.radius * leash.radius) {
        const scale = leash.radius / Math.sqrt(distSq);
        targetX = lx + dx * scale;
        targetZ = lz + dz * scale;
      }
    }

    this.mobStepTargetX[slot] = targetX;
    this.mobStepTargetZ[slot] = targetZ;
    // Face the way we are about to go, so a standing mob looks like it is
    // about to set off rather than staring wherever it last happened to stop.
    this.mobWanderHeading[slot] = normaliseAngle(angle);
    this.mobIdlePhase[slot] = PHASE_STEP;
    this.mobIdleTimer[slot] = this.sweepsBetween(
      FRONTIER_PACK.idleStepSecondsMin,
      FRONTIER_PACK.idleStepSecondsMax,
      slot,
      0x9e37,
    );
  }

  /**
   * The circle an idle mob must stay inside, or null when it has no boundary.
   *
   * Scratch-backed and shared: the caller reads both fields before the next call.
   */
  private readonly idleLeashScratch = { x: 0, z: 0, radius: 0 };

  private leashCircleFor(slot: number): { x: number; z: number; radius: number } | null {
    const packId = this.mobPackId[slot];
    if (packId !== NO_PACK) {
      const radius = this.packLeashRadius[packId];
      if (radius > 0) {
        this.idleLeashScratch.x = this.packAnchorX[packId];
        this.idleLeashScratch.z = this.packAnchorZ[packId];
        this.idleLeashScratch.radius = radius;
        return this.idleLeashScratch;
      }
    }
    // No pack, or a pack with no leash: fall back to the mob's own boundary,
    // which for a district spawn is the whole zone.
    const radius = this.mobLeashRadius[slot];
    if (radius > 0) {
      this.idleLeashScratch.x = this.mobLeashX[slot];
      this.idleLeashScratch.z = this.mobLeashZ[slot];
      this.idleLeashScratch.radius = radius;
      return this.idleLeashScratch;
    }
    return null;
  }

  /**
   * Converts a seconds range into a sweep count, hashed per mob.
   *
   * Clamped to 255 because the timer is a `Uint8Array`. The 8 s stand at 10 Hz
   * is 80 sweeps, comfortably inside, but a future cadence change could push it
   * over — and a silent wrap would turn an 8 s stand into a 1 s stand.
   */
  private sweepsBetween(minSeconds: number, maxSeconds: number, slot: number, salt: number): number {
    const span = maxSeconds - minSeconds;
    const seconds = minSeconds + packHash01(slot, this.tick + salt) * span;
    const sweeps = Math.round(seconds * SWEEP_RATE_HZ);
    return Math.min(255, Math.max(1, Math.floor(sweeps)));
  }

  /**
   * True when a mob has drifted past its leash far enough to be heading home.
   *
   * `NO_PACK` always answers false, so this is NOT the de-aggro test for a
   * district mob — it has no pack anchor to be far from. Its give-up condition
   * is `shouldAbandonForLeavingDistrict`, which measures the PLAYER against the
   * mob's own district circle instead. Both exist; they are not alternatives to
   * choose between.
   */
  private isBeyondChaseRadius(slot: number): boolean {
    const packId = this.mobPackId[slot];
    if (packId === NO_PACK) return false;
    const dx = this.mobSlotX[slot] - this.packAnchorX[packId];
    const dz = this.mobSlotZ[slot] - this.packAnchorZ[packId];
    const limit = this.packMaxChase[packId] > 0
      ? this.packMaxChase[packId]
      : FRONTIER_PACK.maxChaseRadiusMeters;
    return dx * dx + dz * dz > limit * limit;
  }

  /**
   * True when a mob is far enough inside its own territory to be a mob again.
   *
   * This is the RECHARGING radius, not the leash. It sits deliberately inside the
   * de-aggro circle (`isBeyondChaseRadius`) by {@link RE_AGGRO_RADIUS_FRACTION},
   * and the gap between the two is the whole point: it is the band a mob walks
   * through on its way home, during which it is neither hunting nor able to
   * re-aggro. Measuring both transitions against the same circle is what let the
   * frontier settle into a two-state flicker on the leash line.
   *
   * A mob with no pack reports as home unconditionally — there is no anchor to
   * walk back to. It also never reaches here: `shouldAbandonForLeavingDistrict`
   * already returns such a mob to PASSIVE_WANDER before the switch, using the
   * district circle the mob carries on itself.
   */
  private isWithinReAggroRange(slot: number): boolean {
    const packId = this.mobPackId[slot];
    if (packId === NO_PACK) return true;
    const dx = this.mobSlotX[slot] - this.packAnchorX[packId];
    const dz = this.mobSlotZ[slot] - this.packAnchorZ[packId];
    const chaseLimit = this.packMaxChase[packId] > 0
      ? this.packMaxChase[packId]
      : FRONTIER_PACK.maxChaseRadiusMeters;
    // Never wider than the leash itself: a pack whose leash is tighter than the
    // break-off radius would otherwise let a mob "rejoin" territory it was
    // never allowed to stand in.
    const leashRadius = this.packLeashRadius[packId];
    const reAggro = Math.min(chaseLimit * RE_AGGRO_RADIUS_FRACTION, leashRadius);
    return dx * dx + dz * dz <= reAggro * reAggro;
  }

  // ── Role state transitions ────────────────────────────────────────────

  /**
   * Moves a mob to a new AI state and keeps the diagnostics honest.
   *
   * The update loop counts the state a mob was IN when it entered the switch.
   * Any transition raised from inside a case therefore has to move the counters
   * by hand, and forgetting one half is the kind of bug that shows up as
   * `kiting: 0` in the F12 hook while a dozen spitters are visibly circling.
   * Routing every role transition through here removes the class entirely.
   */
  private transition(slot: number, next: FrontierAiState): void {
    const current = this.mobState[slot];
    if (current === next) return;
    this.decrementStateCount(current);
    this.mobState[slot] = next;
    this.incrementStateCount(next);
  }

  private incrementStateCount(state: FrontierAiState): void {
    switch (state) {
      case FrontierAiState.PASSIVE_WANDER: this.countPassive += 1; break;
      case FrontierAiState.SENTINEL_WATCH: this.countSentinel += 1; break;
      case FrontierAiState.ALERTING: this.countAlerting += 1; break;
      case FrontierAiState.CHASING: this.countChasing += 1; break;
      case FrontierAiState.ATTACKING: this.countAttacking += 1; break;
      case FrontierAiState.RETURNING: this.countReturning += 1; break;
      case FrontierAiState.KITING: this.countKiting += 1; break;
      case FrontierAiState.FLEE: this.countFleeing += 1; break;
      default: break;
    }
  }

  private decrementStateCount(state: FrontierAiState): void {
    switch (state) {
      case FrontierAiState.PASSIVE_WANDER: this.countPassive -= 1; break;
      case FrontierAiState.SENTINEL_WATCH: this.countSentinel -= 1; break;
      case FrontierAiState.ALERTING: this.countAlerting -= 1; break;
      case FrontierAiState.CHASING: this.countChasing -= 1; break;
      case FrontierAiState.ATTACKING: this.countAttacking -= 1; break;
      case FrontierAiState.RETURNING: this.countReturning -= 1; break;
      case FrontierAiState.KITING: this.countKiting -= 1; break;
      case FrontierAiState.FLEE: this.countFleeing -= 1; break;
      default: break;
    }
  }

  /** True when a mob in this state is allowed to spend a shot. */
  private stateCanFire(state: FrontierAiState): boolean {
    if (state === FrontierAiState.KITING
      || state === FrontierAiState.CHASING
      || state === FrontierAiState.ATTACKING) {
      return true;
    }
    // A projectile thrown while backing away is a shot the player never has to
    // answer, which is the difference between a harassment role and a nuisance.
    return state === FrontierAiState.FLEE && FRONTIER_PACK_RANGED.fireWhileFleeing;
  }

  // ── RANGED_KITER ───────────────────────────────────────────────────────

  /**
   * Decides whether a kiting mob keeps its ring, breaks off, or resumes the
   * charge.
   *
   * The three-band test is the whole role. Inside `fleeDistance` it is FLEE, so
   * a player who closes the gap gets his melee swing; between `fleeDistance` and
   * `holdDistance + holdBand` it is KITING; past the band it is CHASING again,
   * so a player who sprints away is actually chased rather than politely
   * ignored at 20 m.
   */
  private applyKiteDistance(slot: number, playerX: number, playerZ: number): void {
    const dx = this.mobSlotX[slot] - playerX;
    const dz = this.mobSlotZ[slot] - playerZ;
    const distSq = dx * dx + dz * dz;
    const fleeSq = FRONTIER_PACK_RANGED.fleeDistance * FRONTIER_PACK_RANGED.fleeDistance;
    const bandEdge = FRONTIER_PACK_RANGED.holdDistance + FRONTIER_PACK_RANGED.holdBand;
    const bandSq = bandEdge * bandEdge;

    if (distSq < fleeSq) {
      this.transition(slot, FrontierAiState.FLEE);
      return;
    }
    if (distSq < bandSq) {
      this.transition(slot, FrontierAiState.KITING);
      return;
    }
    this.transition(slot, FrontierAiState.CHASING);
  }

  /**
   * Aims a kiter at a point on its standoff ring, with a tangential term so it
   * circles instead of standing on a spoke.
   *
   * The ring point is CLAMPED BACK INTO THE LEASH. Without that, a spitter that
   * reaches the district boundary aims at a point outside it, walks to it, and
   gets caught by `DummyEnemySystem.applyLeash` — which snaps its position onto
   the circle and cancels its path every frame. The visible result is a spitter
   twitching in place on the leash line, which reads as a physics bug and is
   not one.
   */
  private stepKite(slot: number, playerX: number, playerZ: number, hasPlayer: boolean): void {
    const state = this.mobState[slot];
    if (!hasPlayer) {
      this.aimAtAnchor(slot);
      return;
    }

    const dx = this.mobSlotX[slot] - playerX;
    const dz = this.mobSlotZ[slot] - playerZ;
    const distSq = dx * dx + dz * dz;
    if (distSq < 1e-4) {
      // Standing exactly on the target: there is no radial direction to hold a
      // ring on. Perpendicular is the only sensible answer, and a hashed one so
      // two coincident spitters break apart instead of merging into one.
      const side = packHash01(slot, this.tick) < 0.5 ? 1 : -1;
      this.mobWanderHeading[slot] = normaliseAngle(this.mobWanderHeading[slot] + side * Math.PI * 0.5);
      return;
    }
    const invDist = 1 / Math.sqrt(distSq);
    const ux = dx * invDist;
    const uz = dz * invDist;

    // FLEE aims FURTHER out than the ring: it is leaving, not holding.
    const stand = state === FrontierAiState.FLEE
      ? FRONTIER_PACK_RANGED.fleeDistance * FLEE_TARGET_MULT
      : FRONTIER_PACK_RANGED.holdDistance;
    let aimX = playerX + ux * stand;
    let aimZ = playerZ + uz * stand;

    // Tangential drift. Derived from `(slot, tick)` rather than a free-running
    // accumulator so it is a pure function of the tick — no drift, no resync.
    const drift = Math.sin(packHash01(slot, 0x3f7a) * Math.PI * 2
      + this.tick * FRONTIER_PACK_RANGED.orbitSpeed * SWEEP_RATE_HZ * -1);
    aimX += -uz * drift * KITE_ORBIT_RADIUS;
    aimZ += ux * drift * KITE_ORBIT_RADIUS;

    const packId = this.mobPackId[slot];
    if (packId !== NO_PACK) {
      const leash = this.packLeashRadius[packId];
      const adx = aimX - this.packAnchorX[packId];
      const adz = aimZ - this.packAnchorZ[packId];
      const adistSq = adx * adx + adz * adz;
      const limitSq = leash * leash * KITE_LEASH_SAFETY;
      if (adistSq > limitSq) {
        const scale = (leash * KITE_LEASH_SAFETY) / Math.sqrt(adistSq);
        aimX = this.packAnchorX[packId] + adx * scale;
        aimZ = this.packAnchorZ[packId] + adz * scale;
      }
    }

    this.mobWanderHeading[slot] = normaliseAngle(
      Math.atan2(aimZ - this.mobSlotZ[slot], aimX - this.mobSlotX[slot]),
    );
  }

  /** Points a mob at its pack anchor. Used when there is no player to kite. */
  private aimAtAnchor(slot: number): void {
    const packId = this.mobPackId[slot];
    if (packId === NO_PACK) return;
    this.mobWanderHeading[slot] = normaliseAngle(
      Math.atan2(
        this.packAnchorZ[packId] - this.mobSlotZ[slot],
        this.packAnchorX[packId] - this.mobSlotX[slot],
      ),
    );
  }

  // ── FLYING_HARASSER engagement ─────────────────────────────────────────

  /**
   * Drives the mask's dive cycle from the 10 Hz sweep.
   *
   * Split from `resolveFlyMotion` on purpose: the DECISIONS (should I commit to
   * a dive?) must be made once per sweep, while the MOTION is resolved per
   * rendered frame. A decision taken per frame would re-latch the aim point
   * 6x a second and the telegraph would become a homing missile.
   */
  private stepFlyEngagement(
    slot: number,
    playerX: number,
    playerZ: number,
    hasPlayer: boolean,
    step: number,
  ): void {
    if (this.mobAirborne[slot] !== 1) return;
    const state = this.mobState[slot];
    const engaged = state === FrontierAiState.CHASING || state === FrontierAiState.ATTACKING;

    if (!engaged) {
      // De-aggro, including mid-dive. A mask that committed to a pass and then
      // had the player vanish would otherwise complete the pass into empty air
      // and then sit in CLIMB for a second and a half, which reads as a stutter
      // rather than as a decision.
      if (this.mobFlyState[slot] !== FLY_HOVER) {
        this.mobFlyState[slot] = FLY_HOVER;
        this.mobFlyTimer[slot] = 0;
      }
      this.mobDisengageTimer[slot] = 0;
      return;
    }

    // Cooldown after a completed pass, so a mask cannot chain-dive the moment
    // it finishes climbing out.
    if (this.mobDisengageTimer[slot] > 0) {
      this.mobDisengageTimer[slot] -= step;
      return;
    }

    if (this.mobFlyState[slot] !== FLY_HOVER) return;
    if (!hasPlayer) return;

    const dx = this.mobSlotX[slot] - playerX;
    const dz = this.mobSlotZ[slot] - playerZ;
    const triggerSq = FRONTIER_PACK_FLY.diveTriggerRadius * FRONTIER_PACK_FLY.diveTriggerRadius;
    if (dx * dx + dz * dz > triggerSq) return;

    // Commit the aim. The altitude comes from the TERRAIN at the aim point, not
    // from the mask's own height: a dive that starts at 3 m and ends at 3 m is
    // a glide, and one that ends at the terrain is a dive.
    this.mobAimX[slot] = playerX;
    this.mobAimZ[slot] = playerZ;
    const groundAtAim = this.resolveGroundHeight(
      playerX,
      playerZ,
      this.mobAltitude[slot] - FRONTIER_PACK_FLY.hoverMidHeight,
    );
    this.mobAimY[slot] = groundAtAim + DIVE_TARGET_CHEST_METERS;
    this.mobFlyState[slot] = FLY_TELEGRAPH;
    this.mobFlyTimer[slot] = FRONTIER_PACK_FLY.telegraphSeconds;
  }

  // ── SUPPORT_SHAMAN ─────────────────────────────────────────────────────

  /**
   * Heals wounded pack members around a shaman, through the crowd grid.
   *
   * GRID, NOT A LOOP. The mob table is 2048 entries; walking it per shaman per
   * pulse is O(shamans × mobs). `collectNeighbours` walks the 3×3 cells around
   * the shaman instead, so the cost is bounded by cell occupancy — the same
   * reason aggro diffusion uses it.
   *
   * Distance falloff is linear in radius, so the shaman directly beside a tank
   * heals it fully and one on the far edge of the aura barely reaches. Healing
   * is capped at `maxHealFraction` of max: an unbounded aura makes a tank
   * unkillable in a group fight, which removes the reason to fight the tank at
   * all.
   */
  private pulseSupport(slot: number, dt: number): void {
    const port = this.healPort;
    if (port === null) return;
    const crowd = this.crowd;
    if (crowd === null) return;
    if (this.mobFirePending[slot] === 1) return; // A shaman mid-shot is busy.

    // An idle pack healing itself is invisible bookkeeping that only ever
    // punishes the player for winning slowly. `stateCanFire` is reused as the
    // "is this mob committed to the fight" predicate rather than introducing a
    // second one that could drift from it.
    if (FRONTIER_PACK_SUPPORT.requiresAggro && !this.stateCanFire(this.mobState[slot])) return;

    const originX = this.mobSlotX[slot];
    const originZ = this.mobSlotZ[slot];
    const radius = FRONTIER_PACK_SUPPORT.pulseRadius;

    // THE PLAYER MUST BE IN THE FIGHT, not merely the shaman.
    //
    // `stateCanFire` is necessary but not sufficient, and the gap is a
    // soft-lock. A mob's only way out of CHASING is the de-aggro tether, and a
    // district spawn belongs to no pack — so `isBeyondChaseRadius` is false for
    // it forever. Aggro a district shaman once and it heals that district every
    // five seconds for the rest of the session, with the player a field away and
    // no way to make it stop. The district cannot be cleared at all.
    //
    // A healer nobody is fighting is not a mechanic. Gating on the player's
    // proximity makes the aura exactly as strong as it needs to be — full effect
    // in the fight you are having, nothing at all in one you left.
    //
    // The multiplier is generous on purpose: two pulse radii is wider than the
    // aura itself, so a shaman at the edge of its own support bubble is still
    // working for a player who is at the edge of the fight.
    const player = this.getPlayer();
    if (player !== null) {
      const pdx = player.x - originX;
      const pdz = player.z - originZ;
      const leashRadius = radius * 2;
      if (pdx * pdx + pdz * pdz > leashRadius * leashRadius) return;
    }

    const found = crowd.collectNeighbours(
      originX,
      originZ,
      this.crowdStateMask,
      SUPPORTABLE_MASK,
      this.supportScratch,
      FRONTIER_PACK_SUPPORT.maxTargets,
    );
    if (found === 0) return;

    this.countSupportPulses += 1;
    let healed = 0;
    for (let i = 0; i < found; i += 1) {
      const mobSlot = this.mobSlotOfCrowdIndex(this.supportScratch[i]);
      if (mobSlot === NO_SLOT) continue;
      const entityId = this.entityIdOfSlot[mobSlot];
      if (entityId === undefined) continue;

      const dx = this.mobSlotX[mobSlot] - originX;
      const dz = this.mobSlotZ[mobSlot] - originZ;
      const distSq = dx * dx + dz * dz;
      if (distSq > radius * radius) continue;

      const ratio = port.getHealthRatio(entityId);
      // -1 = not in the health authority (dead, or a target that slipped out of
      // the world between sweeps). >= the ceiling = already as hurt as this
      // aura is ever allowed to make it.
      if (!(ratio >= 0) || ratio >= FRONTIER_PACK_SUPPORT.maxHealFraction) continue;

      const dist = Math.sqrt(distSq);
      const falloff = 1 - dist / radius;
      const amount = port.heal(entityId, FRONTIER_PACK_SUPPORT.pulseHeal * falloff);
      if (amount > 0) healed += 1;
    }
    this.countSupportHealed += healed;

    // Announced AFTER the heal count is final, so the presentation can skip a
    // pulse that restored nothing rather than flashing a ring for no reason.
    //
    // The Y is the ground height under the shaman, NOT `mobAltitude`: that field
    // is the FLIGHT altitude and carries the hover band added on top, so using it
    // as a ground fallback would hang the ring 2.5 m in the air whenever the
    // terrain resolver is unbound. A shaman is a ground mob, so the fallback is
    // zero and the ring lands on the terrain whenever the resolver is present.
    if (healed > 0) {
      this.supportPulseObserver?.(
        originX,
        this.resolveGroundHeight(originX, originZ, 0),
        originZ,
        radius,
        healed,
      );
    }

    if (this.log && healed > 0) {
      console.log(
        `[FrontierPack] shaman pulse slot ${slot}: healed ${healed} over ${dt.toFixed(2)}s`,
      );
    }
  }

  private regenerateTokens(dt: number): void {
    const step = dt / FRONTIER_PACK.tokenRegenSeconds;
    for (let packId = 0; packId < this.packCount; packId += 1) {
      if (this.packInUse[packId] === 0) continue;
      if (this.packTokens[packId] >= FRONTIER_PACK.aggroTokenCapacity) {
        this.packTokenAccumulator[packId] = 0;
        this.countTokens += this.packTokens[packId];
        continue;
      }
      this.packTokenAccumulator[packId] += step;
      // A large dt (a backgrounded tab) refills several tokens at once rather
      // than crediting a fraction that would round away to nothing.
      while (
        this.packTokenAccumulator[packId] >= 1
        && this.packTokens[packId] < FRONTIER_PACK.aggroTokenCapacity
      ) {
        this.packTokenAccumulator[packId] -= 1;
        this.packTokens[packId] += 1;
      }
      this.countTokens += this.packTokens[packId];
    }
  }

  // ── Aggro diffusion ───────────────────────────────────────────────────

  /**
   * A mob took damage. Wakes it outright, then spends pack tokens to ripple.
   *
   * The hit mob is woken unconditionally — it was shot, it knows why — while
   * every other wake costs a token. That asymmetry is the anti-AoE rule: the
   * cost of a shotgun is bounded by the bucket, not by how many bodies it
   * happens to geometrically cover.
   *
   * @returns how many neighbours were woken, for the caller's diagnostics.
   */
  onMobDamaged(entityId: string, impactX: number, impactZ: number): number {
    if (this.disposed) return 0;
    const slot = this.slotOfEntity.get(entityId);
    if (slot === undefined) return 0;

    this.mobState[slot] = FrontierAiState.CHASING;
    this.mobAlertTicks[slot] = 0;

    const packId = this.mobPackId[slot];
    if (packId === NO_PACK) return 0;

    const available = this.packTokens[packId];
    if (available === 0) {
      this.countRipplesRefused += 1;
      return 0;
    }

    const wakeCount = Math.min(available, FRONTIER_PACK.maxRippleWakes);
    this.packTokens[packId] = available - wakeCount;

    // Neighbour lookup goes through the crowd grid, so the ripple is bounded by
    // cell occupancy rather than by the pack population. `crowdStateMask` is
    // indexed by CROWD index, and bit 0 marks a state that may be woken.
    let woken = 0;
    if (this.crowd !== null) {
      const found = this.crowd.collectNeighbours(
        impactX,
        impactZ,
        this.crowdStateMask,
        WAKEABLE_MASK,
        this.wakeScratch,
        wakeCount,
      );
      for (let i = 0; i < found; i += 1) {
        const crowdIndex = this.wakeScratch[i];
        const mobSlot = this.mobSlotOfCrowdIndex(crowdIndex);
        if (mobSlot === NO_SLOT || mobSlot === slot) continue;
        this.mobState[mobSlot] = FrontierAiState.ALERTING;
        // Staggered so they charge as a wedge rather than arriving as a wall.
        this.mobAlertTicks[mobSlot] = Math.max(
          1,
          i * FRONTIER_PACK.alertStaggerFrames,
        );
        this.mobWanderTimer[mobSlot] = 0;
        woken += 1;
      }
    }

    if (woken > 0) this.countRipplesServed += 1;
    if (this.log && woken > 0) {
      console.log(`[FrontierPack] ripple from ${entityId}: woke ${woken}, tokens left ${this.packTokens[packId]}`);
    }
    return woken;
  }

  /**
   * A sleeping mob notices the player standing next to it, and pays for it.
   *
   * Costs exactly one aggro token, the same currency a ripple costs and the
   * same currency a pack of five regenerates at one per 3 s. That is the whole
   * reason this is not simply "wake on proximity": without the charge, a player
   * walking through a fifty-mob pack puts the entire pack into ALERTING on the
   * same frame, and the crowd collapses into one undifferentiated wall — which
   * is what the token bucket was introduced to prevent.
   *
   * With the charge, the mob or two nearest the player wakes, the rest of the
   * pack stays down, and the ones that did wake trickle in over the next few
   * seconds as tokens regen. The field stays a sleeping horde that you disturb
   * rather than a field that ignores you.
   *
   * A mob with no pack has no tokens, so it cannot wake this way — it is woken
   * by damage instead, which always works and costs nothing, and is the correct
   * rule: a district spawn has no pack-mates to hold the line with.
   */
  private raiseAwareness(slot: number): void {
    const packId = this.mobPackId[slot];
    if (packId === NO_PACK) {
      // No pack, so no tokens — and no ripple either, because `onMobDamaged`
      // returns before spending anything for a packless mob. That is what makes
      // waking it unbudgeted safe: there is no mechanism by which one mob waking
      // could wake its neighbours. They each have to notice you themselves, at
      // their own radius, at their own moment. Walking through a field of these
      // wakes the ones you brush past and nothing else.
      //
      // This is the freeplay case, and it was the reason the whole horde looked
      // broken: a level's own `enemySpawner` prefabs carry no `aureliaZoneId`, so
      // their mobs are never sentinels and have no pack to spend from, and the
      // ONLY aggro source in the entire system was a token that did not exist
      // for them. They stood in a field facing the player and never moved.
      this.mobState[slot] = FrontierAiState.ALERTING;
      this.mobAlertTicks[slot] = FRONTIER_PACK.alertTicks;
      this.mobWanderTimer[slot] = 0;
      return;
    }
    if (this.packTokens[packId] <= 0) {
      this.countRipplesRefused += 1;
      return;
    }
    this.packTokens[packId] -= 1;
    // The accumulator is the fraction of progress toward the NEXT token, so it
    // is spent with this one rather than left to combine with it.
    this.packTokenAccumulator[packId] = 0;
    this.mobState[slot] = FrontierAiState.ALERTING;
    // The full alert window, not a stagger: this mob noticed the player itself,
    // it did not hear a neighbour. Staggering is for the wedge a shockwave
    // produces, where arrival as a wall is the failure.
    this.mobAlertTicks[slot] = FRONTIER_PACK.alertTicks;
    this.mobWanderTimer[slot] = 0;
    // The idle phase is deliberately left alone: ALERTING steers on the wander
    // heading, not the step target, so the stand phase is not what holds the mob
    // still during its alert window.
  }

  /**
   * Sentinel alarm: wakes a full wedge of its own pack, bypassing the bucket.
   *
   * Bypasses deliberately — a sentinel spotting the player at 9 m is a
   * different event from a player landing a shot, and gating it would make the
   * sentinel decorative. It is still bounded by `maxRippleWakes`.
   */
  private raiseSentinelAlarm(sentinelSlot: number): void {
    const packId = this.mobPackId[sentinelSlot];
    if (packId === NO_PACK) return;

    let woken = 0;
    for (let slot = 0; slot < this.entityIdOfSlot.length && woken < FRONTIER_PACK.maxRippleWakes; slot += 1) {
      if (this.entityIdOfSlot[slot] === undefined) continue;
      if (this.mobPackId[slot] !== packId) continue;
      if (this.mobState[slot] !== FrontierAiState.PASSIVE_WANDER) continue;
      this.mobState[slot] = FrontierAiState.ALERTING;
      this.mobAlertTicks[slot] = Math.max(1, woken * FRONTIER_PACK.alertStaggerFrames);
      this.mobWanderTimer[slot] = 0;
      woken += 1;
    }
    if (woken > 0) this.countRipplesServed += 1;
  }

  // ── Crowd bridge ──────────────────────────────────────────────────────

  /** Set by `fillCrowdFrame`; the aggro lookup needs the populated grid. */
  private crowd: FrontierCrowdSystem | null = null;

  /** Reverse map from crowd index to mob slot, rebuilt on every fill. */
  private readonly slotOfCrowdIndex = new Int32Array(MAX_MOBS);
  private readonly crowdIndexStamp = new Uint16Array(MAX_MOBS);

  /**
   * Pushes every tracked mob into the crowd system with its state weight.
   *
   * Iterates the mob table directly rather than taking a caller-built position
   * array: `syncMob` already cached each mob's XZ, so an external buffer would
   * be a second copy of state that could disagree with the first.
   *
   * The pack system owns the push order, which is what lets it keep a reverse
   * index and answer "which mob is in this grid slot" without a lookup table.
   */
  fillCrowdFrame(crowd: FrontierCrowdSystem): void {
    this.crowd = crowd;
    const stamp = this.tick % FRAME_STAMP_MODULO;

    for (let slot = 0; slot < this.entityIdOfSlot.length; slot += 1) {
      if (this.entityIdOfSlot[slot] === undefined) continue;
      // Airborne mobs never enter the ground grid. They still hold a slot — the
      // state machine, the tether and the steering delegate all need them — they
      // are simply invisible to the broadphase.
      if (this.mobAirborne[slot] === 1) {
        this.mobCrowdIndex[slot] = NO_SLOT;
        continue;
      }
      const state = this.mobState[slot];
      const role = this.mobRole[slot];
      const crowdIndex = crowd.pushActor({
        entityId: this.entityIdOfSlot[slot] as string,
        x: this.mobSlotX[slot],
        y: 0,
        z: this.mobSlotZ[slot],
        // Contact radius follows the role AND the template's custom scale, so a
        // 4.4 m brute occupies a 4.4 m circle. A radius that does not track the
        // silhouette is a pack that visibly interpenetrates: bodies stand a
        // metre apart at the shoulders while the solver, working to a knee-height
        // circle, happily stacked them.
        radius: MOB_CONTACT_RADIUS
          * FRONTIER_PACK_ROLE.contactRadius[role]
          * this.mobScale[slot],
        separationWeight: this.roleSeparationWeight(slot),
        // The wander heading is the mob's live facing for every state that
        // steers on it (PASSIVE_WANDER, ALERTING, the ranged standoff
        // phases). For the states that steer elsewhere (CHASING at the
        // player, RETURNING at the anchor) it is the last facing — which
        // is also what the visual layer shows until the next sweep, and
        // what the alignment force needs: boids align the heading they
        // actually hold. The two trig calls are the honest cost of a
        // heading representation and run once per mob per frame, not per
        // neighbour.
        headingX: Math.cos(this.mobWanderHeading[slot]),
        headingZ: Math.sin(this.mobWanderHeading[slot]),
      });
      this.mobCrowdIndex[slot] = crowdIndex;
      if (crowdIndex < 0 || crowdIndex >= MAX_MOBS) continue;
      this.slotOfCrowdIndex[crowdIndex] = slot;
      this.crowdIndexStamp[crowdIndex] = stamp;
      // Bit 0 marks "may be woken by a ripple". A CHASING or ALERTING mob is
      // already awake, and a SENTINEL is handled by its own alarm path.
      // Bit 1 marks "may be healed by a shaman's aura", which is independent:
      // an awake tank is exactly the target a healer exists for.
      //
      // THE HEAL SET IS TANKS AND SHAMANS ONLY, and that is a decision rather
      // than an omission. A healer that topped up every grunt would make the
      // whole pack unkillable at the cost of the aura, and the player's read
      // would be "this fight is not winnable" rather than "there is a priority
      // target I have not dealt with". Restricting it to the durable roles makes
      // the ring a TOOL: the answer to a tank that will not go down is to kill
      // the shaman first, and the answer is legible because the ring is visible.
      let mask = state === FrontierAiState.PASSIVE_WANDER ? WAKEABLE_MASK : 0;
      if (role === PackRole.SUPPORT_SHAMAN || role === PackRole.TANK_BRUTE) {
        mask |= SUPPORTABLE_MASK;
      }
      this.crowdStateMask[crowdIndex] = mask;
    }
  }

  private mobSlotOfCrowdIndex(crowdIndex: number): number {
    const stamp = this.tick % FRAME_STAMP_MODULO;
    if (crowdIndex < 0 || crowdIndex >= MAX_MOBS) return NO_SLOT;
    if (this.crowdIndexStamp[crowdIndex] !== stamp) return NO_SLOT;
    return this.slotOfCrowdIndex[crowdIndex];
  }

  /**
   * Captures the crowd solver's resolved deltas as per-mob velocities.
   *
   * Called after `crowd.apply()`. The solver reports a per-frame DISPLACEMENT
   * capped at `FRONTIER_CROWD.maxSeparationMeters`; to use it as a velocity it
   * is divided by the sweep interval and scaled, so the visual nudge stays
   * within the same budget the clamp already guarantees.
   */
  captureSeparation(dt: number): void {
    const crowd = this.crowd;
    // At a 10 Hz sweep and a 0.45 m displacement cap this reaches ~2.5 m/s
    // before the follow scale, which is a strong shove. That is intended: the
    // cap exists so a mob can never be flung, and the follow scale is the dial.
    const scale = dt > 0 ? FRONTIER_PACK.separationFollowScale / dt : 0;
    for (let slot = 0; slot < this.entityIdOfSlot.length; slot += 1) {
      if (this.entityIdOfSlot[slot] === undefined) continue;
      const crowdIndex = this.mobCrowdIndex[slot];
      if (crowd === null || crowdIndex === NO_SLOT) {
        this.mobNudgeX[slot] = 0;
        this.mobNudgeZ[slot] = 0;
        continue;
      }
      this.mobNudgeX[slot] = crowd.getResolvedDeltaX(crowdIndex) * scale;
      this.mobNudgeZ[slot] = crowd.getResolvedDeltaZ(crowdIndex) * scale;
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

/** Idle phase 0: motionless. */
const PHASE_STAND = 0;
/** Idle phase 1: shuffling toward a step target. */
const PHASE_STEP = 1;

/**
 * Sweep rate the idle timings are expressed against.
 *
 * The pack system is driven by the director's 10 Hz frontier sweep, so a
 * "4 second" stand is 40 of these. Kept as a named constant because the
 * contract values are written in seconds and a reader has no other way to know
 * what a sweep is.
 */
const SWEEP_RATE_HZ = 10;

/** Bit 0 of the per-crowd-index mask: this mob may be woken by a ripple. */
const WAKEABLE_MASK = 0x01;

/**
 * Bit 1 of the same mask: this mob may be healed by a shaman's aura.
 *
 * A separate bit rather than a second pass: `collectNeighbours` takes one
 * required flag per call, and a shaman's pulse and a damage ripple legitimately
 * want different populations (an AWAKE tank should be healed but not woken).
 */
const SUPPORTABLE_MASK = 0x02;

/** Flight state 0: circling the pack anchor on a soft 3D sinusoid. */
const FLY_HOVER = 0;
/** Flight state 1: nose down, aim latched, 0.4 s before the pass. */
const FLY_TELEGRAPH = 1;
/** Flight state 2: committed straight-line run at the player. */
const FLY_DIVE = 2;
/** Flight state 3: climbing back to the hover band. */
const FLY_CLIMB = 3;

/**
 * How far past its flee radius a retreating kiter aims, in multiples.
 * 1.8 puts a 3.5 m flee trigger at a 6.3 m stand-off: far enough that the
 * player has to sprint to follow, not far enough that the mob outruns its own
 * leash.
 */
const FLEE_TARGET_MULT = 1.8;

/** Radius of the tangential drift a kiter traces around its ring, in meters. */
const KITE_ORBIT_RADIUS = 2.2;

/**
 * Fraction of the leash a kiter is allowed to aim at.
 * Below 1.0 on purpose: the aim point is pulled strictly inside the boundary so
 * the mob approaches the clamp rather than resting on it, where
 * `DummyEnemySystem.applyLeash` would snap and path-cancel every frame.
 */
const KITE_LEASH_SAFETY = 0.85;

/**
 * RE-AGGRO HYSTERESIS — the band a broken-off mob has to walk back through.
 *
 * As a fraction of the de-aggro radius, so it scales with whatever leash a pack
 * was authored with. 0.72 turns the 25 m break-off the frontier uses into a
 * re-aggro at ~18 m.
 *
 * WHY TWO RADII. Break-off and re-aggro used to be measured against the same
 * circle, and a mob standing anywhere near it could not settle: it broke off at
 * the de-aggro radius, walked the few metres back to the leash radius, counted
 * as home, and the next ripple or sentinel scan woke it — straight back into
 * CHASING, where it crossed the break-off line again on the very next sweep.
 * Two states, one second, forever, which is what "the zombies walk in circles"
 * looked like from the outside.
 *
 * A band between the two radii means a mob that has given up must commit to
 * walking all the way home before it is eligible to be a threat again, so the
 * break-off becomes a decision the mob makes once rather than a state it
 * oscillates between.
 */
const RE_AGGRO_RADIUS_FRACTION = 0.72;

/** Height above a mob's own ground line a spitter aims at. */
const RANGED_AIM_CHEST_METERS = 1.1;

/** Height above the terrain a dive commits to. Roughly the player's chest. */
const DIVE_TARGET_CHEST_METERS = 1.4;

/**
 * Clamps a computed velocity to a finite pair, zeroing anything else.
 *
 * The three divide sites in the steering path are already guarded (`distSq <
 * arrivalSq`, `distSq < 1e-6`, and the non-stepping states return zero), and
 * ingest rejects non-finite XZ, so a NaN should be unreachable. This is the
 * belt to those braces: a single non-finite value written into a transform is
 * permanent, and the failure surfaces much later as a mob that has vanished
 * from every spatial query.
 *
 * @returns true when the scratch holds a finite velocity.
 */
function writeFinite(scratch: { x: number; z: number }): boolean {
  if (Number.isFinite(scratch.x) && Number.isFinite(scratch.z)) return true;
  scratch.x = 0;
  scratch.z = 0;
  return false;
}

/**
 * Contact radius handed to the crowd solver, in meters. Shy of the mesh.
 *
 * 0.68 is the pre-rescale 0.4 × `ENEMY_SILHOUETTE_SCALE`. A contact radius
 * that does not follow the silhouette is a pack that visibly interpenetrates:
 * bodies would stand a metre apart at the shoulders while the solver, working
 * to a knee-height radius, happily stacked them.
 */
const MOB_CONTACT_RADIUS = 0.68;

/** Wraps an angle into [-PI, PI] without the branchy manual modulo. */
function normaliseAngle(angle: number): number {
  const twoPi = Math.PI * 2;
  let wrapped = angle % twoPi;
  if (wrapped > Math.PI) wrapped -= twoPi;
  else if (wrapped < -Math.PI) wrapped += twoPi;
  return wrapped;
}

/**
 * Interpolates between two angles the short way round.
 *
 * Averaging raw angles is wrong across the +/-PI seam: blending 3.13 and -3.13
 * the naive way yields 0, which points the mob in exactly the opposite
 * direction. The difference is wrapped first so the interpolation takes the
 * short arc.
 */
function blendAngle(from: number, to: number, t: number): number {
  const twoPi = Math.PI * 2;
  let delta = (to - from) % twoPi;
  if (delta > Math.PI) delta -= twoPi;
  else if (delta < -Math.PI) delta += twoPi;
  return normaliseAngle(from + delta * t);
}
