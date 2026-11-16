/**
 * client/src/games/minigames/cheetahmen/CheetahmenBuilder.ts
 * Procedural model builders for the Cheetahmen minigame.
 *
 * Every body is either a registered authored model (via createBestAvailableInstance)
 * or a deterministic primitive fallback. No Math.random, no catch-all type
 * branches: every switch enumerates every kind and throws on the residual.
 */

import * as THREE from 'three';
import type { CharacterType, EnemyType, StageType, EnginePropKind, StageDef, Hitbox } from './CheetahmenTypes';
import { createBestAvailableInstance } from '@engine/2-systems/gameplay/systems/assets/GltfModelCache';
import { mat, glowMaterial } from '../visuals';
import { HealthBar } from '../minigameHelpers';
import {
  createAnvil,
  createWaterBarrel,
  createWoodenFence,
  createPlankRiverBridge,
  createSmithyProps,
} from '@engine/assets/props';

/** Arcade palette. */
export const WOOD = 0x8b5a2b;
export const METAL = 0x555555;
export const STONE = 0x6b7a8c;
export const GOLD = 0xffd700;
export const SKIN = 0xe0ac69;
export const GROUND = 0x6a7a6a;
export const GROUND_ALT = 0x4a5a4a;
export const WALL = 0x3a3028;
export const WATER = 0x1a4a8a;
export const NEON_RED = 0xff0000;
export const NEON_CYAN = 0x00ffff;
export const NEON_GREEN = 0x00ff00;
export const NEON_PURPLE = 0x8a2be2;

/** Per-character body colour. */
export const CHARACTER_COLORS: Record<CharacterType, number> = {
  aries: 0xcfae82,
  hercules: 0x7a7a2f,
  apollo: 0xaaaaaa,
};

/** Per-character authored-model scale. */
export const CHARACTER_SCALE: Record<CharacterType, number> = {
  aries: 3,
  hercules: 3.3,
  apollo: 2.85,
};

/** Authored model key per enemy archetype. */
export const ENEMY_MODEL_KEYS: Record<EnemyType, string> = {
  grunt: 'model_enemy_shadow_jaguar',
  brute: 'model_enemy_tiki_witchdoctor',
  flyer: 'model_enemy_winged_stalker',
  thug: 'model_enemy_shadow_jaguar',
  ninja: 'model_enemy_shadow_jaguar',
};

/** Fallback colour per enemy archetype (used when no authored model loads). */
const ENEMY_COLORS: Record<EnemyType, number> = {
  grunt: 0x2a1a0f,
  brute: 0x5a3d2b,
  flyer: 0x4a4a6a,
  thug: 0x3a2a2a,
  ninja: 0x1a1a2a,
};

/** Boss authored model key and scale. */
export const BOSS_MODEL_KEY = 'model_enemy_ancient_jungle_colossus';
export const BOSS_SCALE = 2.5;

/** Arena theme colours per stage flavour. */
export const ARENA_THEMES: Record<StageType, { ground: number; groundAlt: number; wall: number; accent: number }> = {
  'beat-em-up': { ground: 0x6b8a4a, groundAlt: 0x5a7a4a, wall: 0x4a3a2a, accent: 0xff4444 },
  'platformer': { ground: 0x8b9a8c, groundAlt: 0x7a8a7c, wall: 0x4a5a6a, accent: 0x44ff44 },
  'boss': { ground: 0x6a3a2a, groundAlt: 0x5a2a1a, wall: 0x2a1a1a, accent: 0xaa44ff },
  'end-boss': { ground: 0x2a1a3a, groundAlt: 0x1a0a2a, wall: 0x150a15, accent: 0xff00ff },
  'water': { ground: 0x1a4a8a, groundAlt: 0x153a6a, wall: 0x1a2a4a, accent: 0x00ffff },
};

/** Structural material (lambert, flat). */
function material(color: number): THREE.MeshLambertMaterial {
  return mat(color, true) as THREE.MeshLambertMaterial;
}

/** Box mesh, casts and receives shadows. */
function box(sx: number, sy: number, sz: number, color: number): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), material(color));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** Cylinder mesh, casts and receives shadows. */
function cylinder(r: number, h: number, color: number, segs = 8): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, segs), material(color));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** Sphere mesh, casts and receives shadows. */
function sphere(r: number, color: number, segs = 12): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(r, segs, segs), material(color));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** Empty shadow-casting group. */
function group(): THREE.Group {
  const g = new THREE.Group();
  g.castShadow = true;
  return g;
}

/**
 * Spawn a registered model by key with a primitive fallback.
 * The instance is scaled, wrapped in a Group when necessary, and every mesh
 * is set to cast and receive shadows.
 */
function spawnModel(key: string, fallback: () => THREE.Object3D, scale = 1): THREE.Group {
  const model = createBestAvailableInstance(key) ?? fallback();
  const root = model instanceof THREE.Group ? model : new THREE.Group();
  if (!(model instanceof THREE.Group)) root.add(model);
  root.scale.setScalar(scale);
  root.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.castShadow = true;
      child.receiveShadow = true;
    }
  });
  return root;
}

/** Dispose a mesh's geometry and material. */
export function disposeMesh(mesh: THREE.Mesh): void {
  mesh.geometry.dispose();
  const mat = mesh.material;
  if (Array.isArray(mat)) { for (const m of mat) m.dispose(); } else { mat.dispose(); }
}

/** Dispose every mesh under an object. */
export function disposeGroup(root: THREE.Object3D): void {
  root.traverse((child) => {
    if (child instanceof THREE.Mesh) disposeMesh(child);
  });
}

/** Register a mesh's geometry and material for teardown. */
function registerMeshTeardown(ctx: { registerTeardown(target: unknown): () => void }, mesh: THREE.Mesh): void {
  ctx.registerTeardown(mesh.geometry);
  ctx.registerTeardown(mesh.material);
}

/** Register every mesh under an object for teardown. */
export function registerGroupTeardown(ctx: { registerTeardown(target: unknown): () => void }, root: THREE.Object3D): void {
  root.traverse((child) => {
    if (child instanceof THREE.Mesh) registerMeshTeardown(ctx, child);
  });
}

/** Repaint every mesh under a root to a single colour. */
function paintMeshes(root: THREE.Object3D, color: number): void {
  root.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.material = material(color);
    }
  });
}

/** Primitive fallback body for a playable character. */
function characterBody(): THREE.Group {
  const root = group();
  root.name = 'character_body';
  const torso = box(0.5, 0.8, 0.6, SKIN);
  torso.position.set(0, 1.05, 0);
  root.add(torso);
  const head = sphere(0.26, SKIN);
  head.position.set(0, 1.65, 0.15);
  root.add(head);
  return root;
}

/** Build a playable character: authored avatar model with type colour and gear. */
export function buildCharacter(type: CharacterType): THREE.Group {
  const root = spawnModel('model_player_avatar', characterBody, CHARACTER_SCALE[type]);
  root.name = `character_${type}`;
  paintMeshes(root, CHARACTER_COLORS[type]);

  if (type === 'aries') {
    const clubL = cylinder(0.06, 0.5, WOOD);
    clubL.position.set(-0.35, 1.0, 0.2);
    clubL.rotation.z = 0.4;
    root.add(clubL);
    const clubR = cylinder(0.06, 0.5, WOOD);
    clubR.position.set(0.35, 1.0, 0.2);
    clubR.rotation.z = -0.4;
    root.add(clubR);
  } else if (type === 'hercules') {
    const fistL = sphere(0.14, SKIN);
    fistL.position.set(-0.42, 1.0, 0.3);
    root.add(fistL);
    const fistR = sphere(0.14, SKIN);
    fistR.position.set(0.42, 1.0, 0.3);
    root.add(fistR);
    const club = cylinder(0.07, 0.55, WOOD);
    club.position.set(0, 0.85, 0.35);
    root.add(club);
  } else if (type === 'apollo') {
    const bow = cylinder(0.05, 0.6, METAL);
    bow.position.set(0.32, 1.1, 0);
    bow.rotation.z = -0.3;
    root.add(bow);
    const quiver = box(0.12, 0.5, 0.12, WOOD);
    quiver.position.set(-0.32, 1.05, 0);
    root.add(quiver);
  }

  return root;
}

/** Primitive fallback body for an enemy. */
function enemyBody(): THREE.Group {
  const root = group();
  root.name = 'enemy_body';
  const body = box(0.5, 0.6, 0.7, ENEMY_COLORS.grunt);
  body.position.set(0, 0.6, 0);
  root.add(body);
  const head = sphere(0.2, ENEMY_COLORS.grunt);
  head.position.set(0, 1.0, 0.15);
  root.add(head);
  return root;
}

/** Build an enemy: authored model keyed by archetype, coloured per type. */
export function buildEnemy(type: EnemyType): THREE.Group {
  const root = spawnModel(ENEMY_MODEL_KEYS[type], enemyBody, 1);
  root.name = `enemy_${type}`;
  paintMeshes(root, ENEMY_COLORS[type]);
  return root;
}

/** Primitive fallback body for the boss. */
function bossBody(): THREE.Group {
  const root = group();
  root.name = 'boss_body';
  const body = box(0.9, 1.1, 0.9, 0x3a2a2a);
  body.position.set(0, 1.1, 0);
  root.add(body);
  const head = sphere(0.35, 0x2a1a2a);
  head.position.set(0, 1.9, 0.2);
  root.add(head);
  return root;
}

/** Build the boss: authored colossus model at boss scale. */
export function buildBoss(type: string): THREE.Group {
  const root = spawnModel(BOSS_MODEL_KEY, bossBody, BOSS_SCALE);
  root.name = `boss_${type}`;
  return root;
}

/** Build a projectile mesh (cylinder, neon cyan). */
export function buildProjectile(): THREE.Mesh {
  const mesh = cylinder(0.05, 0.3, NEON_CYAN);
  mesh.name = 'projectile';
  return mesh;
}

/** Build a static prop crate (box, wood colour). */
export function buildProp(x: number, y: number, z: number, w: number, h: number, d: number): THREE.Mesh {
  const crate = box(w, h, d, WOOD);
  crate.position.set(x, y, z);
  crate.name = 'prop_crate';
  return crate;
}

/** Build an engine procedural prop by kind. Throws on unknown kind. */
export function buildEngineProp(kind: EnginePropKind): THREE.Group {
  const root = group();
  root.name = `engine_prop_${kind}`;
  let inner: THREE.Group;
  switch (kind) {
    case 'anvil':
      inner = createAnvil();
      break;
    case 'barrel':
      inner = createWaterBarrel();
      break;
    case 'fence':
      inner = createWoodenFence();
      break;
    case 'bridge':
      inner = createPlankRiverBridge();
      break;
    case 'smithy':
      inner = createSmithyProps();
      break;
    default:
      throw new Error(`[CheetahmenBuilder] Unknown engine prop kind "${kind}".`);
  }
  inner.name = `engine_prop_${kind}_inner`;
  root.add(inner);
  return root;
}

/** Build the stage arena: tiled ground, four walls, corner pillars, accent trim. */
export function buildArena(size = 32, stageType: StageType = 'beat-em-up'): THREE.Group {
  const root = group();
  root.name = 'stage_arena';

  const theme = ARENA_THEMES[stageType];
  const plate = 4;
  const half = size / 2;

  // Tiled ground plates — a 2D strip along X (Double Dragon style), not a 3D grid.
  for (let x = -half; x < half; x += plate) {
    const p = box(plate, 0.6, plate, theme.ground);
    p.position.set(x + plate / 2, 0.3, 0);
    p.name = 'ground_plate';
    root.add(p);
  }

  const wallH = 6;

  // Left wall (stage start) and right wall (stage end with door).
  const leftWall = box(0.8, wallH, plate, theme.wall);
  leftWall.position.set(-half + 0.4, wallH / 2, 0);
  root.add(leftWall);
  const leftTrim = box(0.9, 0.3, plate + 0.1, theme.accent);
  leftTrim.position.set(-half + 0.4, 0.3, 0);
  root.add(leftTrim);

  const rightWall = box(0.8, wallH, plate, theme.wall);
  rightWall.position.set(half - 0.4, wallH / 2, 0);
  root.add(rightWall);
  const rightTrim = box(0.9, 0.3, plate + 0.1, theme.accent);
  rightTrim.position.set(half - 0.4, 0.3, 0);
  root.add(rightTrim);

  // Door at the right end (+X) — a gap in the right wall where the player exits.
  const door = box(0.8, wallH * 0.6, plate * 0.6, 0x1a1a1a);
  door.position.set(half - 0.2, wallH * 0.3, 0);
  door.name = 'stage_door';
  root.add(door);

  // Corner pillars at each end.
  const pillarH = 8;
  for (const cx of [-half, half]) {
    const pillar = box(0.8, pillarH, 0.8, theme.wall);
    pillar.position.set(cx, pillarH / 2, 0);
    pillar.name = 'pillar';
    root.add(pillar);
  }

  return root;
}

/** Build a telegraph ring (glow, laid flat on the ground). */
export function buildTelegraph(x: number, y: number, z: number, radius: number): THREE.Mesh {
  const geo = new THREE.RingGeometry(radius * 0.7, radius, 32);
  const mesh = new THREE.Mesh(geo, glowMaterial(NEON_CYAN));
  mesh.position.set(x, y, z);
  mesh.rotation.x = -Math.PI / 2;
  mesh.name = 'telegraph';
  return mesh;
}

/** Build a hit-flash sphere (glow). */
export function buildHitFlash(color: number): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.3, 12, 12), glowMaterial(color));
  mesh.name = 'hit_flash';
  return mesh;
}

/** Type-only imports retained for the module's type contract. */