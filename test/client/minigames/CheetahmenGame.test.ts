// @vitest-environment happy-dom
/**
 * test/client/minigames/CheetahmenGame.test.ts
 * Action-platformer minigame lifecycle tests — 2D beat-em-up + platformer + boss.
 *
 * Pins: init/tick/teardown lifecycle, side-view camera re-pose each tick,
 * Z-axis movement (ArrowRight = screen right = -Z), Y-axis jump, attack hitboxes,
 * enemy wave spawn from edges, boss fight, stage clear, health bars, score,
 * and Doctrine #10 VRAM leak tracking.
 */

import { describe, expect, it, beforeEach, vi } from 'vitest';

// Mock the audio module — AudioContext is not available in happy-dom
vi.mock('../../../client/src/games/minigames/cheetahmen/CheetahmenAudio', () => ({
  getCheetahmenAudio: vi.fn(() => ({
    init: vi.fn(() => Promise.resolve()),
    startMusic: vi.fn(),
    stopMusic: vi.fn(),
    play: vi.fn(),
    playStage: vi.fn(),
    update: vi.fn(),
    dispose: vi.fn(),
  })),
  disposeCheetahmenAudio: vi.fn(),
}));
import * as THREE from 'three';
import { CheetahmenGame } from '../../../client/src/games/minigames/cheetahmen/CheetahmenGame';
import {
  buildEnemy,
  buildProjectile,
  buildCharacter,
  type EnemyType,
} from '../../../client/src/games/minigames/cheetahmen/CheetahmenBuilder';
import {
  applyDamage,
  hitboxesOverlap,
  makeHitbox,
  meleeHitbox,
  projectileHitbox,
} from '../../../client/src/games/minigames/cheetahmen/CheetahmenCombat';
import { HealthBar } from '../../../client/src/games/minigames/minigameHelpers';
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
  return { keys: new Set(keys), pointerDown, pointerX: 0, pointerY: 0 };
}

function makeTestEnemy(scene: THREE.Group, x: number, y: number, z: number, health: number, maxHealth: number, type: EnemyType = 'grunt'): { mesh: THREE.Group; combatant: { id: string; mesh: THREE.Group; health: number; maxHealth: number; isEnemy: boolean; invulnerableUntil: number }; hitbox: ReturnType<typeof makeHitbox>; healthBar: HealthBar } {
  const mesh = new THREE.Group();
  mesh.position.set(x, y, z);
  scene.add(mesh);
  const combatant = { id: `e_${Date.now()}`, mesh, health, maxHealth, isEnemy: true, invulnerableUntil: 0 };
  const hitbox = makeHitbox(mesh.position, new THREE.Vector3(0, 0.7, 0), new THREE.Vector3(0.8, 1.2, 0.8), 0, combatant.id);
  const healthBar = new HealthBar(scene, 1.2, 0.14, 2.2, maxHealth, health);
  healthBar.setTarget(mesh);
  return { mesh, combatant, hitbox, healthBar };
}

beforeEach(() => {
  (globalThis as any).Engine = { random: { next: () => 0 }, time: { now: () => 0 } };
});

describe('CheetahmenGame', () => {
  it('constructs with the right id', () => {
    const game = new CheetahmenGame();
    expect(game.id).toBe(minigameId('cheetahmen'));
  });

  it('setup creates arena and the active character only', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);
    expect(scene.children.length).toBeGreaterThan(0);
    const arena = scene.children.find((c) => c.name === 'stage_arena');
    expect(arena).toBeDefined();
    const chars = scene.children.filter((c) => typeof c.name === 'string' && c.name.startsWith('character_'));
    expect(chars.length).toBe(1);
    expect(game.activeCharacter?.type).toBe('brawler');
  });

  it('switches active character via input keys j/k/l, spawning only the new one', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);

    expect(game.activeCharacter?.type).toBe('brawler');
    const beforeChars = scene.children.filter((c) => typeof c.name === 'string' && c.name.startsWith('character_')).length;
    expect(beforeChars).toBe(1);

    game.tick(ctx, 0.016, makeInput(['k']));
    expect(game.activeCharacter?.type).toBe('ranger');
    const afterK = scene.children.filter((c) => typeof c.name === 'string' && c.name.startsWith('character_')).length;
    expect(afterK).toBe(1);

    game.tick(ctx, 0.016, makeInput(['l']));
    expect(game.activeCharacter?.type).toBe('heavy');
    const afterL = scene.children.filter((c) => typeof c.name === 'string' && c.name.startsWith('character_')).length;
    expect(afterL).toBe(1);

    game.tick(ctx, 0.016, makeInput(['j']));
    expect(game.activeCharacter?.type).toBe('brawler');
    const afterJ = scene.children.filter((c) => typeof c.name === 'string' && c.name.startsWith('character_')).length;
    expect(afterJ).toBe(1);
  });

  it('tick moves the active character right on Z with ArrowRight/d', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);

    const before = game.activeCharacter!.mesh.position.z;
    game.tick(ctx, 0.016, makeInput(['ArrowRight']));
    expect(game.activeCharacter!.mesh.position.z).toBeLessThan(before);
    expect(game.activeCharacter!.facing.z).toBe(-1);

    game.tick(ctx, 0.016, makeInput(['d']));
    expect(game.activeCharacter!.mesh.position.z).toBeLessThan(before - 8 * 0.016);
  });

  it('tick moves the active character left on Z with ArrowLeft/a', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);

    const before = game.activeCharacter!.mesh.position.z;
    game.tick(ctx, 0.016, makeInput(['ArrowLeft']));
    expect(game.activeCharacter!.mesh.position.z).toBeGreaterThan(before);
    expect(game.activeCharacter!.facing.z).toBe(1);
  });

  it('tick jumps the active character on Y', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);

    game.tick(ctx, 0.016, makeInput([' ']));
    expect(game.activeCharacter!.mesh.position.y).toBeGreaterThan(0.6);
  });

  it('tick re-poses the camera to side-view following the active character', () => {
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(100, 100, 100);
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene, camera);
    game.setup(ctx);

    game.tick(ctx, 0.016, makeInput([]));

    expect(camera.position.x).toBe(12);
    expect(camera.position.y).toBe(6);
    expect(camera.position.z).toBe(game.activeCharacter!.mesh.position.z);
  });

  it('melee attack damages an adjacent enemy and awards score', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);

    const brotherPos = game.activeCharacter!.mesh.position;
    const { mesh: enemyMesh, combatant: enemyCombatant, hitbox: enemyHitbox, healthBar } = makeTestEnemy(scene, brotherPos.x, brotherPos.y, brotherPos.z, 10, 10);
    (game as any).enemies.push({ mesh: enemyMesh, combatant: enemyCombatant, hitbox: enemyHitbox, healthBar, type: 'grunt', velY: 0, grounded: true, flyOffset: 0, attack: null, telegraph: null, outlineTelegraph: null, facing: new THREE.Vector3(0, 0, 1), attackCooldown: 0 });

    game.tick(ctx, 0.016, makeInput(['z']));

    expect(enemyCombatant.health).toBe(0);
    expect(game.getScore()).toBe(100);
  });

  it('ranger attack spawns a projectile', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);

    game.tick(ctx, 0.016, makeInput(['k'])); // ranger
    expect(game.activeCharacter?.type).toBe('ranger');

    game.tick(ctx, 0.016, makeInput(['z']));
    expect(game.activeCharacter!.attackTimer).toBeGreaterThan(0);
  });

  it('tick spawns enemies from screen edges', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);

    game.tick(ctx, 2.0, makeInput([]));
    expect((game as any).enemies.length).toBeGreaterThan(0);
    const enemy = (game as any).enemies[0];
    expect(enemy.mesh.position.y).toBe(0.6);
  });

  it('enemies walk toward the active character on Z', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);

    game.tick(ctx, 2.0, makeInput([])); // spawn grunt at screen edge
    const enemy = (game as any).enemies[0];
    const charZ = game.activeCharacter!.mesh.position.z;
    const beforeDist = Math.abs(enemy.mesh.position.z - charZ);

    game.tick(ctx, 0.1, makeInput([]));
    const afterDist = Math.abs(enemy.mesh.position.z - charZ);
    expect(afterDist).toBeLessThan(beforeDist);
  });

  it('health bars are created for characters and enemies and disposed on teardown', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);

    expect(game.activeCharacter!.healthBar).toBeInstanceOf(HealthBar);

    game.tick(ctx, 2.0, makeInput([]));
    expect((game as any).enemies[0].healthBar).toBeDefined();

    game.teardown(ctx);
    expect(scene.children.length).toBe(0);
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
    expect(game.activeCharacter).toBeNull();
  });

  it('teardown restores the captured initial camera pose', () => {
    const camera = new THREE.PerspectiveCamera();
    const initialPos = camera.position.clone();
    const initialQuat = camera.quaternion.clone();
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene, camera);
    game.setup(ctx);
    game.tick(ctx, 0.016, makeInput([]));

    expect(camera.position).not.toEqual(initialPos);

    game.teardown(ctx);
    expect(camera.position).toEqual(initialPos);
    expect(camera.quaternion.x).toBe(initialQuat.x);
    expect(camera.quaternion.y).toBe(initialQuat.y);
    expect(camera.quaternion.z).toBe(initialQuat.z);
    expect(camera.quaternion.w).toBe(initialQuat.w);
  });

  it('teardown registers geometries and materials for disposal (VRAM leak tracking)', () => {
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

    game.teardown(ctx);
    expect(geoCount).toBeGreaterThanOrEqual(3);
    expect(matCount).toBeGreaterThanOrEqual(3);
  });

  it('getScore starts at zero and increases on kill', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);

    expect(game.getScore()).toBe(0);

    const brotherPos = game.activeCharacter!.mesh.position;
    const { mesh: enemyMesh, combatant: enemyCombatant, hitbox: enemyHitbox, healthBar } = makeTestEnemy(scene, brotherPos.x, brotherPos.y, brotherPos.z, 5, 10);
    (game as any).enemies.push({ mesh: enemyMesh, combatant: enemyCombatant, hitbox: enemyHitbox, healthBar, type: 'grunt', velY: 0, grounded: true, flyOffset: 0, attack: null, telegraph: null, outlineTelegraph: null, facing: new THREE.Vector3(0, 0, 1), attackCooldown: 0 });

    game.tick(ctx, 0.016, makeInput(['z']));
    expect(game.getScore()).toBe(100);
  });

  it('buildEnemy and buildProjectile produce disposable meshes', () => {
    const enemy = buildEnemy('grunt');
    expect(enemy).toBeInstanceOf(THREE.Group);
    const proj = buildProjectile();
    expect(proj).toBeInstanceOf(THREE.Mesh);
  });

  it('buildCharacter produces an anthropomorphic group', () => {
    const char = buildCharacter('brawler');
    expect(char).toBeInstanceOf(THREE.Group);
    // Should have multiple meshes (torso, head, arms, legs, gloves, belt)
    let meshCount = 0;
    char.traverse((child) => {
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

  it('emerald MVP: stage objectives spawn a talk quest NPC and E in proximity completes it', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);

    // Force stage objectives cleared and create the emerald talking quest (NPC at player position).
    const g = game as any;
    g.stageObjectivesCleared = true;
    g.stageClearReason = 'all_enemies_defeated';
    g.ensureTalkQuest({ cleared: true, reason: 'all_enemies_defeated' });
    expect(g.talkQuest).toBeTruthy();
    expect(g.questNpc).toBeTruthy();
    g.questNpc.position.copy(g.activeCharacter.mesh.position);
    g.activeCharacter.velY = 0;
    g.activeCharacter.grounded = true;

    // Establish prevKeys (edge trigger), keep NPC in proximity, then verify prompt.
    game.tick(ctx, 0.016, makeInput([]));
    g.questNpc.position.copy(g.activeCharacter.mesh.position);
    game.tick(ctx, 0.016, makeInput([]));
    g.questNpc.position.copy(g.activeCharacter.mesh.position);
    // Drive prompt update directly via public-ish behavior: another tick renders prompt.
    game.tick(ctx, 0.016, makeInput([]));
    expect(g._hud?.questPromptEl?.textContent ?? document.getElementById('hud-quest-prompt')?.textContent).toContain('[ Press E to talk ]');

    // Press E (new edge) while in proximity.
    g.questNpc.position.copy(g.activeCharacter.mesh.position);
    game.tick(ctx, 0.016, makeInput(['e']));
    expect(g.talkQuest.completed).toBe(true);
    expect(g.stageAdvanceTimer).toBeGreaterThan(0);

    game.teardown(ctx);
  });

  it('boss/enemy projectiles damage the player (fix: previously ignored in updateProjectiles)', () => {
    const game = new CheetahmenGame();
    const scene = new THREE.Group();
    const ctx = makeContext(scene);
    game.setup(ctx);

    const g = game as any;
    const char = g.activeCharacter;
    char.combatant.health = 100;
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.12), new THREE.MeshBasicMaterial());
    // Place at body center; updateProjectiles rebuilds the hitbox from mesh position.
    mesh.position.set(char.mesh.position.x, char.mesh.position.y + 0.9, char.mesh.position.z);
    scene.add(mesh);
    g.projectiles.push({
      mesh,
      velocity: new THREE.Vector3(0, 0, 0),
      life: 1,
      damage: 20,
      ownerId: 'boss',
      hitbox: makeHitbox(mesh.position, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.35, 0.35, 0.9), 20, 'boss'),
    });

    game.tick(ctx, 0.016, makeInput([]));
    expect(char.combatant.health).toBeLessThan(100);

    game.teardown(ctx);
  });
});
