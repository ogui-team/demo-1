// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { SharksGame } from '../../../client/src/games/minigames/quadrants/q2/sharks/SharksGame';
import { minigameId, type MinigameContext } from '../../../client/src/games/minigames/types';
import { installAudioContextStub } from './audioContextStub';

// The game constructs an AudioEngine (the audio wiring); happy-dom has no
// Web Audio, so the stub must be installed before any game is constructed.
installAudioContextStub();

function makeContext(scene: THREE.Group): MinigameContext {
  return {
    id: minigameId('q2_sharks'),
    scene,
    camera: null,
    registerTeardown: () => () => {},
    addEventListener: () => () => {},
    emit: () => {},
  };
}

describe('SharksGame', () => {
  it('spawns hazards in front of the player and gives the player a clear control response', () => {
    const scene = new THREE.Group();
    const game = new SharksGame();
    const context = makeContext(scene);

    game.setup(context);
    const player = scene.getObjectByName('sharks_player') as THREE.Mesh;
    // The shark GROUPS (body + fin), named `sharks_enemy` — the group is what
    // moves and what collisions test against.
    const sharks = scene.children.filter((child) => child.name === 'sharks_enemy') as THREE.Mesh[];
    // SHARK_COUNT (7) — the count is authored content, and the test asserts
    // the game's own constant rather than a number that drifts with tuning.
    expect(sharks).toHaveLength(7);
    expect(sharks.every((shark) => shark.position.z >= 9)).toBe(true);

    const initialPlayerX = player.position.x;
    const initialSharkZ = sharks[0].position.z;
    game.tick(context, 0.25, { keys: new Set(['ArrowRight']), pointerDown: false });

    expect(player.position.x).toBeGreaterThan(initialPlayerX);
    expect(sharks[0].position.z).toBeLessThan(initialSharkZ);

    game.teardown(context);
    expect(scene.children).toHaveLength(0);
  });

  it('scores sharks that pass and ends the run when one collides', () => {
    const scene = new THREE.Group();
    const game = new SharksGame();
    const context = makeContext(scene);

    game.setup(context);
    const player = scene.getObjectByName('sharks_player') as THREE.Mesh;
    const sharks = scene.children.filter((child) => child.name === 'sharks_enemy') as THREE.Mesh[];
    // Past the exit line (z < -7.5): one tick scores the pass and respawns.
    sharks[0].position.z = -7.6;
    game.tick(context, 0, { keys: new Set(), pointerDown: false });

    expect(game['score']).toBe(1);
    expect(sharks[0].position.z).toBeGreaterThanOrEqual(9);

    sharks[1].position.set(player.position.x, player.position.y, player.position.z);
    game.tick(context, 0, { keys: new Set(), pointerDown: false });
    expect(game['runState']?.isGameOver()).toBe(true);
    expect(game['gameOver']).toBe(true);

    game.teardown(context);
  });
});
