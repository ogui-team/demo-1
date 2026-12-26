import * as THREE from 'three';
import {
  ProceduralContext,
  ProceduralRecipe,
  branchTubeGeom,
  kitMesh,
  seatOnGround,
} from '../proceduralKit';

/**
 * Wind-bent tree — a gnarled tree leaning to one side, using CatmullRom
 * branch tubes for trunk and limbs. Budget: 1,500 tris, 2 materials.
 *
 * Macro: bent silhouette; meso: trunk collar; micro: AO + flat shading.
 */
export const windBentTreeRecipe: ProceduralRecipe = {
  id: 'AURELIA_Prop_WindBentTree_LOD0',
  maxTris: 1500,
  maxMaterials: 2,
  detail: 'hero',
  build(seed: number, ctx: ProceduralContext): THREE.Group {
    const group = new THREE.Group();
    const rng = ctx.rng;
    const trunkTopY = 2.8;
    const lean = 0.6; // lateral wind bend

    // ── Trunk (branch tube, seeded curvature) ────────────────────────────
    const trunkPoints = [
      { x: 0, y: 0, z: 0 },
      { x: lean * 0.2, y: trunkTopY * 0.35, z: 0.1 * rng.normal() },
      { x: lean * 0.7, y: trunkTopY * 0.75, z: 0.05 * rng.normal() },
      { x: lean, y: trunkTopY, z: 0 },
    ];
    const trunkGeom = branchTubeGeom(trunkPoints, 0.22, 12, 7);
    const trunk = kitMesh(trunkGeom, 'woodWarm');
    group.add(trunk);

    // ── Branches ────────────────────────────────────────────────────────
    const branchCount = 4;
    for (let i = 0; i < branchCount; i++) {
      const t = 0.5 + (i / branchCount) * 0.4;
      const bx = trunkPoints[2].x + (trunkPoints[3].x - trunkPoints[2].x) * t;
      const by = trunkTopY * (0.6 + (i / branchCount) * 0.35);
      const bz = trunkPoints[2].z;
      const branchLen = rng.range(0.8, 1.3);
      const dir = rng.range(-1.2, 1.2);
      const branchPts = [
        { x: bx, y: by, z: bz },
        { x: bx + dir * branchLen * 0.5, y: by + branchLen * 0.25, z: bz + dir * 0.1 },
        { x: bx + dir * branchLen, y: by + branchLen * 0.5, z: bz + dir * 0.2 },
      ];
      const branchGeom = branchTubeGeom(branchPts, 0.08, 8, 5);
      const branch = kitMesh(branchGeom, 'woodWarm');
      group.add(branch);
    }

    // ── Canopy (low-poly icosphere clusters, wind-swept) ─────────────────
    const canopyCount = 3;
    for (let i = 0; i < canopyCount; i++) {
      const cx = lean + (i - 1) * 0.7;
      const cy = trunkTopY + 0.3 + i * 0.25;
      const canopyGeom = new THREE.IcosahedronGeometry(rng.range(0.7, 1.0), 0);
      const canopy = kitMesh(canopyGeom, 'foliageMid');
      canopy.position.set(cx, cy, 0.2 * (i - 1));
      canopy.scale.set(1.2, 0.8, 1); // wind-squashed
      group.add(canopy);
    }

    // ── Root collar (grounding trim) ────────────────────────────────────
    const collarGeom = new THREE.CylinderGeometry(0.35, 0.45, 0.25, 8);
    const collar = kitMesh(collarGeom, 'woodWarm');
    collar.position.set(0, 0.12, 0);
    group.add(collar);

    return seatOnGround(group);
  },
};
