/**
 * Frontier pack — the contract both sides of the wire agree on.
 *
 * WHY THIS IS IN shared-contracts AND NOT IN EITHER RUNTIME
 * -------------------------------------------------------
 * The mob archetype table, the state bitmask and the snapshot record shape are
 * read by the server (to simulate) and by the client (to draw). A client that
 * imported the server's `FrontierPackRuntime` would pull in the whole pack
 * simulation — a layering violation that has bitten this project before — and a
 * server that imported the client's would do the same in the other direction.
 *
 * So the *data* is shared and the *behaviour* is not. `FrontierPackRuntime`
 * (server) and `FrontierPackPresenter` (client) each implement the behaviour
 * against this contract, independently. That is the same split the loot system
 * already uses, and the reason `attemptSmithRoll` exists on both sides.
 *
 * WHAT IS DELIBERATELY NOT HERE
 * -----------------------------
 * No AI, no movement integration, no separation, no spawn policy. Those are
 * server-only, and putting any of them in a shared module would make them
 * editable from the client.
 */

/** The upper bound on simultaneously simulated mobs per session. */
export const MAX_FRONTIER_PACK_ACTORS = 256;

/**
 * The four non-elite tiers plus the elite.
 *
 * Numbers are deliberately unremarkable: Phase 3's acceptance is "both clients
 * see the same pack", not "the difficulty curve is correct". These exist so the
 * mechanism is exercised end to end, and re-tuning them is a separate job.
 *
 * `visualPrefab` was added 2026-10-05, and the choice of which enemy is which is
 * driven by SIZE: the presenter's composite bodies are authored at roughly human
 * height, and the tier's job is to read at a glance as "small thing", "the thing
 * that hurt me", "the big one". Getting the silhouette ordering right matters more
 * than matching a tier to a species, because a player who cannot tell a stalker
 * from a brute loses the one piece of information the render is there to give.
 *
 *   low   ~1.2 m  crouched, four-legged  -> reads as small and quick
 *   mid   ~1.8 m  upright, two legs      -> reads as the common shape
 *   high  ~2.2 m  broad-shouldered       -> reads as a bruiser
 *   elite ~3.0 m  massive                -> reads as the boss
 */
export const PACK_ARCHETYPES: readonly PackMobArchetype[] = [
  {
    id: 'pack_common_low',
    label: 'Crownspire Grunt',
    entityType: 'prop',
    moveSpeed: 2.1,
    detectionRange: 16,
    meleeRange: 2.2,
    maxHealth: 60,
    halfExtents: { x: 0.5, y: 0.9, z: 0.5 },
    renderData: { meshType: 'box', color: 0x7a4a3a, geometry: { width: 1, height: 1.8, depth: 1 } },
    visualPrefab: 'enemy_jungle_stalker',
    lootTableId: 'loot_low',
    eliteModifierId: null,
  },
  {
    id: 'pack_common_mid',
    label: 'Old Growth Stalker',
    entityType: 'prop',
    moveSpeed: 2.8,
    detectionRange: 20,
    meleeRange: 2.4,
    maxHealth: 120,
    halfExtents: { x: 0.6, y: 1, z: 0.6 },
    renderData: { meshType: 'box', color: 0x5a6b3a, geometry: { width: 1.2, height: 2, depth: 1.2 } },
    visualPrefab: 'enemy_hollow_stalker',
    lootTableId: 'loot_mid',
    eliteModifierId: null,
  },
  {
    id: 'pack_common_high',
    label: 'Sunwell Sentinel',
    entityType: 'prop',
    moveSpeed: 3.2,
    detectionRange: 24,
    meleeRange: 2.6,
    maxHealth: 210,
    halfExtents: { x: 0.7, y: 1.1, z: 0.7 },
    renderData: { meshType: 'box', color: 0x3a5a7a, geometry: { width: 1.4, height: 2.2, depth: 1.4 } },
    visualPrefab: 'enemy_tusked_brute',
    lootTableId: 'loot_high',
    eliteModifierId: null,
  },
  {
    id: 'pack_elite',
    label: 'Crownspire Elite',
    entityType: 'prop',
    moveSpeed: 3.6,
    detectionRange: 28,
    meleeRange: 3,
    maxHealth: 900,
    halfExtents: { x: 1, y: 1.5, z: 1 },
    renderData: { meshType: 'box', color: 0xc8a030, geometry: { width: 2, height: 3, depth: 2 } },
    visualPrefab: 'enemy_oblivion_warden',
    lootTableId: 'loot_elite',
    eliteModifierId: 'elite_aurora',
  },
];

export const PACK_ARCHETYPES_BY_ID: ReadonlyMap<string, PackMobArchetype> = new Map(
  PACK_ARCHETYPES.map((archetype) => [archetype.id, archetype]),
);

/**
 * Mob lifecycle, as a bitmask. See the note on `PackStateBits` below.
 *
 * Every state here is reachable, and each one is a distinct thing the client
 * can act on:
 *
 *  - `wander`  — patrolling its spawn orbit.
 *  - `chase`   — has a target and is closing on it. No damage yet.
 *  - `attack`  — COMMITTED to a swing. Telegraphed for
 *                `PACK_ATTACK_WINDUP_SECONDS`, then the hit lands. This is the
 *                state the player reacts to, and it is why a mob that has
 *                reached you is distinguishable from one merely walking at you.
 *  - `return`  — lost its target, walking back to its spawn anchor.
 *  - `dead`    — a released SoA slot holding a corpse, not a live mob.
 *  - `idle`    — the fallback for an unrecognised bitmask. Decoding an
 *                unknown value must not throw, and must not be mistaken for a
 *                live combat state.
 *
 * `idle` and `dead` were previously declared but never ASSIGNED by the
 * runtime, so both arms of this union were fiction; `attack` did not exist at
 * all and a mob in melee range dealt damage on a bare timer with no tell.
 */
export type PackMobState = 'idle' | 'wander' | 'chase' | 'attack' | 'return' | 'dead';

export interface PackMobArchetype {
  id: string;
  /** Display name, replicated so the client need not look it up. */
  label: string;
  entityType: string;
  moveSpeed: number;
  detectionRange: number;
  meleeRange: number;
  maxHealth: number;
  /** Half-extents of the collision volume. Drives both scale and hit radius. */
  halfExtents: { x: number; y: number; z: number };
  renderData: {
    meshType: string;
    color: number;
    geometry: Record<string, unknown>;
  };
  /**
   * Which prefab to DRAW, or null to draw `renderData`'s primitive.
   *
   * This is the field the audit called "a Phase 3 follow-up" and the presenter
   * called a reason it drew boxes. Both were right about the state and wrong
   * about the consequence: the type had no place to name a prefab, so the
   * renderer had nothing to read and fell back to a `BoxGeometry`.
   *
   * A NAME, not the prefab itself. The prefab catalogue is client-side content
   * (`client/src/assets/prefabs/`), and duplicating a composite body into this
   * shared table would put two copies of every enemy's geometry in the repo with
   * no way to tell which one the renderer read — the `duplicate-mapping-ownership`
   * shape in AGENTS.md §4. So the contract carries the key and the client
   * resolves it against the one catalogue that owns the body.
   *
   * `null` is not a fallback for "unauthored": it means "this mob is intentionally
   * a primitive". A name that does not resolve is a different thing entirely and
   * is reported, not silently turned into a cube.
   */
  visualPrefab: string | null;
  /** Which drop table this archetype rolls on death. */
  lootTableId: string;
  /** Elite modifier id, or null for a common mob. */
  eliteModifierId: string | null;
}

/**
 * Pack state as a bitmask, one byte per mob.
 *
 * A bitmask rather than a 2-bit enum so a future state can be added without
 * breaking the wire format: a new bit is a new value, whereas a widened enum
 * would make every old client misread every mob it receives.
 */
export const PackStateBits = {
  Idle: 1 << 0,
  Wander: 1 << 1,
  Chase: 1 << 2,
  Return: 1 << 3,
  Dead: 1 << 4,
  /** Set when HP changed since the last snapshot, so `h` is meaningful. */
  Dirty: 1 << 5,
  /**
   * Winding up a melee strike.
   *
   * This is the bit the sprint was missing. Without it a mob that reached
   * melee range simply stood there and applied damage on a 0.9 s timer, so
   * "about to hit me" and "standing next to me" were the same picture — the
   * player got a damage number with no tell, and no way to react to one.
   *
   * `Attack` occupies bit 6, above `Dirty` rather than below it, so the
   * historical bit values are untouched: a bitmask widened at the top is the
   * whole reason this format was chosen.
   */
  Attack: 1 << 6,
} as const;

/** Decode a state bitmask back to a state name. Shared so both agree. */
export function decodePackState(bits: number): PackMobState {
  // Ordered by specificity: Dead must beat the live states, or a mob that died
  // on the same frame it was attacking renders as an attacker for one frame.
  // Attack beats Chase because a winding-up mob is still chasing its target —
  // it simply has committed — and the client needs the commit, not the pursuit.
  if (bits & PackStateBits.Dead) return 'dead';
  if (bits & PackStateBits.Attack) return 'attack';
  if (bits & PackStateBits.Chase) return 'chase';
  if (bits & PackStateBits.Return) return 'return';
  if (bits & PackStateBits.Wander) return 'wander';
  return 'idle';
}

/**
 * Encode a state name to its bitmask value. The inverse of `decodePackState`.
 *
 * This function existed in THREE hand-rolled copies — here, in
 * `FrontierPackRuntime.stateToCode`, and in `FrontierPackSnapshot.stateToBits`
 * — while one of those copies carried a comment asserting that the encoding
 * "lives in shared-contracts so the client's decoder and this encoder cannot
 * drift". They were byte-identical, and adding a state meant editing all
 * three, which is precisely the drift the comment was warning about. The
 * decoder and the encoder are now two halves of one pair.
 */
export function encodePackState(state: PackMobState): number {
  switch (state) {
    case 'idle': return PackStateBits.Idle;
    case 'wander': return PackStateBits.Wander;
    case 'chase': return PackStateBits.Chase;
    case 'attack': return PackStateBits.Attack;
    case 'return': return PackStateBits.Return;
    case 'dead': return PackStateBits.Dead;
    default: return PackStateBits.Idle;
  }
}

/**
 * How long a mob telegraphs before its hit lands, and how long it then rests.
 *
 * Both are in seconds and both are part of the combat contract, not tuning:
 * the client reads `Attack` and starts a wind-up animation, so a mismatch
 * between this and the client's animation length means the tell fires at the
 * wrong moment. Shared so both sides read one number.
 */
export const PACK_ATTACK_WINDUP_SECONDS = 0.45;
export const PACK_ATTACK_COOLDOWN_SECONDS = 0.9;

/**
 * One mob in a pack snapshot.
 *
 * Field names are single characters because this list is the highest-volume
 * thing the frontier sends: `archetypeId` becomes `a` for roughly a third less
 * payload, which is nothing at 8 mobs and decisive at 50.
 */
export interface PackMobSnapshot {
  /**
   * The mob's SoA slot. NOT unique — slots are recycled when a mob dies, so
   * this identifies a slot, never a mob. Always read together with `g`.
   */
  i: number;
  /**
   * Generation of slot `i`, bumped server-side on every release.
   *
   * A client that already has a mob in slot `i` at generation `g'` must DROP a
   * record whose `g` differs, rather than overwrite it. Without this, recycling
   * a slot silently turns any in-flight record for a dead mob into a teleport
   * for whichever mob took its place, and a late hit confirmation into a hit
   * spark on a live, unrelated mob.
   *
   * Non-zero, and required. Zero is reserved so a malformed or legacy record
   * is detectable rather than ambiguous. An old client ignores the extra field
   * harmlessly, so this deploys without a version handshake: the server and
   * client are built and shipped by the same Render command.
   */
  g: number;
  /** Archetype id. */
  a: string;
  x: number;
  y: number;
  z: number;
  /** Yaw only. The pack never pitches or rolls a mob. */
  r: number;
  /** State bitmask. See `PackStateBits`. */
  s: number;
  /** HP. Present only when the `Dirty` bit is set. */
  h?: number;
}

export interface PackSnapshotPayload {
  /** Server tick this describes. Clients discard snapshots older than this. */
  tick: number;
  timestamp: number;
  mobs: PackMobSnapshot[];
  /**
   * True on the first snapshot and after any full resend. Tells the client to
   * replace its mob list wholesale rather than merge into it — which is the
   * only way a despawn can be expressed, since absence is not a field.
   */
  full: boolean;
}

/** The player shape the mob simulation reads. Read-only by contract. */
export interface FrontierPackPlayerView {
  id: string;
  position: { x: number; y: number; z: number };
  dead: boolean;
  /** Read for tier scaling; never written. */
  level?: number;
}

/** Default snapshot cadence, in Hz. Exposed so both sides interpolate alike. */
export const DEFAULT_PACK_SNAPSHOT_HZ = 20;
