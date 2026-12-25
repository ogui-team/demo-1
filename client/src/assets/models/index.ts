import * as THREE from 'three';
import {
  registerModelTemplate as registerModelTemplateRaw,
  registerAuthoredModelAsset,
  type AssetTemplateOptions,
} from '../../2-systems/gameplay/systems/assets/AssetRegistry';
import { mesh } from './shared';
import { getTiledSurfaceTexture } from '../../2-systems/render/textures/SurfaceTextureLibrary';
import { ALTAR_MODELS } from './altars';
import { FETISH_MODELS } from './fetish';
import { FX_MODELS } from './fx';
import { ENEMY_MODELS } from './enemies';
import { registerAllTropicalDarkFantasyModels } from './tropical_dark_fantasy_bundle';
import { createGroundPlate, createRoadSection, ROAD_SECTION_BEND } from './road_kit';
import { BIOME_MANIFEST } from '../props';
import { CC0_PROP_REGISTRY } from '../props/cc0Assets';
import { MODEL_REGISTRIES } from '../packRegistry';
import { CC0_OVERRIDE_KEY_SET } from './cc0Overrides';

/**
 * `registerModelTemplate`, guarded by the CC0 override set — the ONE local
 * wrapper every registration call site already goes through.
 *
 * A key in `CC0_OVERRIDE_KEYS` has an authored `.glb` that must be the ONLY
 * body. The live renderer already prefers a loaded `.glb` over a procedural
 * template (`GltfModelCache.createBestAvailableInstance`), so the override works
 * without this guard — but leaving a procedural template registered under the
 * same key makes `hasModelTemplate(key)` true, which is the "a builder will win
 * over the file" question every integrity/visual-source consumer asks. Skipping
 * the registration here is the single choke point that makes the file the
 * unambiguous body. Reversible: an empty override set makes this a pass-through.
 */
function registerModelTemplate(
  key: string,
  factory: () => THREE.Object3D,
  options?: AssetTemplateOptions,
): void {
  if (CC0_OVERRIDE_KEY_SET.has(key)) return;
  registerModelTemplateRaw(key, factory, options);
}

function createCrate(): THREE.Group {
  const group = new THREE.Group();
  const body = mesh(new THREE.BoxGeometry(1.6, 1.6, 1.6), 0x7a5a34);
  body.position.y = 0.8;
  const bandA = mesh(new THREE.BoxGeometry(1.7, 0.18, 0.18), 0x49301d);
  bandA.position.y = 1.15;
  const bandB = bandA.clone();
  bandB.position.y = 0.45;
  const bandC = mesh(new THREE.BoxGeometry(0.18, 1.7, 0.18), 0x49301d);
  bandC.position.set(0.35, 0.8, 0);
  const bandD = bandC.clone();
  bandD.position.set(-0.35, 0.8, 0);
  group.add(body, bandA, bandB, bandC, bandD);
  return group;
}

function createBarrel(): THREE.Group {
  const group = new THREE.Group();
  const body = mesh(new THREE.CylinderGeometry(0.55, 0.65, 1.5, 10), 0x6c4c32);
  body.position.y = 0.75;
  const rimTop = mesh(new THREE.TorusGeometry(0.52, 0.08, 4, 10), 0x2f2f2f);
  rimTop.rotation.x = Math.PI / 2;
  rimTop.position.y = 1.4;
  const rimMid = rimTop.clone();
  rimMid.position.y = 0.75;
  const rimBottom = rimTop.clone();
  rimBottom.position.y = 0.1;
  group.add(body, rimTop, rimMid, rimBottom);
  return group;
}

function createPlayerSpawnPointMarker(): THREE.Group {
  const group = new THREE.Group();
  const ring = mesh(new THREE.TorusGeometry(0.35, 0.06, 6, 12), 0x2ac7c1);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.06;
  const stem = mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.8, 8), 0x2a6cff);
  stem.position.y = 0.45;
  const tip = mesh(new THREE.ConeGeometry(0.22, 0.35, 8), 0x7cf6ff);
  tip.position.y = 1.0;
  group.add(ring, stem, tip);
  return group;
}

function createDeadTree(): THREE.Group {
  const group = new THREE.Group();
  const trunk = mesh(new THREE.CylinderGeometry(0.18, 0.28, 3.8, 6), 0x4b3527);
  trunk.position.y = 1.9;
  group.add(trunk);
  for (const [x, y, z, ry] of [[0.4, 2.8, 0, 0.5], [-0.35, 2.3, 0.2, -0.8], [0.2, 3.2, -0.25, 1.1]] as const) {
    const branch = mesh(new THREE.CylinderGeometry(0.06, 0.1, 1.4, 5), 0x4b3527);
    branch.position.set(x, y, z);
    branch.rotation.z = Math.PI / 2.5;
    branch.rotation.y = ry;
    group.add(branch);
  }
  return group;
}

function createPineTree(): THREE.Group {
  const group = new THREE.Group();
  const trunk = mesh(new THREE.CylinderGeometry(0.18, 0.3, 3.4, 6), 0x523723);
  trunk.position.y = 1.7;
  const canopyA = mesh(new THREE.ConeGeometry(1.5, 2.1, 7), 0x24412d);
  canopyA.position.y = 2.8;
  const canopyB = mesh(new THREE.ConeGeometry(1.1, 1.8, 7), 0x2f5938);
  canopyB.position.y = 3.8;
  group.add(trunk, canopyA, canopyB);
  return group;
}

function createRock(): THREE.Group {
  const group = new THREE.Group();
  const body = mesh(new THREE.DodecahedronGeometry(1.1, 0), 0x6f746d);
  body.scale.set(1.2, 0.8, 1);
  const shard = mesh(new THREE.DodecahedronGeometry(0.45, 0), 0x81867d);
  shard.position.set(0.75, 0.2, -0.1);
  group.add(body, shard);
  return group;
}

function createCastleWall(): THREE.Group {
  const group = new THREE.Group();
  const base = mesh(new THREE.BoxGeometry(4, 2.5, 0.75), 0x8b7f6f);
  base.position.y = 1.25;
  const battlement = mesh(new THREE.BoxGeometry(0.5, 0.6, 0.75), 0x8b7f6f);
  for (let i = -1.5; i <= 1.5; i += 1.0) {
    const block = battlement.clone();
    block.position.set(i, 2.55, 0);
    group.add(block);
  }
  group.add(base);
  return group;
}

function createCastleArch(): THREE.Group {
  const group = new THREE.Group();
  // Pillar: height=2.5, centered at y=1.25 → bottom sits exactly on y=0 (floor)
  const side = mesh(new THREE.BoxGeometry(0.5, 2.5, 0.75), 0x8b7f6f);
  // Beam: height=0.5, sits on top of pillars (pillar top = 2.5 → beam center = 2.75)
  const top = mesh(new THREE.BoxGeometry(2.0, 0.5, 0.75), 0x8b7f6f);
  side.position.set(-1.1, 1.25, 0);
  const sideRight = side.clone();
  sideRight.position.x = 1.1;
  top.position.set(0, 2.75, 0);
  group.add(side, sideRight, top);
  return group;
}

function createCastleFloorTile(): THREE.Group {
  const group = new THREE.Group();
  const tile = mesh(new THREE.BoxGeometry(2, 0.2, 2), 0x7c6f5e);
  group.add(tile);
  return group;
}

function createCastleBridgeSegment(): THREE.Group {
  const group = new THREE.Group();
  const deck = mesh(new THREE.BoxGeometry(3.5, 0.3, 1.8), 0x8b7f6f);
  deck.position.y = 0.1;
  const left = mesh(new THREE.BoxGeometry(0.2, 0.8, 1.8), 0x6f5e4f);
  const right = left.clone();
  left.position.set(-1.65, 0.5, 0);
  right.position.set(1.65, 0.5, 0);
  group.add(deck, left, right);
  return group;
}

function createDungeonCorridor(): THREE.Group {
  const group = new THREE.Group();
  const floor = mesh(new THREE.BoxGeometry(4, 0.2, 2), 0x4b4b4b);
  const left = mesh(new THREE.BoxGeometry(0.3, 3, 2), 0x525252);
  const right = left.clone();
  left.position.set(-1.85, 1.5, 0);
  right.position.set(1.85, 1.5, 0);
  const ceiling = mesh(new THREE.BoxGeometry(4, 0.3, 2), 0x3f3f3f);
  ceiling.position.y = 3.0;
  group.add(floor, left, right, ceiling);
  return group;
}

function createDungeonRitualRoom(): THREE.Group {
  const group = new THREE.Group();
  const floor = mesh(new THREE.BoxGeometry(5.5, 0.2, 5.5), 0x3d3636);
  const pillarA = mesh(new THREE.CylinderGeometry(0.25, 0.25, 3, 8), 0x4b4545);
  pillarA.position.set(-2.1, 1.5, -2.1);
  const pillarB = pillarA.clone();
  pillarB.position.set(2.1, 1.5, 2.1);
  const altar = mesh(new THREE.BoxGeometry(2.0, 0.6, 1.4), 0x2f2727);
  altar.position.set(0, 0.4, 0);
  group.add(floor, pillarA, pillarB, altar);
  return group;
}

function createDungeonVerticalShaft(): THREE.Group {
  const group = new THREE.Group();
  const shaft = mesh(new THREE.BoxGeometry(3, 6, 3), 0x484848);
  shaft.position.y = 3.0;
  const rung = mesh(new THREE.BoxGeometry(2.5, 0.1, 0.1), 0x403f3f);
  for (let y = 0.5; y < 5.5; y += 1.0) {
    const rungClone = rung.clone();
    rungClone.position.set(0, y, -1.4);
    group.add(rungClone);
  }
  group.add(shaft);
  return group;
}

function createVegetationVine(): THREE.Group {
  const group = new THREE.Group();
  const vine = mesh(new THREE.CylinderGeometry(0.08, 0.08, 3.4, 6), 0x3f6a2f);
  vine.position.y = 1.7;
  const leaf = mesh(new THREE.BoxGeometry(0.5, 0.1, 0.2), 0x4b7f3f);
  leaf.position.set(0.15, 2.3, 0);
  group.add(vine, leaf);
  return group;
}

function createVegetationGrassCluster(): THREE.Group {
  const group = new THREE.Group();
  for (let offset of [ -0.25, 0, 0.25 ]) {
    const blade = mesh(new THREE.BoxGeometry(0.1, 1.1, 0.1), 0x4b7f3f);
    blade.position.set(offset, 0.55, 0);
    blade.rotation.z = Math.PI / 10;
    group.add(blade);
  }
  const base = mesh(new THREE.CylinderGeometry(0.25, 0.25, 0.4, 6), 0x2f4f2f);
  base.position.y = 0.2;
  group.add(base);
  return group;
}

function createVegetationMushroomCluster(): THREE.Group {
  const group = new THREE.Group();
  const stemA = mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.6, 6), 0xdcc6ae);
  stemA.position.set(-0.3, 0.3, 0);
  const capA = mesh(new THREE.ConeGeometry(0.3, 0.4, 8), 0x935e9f);
  capA.position.set(-0.3, 0.6, 0);
  const stemB = stemA.clone();
  stemB.position.set(0.3, 0.25, 0);
  const capB = capA.clone();
  capB.position.set(0.3, 0.55, 0);
  group.add(stemA, capA, stemB, capB);
  return group;
}

function createPillarGothic(): THREE.Group {
  const group = new THREE.Group();
  const base = mesh(new THREE.CylinderGeometry(0.35, 0.35, 4.2, 10), 0x7b6f63);
  base.position.y = 2.1;
  const ring = mesh(new THREE.TorusGeometry(0.38, 0.08, 6, 20), 0x6b5f53);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 3.3;
  group.add(base, ring);
  return group;
}

function createPillarIndustrialBeam(): THREE.Group {
  const group = new THREE.Group();
  const beam = mesh(new THREE.BoxGeometry(1.0, 4.0, 1.0), 0x5a5a5a);
  beam.position.y = 2.0;
  const brace = mesh(new THREE.BoxGeometry(0.2, 3.0, 0.2), 0x3f3f3f);
  brace.position.set(0.25, 2.0, 0.25);
  group.add(beam, brace);
  return group;
}

function createRockRubblePile(): THREE.Group {
  const group = new THREE.Group();
  const left = mesh(new THREE.DodecahedronGeometry(0.7, 0), 0x5b5b5b);
  left.position.set(-0.4, 0.3, 0);
  const right = mesh(new THREE.DodecahedronGeometry(0.5, 0), 0x6f6f6f);
  right.position.set(0.3, 0.2, 0.2);
  const top = mesh(new THREE.DodecahedronGeometry(0.4, 0), 0x4f4f4f);
  top.position.set(0.1, 0.6, -0.2);
  group.add(left, right, top);
  return group;
}

function createStructuralBlock(): THREE.Group {
  const group = new THREE.Group();
  const cube = mesh(new THREE.BoxGeometry(2.0, 1.2, 1.2), 0x7f7f7f);
  cube.position.y = 0.6;
  group.add(cube);
  return group;
}

function createLightFixture(): THREE.Group {
  const group = new THREE.Group();
  const chain = mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.2, 5), 0x303030);
  chain.position.y = 0.6;
  const shade = mesh(new THREE.ConeGeometry(0.45, 0.5, 8), 0xcaa15e);
  shade.position.y = 0.1;
  shade.rotation.x = Math.PI;
  const bulb = mesh(new THREE.SphereGeometry(0.18, 8, 8), 0xffe5a3);
  bulb.position.y = -0.18;
  group.add(chain, shade, bulb);
  return group;
}

function createLocker(): THREE.Group {
  const group = new THREE.Group();
  const body = mesh(new THREE.BoxGeometry(1.2, 2.8, 1), 0x48505b);
  body.position.y = 1.4;
  const door = mesh(new THREE.BoxGeometry(1.05, 2.55, 0.06), 0x5e6874);
  door.position.set(0, 1.4, 0.53);
  const vent = mesh(new THREE.BoxGeometry(0.72, 0.08, 0.04), 0x2b2f36);
  vent.position.set(0, 1.95, 0.57);
  const handle = mesh(new THREE.BoxGeometry(0.08, 0.25, 0.05), 0xc9c9c9);
  handle.position.set(0.42, 1.35, 0.58);
  group.add(body, door, vent, handle);
  return group;
}

function createMedkit(): THREE.Group {
  const group = new THREE.Group();
  const body = mesh(new THREE.BoxGeometry(0.9, 0.45, 0.9), 0xd9d9d9);
  const crossV = mesh(new THREE.BoxGeometry(0.18, 0.28, 0.04), 0xb11f1f);
  crossV.position.z = 0.47;
  const crossH = mesh(new THREE.BoxGeometry(0.42, 0.12, 0.04), 0xb11f1f);
  crossH.position.z = 0.47;
  group.add(body, crossV, crossH);
  return group;
}

function createAmmoBox(): THREE.Group {
  const group = new THREE.Group();
  const box = mesh(new THREE.BoxGeometry(0.9, 0.5, 0.6), 0x3f5f2f);
  const lid = mesh(new THREE.BoxGeometry(0.95, 0.08, 0.65), 0x2f4124);
  lid.position.y = 0.24;
  const stripe = mesh(new THREE.BoxGeometry(0.82, 0.1, 0.03), 0xe3d56b);
  stripe.position.set(0, 0, 0.32);
  group.add(box, lid, stripe);
  return group;
}

function createShotgunPickup(): THREE.Group {
  const group = new THREE.Group();
  const stock = mesh(new THREE.BoxGeometry(0.55, 0.14, 0.12), 0x6e4827);
  stock.position.x = -0.15;
  const barrel = mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.1, 8), 0x595f68);
  barrel.rotation.z = Math.PI / 2;
  barrel.position.x = 0.35;
  const pump = mesh(new THREE.BoxGeometry(0.25, 0.1, 0.14), 0x4b3420);
  pump.position.x = 0.1;
  group.add(stock, barrel, pump);
  return group;
}

function createSmgPickup(): THREE.Group {
  const group = new THREE.Group();
  const receiver = mesh(new THREE.BoxGeometry(0.56, 0.15, 0.09), 0x3f4448);
  receiver.position.set(0, 0.13, 0);
  const barrel = mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.34, 6), 0x4a4a4a);
  barrel.rotation.z = Math.PI / 2;
  barrel.position.set(0.44, 0.13, 0);
  const grip = mesh(new THREE.BoxGeometry(0.09, 0.22, 0.08), 0x2b2b2b);
  grip.rotation.z = -0.22;
  grip.position.set(-0.1, 0.0, 0);
  // Straight box magazine rather than a curve: at pickup scale the curve is
  // invisible, and a slanted box reads as a crooked gun.
  const mag = mesh(new THREE.BoxGeometry(0.07, 0.26, 0.06), 0x232323);
  mag.position.set(0.0, -0.06, 0);
  const stock = mesh(new THREE.BoxGeometry(0.26, 0.09, 0.07), 0x30302c);
  stock.position.set(-0.4, 0.11, 0);
  group.add(receiver, barrel, grip, mag, stock);
  return group;
}

function createTomeDark(): THREE.Group {
  const group = new THREE.Group();
  const cover = mesh(new THREE.BoxGeometry(0.5, 0.7, 0.08), 0x1a0a2e);
  cover.position.y = 0.35;
  const pages = mesh(new THREE.BoxGeometry(0.44, 0.62, 0.06), 0xd4c9a0);
  pages.position.set(0.02, 0.35, 0);
  const spine = mesh(new THREE.BoxGeometry(0.06, 0.7, 0.1), 0x2a1244);
  spine.position.set(-0.28, 0.35, 0);
  group.add(cover, pages, spine);
  return group;
}

function createArcaneOrb(): THREE.Group {
  const group = new THREE.Group();
  const orb = mesh(new THREE.SphereGeometry(0.25, 12, 12), 0x8844ff);
  orb.position.y = 0.25;
  const ring1 = mesh(new THREE.TorusGeometry(0.3, 0.02, 6, 16), 0xaa66ff);
  ring1.position.y = 0.25;
  ring1.rotation.x = Math.PI / 3;
  const ring2 = ring1.clone();
  ring2.rotation.x = -Math.PI / 3;
  ring2.rotation.z = Math.PI / 2;
  group.add(orb, ring1, ring2);
  return group;
}

function createNovaOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 16, 16), 0xffdd44);
  core.position.y = 0.25;
  const ray1 = mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.5, 6), 0xffaa22);
  ray1.position.set(0.2, 0.25, 0);
  ray1.rotation.z = Math.PI / 2;
  const ray2 = ray1.clone();
  ray2.rotation.z = -Math.PI / 2;
  const ray3 = ray1.clone();
  ray3.rotation.x = Math.PI / 2;
  const ray4 = ray1.clone();
  ray4.rotation.x = -Math.PI / 2;
  const halo = mesh(new THREE.TorusGeometry(0.35, 0.015, 6, 24), 0xffcc66);
  halo.position.y = 0.25;
  halo.rotation.x = Math.PI / 2;
  group.add(core, ray1, ray2, ray3, ray4, halo);
  return group;
}

function createCrystalOrb(): THREE.Group {
  const group = new THREE.Group();
  const gem = mesh(new THREE.OctahedronGeometry(0.25, 0), 0x44ffcc);
  gem.position.y = 0.25;
  const shard1 = mesh(new THREE.ConeGeometry(0.06, 0.2, 4), 0x66ffdd);
  shard1.position.set(0.2, 0.3, 0);
  shard1.rotation.z = -Math.PI / 4;
  const shard2 = shard1.clone();
  shard2.position.set(-0.2, 0.3, 0);
  shard2.rotation.z = Math.PI / 4;
  const shard3 = shard1.clone();
  shard3.position.set(0, 0.3, 0.2);
  shard3.rotation.x = Math.PI / 4;
  const shard4 = shard1.clone();
  shard4.position.set(0, 0.3, -0.2);
  shard4.rotation.x = -Math.PI / 4;
  const ring = mesh(new THREE.TorusGeometry(0.3, 0.01, 6, 24), 0x88ffee);
  ring.position.y = 0.25;
  ring.rotation.x = Math.PI / 2;
  group.add(gem, shard1, shard2, shard3, shard4, ring);
  return group;
}

function createFlameOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.18, 12, 12), 0xff4400);
  core.position.y = 0.25;
  const flame1 = mesh(new THREE.ConeGeometry(0.12, 0.35, 6), 0xff6600);
  flame1.position.set(0, 0.45, 0);
  const flame2 = flame1.clone();
  flame2.position.set(0.15, 0.35, 0.1);
  flame2.rotation.z = -0.3;
  const flame3 = flame1.clone();
  flame3.position.set(-0.15, 0.35, -0.1);
  flame3.rotation.z = 0.3;
  const ember = mesh(new THREE.SphereGeometry(0.06, 8, 8), 0xffaa00);
  ember.position.set(0.25, 0.15, 0);
  const ember2 = ember.clone();
  ember2.position.set(-0.2, 0.2, 0.15);
  group.add(core, flame1, flame2, flame3, ember, ember2);
  return group;
}

function createTimeOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 16, 16), 0xccaa44);
  core.position.y = 0.25;
  const ring1 = mesh(new THREE.TorusGeometry(0.28, 0.015, 6, 24), 0xffdd66);
  ring1.position.y = 0.25;
  ring1.rotation.x = Math.PI / 4;
  const ring2 = ring1.clone();
  ring2.rotation.x = -Math.PI / 4;
  ring2.rotation.z = Math.PI / 2;
  const tick1 = mesh(new THREE.BoxGeometry(0.02, 0.08, 0.02), 0xffee88);
  tick1.position.set(0.2, 0.3, 0);
  const tick2 = tick1.clone();
  tick2.position.set(-0.15, 0.35, 0.1);
  tick2.rotation.z = Math.PI / 3;
  const tick3 = tick1.clone();
  tick3.position.set(0, 0.3, -0.15);
  tick3.rotation.x = -Math.PI / 3;
  const glow = mesh(new THREE.SphereGeometry(0.05, 8, 8), 0xffffaa);
  glow.position.set(0.1, 0.15, 0.1);
  group.add(core, ring1, ring2, tick1, tick2, tick3, glow);
  return group;
}

function createAmberOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.IcosahedronGeometry(0.2, 0), 0xff8c00);
  core.position.y = 0.25;
  const ring1 = mesh(new THREE.TorusGeometry(0.27, 0.02, 6, 12), 0xffb84d);
  ring1.position.y = 0.25;
  ring1.rotation.x = Math.PI / 3;
  const ring2 = ring1.clone();
  ring2.rotation.x = -Math.PI / 3;
  ring2.rotation.z = Math.PI / 2;
  const chip1 = mesh(new THREE.BoxGeometry(0.05, 0.14, 0.02), 0xffffff);
  chip1.position.set(0.18, 0.34, 0);
  const chip2 = chip1.clone();
  chip2.position.set(-0.15, 0.32, 0.1);
  const glow = mesh(new THREE.SphereGeometry(0.06, 8, 8), 0xffcc88);
  glow.position.set(0, 0.15, 0);
  group.add(core, ring1, ring2, chip1, chip2, glow);
  return group;
}

function createObsidianOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.DodecahedronGeometry(0.2, 0), 0x222222);
  core.position.y = 0.25;
  const ring1 = mesh(new THREE.TorusGeometry(0.24, 0.02, 6, 16), 0x444444);
  ring1.position.y = 0.25;
  ring1.rotation.x = Math.PI / 4;
  const ring2 = ring1.clone();
  ring2.rotation.x = -Math.PI / 4;
  ring2.rotation.z = Math.PI / 2;
  const shard1 = mesh(new THREE.ConeGeometry(0.05, 0.14, 6), 0x666666);
  shard1.position.set(0.17, 0.34, 0);
  const shard2 = shard1.clone();
  shard2.position.set(-0.14, 0.31, 0.1);
  const glow = mesh(new THREE.SphereGeometry(0.05, 8, 8), 0x555555);
  glow.position.set(0, 0.15, 0);
  group.add(core, ring1, ring2, shard1, shard2, glow);
  return group;
}

function createCelestialOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.IcosahedronGeometry(0.2, 1), 0x4488ff);
  core.position.y = 0.25;
  const ring1 = mesh(new THREE.TorusGeometry(0.27, 0.02, 6, 20), 0x88ccff);
  ring1.position.y = 0.25;
  ring1.rotation.x = Math.PI / 4;
  const ring2 = ring1.clone();
  ring2.rotation.x = -Math.PI / 4;
  ring2.rotation.z = Math.PI / 2;
  const star1 = mesh(new THREE.BoxGeometry(0.04, 0.12, 0.02), 0xffffff);
  star1.position.set(0.17, 0.34, 0);
  const star2 = star1.clone();
  star2.position.set(-0.14, 0.31, 0.1);
  const glow = mesh(new THREE.SphereGeometry(0.06, 10, 10), 0xbbddff);
  glow.position.set(0, 0.15, 0);
  group.add(core, ring1, ring2, star1, star2, glow);
  return group;
}

function createLavaOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.TorusGeometry(0.13, 0.12, 12, 20), 0xff5500);
  core.position.y = 0.25;
  const ring1 = mesh(new THREE.TorusGeometry(0.3, 0.015, 6, 16), 0xffaa33);
  ring1.position.y = 0.25;
  ring1.rotation.x = Math.PI / 2;
  const ring2 = ring1.clone();
  ring2.rotation.y = Math.PI / 2;
  const ember1 = mesh(new THREE.SphereGeometry(0.05, 8, 8), 0xffcc66);
  ember1.position.set(0.16, 0.33, 0);
  const ember2 = ember1.clone();
  ember2.position.set(-0.13, 0.3, 0.12);
  const glow = mesh(new THREE.SphereGeometry(0.07, 8, 8), 0xffdd99);
  glow.position.set(0, 0.15, 0);
  group.add(core, ring1, ring2, ember1, ember2, glow);
  return group;
}

function createEclipseOrb(): THREE.Group {
  const group = new THREE.Group();
  const ring = mesh(new THREE.TorusGeometry(0.24, 0.03, 8, 24), 0xffd700);
  ring.position.y = 0.25;
  const shadow = mesh(new THREE.SphereGeometry(0.19, 16, 16), 0x0a0a0a);
  shadow.position.y = 0.25;
  const corona = mesh(new THREE.SphereGeometry(0.26, 16, 16), 0x1a1a1a);
  corona.position.y = 0.25;
  const ray1 = mesh(new THREE.BoxGeometry(0.04, 0.22, 0.04), 0xffe066);
  ray1.position.set(0.3, 0.25, 0);
  const ray2 = ray1.clone();
  ray2.position.set(0, 0.25, 0.3);
  const glow = mesh(new THREE.SphereGeometry(0.05, 8, 8), 0xffffff);
  glow.position.set(0, 0.25, 0);
  group.add(ring, shadow, corona, ray1, ray2, glow);
  return group;
}

function createMysticOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.16, 16, 16), 0x8844ff);
  core.position.y = 0.25;
  const ring1 = mesh(new THREE.TorusGeometry(0.22, 0.02, 6, 24), 0xcc88ff);
  ring1.position.y = 0.25;
  const ring2 = mesh(new THREE.TorusGeometry(0.28, 0.015, 6, 24), 0x6622aa);
  ring2.position.y = 0.25;
  ring2.rotation.y = Math.PI / 2;
  for (let i = 0; i < 8; i++) {
    const spoke = mesh(new THREE.BoxGeometry(0.015, 0.16, 0.015), 0xdd99ff);
    spoke.position.y = 0.25;
    spoke.position.z = 0.26;
    spoke.rotation.z = (i / 8) * Math.PI * 2;
    group.add(spoke);
  }
  const glow = mesh(new THREE.SphereGeometry(0.05, 8, 8), 0xdd99ff);
  glow.position.set(0, 0.25, 0);
  group.add(core, ring1, ring2, glow);
  return group;
}

function createRadiantOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.18, 16, 16), 0xffffff);
  core.position.y = 0.25;
  const corona = mesh(new THREE.SphereGeometry(0.26, 16, 16), 0xffe699);
  corona.position.y = 0.25;
  const ray1 = mesh(new THREE.BoxGeometry(0.05, 0.34, 0.05), 0xfff0b0);
  ray1.position.set(0, 0.42, 0);
  const ray2 = ray1.clone();
  ray2.rotation.y = Math.PI / 2;
  const ray3 = ray1.clone();
  ray3.rotation.y = Math.PI / 4;
  const ring = mesh(new THREE.TorusGeometry(0.3, 0.015, 6, 20), 0xffffff);
  ring.position.y = 0.25;
  group.add(core, corona, ray1, ray2, ray3, ring);
  return group;
}

function createVeilOrb(): THREE.Group {
  const group = new THREE.Group();
  const ring1 = mesh(new THREE.TorusGeometry(0.22, 0.025, 6, 20), 0xaaddff);
  ring1.position.y = 0.2;
  const ring2 = mesh(new THREE.TorusGeometry(0.26, 0.02, 6, 20), 0x88bbff);
  ring2.position.y = 0.32;
  const ring3 = mesh(new THREE.TorusGeometry(0.18, 0.03, 6, 20), 0xccddff);
  ring3.position.y = 0.42;
  ring1.rotation.x = Math.PI / 3;
  ring2.rotation.x = -Math.PI / 3;
  ring3.rotation.y = Math.PI / 4;
  const core = mesh(new THREE.SphereGeometry(0.1, 12, 12), 0xeef4ff);
  core.position.y = 0.25;
  const glow = mesh(new THREE.SphereGeometry(0.05, 8, 8), 0xffffff);
  glow.position.set(0, 0.25, 0);
  group.add(ring1, ring2, ring3, core, glow);
  return group;
}

function createNovaeOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 20, 16), 0xffffff);
  core.position.y = 0.25;
  const shock1 = mesh(new THREE.TorusGeometry(0.28, 0.02, 6, 24), 0x66ccff);
  shock1.position.y = 0.25;
  shock1.rotation.x = Math.PI / 2;
  const shock2 = mesh(new THREE.TorusGeometry(0.36, 0.015, 6, 24), 0x99ddff);
  shock2.position.y = 0.25;
  shock2.rotation.y = Math.PI / 2;
  const ring = mesh(new THREE.TorusGeometry(0.24, 0.03, 6, 24), 0xffee88);
  ring.position.y = 0.25;
  const flare = mesh(new THREE.ConeGeometry(0.06, 0.4, 6), 0xffdd55);
  flare.position.set(0, 0.55, 0);
  flare.rotation.z = Math.PI;
  group.add(core, shock1, shock2, ring, flare);
  return group;
}

function createTwilightOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.18, 16, 16), 0x8844dd);
  core.position.y = 0.25;
  const ring1 = mesh(new THREE.TorusGeometry(0.24, 0.02, 6, 20), 0xbb88ff);
  ring1.position.y = 0.25;
  ring1.rotation.x = Math.PI / 3;
  const ring2 = ring1.clone();
  ring2.rotation.x = -Math.PI / 3;
  ring2.rotation.z = Math.PI / 2;
  const dusk = mesh(new THREE.SphereGeometry(0.22, 12, 12), 0x3a1a4a);
  dusk.position.y = 0.25;
  const sparkle = mesh(new THREE.SphereGeometry(0.04, 6, 6), 0xddbbff);
  sparkle.position.set(0.15, 0.32, 0);
  const glow = mesh(new THREE.SphereGeometry(0.05, 8, 8), 0xcc99ff);
  glow.position.set(-0.12, 0.3, 0.1);
  group.add(core, ring1, ring2, dusk, sparkle, glow);
  return group;
}

function createDawnOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.19, 16, 16), 0xffcc55);
  core.position.y = 0.25;
  const halo = mesh(new THREE.TorusGeometry(0.26, 0.03, 8, 24), 0xffe080);
  halo.position.y = 0.25;
  const ray1 = mesh(new THREE.BoxGeometry(0.05, 0.42, 0.05), 0xfff0b0);
  ray1.position.set(0, 0.5, 0);
  const ray2 = ray1.clone();
  ray2.rotation.y = Math.PI / 2;
  const ray3 = ray1.clone();
  ray3.rotation.y = Math.PI / 3;
  const ray4 = ray1.clone();
  ray4.rotation.y = Math.PI / 4;
  const glow = mesh(new THREE.SphereGeometry(0.08, 8, 8), 0xffffff);
  glow.position.set(0, 0.25, 0);
  group.add(core, halo, ray1, ray2, ray3, ray4, glow);
  return group;
}

function createGaleOrb(): THREE.Group {
  const group = new THREE.Group();
  const swirl1 = mesh(new THREE.TorusGeometry(0.16, 0.06, 8, 16), 0x88ccff);
  swirl1.position.y = 0.22;
  swirl1.rotation.z = Math.PI / 4;
  const swirl2 = mesh(new THREE.TorusGeometry(0.12, 0.05, 8, 16), 0xaaddff);
  swirl2.position.y = 0.32;
  swirl2.rotation.z = -Math.PI / 4;
  const swirl3 = mesh(new THREE.TorusGeometry(0.2, 0.03, 8, 20), 0x66aaff);
  swirl3.position.y = 0.4;
  swirl3.rotation.y = Math.PI / 2;
  const core = mesh(new THREE.SphereGeometry(0.1, 12, 12), 0xccddff);
  core.position.y = 0.25;
  const gust = mesh(new THREE.BoxGeometry(0.06, 0.18, 0.02), 0xffffff);
  gust.position.set(0.16, 0.36, 0);
  group.add(swirl1, swirl2, swirl3, core, gust);
  return group;
}

function createGlitchOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.BoxGeometry(0.16, 0.16, 0.16), 0x00ffff);
  core.position.y = 0.25;
  const fragment1 = mesh(new THREE.BoxGeometry(0.08, 0.08, 0.04), 0x0088ff);
  fragment1.position.set(0.16, 0.34, 0);
  fragment1.rotation.z = Math.PI / 4;
  const fragment2 = fragment1.clone();
  fragment2.position.set(-0.14, 0.3, 0.1);
  fragment2.rotation.z = -Math.PI / 3;
  const fragment3 = fragment1.clone();
  fragment3.position.set(0, 0.38, -0.12);
  fragment3.rotation.z = Math.PI / 2;
  const glitch1 = mesh(new THREE.BoxGeometry(0.04, 0.28, 0.02), 0x00ffff);
  glitch1.position.set(0.05, 0.25, 0.18);
  glitch1.rotation.z = Math.PI / 4;
  group.add(core, fragment1, fragment2, fragment3, glitch1);
  return group;
}

function createVoidriftOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.17, 16, 16), 0x222244);
  core.position.y = 0.25;
  const spiral1 = mesh(new THREE.TorusGeometry(0.2, 0.02, 6, 24), 0x4488ff);
  spiral1.position.y = 0.25;
  spiral1.rotation.x = Math.PI / 4;
  const spiral2 = spiral1.clone();
  spiral2.rotation.x = -Math.PI / 4;
  spiral2.rotation.z = Math.PI / 2;
  const rift = mesh(new THREE.RingGeometry(0.22, 0.26, 24), 0x66aaff);
  rift.position.y = 0.25;
  rift.rotation.x = Math.PI / 2;
  const glow = mesh(new THREE.SphereGeometry(0.06, 8, 8), 0x99bbff);
  glow.position.set(0, 0.25, 0);
  group.add(core, spiral1, spiral2, rift, glow);
  return group;
}

function createApexOrb(): THREE.Group {
  const group = new THREE.Group();
  const core1 = mesh(new THREE.SphereGeometry(0.15, 12, 10), 0xffaa00);
  core1.position.set(-0.12, 0.25, 0);
  const core2 = core1.clone();
  core2.material = new THREE.MeshBasicMaterial({ color: 0x00ffaa });
  core2.position.set(0.12, 0.25, 0);
  const bridge = mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.26, 8), 0xffffff);
  bridge.position.y = 0.25;
  bridge.rotation.z = Math.PI / 2;
  const ring = mesh(new THREE.TorusGeometry(0.26, 0.02, 6, 20), 0xccaa44);
  ring.position.y = 0.25;
  ring.rotation.x = Math.PI / 2;
  const glow1 = mesh(new THREE.SphereGeometry(0.05, 8, 8), 0xffcc66);
  glow1.position.set(-0.12, 0.25, 0);
  const glow2 = glow1.clone();
  glow2.material = new THREE.MeshBasicMaterial({ color: 0x66ffbb });
  glow2.position.set(0.12, 0.25, 0);
  group.add(core1, core2, bridge, ring, glow1, glow2);
  return group;
}

function createSingularityOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.16, 16, 16), 0x111111);
  core.position.y = 0.25;
  const disk = mesh(new THREE.RingGeometry(0.14, 0.3, 32), 0x00ffff);
  disk.position.y = 0.25;
  disk.rotation.x = Math.PI / 2;
  const spiral1 = mesh(new THREE.TorusGeometry(0.26, 0.02, 6, 24), 0x00ffaa);
  spiral1.position.y = 0.25;
  spiral1.rotation.x = Math.PI / 4;
  const spiral2 = spiral1.clone();
  spiral2.rotation.x = -Math.PI / 4;
  spiral2.rotation.z = Math.PI / 2;
  const eventHorizon = mesh(new THREE.SphereGeometry(0.2, 20, 16), 0x000000);
  eventHorizon.position.y = 0.25;
  const glow = mesh(new THREE.SphereGeometry(0.05, 8, 8), 0x99ffff);
  glow.position.set(0, 0.25, 0);
  group.add(core, disk, spiral1, spiral2, eventHorizon, glow);
  return group;
}
function createPrismOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.OctahedronGeometry(0.2, 0), 0xffaa00);
  core.position.y = 0.25;
  const ring1 = mesh(new THREE.TorusGeometry(0.26, 0.02, 6, 12), 0xffcc44);
  ring1.position.y = 0.25;
  ring1.rotation.x = Math.PI / 3;
  const ring2 = ring1.clone();
  ring2.rotation.x = -Math.PI / 3;
  ring2.rotation.z = Math.PI / 2;
  const shard1 = mesh(new THREE.ConeGeometry(0.06, 0.15, 4), 0xffffff);
  shard1.position.set(0.18, 0.35, 0);
  const shard2 = shard1.clone();
  shard2.position.set(-0.15, 0.3, 0.12);
  const glow = mesh(new THREE.SphereGeometry(0.05, 8, 8), 0xffdd88);
  glow.position.set(0, 0.15, 0);
  group.add(core, ring1, ring2, shard1, shard2, glow);
  return group;
}

function createNeonOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 16, 16), 0x00ff00);
  core.position.y = 0.25;
  const ring1 = mesh(new THREE.TorusGeometry(0.28, 0.02, 6, 16), 0x44ff44);
  ring1.position.y = 0.25;
  ring1.rotation.x = Math.PI / 4;
  const ring2 = ring1.clone();
  ring2.rotation.x = -Math.PI / 4;
  ring2.rotation.z = Math.PI / 2;
  const pulse1 = mesh(new THREE.SphereGeometry(0.05, 8, 8), 0x88ff88);
  pulse1.position.set(0.18, 0.35, 0);
  const pulse2 = pulse1.clone();
  pulse2.position.set(-0.15, 0.3, 0.12);
  const glow = mesh(new THREE.SphereGeometry(0.07, 8, 8), 0xccffcc);
  glow.position.set(0, 0.15, 0);
  group.add(core, ring1, ring2, pulse1, pulse2, glow);
  return group;
}

function createHyperOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 16, 16), 0xff00ff);
  core.position.y = 0.25;
  const ring1 = mesh(new THREE.TorusGeometry(0.3, 0.02, 6, 16), 0xff44ff);
  ring1.position.y = 0.25;
  ring1.rotation.x = Math.PI / 3;
  const ring2 = ring1.clone();
  ring2.rotation.x = -Math.PI / 3;
  ring2.rotation.z = Math.PI / 2;
  const ring3 = ring1.clone();
  ring3.rotation.x = Math.PI / 2;
  ring3.rotation.y = Math.PI / 4;
  const sparkle1 = mesh(new THREE.SphereGeometry(0.04, 6, 6), 0xffffff);
  sparkle1.position.set(0.2, 0.35, 0);
  const sparkle2 = sparkle1.clone();
  sparkle2.position.set(-0.15, 0.3, 0.15);
  const glow = mesh(new THREE.SphereGeometry(0.06, 8, 8), 0xff88ff);
  glow.position.set(0.1, 0.15, 0.1);
  group.add(core, ring1, ring2, ring3, sparkle1, sparkle2, glow);
  return group;
}

function createQuantumOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.18, 16, 16), 0x00aaff);
  core.position.y = 0.25;
  const ring1 = mesh(new THREE.TorusGeometry(0.25, 0.015, 6, 16), 0x44ccff);
  ring1.position.y = 0.25;
  ring1.rotation.x = Math.PI / 4;
  const ring2 = ring1.clone();
  ring2.rotation.x = -Math.PI / 4;
  ring2.rotation.z = Math.PI / 2;
  const particle1 = mesh(new THREE.SphereGeometry(0.04, 6, 6), 0x88eeff);
  particle1.position.set(0.2, 0.3, 0);
  const particle2 = particle1.clone();
  particle2.position.set(-0.15, 0.35, 0.1);
  const particle3 = particle1.clone();
  particle3.position.set(0, 0.4, -0.12);
  const glow = mesh(new THREE.SphereGeometry(0.05, 8, 8), 0xccffff);
  glow.position.set(0.1, 0.15, 0.1);
  group.add(core, ring1, ring2, particle1, particle2, particle3, glow);
  return group;
}

function createPlasmaOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 16, 16), 0x00ff88);
  core.position.y = 0.25;
  const ring1 = mesh(new THREE.TorusGeometry(0.28, 0.02, 6, 16), 0x44ffaa);
  ring1.position.y = 0.25;
  ring1.rotation.x = Math.PI / 3;
  const ring2 = ring1.clone();
  ring2.rotation.x = -Math.PI / 3;
  ring2.rotation.z = Math.PI / 2;
  const bolt1 = mesh(new THREE.ConeGeometry(0.03, 0.25, 3), 0x88ffcc);
  bolt1.position.set(0.2, 0.3, 0);
  bolt1.rotation.z = -Math.PI / 2;
  const bolt2 = bolt1.clone();
  bolt2.position.set(-0.15, 0.35, 0.1);
  bolt2.rotation.z = Math.PI / 2;
  const glow = mesh(new THREE.SphereGeometry(0.06, 8, 8), 0xaaffdd);
  glow.position.set(0.1, 0.15, 0.1);
  group.add(core, ring1, ring2, bolt1, bolt2, glow);
  return group;
}

function createCosmicOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 16, 16), 0x220044);
  core.position.y = 0.25;
  const galaxy1 = mesh(new THREE.TorusGeometry(0.28, 0.015, 6, 24), 0x440088);
  galaxy1.position.y = 0.25;
  galaxy1.rotation.x = Math.PI / 3;
  const galaxy2 = galaxy1.clone();
  galaxy2.rotation.x = -Math.PI / 3;
  galaxy2.rotation.z = Math.PI / 2;
  const star1 = mesh(new THREE.SphereGeometry(0.02, 6, 6), 0xffffff);
  star1.position.set(0.25, 0.35, 0);
  const star2 = star1.clone();
  star2.position.set(-0.2, 0.3, 0.15);
  const star3 = star1.clone();
  star3.position.set(0.1, 0.4, -0.1);
  const star4 = star1.clone();
  star4.position.set(-0.1, 0.25, -0.15);
  const nebula = mesh(new THREE.SphereGeometry(0.06, 8, 8), 0x6622aa);
  nebula.position.set(0.15, 0.2, 0.1);
  group.add(core, galaxy1, galaxy2, star1, star2, star3, star4, nebula);
  return group;
}

function createNebulaOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 16, 16), 0x442288);
  core.position.y = 0.25;
  const cloud1 = mesh(new THREE.SphereGeometry(0.08, 8, 8), 0x6644aa);
  cloud1.position.set(0.2, 0.3, 0);
  const cloud2 = cloud1.clone();
  cloud2.position.set(-0.15, 0.35, 0.1);
  const cloud3 = cloud1.clone();
  cloud3.position.set(0, 0.3, -0.15);
  const star1 = mesh(new THREE.SphereGeometry(0.02, 6, 6), 0xffffff);
  star1.position.set(0.25, 0.4, 0);
  const star2 = star1.clone();
  star2.position.set(-0.2, 0.35, 0.12);
  const star3 = star1.clone();
  star3.position.set(0.1, 0.45, -0.1);
  const ring = mesh(new THREE.TorusGeometry(0.3, 0.01, 6, 24), 0x8866cc);
  ring.position.y = 0.25;
  ring.rotation.x = Math.PI / 2;
  group.add(core, cloud1, cloud2, cloud3, star1, star2, star3, ring);
  return group;
}

function createArcaneBurstOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 16, 16), 0x6644ff);
  core.position.y = 0.25;
  const ring1 = mesh(new THREE.TorusGeometry(0.28, 0.02, 6, 16), 0x8866ff);
  ring1.position.y = 0.25;
  ring1.rotation.x = Math.PI / 3;
  const ring2 = ring1.clone();
  ring2.rotation.x = -Math.PI / 3;
  ring2.rotation.z = Math.PI / 2;
  const shard1 = mesh(new THREE.ConeGeometry(0.05, 0.2, 4), 0xaa88ff);
  shard1.position.set(0.2, 0.3, 0);
  shard1.rotation.z = -Math.PI / 4;
  const shard2 = shard1.clone();
  shard2.position.set(-0.15, 0.35, 0.1);
  shard2.rotation.z = Math.PI / 4;
  const glow = mesh(new THREE.SphereGeometry(0.04, 8, 8), 0xcc99ff);
  glow.position.set(0.1, 0.15, 0.1);
  group.add(core, ring1, ring2, shard1, shard2, glow);
  return group;
}

function createChaosOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 16, 16), 0xaa44ff);
  core.position.y = 0.25;
  const shard1 = mesh(new THREE.ConeGeometry(0.06, 0.25, 3), 0xff44aa);
  shard1.position.set(0.2, 0.3, 0);
  shard1.rotation.z = -Math.PI / 3;
  const shard2 = shard1.clone();
  shard2.position.set(-0.15, 0.35, 0.1);
  shard2.rotation.z = Math.PI / 4;
  const shard3 = shard1.clone();
  shard3.position.set(0, 0.3, -0.15);
  shard3.rotation.x = Math.PI / 3;
  const shard4 = shard1.clone();
  shard4.position.set(0.1, 0.4, 0.1);
  shard4.rotation.z = -Math.PI / 6;
  const ring = mesh(new THREE.TorusGeometry(0.3, 0.012, 6, 24), 0xcc66ff);
  ring.position.y = 0.25;
  ring.rotation.x = Math.PI / 2;
  const sparkle = mesh(new THREE.SphereGeometry(0.04, 8, 8), 0xff88ff);
  sparkle.position.set(0.25, 0.15, 0);
  group.add(core, shard1, shard2, shard3, shard4, ring, sparkle);
  return group;
}

function createNatureOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 16, 16), 0x44aa44);
  core.position.y = 0.25;
  const leaf1 = mesh(new THREE.ConeGeometry(0.08, 0.2, 4), 0x66cc66);
  leaf1.position.set(0.2, 0.3, 0);
  leaf1.rotation.z = -Math.PI / 4;
  const leaf2 = leaf1.clone();
  leaf2.position.set(-0.15, 0.35, 0.1);
  leaf2.rotation.z = Math.PI / 4;
  const leaf3 = leaf1.clone();
  leaf3.position.set(0, 0.3, -0.15);
  leaf3.rotation.x = Math.PI / 4;
  const stem = mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.15, 6), 0x446622);
  stem.position.set(0, 0.4, 0);
  const ring = mesh(new THREE.TorusGeometry(0.3, 0.012, 6, 24), 0x88dd88);
  ring.position.y = 0.25;
  ring.rotation.x = Math.PI / 2;
  const berry = mesh(new THREE.SphereGeometry(0.04, 8, 8), 0xff4444);
  berry.position.set(0.15, 0.15, 0.1);
  group.add(core, leaf1, leaf2, leaf3, stem, ring, berry);
  return group;
}

function createSpiritOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 16, 16), 0xaaccff);
  core.position.y = 0.25;
  const wisp1 = mesh(new THREE.SphereGeometry(0.06, 8, 8), 0xccddff);
  wisp1.position.set(0.2, 0.3, 0);
  const wisp2 = wisp1.clone();
  wisp2.position.set(-0.15, 0.35, 0.1);
  const wisp3 = wisp1.clone();
  wisp3.position.set(0, 0.4, -0.12);
  const trail1 = mesh(new THREE.ConeGeometry(0.03, 0.2, 4), 0x88aaff);
  trail1.position.set(0.1, 0.1, 0);
  trail1.rotation.x = Math.PI;
  const trail2 = trail1.clone();
  trail2.position.set(-0.08, 0.12, 0.08);
  const ring = mesh(new THREE.TorusGeometry(0.3, 0.01, 6, 24), 0xbbddff);
  ring.position.y = 0.25;
  ring.rotation.x = Math.PI / 2;
  group.add(core, wisp1, wisp2, wisp3, trail1, trail2, ring);
  return group;
}

function createRuneOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 16, 16), 0x44aa88);
  core.position.y = 0.25;
  const rune1 = mesh(new THREE.BoxGeometry(0.08, 0.2, 0.02), 0x66ccaa);
  rune1.position.set(0.2, 0.3, 0);
  rune1.rotation.z = -Math.PI / 6;
  const rune2 = rune1.clone();
  rune2.position.set(-0.15, 0.35, 0.1);
  rune2.rotation.z = Math.PI / 6;
  const rune3 = rune1.clone();
  rune3.position.set(0, 0.3, -0.15);
  rune3.rotation.x = Math.PI / 6;
  const ring = mesh(new THREE.TorusGeometry(0.3, 0.012, 6, 24), 0x88ddbb);
  ring.position.y = 0.25;
  ring.rotation.x = Math.PI / 2;
  const glow = mesh(new THREE.SphereGeometry(0.05, 8, 8), 0xaaffdd);
  glow.position.set(0.1, 0.15, 0.1);
  group.add(core, rune1, rune2, rune3, ring, glow);
  return group;
}

function createStarOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.15, 16, 16), 0xffff88);
  core.position.y = 0.25;
  const star1 = mesh(new THREE.ConeGeometry(0.04, 0.3, 4), 0xffdd44);
  star1.position.set(0.2, 0.3, 0);
  star1.rotation.z = -Math.PI / 2;
  const star2 = star1.clone();
  star2.position.set(-0.2, 0.3, 0);
  star2.rotation.z = Math.PI / 2;
  const star3 = star1.clone();
  star3.position.set(0, 0.3, 0.2);
  star3.rotation.x = Math.PI / 2;
  const star4 = star1.clone();
  star4.position.set(0, 0.3, -0.2);
  star4.rotation.x = -Math.PI / 2;
  const halo = mesh(new THREE.TorusGeometry(0.3, 0.015, 6, 24), 0xffee66);
  halo.position.y = 0.25;
  halo.rotation.x = Math.PI / 2;
  const sparkle = mesh(new THREE.SphereGeometry(0.03, 8, 8), 0xffffff);
  sparkle.position.set(0.25, 0.4, 0);
  group.add(core, star1, star2, star3, star4, halo, sparkle);
  return group;
}

function createVoidOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 16, 16), 0x0a001a);
  core.position.y = 0.25;
  const ring1 = mesh(new THREE.TorusGeometry(0.3, 0.02, 6, 16), 0x4400aa);
  ring1.position.y = 0.25;
  ring1.rotation.x = Math.PI / 3;
  const ring2 = ring1.clone();
  ring2.rotation.x = -Math.PI / 3;
  ring2.rotation.z = Math.PI / 2;
  const shard1 = mesh(new THREE.ConeGeometry(0.05, 0.2, 4), 0x6600cc);
  shard1.position.set(0.2, 0.3, 0);
  shard1.rotation.z = -Math.PI / 4;
  const shard2 = shard1.clone();
  shard2.position.set(-0.2, 0.3, 0);
  shard2.rotation.z = Math.PI / 4;
  const sparkle = mesh(new THREE.SphereGeometry(0.04, 8, 8), 0xaa44ff);
  sparkle.position.set(0.15, 0.15, 0.15);
  group.add(core, ring1, ring2, shard1, shard2, sparkle);
  return group;
}

function createFireOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.18, 16, 16), 0xff2200);
  core.position.y = 0.25;
  const flame1 = mesh(new THREE.ConeGeometry(0.1, 0.3, 6), 0xff4400);
  flame1.position.set(0, 0.45, 0);
  const flame2 = flame1.clone();
  flame2.position.set(0.15, 0.35, 0.1);
  flame2.rotation.z = -0.3;
  const flame3 = flame1.clone();
  flame3.position.set(-0.15, 0.35, -0.1);
  flame3.rotation.z = 0.3;
  const ember = mesh(new THREE.SphereGeometry(0.05, 8, 8), 0xffaa00);
  ember.position.set(0.22, 0.15, 0);
  const ember2 = ember.clone();
  ember2.position.set(-0.18, 0.2, 0.15);
  const ring = mesh(new THREE.TorusGeometry(0.3, 0.012, 6, 24), 0xff6600);
  ring.position.y = 0.25;
  ring.rotation.x = Math.PI / 2;
  group.add(core, flame1, flame2, flame3, ember, ember2, ring);
  return group;
}

function createStormOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.18, 16, 16), 0x88aacc);
  core.position.y = 0.25;
  const lightning1 = mesh(new THREE.ConeGeometry(0.02, 0.35, 3), 0xffff44);
  lightning1.position.set(0.15, 0.4, 0);
  lightning1.rotation.z = -0.5;
  const lightning2 = lightning1.clone();
  lightning2.position.set(-0.1, 0.35, 0.12);
  lightning2.rotation.z = 0.3;
  const lightning3 = lightning1.clone();
  lightning3.position.set(0.05, 0.45, -0.1);
  lightning3.rotation.x = 0.6;
  const cloud1 = mesh(new THREE.SphereGeometry(0.08, 8, 8), 0xcccccc);
  cloud1.position.set(0.2, 0.2, 0);
  const cloud2 = cloud1.clone();
  cloud2.position.set(-0.15, 0.25, 0.1);
  const ring = mesh(new THREE.TorusGeometry(0.32, 0.012, 6, 24), 0xaaccff);
  ring.position.y = 0.25;
  ring.rotation.x = Math.PI / 2;
  group.add(core, lightning1, lightning2, lightning3, cloud1, cloud2, ring);
  return group;
}

function createIceOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 16, 16), 0xccddff);
  core.position.y = 0.25;
  const spike1 = mesh(new THREE.ConeGeometry(0.06, 0.25, 4), 0xffffff);
  spike1.position.set(0.2, 0.3, 0);
  spike1.rotation.z = -Math.PI / 6;
  const spike2 = spike1.clone();
  spike2.position.set(-0.15, 0.35, 0.1);
  spike2.rotation.z = Math.PI / 6;
  const spike3 = spike1.clone();
  spike3.position.set(0, 0.3, -0.15);
  spike3.rotation.x = Math.PI / 6;
  const spike4 = spike1.clone();
  spike4.position.set(0.1, 0.4, 0.1);
  spike4.rotation.z = -Math.PI / 3;
  const ring = mesh(new THREE.TorusGeometry(0.3, 0.012, 6, 24), 0xaaddff);
  ring.position.y = 0.25;
  ring.rotation.x = Math.PI / 2;
  group.add(core, spike1, spike2, spike3, spike4, ring);
  return group;
}

function createWaterOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 16, 16), 0x2288cc);
  core.position.y = 0.25;
  const wave1 = mesh(new THREE.TorusGeometry(0.25, 0.02, 6, 16), 0x44aadd);
  wave1.position.y = 0.25;
  wave1.rotation.x = Math.PI / 3;
  const wave2 = wave1.clone();
  wave2.rotation.x = -Math.PI / 3;
  wave2.rotation.z = Math.PI / 2;
  const drop1 = mesh(new THREE.SphereGeometry(0.05, 8, 8), 0x88ccff);
  drop1.position.set(0.2, 0.35, 0);
  const drop2 = drop1.clone();
  drop2.position.set(-0.15, 0.3, 0.12);
  const ring = mesh(new THREE.TorusGeometry(0.3, 0.01, 6, 24), 0x66bbff);
  ring.position.y = 0.25;
  ring.rotation.x = Math.PI / 2;
  group.add(core, wave1, wave2, drop1, drop2, ring);
  return group;
}

function createWindOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.18, 16, 16), 0xccffee);
  core.position.y = 0.25;
  const spiral1 = mesh(new THREE.TorusGeometry(0.25, 0.02, 6, 16), 0xaaffff);
  spiral1.position.y = 0.25;
  spiral1.rotation.x = Math.PI / 4;
  const spiral2 = spiral1.clone();
  spiral2.rotation.x = -Math.PI / 4;
  spiral2.rotation.z = Math.PI / 2;
  const gust1 = mesh(new THREE.ConeGeometry(0.04, 0.2, 4), 0xffffff);
  gust1.position.set(0.2, 0.3, 0);
  gust1.rotation.z = -Math.PI / 2;
  const gust2 = gust1.clone();
  gust2.position.set(-0.15, 0.25, 0.1);
  gust2.rotation.z = Math.PI / 2;
  const ring = mesh(new THREE.TorusGeometry(0.32, 0.01, 6, 24), 0xddffff);
  ring.position.y = 0.25;
  ring.rotation.x = Math.PI / 2;
  group.add(core, spiral1, spiral2, gust1, gust2, ring);
  return group;
}

function createEarthOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.22, 16, 16), 0x664422);
  core.position.y = 0.25;
  const rock1 = mesh(new THREE.DodecahedronGeometry(0.08, 0), 0x886633);
  rock1.position.set(0.2, 0.3, 0);
  const rock2 = rock1.clone();
  rock2.position.set(-0.15, 0.35, 0.1);
  const rock3 = rock1.clone();
  rock3.position.set(0, 0.3, -0.15);
  const ring = mesh(new THREE.TorusGeometry(0.3, 0.012, 6, 24), 0x997744);
  ring.position.y = 0.25;
  ring.rotation.x = Math.PI / 2;
  const sprout = mesh(new THREE.ConeGeometry(0.04, 0.15, 4), 0x44aa22);
  sprout.position.set(0.1, 0.4, 0);
  group.add(core, rock1, rock2, rock3, ring, sprout);
  return group;
}

function createLightOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 16, 16), 0xffffcc);
  core.position.y = 0.25;
  const ray1 = mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.4, 6), 0xffff88);
  ray1.position.set(0.2, 0.25, 0);
  ray1.rotation.z = Math.PI / 2;
  const ray2 = ray1.clone();
  ray2.rotation.z = -Math.PI / 2;
  const ray3 = ray1.clone();
  ray3.rotation.x = Math.PI / 2;
  const ray4 = ray1.clone();
  ray4.rotation.x = -Math.PI / 2;
  const halo = mesh(new THREE.TorusGeometry(0.35, 0.015, 6, 24), 0xffeeaa);
  halo.position.y = 0.25;
  halo.rotation.x = Math.PI / 2;
  const sparkle = mesh(new THREE.SphereGeometry(0.05, 8, 8), 0xffffff);
  sparkle.position.set(0.25, 0.35, 0);
  group.add(core, ray1, ray2, ray3, ray4, halo, sparkle);
  return group;
}

function createPoisonOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 16, 16), 0x00aa44);
  core.position.y = 0.25;
  const bubble1 = mesh(new THREE.SphereGeometry(0.06, 8, 8), 0x44ff88);
  bubble1.position.set(0.2, 0.3, 0);
  const bubble2 = bubble1.clone();
  bubble2.position.set(-0.15, 0.35, 0.1);
  const bubble3 = bubble1.clone();
  bubble3.position.set(0.05, 0.4, -0.12);
  const ring = mesh(new THREE.TorusGeometry(0.3, 0.01, 6, 24), 0x00ff44);
  ring.position.y = 0.25;
  ring.rotation.x = Math.PI / 2;
  const drip = mesh(new THREE.ConeGeometry(0.04, 0.15, 4), 0x006622);
  drip.position.set(0, 0.05, 0.15);
  drip.rotation.x = Math.PI;
  group.add(core, bubble1, bubble2, bubble3, ring, drip);
  return group;
}

function createBloodOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 16, 16), 0x880000);
  core.position.y = 0.25;
  const drip1 = mesh(new THREE.ConeGeometry(0.06, 0.2, 4), 0xaa0000);
  drip1.position.set(0.15, 0.1, 0);
  drip1.rotation.x = Math.PI;
  const drip2 = drip1.clone();
  drip2.position.set(-0.1, 0.15, 0.12);
  const drip3 = drip1.clone();
  drip3.position.set(0, 0.05, -0.15);
  const ring = mesh(new THREE.TorusGeometry(0.3, 0.01, 6, 24), 0xcc0000);
  ring.position.y = 0.25;
  ring.rotation.x = Math.PI / 2;
  const spark = mesh(new THREE.SphereGeometry(0.04, 8, 8), 0xff4444);
  spark.position.set(0.2, 0.35, 0);
  group.add(core, drip1, drip2, drip3, ring, spark);
  return group;
}

function createShadowOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 16, 16), 0x220022);
  core.position.y = 0.25;
  const wisp1 = mesh(new THREE.SphereGeometry(0.06, 8, 8), 0x440044);
  wisp1.position.set(0.25, 0.3, 0);
  const wisp2 = wisp1.clone();
  wisp2.position.set(-0.2, 0.35, 0.1);
  const wisp3 = wisp1.clone();
  wisp3.position.set(0, 0.3, -0.2);
  const ring = mesh(new THREE.TorusGeometry(0.3, 0.01, 6, 24), 0x660066);
  ring.position.y = 0.25;
  ring.rotation.x = Math.PI / 2;
  const spike1 = mesh(new THREE.ConeGeometry(0.03, 0.15, 4), 0x330033);
  spike1.position.set(0.15, 0.1, 0.15);
  const spike2 = spike1.clone();
  spike2.position.set(-0.15, 0.1, -0.15);
  group.add(core, wisp1, wisp2, wisp3, ring, spike1, spike2);
  return group;
}

function createThunderOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.18, 12, 12), 0xffff44);
  core.position.y = 0.25;
  const bolt1 = mesh(new THREE.ConeGeometry(0.04, 0.3, 4), 0xffdd22);
  bolt1.position.set(0.15, 0.4, 0);
  bolt1.rotation.z = -0.4;
  const bolt2 = bolt1.clone();
  bolt2.position.set(-0.1, 0.35, 0.12);
  bolt2.rotation.z = 0.3;
  const bolt3 = bolt1.clone();
  bolt3.position.set(0.05, 0.45, -0.1);
  bolt3.rotation.x = 0.5;
  const ring = mesh(new THREE.TorusGeometry(0.3, 0.012, 6, 24), 0xffee66);
  ring.position.y = 0.25;
  ring.rotation.x = Math.PI / 2;
  const spark = mesh(new THREE.SphereGeometry(0.05, 8, 8), 0xffffff);
  spark.position.set(0.25, 0.15, 0);
  group.add(core, bolt1, bolt2, bolt3, ring, spark);
  return group;
}

function createFrostOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 16, 16), 0x88ccff);
  core.position.y = 0.25;
  const shard1 = mesh(new THREE.ConeGeometry(0.08, 0.3, 4), 0xaaddff);
  shard1.position.set(0.15, 0.35, 0);
  shard1.rotation.z = -Math.PI / 6;
  const shard2 = shard1.clone();
  shard2.position.set(-0.15, 0.35, 0);
  shard2.rotation.z = Math.PI / 6;
  const shard3 = shard1.clone();
  shard3.position.set(0, 0.35, 0.15);
  shard3.rotation.x = -Math.PI / 6;
  const shard4 = shard1.clone();
  shard4.position.set(0, 0.35, -0.15);
  shard4.rotation.x = Math.PI / 6;
  const ring = mesh(new THREE.TorusGeometry(0.3, 0.012, 6, 24), 0xccddff);
  ring.position.y = 0.25;
  ring.rotation.x = Math.PI / 2;
  group.add(core, shard1, shard2, shard3, shard4, ring);
  return group;
}

function createRingOrb(): THREE.Group {
  const group = new THREE.Group();
  const orb = mesh(new THREE.SphereGeometry(0.22, 14, 14), 0x7777ff);
  orb.position.y = 0.25;
  const band = mesh(new THREE.TorusGeometry(0.3, 0.02, 6, 24), 0xaaaaee);
  band.position.y = 0.25;
  band.rotation.x = Math.PI / 2;
  const gem = mesh(new THREE.OctahedronGeometry(0.08, 0), 0x4488ff);
  gem.position.set(0, 0.25, 0.28);
  group.add(orb, band, gem);
  return group;
}

function createSpiralOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 12, 12), 0xccccff);
  core.position.y = 0.25;
  const spiral1 = mesh(new THREE.TorusGeometry(0.28, 0.015, 6, 24), 0x8888ff);
  spiral1.position.y = 0.25;
  spiral1.rotation.x = Math.PI / 2;
  const spiral2 = spiral1.clone();
  spiral2.rotation.z = Math.PI / 3;
  const spiral3 = spiral1.clone();
  spiral3.rotation.z = 2 * Math.PI / 3;
  group.add(core, spiral1, spiral2, spiral3);
  return group;
}

function createFangOrb(): THREE.Group {
  const group = new THREE.Group();
  const orb = mesh(new THREE.SphereGeometry(0.2, 12, 12), 0xffffff);
  orb.position.y = 0.25;
  const fang1 = mesh(new THREE.ConeGeometry(0.05, 0.3, 4), 0xeeeeee);
  fang1.position.set(0.15, 0.25, 0);
  fang1.rotation.z = Math.PI / 4;
  const fang2 = mesh(new THREE.ConeGeometry(0.05, 0.3, 4), 0xeeeeee);
  fang2.position.set(-0.15, 0.25, 0);
  fang2.rotation.z = -Math.PI / 4;
  const fang3 = mesh(new THREE.ConeGeometry(0.05, 0.3, 4), 0xeeeeee);
  fang3.position.set(0, 0.25, 0.15);
  fang3.rotation.x = -Math.PI / 4;
  const fang4 = mesh(new THREE.ConeGeometry(0.05, 0.3, 4), 0xeeeeee);
  fang4.position.set(0, 0.25, -0.15);
  fang4.rotation.x = Math.PI / 4;
  group.add(orb, fang1, fang2, fang3, fang4);
  return group;
}

function createChainOrb(): THREE.Group {
  const group = new THREE.Group();
  const core = mesh(new THREE.SphereGeometry(0.2, 12, 12), 0x4488ff);
  core.position.y = 0.25;
  const link1 = mesh(new THREE.TorusGeometry(0.28, 0.02, 6, 24), 0x66aaff);
  link1.position.y = 0.25;
  link1.rotation.x = Math.PI / 2;
  const link2 = link1.clone();
  link2.position.z = 0.2;
  const link3 = link1.clone();
  link3.position.z = -0.2;
  group.add(core, link1, link2, link3);
  return group;
}

function createRingPickup(): THREE.Group {
  const group = new THREE.Group();
  const band = mesh(new THREE.TorusGeometry(0.12, 0.03, 6, 16), 0xd4a017);
  band.rotation.x = Math.PI / 2;
  band.position.y = 0.03;
  const gem = mesh(new THREE.OctahedronGeometry(0.05, 0), 0x4444ff);
  gem.position.set(0, 0.09, 0.12);
  group.add(band, gem);
  return group;
}

function createPlayerAvatar(): THREE.Group {
  const group = new THREE.Group();
  const body = mesh(new THREE.CapsuleGeometry(0.35, 1.0, 4, 8), 0x4f8fd8);
  body.position.y = 1.0;
  const head = mesh(new THREE.SphereGeometry(0.22, 8, 8), 0xf5c5a3);
  head.position.y = 1.9;
  group.add(body, head);
  return group;
}

function createPistolPickup(): THREE.Group {
  const group = new THREE.Group();
  const grip = mesh(new THREE.BoxGeometry(0.12, 0.28, 0.08), 0x3a3a3a);
  grip.rotation.z = -0.3;
  grip.position.set(0, 0.1, 0);
  const slideTex = getTiledSurfaceTexture({ family: 'metal', variant: 'pistol' }, 2, 1);
  const slideMat = new THREE.MeshLambertMaterial({ color: 0xaaaaaa, flatShading: true, map: slideTex });
  const slide = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.1, 0.06), slideMat);
  slide.position.set(0.1, 0.28, 0);
  group.add(grip, slide);
  return group;
}

function createAssaultRiflePickup(): THREE.Group {
  const group = new THREE.Group();
  const receiver = mesh(new THREE.BoxGeometry(0.8, 0.12, 0.08), 0x454545);
  receiver.position.set(0, 0.12, 0);
  const stock = mesh(new THREE.BoxGeometry(0.3, 0.1, 0.08), 0x3a3222);
  stock.position.set(-0.55, 0.06, 0);
  const mag = mesh(new THREE.BoxGeometry(0.08, 0.2, 0.06), 0x2f2f2f);
  mag.position.set(0.05, -0.04, 0);
  const barrel = mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.4, 6), 0x4a4a4a);
  barrel.rotation.z = Math.PI / 2;
  barrel.position.set(0.6, 0.12, 0);
  group.add(receiver, stock, mag, barrel);
  return group;
}

function createSniperRiflePickup(): THREE.Group {
  const group = new THREE.Group();
  const body = mesh(new THREE.BoxGeometry(1.3, 0.1, 0.08), 0x3a3a2f);
  body.position.set(0, 0.1, 0);
  const stock = mesh(new THREE.BoxGeometry(0.25, 0.12, 0.08), 0x2e2e22);
  stock.position.set(-0.77, 0.08, 0);
  const scope = mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.3, 8), 0x222222);
  scope.rotation.z = Math.PI / 2;
  scope.position.set(0.1, 0.19, 0);
  const barrel = mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.5, 6), 0x444444);
  barrel.rotation.z = Math.PI / 2;
  barrel.position.set(0.9, 0.1, 0);
  group.add(body, stock, scope, barrel);
  return group;
}

function createGrenadeLauncherPickup(): THREE.Group {
  const group = new THREE.Group();
  const frame = mesh(new THREE.BoxGeometry(0.7, 0.16, 0.12), 0x4a4a3a);
  frame.position.set(0, 0.16, 0);
  const tube = mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.65, 8), 0x3a3a2a);
  tube.rotation.z = Math.PI / 2;
  tube.position.set(0.17, 0.24, 0);
  const grip = mesh(new THREE.BoxGeometry(0.1, 0.24, 0.1), 0x333323);
  grip.position.set(-0.18, 0.04, 0);
  group.add(frame, tube, grip);
  return group;
}

function createClub(): THREE.Group {
  const group = new THREE.Group();
  const handle = mesh(new THREE.CylinderGeometry(0.06, 0.08, 1.2, 8), 0x5a3a1a);
  handle.position.y = 0.6;
  const head = mesh(new THREE.SphereGeometry(0.22, 8, 8), 0x6b4a2a);
  head.position.y = 1.35;
  head.scale.set(1.4, 1.0, 1.0);
  group.add(handle, head);
  return group;
}

function createDagger(): THREE.Group {
  const group = new THREE.Group();
  const blade = mesh(new THREE.BoxGeometry(0.08, 0.55, 0.02), 0xaaaaaa);
  blade.position.y = 0.55;
  const guard = mesh(new THREE.BoxGeometry(0.22, 0.05, 0.12), 0x5a3a1a);
  guard.position.y = 0.25;
  const grip = mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.2, 6), 0x3a2a10);
  grip.position.y = 0.1;
  group.add(blade, guard, grip);
  return group;
}

function createLongsword(): THREE.Group {
  const group = new THREE.Group();
  const blade = mesh(new THREE.BoxGeometry(0.1, 1.1, 0.025), 0xbbbbbb);
  blade.position.y = 0.9;
  const guard = mesh(new THREE.BoxGeometry(0.35, 0.06, 0.14), 0x5a3a1a);
  guard.position.y = 0.3;
  const grip = mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.35, 6), 0x3a2a10);
  grip.position.y = 0.12;
  const pommel = mesh(new THREE.SphereGeometry(0.08, 8, 8), 0xd4a017);
  pommel.position.y = -0.08;
  group.add(blade, guard, grip, pommel);
  return group;
}

function createMacuahuitl(): THREE.Group {
  const group = new THREE.Group();
  const body = mesh(new THREE.BoxGeometry(0.12, 1.3, 0.04), 0x5a3a1a);
  body.position.y = 0.7;
  for (let i = 0; i < 6; i++) {
    const tooth = mesh(new THREE.BoxGeometry(0.18, 0.06, 0.03), 0xbbbbbb);
    tooth.position.set(0.12, 0.3 + i * 0.18, 0);
    group.add(tooth);
  }
  group.add(body);
  return group;
}

function createShortsword(): THREE.Group {
  const group = new THREE.Group();
  const blade = mesh(new THREE.BoxGeometry(0.09, 0.6, 0.02), 0xbbbbbb);
  blade.position.y = 0.5;
  const guard = mesh(new THREE.BoxGeometry(0.25, 0.05, 0.12), 0x5a3a1a);
  guard.position.y = 0.18;
  const grip = mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.2, 6), 0x3a2a10);
  grip.position.y = 0.08;
  group.add(blade, guard, grip);
  return group;
}

export function registerBuiltinModelAssets(): void {
  registerModelTemplate('model_crate_supply', createCrate);
  registerModelTemplate('model_barrel_rust', createBarrel);
  registerModelTemplate('model_player_spawn_point', createPlayerSpawnPointMarker);
  registerModelTemplate('model_tree_dead', createDeadTree);
  registerModelTemplate('model_tree_pine', createPineTree);
  registerModelTemplate('model_rock_large', createRock);
  registerModelTemplate('model_castle_wall', createCastleWall);
  registerModelTemplate('model_castle_arch', createCastleArch);
  registerModelTemplate('model_castle_floor_tile', createCastleFloorTile);
  registerModelTemplate('model_castle_bridge_segment', createCastleBridgeSegment);
  registerModelTemplate('model_dungeon_corridor', createDungeonCorridor);
  registerModelTemplate('model_dungeon_ritual_room', createDungeonRitualRoom);
  registerModelTemplate('model_dungeon_vertical_shaft', createDungeonVerticalShaft);
  registerModelTemplate('model_vegetation_vine', createVegetationVine);
  registerModelTemplate('model_vegetation_grass_cluster', createVegetationGrassCluster);
  registerModelTemplate('model_vegetation_mushroom_cluster', createVegetationMushroomCluster);
  registerModelTemplate('model_pillar_gothic', createPillarGothic);
  registerModelTemplate('model_pillar_industrial_beam', createPillarIndustrialBeam);
  registerModelTemplate('model_rock_rubble_pile', createRockRubblePile);
  registerModelTemplate('model_structural_block', createStructuralBlock);
  registerModelTemplate('model_hanging_light', createLightFixture);
  registerModelTemplate('model_locker_rust', createLocker);
  registerModelTemplate('model_medkit_pickup', createMedkit);
  registerModelTemplate('model_ammo_box', createAmmoBox);
  registerModelTemplate('model_weapon_shotgun', createShotgunPickup);
  registerModelTemplate('model_tome_dark', createTomeDark);
  registerModelTemplate('model_arcane_orb', createArcaneOrb);
  registerModelTemplate('model_nova_orb', createNovaOrb);
  registerModelTemplate('model_crystal_orb', createCrystalOrb);
  registerModelTemplate('model_flame_orb', createFlameOrb);
  registerModelTemplate('model_frost_orb', createFrostOrb);
  registerModelTemplate('model_ring_orb', createRingOrb);
  registerModelTemplate('model_spiral_orb', createSpiralOrb);
  registerModelTemplate('model_fang_orb', createFangOrb);
  registerModelTemplate('model_chain_orb', createChainOrb);
  registerModelTemplate('model_thunder_orb', createThunderOrb);
  registerModelTemplate('model_shadow_orb', createShadowOrb);
  registerModelTemplate('model_blood_orb', createBloodOrb);
  registerModelTemplate('model_poison_orb', createPoisonOrb);
  registerModelTemplate('model_light_orb', createLightOrb);
  registerModelTemplate('model_earth_orb', createEarthOrb);
  registerModelTemplate('model_wind_orb', createWindOrb);
  registerModelTemplate('model_water_orb', createWaterOrb);
  registerModelTemplate('model_ice_orb', createIceOrb);
  registerModelTemplate('model_storm_orb', createStormOrb);
  registerModelTemplate('model_fire_orb', createFireOrb);
  registerModelTemplate('model_void_orb', createVoidOrb);
  registerModelTemplate('model_star_orb', createStarOrb);
  registerModelTemplate('model_rune_orb', createRuneOrb);
  registerModelTemplate('model_spirit_orb', createSpiritOrb);
  registerModelTemplate('model_nature_orb', createNatureOrb);
  registerModelTemplate('model_chaos_orb', createChaosOrb);
  registerModelTemplate('model_arcane_burst_orb', createArcaneBurstOrb);
  registerModelTemplate('model_nebula_orb', createNebulaOrb);
  registerModelTemplate('model_cosmic_orb', createCosmicOrb);
  registerModelTemplate('model_plasma_orb', createPlasmaOrb);
  registerModelTemplate('model_quantum_orb', createQuantumOrb);
  registerModelTemplate('model_hyper_orb', createHyperOrb);
  registerModelTemplate('model_neon_orb', createNeonOrb);
  registerModelTemplate('model_prism_orb', createPrismOrb);
  registerModelTemplate('model_amber_orb', createAmberOrb);
  registerModelTemplate('model_obsidian_orb', createObsidianOrb);
  registerModelTemplate('model_celestial_orb', createCelestialOrb);
  registerModelTemplate('model_lava_orb', createLavaOrb);
  registerModelTemplate('model_eclipse_orb', createEclipseOrb);
  registerModelTemplate('model_mystic_orb', createMysticOrb);
  registerModelTemplate('model_radiant_orb', createRadiantOrb);
  registerModelTemplate('model_veil_orb', createVeilOrb);
  registerModelTemplate('model_novae_orb', createNovaeOrb);
  registerModelTemplate('model_twilight_orb', createTwilightOrb);
  registerModelTemplate('model_dawn_orb', createDawnOrb);
  registerModelTemplate('model_gale_orb', createGaleOrb);
  registerModelTemplate('model_glitch_orb', createGlitchOrb);
  registerModelTemplate('model_voidrift_orb', createVoidriftOrb);
  registerModelTemplate('model_apex_orb', createApexOrb);
  registerModelTemplate('model_singularity_orb', createSingularityOrb);
  registerModelTemplate('model_time_orb', createTimeOrb);
  registerModelTemplate('model_ring', createRingPickup);
  registerModelTemplate('model_player_avatar', createPlayerAvatar);
  registerModelTemplate('model_pistol', createPistolPickup);
  registerModelTemplate('model_assault_rifle', createAssaultRiflePickup);
  registerModelTemplate('model_sniper_rifle', createSniperRiflePickup);
  registerModelTemplate('model_grenade_launcher', createGrenadeLauncherPickup);
  registerModelTemplate('model_smg', createSmgPickup);
  registerModelTemplate('model_club', createClub);
  registerModelTemplate('model_dagger', createDagger);
  registerModelTemplate('model_longsword', createLongsword);
  registerModelTemplate('model_macuahuitl', createMacuahuitl);
  registerModelTemplate('model_shortsword', createShortsword);

  // ── Road and ground kit ───────────────────────────────────────────────────
  // Four road surfaces and five ground plates, all built by `road_kit.ts` from
  // ONE cross-section. A tile and the frontier's ribbon therefore draw the same
  // road — the map's own roads are built by `buildRoadStripGeometry` in
  // `AureliaFrontierWorldBuilder`, not by a second copy of this shape.
  for (const roadStyle of ['dirt', 'cobble', 'flagstone', 'timber'] as const) {
    registerModelTemplate(`model_road_section_${roadStyle}`, () => createRoadSection(roadStyle));
    // The bend variants are the same section with a total turn, and the exit
    // pose comes from `roadSectionExit` — a chain of them closes a corner
    // without a wedge of missing ground.
    registerModelTemplate(
      `model_road_section_${roadStyle}_bend`,
      () => createRoadSection(roadStyle, { bend: ROAD_SECTION_BEND }),
    );
  }
  for (const plateStyle of ['packed_earth', 'cobble', 'flagstone', 'mossy_stone', 'timber_deck'] as const) {
    registerModelTemplate(`model_ground_plate_${plateStyle}`, () => createGroundPlate(plateStyle));
  }

  // Alias, not a rename. `DataRegistry` points two item templates at
  // `model_shotgun`, which has never existed — the registry has only ever
  // held `model_weapon_shotgun`. Renaming the registered key would fix the
  // registry and break `pickup_shotgun.json`, which correctly says
  // `model_weapon_shotgun`; the two sites disagree, so one of them has to
  // bend. Registering the alias bends neither content file: both vocabularies
  // resolve, and a future rename can drop this line once the item templates
  // are corrected at their own definition site.
  registerModelTemplate('model_shotgun', createShotgunPickup);

  // ── Tropical-horror families ──────────────────────────────────────────────
  // 65 models that `tropical_horror_prefabs.ts` declared as assetKeys but that
  // had no builder behind them. Every one of them rendered as the grey
  // wireframe fallback. They live in three sibling modules — altars, fetish,
  // fx — because 65 builders appended to this file would bury the original 33
  // and make the whole library unreadable in one screen.
  //
  // Registration is table-driven rather than 65 call lines: the families
  // already export their own key/builder pairs, and a new model becomes one
  // entry in its family's table instead of a line here plus a line over
  // there. That keeps the key and the builder adjacent, which is the property
  // that lets the asset-integrity validator find a mismatch by reading one
  // array instead of diffing two files.
  for (const [key, factory] of ALTAR_MODELS) registerModelTemplate(key, factory);
  for (const [key, factory] of FETISH_MODELS) registerModelTemplate(key, factory);
  for (const [key, factory] of FX_MODELS) registerModelTemplate(key, factory);
  for (const [key, factory] of ENEMY_MODELS) registerModelTemplate(key, factory);

  // ── Tropical dark-fantasy bundle ──────────────────────────────────
  // 169 models from the all-in-one pack, registered table-driven for
  // the same reason as the families above. Three of its keys
  // (model_weapon_shotgun, model_tome_dark, model_pillar_gothic) are
  // registered above already; registerModelTemplate is first-wins, so
  // those keep the versions this file authored.
  registerAllTropicalDarkFantasyModels(registerModelTemplate);

  // ── Authored `.glb` pack: 106 biome props ──
  //
  // These have NO template factory on purpose — the body is the file at
  // `public/assets/models/<key>.glb`. But `hasAsset` only knew about registered
  // factories and already-loaded objects, so the registry reported all 106 as
  // missing:
  //
  //   `[AssetIntegrity] 106 of 285 model key(s) do not resolve.`
  //
  // Two consequences, and the second is the one that mattered:
  //
  //  1. 106 false alarms in the console. A warning list that is wrong 106 times
  //     is not a warning list — it is the reason nobody reads the list.
  //  2. `resolvePrefabVisualSource` correctly refused to declare a body it could
  //     not verify, so `FrontierPackPresenter` fell through to "neither a
  //     resolvable assetKey nor any compositeMesh parts" and drew NOTHING for
  //     every biome prop in a pack spawn. The refusal was right; the facts it
  //     was given were wrong.
  //
  // Table-driven from the pack's own manifest: `props[i].template` is the key and
  // `props[i].file` the filename, which `BiomeAssetPack.test.ts` asserts are the
  // same string plus `.glb`. Adding a prop to the pack therefore cannot leave a
  // key unregistered here — there is no second list to update.
  for (const prop of BIOME_MANIFEST.props) {
    registerAuthoredModelAsset(prop.template, `/assets/models/${prop.file}`);
  }

  // ── CC0 additive pack ───────────────────────────────────────────────
  //
  // Authored `.glb` bodies with NO procedural template (keys are `cc0_*`),
  // table-driven from the generated registry so a new CC0 prop cannot leave a
  // key unregistered here — there is no second list to update.
  // `Cc0AssetPack.test.ts` asserts registry == manifest == disk.
  //
  // A CC0 key that ALSO had a procedural template would be skipped by
  // `registerAuthoredModelAsset` (first-wins); the guarded `registerModelTemplate`
  // above is what prevents that for the blockout keys a CC0 body overrides.
  for (const key of Object.keys(CC0_PROP_REGISTRY)) {
    // Files live under cc0/ (cc0_manifest.json `file` field, disk-verified);
    // the old `/assets/models/${key}.glb` path 404'd for every CC0 prop.
    registerAuthoredModelAsset(key, `/assets/models/cc0/${key}.glb`);
  }

  // ── Generic imported packs (avramania, and any future pack) ─────────
  // Table-driven from packRegistry.ts (regenerated by import-models.mjs), so a
  // new pack needs NO code edit here — drop files, run the importer, done.
  for (const [pack, reg] of Object.entries(MODEL_REGISTRIES)) {
    for (const key of Object.keys(reg)) {
      registerAuthoredModelAsset(key, `/assets/models/${pack}/${key}.glb`);
    }
  }
}