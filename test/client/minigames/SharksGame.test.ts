// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { SharksGame } from '../../../client/src/2-systems/minigames/quadrants/q2/sharks/SharksGame';
import { minigameId, type MinigameContext } from '../../../client/src/2-systems/minigames/types';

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
    const sharks = scene.children.filter((child) => child.name === 'sharks_enemy');
    expect(sharks).toHaveLength(6);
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
    sharks[0].position.z = -7.1;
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
