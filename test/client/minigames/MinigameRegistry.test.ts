// @vitest-environment happy-dom
//
// The demos register window input listeners through the harness context, so
// the suite needs a DOM. happy-dom is opted in per-file (suite default is
// node) because 441 of 638 test files never touch the DOM.

import { describe, expect, it, vi, afterEach } from 'vitest';
import * as THREE from 'three';
import { MinigameRegistry } from '@engine/2-systems/minigames/MinigameRegistry';
import { MinigameHarness } from '@engine/2-systems/minigames/MinigameHarness';
import { BouncingPrismDemo } from '@engine/2-systems/minigames/demos/BouncingPrismDemo';
import { VoidDodgerDemo } from '@engine/2-systems/minigames/demos/VoidDodgerDemo';
import { minigameId, type MinigameId } from '@engine/2-systems/minigames/types';

const PRISM_ID: MinigameId = minigameId('bouncing_prism');
const DODGER_ID: MinigameId = minigameId('void_dodger');

function freshRegistry() {
  const registry = new MinigameRegistry();
  registry.register(PRISM_ID, () => new BouncingPrismDemo());
  registry.register(DODGER_ID, () => new VoidDodgerDemo());
  return registry;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('MinigameRegistry', () => {
  it('registers, lists and creates games', () => {
    const registry = new MinigameRegistry();
    registry.register(PRISM_ID, () => new BouncingPrismDemo());
    registry.register(DODGER_ID, () => new VoidDodgerDemo());

    expect(registry.has(PRISM_ID)).toBe(true);
    expect(registry.has(DODGER_ID)).toBe(true);
    expect(registry.list()).toEqual([PRISM_ID, DODGER_ID]);
    expect(registry.create(PRISM_ID)).toBeInstanceOf(BouncingPrismDemo);
    expect(registry.create(DODGER_ID)).toBeInstanceOf(VoidDodgerDemo);
    expect(registry.size).toBe(2);
  });

  it('create throws on unknown id — never falls back to game 0 (Doctrine #4)', () => {
    const registry = new MinigameRegistry();
    expect(() => registry.create(minigameId('does_not_exist'))).toThrow(/Unknown minigame id/);
    expect(registry.list().length).toBe(0);
  });

  it('register throws on a duplicate id', () => {
    const registry = new MinigameRegistry();
    registry.register(PRISM_ID, () => new BouncingPrismDemo());
    expect(() => registry.register(PRISM_ID, () => new BouncingPrismDemo())).toThrow(
      /Duplicate minigame registration/,
    );
  });

  it('unregister removes a game', () => {
    const registry = new MinigameRegistry();
    registry.register(PRISM_ID, () => new BouncingPrismDemo());
    expect(registry.unregister(PRISM_ID)).toBe(true);
    expect(registry.has(PRISM_ID)).toBe(false);
    expect(registry.unregister(PRISM_ID)).toBe(false);
  });
});

describe('MinigameHarness lifecycle', () => {
  it('activates a game and emits game_started', () => {
    const registry = new MinigameRegistry();
    registry.register(PRISM_ID, () => new BouncingPrismDemo());
    const harness = new MinigameHarness(registry);

    const started = vi.fn();
    harness.on('game_started', started);

    harness.switchTo(PRISM_ID);

    expect(harness.getActiveId()).toBe(PRISM_ID);
    expect(harness.getActiveGame()).toBeInstanceOf(BouncingPrismDemo);
    expect(harness.getScene().children.length).toBe(1);
    expect(started).toHaveBeenCalledTimes(1);
  });

  it('switching to the same id is a no-op (no teardown/re-setup churn)', () => {
    const registry = new MinigameRegistry();
    registry.register(PRISM_ID, () => new BouncingPrismDemo());
    const harness = new MinigameHarness(registry);
    harness.switchTo(PRISM_ID);

    const game = harness.getActiveGame() as BouncingPrismDemo;
    const teardown = vi.spyOn(game, 'teardown');

    harness.switchTo(PRISM_ID);

    expect(teardown).not.toHaveBeenCalled();
    expect(harness.getActiveId()).toBe(PRISM_ID);
  });

  it('tears down the outgoing game on swap (Doctrine #10: full disposal, no orphans)', () => {
    const harness = new MinigameHarness(freshRegistry());

    harness.switchTo(PRISM_ID);
    const prism = harness.getActiveGame() as BouncingPrismDemo;
    const prismMesh = prism.mesh;

    const teardownSpy = vi.spyOn(prism, 'teardown');
    const geometryDispose = vi.spyOn(prism.geometry!, 'dispose');
    const materialDispose = vi.spyOn(prism.material!, 'dispose');

    harness.switchTo(DODGER_ID);

    // --- explicit lifecycle leak assertions: removing `game.teardown(ctx)` ---
    // from `teardownActive()` must fail at least one of these.
    expect(teardownSpy).toHaveBeenCalledTimes(1); // outgoing game is torn down
    expect(geometryDispose).toHaveBeenCalledTimes(1); // geometry disposed on swap
    expect(materialDispose).toHaveBeenCalledTimes(1); // material disposed on swap
    expect(harness.getScene().children).not.toContain(prismMesh); // previous mesh removed — no orphan
    expect(harness.getScene().children.length).toBe(7); // active game's meshes (player + 6 obstacles)
    expect(harness.getActiveId()).toBe(DODGER_ID);
  });

  it('strips input listeners on swap', () => {
    const harness = new MinigameHarness(freshRegistry());
    const removeEventListener = vi.spyOn(window, 'removeEventListener');

    harness.switchTo(PRISM_ID);
    removeEventListener.mockClear();

    harness.switchTo(DODGER_ID);

    expect(removeEventListener).toHaveBeenCalled(); // listener stripped on swap
  });

  it('ticks only the active game; inactive games are paused (Doctrine #2)', () => {
    const harness = new MinigameHarness(freshRegistry());

    harness.switchTo(PRISM_ID);
    const prism = harness.getActiveGame() as BouncingPrismDemo;
    const prismTick = vi.spyOn(prism, 'tick');

    harness.switchTo(DODGER_ID);
    const dodger = harness.getActiveGame() as VoidDodgerDemo;
    const dodgerTick = vi.spyOn(dodger, 'tick');

    harness.tick(0.016);
    expect(prismTick).not.toHaveBeenCalled(); // inactive: never ticked
    expect(dodgerTick).toHaveBeenCalledTimes(1); // active: ticked

    harness.tick(0.016);
    expect(dodgerTick).toHaveBeenCalledTimes(2);
    expect(prismTick).not.toHaveBeenCalled();
  });

  it('switching to an unknown id throws and leaves the active game untouched', () => {
    const registry = new MinigameRegistry();
    registry.register(PRISM_ID, () => new BouncingPrismDemo());
    const harness = new MinigameHarness(registry);
    harness.switchTo(PRISM_ID);

    const gameError = vi.fn();
    harness.on('game_error', gameError);

    expect(() => harness.switchTo(minigameId('does_not_exist'))).toThrow(/Unknown minigame id/);
    expect(harness.getActiveId()).toBe(PRISM_ID); // active game unchanged — no silent fallback to game 0
    expect(gameError).toHaveBeenCalledTimes(1);
  });

  it('emits game_switched with from/to and game_stopped on teardown', () => {
    const harness = new MinigameHarness(freshRegistry());
    const switched = vi.fn();
    const stopped = vi.fn();
    harness.on('game_switched', switched);
    harness.on('game_stopped', stopped);

    harness.switchTo(PRISM_ID);
    harness.switchTo(DODGER_ID);

    expect(switched).toHaveBeenCalledWith({ from: PRISM_ID, to: DODGER_ID });
    expect(stopped).toHaveBeenCalledWith(
      expect.objectContaining({ id: PRISM_ID, score: expect.any(Number), newBest: expect.any(Boolean) }),
    );
  });

  it('disposes everything across 52 swaps with no scene-graph or teardown leakage', () => {
    const harness = new MinigameHarness(freshRegistry());
    const prismTeardown = vi.spyOn(BouncingPrismDemo.prototype, 'teardown');
    const dodgerTeardown = vi.spyOn(VoidDodgerDemo.prototype, 'teardown');

    for (let i = 0; i < 52; i++) {
      harness.switchTo(i % 2 === 0 ? PRISM_ID : DODGER_ID);
    }

    expect(prismTeardown).toHaveBeenCalledTimes(26);
    expect(dodgerTeardown).toHaveBeenCalledTimes(25);
    expect(harness.getScene().children.length).toBe(7); // final active game's meshes only — nothing leaked across 52 swaps
    expect(harness.getDiagnostics().pendingGameTeardowns).toBe(0); // all registered disposables released
    expect(harness.getDiagnostics().sceneChildCount).toBe(7);
  });

  it('harness dispose() tears down the active game and clears the scene', () => {
    const registry = new MinigameRegistry();
    registry.register(PRISM_ID, () => new BouncingPrismDemo());
    const harness = new MinigameHarness(registry);
    harness.switchTo(PRISM_ID);

    const game = harness.getActiveGame() as BouncingPrismDemo;
    vi.spyOn(game, 'teardown');

    harness.dispose();

    expect(game.teardown).toHaveBeenCalledTimes(1);
    expect(harness.getScene().children.length).toBe(0);
    expect(harness.getDiagnostics().disposed).toBe(true);
  });
});

describe('Minigame demos build renderable scene content', () => {
  it('BouncingPrismDemo builds a mesh with geometry + material', () => {
    const demo = new BouncingPrismDemo();
    const scene = new THREE.Group();
    const ctx = {
      id: PRISM_ID,
      scene,
      camera: null,
      registerTeardown: () => () => {},
      addEventListener: () => () => {},
      emit: () => {},
    } as unknown as Parameters<BouncingPrismDemo['setup']>[0];

    demo.setup(ctx);
    expect(scene.children.length).toBe(1);
    expect(demo.geometry).toBeInstanceOf(THREE.CylinderGeometry);
    expect(demo.material).toBeInstanceOf(THREE.MeshLambertMaterial);

    demo.tick(ctx, 0.016);
    expect(demo.mesh!.rotation.z).toBeGreaterThan(0);

    demo.teardown(ctx);
    expect(scene.children.length).toBe(0); // mesh removed from the graph
  });

  it('VoidDodgerDemo builds a player plus obstacles', () => {
    const demo = new VoidDodgerDemo();
    const scene = new THREE.Group();
    const ctx = {
      id: DODGER_ID,
      scene,
      camera: null,
      registerTeardown: () => () => {},
      addEventListener: () => () => {},
      emit: () => {},
    } as unknown as Parameters<VoidDodgerDemo['setup']>[0];

    demo.setup(ctx);
    expect(scene.children.length).toBe(1 + 6); // player + 6 obstacles
    expect(demo.player).toBeInstanceOf(THREE.Mesh);

    demo.tick(ctx, 0.016);
    demo.teardown(ctx);
    expect(scene.children.length).toBe(0);
  });
});
