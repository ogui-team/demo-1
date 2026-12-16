/**
 * FrontierPackRuntime — the server-authoritative frontier mob population.
 *
 * THIS IS A PORT, NOT A MOVE. The client still owns its own pack system
 * (`FrontierPackSystem`, `FrontierCrowdSystem`, `FrontierPackSpawner`) for the
 * single-player case, and nothing here imports any of them. The sprint plan is
 * explicit that shared code between client and server is the failure mode to
 * avoid: those three systems sit on the client side of a layering boundary and
 * pull in entity managers, meshes and the crowd grid. Coupling the server to
 * them would make the server untestable without a browser and would mean a
 * rendering change could break replication.
 *
 * So everything here is written against plain numbers. That is also why it is
 * readable: the whole runtime is a Map of structs and a tick function.
 *
 * WHY STRUCTURED ARRAYS AND NOT OBJECTS
 * -------------------------------------
 * The claim that the client's `FrontierCrowdSystem` is allocation-free was
 * verified (`Float32Array`, `MAX_ACTORS = 256`) — but that property belongs to
 * the *original*, and this sprint plan's own open question says so explicitly:
 * the properties of the original do not transfer to a reimplementation. So
 * this is SoA from the start rather than copied afterwards, and the numbers
 * are exposed through `getDiagnostics()` so the assumption can be measured
 * instead of assumed. See the open question in the plan, section 7.5.
 *
 * THE ZONE MODEL
 * --------------
 * Shared zones, not per-player phasing. The design decision is recorded in
 * memory (`aurelia-design-decisions.md` §2): players standing together must be
 * able to attack the same mob, and per-player zones cause ghosting — player A
 * sees mobs player B cannot, and A's hits land on things B does not know
 * exist. So a mob belongs to a zone, a zone is simulated once, and the number
 * of mobs a zone costs does not grow with the player count.
 */

import { type Vec3 } from '../sessionContracts';
import {
  MAX_FRONTIER_PACK_ACTORS,
  PACK_ARCHETYPES,
  PACK_ARCHETYPES_BY_ID,
  encodePackState,
  getPackArchetypeForBand,
  getPackArchetypeForVariantBand,
  PACK_ATTACK_WINDUP_SECONDS,
  PACK_ATTACK_COOLDOWN_SECONDS,
  PACK_AI_INTEREST_RADIUS_METRES,
  FROST_SLOW_FACTOR,
  getPackMobSkill,
  getPackSkillForArchetype,
  type EnemyVariantId,
  type FrontierPackPlayerView,
  type PackArchetypeBand,
  type PackMobArchetype,
  type PackMobSkillId,
  type PackMobState,
  type WorldWeather,
  nightSpawnEliteBonus,
} from '@shared/contracts';

export { MAX_FRONTIER_PACK_ACTORS, PACK_ARCHETYPES, PACK_ARCHETYPES_BY_ID };
// `FrontierPackPlayerView` is deliberately NOT re-exported here. It is exported
// further down, next to the port that actually uses it, where it carries a
// comment saying which shape it is. Listing it in both places is a duplicate
// identifier, and keeping the bulk list free of it means there is exactly one
// place in this file that names it.
export type { PackMobArchetype, PackMobState };

/** A zone: a shared spawn area simulated once for every player in it. */
export interface PackZone {
  id: string;
  center: Vec3;
  radius: number;
  /** How many mobs this zone should keep alive. Re-evaluated every tick. */
  populationTarget: number;
  /**
   * Zone tier, drives which archetypes spawn here.
   *
   * NOT "1-6": the authored table reaches 12 (`verdant-hollow`). `rollArchetype`
   * handled 12 correctly all along; the old comment claiming a 1-6 range was
   * stale and would have led someone to clamp it.
   */
  tier: number;
  /**
   * How many authored spawn points this zone has. Zero or less means "no
   * authored spawners, fall back to the whole disc".
   *
   * Authored per zone (3-6) and previously dropped on the floor by
   * `_armFrontierPackZones`, which mapped only radius/cap/level. Mobs were
   * then scattered across the entire disc rather than around the points the
   * level designer actually placed.
   */
  spawnerCount: number;
  /**
   * How far, in metres, a mob may spawn from its chosen spawner.
   *
   * Authored per zone (12-16 m). This is the number that expresses the
   * intended density: without it, `populationCap: 4` in a 64 m radius meadow
   * could place all four mobs 60 m from the centre.
   */
  spawnRadius: number;
  /**
   * The zone's weighted variant roster, forwarded from the shared zone table.
   *
   * This is what makes a district's authored population VISIBLE in
   * multiplayer. Until 2026-10-09 the server chose `pack_common_low/mid/high`
   * from the tier alone and dropped the roster entirely, so every zone on the
   * 10 km map produced the same three bodies — the roster, the variant and the
   * packRole existed only for the offline dummy spawner. `rollArchetype` now
   * rolls a variant from these weights and resolves it through the shared
   * variant × band matrix; the ELITE roll above the bands is deliberately
   * variant-less, because a capped boss chance is a difficulty knob and not a
   * population flavour.
   *
   * `packRole` and `enemyType` are carried in the zone table's entries but are
   * NOT consumed here: they drive singleplayer AI behaviour (kiter, shaman,
   * flying), and giving the SERVER roles is a behaviour change — AI, telegraphs,
   * the snapshot — not a content roll. Passing the entries through structurally
   * keeps that door open without pretending it is open now.
   *
   * Required, and empty is a meaningful value: `[]` says "no authored flavour,
   * use the band fallback", which is what every test fixture and any future
   * non-Aurelia zone gets. Making it optional instead would let a call site
   * forget it, and "forgot the roster" and "zone has no roster" are the exact
   * distinction this field was added to make observable.
   */
  roster: readonly PackZoneRosterMember[];
}

/** One weighted roster entry, as the runtime consumes it. */
export interface PackZoneRosterMember {
  variantId: EnemyVariantId;
  weight: number;
}

/** The player shape the pack reads. Re-exported from the shared contract. */
export type { FrontierPackPlayerView };

/** Everything the runtime needs from the outside world, as ports. */
export interface FrontierPackRuntimePorts {
  /**
   * Live players. Read-only — the runtime never writes to a player, and the
   * player's own health is the server's, not the pack's.
   */
  getPlayers: () => FrontierPackPlayerView[];
  /**
   * Is this position legal ground for a capsule of this radius?
   *
   * Mandatory, not optional. A pack runtime that could spawn into a wall would
   * reproduce the soft-lock class of bug the player spawn logic has hit three
   * times, and 50 mobs make it fifty times more likely.
   */
  isPositionUsable: (position: Vec3, radius: number) => boolean;
  /**
   * The walkable surface height at (x, z), in metres. Mob Y is a FOOT
   * position, and the feet must be ON THE TERRAIN.
   *
   * The zone table carries `center: { x, y: 0, z }` — a plane at zero — and
   * spawning mobs on that plane put every one of them UNDER Aurelia's raised
   * ground (the meadow pad alone is authored at 2.9 m): alive, ticked,
   * chasable, raycastable, but buried below the visible surface. Only the
   * health bars showed through, because those sprites draw with
   * `depthTest: false`. "The enemies are under the map" was this port not
   * existing — the player spawn anchors had the identical `y: 1` bug and the
   * identical fix (see `sessionContracts.createAureliaFrontierSpawnPoints`),
   * and the pack never got it.
   *
   * A port, not a direct import of `getAureliaWalkableSurfaceHeightAt`, for
   * the reason every other edge here is a port: the terrain formula is world
   * data — the outside — and its tests need to hand the runtime a world.
   */
  getWalkableSurfaceHeightAt: (x: number, z: number) => number;
  /** Seeded PRNG in [0, 1). `Math.random()` is forbidden — see the mob module. */
  random: () => number;
  /** Session id, used to make object ids unique. */
  sessionId: string;
  /**
   * Apply damage to a player. Injected rather than reaching into the player map
   * so the pack's combat resolution is testable without a session.
   */
  applyDamageToPlayer: (playerId: string, amount: number, sourceId: string) => void;
  /**
   * Roll a drop for a dead mob, placed at the mob's position.
   *
   * The roller takes the position rather than inventing one: the pack knows
   * where the mob died and the loot table knows nothing about the world, so
   * keeping the position out here means the roll stays a pure function of
   * (archetype, rng) and can be tested without a world.
   */
  rollLoot: (archetype: PackMobArchetype, position: Vec3, roll: () => number) => FrontierLootDrop[];
  /**
   * AI interest radius override (CM-1). Omit in production: the shared
   * `PACK_AI_INTEREST_RADIUS_METRES` (150 m) applies. Exists so a test can
   * state its radius explicitly instead of placing witness players — a
   * fixture that relies on the default proves nothing about the gate.
   */
  aiInterestRadiusMetres?: number;
  /**
   * World clock + weather for the night/storm spawn rules (E2). OPTIONAL:
   * absent means noon/clear, which is exactly the pre-E2 behaviour every
   * existing fixture and non-Aurelia zone relies on. The session wires the
   * authoritative `TimeOfDaySystem` in; the runtime never owns a clock.
   */
  getWorldTimeOfDay?: () => number;
  getWorldWeather?: () => WorldWeather;
}

/** GAS affix on a loot drop (shared shape). */
export type FrontierLootDropGasAffix = import('@shared/contracts').FrontierGasAffixRoll;

export interface FrontierLootDrop {
  itemId: string;
  quantity: number;
  position: Vec3;
  /** World-object id the server will own once this drop is placed. */
  worldObjectId: string;
  /** v2: schema version for rolled/marketable gear metadata. */
  version?: number;
  /** v2: stable per-drop identity; present => distinct non-stacking instance. */
  instanceId?: string;
  /** v2: deterministic roll seed. */
  seed?: number;
  /** v2: deterministic visual color seed. */
  colorSeed?: number;
  /** v2: GAS rarity tier name. */
  rarity?: string;
  /** v2: base item id (same as itemId for rolled drops). */
  baseItemId?: string;
  /** v2: GAS rarity/affixes (marketability/equip metadata). */
  gasAffixes?: FrontierLootDropGasAffix[];
  /**
   * Phase 4: the smith roll that already happened for this drop.
   *
   * ROLLED AT DEATH, PERSISTED ON PICKUP. That ordering is the whole reason
   * this field exists: `attemptSmithRoll` runs when the mob dies, so the
   * outcome is known long before anyone walks over the corpse. Rolling again
   * at pickup would mean a player could reroll by walking away and coming back,
   * and a player who picks up a drop, sees it, and drops it must get the SAME
   * item back — not a new roll on the same corpse.
   *
   * Absent for drops from a table with no smith roll attached. Absence means
   * "no metadata", not "level zero": `ServerInventoryWriter` treats a missing
   * level as a stackable plain item and a present one as a distinct instance.
   */
  enhancementLevel?: number;
  /** Set when the roll produced a corrupted weapon. Blocks it at the gate. */
  isCorrupted?: boolean;
  /** Rolled affixes, opaque to the inventory. */
  affixes?: string[];
  /** Which table produced this drop, for analytics and for a rebuild. */
  sourceTableId?: string;
}

/**
 * What one `damageMob` call actually did.
 *
 * Exists because "a list of drops" could not say whether anything died. Every
 * consumer that is not the loot placer — a quest kill counter, a kill feed,
 * per-killer attribution, an exp award — needs to know that a death happened,
 * and the array shape made a dry kill indistinguishable from a survivable one.
 *
 * `archetypeId` and `position` are captured before the mob's slot is recycled,
 * which is the only moment they are true. Reading them from a consumer after the
 * fact would describe whichever mob now occupies the slot.
 *
 * `killedByPlayerId` is the shooter as the command layer saw them. It is
 * reported whether or not anything consumes it yet.
 */
export interface FrontierMobDeath {
  died: true;
  /** The archetype that died, e.g. `pack_common_mid`. */
  archetypeId: string;
  /** Where it died, captured before the slot was released. */
  position: Vec3;
  /** The player credited with the kill, as passed down from `player_shoot`. */
  killedByPlayerId: string;
  /** What it dropped. Empty is normal — every table has a `nothingChance`. */
  drops: FrontierLootDrop[];
  /** True when the dead mob was an authored dungeon-pack boss (run-clear trigger). */
  authoredBoss?: boolean;
}

/** The union `damageMob` returns, so callers narrow on `died`. */
export type FrontierMobDamageOutcome = FrontierMobDeath | { died: false };

/**
 * The "no mob, or the mob lived" case, as a frozen singleton.
 *
 * Every non-death path returns this same object. A fresh literal per call would
 * allocate on a path that runs once per bullet, and the value carries no
 * information — a caller that needs to distinguish "no such mob" from "survived"
 * should ask `getMobCount()` or the snapshot, not infer it from this.
 *
 * `Object.freeze` is not decoration. Without it a consumer that wrote
 * `outcome.drops.push(...)` would mutate the ONE shared alive-record, and the
 * next non-lethal bullet anywhere in the session would return a death carrying
 * somebody else's fabricated drop. The freeze is what makes returning a shared
 * object safe at all.
 *
 * Annotated `as const` rather than `as FrontierMobDamageOutcome` so the type
 * stays `{ readonly died: false }` and NOT the whole union. Widening it to the
 * union here would erase the discriminant at the declaration, and a caller could
 * assign this into a `FrontierMobDeath` slot with no error — which is the one
 * thing the union exists to prevent. It is still assignable to
 * `FrontierMobDamageOutcome` at every return site, because that is a supertype.
 */
export const ALIVE_MOB_DAMAGE: { readonly died: false } = Object.freeze({ died: false });

/**
 * The runtime.
 *
 * A Map of live mobs keyed by a stable index, plus the SoA side-arrays that
 * carry the per-frame state. The duplication is deliberate: the SoA arrays are
 * what the tick reads in a tight loop, while the Map is what a snapshot, a
 * damage lookup or a debug query reads. Keeping one representation and casting
 * it into the other every tick would allocate exactly what the SoA layout
 * exists to avoid.
 */
/**
/**
 * HERD — the deliberate counterpart to the orbit this replaces.
 *
 * A member used to advance its own `wanderPhase` by `dt * 0.35`. That is a
 * CLOCK, not a destination: `isPositionUsable` can hold a mob on a collider
 * while the clock keeps running, so its phase and its position drift apart
 * and it ends up somewhere arbitrary relative to its own goal — and every
 * member of a zone was on its own circle regardless. From the player's side
 * that reads as a zone of independently spinning props, which is the same
 * gap the client's pack system already closed.
 *
 * The replacement keeps the two things that were right about that fix — the
 * destination is SHARED, and it may only advance once the group has actually
 * arrived — and drops the shape, which was never a decision and reads as a
 * robot on rails: a fixed radius plus an angle advancing in order is a
 * circle BY CONSTRUCTION, and it was reported as exactly that in playtest.
 * Here the shared point is drawn at random inside the zone and the radius
 * varies with the draw, so the walk from one point to the next is a chord
 * across the zone rather than an arc around it. The group grazes; it does
 * not orbit.
 */
/** Metres from a member's own place in the herd that counts as arrived. */
const PATROL_ARRIVAL_RADIUS_METERS = 2.5;
/**
 * How much of the zone's radius a herd point may sit from its centre.
 *
 * An annulus, not the full disc. A point at the centre is reachable from
 * every direction at once and collapses the formation onto one coordinate;
 * a point on the boundary invites the group to press into the leash. The
 * band leaves the herd room to stand around the point in every case, and
 * it is what keeps the walk legible — a point that never varies its
 * distance from the centre is a circle again.
 */
const PATROL_TARGET_INNER_FRACTION = 0.35;
const PATROL_TARGET_OUTER_FRACTION = 0.8;
/**
 * How far the point may move in one step, in metres.
 *
 * This is the knob that decides whether the herd can ever assemble. A point
 * drawn anywhere in the zone is a leg of up to 60 m, and a member covers
 * roughly 1.05 m per second at wander speed — about a minute, during which
 * the leg timeout has already fired twice. Measured, not estimated.
 *
 * 14 m is a little over ten seconds of walking for the farthest member, so a
 * normal leg finishes well inside the timeout and the timeout stays what it
 * was written to be: a floor for a herd that can never assemble, not the
 * normal cadence.
 */
const PATROL_STEP_INNER_METERS = 6;
const PATROL_STEP_OUTER_METERS = 14;
/**
 * Longest the herd may hold one point before moving on anyway.
 *
 * The advance otherwise waits for every member, and a member pinned on a
 * collider never arrives — `isPositionUsable` is exactly what does that
 * pinning — so without this the whole zone would stand still behind one
 * stuck body for the rest of the session. A floor on the wait, not the
 * normal cadence: an unobstructed herd leaves on arrival.
 */
const PATROL_LEG_TIMEOUT_SECONDS = 40;
/**
 * One zone's shared herd point, and how long it has been held.
 *
 * Per ZONE and deliberately not per mob: a per-mob point is the independent
 * wander this replaced, which reads as a field of props each going
 * somewhere else.
 */
type HerdPoint = { x: number; z: number; waited: number };
/** Fallback centre for a mob whose zone has already been removed. */
const ORIGIN_XZ: Vec3 = { x: 0, y: 0, z: 0 };

export class FrontierPackRuntime {
  private readonly ports: FrontierPackRuntimePorts;
  private readonly zones: PackZone[] = [];
  /**
  /**
   * One shared herd point per ZONE, deliberately not per mob.
   *
   * Drawn from `ports.random` — the injected SEEDED rng, never `Math.random`,
   * which this module forbids — so two peers holding the same zones and the
   * same stream walk the same route and the determinism hash agrees. The
   * anchor for the draw is the zone's own `center`, authored into the world
   * and fixed for the session.
   */
  private readonly zonePatrol = new Map<string, HerdPoint>();
  /**
  /**

  /** Stable index -> mob. The authoritative identity map. */
  private readonly mobs = new Map<number, FrontierPackMob>();
  private nextDropSequence = 0;

  // ── Slot allocator: generational, so an index is recycled safely ──────────
  //
  // The index is a SLOT (the SoA arrays below are indexed by it) and a slot has
  // to come back when a mob dies, or a long session runs the pool dry. It used
  // to be a monotonic counter, which meant the pool was really a one-way
  // ticket: `MAX_FRONTIER_PACK_ACTORS` is 256, `spawnMob` returned null forever
  // once 256 mobs had EVER been spawned, and `clear()` did not reset the
  // counter — so a session's frontier population died permanently and silently
  // after a few minutes of play.
  //
  // Recycling an index is only safe if a stale reference to the previous
  // occupant can be told apart from the current one. That is what
  // `slotGeneration` is for: the generation is bumped on release and travels
  // with the mob on the wire (see `PackMobSnapshot.g`), so a snapshot for a
  // dead mob is rejected instead of being applied to whoever took its slot.
  // Without it, recycling would introduce the ghost-hit bug rather than
  // remove one.

  /** Slot -> generation. Bumped on every release. Never reset by `clear()`. */
  private readonly slotGeneration = new Uint16Array(MAX_FRONTIER_PACK_ACTORS);
  /** LIFO free-slot stack, pre-filled descending so the first spawn takes 0. */
  private readonly freeSlots = new Uint32Array(MAX_FRONTIER_PACK_ACTORS);
  private freeSlotCount = 0;

  // ── SoA state, indexed by the mob's slot ──────────────────────────────────
  // Written ONCE per tick by `syncSoaFromMobs` and read by the snapshot path.
  // The per-mob Map above stays the authority; these arrays exist so a
  // snapshot is a straight read over contiguous memory instead of a walk of
  // 256 objects.
  //
  // There is deliberately no target index here. A target is a player id, not a
  // slot, and encoding it as a slot index would need a second lookup table to
  // resolve back — an array that exists to be converted, which is a worse design
  // than the string it replaced. The snapshot carries the mob's state bit, not
  // its target, and the client does not need to know who a mob is chasing.
  private readonly soaState = new Uint8Array(MAX_FRONTIER_PACK_ACTORS);
  private readonly soaHealth = new Float32Array(MAX_FRONTIER_PACK_ACTORS);
  private readonly soaPosX = new Float32Array(MAX_FRONTIER_PACK_ACTORS);
  private readonly soaPosY = new Float32Array(MAX_FRONTIER_PACK_ACTORS);
  private readonly soaPosZ = new Float32Array(MAX_FRONTIER_PACK_ACTORS);
  private readonly soaYaw = new Float32Array(MAX_FRONTIER_PACK_ACTORS);

  private lastTickSpawned = 0;
  private lastTickRemoved = 0;
  /** CM-1 interest gate, last tick: zones/mobs skipped as dormant. */
  private lastTickActiveZones = 0;
  private lastTickDormantMobs = 0;
  private lastTickDamageEvents = 0;
  private lastDropsSpawned = 0;
  private spawnPlacementFailures = 0;
  private spawnPlacementFailureBreaks = 0;
  private lastSpawnPlacementFailure: Record<string, unknown> | null = null;
  private lastSpawnFailureLogAt = 0;

  constructor(ports: FrontierPackRuntimePorts) {
    this.ports = ports;
    // Generations start at 1, never 0, so a `g` of 0 on the wire is always a
    // malformed record rather than a legitimate "first use of this slot".
    this.slotGeneration.fill(1);
    this.resetSlotAllocator();
  }

  /**
   * Refill the free-slot stack with every slot, lowest index last.
   *
   * Descending order means the first pop returns slot 0, so an unfilled pool
   * hands out indices in ascending order and a mob's first index is its
   * position in the initial spawn order — the same ordering the old monotonic
   * counter produced, which keeps the existing tests' expectations meaningful.
   */
  private resetSlotAllocator(): void {
    for (let i = 0; i < MAX_FRONTIER_PACK_ACTORS; i += 1) {
      this.freeSlots[i] = MAX_FRONTIER_PACK_ACTORS - 1 - i;
    }
    this.freeSlotCount = MAX_FRONTIER_PACK_ACTORS;
  }

  /** Take a slot, or -1 when the population is genuinely at the cap. */
  private acquireSlot(): number {
    if (this.freeSlotCount === 0) return -1;
    this.freeSlotCount -= 1;
    return this.freeSlots[this.freeSlotCount];
  }

  /**
   * Return a slot and bump its generation, so every outstanding reference to
   * the slot's previous occupant is now provably stale.
   */
  private releaseSlot(index: number): void {
    this.slotGeneration[index] = (this.slotGeneration[index] + 1) & 0xffff;
    this.freeSlots[this.freeSlotCount] = index;
    this.freeSlotCount += 1;
  }

  /**
   * Declare the zones this world contains.
   *
   * Replaces the list rather than merging, because the world's zones are fixed
   * at build time and a partial merge would leave a removed zone alive with its
   * mobs still walking.
   */
  setZones(zones: readonly PackZone[]): void {
    this.zones.length = 0;
    // The cursor is keyed by zone id, so a replaced zone list must replace the
    // cursors with it — one left behind would steer a zone that no longer
    // exists, and its `stamp` would be compared against a sweep the new zone
    // has never taken part in.
    this.zonePatrol.clear();
    for (const zone of zones) this.zones.push({ ...zone, center: { ...zone.center } });
  }

  getZones(): readonly PackZone[] {
    return this.zones;
  }

  /**
   * The zone's own centre, by id.
   *
   * `setZones` releases the mobs of a removed zone, so a miss should not
   * happen — but a NaN goal would go out on the wire if it ever did, so this
   * returns a finite fallback rather than `undefined`.
   */
  private zoneCenterFor(zoneId: string): Vec3 {
    const zone = this.zones.find((z) => z.id === zoneId);
    return zone ? zone.center : ORIGIN_XZ;
  }

  /**
  /**
   * The zone's shared herd point, created on first use.
   *
   * The first point is drawn straight into the annulus (see `pickHerdPoint`),
   * so a zone never starts its herd at the centre — the one place a grazing
   * herd is never kept — and every later point steps from the current one.
   */
  private herdPointFor(zoneId: string, centre: Vec3, zoneRadius: number): HerdPoint {
    const existing = this.zonePatrol.get(zoneId);
    if (existing) return existing;
    const created: HerdPoint = { x: centre.x, z: centre.z, waited: 0 };
    // Placed here rather than left at the centre: the centre is outside the
    // annulus every later point is kept inside, and a member walking to the
    // centre is a member walking to the one place the herd never grazes.
    this.pickHerdPoint(created, centre, zoneRadius, true);
    this.zonePatrol.set(zoneId, created);
    return created;
  }

  /**
   * Read-only view of the point a zone is currently walking to.
   *
   * Exposed because it is DERIVED state and otherwise unobservable from
   * outside the runtime: the mob snapshots carry positions only, and no
   * authored field names a destination.
   */
  getHerdPoint(zoneId: string): { x: number; z: number } | undefined {
    const herd = this.zonePatrol.get(zoneId);
    return herd ? { x: herd.x, z: herd.z } : undefined;
  }

  /**
   * Redraw this zone's herd point: a random angle and a random radius inside
   * the zone's annulus, both from the injected seeded RNG.
   *
   * A candidate is redrawn while `isPositionUsable` rejects it, because a
   * point inside a collider is a goal no member can reach — which is the
   * stuck herd the leg timeout exists to cover, avoided at the source
   * instead. If every draw is refused the old point is held: it is known to
   * be reachable, and a fallback coordinate is not.
   */
  private pickHerdPoint(
    herd: HerdPoint,
    centre: Vec3,
    zoneRadius: number,
    first: boolean,
  ): void {
    const inner = PATROL_TARGET_INNER_FRACTION * zoneRadius;
    const outer = PATROL_TARGET_OUTER_FRACTION * zoneRadius;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const angle = this.ports.random() * Math.PI * 2;
      // The FIRST point may land anywhere in the annulus — it has no history
      // to step from. Every later point steps from the one the herd is at,
      // because a herd that teleports its grazing target across the zone
      // leaves the slowest member permanently behind.
      const magnitude = first
        ? inner + this.ports.random() * (outer - inner)
        : PATROL_STEP_INNER_METERS +
          this.ports.random() * (PATROL_STEP_OUTER_METERS - PATROL_STEP_INNER_METERS);
      const x = (first ? centre.x : herd.x) + Math.cos(angle) * magnitude;
      const z = (first ? centre.z : herd.z) + Math.sin(angle) * magnitude;
      // Rejected rather than clamped: a point pulled back inside the annulus
      // would pile steps up on the boundary and herd the group against it.
      const r = Math.hypot(x - centre.x, z - centre.z);
      if (r < inner || r > outer) continue;
      if (this.ports.isPositionUsable({ x, y: centre.y, z }, 1)) {
        herd.x = x;
        herd.z = z;
        return;
      }
    }
    // Every candidate was refused. Holding the old point is the safe answer:
    // it is known to be reachable, whereas a fallback coordinate is not.
  }

  /**
   * Redraw a zone's herd point once MOST of the zone has arrived — or once the
   * leg timeout fires.
   *
   * A separate pass rather than a check inside the wander goal, and that is
   * load-bearing: a check in the goal runs once per MEMBER, so the first
   * member of a sweep would see `members === 1`, count itself as arrived, and
   * move the goal out from under the rest of the zone every single tick.
   * Counting the zone first and then deciding is the only order in which
   * "everyone is here" is a statement about the zone at all.
   */
  private advanceHerds(dtSeconds: number, activeZones: ReadonlySet<string>): void {
    const arrivalSq = PATROL_ARRIVAL_RADIUS_METERS * PATROL_ARRIVAL_RADIUS_METERS;
    for (const zone of this.zones) {
      // Dormant zone (CM-1): the herd point does not move and no RNG is
      // spent picking a new one nobody is walking to.
      if (!activeZones.has(zone.id)) continue;
      const herd = this.zonePatrol.get(zone.id);
      if (!herd) continue;

      let members = 0;
      let arrived = 0;
      for (const mob of this.mobs.values()) {
        if (mob.zoneId !== zone.id || mob.state !== 'wander') continue;
        members += 1;
        // Each member's own place in the herd, NOT the point itself: a member
        // stands around the point, so measuring it against the point would
        // call the outer ring arrived while it is still walking in.
        const dx = herd.x + Math.cos(mob.wanderPhase) * mob.wanderRadius - mob.position.x;
        const dz = herd.z + Math.sin(mob.wanderPhase) * mob.wanderRadius - mob.position.z;
        // <= and not <: integrate stops a member at distance <= stopRange,
        // and stopRange IS the arrival radius, so every member settles at
        // EXACTLY this distance. With a strict comparison nobody in the whole
        // zone ever counted as arrived and the herd only ever moved on the leg
        // timeout — measured at two moves in fifty seconds, which is standing
        // still. The boundary case is the normal case here.
        if (dx * dx + dz * dz <= arrivalSq) arrived += 1;
      }

      // Nobody is wandering here. Hold the point: an empty zone should not
      // burn RNG on a destination nobody is walking to.
      if (members === 0) continue;

      herd.waited += dtSeconds;
      // Most of the herd, not all of it: see the block header for why.
      const assembled = arrived * 4 >= members * 3;
      if (!assembled && herd.waited < PATROL_LEG_TIMEOUT_SECONDS) continue;

      this.pickHerdPoint(herd, zone.center, zone.radius, false);
      herd.waited = 0;
    }
  }


  getMobCount(): number {
    return this.mobs.size;
  }

  /**
   * Chill every living mob within `radiusM` of (x,z): slowedUntilMs extends
   * to `nowMs + durationMs`. Returns how many mobs were chilled.
   */
  chillMobsNear(x: number, z: number, radiusM: number, durationMs: number, nowMs: number): number {
    let chilled = 0;
    const radiusSq = radiusM * radiusM;
    for (const mob of this.mobs.values()) {
      if (mob.health <= 0) continue;
      const dx = mob.position.x - x;
      const dz = mob.position.z - z;
      if (dx * dx + dz * dz > radiusSq) continue;
      mob.slowedUntilMs = Math.max(mob.slowedUntilMs ?? 0, nowMs + durationMs);
      chilled += 1;
    }
    return chilled;
  }

  getMob(index: number): FrontierPackMob | undefined {
    return this.mobs.get(index);
  }

  /** The authored pack boss, if one is alive in this session. */
  findAuthoredBoss(): FrontierPackMob | undefined {
    for (const mob of this.mobs.values()) {
      if (mob.authoredBoss === true && mob.health > 0) return mob;
    }
    return undefined;
  }

  /**
   * Rescale the authored boss to `scale` × its archetype health. Called by
   * the session AFTER a raid group has fully provisioned — arming happens
   * on the first member's entry, when the headcount is still 1, so scaling
   * at spawn would always read the minimum.
   */
  scaleAuthoredBoss(scale: number): boolean {
    const boss = this.findAuthoredBoss();
    if (!boss) return false;
    const archetype = PACK_ARCHETYPES_BY_ID.get(boss.archetypeId);
    if (!archetype) return false;
    boss.health = Math.round(archetype.maxHealth * Math.max(0.1, scale));
    return true;
  }

  listMobs(): FrontierPackMob[] {
    return [...this.mobs.values()];
  }

  /**
   * Advance the whole population by one tick.
   *
   * The order is fixed and load-bearing:
   *   1. reconcile population per zone (spawn / despawn)
   *   2. decide each mob's state
   *   3. resolve separation
   *   4. integrate movement
   *   5. resolve melee
   *
   * Separation before integration, not after: separating after integration
   * would move mobs without re-checking whether the new position is legal, so
   * a crowd pushed into a wall would end up in it. The client's
   * `FrontierPackBridge` documents the same ordering constraint for the same
   * reason, and the fact that both need it is the argument for keeping the two
   * implementations honest about it.
   */
  /** Wall-clock stamp of the current tick (slow windows compare against it). */
  private tickNowMs = 0;

  tick(dt: number): void {
    this.tickNowMs = Date.now();
    if (this.zones.length === 0) {
      // A world with no zones has no mobs — but they still have to be RELEASED.
      //
      // Returning here outright meant a removed zone kept its mobs alive
      // forever, holding their slots, exactly as `setZones` promises it must not
      // ("a partial merge would leave a removed zone alive with its mobs still
      // walking"). The session only ever arms the pack once, so this path is
      // cheap; it is not the reason the pack exists.
      //
      // EXCEPT authored pack mobs (dungeon instances run with no armed zones
      // at all): the pack owns their lifecycle, so they survive the sweep
      // and keep ticking below (reconcile over an empty zone set spawns
      // nothing and despawns nothing).
      let hasAuthored = false;
      for (const mob of [...this.mobs.values()]) {
        if (mob.authored) { hasAuthored = true; continue; }
        this.removeMob(mob);
      }
      if (!hasAuthored) return;
    }

    // CM-1 interest gate, computed FIRST. Dormant mobs (no player within
    // `PACK_AI_INTEREST_RADIUS_METRES`, and not engaged) freeze in place:
    // no state decision, no integration, no separation, and their zone does
    // not reconcile population or advance its herd. They stay in `listMobs()`
    // and re-enter through the snapshot router's membership-`full` mechanism,
    // so waking needs no wire change and no catch-up leap (dt is not
    // accumulated while frozen). Before this gate the broadcast was filtered
    // per player but the SIMULATION ran the whole 10 km population every
    // tick — the asymmetry this fixes. A zone is active when a player is
    // within interest-radius PLUS zone radius of its centre, so a zone can
    // spawn as a player approaches: mob-level gating alone would never
    // spawn anything, because no mob exists near the player yet.
    const players = this.ports.getPlayers();
    const interestRadius = this.ports.aiInterestRadiusMetres ?? PACK_AI_INTEREST_RADIUS_METRES;
    const interestRadiusSq = interestRadius * interestRadius;
    const isNearAnyPlayer = (x: number, z: number, radiusSq: number): boolean => {
      for (const player of players) {
        if (player.dead) continue;
        const dx = player.position.x - x;
        const dz = player.position.z - z;
        if (dx * dx + dz * dz <= radiusSq) return true;
      }
      return false;
    };
    const activeZones = new Set<string>();
    for (const zone of this.zones) {
      const zoneReach = interestRadius + zone.radius;
      if (isNearAnyPlayer(zone.center.x, zone.center.z, zoneReach * zoneReach)) {
        activeZones.add(zone.id);
      }
    }

    const spawned = this.reconcilePopulation(activeZones);

    // Built AFTER reconcile, so this tick's spawns are judged too. An
    // engaged mob is active regardless of distance: its target is by
    // construction inside detection range, and a lured mob must keep
    // chasing (and stay leashed by `decideState`) even if the player
    // kites past the interest edge for a tick.
    const activeMobs = new Set<FrontierPackMob>();
    for (const mob of this.mobs.values()) {
      if (
        mob.targetPlayerId !== null ||
        isNearAnyPlayer(mob.position.x, mob.position.z, interestRadiusSq)
      ) {
        activeMobs.add(mob);
      }
    }

    for (const mob of activeMobs) {
      this.decideState(mob, players, dt);
    }

    // After `decideState`, so it counts the members that are actually
    // wandering this tick, and before integration, so the point a member
    // walks to this tick is the one just decided on.
    this.advanceHerds(dt, activeZones);

    this.resolveSeparation(activeMobs);

    for (const mob of activeMobs) {
      this.integrate(mob, dt);
      this.snapToWalkableSurface(mob);
    }

    this.resolveMelee(players);

    this.lastTickSpawned = spawned;
    this.lastTickActiveZones = activeZones.size;
    this.lastTickDormantMobs = this.mobs.size - activeMobs.size;
  }

  /**
   * Bring every zone to its population target.
   *
   * A target, not a command, evaluated every tick — the same contract the
   * actor runtime uses. A zone that empties because its players walked away
   * therefore refills itself, and a zone whose target drops despawns, without
   * anything having to remember to call a cleanup.
   */
  private reconcilePopulation(activeZones: ReadonlySet<string>): number {
    let spawned = 0;

    for (const zone of this.zones) {
      // Dormant zone (CM-1): no spawn, no stray reclaim, no despawn. The
      // population is frozen exactly as it was when the last player left
      // the interest radius, and resumes reconciling on re-entry.
      if (!activeZones.has(zone.id)) continue;
      const target = Math.max(0, Math.min(zone.populationTarget, MAX_FRONTIER_PACK_ACTORS));
      const live = this.mobsInZone(zone);

      // Reclaim strays FIRST, before the over-population check.
      //
      // A mob that lured a player out of its zone is still OWNED by this zone
      // (`zoneId`), so it counts in `live` and can therefore be selected for
      // removal. Reclaiming here — rather than only when `live.length >
      // target` — is what makes the total population converge on `Σ caps`
      // instead of drifting above it by however many mobs are currently
      // chasing someone.
      const strays = this.mobsStrayedFrom(zone);
      const straySet = new Set(strays);
      for (const stray of strays) {
        this.removeMob(stray);
      }
      const settled = live.length - strays.length;

      if (settled > target) {
        // Despawn the farthest from the zone centre, not the oldest. A mob that
        // is far away is the one the client is least likely to be rendering, so
        // removing it is the least visible despawn.
        const survivors = live.filter((mob) => !straySet.has(mob));
        const ranked = [...survivors].sort((left, right) =>
          distanceSq(right.position, zone.center) - distanceSq(left.position, zone.center));
        for (const mob of ranked.slice(0, Math.max(0, survivors.length - target))) {
          this.removeMob(mob);
        }
        continue;
      }

      for (let index = settled; index < target; index += 1) {
        if (this.mobs.size >= MAX_FRONTIER_PACK_ACTORS) break;
        const mob = this.spawnMob(zone);
        if (!mob) {
          // Placement/capacity failed for this zone slot; stop filling this zone
          // this tick but keep diagnostics so "empty world" is observable.
          this.spawnPlacementFailureBreaks += 1;
          break;
        }
        spawned += 1;
      }
    }

    return spawned;
  }

  /**
   * Mobs that count toward a zone's population.
   *
   * `zoneId` is the OWNERSHIP test and the distance test is only a tie-break
   * for counting. This split is the fix for a leak this file had already been
   * bitten by once — the header comment at the top records a "session's
   * frontier population died permanently and silently" bug, which is exactly
   * what an under-counted population produces again.
   *
   * `mobsInZone` used to apply the radius filter on its own, and despawn
   * selected only from this list. So a mob that chased a player out of its
   * zone stopped counting as live — its zone spawned a replacement — while no
   * zone could ever select it for removal, because it was not in any zone's
   * live list. Total population became `Σ caps + (mobs currently lured)`, and
   * kiting a pack made every other district under-fill. The only global brake
   * was the `MAX_FRONTIER_PACK_ACTORS` check in the spawn loop.
   */
  private mobsInZone(zone: PackZone): FrontierPackMob[] {
    const out: FrontierPackMob[] = [];
    for (const mob of this.mobs.values()) {
      if (mob.zoneId !== zone.id) continue;
      out.push(mob);
    }
    return out;
  }

  /**
   * Mobs that have been pulled so far from their zone that they no longer
   * belong to it, and must be reclaimed before the zone refills.
   *
   * Separated from `mobsInZone` so the despawn ranking below can use the
   * distance it actually wants — "farthest from the centre" — while the
   * population count stays ownership-based. The two questions are different,
   * and answering both with one filtered list is what leaked.
   */
  private mobsStrayedFrom(zone: PackZone): FrontierPackMob[] {
    const out: FrontierPackMob[] = [];
    for (const mob of this.mobs.values()) {
      if (mob.zoneId !== zone.id) continue;
      // KEEP the ones that are TOO FAR. Skipping them here would invert the
      // method's whole contract: `strays` would become "the mobs still inside
      // their own zone", the reconcile loop would delete exactly those, and
      // every mob in every zone would be removed and respawned on every single
      // tick. The mob count would stay correct, which is why a population test
      // would pass while every mob object was being replaced 60 times a second.
      if (distanceSq(mob.position, zone.center) <= zone.radius * zone.radius) continue;
      out.push(mob);
    }
    return out;
  }

  /**
   * Spawn one mob in a zone, at a legal position.
   *
   * Bounded search, deterministic walk order, seeded archetype roll. Returns
   * null when no legal ground was found within the bound, which is a legitimate
   * outcome — the zone stays under its target rather than the runtime hanging
   * or spawning a mob into a wall.
   */
  private spawnMob(zone: PackZone): FrontierPackMob | null {
    const archetype = this.rollArchetype(zone);
    const position = this.findSpawnPosition(zone, archetype);
    if (!position) return null;
    return this.createMobAt(archetype, position, zone.id, zone.tier);
  }

  /**
   * Spawn one mob at an AUTHORED position with a resolved archetype
   * (dungeon-pack entries). Authored mobs are exempt from zone population
   * reconcile and from the no-zones release sweep — the pack, not the
   * zone table, owns their lifecycle. Returns the slot index or -1.
   */
  spawnAuthoredMob(archetypeId: string, position: Vec3, zoneId: string, level: number, authoredBoss = false): number {
    const archetype = PACK_ARCHETYPES_BY_ID.get(archetypeId);
    if (!archetype) return -1;
    const mob = this.createMobAt(archetype, position, zoneId, level);
    if (!mob) return -1;
    mob.authored = true;
    if (authoredBoss) mob.authoredBoss = true;
    return mob.index;
  }

  private createMobAt(
    archetype: PackMobArchetype,
    position: Vec3,
    zoneId: string,
    level: number,
  ): FrontierPackMob | null {
    const index = this.acquireSlot();
    if (index < 0) return null;

    const mob: FrontierPackMob = {
      index,
      generation: this.slotGeneration[index],
      archetypeId: archetype.id,
      zoneId,
      level,
      position: { ...position },
      /**
       * Copied, not aliased. A mob that returns to "its spawn point" must
       * return to where it spawned, not follow a later mutation of the same
       * object — and sharing the reference would let separation or integration
       * quietly rewrite the home position.
       */
      spawnPosition: { ...position },
      rotation: { x: 0, y: 0, z: 0 },
      health: archetype.maxHealth,
      state: 'wander',
      targetPlayerId: null,
      stateSeconds: 0,
      slowedUntilMs: 0,
      // Offset from the zone centre, so "wander" has somewhere to wander to.
      // Modulo, not random: reproducible for a given mob index.
      wanderPhase: ((index * 2.399963) % (Math.PI * 2)),
      // Radial ring width, and load-bearing against the separation floor rather
      // than cosmetic. With the original 1.3 m step members sit only 1.3 m apart
      // radially while resolveSeparation requires 3, so the pass shoves them off
      // the very rings it is meant to protect: a probe put member 1 (authored ring
      // 5.3 m) at 8.19 m, nearly 2 m out. Widening the step lets a member satisfy
      // the floor WITHOUT leaving its ring — which is exactly what the radius test
      // measures. The two changes are pinned by two different tests.
      // How far this member stands FROM THE HERD POINT, not from the zone
      // How far this member stands FROM THE HERD POINT, not from the zone
      // centre. The point itself moves inside the zone; this only decides the
      // size of the ring the group forms around it, and `wanderPhase` decides
      // where in that ring.
      //
      // The floor of 4 m is derived, not tuned: eight members share the golden
      // angle, so at 4 m the arc between neighbours is 2*PI/8 * 4 = 3.1 m —
      // exactly the separation floor. Below that the inner ring is pushed off
      // its own place and the herd never counts as arrived.
      wanderRadius: 4 + ((index % 5) * 1.3),
      // Resolved here, once, because a mob's behaviour is a property of the
      // mob and not of the tick that happens to be looking at it.
      skillId: getPackSkillForArchetype(archetype.id),
      skillCooldownSeconds: 0,
      skillActionSeconds: 0,
      skillHitLanded: false,
    };

    this.mobs.set(index, mob);
    this.writeSoa(mob);
    return mob;
  }

  /**
   * Which archetype spawns here.
   *
   * Weighted by zone tier, and *not* uniform: a level-1 zone that spawns
   * elites one time in four is unplayable, and a level-6 zone with no elites is
   * pointless. The weights are a first pass; the plan's Phase 3 explicitly
   * defers balance, and these are here so the mechanism is exercised.
   *
   * TWO ROLLS SINCE 2026-10-09: which BAND (from the tier, as before), then
   * which VARIANT within that band (from the roster). The split is the whole
   * point — the band answers "how hard", the roster answers "which body", and
   * a zone's authored population finally reaches multiplayer instead of the
   * tier picking one of three identical-looking bodies for the whole map.
   */
  private rollArchetype(zone: PackZone): PackMobArchetype {
    const roll = this.ports.random();

    // Elite chance rises with tier but is capped, because the authored table
    // runs to level 12 and an uncapped linear ramp would make Verdant Hollow
    // (tier 12) an elite-only zone — 50% elites in the deepest district is not
    // a difficulty curve, it is a wall. The cap is 25%: past that the tier
    // expresses itself through which COMMON band spawns, and by tier 6 that
    // band is almost always `high` — `pack_common_high` or its matrix twins.
    const tierEliteChance = zone.tier <= 2 ? 0 : Math.min(0.25, (zone.tier - 2) * 0.05);
    // Night & storm harden the wilds (E2): the bonus is ADDED to the tier
    // ramp and the total is capped at 0.5, so a tier-12 zone at a stormy
    // midnight is dangerous but not elite-only. No clock port => noon/clear
    // => bonus 0 => the pre-E2 rates, unchanged.
    const eliteChance = Math.min(
      0.5,
      tierEliteChance + nightSpawnEliteBonus(
        this.ports.getWorldTimeOfDay?.() ?? 12,
        this.ports.getWorldWeather?.() ?? 'clear',
      ),
    );
    if (roll < eliteChance) {
      return PACK_ARCHETYPES_BY_ID.get('pack_elite')!;
    }

    const band: PackArchetypeBand = zone.tier <= 2
      ? 'low'
      : zone.tier <= 4
        ? (this.ports.random() < 0.5 ? 'low' : 'mid')
        : (this.ports.random() < 0.35 ? 'mid' : 'high');

    const variant = this.rollVariant(zone);
    return variant === null
      ? getPackArchetypeForBand(band)
      : getPackArchetypeForVariantBand(variant, band);
  }

  /**
   * Which variant body, weighted by the zone's roster.
   *
   * `null` means "no authored flavour" — an empty roster, all-zero weights, or
   * a roll that somehow lands past the last entry — and the caller falls back
   * to the band's unflavoured archetype. That is a deliberate degradation, not
   * a silent one: a district whose roster is empty LOOKS like the fallback by
   * design, whereas the old behaviour (roster present and ignored) looked the
   * same while answering a question nobody asked.
   *
   * Weights AGGREGATE per variant: a zone that lists `rot-mask` three times
   * (ground kiter, flying harasser, shaman) means "one third of this district
   * is a mask", not "three separate 1-in-N chances of which the first wins".
   */
  private rollVariant(zone: PackZone): EnemyVariantId | null {
    let total = 0;
    for (const member of zone.roster) {
      if (member.weight > 0) total += member.weight;
    }
    if (total <= 0) return null;

    let roll = this.ports.random() * total;
    for (const member of zone.roster) {
      if (member.weight <= 0) continue;
      roll -= member.weight;
      if (roll < 0) return member.variantId;
    }
    // Unreachable for `random()` in [0, 1), kept as float insurance: an
    // accumulated rounding error the size of a whole entry would have to push
    // the running total back to non-negative, and returning the band fallback
    // is the honest answer when the arithmetic says "none of the above".
    return null;
  }

  private findSpawnPosition(zone: PackZone, archetype: PackMobArchetype): Vec3 | null {
    const radius = Math.max(archetype.halfExtents.x, archetype.halfExtents.z);

    for (let attempt = 0; attempt < 12; attempt += 1) {
      // Uniform disc sampling: r = R * sqrt(u). Without the sqrt the density
      // concentrates at the centre, because ring area grows as 2*pi*r. This is
      // the same rule the client's spawner follows and it is deliberate, not
      // drift — see memory `aurelia-design-decisions.md` §1.
      const angle = this.ports.random() * Math.PI * 2;
      const distance = zone.radius * Math.sqrt(this.ports.random());
      // Authored spawners take precedence over the whole disc.
      //
      // `AureliaSpawnZone` carries `spawnerCount` (3-6) and `spawnRadius`
      // (12-16 m) per zone, and both were silently dropped: `_armFrontierPackZones`
      // mapped only radius, populationCap and level, so mobs were scattered
      // across the entire 64-160 m disc instead of around a few authored
      // points. The authored density was therefore never expressed — a meadow
      // with populationCap 4 could put all four mobs 60 m off in a direction
      // the player was not facing, which reads as "the zone is at cap but
      // looks empty".
      //
      // Only the ORIGIN moves; the sqrt disc rule and the 12-attempt budget are
      // unchanged, and the spawner choice is deterministic per attempt, so two
      // clients resolving the same tick still agree.
      let originX = zone.center.x;
      let originZ = zone.center.z;
      if (zone.spawnerCount > 0) {
        // A stable per-attempt spawner index. Deliberately NOT random: the
        // attempt number alone must pick the spawner, or a retry could land in
        // a different spawner and the "is this position usable" check would be
        // answering a different question each time.
        const spawnerIndex = attempt % zone.spawnerCount;
        const spawnerAngle = (spawnerIndex / zone.spawnerCount) * Math.PI * 2;
        const spawnerSpread = zone.radius / (zone.spawnerCount + 1);
        originX = zone.center.x + Math.cos(spawnerAngle) * spawnerSpread;
        originZ = zone.center.z + Math.sin(spawnerAngle) * spawnerSpread;
      }
      const effectiveRadius = zone.spawnerCount > 0 ? zone.spawnRadius : zone.radius;
      const candidateX = originX + Math.cos(angle) * distance * (effectiveRadius / Math.max(zone.radius, 0.001));
      const candidateZ = originZ + Math.sin(angle) * distance * (effectiveRadius / Math.max(zone.radius, 0.001));
      // Runtime mob position is stored at feet/surface level, but collision
      // validation is center-based. Validate using a center compatible with the
      // collision authority's default 1m half-height (so the checked body sits on
      // the surface rather than intersecting it), while returning/storing the feet
      // position so `snapToWalkableSurface` and persistence stay consistent.
      const surfaceY = this.ports.getWalkableSurfaceHeightAt(candidateX, candidateZ);
      const feetCandidate: Vec3 = {
        x: candidateX,
        y: surfaceY,
        z: candidateZ,
      };
      const collisionCenterY = surfaceY + Math.max(archetype.halfExtents.y, 1);
      const centerCandidate: Vec3 = {
        x: candidateX,
        y: collisionCenterY,
        z: candidateZ,
      };
      if (this.ports.isPositionUsable(centerCandidate, radius)) return feetCandidate;
    }

    this.spawnPlacementFailures += 1;
    this.lastSpawnPlacementFailure = {
      zoneId: zone.id,
      archetypeId: archetype.id,
      attempts: 12,
      zoneCenter: { ...zone.center },
      zoneRadius: zone.radius,
      spawnRadius: zone.spawnRadius,
      spawnerCount: zone.spawnerCount,
      collisionRadius: radius,
      halfHeightY: archetype.halfExtents.y,
    };
    const now = Date.now();
    if (now - this.lastSpawnFailureLogAt >= 5000) {
      this.lastSpawnFailureLogAt = now;
      console.warn('[FrontierPackRuntime] Spawn placement failed', this.lastSpawnPlacementFailure);
    }

    return null;
  }

  private writeSoa(mob: FrontierPackMob): void {
    this.soaState[mob.index] = encodePackState(mob.state);
    this.soaHealth[mob.index] = mob.health;
    this.soaPosX[mob.index] = mob.position.x;
    this.soaPosY[mob.index] = mob.position.y;
    this.soaPosZ[mob.index] = mob.position.z;
    this.soaYaw[mob.index] = mob.rotation.y;
  }

  /**
   * Chase / return / wander, plus the aggro stickiness that makes a pack feel
   * like a pack.
   */
  private decideState(
    mob: FrontierPackMob,
    players: FrontierPackPlayerView[],
    dt: number,
  ): void {
    const archetype = PACK_ARCHETYPES_BY_ID.get(mob.archetypeId);
    if (!archetype) return;
    mob.stateSeconds += dt;
    // The skill cooldown runs on the same clock as everything else, and it runs
    // in every state — a mob that never reaches anyone still has a cooldown, and
    // one that ticks only in combat is a mob whose first cast after a long walk
    // is free.
    if (mob.skillCooldownSeconds > 0) mob.skillCooldownSeconds = Math.max(0, mob.skillCooldownSeconds - dt);
    // The action timer counts down HERE, not on hit, because a lunge that
    // misses has to end. Leaving it running past `actionSec` would keep the
    // dash multiplier on `integrate`'s speed line forever — a mob that ran at
    // the player at 2.6× speed for the rest of the session, which reads as a
    // broken mob rather than a missed one.
    if (mob.skillActionSeconds > 0) {
      mob.skillActionSeconds = Math.max(0, mob.skillActionSeconds - dt);
      if (mob.skillActionSeconds === 0) mob.skillHitLanded = false;
    }

    // Stickiness: a mob does not drop a target the instant the player leaves
    // range. Without this, a player running in a circle drags the whole pack
    // through repeated target switches, and each switch resets the mob's
    // position target — the mob visibly twitches instead of tracking.
    if (mob.targetPlayerId) {
      const still = players.find((player) => player.id === mob.targetPlayerId && !player.dead);
      if (still && distanceSq(mob.position, still.position) <= archetype.detectionRange * archetype.detectionRange * 1.44) {
        // A mob mid-swing stays in `attack`. Resetting it to `chase` here would
        // cancel the windup on the very next tick, and the attack cycle would
        // never complete — the mob would flicker into the attack pose and back
        // out forever, and `stateSeconds` would be zeroed each time so the hit
        // could never land.
        //
        // `casting` is in that list for the same reason, and it is the mistake
        // a skill author would make first: a lunge that is cancelled the tick it
        // starts telegraphing never telegraphs anything.
        if (mob.state !== 'chase' && mob.state !== 'attack' && mob.state !== 'casting') {
          mob.state = 'chase';
          mob.stateSeconds = 0;
        }
        return;
      }
      mob.targetPlayerId = null;
    }

    const nearest = this.nearestPlayer(mob.position, players, archetype.detectionRange);
    if (nearest) {
      mob.targetPlayerId = nearest.id;
      mob.state = 'chase';
      mob.stateSeconds = 0;
      return;
    }

    if (mob.state === 'chase') {
      // Lost the player: walk back to the spawn point rather than freezing
      // where they were last seen. A mob that stops dead reads as a broken
      // entity, and a mob that keeps chasing the last known position walks
      // into the void.
      mob.state = 'return';
      mob.stateSeconds = 0;
      return;
    }

    if (mob.state === 'return') {
      if (distanceSq(mob.position, mob.spawnPosition) < 4) {
        mob.state = 'wander';
        mob.stateSeconds = 0;
      }
      return;
    }

    mob.state = 'wander';
  }

  private nearestPlayer(
    from: Vec3,
    players: FrontierPackPlayerView[],
    range: number,
  ): { id: string; position: Vec3 } | null {
    let best: { id: string; position: Vec3 } | null = null;
    let bestDistanceSq = range * range;
    for (const player of players) {
      if (player.dead) continue;
      const distance = distanceSq(from, player.position);
      if (distance >= bestDistanceSq) continue;
      bestDistanceSq = distance;
      best = { id: player.id, position: player.position };
    }
    return best;
  }

  /**
   * Asymmetric separation, one pass, capped displacement.
   *
   * Reuses the client's approach (an O(n) grid would be premature at 256 mobs)
   * but is written independently — the client's `FrontierCrowdSystem` uses a
   * spatial hash and typed arrays that have no business on the server.
   *
   * The cap matters: unbounded separation lets three mobs meeting in a narrow
   * street push each other metres in one tick, and the integrator then has to
   * resolve that against a wall it never saw. Capping the nudge makes the
   * movement legible and the collision response boring.
   */
  private resolveSeparation(activeMobs: ReadonlySet<FrontierPackMob>): void {
    const list = [...this.mobs.values()];
    const MAX_NUDGE_METERS = 0.35;
    //
    // The floor every closer pair is pushed back out to, and the single knob
    // that decides how densely a pack stands. It was a bare `2` in both the
    // threshold and the push, so a patrol settled at exactly 2.00 m apart —
    // min, median and max all identical — which reads as a clump however
    // wide the formation underneath it is.
    //
    // MOB VS MOB ONLY: this pass never runs against a player, so raising it
    // cannot stop a mob closing to `archetype.meleeRange`. It only decides
    // how far apart the attackers stand while they do it.
    const SEPARATION_TARGET_METERS = 3;

    for (let i = 0; i < list.length; i += 1) {
      const left = list[i];
      for (let j = i + 1; j < list.length; j += 1) {
        const right = list[j];
        if (left.zoneId !== right.zoneId) continue;
        // Dormant mobs (CM-1) are frozen scenery: a pair touching one does
        // not move either side. Mixed pairs only occur at the interest
        // fringe, and the active side re-evaluates next tick.
        if (!activeMobs.has(left) || !activeMobs.has(right)) continue;

        const dx = right.position.x - left.position.x;
        const dz = right.position.z - left.position.z;
        const distanceSq = dx * dx + dz * dz;
        if (distanceSq > SEPARATION_TARGET_METERS * SEPARATION_TARGET_METERS) continue;

        let nx: number;
        let nz: number;
        if (distanceSq < 0.0001) {
          // Exactly coincident, so there is no direction to read off the offset.
          // Skipping the pair is what let a whole pack that spawned onto one
          // point never separate — the one configuration separation exists for.
          // The heading comes from the two slots rather than `random()`, so the
          // pass stays reproducible and does not consume the spawn stream.
          const angle = (left.index * 2.399963 + right.index * 0.5) % (Math.PI * 2);
          nx = Math.cos(angle) * MAX_NUDGE_METERS;
          nz = Math.sin(angle) * MAX_NUDGE_METERS;
        } else {
          const distance = Math.sqrt(distanceSq);
          const push = (SEPARATION_TARGET_METERS - distance) * 0.5;
          if (push <= 0) continue;

          nx = (dx / distance) * Math.min(push, MAX_NUDGE_METERS);
          nz = (dz / distance) * Math.min(push, MAX_NUDGE_METERS);
        }

        // Gated through the SAME `isPositionUsable` port that `findSpawnPosition`
        // and `integrate` both honour.
        //
        // It used to write `left.position` and `right.position` directly, so
        // separation was the one move in this file that skipped the player and
        // geometry test. The tick-order comment above claims "separation before
        // integration … so a crowd pushed into a wall would end up in it" — a
        // guarantee the code did not make, because the guarantee was only ever
        // applied to the SUBSEQUENT integration step, never to this write.
        //
        // What that produced: a mob resting exactly on the contact floor can be
        // shoved 0.35 m inward by its neighbour, to ~0.95 m from the player, and
        // then STAYS there. `integrate` cannot correct it, because a mob inside
        // its own stop range returns before the escape candidate is ever
        // evaluated — so the overlap is permanent, not a one-frame artifact of
        // a crowd moving. Nudging symmetrically also means each mob needs its
        // own validity test; testing once and applying to both would be a
        // different bug.
        // Each mob gets its own radius from its OWN archetype, looked up rather
        // than cached on the mob: `FrontierPackMob` carries `archetypeId`, not
        // geometry, so `halfExtents` has exactly one home.
        const leftArchetype = PACK_ARCHETYPES_BY_ID.get(left.archetypeId);
        const rightArchetype = PACK_ARCHETYPES_BY_ID.get(right.archetypeId);
        if (!leftArchetype || !rightArchetype) continue;
        const leftRadius = Math.max(leftArchetype.halfExtents.x, leftArchetype.halfExtents.z);
        const rightRadius = Math.max(rightArchetype.halfExtents.x, rightArchetype.halfExtents.z);
        const leftNext = { x: left.position.x - nx, y: left.position.y, z: left.position.z - nz };
        const rightNext = { x: right.position.x + nx, y: right.position.y, z: right.position.z + nz };
        if (this.ports.isPositionUsable(leftNext, leftRadius)) {
          left.position.x = leftNext.x;
          left.position.z = leftNext.z;
        }
        if (this.ports.isPositionUsable(rightNext, rightRadius)) {
          right.position.x = rightNext.x;
          right.position.z = rightNext.z;
        }
      }
    }
  }

  /**
   * Move the mob toward its goal.
   *
   * The position write goes to the mob record; writing back to the SoA happens
   * once per tick in `syncSoaFromMobs`, not here, so the hot loop does not pay
   * for dual bookkeeping sixty times a second.
   */
  private integrate(mob: FrontierPackMob, dt: number): void {
    const archetype = PACK_ARCHETYPES_BY_ID.get(mob.archetypeId);
    if (!archetype) return;

    let goal: Vec3;
    let stopRange: number;

    switch (mob.state) {
      case 'chase': {
        const target = this.ports.getPlayers().find((player) => player.id === mob.targetPlayerId && !player.dead);
        if (!target) return;
        const skill = getPackMobSkill(mob.skillId);

        // THE SUPPORT NEVER CLOSES.
        //
        // This is the server half of the singleplayer guard at
        // `FrontierPackManifest.PackRole.SUPPORT_SHAMAN`, and it is placed here
        // rather than in `resolveMelee` because movement and damage are two
        // different failures: zeroing the damage without zeroing the approach
        // walks a healer into your face and leaves it there, which is what
        // "shoots you while standing on you" looks like.
        //
        // It holds the outer edge of its aura and backs off if crowded, so a
        // player can still kill it — by going to it.
        if (mob.skillId === 'heal_aura') {
          const standoff = (skill.radiusM ?? 8) * 0.75;
          let awayX = mob.position.x - target.position.x;
          let awayZ = mob.position.z - target.position.z;
          let distance = Math.hypot(awayX, awayZ);
          // A DEGENERATE DIRECTION IS NOT A REASON TO STAND STILL.
          //
          // The player walking onto the mob's exact position produces a zero
          // vector, and guarding the divide with `distance > epsilon` alone
          // parks the healer on top of them forever — which is the one place a
          // support must never be. The back-off then follows the mob's own
          // seeded spread angle, which is deterministic for the module
          // (`Math.random` is forbidden here) and differs per mob, so a pack of
          // healers does not all retreat along the same line.
          if (distance <= 1e-4) {
            awayX = Math.cos(mob.wanderPhase);
            awayZ = Math.sin(mob.wanderPhase);
            distance = 1;
          }
          if (distance < standoff) {
            const step = Math.min(archetype.moveSpeed * 0.5 * dt, standoff - distance);
            const candidate: Vec3 = {
              x: mob.position.x + (awayX / distance) * step,
              y: mob.position.y,
              z: mob.position.z + (awayZ / distance) * step,
            };
            if (this.ports.isPositionUsable(candidate, Math.max(archetype.halfExtents.x, archetype.halfExtents.z))) {
              mob.position.x = candidate.x;
              mob.position.z = candidate.z;
            }
            mob.rotation.y = Math.atan2(-(target.position.x - mob.position.x), -(target.position.z - mob.position.z));
          }
          return;
        }

        goal = target.position;
        stopRange = archetype.meleeRange;

        // THE LUNGE. Mid-dash, `stopRange` is deliberately 0: a dash that stops
        // politely at melee range never arrives, and `resolveMelee`'s contact
        // test is what ends it. The dash is also what a player can see coming —
        // the `casting` telegraph precedes it — so the speed is not a cheap
        // gap-closer, it is a readable commitment.
        if (mob.skillId === 'charge' && mob.skillActionSeconds > 0) {
          stopRange = 0;
          break;
        }
        break;
      }
      case 'attack': {
        // Committed to a swing: plant the feet and keep facing the target.
        //
        // Without this, `attack` fell through to the wander `default` branch
        // and the mob would stroll away on its orbit DURING its own windup —
        // the tell would fire while the mob visibly walked off, and the range
        // check in `resolveMelee` would then usually abandon the swing before
        // the damage landed. A windup has to be a still, readable frame.
        const target = this.ports.getPlayers().find((player) => player.id === mob.targetPlayerId && !player.dead);
        if (target) {
          const dx = target.position.x - mob.position.x;
          const dz = target.position.z - mob.position.z;
          if (Math.abs(dx) > 0.0001 || Math.abs(dz) > 0.0001) {
            mob.rotation.y = Math.atan2(-dx, -dz);
          }
        }
        return;
      }
      case 'casting': {
        // A windup is the same still frame whether the swing is a sword or a
        // spell: the mob has committed, and a mob that keeps walking is not
        // committing to anything. Same handling as `attack`, deliberately, so a
        // skill author cannot get one right and the other wrong.
        const target = this.ports.getPlayers().find((player) => player.id === mob.targetPlayerId && !player.dead);
        if (target) {
          const dx = target.position.x - mob.position.x;
          const dz = target.position.z - mob.position.z;
          if (Math.abs(dx) > 0.0001 || Math.abs(dz) > 0.0001) {
            mob.rotation.y = Math.atan2(-dx, -dz);
          }
        }
        return;
      }
      case 'return':
        goal = mob.spawnPosition;
        stopRange = 1.0;
        break;
      default: {
        // HERD. See the PATROL block at the top of the file.
        //
        // The destination is the zone's SHARED point, offset by this member's
        // own authored place in the herd. The offset is what stops the group
        // collapsing onto one coordinate: every member has a different
        // `wanderPhase` (the golden-angle spread, never advanced here —
        // advancing it is what made the old orbit a clock rather than a route),
        // so they arrive as a ring around the point instead of a stack on it.
        //
        // No advance logic here on purpose: see `advanceHerds` for why.
        const zoneInfo = this.zones.find((z) => z.id === mob.zoneId);
        const herd = this.herdPointFor(
          mob.zoneId,
          this.zoneCenterFor(mob.zoneId),
          zoneInfo ? zoneInfo.radius : 0,
        );
        const targetX = herd.x + Math.cos(mob.wanderPhase) * mob.wanderRadius;
        const targetZ = herd.z + Math.sin(mob.wanderPhase) * mob.wanderRadius;

        goal = { x: targetX, y: mob.position.y, z: targetZ };
        stopRange = PATROL_ARRIVAL_RADIUS_METERS;
        break;
      }
    }

    const dx = goal.x - mob.position.x;
    const dz = goal.z - mob.position.z;
    const distance = Math.hypot(dx, dz);
    if (distance <= stopRange) return;

    // Wander is slower than chase — a mob that never slows down reads as a
    // laser and gives the player no rhythm to fight against.
    //
    // Two skills change this line rather than getting a second movement system:
    // a lunge is a burst of speed on the chase path (`skillActionSeconds`), and
    // a frenzied mob is a permanent multiplier below its threshold. Both are
    // multipliers on the SAME `moveSpeed` the archetype authored, so "how fast
    // is this mob" stays answerable as one number times one factor.
    let speed = mob.state === 'wander' ? archetype.moveSpeed * 0.5 : archetype.moveSpeed;
    if ((mob.slowedUntilMs ?? 0) > this.tickNowMs) speed *= FROST_SLOW_FACTOR;
    const skill = getPackMobSkill(mob.skillId);
    if (mob.skillId === 'charge' && mob.skillActionSeconds > 0 && skill.speedMultiplier) {
      speed *= skill.speedMultiplier;
    }
    if (
      mob.skillId === 'frenzy' &&
      skill.healthThreshold !== undefined &&
      mob.health < archetype.maxHealth * skill.healthThreshold &&
      skill.speedMultiplier
    ) {
      speed *= skill.speedMultiplier;
    }
    const step = Math.min(speed * dt, distance - stopRange);
    const nextX = mob.position.x + (dx / distance) * step;
    const nextZ = mob.position.z + (dz / distance) * step;

    const radius = Math.max(archetype.halfExtents.x, archetype.halfExtents.z);
    const candidate: Vec3 = { x: nextX, y: mob.position.y, z: nextZ };
    if (this.ports.isPositionUsable(candidate, radius)) {
      mob.position.x = nextX;
      mob.position.z = nextZ;
    }

    mob.rotation.y = Math.atan2(-(goal.x - mob.position.x), -(goal.z - mob.position.z));
  }

  /**
   * Re-seat a mob's feet on the surface under its CURRENT x/z.
   *
   * `integrate` moves x and z only — a horizontally-projected step is what
   * makes chase speed readable — so Y never changes on its own: a mob that
   * walked down a hill would keep its spawn height and hang in the air, and a
   * mob restored from a save written before this snap (y = 0) would stay
   * buried for the life of the session. Y is therefore not simulated, it is
   * QUERYED, once per mob per tick.
   *
   * Runs after `integrate` rather than inside it so it also covers positions
   * written elsewhere: `resolveSeparation` runs before both, and a mob in
   * `attack` returns from `integrate` early without ever reaching the move.
   * The SoA arrays and the snapshot read from `mob.position`, so nothing
   * downstream needs to know this happened.
   */
  private snapToWalkableSurface(mob: FrontierPackMob): void {
    mob.position.y = this.ports.getWalkableSurfaceHeightAt(mob.position.x, mob.position.z);
  }

  /**
   * Melee resolution.
   *
   * Server-side on purpose: the client sends a fire *intent*, the server tests
   * it against its own positions, and the damage is applied here. A client that
   * reported "I hit that mob" would be a client that decides who lives.
   *
   * THE ATTACK CYCLE THIS NOW HAS
   * -----------------------------
   * There was no attack cycle. A mob that closed to melee range simply stopped
   * and dealt `maxHealth * 0.05` on a flat 0.9 s timer, so "about to hit me"
   * and "standing next to me" were the same picture: the player got a damage
   * number with no tell and no way to react to one. `idle` and `dead` were
   * declared states that nothing ever assigned, and `attack` did not exist.
   *
   * The cycle is now chase → attack (windup, replicated, no damage yet) →
   * hit lands → cooldown → chase. Damage fires on the FRAME the windup
   * completes, not on a timer that happened to be running, so the tell the
   * client draws and the damage the server applies are the same event.
   */
  private resolveMelee(players: FrontierPackPlayerView[]): void {
    let damageEvents = 0;

    for (const mob of this.mobs.values()) {
      // A mob in `attack` or `casting` is mid-swing or mid-cast and has already
      // taken its decision for this cycle; the windup branches below own it
      // from here.
      if (mob.state !== 'chase' && mob.state !== 'attack' && mob.state !== 'casting') continue;
      if (!mob.targetPlayerId) continue;
      const archetype = PACK_ARCHETYPES_BY_ID.get(mob.archetypeId);
      if (!archetype) continue;

      const target = players.find((player) => player.id === mob.targetPlayerId && !player.dead);
      if (!target) continue;
      const skill = getPackMobSkill(mob.skillId);

      // ── A support does not swing ────────────────────────────────────────
      //
      // The choke-point guard, and the reason `heal_aura` has `damageScale: 0`
      // in its definition: the only thing that can make a healer harmless is
      // refusing the cast here, in the one place every melee decision passes
      // through. Checking "is this a healer" at each of the four call sites
      // that lead here is how the singleplayer shaman ended up swinging for
      // `meleeDamage` every 1.2 s — see SUPPORT_SHAMAN's note.
      if (mob.skillId === 'heal_aura') continue;

      // ── Windup completion: the hit lands ────────────────────────────────
      if (mob.state === 'attack') {
        // The target died or walked out mid-swing. Abandon the swing rather
        // than hitting thin air, and go back to chasing whatever is nearest.
        if (distanceSq(mob.position, target.position) > archetype.meleeRange * archetype.meleeRange * 1.44) {
          mob.state = 'chase';
          mob.stateSeconds = 0;
          continue;
        }
        if (mob.stateSeconds < PACK_ATTACK_WINDUP_SECONDS) continue;

        this.ports.applyDamageToPlayer(target.id, archetype.maxHealth * 0.05, `pack:${archetype.id}`);
        damageEvents += 1;
        // Into cooldown. The mob stays in `attack` so the client keeps seeing
        // the recovery pose rather than snapping back to a chase walk.
        mob.stateSeconds = 0;
        continue;
      }

      // ── Lunge completion: the dash begins ───────────────────────────────
      //
      // The windup is a telegraph and nothing else — no damage yet, exactly as
      // the melee cycle. What follows is a burst of movement, and the HIT is
      // resolved by the contact test further down, the tick the mob actually
      // arrives. Two independent timers for "the tell" and "the damage" would
      // be the same bug the melee windup fixed, one layer up.
      if (mob.state === 'casting') {
        // The target walked out during the windup: abandon rather than dash at
        // nothing, and pay the cooldown so a lunge is not free to retry.
        if (distanceSq(mob.position, target.position) > skill.rangeM * skill.rangeM * 1.44) {
          mob.state = 'chase';
          mob.stateSeconds = 0;
          continue;
        }
        if (mob.stateSeconds < skill.telegraphSec) continue;

        mob.state = 'chase';
        mob.stateSeconds = 0;
        mob.skillActionSeconds = skill.actionSec ?? 0.5;
        mob.skillHitLanded = false;
        continue;
      }

      // ── Lunge contact: the hit lands, once ──────────────────────────────
      if (mob.skillId === 'charge' && mob.skillActionSeconds > 0 && !mob.skillHitLanded) {
        if (distanceSq(mob.position, target.position) <= archetype.meleeRange * archetype.meleeRange * 1.44) {
          this.ports.applyDamageToPlayer(target.id, archetype.maxHealth * skill.damageScale, `pack:${archetype.id}:${skill.id}`);
          damageEvents += 1;
          mob.skillHitLanded = true;
          // The dash ends on impact whether or not its duration has run out: a
          // lunge that keeps going after hitting drags the mob through the
          // player and out the other side of them.
          mob.skillActionSeconds = 0;
          continue;
        }
        // Still dashing, nothing hit yet: not a melee decision at all.
        continue;
      }

      // A lunging mob is busy. It does not also start a basic swing.
      if (mob.skillActionSeconds > 0) continue;

      // ── Windup entry ────────────────────────────────────────────────────
      if (distanceSq(mob.position, target.position) > archetype.meleeRange * archetype.meleeRange) continue;
      // One swing per cooldown, not one per tick. A 60 Hz tick rate would
      // otherwise apply 60 hits a second, which is a different game from the
      // one the client's damage numbers describe.
      if (mob.stateSeconds < PACK_ATTACK_COOLDOWN_SECONDS) continue;

      // ── Skill entry: the lunge's tell ───────────────────────────────────
      //
      // Placed at the END, where the melee entry was, because a mob that can
      // reach you with a sword and can also reach you with a lunge should use
      // the skill — the basic swing is the fallback for a mob on cooldown.
      if (mob.skillId === 'charge' && mob.skillCooldownSeconds <= 0) {
        const inRange = distanceSq(mob.position, target.position) <= skill.rangeM * skill.rangeM;
        if (inRange) {
          mob.state = 'casting';
          mob.stateSeconds = 0;
          mob.skillCooldownSeconds = skill.cooldownSec;
          continue;
        }
      }

      mob.state = 'attack';
      mob.stateSeconds = 0;
    }

    this.lastTickDamageEvents = damageEvents;
    this.resolveSupportPulse();
  }

  /**
   * The healer's one job, on its cooldown.
   *
   * WHY IT IS ITS OWN PASS
   * ---------------------
   * The melee loop above `continue`s past every `heal_aura` mob — that is the
   * guard — so the pulse cannot live inside it without becoming a second kind of
   * exception in the same loop. It runs only over mobs that actually have the
   * skill, and only while they are engaged, because a wandering healer topping
   * up the whole map is not a support unit, it is a difficulty bug.
   *
   * COST: one linear scan per healer per pulse, not per tick. With the pack
   * capped at `MAX_FRONTIER_PACK_ACTORS` and a cooldown in seconds (not ticks),
   * the worst case is a few thousand distance tests a second, which is far
   * cheaper than the separation pass that already runs every tick.
   *
   * The heal writes `mob.health` directly and marks nothing. That is deliberate
   * and sufficient: `buildPackSnapshot` compares each mob's health against its
   * own last-sent baseline and sets `Dirty` when it moved, so a pulse reaches
   * every client through the existing bandwidth path — the health bar refilling
   * IS the telegraph, and no new wire field was needed to give one.
   */
  private resolveSupportPulse(): void {
    for (const healer of this.mobs.values()) {
      if (healer.skillId !== 'heal_aura') continue;
      // Engaged only: a healer's pulse is combat behaviour, not a passive.
      if (!healer.targetPlayerId) continue;
      const skill = getPackMobSkill(healer.skillId);
      if (healer.skillCooldownSeconds > 0) continue;
      if (skill.healScale === undefined || skill.radiusM === undefined) continue;

      const radiusSq = skill.radiusM * skill.radiusM;
      const healScale = skill.healScale;
      let healed = 0;
      for (const friend of this.mobs.values()) {
        if (friend === healer || friend.state === 'dead') continue;
        const friendArchetype = PACK_ARCHETYPES_BY_ID.get(friend.archetypeId);
        // An archetype this build cannot describe is skipped, not guessed at:
        // healing an unknown body by an unknown amount is how a heal becomes a
        // damage number.
        if (!friendArchetype) continue;
        if (friend.health >= friendArchetype.maxHealth) continue;
        if (distanceSq(healer.position, friend.position) > radiusSq) continue;
        // Never overheal. A mob whose bar goes past full reads as a bug to the
        // player even when the arithmetic is harmless, and the clamp is one
        // `Math.min`.
        friend.health = Math.min(friendArchetype.maxHealth, friend.health + friendArchetype.maxHealth * healScale);
        healed += 1;
      }

      if (healed > 0) {
        healer.skillCooldownSeconds = skill.cooldownSec;
        // NO state change here, and the omission is deliberate.
        //
        // It is tempting to put the healer into `casting` for the telegraph —
        // it is a cast, after all. But `resolveMelee` skips every `heal_aura`
        // mob at the choke-point guard above, so nothing in the tick would ever
        // return it to `chase`: the healer would freeze in a windup that never
        // completes, stop moving, stop pulsing, and be stuck for the rest of
        // its life. A telegraph that strands the telegrapher is worse than no
        // telegraph.
        //
        // The pulse does not need one: the health bars of its friends going
        // back up IS the tell, and it reaches the client through the existing
        // dirty-HP path with no new wire field.
      }
    }
  }

  /**
   * Copy the authoritative mob records into the SoA arrays.
   *
   * Once per tick, after integration, so the arrays a snapshot reads are
   * consistent with each other. Doing it inside the movement loop instead
   * would mean a snapshot could observe half-updated state.
   */
  syncSoaFromMobs(): void {
    for (const mob of this.mobs.values()) {
      if (mob.index >= MAX_FRONTIER_PACK_ACTORS) continue;
      this.soaState[mob.index] = encodePackState(mob.state);
      this.soaHealth[mob.index] = mob.health;
      this.soaPosX[mob.index] = mob.position.x;
      this.soaPosY[mob.index] = mob.position.y;
      this.soaPosZ[mob.index] = mob.position.z;
      this.soaYaw[mob.index] = mob.rotation.y;
    }
  }

  /**
   * Apply damage to a mob and roll its loot on death.
   *
   * `sourcePlayerId` is threaded all the way through from the `player_shoot`
   * command, and is REPORTED in the outcome when a mob dies — it is no longer
   * discarded. Nothing consumes it yet; it is here because per-killer attribution
   * (quest kill counters, a kill feed, loot-on-killer) is impossible to add
   * later if the id is thrown away here, and trivial to add if it survives.
   *
   * RETURNS A RECORD, NOT AN ARRAY. This signature used to return
   * `FrontierLootDrop[]`, where `[]` meant both "the mob survived" and "the mob
   * died and its `nothingChance` swallowed the roll". Those are the two cases a
   * kill counter most needs to tell apart, and the old shape could not express
   * the difference — so every consumer would have had to guess, and a quest that
   * counted `drops.length` would have counted nothing at all on a dry kill.
   *
   * The record also carries `archetypeId` and `position`, both read BEFORE the
   * mob is removed. After `removeMob` the record is gone, so a consumer that
   * wanted to know what died or where would be reading a recycled slot — which
   * is how loot ends up at (0,0,0).
   */
  damageMob(mobIndex: number, amount: number, sourcePlayerId: string): FrontierMobDamageOutcome {
    const mob = this.mobs.get(mobIndex);
    if (!mob) return ALIVE_MOB_DAMAGE;
    mob.health -= amount;
    if (mob.health > 0) return ALIVE_MOB_DAMAGE;

    const archetypeId = mob.archetypeId;
    const authoredBoss = mob.authoredBoss === true;
    // Remember the death position before the mob is removed: after removal the
    // record is gone, and dropping loot at (0,0,0) because the position was
    // read too late is a bug that only shows up at the world origin.
    const deathPosition: Vec3 = { ...mob.position };
    this.removeMob(mob);

    const archetype = PACK_ARCHETYPES_BY_ID.get(archetypeId);
    // A death is reported even when the archetype is unknown, so a kill counter
    // cannot silently skip a mob because the loot table was misconfigured. The
    // two failure modes are different: "nobody died" and "somebody died and we
    // could not describe them" are not the same event, and conflating them is
    // what made the old `[]` return unusable.
    if (!archetype) {
      return {
        died: true,
        archetypeId,
        position: deathPosition,
        killedByPlayerId: sourcePlayerId,
        drops: [],
        authoredBoss,
      };
    }

    const drops = this.ports.rollLoot(archetype, deathPosition, this.ports.random);
    this.lastDropsSpawned += drops.length;
    return {
      died: true,
      archetypeId,
      position: deathPosition,
      killedByPlayerId: sourcePlayerId,
      drops,
      authoredBoss,
    };
  }

  private removeMob(mob: FrontierPackMob): void {
    this.mobs.delete(mob.index);
    // The slot goes back to the pool and its generation moves on, so a packet
    // still in flight for this mob no longer matches whoever takes the slot.
    this.releaseSlot(mob.index);
    // Clear the SoA slot rather than leaving a stale position a snapshot could
    // read as a live mob at the old coordinates.
    this.soaState[mob.index] = encodePackState('dead');
    this.soaHealth[mob.index] = 0;
    this.soaPosX[mob.index] = 0;
    this.soaPosY[mob.index] = 0;
    this.soaPosZ[mob.index] = 0;
    this.lastTickRemoved += 1;
  }

  /** Despawn everything. Called on round teardown. */
  clear(): void {
    // Release each live slot rather than wiping the map. `resetSlotAllocator`
    // refills the free list WITHOUT touching the generations, so a client still
    // holding a mob from before the clear saw the same generation on the
    // post-clear occupant of that slot — the ABA window the generation exists to
    // close, re-opened at exactly the moment a round boundary makes it likely.
    for (const mob of [...this.mobs.values()]) this.releaseSlot(mob.index);
    this.mobs.clear();
    this.soaState.fill(encodePackState('dead'));
    this.soaHealth.fill(0);
    this.lastTickSpawned = 0;
    this.lastTickRemoved = 0;
    this.lastDropsSpawned = 0;
  }

  /**
   * A fresh world-object id for a drop.
   *
   * A monotonic counter rather than a random suffix, because a drop id that
   * cannot repeat matters more than one that looks nice — and a random id can
   * collide, which is how a player picks up somebody else's corpse.
   */
  nextDropWorldObjectId(): string {
    this.nextDropSequence += 1;
    return `pack_drop_${this.ports.sessionId}_${this.nextDropSequence}`;
  }

  /**
   * Raycast against the mob population and return the nearest hit.
   *
   * THIS IS WHAT MAKES A MOB SHOOTABLE, and it exists as a separate method
   * rather than by registering a collider per mob for two reasons:
   *
   * 1. `CollisionAuthoritySystem.upsertDynamicCollider` keys on an id and stores
   *    a box. 256 mobs would mean 256 collider upserts *and* removals per
   *    despawn, on top of the box list every `raycast` already walks. This
   *    walks the mobs directly and stops at the first hit inside the weapon's
   *    range, so the cost is proportional to the mobs actually in front of the
   *    shooter rather than to the world.
   *
   * 2. A mob is a game object, not geometry. Putting it in the collision
   *    authority would let it block player movement, which is a balance
   *    decision nobody has made.
   *
   * Returns the mob's slot index AND its generation — the same pair the
   * snapshot uses, so the client can tie a hit effect to something it is
   * already drawing and can tell that drawing apart from the slot's next
   * occupant.
   */
  raycastMobs(
    origin: Vec3,
    direction: Vec3,
    range: number,
  ): { mobIndex: number; mobGeneration: number; distance: number } | null {
    const length = Math.hypot(direction.x, direction.y, direction.z);
    if (length < 0.0001) return null;
    // Normalised so `projection` is a true distance and the range comparison
    // means what it reads as. The caller sanitises direction, but a component
    // should not have to trust that.
    const dx = direction.x / length;
    const dy = direction.y / length;
    const dz = direction.z / length;

    let bestIndex = -1;
    let bestGeneration = 0;
    let bestDistance = range;

    for (const mob of this.mobs.values()) {
      const archetype = PACK_ARCHETYPES_BY_ID.get(mob.archetypeId);
      if (!archetype) continue;

      // Aim at the mob's centre, not its feet. Testing the feet means a shot
      // that visibly passes through the chest misses.
      //
      // `mob.position.y` IS the feet: `findSpawnPosition` seats it on the
      // walkable surface and `snapToWalkableSurface` re-seats it every tick
      // (`integrate` still writes x and z only). The body then spans
      // `y … y + 2*halfExtents.y` — 1.8 m for a grunt — so its centre is one
      // half-height above the feet value.
      //
      // Using the feet as the centre is not a small offset. `sanitizeOrigin`
      // hands the ray the shooter's EYE height, 1.65 m, and the height test
      // below is `|offsetY| > halfExtents.y`, i.e. a cylinder centred on the
      // feet and reaching only 0.9 m up. A level shot at a mob on the same
      // ground therefore has offsetY = -1.65 exactly, which exceeds every
      // archetype's half-height (0.9 / 1.0 / 1.1 / 1.5) — so NO mob in the
      // game could be hit by a shot fired straight ahead at a mob standing on
      // level ground. The player had to visibly aim down at the shins, and
      // the comment above promised the opposite behaviour.
      const centerY = mob.position.y + archetype.halfExtents.y;
      const toTarget = {
        x: mob.position.x - origin.x,
        y: centerY - origin.y,
        z: mob.position.z - origin.z,
      };
      const projection = toTarget.x * dx + toTarget.y * dy + toTarget.z * dz;
      // Behind the shooter, or beyond the weapon: not a hit. `<= 0` rather than
      // `< 0` because a shooter inside a mob's own radius should still hit it.
      if (projection <= 0 || projection >= bestDistance) continue;

      const closest = {
        x: origin.x + dx * projection,
        y: origin.y + dy * projection,
        z: origin.z + dz * projection,
      };
      const offsetX = mob.position.x - closest.x;
      const offsetY = centerY - closest.y;
      const offsetZ = mob.position.z - closest.z;

      // A cylinder test against the archetype's own radius, so a big elite is
      // genuinely easier to hit than a grunt rather than being the same
      // 1.4 m dot for both.
      const radius = Math.max(archetype.halfExtents.x, archetype.halfExtents.z) + 0.4;
      const height = archetype.halfExtents.y;
      if (Math.abs(offsetY) > height) continue;
      if (offsetX * offsetX + offsetZ * offsetZ > radius * radius) continue;

      bestIndex = mob.index;
      bestGeneration = mob.generation;
      bestDistance = projection;
    }

    if (bestIndex < 0) return null;
    return { mobIndex: bestIndex, mobGeneration: bestGeneration, distance: bestDistance };
  }

  getDiagnostics(): Record<string, unknown> {
    return {
      mobCount: this.mobs.size,
      zoneCount: this.zones.length,
      maxActors: MAX_FRONTIER_PACK_ACTORS,
      // Slots on the free list. `mobCount + freeSlotCount` must always equal
      // `maxActors`; if it ever does not, the allocator has leaked a slot.
      freeSlotCount: this.freeSlotCount,
      // True once ANY slot's 16-bit generation has wrapped. Not a failure — a
      // slot aliasing its own 65536-recycles-ago occupant needs 65536 reuse
      // cycles of that one slot, which no session reaches — but it is the
      // honest signal that the ABA window is no longer mathematically closed.
      slotGenerationsExhausted: this.slotGeneration.some(
        (generation) => (generation & 0xffff) === 0xffff,
      ),
      lastTickSpawned: this.lastTickSpawned,
      lastTickRemoved: this.lastTickRemoved,
      // CM-1 interest gate: how much of the population actually simulated
      // last tick. `dormantMobs` near the cap with nobody dying is the
      // healthy idle state, not a leak.
      aiInterestRadiusMetres: this.ports.aiInterestRadiusMetres ?? PACK_AI_INTEREST_RADIUS_METRES,
      activeZones: this.lastTickActiveZones,
      dormantMobs: this.lastTickDormantMobs,
      lastTickDamageEvents: this.lastTickDamageEvents,
      lastDropsSpawned: this.lastDropsSpawned,
      // The measurement the plan asked for instead of an assumption: how many
      // mobs are actually live, against the cap the client's crowd system uses.
      occupancyRatio: this.mobs.size / MAX_FRONTIER_PACK_ACTORS,
      spawnPlacementFailures: this.spawnPlacementFailures,
      spawnPlacementFailureBreaks: this.spawnPlacementFailureBreaks,
      lastSpawnPlacementFailure: this.lastSpawnPlacementFailure,
    };
  }

  /**
   * Capture the population, for persistence.
   *
   * DEEP COPIES every field. A shallow snapshot would share each mob's `position` object with the
   * live record, so a mob that took one step between the capture and the serialization would write
   * its new position into the snapshot — and the file on disk would then disagree with what the
   * process believed it had saved, with no way to tell which of the two is the bug.
   */
  exportMobState(): FrontierPackWorldState {
    const generations = new Array<number>(MAX_FRONTIER_PACK_ACTORS);
    for (let index = 0; index < MAX_FRONTIER_PACK_ACTORS; index += 1) {
      generations[index] = this.slotGeneration[index];
    }

    const mobs: FrontierPackMob[] = [];
    for (const mob of this.mobs.values()) {
      mobs.push({
        index: mob.index,
        generation: mob.generation,
        archetypeId: mob.archetypeId,
        zoneId: mob.zoneId,
        level: mob.level,
        position: { ...mob.position },
        spawnPosition: { ...mob.spawnPosition },
        slowedUntilMs: mob.slowedUntilMs,
        rotation: { ...mob.rotation },
        health: mob.health,
        state: mob.state,
        targetPlayerId: mob.targetPlayerId,
        stateSeconds: mob.stateSeconds,
        wanderPhase: mob.wanderPhase,
        wanderRadius: mob.wanderRadius,
        // The whole record, so the saved shape and the live shape are the same
        // shape. `parseMob` re-derives these from the archetype rather than
        // reading them — a skill is a function of the family, not of the world
        // state — but a field the reader chooses not to read is a version
        // decision, whereas a field the writer declines to write is a type
        // error one refactor away from being a missing-field bug.
        skillId: mob.skillId,
        skillCooldownSeconds: mob.skillCooldownSeconds,
        skillActionSeconds: mob.skillActionSeconds,
        skillHitLanded: mob.skillHitLanded,
      });
    }

    return { slotGeneration: generations, mobs };
  }

  /**
   * Put a captured population back.
   *
   * `accept` decides which records are legal, and returning `false` DROPS one. That is what the
   * zone check uses: zones are authored in the shared contract rather than persisted, so a mob
   * standing in a zone this build no longer defines cannot be restored — and quietly restoring
   * it anyway would produce a mob whose home does not exist and whose wander radius is measured
   * from nothing. Dropping it is observable because the count is returned.
   *
   * REPLACES rather than merges. A merge would leave any mob present in the live map but absent
   * from the snapshot alive and never written to disk, which is the "written somewhere the server
   * then forgot" failure this whole exercise exists to fix.
   *
   * Rebuilds the free list and the SoA arrays here rather than leaving both to the next tick, so
   * a caller that restores and immediately snapshots gets a consistent answer from each.
   */
  importMobState(
    state: FrontierPackWorldState,
    accept: (mob: FrontierPackMob) => boolean = () => true,
  ): { restored: number; dropped: number } {
    this.mobs.clear();

    for (let index = 0; index < MAX_FRONTIER_PACK_ACTORS; index += 1) {
      const generation = state.slotGeneration[index];
      // 0 is never legitimate here — the constructor starts every slot at 1 precisely so that a
      // `g` of 0 on the wire is a malformed record rather than a first use of a slot. A file that
      // says 0 is therefore corruption, and 1 is the safe floor.
      this.slotGeneration[index] = typeof generation === 'number' && Number.isFinite(generation) && generation > 0
        ? generation & 0xffff
        : 1;
    }

    let restored = 0;
    let dropped = 0;
    for (const candidate of state.mobs) {
      if (candidate.index < 0 || candidate.index >= MAX_FRONTIER_PACK_ACTORS) {
        dropped += 1;
        continue;
      }
      if (!accept(candidate)) {
        dropped += 1;
        continue;
      }
      this.mobs.set(candidate.index, {
        ...candidate,
        position: { ...candidate.position },
        spawnPosition: { ...candidate.spawnPosition },
        rotation: { ...candidate.rotation },
      });
      restored += 1;
    }

    this.rebuildFreeSlots();
    // From the map, through the same call the tick uses. Doing it here rather than leaving it to
    // the next tick means a restore immediately followed by a snapshot cannot capture stale arrays.
    this.syncSoaFromMobs();
    return { restored, dropped };
  }

  /**
   * Rebuild the free-slot stack from the occupied set, WITHOUT touching generations.
   *
   * Written descending so `acquireSlot` — which pops from the top — hands out ASCENDING indices,
   * matching `resetSlotAllocator`. The order is not a correctness property, but `wanderPhase` is
   * derived from the slot index, so a different order gives a restored world a different wander
   * pattern than an uninterrupted one, and that difference is invisible until two runs are
   * compared.
   *
   * Deliberately not `clear()` then re-add: `clear()` releases each slot through `releaseSlot`,
   * which BUMPS the generation — which is exactly the corruption this avoids.
   */
  private rebuildFreeSlots(): void {
    this.freeSlotCount = 0;
    for (let index = MAX_FRONTIER_PACK_ACTORS - 1; index >= 0; index -= 1) {
      if (this.mobs.has(index)) continue;
      this.freeSlots[this.freeSlotCount] = index;
      this.freeSlotCount += 1;
    }
  }
}

/**
 * Everything needed to put this population back exactly as it was.
 *
 * THE MOB MAP AND THE GENERATIONS — NOT THE SoA ARRAYS. That is the whole subtlety of this
 * type, and getting it backwards produces a world that looks alive and is not.
 *
 * The arrays above are a derived view, rewritten every tick by `syncSoaFromMobs`, and the field
 * comment on them says so: "The per-mob Map above stays the authority." Dumping them would
 * persist a cache and leave the authority empty, so a restored world would refill from the
 * spawner with full-health mobs at their anchors — which looks like a working world and is not
 * one. The map is restored instead, and `syncSoaFromMobs` rebuilds the arrays from it on the
 * next tick, which is the same path the runtime already uses 20 times a second.
 *
 * `slotGeneration` travels WITH the map for a reason that is easy to miss: it is the ABA guard,
 * and it is deliberately NOT reset by `clear()`. A restart that reset generations to 1 would
 * hand every client that still holds a `g` for slot *N* a match against whatever now occupies
 * *N* — reintroducing the ghost-hit bug through the exact mechanism written to remove it.
 *
 * The free list is deliberately absent. It is derived from the occupied set, and rebuilding it
 * from that is the only way to avoid a second thing that can disagree with the map.
 */
export interface FrontierPackWorldState {
  /** Slot → generation for ALL slots, live or not. Length is always the actor cap. */
  readonly slotGeneration: readonly number[];
  readonly mobs: readonly FrontierPackMob[];
}


/** The per-mob record. Mutated in place; the SoA arrays mirror it once a tick. */
export interface FrontierPackMob {
  /**
   * The SoA slot, recycled on death.
   *
   * NOT an identity on its own: it is reused. Pair it with `generation`.
   */
  index: number;
  /**
   * Bumped every time `index` is released. Travels on the wire as
   * `PackMobSnapshot.g` so the client can reject a record for a mob that has
   * already died instead of applying it to the slot's new occupant.
   */
  generation: number;
  archetypeId: string;
  zoneId: string;
  /**
   * The zone tier this mob was spawned in, replicated for the health-bar
   * readout as `PackMobSnapshot.lv`.
   *
   * Captured at spawn rather than looked up per tick from `zoneId`: the mob's
   * zone is authoritative state the server owns, and re-deriving the level at
   * every snapshot would put a per-mob zone lookup in the highest-frequency
   * path in the runtime for a number that cannot change.
   */
  level: number;
  position: Vec3;
  /** Where this mob spawned. The return-to anchor after it loses a target. */
  spawnPosition: Vec3;
  rotation: Vec3;
  health: number;
  state: PackMobState;
  targetPlayerId: string | null;
  stateSeconds: number;
  /** Frost-slow deadline (wall-clock ms); absent/0 = not slowed. Server-stamped. */
  slowedUntilMs?: number;
  /** Authored pack spawn (dungeon pack): exempt from zone reconcile/release. */
  authored?: boolean;
  /** This authored spawn is the pack's boss (run-clear trigger). */
  authoredBoss?: boolean;
  wanderPhase: number;
  wanderRadius: number;
  /**
   * The skill this mob brings to a fight, resolved ONCE at spawn.
   *
   * Resolved once rather than looked up per tick, and from the archetype id
   * rather than from a role the zone table also carries: `PACK_SKILL_BY_VARIANT`
   * is closed over the shared variant union, so an undecided variant does not
   * compile and the runtime never has to ask "what if nobody chose".
   *
   * `'none'` is a real value — the melee cycle — and not a missing one.
   */
  skillId: PackMobSkillId;
  /** Seconds until this skill may fire again. Counts down every tick. */
  skillCooldownSeconds: number;
  /**
   * Seconds left in the current skill ACTION, for a skill that moves the mob.
   *
   * The lunge uses it to know it is mid-dash; a dash that ended without landing
   * a hit must stop dashing rather than run at the player forever.
   */
  skillActionSeconds: number;
  /**
   * Whether the current action already landed its hit.
   *
   * A lunge that could hit twice is not a lunge, it is a machine gun. The flag
   * is cleared when the dash starts and never reset by a tick, so the only way
   * to land again is to cast again.
   */
  skillHitLanded: boolean;
}

function distanceSq(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}
