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
import { createBestAvailableInstance, createGltfInstance } from '@engine/2-systems/gameplay/systems/assets/GltfModelCache';
import { mat, glowMaterial } from '../visuals';
import { HealthBar } from '../minigameHelpers';
import {
  createAnvil,
  createWaterBarrel,
  createWoodenFence,
  createPlankRiverBridge,
  createSmithyProps,
} from '@engine/assets/props';
import { palette } from '@engine/assets/proceduralKit';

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
  hercules: 0xa8b45a,
  apollo: 0xb8b8b8,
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
  grunt: 0x8a6238,
  brute: 0x9a6a42,
  flyer: 0x6a6ab0,
  thug: 0x96604a,
  ninja: 0x5a5a7d,
};

/** Boss authored model key and scale. */
export const BOSS_MODEL_KEY = 'model_enemy_ancient_jungle_colossus';
export const BOSS_SCALE = 2.5;

/**
 * Arena theme colours per stage flavour — built from the ART_BIBLE palette
 * tokens in `assets/proceduralKit` (the one style owner), with only the
 * accent trim carrying per-stage flavour.
 */
export const ARENA_THEMES: Record<StageType, { ground: number; groundAlt: number; wall: number; accent: number }> = {
  'beat-em-up': { ground: palette.stoneMid, groundAlt: palette.stoneLight, wall: palette.stoneDark, accent: 0xff4444 },
  'platformer': { ground: palette.foliageMid, groundAlt: palette.foliageDark, wall: palette.stoneDark, accent: 0x44ff44 },
  'boss': { ground: palette.ironRust, groundAlt: palette.woodWarm, wall: palette.stoneDark, accent: 0xaa44ff },
  'end-boss': { ground: palette.stoneDark, groundAlt: palette.ironRust, wall: palette.stoneDark, accent: 0xff00ff },
  'water': { ground: palette.skyBlue, groundAlt: palette.skyTint, wall: palette.stoneDark, accent: 0x00ffff },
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
 *
 * Prefers the AUTHORED `.glb` (`createGltfInstance`); when it has not loaded
 * yet, falls back to the procedural template / primitive body (which also
 * kicks off the background load, so later spawns get the real mesh). The
 * body is NORMALIZED to `targetHeight` metres with its feet at the wrapper
 * origin — authored and fallback bodies have unrelated native units, and a
 * fixed per-type scale made a 1.8 m avatar import a 5.4 m giant. The wrapper
 * carries `userData.authoredBody` so callers can skip repainting authored
 * materials into one flat colour.
 */
function spawnModel(key: string, fallback: () => THREE.Object3D, targetHeight = 2): THREE.Group {
  const authored = createGltfInstance(key);
  let inner: THREE.Object3D;
  let kind: 'authored' | 'template' | 'fallback';
  if (authored) {
    inner = authored;
    kind = 'authored';
  } else {
    const best = createBestAvailableInstance(key);
    if (best) {
      inner = best;
      kind = 'template';
    } else {
      inner = fallback();
      kind = 'fallback';
    }
  }
  const root = new THREE.Group();
  root.userData.authoredBody = kind === 'authored';
  // Only our own primitive fallback may be repainted to a per-type colour:
  // authored GLBs carry artist materials and procedural templates carry
  // multi-part colours — flattening either to one swatch is what made every
  // body a same-colour silhouette.
  root.userData.bodyKind = kind;
  root.add(inner);

  const box = new THREE.Box3().setFromObject(inner);
  const size = box.getSize(new THREE.Vector3());
  const s = size.y > 0.01 ? targetHeight / size.y : 1;
  inner.scale.setScalar(s);
  inner.position.y -= box.min.y * s;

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

/** Shade a base colour by a lightness factor (multi-part bodies stay modelled, not silhouettes). */
function shade(color: number, f: number): number {
  const c = new THREE.Color(color).multiplyScalar(f);
  return ((Math.min(1, c.r) * 255) << 16) | ((Math.min(1, c.g) * 255) << 8) | (Math.min(1, c.b) * 255);
}

/** Primitive fallback body for a playable character (front faces +X). */
function characterBody(base: number): THREE.Group {
  const root = group();
  root.name = 'character_body';
  const dark = shade(base, 0.55);
  const mid = shade(base, 0.85);
  const light = shade(base, 1.15);
  for (const side of [-1, 1]) {
    const leg = box(0.16, 0.55, 0.18, dark);
    leg.position.set(0, 0.28, side * 0.14);
    root.add(leg);
    const boot = box(0.24, 0.1, 0.2, shade(base, 0.35));
    boot.position.set(0.04, 0.05, side * 0.14);
    root.add(boot);
    const arm = box(0.14, 0.5, 0.16, mid);
    arm.position.set(0, 1.02, side * 0.36);
    arm.rotation.x = side * 0.15;
    root.add(arm);
  }
  const torso = box(0.44, 0.62, 0.56, mid);
  torso.position.set(0, 1.0, 0);
  root.add(torso);
  const chest = box(0.5, 0.3, 0.62, light);
  chest.position.set(0.01, 1.22, 0);
  root.add(chest);
  const belt = box(0.48, 0.12, 0.6, shade(base, 0.35));
  belt.position.set(0, 0.72, 0);
  root.add(belt);
  const head = sphere(0.26, shade(base, 1.05));
  head.position.set(0, 1.62, 0);
  root.add(head);
  const cap = box(0.4, 0.12, 0.44, dark);
  cap.position.set(-0.03, 1.82, 0);
  root.add(cap);
  const nose = box(0.12, 0.1, 0.12, shade(base, 0.9));
  nose.position.set(0.26, 1.58, 0);
  root.add(nose);
  return root;
}

/** Build a playable character: authored avatar model with type colour and gear. */
export function buildCharacter(type: CharacterType): THREE.Group {
  const targetHeight = 1.1 * CHARACTER_SCALE[type];
  // Authored/template bodies carry their own palette; the fallback body is
  // built already coloured per character (shaded parts, not one swatch).
  const root = spawnModel('model_player_avatar', () => characterBody(CHARACTER_COLORS[type]), targetHeight);
  root.name = `character_${type}`;

  // Gear is placed in wrapper (world) units, scaled to the normalized body.
  const g = targetHeight / 1.91;
  if (type === 'aries') {
    const clubL = cylinder(0.06 * g, 0.5 * g, WOOD);
    clubL.position.set(-0.35 * g, 1.0 * g, 0.2 * g);
    clubL.rotation.z = 0.4;
    root.add(clubL);
    const clubR = cylinder(0.06 * g, 0.5 * g, WOOD);
    clubR.position.set(0.35 * g, 1.0 * g, 0.2 * g);
    clubR.rotation.z = -0.4;
    root.add(clubR);
  } else if (type === 'hercules') {
    const fistL = sphere(0.14 * g, SKIN);
    fistL.position.set(-0.42 * g, 1.0 * g, 0.3 * g);
    root.add(fistL);
    const fistR = sphere(0.14 * g, SKIN);
    fistR.position.set(0.42 * g, 1.0 * g, 0.3 * g);
    root.add(fistR);
    const club = cylinder(0.07 * g, 0.55 * g, WOOD);
    club.position.set(0, 0.85 * g, 0.35 * g);
    root.add(club);
  } else if (type === 'apollo') {
    const bow = cylinder(0.05 * g, 0.6 * g, METAL);
    bow.position.set(0.32 * g, 1.1 * g, 0);
    bow.rotation.z = -0.3;
    root.add(bow);
    const quiver = box(0.12 * g, 0.5 * g, 0.12 * g, WOOD);
    quiver.position.set(-0.32 * g, 1.05 * g, 0);
    root.add(quiver);
  }

  return root;
}

/** Primitive fallback body for an enemy: hunched, long arms, back spikes. */
function enemyBody(base: number): THREE.Group {
  const root = group();
  root.name = 'enemy_body';
  const dark = shade(base, 0.5);
  const mid = shade(base, 0.9);
  const light = shade(base, 1.25);
  for (const side of [-1, 1]) {
    const leg = box(0.15, 0.42, 0.17, dark);
    leg.position.set(-0.05, 0.21, side * 0.15);
    root.add(leg);
    const arm = box(0.13, 0.62, 0.15, mid);
    arm.position.set(0.18, 0.72, side * 0.34);
    arm.rotation.z = -0.35;
    root.add(arm);
    const claw = cone(0.09, 0.22, light);
    claw.position.set(0.34, 0.42, side * 0.36);
    claw.rotation.x = Math.PI;
    root.add(claw);
  }
  const torso = box(0.46, 0.55, 0.58, mid);
  torso.position.set(0, 0.78, 0);
  torso.rotation.z = -0.18;
  root.add(torso);
  const head = sphere(0.22, shade(base, 1.05));
  head.position.set(0.22, 1.08, 0);
  root.add(head);
  const jaw = box(0.26, 0.1, 0.24, dark);
  jaw.position.set(0.38, 0.98, 0);
  root.add(jaw);
  for (let i = 0; i < 3; i += 1) {
    const spike = cone(0.07, 0.28, light);
    spike.position.set(-0.18 + i * 0.02, 1.02 + i * 0.06, -0.18 + i * 0.18);
    spike.rotation.z = 0.5;
    root.add(spike);
  }
  return root;
}

/** Small cone helper for claws/spikes/horns. */
function cone(r: number, h: number, color: number): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.ConeGeometry(r, h, 6), material(color));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** Build an enemy: authored model keyed by archetype, coloured per type. */
export function buildEnemy(type: EnemyType): THREE.Group {
  const root = spawnModel(ENEMY_MODEL_KEYS[type], () => enemyBody(ENEMY_COLORS[type]), 2.3);
  root.name = `enemy_${type}`;
  return root;
}

/** Primitive fallback body for the boss: massive torso, horned head, thick arms. */
function bossBody(): THREE.Group {
  const root = group();
  root.name = 'boss_body';
  const base = 0x4a3040;
  const dark = shade(base, 0.55);
  const mid = shade(base, 0.95);
  const light = shade(base, 1.3);
  for (const side of [-1, 1]) {
    const leg = box(0.3, 0.7, 0.34, dark);
    leg.position.set(0, 0.35, side * 0.28);
    root.add(leg);
    const arm = box(0.26, 0.95, 0.3, mid);
    arm.position.set(0.08, 1.15, side * 0.62);
    arm.rotation.x = side * 0.12;
    root.add(arm);
    const fist = sphere(0.22, light);
    fist.position.set(0.12, 0.68, side * 0.68);
    root.add(fist);
    const horn = cone(0.09, 0.4, 0xe8dcc0);
    horn.position.set(-0.05, 2.32, side * 0.3);
    horn.rotation.x = side * -0.7;
    root.add(horn);
  }
  const torso = box(0.85, 1.05, 1.05, mid);
  torso.position.set(0, 1.3, 0);
  root.add(torso);
  const chest = box(0.92, 0.45, 1.12, light);
  chest.position.set(0.02, 1.62, 0);
  root.add(chest);
  const head = sphere(0.34, shade(base, 1.1));
  head.position.set(0.05, 2.12, 0);
  root.add(head);
  const jaw = box(0.42, 0.16, 0.4, dark);
  jaw.position.set(0.3, 1.98, 0);
  root.add(jaw);
  return root;
}

/** Build the boss: authored colossus model normalized to boss height. */
export function buildBoss(type: string): THREE.Group {
  const root = spawnModel(BOSS_MODEL_KEY, bossBody, 5);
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

  // Tiled ground plates along the stage's progression axis: X for
  // beat-em-up/boss, Z for platformer (whose platforms climb toward +Z —
  // an X-only floor left the whole platformer course floating over void).
  const alongZ = stageType === 'platformer';
  let plateIndex = 0;
  for (let t = -half; t < half; t += plate) {
    // Alternating ground/groundAlt plates — a readable tile checkerboard
    // instead of one flat slab colour. Platformer plates span the full
    // walkable width (the player roams X across the strip).
    const p = alongZ
      ? box(plate * 3.5, 0.6, plate, plateIndex % 2 === 0 ? theme.ground : theme.groundAlt)
      : box(plate, 0.6, plate, plateIndex % 2 === 0 ? theme.ground : theme.groundAlt);
    plateIndex += 1;
    if (alongZ) p.position.set(0, 0.3, t + plate / 2);
    else p.position.set(t + plate / 2, 0.3, 0);
    p.name = 'ground_plate';
    root.add(p);
  }

  const wallH = 6;
  const endBox = (sizeA: number, sizeB: number) =>
    alongZ ? box(sizeA, wallH, sizeB, theme.wall) : box(sizeB, wallH, sizeA, theme.wall);
  const endPos = (at: number) => (alongZ ? new THREE.Vector3(0, wallH / 2, at) : new THREE.Vector3(at, wallH / 2, 0));

  // Start wall and end wall (with door) at the two ends of the axis.
  const leftWall = endBox(plate, 0.8);
  leftWall.position.copy(endPos(-half + 0.4));
  root.add(leftWall);
  const leftTrim = alongZ ? box(plate + 0.1, 0.3, 0.9, theme.accent) : box(0.9, 0.3, plate + 0.1, theme.accent);
  leftTrim.position.copy(endPos(-half + 0.4));
  leftTrim.position.y = 0.3;
  root.add(leftTrim);

  const rightWall = endBox(plate, 0.8);
  rightWall.position.copy(endPos(half - 0.4));
  root.add(rightWall);
  const rightTrim = alongZ ? box(plate + 0.1, 0.3, 0.9, theme.accent) : box(0.9, 0.3, plate + 0.1, theme.accent);
  rightTrim.position.copy(endPos(half - 0.4));
  rightTrim.position.y = 0.3;
  root.add(rightTrim);

  // Door at the far end — a dark slab on the end wall where the player exits.
  const door = alongZ ? box(plate * 0.6, wallH * 0.6, 0.8, 0x1a1a1a) : box(0.8, wallH * 0.6, plate * 0.6, 0x1a1a1a);
  door.position.copy(endPos(half - 0.2));
  door.position.y = wallH * 0.3;
  door.name = 'stage_door';
  root.add(door);

  // Corner pillars at each end.
  const pillarH = 8;
  for (const ct of [-half, half]) {
    const pillar = box(0.8, pillarH, 0.8, theme.wall);
    if (alongZ) pillar.position.set(0, pillarH / 2, ct);
    else pillar.position.set(ct, pillarH / 2, 0);
    pillar.name = 'pillar';
    root.add(pillar);
  }

  // Skyline backdrop behind the play strip: deterministic varied towers
  // (hash by index — same skyline every load) in ART_BIBLE stone tones,
  // with accent banners hung on the taller ones. Without it the strip
  // floats in an empty gradient.
  const hash = (i: number) => {
    const v = Math.sin(i * 12.9898 + half) * 43758.5453;
    return v - Math.floor(v);
  };
  let towerIndex = 0;
  for (let t = -half - 4; t < half + 4; t += 4.4) {
    const h = 3 + hash(towerIndex) * 5.5;
    const towerColor = towerIndex % 2 === 0 ? palette.stoneDark : palette.stoneMid;
    const tower = alongZ ? box(1.4, h, 3.4, towerColor) : box(3.4, h, 1.4, towerColor);
    if (alongZ) tower.position.set(-8, h / 2, t);
    else tower.position.set(t, h / 2, -7);
    tower.name = 'skyline_tower';
    root.add(tower);
    if (h > 6.2) {
      const banner = alongZ ? box(0.15, 1.8, 0.8, theme.accent) : box(0.8, 1.8, 0.15, theme.accent);
      if (alongZ) banner.position.set(-7.2, h - 1.1, t);
      else banner.position.set(t, h - 1.1, -6.2);
      banner.name = 'skyline_banner';
      root.add(banner);
    }
    towerIndex += 1;
  }

  // Curb trim along the camera-side edge of the strip.
  const curb = alongZ ? box(0.5, 0.35, size, palette.stoneLight) : box(size, 0.35, 0.5, palette.stoneLight);
  if (alongZ) curb.position.set(3.2, 0.17, 0);
  else curb.position.set(0, 0.17, 3.2);
  curb.name = 'arena_curb';
  root.add(curb);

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

/** Soft round contact shadow that grounds a body on the floor plates. */
export function buildBlobShadow(radius: number): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.CircleGeometry(radius, 20),
    new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false }),
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.name = 'blob_shadow';
  mesh.renderOrder = 1;
  return mesh;
}

/** Melee swing arc flash (torus segment facing the camera plane). */
export function buildSwingArc(color: number): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.TorusGeometry(0.95, 0.07, 6, 14, Math.PI * 0.85),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false }),
  );
  mesh.name = 'swing_arc';
  mesh.renderOrder = 2;
  return mesh;
}

/** Build a hit-flash sphere (glow). */
export function buildHitFlash(color: number): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.3, 12, 12), glowMaterial(color));
  mesh.name = 'hit_flash';
  return mesh;
}

/** Type-only imports retained for the module's type contract. */