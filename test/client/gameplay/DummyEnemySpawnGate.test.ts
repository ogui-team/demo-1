/**
 * One mob population per session.
 *
 * The symptom: in multiplayer you walked a frontier zone and saw articulated
 * zombies in one place and flat coloured cubes in another, and could not tell
 * whether that was two things or one thing rendering wrong. It was two things —
 * a client simulation and a server simulation, both drawing, neither telling the
 * other. The repo records the symptom at
 * `bootstrapClientRuntime.ts:2622-2632` and the fix as a spawn gate.
 *
 * The gate was only ever in `DummyEnemySpawnerEvaluator`, which is the path a
 * gameplay spawner takes. `spawnDummy` is PUBLIC and has three other callers —
 * `spawnFlyingMask`, `spawnRandomDummy`, and anything a future system reaches for
 * — none of which pass through the evaluator. A guard that has to be remembered
 * at every call site is a guard that gets forgotten at one.
 *
 * These tests pin the guard at the entry, and pin the two things that could make
 * it wrong: that it is a real gate and not a constant, and that singleplayer is
 * untouched.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DummyEnemySystem } from '@engine/gameplay/systems/spawning/DummyEnemySystem';
import type { SimulationKernel } from '@engine/core/kernel/SimulationKernel';
import { PHYSICS_CONSTANTS } from '../../../packages/shared-contracts/src/gameplay/constants';

/** Mirrors `ENEMY_HALF_WIDTH` in DummyEnemySystem. */
const ENEMY_HALF_WIDTH = 0.595;
/** Mirrors the spawn separation kept between a dummy and its target capsule. */
const SPAWN_SEPARATION_CLEARANCE = 0.5;
/** Mirrors `DummyEnemySystem.MELEE_REACH`. */
const MELEE_REACH = 1.8;

/**
 * A kernel stub that passes the readiness watchdog and then refuses to create.
 *
 * The refusal is the observation point: reaching "Failed to create entity" PROVES
 * the call got past the suppression gate and into the kernel path. Letting it
 * throw on a missing method instead would make "reached the kernel" indistinguishable
 * from "crashed", and the two singleplayer tests below need to tell them apart.
 */
function makeKernelStub() {
  const createEntity = vi.fn(() => null);
  const kernel = {
    positions: {},
    velocities: {},
    initialized: true,
    createEntity,
  } as unknown as SimulationKernel;
  return { kernel, createEntity };
}

function makeSystem(suppressed: boolean) {
  const { kernel, createEntity } = makeKernelStub();
  const system = new DummyEnemySystem(kernel);
  system.setLocalSpawningSuppressed(() => suppressed);
  return { system, createEntity };
}

describe('local mob spawning is gated in multiplayer', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('refuses to spawn while suppression is on', () => {
    const { system, createEntity } = makeSystem(true);
    const kernelError = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(system.spawnDummy(0, 0, 0)).toBeNull();
    // The gate returns before touching the kernel. If the gate were removed this
    // would be called and the test would still see `null` — so the absence of the
    // call, not the return value, is the assertion.
    expect(createEntity).not.toHaveBeenCalled();
    expect(
      kernelError,
      'spawnDummy reached the kernel, so the suppression gate did not run',
    ).not.toHaveBeenCalled();
  });

  it('gates the direct callers too, not just the evaluator path', () => {
    // `spawnFlyingMask` and `spawnRandomDummy` never pass through
    // `DummyEnemySpawnerEvaluator`, which is exactly why the guard had to move to
    // the entry point rather than staying in the evaluator.
    const { system, createEntity } = makeSystem(true);
    const kernelError = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(system.spawnFlyingMask(1, 0, 1)).toBeNull();
    expect(system.spawnRandomDummy(1, 0, 1)).toBeNull();
    expect(system.spawnDummy(1, 0, 1, 'default', 'rot-mask')).toBeNull();
    expect(createEntity).not.toHaveBeenCalled();
    expect(kernelError).not.toHaveBeenCalled();
  });

  it('leaves singleplayer alone, where the predicate answers false', () => {
    // The gate is wired in multiplayer only. If it also answered true in
    // singleplayer the game would have no enemies at all — a change that would
    // read as "spawning is broken" rather than "spawning is gated".
    const { system, createEntity } = makeSystem(false);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    system.spawnDummy(0, 0, 0);
    expect(
      createEntity,
      'the call never reached the kernel, so the gate is stuck on in singleplayer',
    ).toHaveBeenCalled();
  });

  it('defaults to spawning when no predicate was ever supplied', () => {
    // A system constructed outside multiplayer has `localSpawningSuppressed`
    // null. Reading that as "suppressed" would silence every freeplay enemy.
    const { kernel, createEntity } = makeKernelStub();
    const system = new DummyEnemySystem(kernel);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    system.spawnDummy(0, 0, 0);
    expect(createEntity).toHaveBeenCalled();
  });
});

describe('a locally-placed dummy spawns clear of the player capsule', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('places the dummy outside melee reach of the player it was placed for', () => {
    const { system, createEntity } = makeSystem(false);
    const playerX = 5;
    const playerY = 1;
    const playerZ = 7;
    system.spawnRandomDummy(playerX, playerY, playerZ);
    expect(createEntity).toHaveBeenCalled();
    const call = createEntity.mock.calls[0] as unknown as number[];
    const spawnDistance = Math.hypot(call[0] - playerX, call[2] - playerZ);
    // The pre-fix placement seeded the dummy on the player (plus a +/-5 m random
    // offset), so a debug-placed red cube could land inside MELEE_REACH and swing
    // the instant it spawned.
    expect(spawnDistance).toBeGreaterThanOrEqual(
      PHYSICS_CONSTANTS.PLAYER_COLLISION_RADIUS + ENEMY_HALF_WIDTH + SPAWN_SEPARATION_CLEARANCE - 1e-9,
    );
    expect(spawnDistance).toBeGreaterThanOrEqual(MELEE_REACH);
  });
});
