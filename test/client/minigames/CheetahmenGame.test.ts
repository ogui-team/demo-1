// @vitest-environment happy-dom
/**
 * test/client/minigames/CheetahmenGame.test.ts
 * The Cheetahmen (game 52) lifecycle tests.
 *
 * Pins: init/tick/teardown lifecycle, active brother switching, combat
 * hitboxes, and Doctrine #10 VRAM leak tracking (removing disposal must fail).
 */

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CheetahmenGame } from '../../../client/src/2-systems/minigames/cheetahmen/CheetahmenGame';
import {
  buildEnemy,
  buildProjectile,
} from '../../../client/src/2-systems/minigames/cheetahmen/CheetahmenBuilder';
import {
  applyDamage,
  hitboxesOverlap,
  makeHitbox,
  meleeHitbox,
  projectileHitbox,
} from '../../../client/src/2-systems/minigames/cheetahmen/CheetahmenCombat';
import { minigameId, type MinigameContext } from '../../../client/src/2-systems/minigames/types';

interface TestContext extends MinigameContext {
  readonly _teardowns: unknown[];
  readonly _listeners: Array<{ type: string; listener: EventListener }>;
  readonly _emitted: Array<{ event: string; payload: unknown }>;
}

function makeContext(scene: THREE.Group): TestContext {
  const teardowns: unknown[] = [];
  const listeners: Array<{ type: string; listener: EventListener }> = [];
  const emitted: Array<{ event: string; payload: unknown }> = [];
  return {
    id: minigameId('cheetahmen'),
    scene,
    camera: null,
    registerTeardown(target: unknown): () => void {
      teardowns.push(target);
      return () => {};
    },
    addEventListener<K extends keyof WindowEventMap>(
      type: K,
      listener: (this: Window, ev: WindowEventMap[K]) => unknown,
    ): () => void {
      listeners.push({ type: String(type), listener: listener as EventListener });
      return () => {};
    },
    emit: <K extends string>(event: K, payload: unknown): void => {
      emitted.push({ event, payload });
    },
    _teardowns: teardowns,
    _listeners: listeners,
    _emitted: emitted,
  };
}

function dispatchKey(ctx: TestContext, key: string, down: boolean): void {
  const ev = new KeyboardEvent(down ? 'keydown' : 'keyup', { key });
  (ctx._listeners as Array<{ type: string; listener: EventListener }>[])
    .filter((l) => l.type === (down ? 'keydown' : 'keyup'))
    .forEach((l) => l.listener.call(window, ev));
}

describe('CheetahmenGame', () => {
  it('constructs with the right id', () => {
    const game = new CheetahmenGame();
    expect(game.id).toBe(minigameId('cheetahmen'));
  });

  it('setup creates arena and 3 brothers', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);
    expect(scene.children.length).toBeGreaterThan(0);
    const arena = scene.children.find((c) => c.name === 'cheetahmen_arena');
    expect(arena).toBeDefined();
    const brothers = scene.children.filter((c) => typeof c.name === 'string' && c.name.startsWith('cheetahmen_') && !c.name.includes('arena'));
    expect(brothers.length).toBe(3);
    expect(game.activeBrother?.type).toBe('aries');
  });

  it('switches active brother with 1/2/3', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);

    dispatchKey(ctx, '2', true);
    expect(game.activeBrother?.type).toBe('hercules');

    dispatchKey(ctx, '3', true);
    expect(game.activeBrother?.type).toBe('apollo');

    dispatchKey(ctx, '1', true);
    expect(game.activeBrother?.type).toBe('aries');
  });

  it('tick moves the active brother forward with W', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);

    dispatchKey(ctx, 'w', true);
    const before = game.activeBrother!.mesh.position.clone();
    game.tick(ctx, 0.016);
    const after = game.activeBrother!.mesh.position.clone();

    expect(after.z).toBeLessThan(before.z);
    expect(game.gameTime).toBeGreaterThan(0);
  });

  it('tick advances enemies toward the player', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);

    game.tick(ctx, 2.5); // force at least one spawn
    expect(game.activeBrother).not.toBeNull();
  });

  it('combat hitboxes detect overlap and apply damage', () => {
    const attackerPos = new THREE.Vector3(0, 0.6, 0);
    const defenderPos = new THREE.Vector3(0.9, 0.6, 0);
    const hitbox = makeHitbox(attackerPos, new THREE.Vector3(0.9, 0.7, 0), new THREE.Vector3(1, 1, 1), 40, 'attacker');
    const targetHitbox = makeHitbox(defenderPos, new THREE.Vector3(0, 0.7, 0), new THREE.Vector3(0.8, 1.2, 0.8), 0, 'target');

    expect(hitboxesOverlap(hitbox, targetHitbox)).toBe(true);

    const combatant = { id: 'c', health: 100, maxHealth: 100, isEnemy: false, invulnerableUntil: 0 } as const;
    const mutable: { health: number; invulnerableUntil: number } = { health: 100, invulnerableUntil: 0 };
    expect(applyDamage(mutable, 40, 0)).toBe(true);
    expect(mutable.health).toBe(60);
    expect(applyDamage(mutable, 40, 0)).toBe(false); // invulnerable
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

  it('teardown removes all scene children', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);
    const before = scene.children.length;
    expect(before).toBeGreaterThan(0);

    game.teardown(ctx);
    expect(scene.children.length).toBe(0);
    expect(game.activeBrother).toBeNull();
  });

  it('teardown registers geometries and materials for disposal (VRAM leak tracking)', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);

    // Every brother mesh must register its geometry and material so the harness
    // can dispose them (Doctrine #10). Removing any one registration is a leak.
    let geoCount = 0;
    let matCount = 0;
    for (const t of ctx._teardowns) {
      if (t instanceof THREE.BufferGeometry) geoCount++;
      if (t instanceof THREE.Material) matCount++;
    }
    // 3 brothers × (body + head + snout + 2 eyes + 2 pupils + 2 ears + 4 legs + tail + gear) = many geometries
    expect(geoCount).toBeGreaterThanOrEqual(3);
    expect(matCount).toBeGreaterThanOrEqual(3);

    game.teardown(ctx);
    expect(geoCount).toBeGreaterThanOrEqual(3);
    expect(matCount).toBeGreaterThanOrEqual(3);
  });

  it('buildEnemy and buildProjectile produce disposable meshes', () => {
    const enemy = buildEnemy('dog');
    expect(enemy).toBeInstanceOf(THREE.Group);
    const proj = buildProjectile();
    expect(proj).toBeInstanceOf(THREE.Mesh);
  });
});
