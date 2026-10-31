import * as THREE from 'three';

const WOOD = 0x6b4a2b;
const WOOD_DARK = 0x3f2a16;
const STONE = 0x7a7a7a;
const IRON = 0x3a3a3f;
const WATER = 0x3a6fa0;
const BARREL_WOOD = 0x5c3a20;

function mat(color: number): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ color, flatShading: true });
}

function box(w: number, h: number, d: number, color: number): THREE.Mesh {
  return new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color));
}

function cyl(rt: number, rb: number, h: number, seg: number, color: number): THREE.Mesh {
  return new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat(color));
}

export function createAnvil(): THREE.Group {
  const group = new THREE.Group();

  const base = box(1.4, 0.25, 0.6, STONE);
  base.position.y = 0.125;
  group.add(base);

  const body = box(1.0, 0.35, 0.5, IRON);
  body.position.y = 0.425;
  group.add(body);

  const horn = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.7, 8), mat(IRON));
  horn.rotation.z = -Math.PI / 2;
  horn.position.set(0.85, 0.425, 0);
  group.add(horn);

  const heel = box(0.35, 0.2, 0.5, IRON);
  heel.position.set(-0.6, 0.325, 0);
  group.add(heel);

  const hardy = box(0.08, 0.12, 0.08, IRON);
  hardy.position.set(-0.35, 0.52, 0);
  group.add(hardy);

  const stand = box(0.9, 0.5, 0.45, WOOD_DARK);
  stand.position.y = -0.25;
  group.add(stand);

  return group;
}

export function createWaterBarrel(): THREE.Group {
  const group = new THREE.Group();

  const body = cyl(0.45, 0.5, 1.1, 12, BARREL_WOOD);
  body.position.y = 0.55;
  group.add(body);

  const topRim = new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.05, 6, 12), mat(IRON));
  topRim.rotation.x = Math.PI / 2;
  topRim.position.y = 1.08;
  group.add(topRim);

  const midBand = new THREE.Mesh(new THREE.TorusGeometry(0.48, 0.04, 6, 12), mat(IRON));
  midBand.rotation.x = Math.PI / 2;
  midBand.position.y = 0.55;
  group.add(midBand);

  const bottomBand = new THREE.Mesh(new THREE.TorusGeometry(0.47, 0.04, 6, 12), mat(IRON));
  bottomBand.rotation.x = Math.PI / 2;
  bottomBand.position.y = 0.08;
  group.add(bottomBand);

  const water = cyl(0.42, 0.42, 0.06, 12, WATER);
  water.position.y = 1.05;
  group.add(water);

  const lid = box(0.3, 0.05, 0.3, WOOD_DARK);
  lid.position.set(0.1, 1.1, 0.1);
  group.add(lid);

  return group;
}

export function createWoodenFence(): THREE.Group {
  const group = new THREE.Group();

  const postCount = 5;
  const span = 4.0;
  for (let i = 0; i < postCount; i++) {
    const post = box(0.12, 1.1, 0.12, WOOD_DARK);
    post.position.set(-span / 2 + (span / (postCount - 1)) * i, 0.55, 0);
    group.add(post);
  }

  const railTop = box(span, 0.08, 0.06, WOOD);
  railTop.position.y = 1.0;
  group.add(railTop);

  const railMid = box(span, 0.08, 0.06, WOOD);
  railMid.position.y = 0.6;
  group.add(railMid);

  const railLow = box(span, 0.08, 0.06, WOOD);
  railLow.position.y = 0.3;
  group.add(railLow);

  // pickets
  const picketCount = 9;
  for (let i = 0; i < picketCount; i++) {
    const picket = box(0.06, 0.9, 0.03, WOOD);
    picket.position.set(-span / 2 + 0.25 + i * (span / (picketCount - 1) * 0.9), 0.45, 0.02);
    group.add(picket);
  }

  return group;
}

export function createSmithyProps(): THREE.Group {
  const group = new THREE.Group();
  const anvil = createAnvil();
  anvil.position.set(-1.5, 0, 0);
  const barrel = createWaterBarrel();
  barrel.position.set(1.5, 0, 0);
  const fence = createWoodenFence();
  fence.position.set(0, 0, 2.0);
  group.add(anvil, barrel, fence);
  return group;
}

// aliases
export const createSmithyAnvil = createAnvil;
export const createAnvilProp = createAnvil;
export const buildAnvil = createAnvil;
export const anvil = createAnvil;
export const Anvil = createAnvil;
export const createProceduralAnvil = createAnvil;

export const createWaterBarrelSmithy = createWaterBarrel;
export const createSmithyWaterBarrel = createWaterBarrel;
export const createWoodenBarrel = createWaterBarrel;
export const createBarrel = createWaterBarrel;
export const buildWaterBarrel = createWaterBarrel;
export const waterBarrel = createWaterBarrel;
export const WaterBarrel = createWaterBarrel;
export const createProceduralWaterBarrel = createWaterBarrel;

export const createSmithyFence = createWoodenFence;
export const createWoodFence = createWoodenFence;
export const createFence = createWoodenFence;
export const buildWoodenFence = createWoodenFence;
export const woodenFence = createWoodenFence;
export const WoodenFence = createWoodenFence;
export const createProceduralWoodenFence = createWoodenFence;

export const generateAnvil = createAnvil;
export const makeAnvil = createAnvil;
export const buildSmithyAnvil = createAnvil;

export const generateWaterBarrel = createWaterBarrel;
export const makeWaterBarrel = createWaterBarrel;
export const generateBarrel = createWaterBarrel;
export const makeBarrel = createWaterBarrel;

export const generateWoodenFence = createWoodenFence;
export const makeWoodenFence = createWoodenFence;
export const generateFence = createWoodenFence;
export const makeFence = createWoodenFence;

export const createSmithyPropsSet = createSmithyProps;
export const generateSmithyProps = createSmithyProps;
export const makeSmithyProps = createSmithyProps;
export const createSunwellSmithyProps = createSmithyProps;
export const createSmithyPropSet = createSmithyProps;

export default {
  createAnvil,
  createWaterBarrel,
  createWoodenFence,
  createSmithyProps,
  createSmithyAnvil,
  createAnvilProp,
  buildAnvil,
  anvil,
  Anvil,
  createProceduralAnvil,
  createSmithyWaterBarrel,
  createWoodenBarrel,
  createBarrel,
  buildWaterBarrel,
  waterBarrel,
  WaterBarrel,
  createProceduralWaterBarrel,
  createSmithyFence,
  createWoodFence,
  createFence,
  buildWoodenFence,
  woodenFence,
  WoodenFence,
  createProceduralWoodenFence,
  createSmithyPropsSet,
  createSunwellSmithyProps,
  createSmithyPropSet,
};
