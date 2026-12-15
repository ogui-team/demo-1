/**
 * 2-systems/minigames/ENGINE_FEATURES.ts
 *
 * SINGLE SOURCE OF TRUTH for "which engine feature does each of the 52 games
 * demonstrate".
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The catalogue's whole purpose is that finishing the games finishes the
 * engine: each game is a proving ground for exactly one module, so a complete
 * catalogue means a complete feature set. That claim is only enforceable if
 * the game → feature mapping lives in ONE place. Two owners of that mapping
 * (a manifest field here, a table in a doc there) is the exact defect this
 * repository keeps paying for — see AGENTS.md §3 "two builders of one mapping".
 *
 * WHAT IS *NOT* IN HERE: WIRED-NESS
 * ----------------------------------
 * This registry declares INTENT (which module, which wave). Whether a game
 * actually imports that module is computed by STATIC SCAN in
 * `test/client/minigames/EngineFeatureCoverage.test.ts` — never asserted here.
 * A `wired: true` flag maintained by hand would be a second owner of the same
 * fact and would drift the moment someone adds an import and forgets the flag.
 * The test compares its scan against a single explicit threshold
 * (`EXPECTED_WIRED` in the test), so both directions of drift fail.
 *
 * WAVE 1 — the module already exists in the engine; the game only has to be
 *          wired to it. No new engine code, or very little.
 * WAVE 2 — the module does not exist yet; the game is the acceptance test for
 *          building it.
 *
 * Layer rule: `2-systems/minigames` may only import 0-foundation, 1-kernel and
 * 2-systems (npm run validate:architecture). Every path below is therefore
 * inside those three — deliberately NOT `4-runtime`, which is where e.g. the
 * instancing coordinator and the game-loop time scale live. Where the engine's
 * existing copy sits in a layer we cannot import, the wave-2 target is a new
 * module in a layer we can.
 */

import { engineFeatureId, type EngineFeatureId } from './types';

export interface EngineFeatureSpec {
  /** The feature id the catalogue entry declares. */
  readonly id: EngineFeatureId;
  /**
   * Import specifier the declaring game must use once the feature is wired.
   * `@engine/...` form so the coverage test can compare it against the game
   * file's real imports without depending on relative depth.
   */
  readonly module: string;
  /** 1 = module exists today, 2 = module has to be built. */
  readonly wave: 1 | 2;
  /** One-line feature description used by reports and the in-game minigame card. */
  readonly summary: string;
}

function spec(
  id: string,
  module: string,
  wave: 1 | 2,
  summary: string,
): EngineFeatureSpec {
  return { id: engineFeatureId(id), module, wave, summary };
}

/**
 * All 52, keyed by feature id. Keys are derived from the values so the map and
 * the specs can never disagree about an id.
 */
const SPECS: readonly EngineFeatureSpec[] = [
  // ── Q1 — The Arcade Classics ──────────────────────────────────────────────
  spec('vfx-particle-burst', '@engine/2-systems/gameplay/systems/rendering/VFXMaker', 1,
    'Fire cone emits pooled particles instead of per-call geometry.'),
  spec('projectile-lifetime-pool', '@engine/1-kernel/core/ObjectPool', 1,
    'Shots come from an ObjectPool with a lifetime cull — no new Mesh, Geometry or Material per shot.'),
  spec('dynamic-point-light-pool', '@engine/2-systems/render/AccentLightPool', 1,
    'The revealing sphere is a pooled point light, not an emissive fake.'),
  spec('spatial-hash-nearest', '@engine/2-systems/gameplay/systems/world/SpatialHashGrid', 1,
    'Lock-on queries a spatial hash instead of scanning every enemy.'),
  spec('spring-scale-feedback', '@engine/2-systems/gameplay/systems/feel/SpringDamper', 1,
    'Blob growth and absorb feedback settle through a spring, not a lerp.'),
  spec('hitstop-impact', '@engine/1-kernel/core/kernel/HitstopStorage', 1,
    'A landed sword hit freezes attacker and victim for a few ticks.'),
  spec('raycast-node-picking', '@engine/2-systems/gameplay/systems/interaction/RaycastInteraction', 1,
    'Clicking a node is a real raycast pick — the game is a stub until this is wired.'),
  spec('proximity-lock-on', '@engine/2-systems/gameplay/systems/targeting/LockOnSelector', 2,
    'Scope locks the nearest planet inside a cone instead of any box overlap.'),
  spec('ballistic-projectile-arc', '@engine/2-systems/gameplay/systems/physics/BallisticArc', 2,
    'The tossed pasta follows integrated gravity, not a hand-written sine curve.'),
  spec('gravity-thrust-integration', '@engine/2-systems/gameplay/systems/physics/PhysicsSystem', 1,
    'Lander gravity and thrust go through the shared physics step.'),
  spec('area-of-effect-blast', '@engine/2-systems/gameplay/systems/gas/AbilitySystem', 1,
    'Bomb blast is an AoE zone from the ability system, not a manual box test.'),
  spec('camera-trauma-shake', '@engine/2-systems/gameplay/systems/feel/TraumaShake', 1,
    'Boost and ring passes push camera trauma instead of hand-rolled offsets.'),
  spec('ai-wander-pursuit', '@engine/2-systems/gameplay/systems/ai/EnemyAI', 1,
    'Ghosts use the engine wander/pursuit behaviours rather than coupled sines.'),

  // ── Q2 — The Action Scrollers ─────────────────────────────────────────────
  spec('trigger-zone-volume', '@engine/2-systems/gameplay/systems/world/BlockoutTriggerRuntimeSystem', 1,
    'Score zones are trigger volumes with enter/exit, not per-frame box tests.'),
  spec('run-death-state', '@engine/2-systems/gameplay/systems/state/RunState', 2,
    'Dodge oncoming sharks with arrows/WASD; a hit ends the run through RunState.'),
  spec('contact-hit-flash', '@engine/2-systems/gameplay/systems/feel/HitFlash', 1,
    'Touching a monster flashes the hit through the feel layer.'),
  spec('axis-locked-catch', '@engine/2-systems/gameplay/systems/controls/AxisLock', 2,
    'Tray movement is one axis of intent, with the second axis scripted.'),
  spec('moving-platform-carry', '@engine/2-systems/gameplay/systems/physics/MovingPlatform', 2,
    'The shaking platform carries the player — today the player can never fall off.'),
  spec('grid-segment-follow', '@engine/2-systems/gameplay/systems/grid/GridChain', 2,
    'Snake body is a reusable segment chain with a fixed step, not per-eat meshes.'),
  spec('inertial-drift-momentum', '@engine/2-systems/gameplay/systems/physics/InertialDrift', 2,
    'Release the controls to coast; steer the other way to brake the ship.'),
  spec('persistent-grid-state', '@engine/2-systems/gameplay/systems/grid/GridStateStore', 2,
    'Painted tiles live in a grid store with dirty flags, not userData on meshes.'),
  spec('cellular-automaton-spread', '@engine/2-systems/gameplay/systems/simulation/CellularAutomaton', 2,
    'Fire spread is a seeded CA step, so replays see the same burn.'),
  spec('buoyancy-rise', '@engine/2-systems/gameplay/systems/physics/Buoyancy', 2,
    'Bubbles rise under buoyancy — also fixes a game whose pop test kills every bubble on spawn.'),
  spec('fluid-drag', '@engine/2-systems/gameplay/systems/physics/FluidDrag', 2,
    'Sub movement is drag-limited rather than a fixed speed.'),
  spec('destructible-block-terrain', '@engine/2-systems/gameplay/systems/terrain/DestructibleBlockGrid', 2,
    'Dug dirt is a block grid with occupancy, not removed meshes.'),
  spec('fov-punch-feedback', '@engine/2-systems/gameplay/systems/feel/FovImpulse', 1,
    'Boost punches FOV through the feel impulse.'),

  // ── Q3 — The Weird & Bizarre ──────────────────────────────────────────────
  spec('obstacle-collision-response', '@engine/2-systems/gameplay/systems/physics/CollisionResponse', 2,
    'Walls push back instead of scoring on contact — the current game has no maze.'),
  spec('sinusoidal-lateral-drift', '@engine/2-systems/gameplay/systems/simulation/SinusDrift', 2,
    'Falling tears drift on a seeded sine field shared with other hazards.'),
  spec('melee-sweep-arc', '@engine/2-systems/gameplay/systems/combat/MeleeSweep', 2,
    'The sword is a swept arc over its swing window, not a static box.'),
  spec('polar-rotation-selector', '@engine/2-systems/gameplay/systems/selection/PolarSelector', 2,
    'Wheel selection is polar-coordinate state — and actually compares colour (it does not today).'),
  spec('elastic-bounce-deflection', '@engine/2-systems/gameplay/systems/physics/ElasticBounce', 2,
    'Obstacles deflect the ball elastically off their surface normal.'),
  spec('aim-reticle-tracking', '@engine/2-systems/render/GroundCursorDecal', 1,
    'The reticle is the engine ground cursor, decoupled from input latency.'),
  spec('risk-reward-scoring', '@engine/2-systems/gameplay/systems/score/RiskRewardScore', 2,
    'Reward and penalty scoring share one ledger with a floor at zero.'),
  spec('turret-emplacement-aim', '@engine/2-systems/gameplay/systems/combat/TurretAim', 2,
    'Turret leads its target instead of firing on a flat cooldown.'),
  spec('catch-window-timing', '@engine/2-systems/gameplay/systems/timing/CatchWindow', 2,
    'Catching is a timing window, so a miss is possible.'),
  spec('hazard-fall-pattern', '@engine/2-systems/gameplay/systems/simulation/HazardPattern', 2,
    'Lightning follows a seeded pattern instead of independent random bolts.'),
  spec('timed-random-target', '@engine/2-systems/gameplay/systems/timing/TimedTarget', 2,
    'The lit button is a timed target on the deterministic random stream.'),
  spec('wave-spawn-defense', '@engine/2-systems/gameplay/systems/spawning/SpawnSystem', 1,
    'Invader waves come from the spawn system.'),
  spec('rotating-sweep-hazard', '@engine/2-systems/gameplay/systems/hazard/RotatingSweep', 2,
    'Rotating lasers are reachable hazards — the current arena is a vertical wall and scores while idle.'),

  // ── Q4 — The Final Showdown ───────────────────────────────────────────────
  spec('proximity-lasso-interaction', '@engine/2-systems/gameplay/systems/interaction/ProximityLasso', 2,
    'Lassoing is a proximity interaction with a press, not unconditional contact.'),
  spec('smash-trigger-timing', '@engine/2-systems/gameplay/systems/interaction/SmashTrigger', 2,
    'Smashing debris is a timed trigger on the falling object.'),
  spec('instanced-collectible-field', '@engine/2-systems/render/InstancedField', 2,
    'Twenty collectibles render as one instanced draw, not twenty meshes.'),
  spec('scripted-path-motion', '@engine/2-systems/gameplay/systems/motion/ScriptedPath', 2,
    'Falling items follow a shared scripted path with a deterministic phase.'),
  spec('scripted-sine-opponent', '@engine/2-systems/gameplay/systems/ai/ScriptedOpponent', 2,
    'The goalie is a scripted opponent with an authored patrol, not an inline sine.'),
  spec('boss-affix-phase-telegraph', '@engine/2-systems/gameplay/systems/frontier/FrontierBossControllerSystem', 1,
    'Boss affixes, phase thresholds and telegraphs come from the frontier boss system.'),
  spec('path-follow-to-target', '@engine/2-systems/gameplay/systems/ai/PathfindingSystem', 1,
    'The ant paths to sugar through the A* nav grid instead of sliding straight at it.'),
  spec('pickup-magnet', '@engine/2-systems/gameplay/systems/pickup/PickupMagnet', 2,
    'Bananas are drawn in when close — a pickup radius that is visible to the player.'),
  spec('global-time-scale', '@engine/1-kernel/core/kernel/TimeScale', 2,
    'Clocks raise one engine time scale instead of a private speed field.'),
  spec('grab-release-state-machine', '@engine/2-systems/gameplay/systems/interaction/GrabRelease', 2,
    'Grab/drop is an explicit state machine with press-edge detection.'),
  spec('hitbox-expansion-window', '@engine/2-systems/gameplay/systems/combat/HitboxExpansion', 2,
    'The slash widens its hitbox for a window, expressed as combat data.'),
  spec('patrol-hazard-spawn', '@engine/2-systems/gameplay/systems/ai/PatrolHazard', 2,
    'Red robots patrol on a seeded path while batteries reward collection.'),

  // ── Flagship ──────────────────────────────────────────────────────────────
  spec('iframe-invulnerability', '@engine/2-systems/gameplay/systems/combat/InvulnerabilityFrames', 2,
    'The 0.6 s i-frame window is an engine combat rule, not a private field.'),
  spec('nes-sprite-batch-renderer', '@engine/2-systems/render/2d/SpriteBatch2D', 1,
    'The whole NES scene is one instanced sprite batch with a nearest-filtered pixel atlas.'),
  spec('engine-environment-showcase', '@engine/engine/rendering/EnvironmentInitializer', 1,
    'A tech-demo diorama runs the whole engine/ environment stack: sky, CSM, day/night, weather bridge, volumetric fog, biome terrain, foliage, water and tier materials.'),
];

/** Feature id → spec. Derived from {@link SPECS} so the two cannot drift. */
export const ENGINE_FEATURES: ReadonlyMap<EngineFeatureId, EngineFeatureSpec> = new Map(
  SPECS.map((entry) => [entry.id, entry]),
);

/** Every spec in catalogue order, for iteration and reporting. */
export const ENGINE_FEATURE_LIST: readonly EngineFeatureSpec[] = SPECS;

/**
 * Look up a feature, failing loudly on an unknown id.
 *
 * A silent `undefined` here would be the black-hole classifier: a typo'd
 * feature id would read as "no module" everywhere and never be reported.
 */
export function requireFeature(id: EngineFeatureId): EngineFeatureSpec {
  const found = ENGINE_FEATURES.get(id);
  if (!found) {
    throw new Error(
      `[ENGINE_FEATURES] unknown feature "${id}" — add it to ENGINE_FEATURES.ts before declaring it on a catalogue entry`,
    );
  }
  return found;
}
