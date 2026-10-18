/**
 * FrontierPackSystemTypes.ts
 * ╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝
 *
 * All interfaces and types formerly defined inline in FrontierPackSystem.ts,
 * extracted so the simulation file is not a wall of type declarations. No
 * behaviour changes — every field, docblock and type member is identical.
 */

import type { FrontierAiState } from './FrontierContracts';

/**
 * A mob registration request. The pack system owns the returned slot.
 */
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
