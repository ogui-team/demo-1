import * as THREE from 'three';

const WOOD = 0x6b4a2b;
const WOOD_DARK = 0x3f2a16;
const STONE = 0x7a7a7a;
const IRON = 0x3a3a3f;

function mat(color: number): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ color, flatShading: true });
}

function box(w: number, h: number, d: number, color: number): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color));
  return m;
}

function cyl(rt: number, rb: number, h: number, seg: number, color: number): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat(color));
  return m;
}

export function createPlankRiverBridge(): THREE.Group {
  const group = new THREE.Group();

  const deckW = 2.4;
  const deckL = 6.0;
  const plankCount = 12;
  const plankL = deckL / plankCount;
  for (let i = 0; i < plankCount; i++) {
    const p = box(plankL - 0.02, 0.08, deckW, WOOD);
    p.position.set(-deckL / 2 + plankL / 2 + i * plankL, 0.6, 0);
    group.add(p);
  }

  // side rails
  for (const side of [-1, 1]) {
    const rail = box(deckL, 0.06, 0.08, WOOD_DARK);
    rail.position.set(0, 1.0, side * (deckW / 2 - 0.05));
    group.add(rail);
    const midRail = box(deckL, 0.06, 0.06, WOOD_DARK);
    midRail.position.set(0, 0.82, side * (deckW / 2 - 0.05));
    group.add(midRail);
  }

  // posts
  const postCount = 7;
  for (let i = 0; i < postCount; i++) {
    for (const side of [-1, 1]) {
      const post = box(0.08, 0.5, 0.08, WOOD_DARK);
      post.position.set(-deckL / 2 + (deckL / (postCount - 1)) * i, 0.85, side * (deckW / 2 - 0.05));
      group.add(post);
    }
  }

  // supports / pillars
  const pillarCount = 3;
  for (let i = 0; i < pillarCount; i++) {
    const pillar = box(0.25, 0.6, 0.25, STONE);
    pillar.position.set(-deckL / 2 + 1.0 + i * 2.0, 0.3, 0);
    group.add(pillar);
    const cross = box(0.15, 0.1, deckW * 0.9, WOOD_DARK);
    cross.position.set(-deckL / 2 + 1.0 + i * 2.0, 0.62, 0);
    group.add(cross);
  }

  // end abutments
  for (const x of [-deckL / 2 - 0.3, deckL / 2 + 0.3]) {
    const ab = box(0.6, 0.6, deckW + 0.4, STONE);
    ab.position.set(x, 0.3, 0);
    group.add(ab);
  }

  // iron straps
  for (let i = 0; i < 4; i++) {
    const strap = box(0.05, 0.05, deckW + 0.1, IRON);
    strap.position.set(-deckL / 2 + 1.5 + i * 1.2, 0.62, 0);
    group.add(strap);
  }

  return group;
}

// aliases
export const createRiverBridge = createPlankRiverBridge;
export const createPlankBridge = createPlankRiverBridge;
export const createBridge = createPlankRiverBridge;
export const buildPlankRiverBridge = createPlankRiverBridge;
export const buildRiverBridge = createPlankRiverBridge;
export const proceduralRiverBridge = createPlankRiverBridge;
export const ProceduralRiverBridge = createPlankRiverBridge;
export const riverBridge = createPlankRiverBridge;
export const RiverBridge = createPlankRiverBridge;
export const createProceduralRiverBridge = createPlankRiverBridge;
export const generatePlankRiverBridge = createPlankRiverBridge;
export const generateRiverBridge = createPlankRiverBridge;
export const generateBridge = createPlankRiverBridge;
export const makePlankRiverBridge = createPlankRiverBridge;
export const makeRiverBridge = createPlankRiverBridge;
export const makeBridge = createPlankRiverBridge;
export const buildBridge = createPlankRiverBridge;
export const buildRiverBridgePlanks = createPlankRiverBridge;
export const PlankBridge = createPlankRiverBridge;
export const plankBridge = createPlankRiverBridge;
export const RiverBridgePlanks = createPlankRiverBridge;

export default {
  createPlankRiverBridge,
  createRiverBridge,
  createPlankBridge,
  createBridge,
  buildPlankRiverBridge,
  buildRiverBridge,
  proceduralRiverBridge,
  ProceduralRiverBridge,
  riverBridge,
  RiverBridge,
  createProceduralRiverBridge,
};
