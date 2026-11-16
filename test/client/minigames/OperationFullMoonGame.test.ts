// @vitest-environment happy-dom
//
// REGRESSION: Operation Full-Moon was written against a PhysicsSystem API that
// does not exist. `new PhysicsSystem({...})` passed a config to a zero-argument
// constructor, `PhysicsBodyConfig` was given `position`/`mass`/`friction` (none
// of those fields exist), and `physics.update(dt)` was called with just the
// delta where the real signature is `update(entityPositions, deltaTime)`.
//
// The type-checker reported all three (TS2554 x2, TS2353) but webpack transpiles
// without type-checking, so the game shipped and threw on its first tick:
// `entityPositions.forEach is not a function`. There was a second, silent half —
// player intent was written to `body.position`, which `update()` overwrites by
// syncing FROM the pose map, so even a non-throwing call could never have moved
// the lander sideways.
//
// These tests drive the real path end to end: gravity integration, thrust,
// lateral intent through the pose map, the landing clamp, and teardown.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { TeardownRegistry } from '@engine/0-foundation/public-api';
import { OperationFullMoonGame } from '../../../client/src/games/minigames/quadrants/q1/operation-full-moon/OperationFullMoonGame';
import {
  minigameId,
  type MinigameContext,
  type MinigameInput,
} from '../../../client/src/games/minigames/types';

/**
 * The harness's real contract: `registerTeardown` targets are executed when the
 * game is torn down. Using the production `TeardownRegistry` (rather than a stub
 * that records and forgets) is what lets the teardown case assert the scene is
 * actually drained.
 */
function makeContext(scene: THREE.Group): { context: MinigameContext; drain: () => void } {
  const teardowns = new TeardownRegistry();
  const context: MinigameContext = {
    id: minigameId('q1_operation_full_moon'),
    scene,
    camera: null,
    registerTeardown: (target) => teardowns.register(target),
    addEventListener: () => () => {},
    emit: () => {},
  };
  return { context, drain: () => teardowns.dispose() };
}

const IDLE: MinigameInput = { keys: new Set<string>(), pointerDown: false };
const THRUST: MinigameInput = { keys: new Set<string>(['Space']), pointerDown: false };
const STRAFE: MinigameInput = { keys: new Set<string>(['ArrowRight']), pointerDown: false };

function run(
  game: OperationFullMoonGame,
  ctx: MinigameContext,
  input: MinigameInput,
  frames: number,
  dt = 0.05,
): void {
  for (let i = 0; i < frames; i += 1) game.tick(ctx, dt, input);
}

function landerOf(game: OperationFullMoonGame): THREE.Object3D {
  const module = game['module'];
  if (!module) throw new Error('setup() did not build the lander');
  return module;
}

describe('OperationFullMoonGame', () => {
  it('falls under the shared gravity step and stops exactly on the landing plane', () => {
    const scene = new THREE.Group();
    const { context } = makeContext(scene);
    const game = new OperationFullMoonGame();
    game.setup(context);

    const module = landerOf(game);
    expect(module.position.y).toBeCloseTo(4, 5);

    // Idle: nothing holds it up. ~1 s of gravity at -8 m/s² would put the body
    // far below the floor, so reaching exactly 0.6 proves the integrator ran and
    // the clamp caught it.
    run(game, context, IDLE, 40);
    expect(module.position.y).toBeCloseTo(0.6, 5);

    // The clamp is written back into the pose map that `update()` syncs FROM.
    // A body-only clamp would be undone on the very next step.
    run(game, context, IDLE, 10);
    expect(module.position.y).toBeCloseTo(0.6, 5);

    game.teardown(context);
  });

  it('turns sustained thrust into upward motion instead of letting gravity win', () => {
    const scene = new THREE.Group();
    const { context } = makeContext(scene);
    const game = new OperationFullMoonGame();
    game.setup(context);

    const module = landerOf(game);
    run(game, context, THRUST, 30);

    // Thrust adds +14 m/s² against -8 m/s² of gravity, so the lander climbs
    // above its 4 m spawn. Before the fix the velocity write was discarded by
    // the next sync and this number only ever went down.
    expect(module.position.y).toBeGreaterThan(4);

    game.teardown(context);
  });

  it('moves the lander sideways through the pose map the physics step reads', () => {
    const scene = new THREE.Group();
    const { context } = makeContext(scene);
    const game = new OperationFullMoonGame();
    game.setup(context);

    const module = landerOf(game);
    expect(module.position.x).toBeCloseTo(0, 5);
    run(game, context, STRAFE, 20);

    // Player intent must be applied to `landerPositions` (the step's INPUT).
    // Writing `body.position` is silently overwritten by the sync, which is the
    // bug this case is built to catch.
    expect(module.position.x).toBeGreaterThan(0.5);

    game.teardown(context);
  });

  it('releases every owned object on teardown', () => {
    const scene = new THREE.Group();
    const { context, drain } = makeContext(scene);
    const game = new OperationFullMoonGame();
    game.setup(context);
    run(game, context, IDLE, 5);
    expect(scene.children.length).toBeGreaterThan(0);

    game.teardown(context);
    drain();

    expect(scene.children).toHaveLength(0);
    expect(game['physics']).toBeNull();
    expect(game['landerPositions'].size).toBe(0);
  });
});
