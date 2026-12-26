import * as THREE from 'three';
import {
  ProceduralContext,
  ProceduralRecipe,
  beveledExtrudeGeom,
  kitMesh,
  seatOnGround,
} from '../proceduralKit';

/**
 * Weathered ruin arch — a broken stone gate with a rounded arch and a
 * chamfered voussoir. Budget: 2,500 tris, 2 materials (stone + moss).
 *
 * Macro: arch silhouette; meso: plinth trim; micro: vertex AO + canvas stone.
 */
export const ruinArchRecipe: ProceduralRecipe = {
  id: 'AURELIA_Prop_RuinArch_LOD0',
  maxTris: 2500,
  maxMaterials: 2,
  detail: 'hero',
  build(seed: number, ctx: ProceduralContext): THREE.Group {
    const group = new THREE.Group();
    const rng = ctx.rng;
    const halfW = 1.6;
    const pillarH = 2.6;
    const archRise = 0.9;

    // ── Pillars (two uprights) ─────────────────────────────────────────────
    const pillarGeo = new THREE.BoxGeometry(0.55, pillarH, 0.7);
    const left = kitMesh(pillarGeo, 'stoneMid');
    left.position.set(-halfW, pillarH / 2, 0);
    group.add(left);

    const right = kitMesh(pillarGeo.clone(), 'stoneMid');
    right.position.set(halfW, pillarH / 2, 0);
    group.add(right);

    // ── Arch header (bevelled extrude, a curved wall across the top) ──────
    const headerShape = new THREE.Shape();
    headerShape.moveTo(-halfW - 0.275, pillarH);
    headerShape.quadraticCurveTo(0, pillarH + archRise, halfW + 0.275, pillarH);
    headerShape.lineTo(halfW + 0.275, pillarH + 0.22);
    headerShape.quadraticCurveTo(0, pillarH + archRise + 0.22, -halfW - 0.275, pillarH + 0.22);
    headerShape.closePath();

    const headerGeom = beveledExtrudeGeom(headerShape, 0.7, {
      bevelThickness: 0.06,
      bevelSize: 0.06,
      bevelSegments: 2,
    });
    const header = kitMesh(headerGeom, 'stoneMid');
    header.position.z = -0.35;
    group.add(header);

    // ── Keystone ──────────────────────────────────────────────────────────
    const keystoneGeo = new THREE.BoxGeometry(0.5, 0.35, 0.85);
    const keystone = kitMesh(keystoneGeo, 'stoneMid');
    keystone.position.set(0, pillarH + archRise * 0.75, 0);
    group.add(keystone);

    // ── Plinth / base trim ─────────────────────────────────────────────────
    const plinthGeo = new THREE.BoxGeometry(halfW * 2 + 1.4, 0.28, 1.05);
    const plinth = kitMesh(plinthGeo, 'stoneMid');
    plinth.position.set(0, 0.14, 0);
    group.add(plinth);

    // ── Moss tufts (seeded, adds micro detail) ─────────────────────────────
    const tuftCount = 3;
    for (let i = 0; i < tuftCount; i++) {
      const t = rng.range(0.15, 0.85);
      const x = -halfW + halfW * 2 * t;
      const geo = new THREE.IcosahedronGeometry(rng.range(0.1, 0.18), 0);
      const tuft = kitMesh(geo, 'foliageMid');
      tuft.position.set(x, rng.range(0.0, 0.05), rng.range(-0.25, 0.25));
      group.add(tuft);
    }

    return seatOnGround(group);
  },
};
