// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { SpaceDreamsGame } from '../../../client/src/games/minigames/quadrants/q2/space-dreams/SpaceDreamsGame';
import { minigameId, type MinigameContext } from '../../../client/src/games/minigames/types';
import { PALETTE } from '../../../client/src/games/minigames/visuals';
import { installAudioContextStub } from './audioContextStub';

// The game constructs an AudioEngine (the audio wiring); happy-dom has no
// Web Audio, so the stub must be installed before any game is constructed.
installAudioContextStub();

function makeContext(scene: THREE.Group): MinigameContext {
  return {
    id: minigameId('q2_space_dreams'),
    scene,
    camera: null,
    registerTeardown: () => () => {},
    addEventListener: () => () => {},
    emit: () => {},
  };
}

describe('SpaceDreamsGame', () => {
  it('builds a visible spacecraft, collectible stars, and asteroids instead of unrelated forest models', () => {
    const scene = new THREE.Group();
    const game = new SpaceDreamsGame();
    const context = makeContext(scene);

    game.setup(context);

    expect(scene.getObjectByName('space_dreams_ship_hull')).toBeInstanceOf(THREE.Mesh);
    expect(scene.getObjectByName('space_dreams_ship_cockpit')).toBeInstanceOf(THREE.Mesh);
    expect(scene.children).toHaveLength(21);
    expect(scene.children.filter((child) => child.name === 'space_dreams_star')).toHaveLength(12);
    expect(scene.children.filter((child) => child.name === 'space_dreams_asteroid')).toHaveLength(8);
    expect(scene.getObjectByName('model_tree_pine')).toBeUndefined();
    expect(scene.getObjectByName('model_enemy_tiki_witchdoctor')).toBeUndefined();

    const starCrystal = scene.getObjectByName('space_dreams_star_crystal') as THREE.Mesh;
    expect(starCrystal.material).toBeInstanceOf(THREE.MeshPhongMaterial);
    // The shared minigame palette's yellow (the games stopped hardcoding
    // 0xffff00 per-game; PALETTE.neonYellow is the one owner).
    expect((starCrystal.material as THREE.MeshPhongMaterial).emissive.getHex()).toBe(PALETTE.neonYellow);
    expect(new THREE.Box3().setFromObject(starCrystal).getSize(new THREE.Vector3()).x).toBeGreaterThan(1);

    const asteroid = scene.getObjectByName('space_dreams_asteroid') as THREE.Mesh;
    expect(asteroid.material).toBeInstanceOf(THREE.MeshPhongMaterial);
    expect((asteroid.material as THREE.MeshPhongMaterial).emissiveIntensity).toBeGreaterThanOrEqual(1.5);

    game.teardown(context);
    expect(scene.children).toHaveLength(0);
  });

  it('spawns yellow particles when a star is collected', () => {
    const scene = new THREE.Group();
    const game = new SpaceDreamsGame();
    const context = makeContext(scene);

    game.setup(context);
    const star = scene.getObjectByName('space_dreams_star') as THREE.Group;
    star.position.set(0, 1.15, 0);

    game.tick(context, 0, { keys: new Set(), pointerDown: false });

    const burst = game['burstEntries'][0];
    expect(burst.meshes).toHaveLength(8);
    for (const particle of burst.meshes) {
      expect(particle.material).toBeInstanceOf(THREE.MeshLambertMaterial);
      expect((particle.material as THREE.MeshLambertMaterial).color.getHex()).toBe(PALETTE.neonYellow);
      expect(particle.rotation.y).toBe(0);
    }

    game.teardown(context);
  });

  it('coasts after input is released and counter-steering brakes the ship', () => {
    const input = (keys: string[]) => ({ keys: new Set(keys), pointerDown: false });
    const makeRunningGame = () => {
      const scene = new THREE.Group();
      const game = new SpaceDreamsGame();
      const context = makeContext(scene);
      game.setup(context);
      return { game, context, ship: scene.getObjectByName('space_dreams_ship') as THREE.Group };
    };

    const coastRun = makeRunningGame();
    const brakeRun = makeRunningGame();
    for (let frame = 0; frame < 30; frame++) {
      coastRun.game.tick(coastRun.context, 1 / 60, input(['ArrowRight']));
      brakeRun.game.tick(brakeRun.context, 1 / 60, input(['ArrowRight']));
    }
    const coastStart = coastRun.ship.position.x;
    const brakeStart = brakeRun.ship.position.x;

    for (let frame = 0; frame < 15; frame++) {
      coastRun.game.tick(coastRun.context, 1 / 60, input([]));
      brakeRun.game.tick(brakeRun.context, 1 / 60, input([]));
    }
    expect(coastRun.ship.position.x).toBeGreaterThan(coastStart);
    const coastAfterRelease = coastRun.ship.position.x;
    const brakeAfterRelease = brakeRun.ship.position.x;

    for (let frame = 0; frame < 10; frame++) {
      coastRun.game.tick(coastRun.context, 1 / 60, input([]));
      brakeRun.game.tick(brakeRun.context, 1 / 60, input(['ArrowLeft']));
    }
    const coastDistance = coastRun.ship.position.x - coastAfterRelease;
    const brakeDistance = brakeRun.ship.position.x - brakeAfterRelease;
    expect(coastDistance).toBeGreaterThan(0);
    expect(brakeDistance).toBeGreaterThan(0);
    expect(brakeDistance).toBeLessThan(coastDistance);

    coastRun.game.teardown(coastRun.context);
    brakeRun.game.teardown(brakeRun.context);
  });
});
