import * as THREE from 'three';
import {
  ProceduralContext,
  ProceduralRecipe,
  kitMesh,
  paletteColor,
  seatOnGround,
} from '../proceduralKit';

/**
 * Frontier beacon — a tall tower with a glowing top. Symbolic of the
 * Aurelia frontier hub. Budget: 800 tris, 2 materials (stone + glow).
 *
 * Macro: tower silhouette; meso: base ring; micro: emissive + vertex AO.
 */
export const frontierBeaconRecipe: ProceduralRecipe = {
  id: 'AURELIA_Prop_FrontierBeacon_LOD0',
  maxTris: 800,
  maxMaterials: 2,
  detail: 'hero',
  build(seed: number, ctx: ProceduralContext): THREE.Group {
    const group = new THREE.Group();
    const towerH = 3.4;
    const towerBaseH = 0.45;
    const beaconR = 0.38;

    // ── Tower base ─────────────────────────────────────────────────────────
    const baseGeo = new THREE.BoxGeometry(0.8, towerBaseH, 0.8);
    const base = kitMesh(baseGeo, 'stoneMid');
    group.add(base);

    // ── Tower cylinder ─────────────────────────────────────────────────────
    const cylGeo = new THREE.CylinderGeometry(0.3, 0.3, towerH - towerBaseH, 8);
    const tower = kitMesh(cylGeo, 'stoneMid');
    tower.position.y = (towerBaseH + (towerH - towerBaseH)) / 2;
    group.add(tower);

    // ── Glow material (dedicated — emissive, never mutated on shared cache) ─
    const glowMat = new THREE.MeshLambertMaterial({
      color: paletteColor('accentGlow'),
      emissive: paletteColor('accentGlow'),
      emissiveIntensity: 1.8,
      flatShading: true,
    });

    // ── Beacon body (sphere with emissive) ─────────────────────────────────
    const beaconGeo = new THREE.SphereGeometry(beaconR, 8, 6);
    const beacon = new THREE.Mesh(beaconGeo, glowMat);
    beacon.position.y = towerH + beaconR;
    group.add(beacon);

    // ── Signal rings (share the glow material) ─────────────────────────────
    const ringGeo = new THREE.TorusGeometry(beaconR + 0.05, 0.06, 6, 12);
    for (let i = 0; i < 3; i++) {
      const ring = new THREE.Mesh(ringGeo, glowMat);
      ring.position.y = towerH + beaconR * 0.6 + i * 0.14;
      ring.rotation.z = i % 2 === 0 ? Math.PI / 2 : 0;
      group.add(ring);
    }

    // ── Base ring / footings ────────────────────────────────────────────────
    const footCount = 4;
    for (let i = 0; i < footCount; i++) {
      const x = beaconR * 1.3 * Math.cos((i / footCount) * Math.PI * 2);
      const z = beaconR * 1.3 * Math.sin((i / footCount) * Math.PI * 2);
      const footGeo = new THREE.BoxGeometry(0.25, 0.2, 0.25);
      const foot = kitMesh(footGeo, 'stoneMid');
      foot.position.set(x, 0.1, z);
      group.add(foot);
    }

    return seatOnGround(group);
  },
};
