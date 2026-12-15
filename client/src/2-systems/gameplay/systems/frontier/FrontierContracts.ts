/**
 * FrontierContracts — the data shapes shared by every Milestone-2 component.
 *
 * This module is intentionally FREE of engine imports beyond the GAS type
 * layer. It is the single place both the 2-systems gameplay systems and the
 * 4-runtime UI read from, so a change to the character profile shape can never
 * desync the creation screen from the system that consumes the result.
 *
 * LAYERING: 2-systems must never import 4-runtime. The settlement geometry
 * below is therefore duplicated as plain literal data, mirroring the existing
 * precedent in `AureliaFrontierMode` (`WORLD_SIZE_METERS` et al). That
 * duplication is the one thing in this file that no test currently guards, and it
 * should be: a change to the terrain module's world size would leave these
 * constants describing a different map.
 */

// `EquipSlot` is NOT imported. It used to be, for the single use at the old
// `FrontierStartItem.equipSlot`, and that type has moved to
// `packages/shared-contracts/src/gameplay/frontier-archetypes.ts` — which
// declares its own `FrontierEquipSlot` union because shared-contracts cannot
// import a client type. Keeping the import would have left this file asserting
// a relationship with `EquipSlot` that its own documentation explicitly
// disclaims.
// The role count, so the per-role shape check below cannot disagree with the enum
// it is validating. Type-only would NOT do: the check reads it as a value.
// `FrontierPackManifest` is a leaf (its only import is a type-only one into
// `DummyEnemyVariants`), so this introduces no cycle.
import { PACK_ROLE_COUNT } from './FrontierPackManifest';

// ─────────────────────────────────────────────────────────────────────────────
// 1. WORLD GEOMETRY (mirrored from AureliaFrontierTerrain)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The GENERATED extent. Everything the world builder, the nav mesh and the
 * culling radii are sized from. Changing this grows real work, so it is a
 * constant and not a query parameter on purpose.
 */
import { AURELIA_PLAYABLE_HALF, AURELIA_WORLD_SIZE } from '@shared/contracts';
export const FRONTIER_WORLD_SIZE_METERS = AURELIA_WORLD_SIZE;
export const FRONTIER_WORLD_HALF_METERS = AURELIA_WORLD_SIZE / 2;

/**
 * The PLAYABLE extent — how far the player may walk before the boundary
 * push-back stops them. Deliberately SEPARATE from the generated extent and
 * deliberately the larger of the two when overridden.
 *
 * `?world=8192` raises this to 8192 m of radius without touching
 * `FRONTIER_WORLD_SIZE_METERS`. That is the whole point of splitting them: the
 * area outside the generated world is VOID, and walking into it is a valid
 * technical demonstration of the floating origin even though there is nothing
 * to see. A demo that hangs the game trying to generate 64x the terrain would
 * prove the same thing far less convincingly.
 *
 * The boundary system is what makes the void survivable rather than fatal: the
 * player is stopped by the elastic push-back at this radius instead of falling
 * through ungenerated ground.
 */
export const FRONTIER_PLAYABLE_HALF_METRES = readPlayableHalfMetres();

/**
 * Query parameter name for the playable-radius override.
 *
 * `?world=8192` is metres of RADIUS, matching the `FRONTIER_WORLD_SIZE_METRES`
 * convention so the two numbers can be read side by side. Parsed once, at module
 * load, and defaulted when the value is absent, unparsable or nonsensical.
 */

function readPlayableHalfMetres(): number {
  // Bounds and the parameter name are literals, not module constants, on
  // purpose. This function is CALLED while the module is still evaluating —
  // from the declaration of FRONTIER_PLAYABLE_HALF_METERS, which sits ABOVE
  // these constants. A `const` is hoisted but not initialised, so reading one
  // here is a temporal-dead-zone ReferenceError that kills the boot.
  // Literals remove the trap; a number inside a four-line clamp is a much
  // smaller cost than a boot that depends on source order.
  if (typeof window === 'undefined' || typeof window.location === 'undefined') {
    return AURELIA_PLAYABLE_HALF;
  }
  const raw = new URLSearchParams(window.location.search).get('world');
  if (raw === null) {
    return AURELIA_PLAYABLE_HALF;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    getEngineLogger().warn('FrontierContracts', `?world=${raw} is not a positive number; ` +
        'keeping the default playable radius of 496 m.', );
    return AURELIA_PLAYABLE_HALF;
  }
  const clamped = Math.min(Math.max(parsed, 512), 100_000_000);
  if (clamped !== parsed) {
    getEngineLogger().warn('FrontierContracts', `?world=${parsed} clamped to ${clamped} m of radius.`);
  }
  return clamped;
}

/** A settlement that enforces the combat lock at its gates. */
export interface FrontierSafeZone {
  readonly id: string;
  readonly label: string;
  /** World-space centre, mirrored from AURELIA_REGIONS. */
  readonly x: number;
  readonly z: number;
  /** Region radius, mirrored from AURELIA_REGIONS. */
  readonly radius: number;
  /** Distance from the rim at which the gate barrier starts pushing back. */
  readonly barrierDepth: number;
  /**
   * Where the settlement's gate is, as an atan2 angle in world radians. The
   * barrier ring leaves an opening here wide enough to walk through.
   *
   * `Math.PI / 2` is south, and every settlement in the table has its gate on
   * the south side — the towns from `TOWN_GATE_POST_X` past `TOWN_HALF_SPAN`,
   * the citadel from `CITADEL_GATE_Z = 44`. Without this the ring was a sealed
   * circle and nobody could walk into a settlement at all, which is what
   * "invisible barriers so nobody can enter" was reporting.
   */
  readonly gateAngle: number;
}

/**
 * The two settlements named in the milestone brief. Emberfall, Greenford and
 * the outposts are deliberately excluded: the brief scopes job-swearing and
 * the combat lock to Willowmere and Crownspire only, and adding more here
 * would silently change where players are allowed to uncloak.
 */
export const FRONTIER_SAFE_ZONES: readonly FrontierSafeZone[] = [
  { id: 'willowmere', label: 'Willowmere', x: -318, z: 268, radius: 62, barrierDepth: 6, gateAngle: Math.PI / 2 },
  { id: 'crownspire', label: 'Crownspire Citadel', x: 0, z: 0, radius: 92, barrierDepth: 6, gateAngle: Math.PI / 2 },
];

/**
 * The ONE definition of "is this point inside a settlement".
 *
 * Both FrontierJobSystem (may I uncloak here?) and FrontierCombatLockSystem
 * (am I barred from here?) must agree exactly. If they disagreed, a player
 * could stand just inside the combat lock's rim — refused entry — while the
 * job system considered them safely inside and let them remove the cloak,
 * turning the combat lock into a no-op. Squared-distance comparison, no sqrt.
 */
export function isInsideFrontierSafeZone(x: number, z: number): boolean {
  for (const zone of FRONTIER_SAFE_ZONES) {
    const dx = x - zone.x;
    const dz = z - zone.z;
    if (dx * dx + dz * dz <= zone.radius * zone.radius) return true;
  }
  return false;
}

/** The settlement containing this point, or null. Used by the HUD caption. */
export function findFrontierSafeZone(x: number, z: number): FrontierSafeZone | null {
  for (const zone of FRONTIER_SAFE_ZONES) {
    const dx = x - zone.x;
    const dz = z - zone.z;
    if (dx * dx + dz * dz <= zone.radius * zone.radius) return zone;
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. VISION / ANTI-SNIPING BUDGETS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Hard authoritative cap on how far an enemy or projectile can be seen or
 * travel. These are gameplay rules, not tunables: a 32:9 monitor at 24 m
 * vertical FOV would otherwise see a 42 m horizontal span, which is a real
 * tactical advantage over a 16:9 player.
 */
export const FRONTIER_VISION = {
  /** Enemies beyond this are masked out of the visibility snapshot. */
  enemyVisibilityCapMeters: 24.0,
  /** Projectiles despawn strictly at this travelled distance. */
  projectileMaxTravelMeters: 20.0,
  /** Terrain fades to full fog across this band [fadeStart, cap]. */
  visualFogStartMeters: 22.0,
  /**
   * Terrain is sampled for LOS at this stride. 0.5 m over a 24 m cap is 48
   * steps, which is cheap and tight enough that a doorway never leaks.
   */
  losSampleStrideMeters: 0.5,
  /** Height above the ground at which terrain stops occluding sight. */
  losTerrainOcclusionHeight: 2.2,
} as const;

// ─────────────────────────────────────────────────────────────────────────────
// 3. COMBAT LOCK
// ─────────────────────────────────────────────────────────────────────────────

export const FRONTIER_COMBAT_LOCK = {
  /** Seconds the State.InCombat tag survives after damage. */
  durationSeconds: 15,
  /** Penalty applied when the mode is quit while locked. */
  desertionPenaltySeconds: 30,
  /** Text shown on the next spawn after a desertion. */
  desertionDeathCause: 'Death by Desertion',
  /**
   * Fraction of the inward step that survives the elastic push-back. 0.45
   * reads as a firm shove rather than an invisible wall.
   */
  gateRestitution: 0.45,
} as const;

// ─────────────────────────────────────────────────────────────────────────────
// 3b. CROWD SEPARATION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Crowd-separation budgets for the kernel-backed enemy population.
 *
 * `maxSeparationMeters` is the hard clamp on a single frame's separation
 * translation. It exists because the uncapped version has a real failure mode:
 * a tight ring of mobs all pushing inward sums to a vector long enough to fling
 * the centre mob through the terrain, and the resulting position lands the agent
 * somewhere no collision query can recover. Clamping the applied step — rather
 * than the per-pair force — is what makes the failure unreachable instead of
 * merely unlikely.
 */
export const FRONTIER_CROWD = {
  /**
   * Broadphase cell size in meters. Matches the nav grid pitch so a cell is
   * exactly one pathfinding step, which keeps the 3x3 neighbourhood query from
   * ever missing a pair that the nav grid considers adjacent.
   */
  cellSizeMeters: 2.0,
  /**
   * Half-span of the broadphase grid in cells. 16 * 2 m = 32 m, comfortably
   * past the 24 m vision cap, so an actor inside the authoritative envelope
   * can never fall outside the hashed region.
   */
  gridHalfCells: 16,
  /**
   * Contact distance between two actors, as a fraction of their summed radii.
   * Below 1.0 they must overlap to be considered touching, which is the
   * standard margin that stops a mob from being shoved by one it never reaches.
   */
  contactScale: 1.0,
  /**
   * Inner deadzone, as a fraction of the contact radius, below which the
   * separation force is EXACTLY zero.
   *
   * A constant-velocity wander makes every mob press against its neighbours
   * continuously, and without this the pair sits just inside contact and
   * exchanges a tiny force forever — the "ice hockey puck" slide, where a
   * mob that is visually stationary drifts a few centimetres a sweep and never
   * settles. Gapping the contact band means neighbours only feel each other
   * once they are actually interpenetrating, so a standing mob is genuinely
   * still.
   *
   * Must stay below 1.0; above it the deadzone would exceed the contact radius
   * and no mob would ever be pushed apart.
   */
  separationDeadzone: 0.9,
  /** Fraction of the overlap resolved per frame. Below 1.0 it reads as elastic. */
  relaxation: 0.35,
  /**
   * Cohesion weight — how strongly actors steer toward the centroid of their
   * neighbours. 0 = off, 1 = full. This is the "stick together" force.
   */
  cohesionWeight: 0.15,
  /**
   * Alignment weight — how strongly actors steer toward the average heading of
   * their neighbours. 0 = off, 1 = full. This is the "move together" force.
   */
  alignmentWeight: 0.1,
  /**
   * Perception radius of the flocking forces (cohesion and alignment),
   * in meters.
   *
   * Must stay at or below `cellSizeMeters`. The solve walks the 3×3 cell
   * neighbourhood, and two actors no further apart than one cell size are
   * always in each other's 3×3 walk — a pair any closer than that cannot
   * straddle more than one cell boundary per axis. A radius above the cell
   * size would silently miss pairs at the window's edge, which is the same
   * class of hole the contact walk was sized to never have.
   */
  flockRadiusMeters: 2.0,
  /**
   * How much of the separation acts on the Y axis, 0..1.
   *
   * Defaults to 0 — PLANAR — on purpose. The frontier is terrain-consistent:
   * vertical ground is resolved by the shared `TerrainHeightProvider` through
   * `setTerrainHeightSampler`, so letting the crowd solver write Y as well
   * would give two systems authority over the same axis and mobs would hover
   * above or sink into the slope they are standing on. Raise it only for a
   * genuinely volumetric case (flying mobs, stacked spawn volumes).
   */
  verticalSeparationScale: 0,
  /** Hard clamp on one frame's separation translation, in meters. */
  maxSeparationMeters: 0.45,
  /**
   * Actors closer together than this are treated as coincident. Squared, so the
   * hot path never calls sqrt. Guards the divide-by-zero that turns a stacked
   * spawn into a NaN position.
   */
  coincidentEpsilonSq: 1e-6,
  /**
   * How far outside the hashed region an actor may be before it is dropped from
   * the broadphase for this update. Dropped, never clamped: clamping funnels
   * every distant actor into one border cell and silently reintroduces the
   * O(n^2) this grid exists to remove.
   */
  dropOutsideMeters: 96.0,
} as const;

// ─────────────────────────────────────────────────────────────────────────────
// 3c. PACK AI — wandering, aggro diffusion, asymmetric separation
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Crowd weights by AI state, read as `FRONTIER_PACK.separationWeight[state]`.
 *
 * The asymmetry is the whole point of the "parting of the red sea". A pack of
 * fifty milling mobs has no reason to give ground, but five aggroed ones have
 * every reason to get through it. Symmetric separation makes the chasers stall
 * in the crowd they were pulled out of; weighting the mover higher than the
 * sleeper turns the pack into a snowplough.
 *
 * Indexed by `FrontierAiState`, so the array order IS the state enum order and
 * the two cannot drift apart.
 */
export const FRONTIER_PACK = {
  /** Hard cap on tracked mobs. 2048 covers the full 12-zone population. */
  maxMobs: 2048,
  /** Hard cap on packs. 64 packs × 32 mobs is the intended ceiling. */
  maxPacks: 64,

  /**
   * Aggro slots per pack, refilled on the token timer. A shotgun blast into a
   * dense pack spends 5 slots and is then inert for `tokenRegenSeconds`,
   * which is what stops AoE from turning fifty mobs into a wall.
   */
  aggroTokenCapacity: 5,
  tokenRegenSeconds: 3.0,

  /** Neighbours a single damage event may wake. Capped by tokens as well. */
  maxRippleWakes: 4,
  /** Frame offsets applied to successive woken mobs, so they charge in a wedge. */
  alertStaggerFrames: 3,

  /** Ticks a woken mob shouts before it commits to the chase. */
  alertTicks: 6,

  /** Wander heading retarget interval bounds, in ticks. */
  wanderRetargetMinTicks: 60,
  wanderRetargetMaxTicks: 180,
  /** Radians of heading change applied on a retarget. */
  wanderTurnRadians: 0.8,
  /**
   * Wander speed as a fraction of the variant's chase speed. 0.22 reads as
   * ambling rather than stalking.
   */
  wanderSpeedScale: 0.22,
  /**
   * PATROL — the deliberate counterpart to the random walk.
   *
   * `idleStepSeconds`' own docblock ends on exactly this gap: "a mob still
   * random-walks rather than patrolling, which is a separate decision from the
   * leash it is bounded by." This is that decision.
   *
   * A pack member on PASSIVE_WANDER walks an explicit circuit of `patrolPoints`
   * legs around its anchor instead of shuffling to a hashed target, and the
   * cursor is owned by the PACK so every member answers to the same waypoint.
   * That is the whole difference between a patrol and several mobs that happen
   * to be leaving at the same time: the group moves as a body and arrives
   * together. It cannot read as intent any other way.
   */
  patrolEnabled: true,
  /** Legs in the circuit. 6 at 60 degrees is a hexagon — recognisably a route. */
  patrolPoints: 6,
  /**
   * Circuit radius as a fraction of the LEASH radius. It MUST stay below 1.
   *
   * `applyLeash` clamps a move into the leash circle and CANCELS the path when
   * it clamps, so a waypoint on or past the boundary would be fought every
   * sweep and the mob would grind on the edge instead of patrolling. Scaling
   * off the leash rather than fixing an absolute distance also means every
   * pack is safe at whatever leash it was created with, including the narrowed
   * ones the spawner hands out.
   */
  patrolRadiusScale: 0.6,
  /** Metres from the waypoint that counts as arriving at it. */
  patrolArrivalRadius: 1.8,
  /**
   * Patrol speed as a fraction of chase speed — above `wanderSpeedScale` (0.22)
   * and `stepSpeedScale` (0.42) on purpose. A patrol is continuous and has a
   * direction; at ambling speed it reads as drifting rather than walking a beat.
   */
  patrolSpeedScale: 0.5,
  /**
   * Speed scale for a mob in ALERTING, as a fraction of chase speed.
   *
   * An alerting mob must be kept OUT of the chase branch entirely, or it spends
   * an A* query per sweep during the window that exists precisely so the group
   * charges as a visible wedge rather than arriving as a wall. It still gets a
   * small drift so the "shout" reads as a body reacting rather than a frame
   * hitch, and so it is not perfectly still for the stagger's duration.
   */
  alertSpeedScale: 0.12,
  /**
   * Speed scale for one shuffle of a `IDLE_STEP`, as a fraction of chase speed.
   *
   * Higher than `wanderSpeedScale` because a step is short and should actually
   * cover ground: at 0.22 a 1.5 m stride takes over three seconds to finish, so
   * the phase would always expire mid-stride and the mob would look permanently
   * interrupted. At 0.35 it lands in roughly its own step window.
   */
  stepSpeedScale: 0.42,
  /**
   * Standing still, as a fraction of a sweep spent motionless. 3-6 seconds.
   *
   * Was 4-8 s. The stand dominated the cycle so completely that the population
   * read as a field of statues rather than a camp.
   */
  idleStandSecondsMin: 3,
  idleStandSecondsMax: 6,
  /**
   * One shuffle, in seconds. 4-8.
   *
   * Was 1.5-3, and THAT is the number that pinned the population in place. A step
   * had to complete inside its own window, so a husk covered ~1.7 m per 2.25 s of
   * walking and then stood still for 6 s: a 0.2 m/s random walk in bursts, which
   * over any reasonable observation never leaves a 2 m disc. It looks stuck, and
   * no leash value can fix that because the leash was never the binding
   * constraint — the boundary is 28 m and the behaviour used 2.
   *
   * 4-8 s at 0.42 scale covers ~3.7-7.3 m for a decay-husk (2.18 m/s chase
   * speed x 0.42), so a step now finishes inside its own window (no more
   * mid-stride freeze) AND covers real ground. That is a step, though — a mob
   * still random-walks rather than patrolling, which is a separate decision from
   * the leash it is bounded by.
   */
  idleStepSecondsMin: 4,
  idleStepSecondsMax: 8,
  /**
   * Step target distance from the mob's current position, in meters.
   *
   * Was 1.5-3. The shuffle is a deliberate walk, not a twitch, and
   * `stepIdlePhase` clamps the target into the mob's leash — so a longer stride
   * is not a teleport risk, it is what finally makes the leash mean something.
   */
  idleStepDistanceMin: 4,
  idleStepDistanceMax: 9,
  /**
   * Distance from the player inside which a charging mob starts to slow down,
   * in meters.
   *
   * THIS IS WHAT LETS MOBS ARRIVE. `getChaseVelocity` used to return the full
   * chase speed all the way to zero distance, which combined with the crowd
   * separation to produce a standoff: the inward chase force and the outward
   * separation force balance at some fixed radius and the mob settles there
   * instead of reaching the player.
   *
   * Ramping the speed to zero over this distance closes that gap. Inside the
   * radius the mob is slower the closer it gets, so separation can shove it
   * sideways but it always re-converges inward.
   *
   * IT IS NOT THE WHOLE FIX, AND BEING ABOVE THE MELEE REACH IS EXACTLY WHY.
   * The ramp reaches zero only AT the player, so at the melee reach there is
   * still a substantial inward force for the crowd separation to balance
   * against — and that separation is not weak. `captureSeparation` turns the
   * solver's 0.45 m displacement clamp into up to ~2.5 m/s, held constant
   * across every frame between two 10 Hz sweeps. The pair therefore balance
   * somewhere in the gap between this radius and the melee reach, and the pack
   * settles into a ring just out of the player's swing: not swingable at, and
   * so not killable either.
   *
   * The hard stop at the melee reach therefore lives in
   * `DummyEnemySystem.update()`, not in `getChaseVelocity` — the dummy system
   * owns the melee range and is the only place that knows it. This constant
   * governs only HOW a mob arrives, not where it stops. Keep it comfortably
   * above that reach or the mob crawls the last stretch; keep it well below a
   * pack's fighting distance or the lunge reads as a walk.
   *
   * 2.5 m reads as "lunging" rather than "creeping": at 0.22 wander scale a full
   * charge from 20 m the last 2.5 m take under a quarter of a second.
   */
  chaseArrivalRadius: 2.5,
  /**
   * Below this distance from a step target the mob considers itself arrived and
   * stops, rather than jittering on the spot trying to reach a point it is
   * already touching.
   */
  idleStepArrivalRadius: 0.3,
  /**
   * Default leash radius around a pack anchor, in meters.
   *
   * This is the CEILING on how wide a pack may be seeded (`radiusForCount`
   * clamps to it), not a target. It is 20 rather than the old 15 because a
   * 50-mob swarm now spreads to a ~15 m disc and a 15 m ceiling would silently
   * clamp the widest packs back into a blob — the cap and the spread have to be
   * raised together or the retune does nothing.
   *
   * NOW 40. The 20 m ceiling became the binding constraint the moment the spread
   * was raised: a 50-mob pack wants a ~30 m disc, `radiusForCount` clamped it to
   * 20, and the mob density stayed exactly where it was. Raising `AREA_PER_MOB`
   * without raising this does nothing at all, which is the trap the paragraph
   * above warns about in the other direction.
   *
   * 40 m covers a ~30 m disc with headroom, and is still small enough that a pack
   * is one object rather than an event.
   */
  leashRadiusMeters: 40.0,
  /**
   * How far a CHASING mob may get from its pack anchor before it gives up and
   * walks home, in meters.
   *
   * Without this a player can kite a pack across the whole map with two well
   * timed pulls, and the frontier slowly drains into a trail of enemies that
   * never come back. 30 m is comfortably beyond a normal engagement — a fight
   * happens inside a pack's own leash — so it only trips on a genuine
   * displacement, never on ordinary combat.
   *
   * MUST be greater than the leash radius, or a mob would break off at the
   * leash and immediately re-trigger the check on its next step.
   */
  maxChaseRadiusMeters: 30.0,
  /**
   * Speed scale for a RETURNING mob, as a fraction of chase speed. Brisk
   * enough that the walk home reads as purposeful, slower than a charge so it
   * is legible that the mob has given up.
   */
  returnSpeedScale: 0.55,
  /**
   * How hard a mob past its leash is turned home, as a blend factor in [0,1].
   * Below 1 so it arcs back rather than snapping, which reads as a graze.
   */
  leashTurnStrength: 0.35,

  /** Sentinels per pack. 0–3 gives a pack a core without making it a hive. */
  sentinelsPerPack: 2,
  /** Sentinel sweep cadence, in ticks. */
  sentinelScanIntervalTicks: 30,
  /** Player distance inside which a sentinel raises the alarm, in meters. */
  sentinelAlarmRadius: 9.0,
  /**
   * Player distance inside which a SLEEPING mob notices you, in meters.
   *
   * 14, matching the spawner's own `MIN_SPAWN_DISTANCE_SQ`. That symmetry is
   * the point: as close as a mob may appear to you is as close as it is willing
   * to wake. Any smaller and a pack stands in plain sight and ignores you; any
   * larger and the world notices you from across a clearing.
   *
   * Cost: one aggro token, exactly like a ripple wake. That is what keeps this
   * from being the "walking through a pack wakes all fifty" failure the token
   * bucket exists to prevent — a pack holds 5 tokens and regens one every 3 s,
   * so pushing into a crowd wakes a handful that trickle in behind you, and the
   * rest never stir.
   *
   * BEFORE THIS EXISTED the only automatic aggro source in the whole system was
   * `sentinelsPerPack` mobs within `sentinelAlarmRadius` — two bubbles of 9 m
   * in a crowd of fifty. Everything else was asleep permanently, which does not
   * read as a sleeping horde, it reads as a bug: a field of enemies pointed at
   * you that will not move.
   */
  awarenessRadius: 14.0,

  /**
   * How far a mob is carried by its neighbours' separation each frame, as a
   * fraction of the raw separation velocity. Low enough that a pack breathes
   * rather than pinging.
   */
  separationFollowScale: 0.55,

  /**
   * Per-state separation weights, indexed by `FrontierAiState`.
   *
   * The array order IS the enum order, and nothing in the language enforces that:
   * a ninth `FrontierAiState` member would type-check against this array and
   * index past its end at runtime. The reader swallows that with `?? 1`, so the
   * new state would quietly separate at full strength instead of throwing.
   *
   * `assertPackContractShape()` in this file checks the lengths at construction,
   * and `test/client/engine/gameplay/FrontierPackContract.test.ts` pins it. Those
   * exist so a state or role is never added without a decision about the number
   * indexed by it.
   */
  separationWeight: [0.2, 0.35, 0.6, 1.0, 1.0, 0.3, 0.45, 0.9] as const,
} as const;

/**
 * Number of `FrontierAiState` members, and so the required length of every array
 * indexed by one.
 *
 * Written as an explicit literal rather than derived from the enum, because
 * `FrontierAiState` is a `const enum` with no runtime representation — there is
 * nothing to reflect over. That is exactly why the coupling to the tables below
 * needs a hand-maintained number and a test that keeps them honest.
 */
export const FRONTIER_AI_STATE_COUNT = 8;

/**
 * Fails loudly if a per-state or per-role table is not sized to the enum it is
 * indexed by.
 *
 * Called once at module load, next to the tables themselves. Without it, adding a
 * state or a role is a silent runtime degradation: the table read returns
 * `undefined`, and every reader here supplies a default rather than crashing, so
 * the bug surfaces as a mob that separates at the wrong strength or a role that
 * behaves like the one before it.
 *
 * This is a shape check, not a behaviour check — it cannot tell you that a
 * weight is the RIGHT weight, only that there is one for every state. A weight
 * that is merely wrong still needs a playtest, and the test file alongside this
 * pins the specific values so an accidental retune is visible in review.
 */
function assertPackContractShape(): void {
  if (FRONTIER_PACK.separationWeight.length !== FRONTIER_AI_STATE_COUNT) {
    throw new Error(
      `FRONTIER_PACK.separationWeight has ${FRONTIER_PACK.separationWeight.length} entries, ` +
      `but there are ${FRONTIER_AI_STATE_COUNT} FrontierAiState members. Every state needs a ` +
      `separation weight; without one it silently separates at 1.0.`,
    );
  }
}

/**
 * The per-role half of {@link assertPackContractShape}.
 *
 * Every array on `FRONTIER_PACK_ROLE` is read as `...[role]` and then used
 * directly — a tank with a missing `contactRadius` is a `NaN` collider rather
 * than a default one, which is worse than the state case rather than better, so
 * the check is worth more here.
 *
 * Uses `Object.entries` rather than a hand-written list so a table added later is
 * covered without editing this function.
 */
function assertRoleContractShape(): void {
  const tables = Object.entries(FRONTIER_PACK_ROLE);
  for (const [name, table] of tables) {
    const length = (table as readonly unknown[]).length;
    if (length !== PACK_ROLE_COUNT) {
      throw new Error(
        `FRONTIER_PACK_ROLE.${name} has ${length} entries, but PACK_ROLE_COUNT is ` +
        `${PACK_ROLE_COUNT}. Every role needs a value; a missing one reads as ` +
        `undefined and, depending on the table, becomes a NaN collider or a ` +
        `silhouette that collapses to zero.`,
      );
    }
  }
}

assertPackContractShape();

/** The pack AI state machine. Index into `FRONTIER_PACK.separationWeight`. */
export const enum FrontierAiState {
  /** Milling inside the pack leash. Ignores the player entirely. */
  PASSIVE_WANDER = 0,
  /** Watches a radius; alarms its neighbours when the player closes in. */
  SENTINEL_WATCH = 1,
  /** Woken, shouting, not yet committed. */
  ALERTING = 2,
  /** Committed. Paths to the player and pushes through the pack. */
  CHASING = 3,
  /** Inside melee range. */
  ATTACKING = 4,
  /**
   * Broke off a chase that carried it too far from the pack anchor, and is
   * walking home. Becomes PASSIVE_WANDER again on reaching the leash.
   *
   * Distinct from PASSIVE_WANDER on purpose: a returning mob must steer at the
   * anchor every tick rather than on a wander retarget timer, and it must not
   * be a legal ripple target.
   */
  RETURNING = 5,
  /**
   * Holding station at a preferred range, orbiting rather than closing.
   *
   * A kiter is committed to the fight, so it is NOT a legal ripple target and it
   * keeps a mid-range separation weight: it should be able to leave through the
   * crowd, not bulldoze it.
   */
  KITING = 6,
  /**
   * Backing away from a target that got too close.
   *
   * High weight (0.9) on purpose. A retreating mob that is shoved sideways
   * stops retreating and starts orbiting in place, which reads as a bug: the
   * player closes, the spitter jitters, the player never gets a clean swing.
   */
  FLEE = 7,
}

/**
 * Per-role behaviour, indexed by `PackRole`.
 *
 * The role is spawn-time content from `FrontierPackManifest`; this table is the
 * simulation's reaction to it. Keeping them apart is what lets a designer
 * re-mix a pack (`husk_swarm_standard` vs `phantom_coven`) without touching a
 * number here, and lets a designer re-tune a role without re-authoring a pack.
 *
 * `separationWeight` MULTIPLIES the per-state weight rather than replacing it,
 * so a tank that is asleep is still a sleeper: it just refuses to give ground
 * far more than a grunt does.
 */
export const FRONTIER_PACK_ROLE = {
  /**
   * Fraction of the variant's chase speed this role actually moves at.
   * 0.65 = 35 % slower, which is the brief's tank.
   */
  speedScale: [1.0, 0.65, 0.9, 0.75, 1.15] as const,
  /**
   * Speed in m/s a role moves at when its VARIANT declares none, applied before
   * {@link speedScale}.
   *
   * This exists because `rot-mask` — the caster body — ships `moveSpeed: 0`,
   * and the same variant legitimately plays three very different roles: a ground
   * shaman, a ground kiter and the flying harasser in `phantom_coven`. Its speed
   * is therefore not a property of the body at all; it is a property of what the
   * body is currently doing.
   *
   * Before this table, that case fell through to a bare `?? 1` in the pack
   * system. So the authored 0 was discarded and every caster silently walked at
   * 1 m/s, scaled — a shaman shuffling at 0.32 m/s, which reads as glued down,
   * and a mask diving at half the speed its own contract implies. The
   * substitution was also invisible: nothing in the code said a 0 would become
   * a 1, and nothing would have complained if it had become a 7.
   *
   * The two ground casters get designed walk speeds. The flier deliberately
   * keeps 1: its whole motion profile (`diveSpeedScale: 2.2`,
   * `telegraphSpeedScale: 0.9`) is authored against that number, and changing it
   * would double the coven's dive without anyone having asked for a faster
   * harasser. Swarmers and tanks never consult this — every body they use
   * declares a real speed — so their entries exist only to keep the array
   * aligned with `PackRole`.
   */
  baseSpeed: [1, 1, 1.9, 1.6, 1] as const,
  /**
   * Multiplier on `FRONTIER_PACK.separationWeight[state]`. 2.5 is the brief's
   * tank weight and is what lets a brute cut through the grunts around it
   * instead of being shouldered aside by all of them at once.
   */
  separationWeight: [1.0, 2.5, 1.1, 0.8, 1.0] as const,
  /**
   * Multiplier on `MOB_CONTACT_RADIUS` (0.68 m), so the crowd solver's contact
   * band follows the silhouette. Without this a 4.4 m brute occupies the same
   * knee-high circle as a grunt and the crowd visibly interpenetrates.
   */
  contactRadius: [1.0, 2.2, 1.0, 1.0, 0.9] as const,
  /** Multiplier on `ENEMY_SILHOUETTE_SCALE`, applied at spawn. */
  scale: [1.0, 2.2, 1.0, 1.05, 1.15] as const,
  /**
   * Outgoing health multiplier, applied once at spawn through
   * `DummyEnemySystem.applyEliteHealthBoost`. A tank that is merely big is
   * still one shotgun blast from dying, which is not what "absorbs more
   * damage" means.
   */
  healthMultiplier: [1.0, 2.6, 1.0, 1.35, 1.0] as const,
  /**
   * True for roles that ignore the 2D crowd solver entirely. A flyer 2.5 m off
   * the ground has no business being pushed around by a mob at its knees; the
   * planar solver would also pin it to a slope it is not touching.
   */
  flies: [false, false, false, false, true] as const,
} as const;

// Every per-role table above is indexed by `PackRole`. Unlike the per-state
// table, these reads have NO `??` fallback — `baseSpeed`, `speedScale`,
// `separationWeight`, `contactRadius`, `scale` and `healthMultiplier` all flow
// straight into a speed, a collider or a transform, so a missing entry is a
// `NaN` rather than a wrong default. That is why `assertRoleContractShape`
// exists and why it is worth more than its per-state counterpart.
assertRoleContractShape();

/**
 * Flying-mob flight envelope, and the dive-bomb that uses it.
 *
 * Split out of `FRONTIER_PACK` because every number here is about ONE role, and
 * putting them in the general table made it impossible to read what a swarm
 * costs versus what a single mask costs.
 */
export const FRONTIER_PACK_FLY = {
  /**
   * Hover band above the terrain, in meters. The floor is high enough that a
   * mask is visibly overhead; the ceiling is low enough that it still reads as
   * part of the pack rather than as ambient sky decoration.
   */
  hoverMinHeight: 1.2,
  hoverMaxHeight: 1.8,
  /** Midline of the hover band, precomputed so the tick avoids a divide. */
  hoverMidHeight: 1.5,
  /** Half the band, precomputed. */
  hoverHalfRange: 0.3,
  /** Horizontal orbit radius around the pack anchor, in meters. */
  orbitRadius: 2.8,
  /**
   * Hover orbit speed, rad/s. Slower, tighter orbit to stay in view.
   */
  orbitSpeed: 0.32,
  /** Vertical bob rate, rad/s. Deliberately a different value from the orbit. */
  bobSpeed: 1.7,
  /** Vertical bob amplitude, in meters. Applied on top of the hover band. */
  bobAmplitude: 0.15,
  /** Speed while steering toward the telegraph point, as a fraction of chase. */
  telegraphSpeedScale: 0.9,
  /** Speed of the dive itself, as a multiple of chase speed. */
  diveSpeedScale: 2.2,
  /** Speed of the climb-out, as a multiple of chase speed. */
  climbSpeedScale: 1.6,
  /**
   * Telegraph duration, in seconds. 0.4 s: long enough to read as "it is
   * lining up on me" and dodge sideways, short enough that it is not a free
   * pause.
   */
  telegraphSeconds: 0.4,
  /**
   * Climb-out duration, in seconds, before the mask returns to its hover orbit.
   * Without it a mask would immediately re-telegraph on the frame it lands.
   */
  climbSeconds: 1.6,
  /**
   * Seconds a mask must be outside aggro before it stops hunting and goes back
   * to hovering. Without it, a player standing just outside the pack leash
   * would keep getting dived at indefinitely.
   */
  disengageSeconds: 3.0,
  /** Player distance inside which an aggroed mask commits to a dive. */
  diveTriggerRadius: 16.0,
  /**
   * How close a dive passes, in meters. The mask aims at where the player WAS
   * when the telegraph ended and blows through, so this is the miss distance a
   * player can beat by moving sideways.
   */
  divePassRadius: 1.1,
} as const;

/**
 * Ranged/spitter engagement envelope. The role holds a ring and runs from it.
 */
export const FRONTIER_PACK_RANGED = {
  /**
   * Preferred standoff distance, in meters. The mob closes to this and stops.
   * 8 m is just outside the 1.8 m melee band, so a spitter can never be
   * swung at without it having first had to re-enter the FLEE ring.
   */
  holdDistance: 8.0,
  /**
   * Below this, the mob breaks off. 3.5 m is inside the range at which the
   * player's melee swing connects, so a kiter has a reason to leave.
   */
  fleeDistance: 3.5,
  /**
   * Dead band around `holdDistance`. A mob orbiting exactly at 8.00 m would
   * flip between "close" and "back off" every frame and visibly buzz; this is
   * the width of the no-decision zone.
   */
  holdBand: 1.2,
  /** Orbit rate while holding station, rad/s. */
  orbitSpeed: 0.9,
  /**
   * Speed while holding the ring, as a fraction of the role's own speed.
   * Deliberately well under 1: a spitter that sprints sideways at full chase
   * speed orbits so fast it reads as a blur, and it never gets a clean shot.
   */
  strafeSpeedScale: 0.55,
  /**
   * Speed while retreating, as a fraction of the role's own speed. Slightly
   * above the strafe scale: backing away is supposed to be urgent, and a
   * slower retreat than the player's approach means the flee never wins.
   */
  retreatSpeedScale: 0.9,
  /** Seconds between shots. */
  fireIntervalSeconds: 1.6,
  /**
   * Whether the spitter keeps firing while retreating. False: a projectile
   * fired while backing away is a shot the player never has to answer.
   */
  fireWhileFleeing: false,
} as const;

/**
 * SUPPORT_SHAMAN aura pulse.
 *
 * The heal is resolved through the crowd grid, so its cost is bounded by
 * cell occupancy and not by pack size — the same reason aggro diffusion uses
 * `collectNeighbours` rather than a loop over the mob table.
 */
export const FRONTIER_PACK_SUPPORT = {
  /** Seconds between pulses. */
  pulseIntervalSeconds: 5.0,
  /** Pulse radius in meters. Reaches the shaman's immediate neighbours. */
  pulseRadius: 7.0,
  /** HP restored per pulse, before the target's own level scaling. */
  pulseHeal: 14,
  /**
   * Ceiling on targets per pulse. A 50-mob pack in one 2 m cell would otherwise
   * hand the grid a 50-entry write per pulse per shaman; 12 is enough to cover
   * a realistic cluster and keeps the scratch buffer fixed.
   */
  maxTargets: 12,
  /**
   * Never heal past this fraction of max health. A shaman that fully restores a
   * tank between the tank's second and third shot has removed the reason to
   * engage the tank at all.
   */
  maxHealFraction: 0.65,
  /**
   * The shaman only pulses once it is actually engaged. An idle coven healing
   * itself to full is invisible bookkeeping that only ever punishes the player
   * for winning slowly.
   */
  requiresAggro: true,
} as const;

/**
 * The SWARMER's ability payload, split across the three layers that each own
 * one part of the cast.
 *
 * WHY THE WIND-UP LIVES HERE AND NOT IN `AbilityTemplate`
 * ------------------------------------------------------
 * The GAS ability fires on exactly one frame: the impact. It is the payload,
 * not the performance. Its wind-up is a visible, frame-accurate telegraph that
 * the player must be able to read and answer, and the only system that ticks
 * at 60 Hz in the right place to run one is `DummyEnemySystem` — the same place
 * the melee wind-up already lives.
 *
 * A `castTime` field on the template would therefore create a SECOND cast
 * timer: GAS would wait out its own, and the dummy system would wait out the
 * frontier one, and the two would be one slow drift apart within a few
 * refactors. There is deliberately no such field. The duration is here, and the
 * ability is cast with `castTime: 0` because there is no such concept.
 */
export const FRONTIER_PACK_ABILITY = {
  /**
   * GAS ability id fired on the impact frame. Resolved through `DataRegistry`,
   * so the delivery, the damage and the `status_chilled` payload are the same
   * data the player's own lance uses.
   */
  abilityId: 'ability_husk_frost_lance',

  /**
   * Cooldown for the PACK-side reservation timer, in seconds.
   *
   * MUST equal `ABILITIES.ability_husk_frost_lance.cooldown` (6 s). The two
   * timers have different jobs and a wrong ordering between them is invisible
   * in a unit test: GAS owns whether the impact is allowed, the pack owns how
   * often a mob may begin winding up. Pack faster than GAS and a mob telegraphs
   * a cast that is then silently refused at the end — a wind-up with nothing
   * after it. GAS faster than pack and the ability simply fires less often than
   * authored, which nobody would notice as a bug.
   */
  castCooldownSeconds: 6,

  /**
   * Wind-up seconds. Deliberately LONGER than the melee swing's 0.42 s.
   *
   * A projectile commits the mob to a fixed aim point, so the telegraph has to
   * survive the time it takes a player to read it, decide, and sidestep. The
   * melee swing is allowed to be short because its cone is wide and its origin
   * is the mob itself; a wind-up you cannot react to is a delivery delay
   * wearing a costume.
   */
  windUpSeconds: 0.55,

  /**
   * Post-impact lockout, in seconds. Long enough to read as "it just fired and
   * cannot fire again", short enough that a mob which whiffed does not stand
   * helplessly in front of a player it is allowed to keep fighting.
   */
  recoverySeconds: 0.4,

  /**
   * Minimum player distance for the cast, in meters. Below this the mob has no
   * room to wind up, and a husk at 1.5 m has a melee swing for exactly this
   * reason.
   */
  minRange: 3.5,

  /**
   * Maximum player distance, in meters.
   *
   * Bounds to 20 m so the shard can always complete its flight inside
   * `AbilitySystem`'s anti-sniping travel cap. A mob casting from beyond the cap
   * would produce a projectile that expires in mid-air, which is the same
   * "wind-up with nothing at the end" failure as a refused cast.
   */
  maxRange: 18,

  /**
   * Height above the MOB'S OWN GROUND LINE the shard is aimed at, in meters.
   *
   * Relative, not absolute, for the same reason `resolveRangedFire` is: a spitter
   * on a slope must aim at the player's chest, not at the hillside.
   */
  aimChestMeters: 1.1,

  /**
   * When true, a mob whose cast is interrupted goes straight back to the
   * cooldown rather than casting immediately when the CC wears off. Without it,
   * a player who lands a stun has paid for a free cast the moment it expires.
   */
  cooldownOnInterrupt: true,
} as const;

// ─────────────────────────────────────────────────────────────────────────────
// 4. JOB SYSTEM
// ─────────────────────────────────────────────────────────────────────────────

// `FrontierJobId` and `FRONTIER_JOB_IDS` are DECLARED IN SHARED CONTRACTS and re-exported
// below, not declared here. The server owns characters and has to validate this field, and a
// second copy of the member list would be a second answer to "what is a real job". The TABLE
// below stays here — labels, factions, tags — typed against the shared union, so adding a job
// to the union without adding it here is a compile error rather than a disagreement discovered
// in play. See `packages/shared-contracts/src/gameplay/character-identity.ts`.

export const FRONTIER_JOB_COOLDOWN_SECONDS = 300;
/** Bounty paid to a Hunter for eliminating a Thief. */
export const FRONTIER_BOUNTY_GOLD = 250;

/** Contraband a Thief can loot from wilderness caches. */
export const FRONTIER_SMUGGLE_CACHE_GOLD = 120;

/**
 * Infamy added to a Thief for killing a non-bandit target (a guard, an NPC, or
 * another non-Thief player). Milestone 3.
 */
export const FRONTIER_INFAMY_PER_KILL = 150;

/**
 * Range within which a Hunter's tracker points at the most wanted Thief.
 * Beyond this the tracker shows nothing, so a Hunter still has to travel.
 */
export const FRONTIER_TRACKER_RANGE_METERS = 150;

/**
 * Infamy above which the thief is publicly Wanted and eligible for bounty
 * payout. Below the threshold the tag is not applied, so a fresh Thief is not
 * hunted before they have actually done anything.
 */
export const FRONTIER_WANTED_THRESHOLD = 300;

export interface FrontierJobDefinition {
  readonly id: FrontierJobId;
  readonly label: string;
  readonly faction: string;
  /** Ability condition tag applied when the job is sworn. */
  readonly tag: string;
  /** Pseudonym prefix, e.g. `Outlaw_#82`. */
  readonly pseudonymPrefix: string;
  /** The opposing job, or null for neutral. */
  readonly opposedBy: FrontierJobId | null;
  /** The cloak item that confers this job. */
  readonly cloakItemId: string;
  /** Only these zones allow swearing the oath / removing the cloak. */
  readonly swearsAt: readonly string[];
}

export const FRONTIER_JOBS: Readonly<Record<FrontierJobId, FrontierJobDefinition>> = {
  neutral: {
    id: 'neutral',
    label: 'Unsworn',
    faction: 'Free Citizen',
    tag: 'Job.Neutral',
    pseudonymPrefix: 'Wanderer',
    opposedBy: null,
    cloakItemId: '',
    swearsAt: FRONTIER_SAFE_ZONES.map((zone) => zone.id),
  },
  hunter: {
    id: 'hunter',
    label: 'Hunter',
    faction: 'Silverguard Guild',
    tag: 'Job.Hunter',
    pseudonymPrefix: 'Hunter',
    opposedBy: 'thief',
    cloakItemId: 'longsword',
    swearsAt: ['willowmere'],
  },
  thief: {
    id: 'thief',
    label: 'Thief',
    faction: 'Shadow Syndicate',
    tag: 'Job.Thief',
    pseudonymPrefix: 'Outlaw',
    opposedBy: 'hunter',
    cloakItemId: 'poisonBlowgun',
    swearsAt: ['crownspire'],
  },
};

/**
 * Every job id, for iteration without allocating.
 *
 * The LIST lives in shared contracts now, next to the union — see the header of this file's
 * job section. What this re-export exists for is the twenty-odd importers of `FRONTIER_JOB_IDS`
 * that were written before the move; they must keep working, and a re-export is what makes that
 * a non-event rather than a twenty-file diff.
 */
export { FRONTIER_JOB_IDS };

/**
 * Disguise: while a cloak is worn the *display* name is the pseudonym, but
 * the *true* job is what drives aggro and bounty. Keeping both is the whole
 * point of the Silkroad mechanic — the target list is authoritative, the
 * nameplate is not.
 */
export interface FrontierJobState {
  readonly jobId: FrontierJobId;
  /** The job the player actually belongs to, even while disguised. */
  readonly trueJobId: FrontierJobId;
  /** Pseudonym shown instead of the account name, e.g. `Outlaw_#82`. */
  readonly pseudonym: string;
  /** True while the cloak of `disguisedAs` is worn. */
  readonly disguised: boolean;
  readonly disguisedAs: FrontierJobId | null;
  /**
   * Seconds remaining on the cloak-removal lockout. 0 = may remove now.
   *
   * Mutable: `removeCloak` stamps the lockout onto the freshly built state.
   * It was `readonly`, which made that assignment illegal.
   */
  cloakCooldownRemaining: number;
  /**
   * Total bounty gold this player has collected. Mutable, and written directly
   * by `claimBounty` — a cast was previously needed to punch through the
   * `readonly`, which hid the mutation from every reader of this type.
   */
  bountyGold: number;
  /**
   * Milestone 3. Accumulates when a Thief kills a non-bandit target. At
   * `FRONTIER_WANTED_THRESHOLD` the player becomes `State.Wanted` and a
   * Hunter's tracker locks on.
   */
  readonly infamy: number;
  /** True once infamy has crossed the wanted threshold. */
  readonly wanted: boolean;
}

export function createInitialJobState(): FrontierJobState {
  return {
    jobId: 'neutral',
    trueJobId: 'neutral',
    pseudonym: '',
    disguised: false,
    disguisedAs: null,
    cloakCooldownRemaining: 0,
    bountyGold: 0,
    infamy: 0,
    wanted: false,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. CHARACTER CREATION
// ─────────────────────────────────────────────────────────────────────────────

// The archetype table, the allocation model, the derivation coefficients and
// the stat maths now live in `packages/shared-contracts/src/gameplay/
// frontier-archetypes.ts`, re-exported here.
//
// The reason is authority, not tidiness. This file is CLIENT-ONLY, so while the
// table lived here the server could not see which archetype a player had chosen
// nor how they had spent their attribute points — it had to derive the same
// stats from a DIFFERENT table (`TropicalHorrorArchetypes`) and simply assume
// the client agreed. Two sources of truth for a character's capabilities is
// exactly the failure this project keeps meeting: one side computes, the other
// side assumes, and nothing notices until the numbers disagree in front of a
// player.
//
// `EquipSlot` (the client's `'Primary' | 'Secondary' | 'Spellbook' | 'None'`)
// is NOT re-exported under that name. The shared table declares its own
// `FrontierEquipSlot` union with identical members, because shared-contracts
// cannot import a client type; the two are structurally interchangeable, so the
// client's own `EquipSlot` still assigns into `startItems[].equipSlot` with no
// cast. Use `FrontierEquipSlot` from the shared module when a type annotation is
// needed.
//
// The import below is what keeps the REMAINDER of this file compiling: a bare
// `export { X } from '...'` re-exports a name but does NOT create a local
// binding for it, so `ICharacterProfile`, `createDefaultCharacterProfile` and
// `isCharacterProfile` would have no `FrontierArchetypeId`,
// `FrontierAttributeAllocation` or `FRONTIER_ARCHETYPES` to refer to. Import
// them for local use AND re-export them for existing importers.
import {
  CHARACTER_GENDERS,
  FRONTIER_JOB_IDS,
  sanitizeCharacterGender,
  sanitizeRaceId,
  sanitizeVocationId,
  FRONTIER_ARCHETYPES,
  type CharacterGender,
  type FrontierArchetypeId,
  type FrontierAttributeAllocation,
  type FrontierJobId,
  type RaceId,
  type VocationId,
} from '@shared/contracts';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

export {
  FRONTIER_ARCHETYPES,
  FRONTIER_ARCHETYPE_IDS,
  FRONTIER_ATTRIBUTE_POINTS,
  // THE BRIDGE BETWEEN THE TWO CLASS SYSTEMS, re-exported here so every client
  // reader of the character contract reads it from ONE module.
  //
  // There are two class id families: `FrontierArchetypeId` is the CLASS (the
  // sheet, the derived stats, the starting kit, what the server validates) and
  // `TropicalHorrorArchetypeId` is the PRESENTATION (the appearance, the HUD
  // theme, the damage flash). The conversion lives in shared-contracts, once,
  // in both directions, and it returns null for an id it does not know - a class
  // the game cannot name must not silently become a DIFFERENT class.
  //
  // It is re-exported rather than imported from `@shared/contracts` at each call
  // site so that "which module owns the class mapping" has one answer, the same
  // way `FRONTIER_PROFILE_STORAGE_KEY` has one.
  FRONTIER_ARCHETYPE_FOR_TROPICAL,
  TROPICAL_ARCHETYPE_FOR_FRONTIER,
  deriveFrontierStats,
  // The level-scaled attribute budget and its balance. ONE module owns the
  // formula (shared-contracts); every reader — the server spend route, this
  // sheet's re-exports, the stats screen — imports it from here, and no client
  // code re-derives "how many points do I have" a second way.
  attributeBudgetForLevel,
  attributePointsUnspent,
  FRONTIER_ATTRIBUTE_POINTS_PER_LEVEL,
  frontierArchetypeForTropical,
  getRemainingAttributePoints,
  sanitizeFrontierAllocation,
  sanitizeFrontierArchetypeId,
  resolveAuthoritativeCharacter,
  tropicalArchetypeForFrontier,
  type FrontierArchetypeDefinition,
  type FrontierArchetypeDerivation,
  type FrontierArchetypeId,
  type FrontierArchetypeVitals,
  type FrontierAttributeAllocation,
  type FrontierEquipSlot,
  type FrontierStartItem,
} from '@shared/contracts';

export type { FrontierJobId } from '@shared/contracts';

export {
  CHARACTER_GENDERS,
  sanitizeCharacterGender,
  type CharacterGender,
  // Race + vocation (pillars 1 and 3), re-exported the same way so the
  // creation screen and every reader resolve them from this one module.
  RACE_IDS,
  RACE_PROFILES,
  raceGenderFor,
  sanitizeRaceId,
  type RaceId,
  type RaceProfile,
  VOCATION_IDS,
  VOCATION_PROFILES,
  sanitizeVocationId,
  type VocationId,
  type VocationProfile,
} from '@shared/contracts';

/**
 * The display label for each gender.
 *
 * `Readonly<Record<CharacterGender, string>>` is the enforcement, not decoration: adding a
 * member to the shared union without giving it a label here is a compile error at this line,
 * which is the check that keeps the union and its labels from drifting. The server does not
 * need this — it stores the id, not the word — so it stays on this side.
 */
export const CHARACTER_GENDER_LABELS: Readonly<Record<CharacterGender, string>> = {
  masculine: 'Masculine',
  feminine: 'Feminine',
  neutral: 'Neutral',
  undead: 'Undead',
};

/**
 * The silhouette a gender puts on the avatar.
 *
 * Proportion only, and read straight out of the numbers `AvatarBuilder` already accepts
 * (`scaleX`/`scaleY` within `AVATAR_SCALE_XZ_MAX`/`AVATAR_SCALE_Y_MAX`, both already on
 * the server's `sanitizePlayerAppearancePayload` allow-list). Nothing new is invented and
 * nothing has to be drawn: the same three body boxes every avatar already uses, at
 * different proportions. A gender that could not be seen would not be a choice.
 */
export const CHARACTER_GENDER_SILHOUETTE: Readonly<Record<CharacterGender, { scaleX: number; scaleY: number }>> = {
  masculine: { scaleX: 1.07, scaleY: 1.02 },
  feminine: { scaleX: 0.93, scaleY: 0.97 },
  neutral: { scaleX: 1, scaleY: 1 },
  undead: { scaleX: 0.9, scaleY: 0.95 },
};

/**
 * Archetype silhouettes (M7: player silhouettes).
 *
 * Proportion is the gender's job; these are the *frontal* tells that make a
 * class readable at a glance:
 *
 *  - vanguard   → rogue bandana (face cover, low on the brow)
 *  - ranger     → dreadlock-iroke (tall, narrow crest on the crown)
 *  - arcanist   → mage long-hair (shoulder-length, flows behind the head)
 *  - graveborn  → bone circlet (dark, simple, sits low on the brow)
 *
 * Each entry names the head slot the appearance system consumes. A `.glb` or
 * procedural mesh dropped at `public/assets/models/<key>.glb` upgrades every
 * caller at once, exactly like `assetKey` resolution on prefabs.
 */
export const CHARACTER_ARCHETYPE_SILHOUETTE: Readonly<Record<FrontierArchetypeId, { headwear?: string; face?: string; hair?: string }>> = {
  vanguard: { face: 'model_head_rogue_bandana' },
  ranger: { headwear: 'model_head_ranger_dreadlock_iroke' },
  arcanist: { hair: 'model_head_mage_long_hair' },
  graveborn: { headwear: 'model_head_bone_circlet' },
};

/**
 * The minimal slice of the state store this needs — the two accessors, not the manager.
 *
 * Deliberately narrow so this stays a pure function of (store, profile) and can be tested
 * without an engine. It also keeps `2-systems` free of a dependency on the store's type,
 * which belongs to a layer above.
 */
export interface CharacterAppearanceSink {
  get(path: string): unknown;
  set(path: string, value: unknown): boolean | void;
}

/**
 * The appearance state paths a character's body lives in.
 *
 * NAMED HERE so the menu and the frontier gate cannot disagree about where. They used to
 * each hold their own string literals, and the gate then full-replaced what the menu had
 * merged — so the gender a player picked was silently erased on the way into the world.
 * Two callers, one constant, is the only arrangement that survives a path rename.
 */
export const CHARACTER_APPEARANCE_PATHS: readonly string[] = [
  'lobby.localPlayer.appearance',
  'player.local.appearance',
];

/**
 * The appearance state paths an archetype silhouette writes.
 *
 * Kept beside `CHARACTER_APPEARANCE_PATHS` so both silhouettes (gender +
 * archetype) can merge onto the same sinks without colliding on a key.
 */
export const CHARACTER_ARCHETYPE_APPEARANCE_PATHS: readonly string[] = CHARACTER_APPEARANCE_PATHS;

/**
 * Write an archetype's silhouette onto the appearance paths, MERGING.
 *
 * One function, both callers (character menu + frontier gate), same merge rule
 * as `applyCharacterSilhouette`: spread over whatever is already there, never
 * wipe. The archetype silhouette adds the class tell on top of the gender
 * proportions, so a vanguard with a feminine body still reads as vanguard.
 */
export function applyCharacterArchetypeSilhouette(
  sink: CharacterAppearanceSink,
  profile: Pick<ICharacterProfile, 'archetypeId'>,
  paths: readonly string[] = CHARACTER_ARCHETYPE_APPEARANCE_PATHS,
): void {
  const silhouette = CHARACTER_ARCHETYPE_SILHOUETTE[profile.archetypeId];
  if (!silhouette) return;
  for (const path of paths) {
    const current = sink.get(path);
    const base = typeof current === 'object' && current !== null && !Array.isArray(current)
      ? current as Record<string, unknown>
      : {};
    sink.set(path, { ...base, ...silhouette });
  }
}

/**
 * Write a character's silhouette onto the appearance paths, MERGING.
 *
 * ONE FUNCTION, BOTH CALLERS. The menu applies it so the character screen shows the body
 * the player just chose, and the frontier gate applies it after it writes the archetype's
 * own appearance, because the archetype replace would otherwise wipe it. Both read the
 * same profile and run the same merge, so they cannot produce different bodies — which is
 * the failure mode of having two writers that each know half the answer.
 *
 * Merge, not replace: these paths carry the player's own colours and model variant, and a
 * gender is a proportion on top of them. `scaleZ` is left alone on purpose — a gender does
 * not change depth, and the archetype's own depth is meaningful.
 */
export function applyCharacterSilhouette(
  sink: CharacterAppearanceSink,
  profile: Pick<ICharacterProfile, 'gender'>,
  paths: readonly string[] = CHARACTER_APPEARANCE_PATHS,
): void {
  const silhouette = CHARACTER_GENDER_SILHOUETTE[profile.gender];
  for (const path of paths) {
    const current = sink.get(path);
    // A spread of a value read from a shared store: the check is what keeps a
    // non-object (a stale number, a null from a half-initialised store) from becoming
    // `{...42}` and writing a nonsense appearance that nothing will complain about.
    const base = typeof current === 'object' && current !== null && !Array.isArray(current)
      ? current as Record<string, unknown>
      : {};
    sink.set(path, { ...base, scaleX: silhouette.scaleX, scaleY: silhouette.scaleY, gender: profile.gender });
  }
}

/** The persisted character sheet. This is the localStorage payload. */
export interface ICharacterProfile {
  readonly version: 2;
  readonly name: string;
  readonly archetypeId: FrontierArchetypeId;
  /** Base allocation + the player's 15 free points. */
  readonly allocation: Readonly<FrontierAttributeAllocation>;
  /** Permadeath savegame flag. */
  readonly hardcore: boolean;
  readonly jobId: FrontierJobId;
  readonly gender: CharacterGender;
  /**
   * OPTIONAL here, unlike the server record: this shape is also a
   * localStorage payload other code constructs literally (tests, defaults),
   * and making the fields required would break every one of those for a
   * cosmetic pillar. The three readers that matter — `readCurrentProfile`,
   * `migrateV1Profile`, `mapServerCharacterEntry` — ALWAYS populate them
   * (sanitizer defaults for absent values), and the server record they mirror
   * is the canonical one. A profile built by hand without them reads as the
   * defaults at the join-staging boundary, which is the migration rule.
   */
  readonly raceId?: RaceId;
  readonly vocationId?: VocationId;
  /** Epoch millis, from the engine time shim — never `Date.now()`. */
  readonly createdAtMs: number;
  /** Engine session id that authored the sheet, for diagnostics. */
  readonly sessionId: string;
}

/**
 * v2. The version suffix is part of the KEY as well, so a v1 sheet is not silently read
 * as a v2 one: a different key means a v1 player's save is simply not found, and they
 * are offered creation again rather than being handed a half-understood profile.
 */
export const FRONTIER_PROFILE_STORAGE_KEY = 'aurelia.frontier.characterProfile.v2';

/** The pre-gender key. Read once, for migration; never written. */
export const FRONTIER_PROFILE_STORAGE_KEY_V1 = 'aurelia.frontier.characterProfile.v1';

const FRONTIER_SELECTED_CHARACTER_KEY = 'frontier.selectedCharacterId';

/**
 * A server-held character as the selection UI sees it: the sheet plus the id that names it
 * and the lock that freezes it. `locked` is `playedAt !== null` — a played character cannot
 * be edited or deleted, only played again.
 *
 * Progression travels with it (level/exp/credits/ranks) so the skill panel needs no second
 * fetch: one GET answers "who am I, how far, what can I spend".
 */
export interface ServerCharacterEntry {
  readonly characterId: string;
  readonly profile: ICharacterProfile;
  readonly locked: boolean;
  readonly level: number;
  readonly exp: number;
  readonly skillCredits: number;
  readonly skills: Record<string, number>;
}

/**
 * Map one raw server character record into an entry, or null when it names
 * nothing real.
 *
 * Why this lives HERE instead of staying a private helper of whichever panel
 * needed it: it is the answer to "how do I read the roster bytes", a mapping
 * that more than one UI now consumes (`SkillPanel` and the character stats
 * screen). A second copy of an untrusted-input parser in a second file is the
 * two-builders-of-one-mapping shape — the panels would drift on exactly the
 * fields the server later adds, and the newer panel would be the one reading
 * nulls. Result of a duplicated mapping ownership, seen before.
 */
export function mapServerCharacterEntry(raw: unknown): ServerCharacterEntry | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.characterId !== 'string' || rec.characterId.length === 0) return null;
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0);
  const allocation = (rec.allocation ?? {}) as Record<string, unknown>;
  const skills: Record<string, number> = {};
  const rawSkills = rec.skills;
  if (typeof rawSkills === 'object' && rawSkills !== null && !Array.isArray(rawSkills)) {
    for (const [nodeId, ranks] of Object.entries(rawSkills as Record<string, unknown>)) {
      if (typeof ranks === 'number' && Number.isFinite(ranks) && ranks > 0) {
        skills[nodeId] = Math.floor(ranks);
      }
    }
  }
  return {
    characterId: rec.characterId,
    profile: {
      version: 2 as const,
      name: typeof rec.name === 'string' ? rec.name : 'Wayfarer',
      archetypeId: rec.archetypeId as ServerCharacterEntry['profile']['archetypeId'],
      allocation: {
        strength: num(allocation['strength']),
        dexterity: num(allocation['dexterity']),
        vitality: num(allocation['vitality']),
        energy: num(allocation['energy']),
      },
      hardcore: rec.hardcore === true,
      jobId: (typeof rec.jobId === 'string' ? rec.jobId : 'neutral') as ServerCharacterEntry['profile']['jobId'],
      gender: (typeof rec.gender === 'string' ? rec.gender : 'neutral') as ServerCharacterEntry['profile']['gender'],
      raceId: sanitizeRaceId(rec.raceId),
      vocationId: sanitizeVocationId(rec.vocationId),
      createdAtMs: typeof rec.createdAt === 'number' ? rec.createdAt : Date.now(),
      sessionId: 'character_entry_fetch',
    },
    locked: typeof rec.playedAt === 'number',
    level: num(rec.level) >= 1 ? num(rec.level) : 1,
    exp: num(rec.exp),
    skillCredits: num(rec.skillCredits),
    skills,
  };
}

/** Which server character the screen selected, or null for "new / local-only". */
export function loadSelectedCharacterId(): string | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(FRONTIER_SELECTED_CHARACTER_KEY);
    return typeof raw === 'string' && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

/** Persist the selection. Null clears it (fresh sheet — the next POST creates). */
export function saveSelectedCharacterId(characterId: string | null): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (characterId) {
      window.localStorage.setItem(FRONTIER_SELECTED_CHARACTER_KEY, characterId);
    } else {
      window.localStorage.removeItem(FRONTIER_SELECTED_CHARACTER_KEY);
    }
  } catch (error) {
    getEngineLogger().warn('Character', 'Could not persist the selected character.', error);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. PROFILE DEFAULTS
// ─────────────────────────────────────────────────────────────────────────────
//
// The DERIVATION moved out with the archetype table. It lives in
// `@shared/contracts` now, so the creation screen's live preview, the client's
// spawn loadout and the server's authority check all read the same
// coefficients. What stays here is the localStorage payload shape and its
// validation — a savegame format is not a wire contract, and `ICharacterProfile`
// depends on `FrontierJobId` from the job system above.

/** A fresh, valid profile for the given archetype. */
export function createDefaultCharacterProfile(
  archetypeId: FrontierArchetypeId,
  hardcore: boolean,
  createdAtMs: number,
  sessionId: string,
  gender: CharacterGender = 'neutral',
  raceId: RaceId = 'human_male',
  vocationId: VocationId = 'vagabond',
): ICharacterProfile {
  const archetype = FRONTIER_ARCHETYPES[archetypeId];
  return {
    version: 2,
    name: archetype.label,
    archetypeId,
    allocation: { ...archetype.baseAllocation },
    hardcore,
    jobId: 'neutral',
    gender: sanitizeCharacterGender(gender),
    raceId: sanitizeRaceId(raceId),
    vocationId: sanitizeVocationId(vocationId),
    createdAtMs,
    sessionId,
  };
}

/**
 * Read an untrusted payload — a localStorage blob, a hand-edited save, a value from a
 * future version — and return a valid current profile, or null.
 *
 * This is the ONLY entry point for anything read back from storage. A type guard cannot
 * do this job: it answers "is this valid?", and the interesting question for a v1 blob is
 * "what does this become?". There is deliberately no strict `isCharacterProfile` beside
 * it — one function with one job, rather than a predicate that rejects v1 blobs and a
 * reader that migrates them, and a caller picking the wrong one and losing a character.
 */
export function readStoredCharacterProfile(value: unknown): ICharacterProfile | null {
  const current = readCurrentProfile(value);
  if (current !== null) return current;
  return migrateV1Profile(value);
}

function readCurrentProfile(value: unknown): ICharacterProfile | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (raw.version !== 2) return null;
  if (!hasValidCore(raw)) return null;
  return {
    version: 2,
    name: raw.name as string,
    archetypeId: raw.archetypeId as FrontierArchetypeId,
    // COPIED, not carried across by reference. `Readonly<T>` is a compile-time fiction
    // and one cast away from nothing, so a profile that holds the caller's object lets a
    // caller's later edit reach through the "read-only" field. Cheap to be sure of.
    allocation: copyAllocation(raw.allocation),
    hardcore: raw.hardcore as boolean,
    jobId: raw.jobId as FrontierJobId,
    gender: sanitizeCharacterGender(raw.gender),
    raceId: sanitizeRaceId(raw.raceId),
    vocationId: sanitizeVocationId(raw.vocationId),
    createdAtMs: raw.createdAtMs as number,
    sessionId: raw.sessionId as string,
  };
}

/**
 * v1 → v2: the one field that changed gets the one value that is a no-op.
 *
 * Everything else is carried across untouched, because everything else is still exactly
 * as valid as it was. Refusing to migrate would cost the player their name, their class
 * and their fifteen spent points over a field they never had.
 */
function migrateV1Profile(value: unknown): ICharacterProfile | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (raw.version !== 1) return null;
  if (!hasValidCore(raw)) return null;
  return {
    version: 2,
    name: raw.name as string,
    archetypeId: raw.archetypeId as FrontierArchetypeId,
    allocation: copyAllocation(raw.allocation),
    hardcore: raw.hardcore as boolean,
    jobId: raw.jobId as FrontierJobId,
    gender: 'neutral',
    raceId: sanitizeRaceId(raw.raceId),
    vocationId: sanitizeVocationId(raw.vocationId),
    createdAtMs: raw.createdAtMs as number,
    sessionId: raw.sessionId as string,
  };
}

/**
 * A fresh four-key copy of an already-validated allocation.
 *
 * Only ever called after `hasValidCore`, so the cast is safe — the keys are known present
 * and known finite. Rebuilding the object rather than spreading it is what makes the result
 * exactly four keys even if the source carried extras, so a hand-edited sheet cannot smuggle
 * a `maxHealth` into a profile that is supposed to hold point totals and nothing else.
 */
function copyAllocation(value: unknown): Readonly<FrontierAttributeAllocation> {
  const raw = value as Record<string, number>;
  return {
    strength: raw.strength,
    dexterity: raw.dexterity,
    vitality: raw.vitality,
    energy: raw.energy,
  };
}

/** Every field both versions agree on. Split out so the two readers cannot drift. */
function hasValidCore(raw: Record<string, unknown>): boolean {
  if (typeof raw.name !== 'string' || raw.name.length === 0 || raw.name.length > 24) return false;
  if (typeof raw.archetypeId !== 'string') return false;
  if (!(raw.archetypeId in FRONTIER_ARCHETYPES)) return false;
  if (typeof raw.hardcore !== 'boolean') return false;
  if (typeof raw.jobId !== 'string' || !(raw.jobId in FRONTIER_JOBS)) return false;
  const createdAtMs = raw.createdAtMs;
  if (typeof createdAtMs !== 'number' || !Number.isFinite(createdAtMs)) return false;
  const sessionId = raw.sessionId;
  if (typeof sessionId !== 'string' || sessionId.length === 0) return false;
  const allocation = raw.allocation as Record<string, unknown> | undefined;
  if (typeof allocation !== 'object' || allocation === null) return false;
  for (const key of ['strength', 'dexterity', 'vitality', 'energy'] as const) {
    const points = allocation[key];
    if (typeof points !== 'number' || !Number.isFinite(points) || points < 0) return false;
  }
  return true;
}
