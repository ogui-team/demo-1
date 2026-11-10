/**
 * 2-systems/minigames/cheetahmen/CheetahmenBuilder.ts
 * Procedural model builder for The Cheetahmen minigame.
 *
 * All geometry is built from three.js primitives (Box, Cylinder, Sphere,
 * ExtrudedGeometry, CanvasTexture). No external model files.
 */

import * as THREE from 'three';

export type BrotherType = 'aries' | 'hercules' | 'apollo';
export type EnemyType = 'dog' | 'boss';
export type WeaponType = 'clubs' | 'fists' | 'crossbow';

const WOOD = 0x8b5a2b;
const METAL = 0x555555;
const CHEETAH_SPOT = 0x3d2b1f;
const CHEETAH_FUR = 0xdda055;
const SKIN = 0xe0ac69;
const EYE_WHITE = 0xffffff;
const EYE = 0x000000;
const SAVANNA_GRASS = 0x8fbc8f;
const LAB_FLOOR = 0x222222;

function material(color: number, opts?: Record<string, unknown>): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ color, ...opts });
}

function box(sx: number, sy: number, sz: number, color: number): THREE.Mesh {
  const geo = new THREE.BoxGeometry(sx, sy, sz);
  const mat = material(color);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function cylinder(r: number, h: number, color: number, segs = 8): THREE.Mesh {
  const geo = new THREE.CylinderGeometry(r, r, h, segs);
  const mat = material(color);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function sphere(r: number, color: number, segs = 12): THREE.Mesh {
  const geo = new THREE.SphereGeometry(r, segs, segs);
  const mat = material(color);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function group(): THREE.Group {
  const g = new THREE.Group();
  g.castShadow = true;
  return g;
}

function disposeMesh(mesh: THREE.Mesh): void {
  (mesh.geometry as THREE.BufferGeometry).dispose();
  (mesh.material as THREE.Material).dispose();
}

function disposeGroup(root: THREE.Group): void {
  root.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      disposeMesh(child);
    }
  });
}

/** Build the savanna-to-lab arena floor with tiles and walls. */
export function buildArena(size = 40): THREE.Group {
  const root = group();
  root.name = 'cheetahmen_arena';

  const tileSize = 2;
  const half = size / 2;
  const grassMat = material(SAVANNA_GRASS);
  const dirtMat = material(0x6b4f2e);
  const wallMat = material(0x4a3f35);

  for (let x = -half; x < half; x += tileSize) {
    for (let z = -half; z < half; z += tileSize) {
      const tile = box(tileSize, 0.1, tileSize, SAVANNA_GRASS);
      tile.position.set(x + tileSize / 2, 0, z + tileSize / 2);
      root.add(tile);
    }
  }

  const wallH = 3;
  const wallThick = 0.6;
  const walls: [number, number, number, number][] = [
    [-half, wallH / 2, size, wallThick],
    [half, wallH / 2, size, wallThick],
    [-half, wallH / 2, wallThick, size],
    [half, wallH / 2, wallThick, size],
  ];
  for (const [x, y, w, d] of walls) {
    const wMesh = box(w, wallH, d, 0x4a3f35);
    wMesh.position.set(x, y, 0);
    root.add(wMesh);
  }

  const labWall = box(size * 0.6, wallH, wallThick, LAB_FLOOR);
  labWall.position.set(0, wallH / 2, half - 1);
  root.add(labWall);

  const door = box(3, wallH * 0.7, 0.1, 0x1a1a1a);
  door.position.set(0, wallH * 0.35, half - 0.55);
  root.add(door);

  grassMat.dispose();
  dirtMat.dispose();
  wallMat.dispose();

  return root;
}

/** Build a cheetah brother group: head, body, limbs, tail, spots. */
export function buildBrother(type: BrotherType): THREE.Group {
  const root = group();
  root.name = `cheetahmen_${type}`;

  const fur = material(CHEETAH_FUR);
  const spot = material(CHEETAH_SPOT);

  const scaleAries = 1.0;
  const scaleHerc = 1.25;
  const scaleApollo = 1.05;
  const s = type === 'hercules' ? scaleHerc : type === 'apollo' ? scaleApollo : scaleAries;

  // Body
  const body = box(0.7 * s, 0.9 * s, 1.4 * s, CHEETAH_FUR);
  body.position.set(0, 0.9 * s, 0);
  root.add(body);

  // Head
  const head = box(0.5 * s, 0.5 * s, 0.6 * s, CHEETAH_FUR);
  head.position.set(0, 1.55 * s, 0.55 * s);
  root.add(head);

  // Snout
  const snout = box(0.3 * s, 0.3 * s, 0.4 * s, SKIN);
  snout.position.set(0, 1.45 * s, 0.95 * s);
  root.add(snout);

  // Eyes
  const lEye = sphere(0.08 * s, EYE_WHITE);
  lEye.position.set(-0.18 * s, 1.6 * s, 1.0 * s);
  root.add(lEye);
  const rEye = sphere(0.08 * s, EYE_WHITE);
  rEye.position.set(0.18 * s, 1.6 * s, 1.0 * s);
  root.add(rEye);
  const lp = sphere(0.04 * s, EYE);
  lp.position.set(-0.18 * s, 1.6 * s, 1.1 * s);
  root.add(lp);
  const rp = sphere(0.04 * s, EYE);
  rp.position.set(0.18 * s, 1.6 * s, 1.1 * s);
  root.add(rp);

  // Ears
  const lEar = cylinder(0.1 * s, 0.3 * s, CHEETAH_FUR);
  lEar.position.set(-0.22 * s, 1.85 * s, 0.3 * s);
  lEar.rotation.z = 0.4;
  root.add(lEar);
  const rEar = cylinder(0.1 * s, 0.3 * s, CHEETAH_FUR);
  rEar.position.set(0.22 * s, 1.85 * s, 0.3 * s);
  rEar.rotation.z = -0.4;
  root.add(rEar);

  // Legs
  const legH = 0.9 * s;
  const legW = 0.22 * s;
  const flLeg = box(legW, legH, legW, CHEETAH_FUR);
  flLeg.position.set(-0.25 * s, 0.45 * s, -0.5 * s);
  root.add(flLeg);
  const frLeg = box(legW, legH, legW, CHEETAH_FUR);
  frLeg.position.set(0.25 * s, 0.45 * s, -0.5 * s);
  root.add(frLeg);
  const blLeg = box(legW, legH, legW, CHEETAH_FUR);
  blLeg.position.set(-0.25 * s, 0.45 * s, 0.5 * s);
  root.add(blLeg);
  const brLeg = box(legW, legH, legW, CHEETAH_FUR);
  brLeg.position.set(0.25 * s, 0.45 * s, 0.5 * s);
  root.add(brLeg);

  // Tail
  const tail = cylinder(0.08 * s, 0.8 * s, CHEETAH_FUR);
  tail.position.set(0, 0.95 * s, -0.75 * s);
  tail.rotation.x = 0.6;
  root.add(tail);

  // Spots
  const rand = () => {
    const e = (globalThis as { Engine?: { random?: { next?: () => number } } }).Engine;
    return e?.random?.next ? e.random.next() : Math.random();
  };
  for (let i = 0; i < 6; i++) {
    const sp = sphere(0.12 * s, CHEETAH_SPOT);
    sp.position.set(
      (rand() - 0.5) * 0.6 * s,
      0.9 * s + (rand() * 0.6) * s,
      -0.4 * s + rand() * 1.2 * s,
    );
    root.add(sp);
  }

  // Type-specific gear
  if (type === 'aries') {
    const clubL = cylinder(0.06 * s, 0.5 * s, WOOD);
    clubL.position.set(-0.45 * s, 1.45 * s, 0);
    clubL.rotation.z = 0.5;
    root.add(clubL);
    const clubR = cylinder(0.06 * s, 0.5 * s, WOOD);
    clubR.position.set(0.45 * s, 1.45 * s, 0);
    clubR.rotation.z = -0.5;
    root.add(clubR);
  } else if (type === 'apollo') {
    const bow = cylinder(0.04 * s, 0.9 * s, METAL);
    bow.position.set(0.35 * s, 1.35 * s, 0);
    bow.rotation.z = 0.3;
    root.add(bow);
  }

  fur.dispose();
  spot.dispose();

  return root;
}

/** Build weapons held by the active brother. */
export function buildWeapon(type: WeaponType): THREE.Group {
  const root = group();
  root.name = `cheetahmen_weapon_${type}`;

  const wood = material(WOOD);
  const metal = material(METAL);
  const arrowMat = material(0xaa0000);

  if (type === 'clubs') {
    const clubL = cylinder(0.08, 0.6, WOOD);
    clubL.position.set(-0.25, 0, 0);
    clubL.rotation.z = 0.4;
    root.add(clubL);
    const clubR = cylinder(0.08, 0.6, WOOD);
    clubR.position.set(0.25, 0, 0);
    clubR.rotation.z = -0.4;
    root.add(clubR);
  } else if (type === 'crossbow') {
    const stock = box(0.1, 0.1, 0.7, METAL);
    stock.position.set(0, 0, 0.35);
    root.add(stock);
    const bow = cylinder(0.05, 0.6, METAL);
    bow.position.set(0, 0, 0);
    bow.rotation.z = 1.57;
    root.add(bow);
    const bolt = cylinder(0.03, 0.25, 0xaa0000);
    bolt.position.set(0, 0, 0.7);
    root.add(bolt);
  }

  wood.dispose();
  metal.dispose();
  arrowMat.dispose();

  return root;
}

/** Build an enemy minion (dog soldier or boss). */
export function buildEnemy(type: EnemyType): THREE.Group {
  const root = group();
  root.name = `cheetahmen_enemy_${type}`;

  const fur = material(0x5a3d2b);
  const metal = material(METAL);
  const s = type === 'boss' ? 1.5 : 1.0;

  const body = box(0.6 * s, 0.7 * s, 1.0 * s, 0x5a3d2b);
  body.position.set(0, 0.8 * s, 0);
  root.add(body);
  const head = box(0.35 * s, 0.35 * s, 0.35 * s, 0x5a3d2b);
  head.position.set(0, 1.25 * s, 0.45 * s);
  root.add(head);
  const legL = box(0.15 * s, 0.6 * s, 0.15 * s, 0x5a3d2b);
  legL.position.set(-0.2 * s, 0.3 * s, -0.2 * s);
  root.add(legL);
  const legR = box(0.15 * s, 0.6 * s, 0.15 * s, 0x5a3d2b);
  legR.position.set(0.2 * s, 0.3 * s, -0.2 * s);
  root.add(legR);

  if (type === 'boss') {
    const pauldronL = box(0.25 * s, 0.3 * s, 0.25 * s, METAL);
    pauldronL.position.set(-0.4 * s, 1.0 * s, 0);
    root.add(pauldronL);
    const pauldronR = box(0.25 * s, 0.3 * s, 0.25 * s, METAL);
    pauldronR.position.set(0.4 * s, 1.0 * s, 0);
    root.add(pauldronR);
  }

  fur.dispose();
  metal.dispose();

  return root;
}

/** Build a projectile (arrow/bolt). */
export function buildProjectile(): THREE.Mesh {
  const geo = new THREE.CylinderGeometry(0.03, 0.03, 0.4, 6);
  const mat = material(0xaa0000);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  return mesh;
}

export { disposeMesh, disposeGroup };
