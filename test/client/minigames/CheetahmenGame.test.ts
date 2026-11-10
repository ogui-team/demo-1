// @vitest-environment happy-dom
/**
 * Cheetahmen — flagship minigame lifecycle tests.
 *
 * Validates the shipped implementation: 3 playable brothers (Aries/Hercules/Apollo),
 * arena setup, movement, switching, attacks, scoring, and full teardown/disposal.
 */

import { describe, expect, it, beforeEach } from 'vitest';
import * as THREE from 'three';
import { CheetahmenGame } from '../../../client/src/games/minigames/cheetahmen/CheetahmenGame';
import { buildEnemy, buildProjectile, buildBrother } from '../../../client/src/games/minigames/cheetahmen/CheetahmenBuilder';
import {
  applyDamage,
  hitboxesOverlap,
  makeHitbox,
  meleeHitbox,
  projectileHitbox,
} from '../../../client/src/games/minigames/cheetahmen/CheetahmenCombat';
import { minigameId, type MinigameContext, type MinigameInput } from '../../../client/src/games/minigames/types';

interface TestContext extends MinigameContext {
  readonly _teardowns: unknown[];
  readonly _emitted: Array<{ event: string; payload: unknown }>;
}

function makeContext(scene: THREE.Group, camera: THREE.PerspectiveCamera | null = null): TestContext {
  const teardowns: unknown[] = [];
  const emitted: Array<{ event: string; payload: unknown }> = [];
  return {
    id: minigameId('cheetahmen'),
    scene,
    camera,
    registerTeardown(target: unknown): () => void {
      teardowns.push(target);
      return () => {};
    },
    addEventListener(): () => void {
      return () => {};
    },
    emit: <K extends string>(event: K, payload: unknown): void => {
      emitted.push({ event, payload });
    },
    _teardowns: teardowns,
    _emitted: emitted,
  };
}

function makeInput(keys: string[], pointerDown = false): MinigameInput {
  return { keys: new Set(keys), pointerDown } as MinigameInput;
}

beforeEach(() => {
  (globalThis as any).Engine = { random: { next: () => 0.5 }, time: { now: () => 0 } };
});

describe('CheetahmenGame', () => {
  it('constructs with the right id', () => {
    const game = new CheetahmenGame();
    expect(game.id).toBe(minigameId('cheetahmen'));
  });

  it('setup creates arena and three brothers', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);
    expect(scene.children.length).toBeGreaterThan(0);
    const arena = scene.children.find((c) => c.name === 'cheetahmen_arena');
    expect(arena).toBeDefined();
    const brothers = scene.children.filter((c) => typeof c.name === 'string' && c.name.startsWith('cheetahmen_') && c.name !== 'cheetahmen_arena');
    expect(brothers.length).toBe(3);
    expect(game.activeBrother?.type).toBe('aries');
  });

  it('switches active brother via keys 1/2/3', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);

    expect(game.activeBrother?.type).toBe('aries');
    (game as any).keys.add('2');
    (game as any).switchBrother(ctx, 1);
    expect(game.activeBrother?.type).toBe('hercules');

    (game as any).switchBrother(ctx, 2);
    expect(game.activeBrother?.type).toBe('apollo');

    (game as any).switchBrother(ctx, 0);
    expect(game.activeBrother?.type).toBe('aries');
  });

  it('tick moves the active brother with movement keys', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);

    const beforeX = game.activeBrother!.mesh.position.x;
    (game as any).keys.add('ArrowRight');
    game.tick(ctx, 0.1);
    expect(game.activeBrother!.mesh.position.x).toBeGreaterThan(beforeX);
  });

  it('space attack sets attack timer on active brother', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);

    expect(game.activeBrother!.attackTimer).toBe(0);
    (game as any).attemptAttack(ctx);
    expect(game.activeBrother!.attackTimer).toBeGreaterThan(0);
  });

  it('getScore starts at zero and increases when enemies are defeated', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);

    expect(game.getScore()).toBe(0);

    // Inject a weak enemy in front of aries and perform a melee hit
    const enemyMesh = new THREE.Group();
    enemyMesh.position.copy(game.activeBrother!.mesh.position);
    scene.add(enemyMesh);
    const enemy = {
      mesh: enemyMesh,
      combatant: { id: 'e1', mesh: enemyMesh, health: 5, maxHealth: 50, isEnemy: true, invulnerableUntil: 0 },
      facing: new THREE.Vector3(0, 0, 1),
      hitbox: makeHitbox(enemyMesh.position, new THREE.Vector3(0, 0.7, 0), new THREE.Vector3(0.8, 1.2, 0.8), 0, 'e1'),
    };
    (game as any).enemies.push(enemy);
    (game as any).attemptAttack(ctx);
    (game as any).updateEnemies(ctx, 0.016);
    expect(game.getScore()).toBeGreaterThan(0);
  });

  it('teardown removes all scene children and clears state', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);
    expect(scene.children.length).toBeGreaterThan(0);

    game.teardown(ctx);
    expect(scene.children.length).toBe(0);
    expect(game.activeBrother).toBeNull();
  });

  it('teardown registers geometries and materials for disposal', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);

    let geoCount = 0;
    let matCount = 0;
    for (const t of ctx._teardowns) {
      if (t instanceof THREE.BufferGeometry) geoCount++;
      if (t instanceof THREE.Material) matCount++;
    }
    expect(geoCount).toBeGreaterThanOrEqual(3);
    expect(matCount).toBeGreaterThanOrEqual(3);
  });

  it('buildEnemy and buildProjectile produce disposable meshes', () => {
    const enemy = buildEnemy('dog');
    expect(enemy).toBeInstanceOf(THREE.Group);
    const proj = buildProjectile();
    expect(proj).toBeInstanceOf(THREE.Mesh);
  });

  it('buildBrother produces a group with meshes', () => {
    const brother = buildBrother('aries');
    expect(brother).toBeInstanceOf(THREE.Group);
    let meshCount = 0;
    brother.traverse((child) => {
      if (child instanceof THREE.Mesh) meshCount++;
    });
    expect(meshCount).toBeGreaterThanOrEqual(6);
  });

  it('combat hitboxes detect overlap and apply damage', () => {
    const attackerPos = new THREE.Vector3(0, 0.6, 0);
    const defenderPos = new THREE.Vector3(0.9, 0.6, 0);
    const hitbox = makeHitbox(attackerPos, new THREE.Vector3(0.9, 0.7, 0), new THREE.Vector3(1, 1, 1), 40, 'attacker');
    const targetHitbox = makeHitbox(defenderPos, new THREE.Vector3(0, 0.7, 0), new THREE.Vector3(0.8, 1.2, 0.8), 0, 'target');

    expect(hitboxesOverlap(hitbox, targetHitbox)).toBe(true);

    const mutable: { health: number; invulnerableUntil: number } = { health: 100, invulnerableUntil: 0 };
    expect(applyDamage(mutable, 40, 0)).toBe(true);
    expect(mutable.health).toBe(60);
    expect(applyDamage(mutable, 40, 0)).toBe(false);
  });

  it('meleeHitbox and projectileHitbox construct correctly', () => {
    const pos = new THREE.Vector3(0, 0.6, 0);
    const facing = new THREE.Vector3(0, 0, 1);
    const mh = meleeHitbox({ id: 'a', mesh: new THREE.Group(), health: 100, maxHealth: 100, isEnemy: false, invulnerableUntil: 0 } as never, facing, 30, 'a');
    expect(mh.active).toBe(true);
    expect(mh.damage).toBe(30);

    const ph = projectileHitbox(pos, facing, 35, 'p');
    expect(ph.active).toBe(true);
    expect(ph.damage).toBe(35);
  });
});
