// @vitest-environment happy-dom
//
// REGRESSION: `Uncaught TypeError: entry.trail?.clear is not a function` in
// AlfredoGame.removeProjectile. TrailEffect exposes `emit`/`update(dt)`/`setColor`
// and `destroy()` — there is no `clear()` and no `dispose()`, and `update()` takes
// the frame delta, not a position. The type-checker had flagged all four call
// sites (TS2339 x2, TS2345, TS2353) but the minigame compiled under webpack's
// transpile-only path, so it shipped and threw on the first projectile that died.
// This test drives the real lifecycle: fire, let the arc land, and require the
// removal path to run without throwing.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { AlfredoGame } from '../../../client/src/games/minigames/quadrants/q1/alfredo/AlfredoGame';
import { minigameId, type MinigameContext } from '../../../client/src/games/minigames/types';

function makeContext(scene: THREE.Group): MinigameContext {
  return {
    id: minigameId('q1_alfredo'),
    scene,
    camera: null,
    registerTeardown: () => () => {},
    addEventListener: () => () => {},
    emit: () => {},
  };
}

describe('AlfredoGame', () => {
  it('releases a spent projectile without calling an API TrailEffect does not have', () => {
    const scene = new THREE.Group();
    const game = new AlfredoGame();
    const context = makeContext(scene);
    game.setup(context);

    const idle = { keys: new Set<string>(), pointerDown: false };
    const firing = { keys: new Set<string>(['Space']), pointerDown: false };

    // fireTimer must clear 0.35 s before a toss leaves the launcher.
    for (let i = 0; i < 20 && game['projectiles'].length === 0; i += 1) {
      game.tick(context, 0.05, firing);
    }
    expect(game['projectiles']).toHaveLength(1);

    // The arc reports dead at y < 0, which routes through removeProjectile —
    // the call that used to throw on the missing trail API.
    for (let i = 0; i < 400 && game['projectiles'].length > 0; i += 1) {
      game.tick(context, 0.05, idle);
    }
    expect(game['projectiles']).toHaveLength(0);

    game.teardown(context);
    expect(scene.children).toHaveLength(0);
  });

  it('tears down while a projectile is still in flight', () => {
    const scene = new THREE.Group();
    const game = new AlfredoGame();
    const context = makeContext(scene);
    game.setup(context);

    const firing = { keys: new Set<string>(['Space']), pointerDown: false };
    for (let i = 0; i < 20 && game['projectiles'].length === 0; i += 1) {
      game.tick(context, 0.05, firing);
    }
    expect(game['projectiles']).toHaveLength(1);

    // teardown() drains in-flight projectiles through removeProjectile.
    expect(() => game.teardown(context)).not.toThrow();
    expect(game['projectiles']).toHaveLength(0);
    expect(scene.children).toHaveLength(0);
  });
});
