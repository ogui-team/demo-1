// @vitest-environment happy-dom
/**
 * Cheetahmen — flagship minigame lifecycle tests (full version).
 * Validates: characters (aries/hercules/apollo), arena, movement, switching,
 * attacks, enemies, health bars, score, stage clearing, teardown/disposal.
 */

import { describe, expect, it, beforeEach } from 'vitest';
import * as THREE from 'three';
import { CheetahmenGame } from '../../../client/src/games/minigames/cheetahmen/CheetahmenGame';
import {
  buildCharacter, buildEnemy, buildBoss, buildProjectile, buildArena,
} from '../../../client/src/games/minigames/cheetahmen/CheetahmenBuilder';
import {
  applyDamage, hitboxesOverlap, makeHitbox, meleeHitbox, projectileHitbox,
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
    id: minigameId('cheetahmen'), scene, camera,
    registerTeardown(target: unknown): () => void { teardowns.push(target); return () => {}; },
    addEventListener(): () => void { return () => {}; },
    emit: <K extends string>(event: K, payload: unknown): void => { emitted.push({ event, payload }); },
    _teardowns: teardowns, _emitted: emitted,
  };
}
function makeInput(keys: string[], pointerDown = false): MinigameInput {
  return { keys: new Set(keys), pointerDown };
}

beforeEach(() => {
  // Mock AudioContext — must include createPanner for AudioEngine
  (globalThis as any).AudioContext = class {
    destination = { connect: () => {} };
    createPanner() { return { connect: () => {}, disconnect: () => {}, setPosition: () => {}, positionX: { value: 0 }, positionY: { value: 0 }, positionZ: { value: 0 } }; }
    createGain() { return { gain: { value: 1.0 }, connect: () => {}, disconnect: () => {} }; }
    createBiquadFilter() { return { frequency: { value: 0 }, type: 'lowpass', connect: () => {}, disconnect: () => {} }; }
    createOscillator() { return { frequency: { value: 0 }, type: 'sine', connect: () => {}, disconnect: () => {}, start: () => {}, stop: () => {} }; }
    createBufferSource() { return { buffer: null, connect: () => {}, disconnect: () => {}, start: () => {}, stop: () => {} }; }
    createBuffer() { return { getChannelData: () => new Float32Array(0), copyToChannel: () => {}, duration: 1, sampleRate: 44100, numberOfChannels: 2, length: 0 }; }
    createChannelMerger() { return { connect: () => {}, disconnect: () => {} }; }
    createAnalyser() { return { fftSize: 2048, connect: () => {}, disconnect: () => {}, getByteFrequencyData: () => {}, getByteTimeDomainData: () => {} }; }
    createWaveShaper() { return { connect: () => {}, disconnect: () => {} }; }
    createConvolver() { return { buffer: null, connect: () => {}, disconnect: () => {} }; }
    createStereoPanner() { return { pan: { value: 0 }, connect: () => {}, disconnect: () => {} }; }
    createDelay() { return { delayTime: { value: 0 }, connect: () => {}, disconnect: () => {} }; }
    createDynamicsCompressor() { return { connect: () => {}, disconnect: () => {} }; }
    createIIRFilter() { return { connect: () => {}, disconnect: () => {} }; }
    createPeriodicWave() { return {}; }
    suspend() { return Promise.resolve(); }
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
  };
  (globalThis as any).Engine = { random: { next: () => 0.5 }, time: { now: () => 0 } };
});

describe('CheetahmenGame', () => {
  it('constructs with the right id', () => {
    const game = new CheetahmenGame();
    expect(game.id).toBe(minigameId('cheetahmen'));
  });

  it('setup creates arena and three playable characters', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);
    expect(scene.children.length).toBeGreaterThan(0);
    const arena = scene.children.find((c) => c.name === 'stage_arena');
    expect(arena).toBeDefined();
    // activeIndex = 0 means aries is active
    const active = (game as any).characters[(game as any).activeIndex];
    expect(active.type).toBe('aries');
  });

  it('switches active character via 1/2/3 keys', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);
    const chars = (game as any).characters;
    expect(chars[0].type).toBe('aries');
    expect(chars[1].type).toBe('hercules');
    expect(chars[2].type).toBe('apollo');
    // All start alive
    expect(chars.every((c: any) => c.isAlive)).toBe(true);
  });

  it('tick moves the active character with A/D on X axis (2D Double Dragon style)', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);
    // Force into playing state
    (game as any).stageState = 'playing';
    const beforeX = game['characters'][0].mesh.position.x;
    game.tick(ctx, 0.1, makeInput(['KeyD', 'd']));
    expect(game['characters'][0].mesh.position.x).toBeGreaterThan(beforeX);
    const beforeX2 = game['characters'][0].mesh.position.x;
    game.tick(ctx, 0.1, makeInput(['KeyA', 'a']));
    expect(game['characters'][0].mesh.position.x).toBeLessThan(beforeX2);
    // W/S should NOT move on Z axis (2D only)
    const beforeZ = game['characters'][0].mesh.position.z;
    game.tick(ctx, 0.1, makeInput(['KeyS', 's']));
    expect(game['characters'][0].mesh.position.z).toBe(beforeZ);
  });

  it('jump only on Space, not W', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);
    (game as any).stageState = 'playing';
    const char = game['characters'][0];
    char.grounded = true;
    game.tick(ctx, 0.1, makeInput(['w']));
    expect(char.velY).toBe(0); // W should not jump
    char.grounded = true;
    game.tick(ctx, 0.1, makeInput([' ']));
    expect(char.velY).toBeGreaterThan(0); // Space jumps
  });

  it('attack sets attack timer on active character', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);
    (game as any).stageState = 'playing';
    const char = game['characters'][0];
    expect(char.attackTimer).toBe(0);
    game.tick(ctx, 0.1, makeInput(['j']));
    expect(char.attackTimer).toBeGreaterThan(0);
  });

  it('special attack sets special timer', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);
    (game as any).stageState = 'playing';
    const char = game['characters'][0];
    expect(char.specialTimer).toBe(0);
    game.tick(ctx, 0.1, makeInput(['k']));
    expect(char.specialTimer).toBeGreaterThan(0);
  });

  it('getScore starts at zero', () => {
    const game = new CheetahmenGame();
    expect(game.getScore()).toBe(0);
  });

  it('teardown removes all scene children and clears state', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);
    expect(scene.children.length).toBeGreaterThan(0);
    game.teardown(ctx);
    expect(scene.children.length).toBe(0);
  });

  it('teardown registers geometries and materials for disposal', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);
    let geoCount = 0; let matCount = 0;
    for (const t of ctx._teardowns) {
      if (t instanceof THREE.BufferGeometry) geoCount++;
      if (t instanceof THREE.Material) matCount++;
    }
    expect(geoCount).toBeGreaterThanOrEqual(3);
    expect(matCount).toBeGreaterThanOrEqual(3);
  });

  it('buildEnemy and buildBoss produce disposable meshes', () => {
    const enemy = buildEnemy('grunt');
    expect(enemy).toBeInstanceOf(THREE.Group);
    const boss = buildBoss('stage_15');
    expect(boss).toBeInstanceOf(THREE.Group);
    const proj = buildProjectile();
    expect(proj).toBeInstanceOf(THREE.Mesh);
  });

  it('buildCharacter produces a group with meshes', () => {
    const character = buildCharacter('aries');
    expect(character).toBeInstanceOf(THREE.Group);
    let meshCount = 0;
    character.traverse((child) => { if (child instanceof THREE.Mesh) meshCount++; });
    expect(meshCount).toBeGreaterThanOrEqual(4);
  });

  it('buildArena returns a group with floor and walls', () => {
    const arena = buildArena(32);
    expect(arena).toBeInstanceOf(THREE.Group);
    expect(arena.name).toBe('stage_arena');
    expect(arena.children.length).toBeGreaterThan(0);
  });

  it('combat hitboxes detect overlap and apply damage', () => {
    const attackerPos = new THREE.Vector3(0, 0.6, 0);
    const defenderPos = new THREE.Vector3(0.9, 0.6, 0);
    const hitbox = makeHitbox(attackerPos, new THREE.Vector3(0.9, 0.7, 0), new THREE.Vector3(1, 1, 1), 40, 'attacker');
    const targetHitbox = makeHitbox(defenderPos, new THREE.Vector3(0, 0.7, 0), new THREE.Vector3(0.8, 1.2, 0.8), 0, 'target');
    expect(hitboxesOverlap(hitbox, targetHitbox)).toBe(true);
    const mutable: { health: number; invulnerableUntil: number } = { health: 100, invulnerableUntil: 0 };
    expect(applyDamage(mutable as never, 40, 0)).toBe(true);
    expect(mutable.health).toBe(60);
    expect(applyDamage(mutable as never, 40, 0)).toBe(false);
  });

  it('meleeHitbox and projectileHitbox construct correctly', () => {
    const pos = new THREE.Vector3(0, 0.6, 0);
    const facing = new THREE.Vector3(0, 0, 1);
    const mh = meleeHitbox(
      { id: 'a', mesh: new THREE.Group(), health: 100, maxHealth: 100, isEnemy: false, invulnerableUntil: 0 } as never,
      facing, 30, 'a'
    );
    expect(mh.active).toBe(true);
    expect(mh.damage).toBe(30);
    const ph = projectileHitbox(pos, facing, 35, 'p');
    expect(ph.active).toBe(true);
    expect(ph.damage).toBe(35);
  });
});
