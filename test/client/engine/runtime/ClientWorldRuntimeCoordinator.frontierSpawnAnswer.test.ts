// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

/**
 * The multiplayer frontier spawn race: the spawn answer must exist BEFORE the
 * geometry does.
 *
 * `buildMatchLevel('aurelia_frontier')` is the async-placeholder branch: it
 * returns a detached `THREE.Group` immediately and starts the real world build
 * as a floating promise. Callers do not await — `handleMultiplayerGameStart`
 * ends in `ensureLocalPlayerEntity()`, which spawns the local player the moment
 * `buildMatchLevel` returns, while `registerAureliaSpawnPoints()` (the only
 * installer of the spawn resolver and the meadow spawn point) does not run
 * until that promise lands.
 *
 * At spawn time, then, `SpawnSystem.findSpawnPosition` sees no preferred
 * position, no registered point and a resolver that answers null, falls
 * through its whole chain to the `{x:0,y:1,z:0}` base — the middle of the
 * Crownspire keep — and the server corrects the player ~220 m out to the
 * Sunwell ring on every subsequent reconciliation. Measured in a two-client
 * playtest on `aurelia_frontier`: `[SpawnSystem] …falling back to the world
 * origin` fired exactly once at the origin spawn, followed by
 * `DESYNC_CRITICAL correctionDistance: 221.01` three times in the first minute
 * (221 ≈ the distance from the keep to the Sunwell ring at anchor 178,128).
 *
 * The fix installs the answer inside the async-placeholder branch, before the
 * floating promise starts. It is safe before the build because none of it needs
 * the world: the point and the resolver are `AURELIA_STARTING_SPAWN` plus the
 * ANALYTIC surface height (a pure function of x,z that does not read the
 * terrain the builder is about to create).
 *
 * These tests run the real `buildMatchLevel` and a real `SpawnSystem`; only
 * `buildAureliaFrontierAsync` is stubbed, to a promise that NEVER RESOLVES —
 * the world never arrives — so everything asserted here is asserted in the
 * exact window where production went wrong.
 *
 * Mutation-checked: deleting the `registerAureliaSpawnPoints()` call from the
 * branch fails all three cases (resolver null, origin spawn, origin warning).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { ClientWorldRuntimeCoordinator } from '@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator';
import { SpawnSystem } from '@engine/gameplay/systems/spawning/SpawnSystem';
import {
  getAureliaSpawnResolver,
  setActiveSpawnResolver,
} from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';
import { AURELIA_STARTING_SPAWN } from '@engine/4-runtime/content/AureliaSpawnZones';
import {
  AURELIA_SPAWN_CLEARANCE,
  getAureliaWalkableSurfaceHeight,
} from '@engine/4-runtime/runtime/coordinators/AureliaFrontierTerrain';

type Vec3 = { x: number; y: number; z: number };

type BuildStartSnapshot = {
  resolver: Vec3 | null;
  points: Array<{ tags: string[]; position: Vec3 }>;
};

type Harness = {
  coordinator: ClientWorldRuntimeCoordinator;
  spawnSystem: SpawnSystem;
  /** One entry per async build STARTED, captured at kickoff — before it resolves. */
  buildStarts: BuildStartSnapshot[];
};

/**
 * A coordinator that owns nothing but the three fields the frontier branch
 * touches. `buildAureliaFrontierAsync` is shadowed by a stub whose promise
 * never settles: the world never arrives, which is precisely the window the
 * bug lived in.
 */
function makeHarness(): Harness {
  const spawnSystem = new SpawnSystem(
    { getEntities: () => [] },
    { create: vi.fn(() => ({ addComponent: vi.fn() })) } as never,
  );
  const buildStarts: BuildStartSnapshot[] = [];

  // Mirror the ONE production wiring of this link:
  // `ClientWorldRuntimeCoordinatorRuntimeInitialization` does
  // `spawnSystem.setPlayerSpawnResolver(() => Engine.getAureliaSpawnResolver?.())`
  // at coordinator construction, long before any spawn. The SpawnSystem asks
  // through this closure; the closure answers from EngineRuntimeApi's
  // `activeSpawnResolver`, which is exactly what `registerAureliaSpawnPoints`
  // installs — the piece the fix moves earlier.
  spawnSystem.setPlayerSpawnResolver(() => getAureliaSpawnResolver());

  const coordinator = Object.assign(Object.create(ClientWorldRuntimeCoordinator.prototype), {
    spawnSystem,
    collisionAuthoritySystem: { setStaticLayout: vi.fn() },
    clearActiveSpawnResolver: null,
    buildAureliaFrontierAsync: (): Promise<THREE.Group> => {
      buildStarts.push({
        resolver: getAureliaSpawnResolver(),
        points: spawnSystem.listSpawnPoints().map((point) => ({
          tags: [...point.tags],
          position: { ...point.position },
        })),
      });
      return new Promise<THREE.Group>(() => {
        /* never settles: the world never arrives */
      });
    },
  }) as unknown as ClientWorldRuntimeCoordinator;

  return { coordinator, spawnSystem, buildStarts };
}

/** The y every Aurelia spawn point is authored at: walkable surface + capsule clearance. */
const EXPECTED_SPAWN_Y =
  getAureliaWalkableSurfaceHeight(AURELIA_STARTING_SPAWN.x, AURELIA_STARTING_SPAWN.z)
  + AURELIA_SPAWN_CLEARANCE;

afterEach(() => {
  vi.restoreAllMocks();
  // The resolver is module-level state in EngineRuntimeApi; a leaked install
  // would answer for the next test and mask a missing install in this one.
  setActiveSpawnResolver(null);
});

describe('ClientWorldRuntimeCoordinator.buildMatchLevel — the frontier spawn answer', () => {
  it('installs the resolver and the meadow point synchronously, before the async build starts', () => {
    const { coordinator, buildStarts } = makeHarness();

    const placeholder = coordinator.buildMatchLevel('lobby_1', 'aurelia_frontier');

    // The placeholder contract: a group is returned immediately, and it is
    // empty (mounting a real one here would create a second active level).
    expect(placeholder).toBeInstanceOf(THREE.Group);
    expect(placeholder.children).toHaveLength(0);

    // Exactly one build was started, and by the time it STARTED the answer was
    // already installed — this is the whole fix. In production this snapshot is
    // null: no resolver, no points.
    expect(buildStarts).toHaveLength(1);
    const atStart = buildStarts[0]!;
    expect(atStart.resolver).not.toBeNull();
    expect(atStart.resolver!.x).toBe(AURELIA_STARTING_SPAWN.x);
    expect(atStart.resolver!.z).toBe(AURELIA_STARTING_SPAWN.z);
    expect(atStart.resolver!.y).toBeCloseTo(EXPECTED_SPAWN_Y, 6);
    expect(atStart.points.some((point) => point.tags.includes('aurelia_start'))).toBe(true);
  });

  it('spawns a no-memory player at the Sunwell meadow while the geometry does not exist', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { coordinator, spawnSystem } = makeHarness();

    coordinator.buildMatchLevel('lobby_1', 'aurelia_frontier');
    // The floating promise has NOT resolved: no world, no terrain mesh, no
    // nav grid. This is the state the local player spawns into.

    const spawn = spawnSystem.findSpawnPosition({ tag: 'player' });

    expect(spawn.x).toBeCloseTo(AURELIA_STARTING_SPAWN.x, 6);
    expect(spawn.z).toBeCloseTo(AURELIA_STARTING_SPAWN.z, 6);
    expect(spawn.y).toBeCloseTo(EXPECTED_SPAWN_Y, 6);
    // The origin is the geometric centre of the Crownspire keep; the bug was
    // landing exactly here, so assert against it as itself, not just against
    // the meadow (a wrong-but-non-zero answer must not pass).
    expect(spawn.x === 0 && spawn.y === 1 && spawn.z === 0).toBe(false);

    // The warning in the user's console is the defect's own tell: it fires
    // only when preferred, remembered and resolver positions are ALL missing.
    const originWarnings = warn.mock.calls.filter((args) =>
      String(args[0]).includes('falling back to the world origin'));
    expect(originWarnings).toHaveLength(0);
  });

  it('is idempotent across a rebuild: one meadow point, same answer, still installed', () => {
    const { coordinator, spawnSystem, buildStarts } = makeHarness();

    coordinator.buildMatchLevel('lobby_1', 'aurelia_frontier');
    coordinator.buildMatchLevel('lobby_1', 'aurelia_frontier');

    // `registerAureliaSpawnPoints` clears before it registers; a second build
    // must re-register the same single point, not stack a second copy and not
    // leave the table empty after the clear.
    expect(buildStarts).toHaveLength(2);
    expect(spawnSystem.listSpawnPoints().filter((point) => point.tags.includes('aurelia_start')))
      .toHaveLength(1);
    expect(getAureliaSpawnResolver()).not.toBeNull();

    const spawn = spawnSystem.findSpawnPosition({ tag: 'player' });
    expect(spawn.x).toBeCloseTo(AURELIA_STARTING_SPAWN.x, 6);
    expect(spawn.z).toBeCloseTo(AURELIA_STARTING_SPAWN.z, 6);
  });
});
