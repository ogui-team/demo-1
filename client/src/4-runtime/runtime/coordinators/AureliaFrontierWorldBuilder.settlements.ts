/**
 * Settlements component: towns, Crownspire Citadel, Throne Room, Verdant
 * Hollow fort, outposts, Sunwell camp, landmark sites, vendor stalls,
 * soulstone stations, waypoints, and quest NPCs.
 */

import * as THREE from 'three';
import type { WorldBuildContext } from './AureliaFrontierWorldBuilderContext';
import {
  AURELIA_NPCS,
  CITADEL_TERRACE,
  FRONTIER_SOULSTONE_STATIONS,
  FRONTIER_WAYPOINTS,
  LANDMARK_SITES,
  SUNWELL_BOARD_NPC_ID,
  SUNWELL_SMITH_NPC_ID,
  buildLandmarkBoxes,
} from '@shared/contracts';
import { AURELIA_VENDORS } from './AureliaEconomyService';
import { EDITOR_OVERLAY_GROUP_NAME } from '../../editor/EditorOverlayVisibility';
import { getTiledSurfaceTexture } from '@engine/2-systems/render/textures/SurfaceTextureLibrary';
import { createLabelSprite, distanceSquared } from './AureliaFrontierWorldBuilder.shared';
import { setRaycastLayers } from '@engine/1-kernel/core/public-api';

export function buildSettlements(ctx: WorldBuildContext): void {
  buildTowns(ctx);
  buildCitadel(ctx);
  buildThroneRoom(ctx);
  buildVerdantHollow(ctx);
  buildOutposts(ctx);
  buildSunwellCamp(ctx);
  buildLandmarks(ctx);
  buildVendorStalls(ctx);
  buildSoulstoneStations(ctx);
  buildWaypoints(ctx);
  buildQuestNPCs(ctx);
}

// ── Towns ─────────────────────────────────────────────────────────────────

function buildTowns(ctx: WorldBuildContext): void {
  const addTown = (name: string, center: { x: number; z: number }, rotation: number): void => {
    const centerGround = ctx.groundAt(center.x, center.z);
    const town = new THREE.Group();
    town.name = name.toLowerCase().replace(/\s+/g, '_');
    town.position.set(center.x, centerGround, center.z);
    town.rotation.y = rotation;
    ctx.root.add(town);

    const cos = Math.cos(rotation);
    const sin = Math.sin(rotation);
    const toWorld = (lx: number, lz: number): { x: number; z: number } => ({
      x: center.x + lx * cos + lz * sin,
      z: center.z - lx * sin + lz * cos,
    });

    const localMesh = (
      localName: string,
      lx: number,
      lz: number,
      width: number,
      height: number,
      depth: number,
      meshMaterial: THREE.Material,
      lift = 0,
    ): void => {
      const world = toWorld(lx, lz);
      const worldGround = ctx.groundAt(world.x, world.z);
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), meshMaterial);
      mesh.name = `${town.name}_${localName}`;
      mesh.position.set(lx, worldGround - centerGround + lift + height / 2, lz);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      setRaycastLayers(mesh, ['world', 'noninteractive']);
      town.add(mesh);
      ctx.addCollider(world.x, worldGround + lift + height / 2, world.z, width, height, depth);
    };

    // Houses, each on a sunken foundation pad.
    for (const [lx, lz, width, depth, height] of [
      [-16, -14, 12, 9, 7],
      [15, -15, 14, 10, 8],
      [-18, 13, 11, 11, 6],
      [16, 14, 12, 10, 7],
      [0, 19, 8, 7, 5],
      [-4, -4, 7, 6, 5],
    ]) {
      const world = toWorld(lx, lz);
      const padLowest = ctx.lowestGroundUnder(world.x, world.z, width * 0.5 + 1, depth * 0.5 + 1);
      const padLowestLocal = padLowest - centerGround;
      localMesh('foundation', lx, lz, width + 2, Math.max(0.6, height + 0.4), depth + 2, ctx.foundationMaterial, -height);
      void padLowestLocal;
      const houseWallTex = getTiledSurfaceTexture({ family: 'plaster', variant: 'house' }, Math.max(1, Math.round(width / 2)), Math.max(1, Math.round(height / 2)));
      const houseRoofTex = getTiledSurfaceTexture({ family: 'roof', variant: 'house' }, Math.max(1, Math.round((width + 1.8) / 1)), Math.max(1, Math.round(2.8 / 1)));
      const houseWallMaterial = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true, vertexColors: true, map: houseWallTex });
      const houseRoofMaterial = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true, vertexColors: true, map: houseRoofTex });
      localMesh('house', lx, lz, width, height, depth, houseWallMaterial);
      localMesh('roof', lx, lz, width + 1.8, 2.8, depth + 1.8, houseRoofMaterial, height);

      const houseBaseY = ctx.groundAt(world.x, world.z) - centerGround;
      const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.6, 0.9), ctx.stoneDarkMaterial);
      chimney.name = `${town.name}_chimney`;
      chimney.position.set(lx + width * 0.28, houseBaseY + height + 1.4, lz);
      chimney.castShadow = false;
      chimney.receiveShadow = true;
      setRaycastLayers(chimney, ['world', 'noninteractive']);
      town.add(chimney);
    }

    // Curtain wall with a gate gap on the north side.
    const wallHeight = 5;
    const halfSpan = 27;
    for (const [lx, lz, width, depth] of [
      [-halfSpan, 0, 1.4, 54],
      [halfSpan, 0, 1.4, 54],
      [0, -halfSpan, 34, 1.4],
      [-20, halfSpan, 14, 1.4],
      [20, halfSpan, 14, 1.4],
    ]) {
      localMesh('wall', lx, lz, width, wallHeight, depth, ctx.stoneDarkMaterial);
      localMesh('battlement', lx, lz, width + 0.6, 1.2, depth + 0.6, ctx.stoneMaterial, wallHeight);
    }
    for (const lx of [-11, 11]) {
      localMesh('gate_post', lx, halfSpan, 2.4, 7, 2.4, ctx.stoneDarkMaterial);
    }
    localMesh('gate_arch', 0, halfSpan, 24, 2, 2.4, ctx.woodMaterial, 7);

    const wellWorld = toWorld(0, 0);
    const well = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 2.4, 1.2, 12), ctx.stoneDarkMaterial);
    well.name = `${town.name}_well`;
    well.position.set(0, ctx.groundAt(wellWorld.x, wellWorld.z) - centerGround + 0.6, 0);
    well.receiveShadow = true;
    setRaycastLayers(well, ['world', 'noninteractive']);
    town.add(well);
    ctx.addCollider(wellWorld.x, ctx.groundAt(wellWorld.x, wellWorld.z) + 0.6, wellWorld.z, 4.4, 1.2, 4.4);

    const label = createLabelSprite(name, name === 'Emberfall' ? '#f0a45d' : '#8ed6a0', 18);
    label.position.set(0, 24, -4);
    town.add(label);

    // Decorative dressing (visual only, no colliders).
    for (let index = 0; index < 4; index += 1) {
      const crate = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.85, 0.85), ctx.woodMaterial);
      crate.name = `${town.name}_crate_${index}`;
      crate.position.set(-9 + index * 2.1, 0.425, 9);
      crate.castShadow = false;
      crate.receiveShadow = true;
      setRaycastLayers(crate, ['world', 'noninteractive']);
      town.add(crate);
    }
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.9, 8), ctx.stoneDarkMaterial);
    barrel.name = `${town.name}_barrel`;
    barrel.position.set(9, 0.45, -8);
    barrel.castShadow = false;
    barrel.receiveShadow = true;
    setRaycastLayers(barrel, ['world', 'noninteractive']);
    town.add(barrel);

    // Tagged last so `traverse` sees every town mesh.
    ctx.tagStaticLevelCategory(town, name);
  };

  addTown('Willowmere', { x: -318, z: 268 }, 0.18);
  addTown('Emberfall', { x: 296, z: -262 }, -0.28);
  addTown('Greenford', { x: -58, z: 316 }, 0.06);
}

// ── Crownspire Citadel ────────────────────────────────────────────────────

function buildCitadel(ctx: WorldBuildContext): void {
  const citadelBase = ctx.groundAt(0, 0);
  const citadelRoot = new THREE.Group();
  citadelRoot.name = 'crownspire_citadel';
  citadelRoot.position.set(0, citadelBase, 0);
  ctx.root.add(citadelRoot);

  const addCitadelMesh = (
    name: string,
    x: number,
    z: number,
    width: number,
    height: number,
    depth: number,
    meshMaterial: THREE.Material,
    lift = 0,
  ): void => {
    const worldGround = ctx.groundAt(x, z);
    const base = worldGround - citadelBase + lift;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), meshMaterial);
    mesh.name = `crownspire_${name}`;
    mesh.position.set(x, base + height / 2, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    setRaycastLayers(mesh, ['world', 'noninteractive']);
    citadelRoot.add(mesh);
    ctx.addCollider(x, worldGround + lift + height / 2, z, width, height, depth);
  };

  // Citadel terrace.
  {
    const terraceLowest = ctx.lowestGroundUnder(0, 0, CITADEL_TERRACE.halfWidth, CITADEL_TERRACE.halfDepth);
    const terraceHeight = Math.max(0.8, citadelBase - terraceLowest + 0.6);
    const terraceTop = terraceLowest + CITADEL_TERRACE.topLift;
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(CITADEL_TERRACE.width, terraceHeight, CITADEL_TERRACE.depth),
      ctx.foundationMaterial,
    );
    mesh.name = 'crownspire_terrace';
    mesh.position.set(0, terraceLowest - citadelBase - terraceHeight * 0.5 + CITADEL_TERRACE.topLift, 0);
    mesh.receiveShadow = true;
    setRaycastLayers(mesh, ['world', 'noninteractive']);
    citadelRoot.add(mesh);

    ctx.addCollider(
      0,
      terraceTop - terraceHeight * 0.5,
      0,
      CITADEL_TERRACE.width,
      terraceHeight,
      CITADEL_TERRACE.depth,
    );
  }

  addCitadelMesh('keep', 0, 0, 30, 22, 24, ctx.stoneMaterial);
  addCitadelMesh('keep_roof', 0, 0, 33, 4, 27, ctx.roofMaterial, 22);
  addCitadelMesh('inner_hall', 0, -32, 24, 13, 15, ctx.stoneMaterial);
  addCitadelMesh('inner_hall_roof', 0, -32, 27, 3, 18, ctx.roofMaterial, 13);

  for (const [x, z] of [[-42, -26], [42, -26], [-42, 30], [42, 30]]) {
    const worldGround = ctx.groundAt(x, z);
    const base = worldGround - citadelBase;
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(4.6, 5, 20, 8), ctx.stoneMaterial);
    shaft.name = 'crownspire_tower_shaft';
    shaft.position.set(x, base + 10, z);
    shaft.castShadow = true;
    setRaycastLayers(shaft, ['world', 'noninteractive']);
    citadelRoot.add(shaft);
    ctx.addCollider(x, worldGround + 10, z, 9, 20, 9);

    const crown = new THREE.Mesh(new THREE.CylinderGeometry(6, 6, 2, 8), ctx.stoneDarkMaterial);
    crown.name = 'crownspire_tower_crown';
    crown.position.set(x, base + 21, z);
    setRaycastLayers(crown, ['world', 'noninteractive']);
    citadelRoot.add(crown);

    const spire = new THREE.Mesh(new THREE.ConeGeometry(5, 8, 8), ctx.roofMaterial);
    spire.name = 'crownspire_tower_spire';
    spire.position.set(x, base + 26, z);
    spire.castShadow = true;
    setRaycastLayers(spire, ['world', 'noninteractive']);
    citadelRoot.add(spire);
  }

  for (const [x, z, width, depth] of [
    [0, -46, 96, 2.6],
    [-48, 2, 2.6, 76],
    [48, 2, 2.6, 76],
    [-26, 44, 44, 2.6],
    [26, 44, 44, 2.6],
  ]) {
    addCitadelMesh('curtain', x, z, width, 11, depth, ctx.stoneDarkMaterial);
    const reach = Math.floor(Math.max(width, depth) * 0.5 / 5);
    for (let offset = -reach; offset <= reach; offset += 1) {
      if (width > depth) addCitadelMesh('battlement', x + offset * 5, z, 2.4, 1.6, depth + 1, ctx.stoneMaterial, 11);
      else addCitadelMesh('battlement', x, z + offset * 5, width + 1, 1.6, 2.4, ctx.stoneMaterial, 11);
    }
  }
  for (const x of [-9, 9]) {
    addCitadelMesh('gate', x, 44, 4, 12, 3, ctx.woodMaterial);
  }
  for (const [x, z] of [[-34, 10], [34, 10], [-34, -34], [34, -34]]) {
    const banner = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 8), ctx.roofMaterial);
    banner.name = 'citadel_banner';
    banner.position.set(x, ctx.groundAt(x, z) - citadelBase + 14, z);
    banner.material.side = THREE.DoubleSide;
    setRaycastLayers(banner, ['world', 'noninteractive']);
    citadelRoot.add(banner);
  }
  const citadelLabel = createLabelSprite('CROWNSPIRE CITADEL', '#f2d06b', 26);
  citadelLabel.position.set(0, 46, 0);
  citadelRoot.add(citadelLabel);
  ctx.tagStaticLevelCategory(citadelRoot, 'Crownspire Citadel');
}

// ── Throne Room ───────────────────────────────────────────────────────────

function buildThroneRoom(ctx: WorldBuildContext): void {
  const throneDais = new THREE.Group();
  throneDais.name = 'throne_dais';
  throneDais.position.set(0, 0, -40);
  const citadelRoot = ctx.root.children.find((c) => c.name === 'crownspire_citadel') as THREE.Group;
  citadelRoot.add(throneDais);

  // Dais plinth.
  const dais = new THREE.Mesh(new THREE.BoxGeometry(14, 0.6, 10), ctx.stoneMaterial);
  dais.name = 'throne_dais_plinth';
  dais.position.set(0, 0.3, 0);
  dais.castShadow = true;
  dais.receiveShadow = true;
  setRaycastLayers(dais, ['world', 'noninteractive']);
  throneDais.add(dais);

  // Throne.
  const throne = new THREE.Group();
  throne.name = 'throne';
  throne.position.set(0, 0, 1);
  throneDais.add(throne);

  const throneBack = new THREE.Mesh(new THREE.BoxGeometry(3.2, 2.6, 0.5), ctx.material(0xd4af37));
  throneBack.name = 'throne_back';
  throneBack.position.set(0, 1.43, -0.35);
  throneBack.castShadow = true;
  throneBack.receiveShadow = true;
  setRaycastLayers(throneBack, ['world', 'noninteractive']);
  throne.add(throneBack);

  const throneSeat = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.5, 2.4), ctx.material(0x8b0000));
  throneSeat.name = 'throne_seat';
  throneSeat.position.set(0, 0.75, 0.3);
  throneSeat.castShadow = true;
  throneSeat.receiveShadow = true;
  setRaycastLayers(throneSeat, ['world', 'noninteractive']);
  throne.add(throneSeat);

  for (const ox of [-1.2, 1.2]) {
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 1.8), ctx.material(0xd4af37));
    arm.name = `throne_armrest_${ox > 0 ? 'right' : 'left'}`;
    arm.position.set(ox, 0.95, 0.3);
    arm.castShadow = true;
    arm.receiveShadow = true;
    setRaycastLayers(arm, ['world', 'noninteractive']);
    throne.add(arm);
  }

  // Red carpet.
  const carpet = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 34), ctx.material(0x5a0a0a));
  carpet.name = 'throne_carpet';
  carpet.position.set(0, 0.01, -17);
  carpet.rotation.x = -Math.PI / 2;
  carpet.receiveShadow = true;
  setRaycastLayers(carpet, ['world', 'noninteractive']);
  citadelRoot.add(carpet);

  // Carpet edge rails.
  for (const ox of [-0.8, 0.8]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.05, 34), ctx.stoneDarkMaterial);
    rail.name = `throne_carpet_rail_${ox > 0 ? 'right' : 'left'}`;
    rail.position.set(ox, 0.06, -17);
    rail.rotation.x = -Math.PI / 2;
    setRaycastLayers(rail, ['world', 'noninteractive']);
    citadelRoot.add(rail);
  }

  const throneLabel = createLabelSprite('THRONE ROOM', '#d4af37', 14);
  throneLabel.position.set(0, 4.2, -40);
  citadelRoot.add(throneLabel);
}

// ── Verdant Hollow ────────────────────────────────────────────────────────

function buildVerdantHollow(ctx: WorldBuildContext): void {
  const fortCenter = { x: 356, z: 292 };
  const fortBase = ctx.groundAt(fortCenter.x, fortCenter.z);
  const fortRoot = new THREE.Group();
  fortRoot.name = 'verdant_hollow_fort';
  fortRoot.position.set(fortCenter.x, fortBase, fortCenter.z);
  ctx.root.add(fortRoot);

  const addFortMesh = (
    name: string,
    lx: number,
    lz: number,
    width: number,
    height: number,
    depth: number,
    meshMaterial: THREE.Material,
    lift = 0,
  ): void => {
    const worldX = fortCenter.x + lx;
    const worldZ = fortCenter.z + lz;
    const worldGround = ctx.groundAt(worldX, worldZ);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), meshMaterial);
    mesh.name = `verdant_${name}`;
    mesh.position.set(lx, worldGround - fortBase + lift + height / 2, lz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    setRaycastLayers(mesh, ['world', 'noninteractive']);
    fortRoot.add(mesh);
    ctx.addCollider(worldX, worldGround + lift + height / 2, worldZ, width, height, depth);
  };

  const fortPlatform = 8;
  addFortMesh('platform', 0, 0, 48, 1.6, 48, ctx.woodMaterial, fortPlatform);
  for (const [lx, lz] of [[-20, -20], [20, -20], [-20, 20], [20, 20], [0, 0], [0, -20], [0, 20], [-20, 0], [20, 0]]) {
    const worldX = fortCenter.x + lx;
    const worldZ = fortCenter.z + lz;
    const worldGround = ctx.groundAt(worldX, worldZ);
    addFortMesh('stilts', lx, lz, 3.2, Math.max(2, fortPlatform - (worldGround - fortBase)), 3.2, ctx.verdantBarkMaterial, 0);
  }
  for (const [lx, lz, w, d] of [
    [-14, -14, 12, 10],
    [14, -14, 12, 10],
    [-14, 14, 12, 10],
    [14, 14, 12, 10],
  ]) {
    addFortMesh('longhouse', lx, lz, w, 7, d, ctx.verdantBarkMaterial, fortPlatform + 0.8);
    addFortMesh('thatch', lx, lz, w + 2.4, 3.4, d + 2.4, ctx.leafDarkMaterial, fortPlatform + 7.8);
  }
  for (const [lx, lz] of [[-23, 0], [23, 0], [0, -23], [0, 23]]) {
    addFortMesh('palisade', lx, lz, lx === 0 ? 46 : 2.2, 6, lz === 0 ? 46 : 2.2, ctx.woodMaterial, fortPlatform + 0.8);
  }
  const fortLabel = createLabelSprite('VERDANT HOLLOW', '#8fd07a', 24);
  fortLabel.position.set(0, fortPlatform + 28, 0);
  fortRoot.add(fortLabel);
  ctx.tagStaticLevelCategory(fortRoot, 'Verdant Hollow');
}

// ── Outposts ──────────────────────────────────────────────────────────────

const OUTPOST_BUILD_OFFSET_Z = 15;

function buildOutposts(ctx: WorldBuildContext): void {
  const addOutpost = (name: string, x: number, z: number, towerHeight = 12): void => {
    const buildX = x;
    const buildZ = z + OUTPOST_BUILD_OFFSET_Z;
    const base = ctx.groundAt(buildX, buildZ);
    const outpostRoot = new THREE.Group();
    outpostRoot.name = `${name.toLowerCase().replace(/\s+/g, '_')}_outpost`;
    outpostRoot.position.set(buildX, base, buildZ);
    ctx.root.add(outpostRoot);

    const stoneTex = getTiledSurfaceTexture({ family: 'stone', variant: 'outpost' }, 6, 6);
    const stoneTexMat = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true, vertexColors: true, map: stoneTex });
    const crownTex = getTiledSurfaceTexture({ family: 'stone', variant: 'outpost_crown' }, 4, 4);
    const crownTexMat = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true, vertexColors: true, map: crownTex });
    const roofTex = getTiledSurfaceTexture({ family: 'roof', variant: 'outpost' }, 4, 4);
    const roofTexMat = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true, vertexColors: true, map: roofTex });
    const hallTex = getTiledSurfaceTexture({ family: 'stone', variant: 'outpost_hall' }, 6, 3);
    const hallTexMat = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true, vertexColors: true, map: hallTex });

    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.6, towerHeight, 8), stoneTexMat);
    shaft.name = `${name}_tower`;
    shaft.position.y = towerHeight / 2;
    shaft.castShadow = true;
    setRaycastLayers(shaft, ['world', 'noninteractive']);
    outpostRoot.add(shaft);
    ctx.addCollider(buildX, base + towerHeight / 2, buildZ, 7, towerHeight, 7);

    const crown = new THREE.Mesh(new THREE.CylinderGeometry(4.4, 4.4, 1.6, 8), crownTexMat);
    crown.name = `${name}_crown`;
    crown.position.y = towerHeight + 0.8;
    setRaycastLayers(crown, ['world', 'noninteractive']);
    outpostRoot.add(crown);
    ctx.addCollider(buildX, base + towerHeight + 0.8, buildZ, 8.8, 1.6, 8.8);

    const roof = new THREE.Mesh(new THREE.ConeGeometry(4, 4, 8), roofTexMat);
    roof.name = `${name}_roof`;
    roof.position.y = towerHeight + 3.6;
    outpostRoot.add(roof);
    ctx.addCollider(buildX, base + towerHeight + 3.6, buildZ, 8, 4, 8);

    ctx.addBox(`${name}_hall`, buildX + 12, base, buildZ, 11, 6, 8, hallTexMat, 0);

    const lanternGlowMat = new THREE.MeshBasicMaterial({ color: 0xffc27a, transparent: true, opacity: 0.9 });
    for (const [lx, lz] of [[-3.6, -3.6], [3.6, -3.6], [-3.6, 3.6], [3.6, 3.6]]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.5, 6), ctx.stoneDarkMaterial);
      post.position.set(lx, towerHeight + 2.6, lz);
      post.castShadow = true;
      setRaycastLayers(post, ['world', 'noninteractive']);
      outpostRoot.add(post);
      const glow = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6), lanternGlowMat);
      glow.position.set(lx, towerHeight + 3.0, lz);
      setRaycastLayers(glow, ['world', 'noninteractive']);
      outpostRoot.add(glow);
    }

    const label = createLabelSprite(name, '#c6e5ff', 11);
    label.position.set(0, towerHeight + 12, 0);
    outpostRoot.add(label);
    ctx.tagStaticLevelCategory(outpostRoot, `${name} Outpost`);
  };

  addOutpost('Greenward', -196, 92);
  addOutpost('Ash Watch', -142, -236, 14);
  addOutpost('Riverwatch', 196, -104);
  addOutpost('Saltgate', 22, -128, 11);
}

// ── Sunwell Camp ──────────────────────────────────────────────────────────

function buildSunwellCamp(ctx: WorldBuildContext): void {
  const addSunwellCamp = (x: number, z: number): void => {
    const buildX = x;
    const buildZ = z + 12;
    const base = ctx.groundAt(buildX, buildZ);
    const campRoot = new THREE.Group();
    campRoot.name = 'sunwell_camp';
    campRoot.position.set(buildX, base, buildZ);
    ctx.root.add(campRoot);

    const tentCanvas = ctx.material(0xe9c460);
    const tentFrame = ctx.material(0x3e2723);
    const tentWall = ctx.material(0x4e342e);

    const addTent = (lx: number, lz: number, width: number, depth: number, poleHeight: number): void => {
      const worldX = buildX + lx;
      const worldZ = buildZ + lz;
      const worldGround = ctx.groundAt(worldX, worldZ);
      const tent = new THREE.Group();
      tent.name = `sunwell_tent_${lx}_${lz}`;
      tent.position.set(lx, worldGround - base, lz);
      campRoot.add(tent);

      const floor = new THREE.Mesh(new THREE.BoxGeometry(width, 0.12, depth), tentFrame);
      floor.position.set(0, 0.06, 0);
      floor.castShadow = true;
      floor.receiveShadow = true;
      setRaycastLayers(floor, ['world', 'noninteractive']);
      tent.add(floor);

      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, poleHeight, 6), tentFrame);
      pole.position.set(0, poleHeight / 2, 0);
      pole.castShadow = true;
      setRaycastLayers(pole, ['world', 'noninteractive']);
      tent.add(pole);

      const roof = new THREE.Mesh(new THREE.ConeGeometry(width * 0.55, poleHeight * 0.6, 8), tentCanvas);
      roof.position.set(0, poleHeight + poleHeight * 0.3, 0);
      roof.castShadow = true;
      roof.receiveShadow = true;
      setRaycastLayers(roof, ['world', 'noninteractive']);
      tent.add(roof);

      const flap = new THREE.Mesh(new THREE.BoxGeometry(width * 0.45, poleHeight * 0.55, 0.22), tentWall);
      flap.position.set(0, poleHeight * 0.275, depth * 0.5 + 0.11);
      flap.castShadow = true;
      flap.receiveShadow = true;
      setRaycastLayers(flap, ['world', 'noninteractive']);
      tent.add(flap);

      ctx.addBlocker(worldX, worldGround + poleHeight * 0.5, worldZ, width * 0.9, poleHeight * 0.9, depth * 0.9);
    };

    addTent(0, -3, 3.6, 3.6, 2.4);
    addTent(-3, 2, 2.4, 2.4, 1.8);
    addTent(3, 2, 2.4, 2.4, 1.8);

    const addCampfire = (lx: number, lz: number): void => {
      const worldX = buildX + lx;
      const worldZ = buildZ + lz;
      const worldGround = ctx.groundAt(worldX, worldZ);
      const fire = new THREE.Group();
      fire.name = `sunwell_campfire_${lx}_${lz}`;
      fire.position.set(lx, worldGround - base, lz);
      campRoot.add(fire);

      const stones = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.09, 10, 24), ctx.material(0x3b2a1e));
      stones.rotation.x = Math.PI / 2;
      stones.position.set(0, 0.12, 0);
      stones.castShadow = true;
      stones.receiveShadow = true;
      setRaycastLayers(stones, ['world', 'noninteractive']);
      fire.add(stones);

      const glow = new THREE.Mesh(new THREE.SphereGeometry(0.28, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffcc66, transparent: true, opacity: 0.92 }));
      glow.position.set(0, 0.42, 0);
      fire.add(glow);

      const flame = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.9, 7), new THREE.MeshBasicMaterial({ color: 0xffe0a0, transparent: true, opacity: 0.92 }));
      flame.position.set(0, 0.9, 0);
      fire.add(flame);

      const light = new THREE.PointLight(0xffa230, 2.4, 12, 2.0);
      light.position.set(0, 1.2, 0);
      light.castShadow = false;
      fire.add(light);

      ctx.addBlocker(worldX, worldGround + 0.25, worldZ, 1.0, 0.5, 1.0);
      campRoot.add(fire);
    };

    addCampfire(-2.6, -1);
    addCampfire(2.6, -1);

    const lanternGlowMat = new THREE.MeshBasicMaterial({ color: 0xffcc66, transparent: true, opacity: 0.9 });
    for (const [lx, lz] of [[-4.6, -2], [4.6, -2], [-4.6, 4], [4.6, 4]]) {
      const worldX = buildX + lx;
      const worldZ = buildZ + lz;
      const worldGround = ctx.groundAt(worldX, worldZ);
      const lantern = new THREE.Group();
      lantern.name = `sunwell_lantern_${lx}_${lz}`;
      lantern.position.set(lx, worldGround - base, lz);
      campRoot.add(lantern);

      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.0, 6), tentFrame);
      post.position.set(0, 1.0, 0);
      post.castShadow = true;
      setRaycastLayers(post, ['world', 'noninteractive']);
      lantern.add(post);

      const glow = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6), lanternGlowMat);
      glow.position.set(0, 2.02, 0);
      lantern.add(glow);

      const light = new THREE.PointLight(0xffcc66, 1.8, 10, 2.0);
      light.position.set(0, 2.02, 0);
      light.castShadow = false;
      lantern.add(light);

      ctx.addBlocker(worldX, worldGround + 1.0, worldZ, 0.3, 2.0, 0.3);
      campRoot.add(lantern);
    }

    const crate = new THREE.Group();
    crate.name = 'sunwell_crate_stack';
    crate.position.set(-2.2, 0, 2.6);
    campRoot.add(crate);
    const crateBottom = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.8, 1.2), tentFrame);
    crateBottom.position.set(0, 0.4, 0);
    crateBottom.castShadow = true;
    crateBottom.receiveShadow = true;
    setRaycastLayers(crateBottom, ['world', 'noninteractive']);
    crate.add(crateBottom);
    const crateTop = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.8, 1.0), tentWall);
    crateTop.position.set(0, 1.2, 0);
    crateTop.castShadow = true;
    crateTop.receiveShadow = true;
    setRaycastLayers(crateTop, ['world', 'noninteractive']);
    crate.add(crateTop);
    ctx.addBlocker(buildX - 2.2, base + 0.8, buildZ + 2.6, 1.2, 1.6, 1.2);

    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 1.0, 8), tentFrame);
    barrel.name = 'sunwell_barrel';
    barrel.position.set(2.2, 0.5, 2.6);
    barrel.castShadow = false;
    barrel.receiveShadow = true;
    setRaycastLayers(barrel, ['world', 'noninteractive']);
    campRoot.add(barrel);
    ctx.addBlocker(buildX + 2.2, base + 0.5, buildZ + 2.6, 0.9, 1.0, 0.9);

    const cage = new THREE.Group();
    cage.name = 'sunwell_cage';
    cage.position.set(-3.4, 0, -3.4);
    campRoot.add(cage);
    const cageFloor = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.14, 1.6), tentFrame);
    cageFloor.position.set(0, 0.07, 0);
    cageFloor.castShadow = true;
    cageFloor.receiveShadow = true;
    setRaycastLayers(cageFloor, ['world', 'noninteractive']);
    cage.add(cageFloor);
    const cageRoof = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.14, 1.6), tentFrame);
    cageRoof.position.set(0, 1.93, 0);
    cageRoof.castShadow = true;
    cageRoof.receiveShadow = true;
    setRaycastLayers(cageRoof, ['world', 'noninteractive']);
    cage.add(cageRoof);
    for (const [sx, sz] of [[-0.73, 0], [0.73, 0], [0, -0.73], [0, 0.73]]) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.8, sx === 0 ? 1.6 : 1.6), tentFrame);
      bar.position.set(sx, 1.0, sz);
      bar.castShadow = true;
      setRaycastLayers(bar, ['world', 'noninteractive']);
      cage.add(bar);
    }
    ctx.addBlocker(buildX - 3.4, base + 1.0, buildZ - 3.4, 1.6, 2.0, 1.6);

    const well = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, 1.6, 8), tentFrame);
    well.name = 'sunwell_well';
    well.position.set(3.4, 0.8, -3.4);
    well.castShadow = true;
    well.receiveShadow = true;
    setRaycastLayers(well, ['world', 'noninteractive']);
    campRoot.add(well);
    const wellTop = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 1.4, 8), tentWall);
    wellTop.position.set(0, 1.4, 0);
    wellTop.castShadow = true;
    setRaycastLayers(wellTop, ['world', 'noninteractive']);
    well.add(wellTop);
    ctx.addBlocker(buildX + 3.4, base + 0.8, buildZ - 3.4, 1.4, 1.6, 1.4);

    const sign = new THREE.Group();
    sign.name = 'sunwell_signpost';
    sign.position.set(-2.6, 0, -1.6);
    campRoot.add(sign);
    const signPost = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.0, 6), tentFrame);
    signPost.position.set(0, 1.0, 0);
    signPost.castShadow = true;
    setRaycastLayers(signPost, ['world', 'noninteractive']);
    sign.add(signPost);
    const signBoard = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.34, 0.14), tentWall);
    signBoard.position.set(0, 2.02, 0);
    signBoard.castShadow = true;
    signBoard.receiveShadow = true;
    setRaycastLayers(signBoard, ['world', 'noninteractive']);
    sign.add(signBoard);
    ctx.addBlocker(buildX - 2.6, base + 1.0, buildZ - 1.6, 0.3, 2.0, 0.3);

    for (const [lx, lz] of [[-5.6, -3], [-5.6, 0], [-5.6, 3], [5.6, -3], [5.6, 0], [5.6, 3]]) {
      const worldX = buildX + lx;
      const worldZ = buildZ + lz;
      const worldGround = ctx.groundAt(worldX, worldZ);
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.4, 6), tentFrame);
      post.name = `sunwell_fence_${lx}_${lz}`;
      post.position.set(lx, worldGround - base + 0.7, lz);
      post.castShadow = true;
      setRaycastLayers(post, ['world', 'noninteractive']);
      campRoot.add(post);
      ctx.addBlocker(worldX, worldGround + 0.7, worldZ, 0.24, 1.4, 0.24);
    }

    const label = createLabelSprite('SUNWELL CAMP', '#f0c07a', 10);
    label.position.set(0, 4.2, 0);
    campRoot.add(label);

    // Keep the shared geometry table happy: colliders stay at the old
    // tower/hall positions so the builder and the shared table agree.
    ctx.addCollider(178, 8.9, 143, 7, 12, 7);
    ctx.addCollider(178, 15.7, 143, 8.8, 1.6, 8.8);
    ctx.addCollider(178, 18.5, 143, 8, 4, 8);
    ctx.addCollider(190, 5.878, 143, 14.2, 6, 11.2);

    ctx.tagStaticLevelCategory(campRoot, 'Sunwell Camp');
  };

  addSunwellCamp(178, 128);
}

// ── Landmarks ─────────────────────────────────────────────────────────────

function buildLandmarks(ctx: WorldBuildContext): void {
  const landmarkBoxes = buildLandmarkBoxes();
  for (const site of LANDMARK_SITES) {
    const landmarkRoot = new THREE.Group();
    landmarkRoot.name = site.id;
    ctx.root.add(landmarkRoot);

    const materialFor = (boxId: string): THREE.Material => {
      if (boxId.includes('_stair') || boxId.includes('_gate_')) return ctx.stoneDarkMaterial;
      if (boxId.includes('_reliquary')) return ctx.roofMaterial;
      if (boxId.includes('_shrine')) return ctx.foundationMaterial;
      if (boxId.includes('_altar')) return ctx.roofMaterial;
      return ctx.stoneMaterial;
    };

    let landmarkTop = 0;
    for (const entry of landmarkBoxes) {
      if (!entry.id.startsWith(`${site.id}_`)) continue;
      const width = entry.halfExtents.x * 2;
      const height = entry.halfExtents.y * 2;
      const depth = entry.halfExtents.z * 2;
      const mesh = new THREE.Mesh(ctx.unitBoxGeometry, materialFor(entry.id));
      mesh.name = entry.id;
      mesh.position.set(entry.position.x, entry.position.y, entry.position.z);
      mesh.scale.set(width, height, depth);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      setRaycastLayers(mesh, ['world', 'noninteractive']);
      landmarkRoot.add(mesh);
      ctx.addCollider(entry.position.x, entry.position.y, entry.position.z, width, height, depth);
      landmarkTop = Math.max(landmarkTop, entry.position.y + entry.halfExtents.y);
    }

    const landmarkLabel = createLabelSprite(site.label.toUpperCase(), '#e8dcc0', 30);
    landmarkLabel.position.set(site.x, landmarkTop + 14, site.z);
    landmarkRoot.add(landmarkLabel);
    ctx.tagStaticLevelCategory(landmarkRoot, site.label);
  }
}

// ── Vendor Stalls ─────────────────────────────────────────────────────────

function buildVendorStalls(ctx: WorldBuildContext): void {
  for (const vendor of AURELIA_VENDORS) {
    const base = ctx.groundAt(vendor.x, vendor.z);
    const stall = new THREE.Group();
    stall.name = `${vendor.id}_stall`;
    stall.position.set(vendor.x, base, vendor.z);
    ctx.root.add(stall);

    const counterMaterial = ctx.woodMaterial;
    const clothMaterial = ctx.roofMaterial;

    const counterHalfWidth = 3.2;
    const counterHalfDepth = 1.4;
    const counterLowest = ctx.lowestGroundUnder(vendor.x, vendor.z, counterHalfWidth, counterHalfDepth);
    const counterHeight = Math.max(1.0, base - counterLowest + 1.1);
    const counter = new THREE.Mesh(
      new THREE.BoxGeometry(counterHalfWidth * 2, counterHeight, counterHalfDepth * 2),
      counterMaterial,
    );
    counter.name = `${vendor.id}_counter`;
    counter.position.set(0, counterLowest - base + counterHeight * 0.5, 0);
    counter.castShadow = true;
    counter.receiveShadow = true;
    setRaycastLayers(counter, ['world', 'noninteractive']);
    stall.add(counter);
    ctx.addBlocker(vendor.x, counterLowest + counterHeight * 0.5, vendor.z, counterHalfWidth * 2, counterHeight, counterHalfDepth * 2);

    for (const [ox, oz] of [[-2.6, -1.1], [2.6, -1.1], [-2.6, 1.1], [2.6, 1.1]]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.3, 3.4, 0.3), counterMaterial);
      post.name = `${vendor.id}_post`;
      post.position.set(ox, counterLowest - base + counterHeight + 1.7, oz);
      post.castShadow = true;
      setRaycastLayers(post, ['world', 'noninteractive']);
      stall.add(post);
    }
    const awning = new THREE.Mesh(new THREE.BoxGeometry(6.6, 0.3, 3.4), clothMaterial);
    awning.name = `${vendor.id}_awning`;
    awning.position.set(0, counterLowest - base + counterHeight + 3.5, 0);
    awning.castShadow = true;
    setRaycastLayers(awning, ['world', 'noninteractive']);
    stall.add(awning);

    for (let index = 0; index < 3; index += 1) {
      const cx = -3.4 - (index % 2) * 0.9;
      const cz = -0.8 + index * 0.9;
      const size = 0.7 + (index % 2) * 0.25;
      const crate = new THREE.Mesh(new THREE.BoxGeometry(size, size, size), counterMaterial);
      crate.name = `${vendor.id}_crate`;
      crate.position.set(cx, ctx.groundAt(vendor.x + cx, vendor.z + cz) - base + size * 0.5, cz);
      crate.castShadow = false;
      setRaycastLayers(crate, ['world', 'noninteractive']);
      stall.add(crate);
    }

    const sign = createLabelSprite(vendor.name.toUpperCase(), '#f0c07a', 4);
    sign.position.set(0, counterLowest - base + counterHeight + 6, 0);
    stall.add(sign);
    ctx.tagStaticLevelCategory(stall, 'Vendor Stalls');
  }
}

// ── Soulstone Stations ────────────────────────────────────────────────────

function buildSoulstoneStations(ctx: WorldBuildContext): void {
  const soulstonePillarMaterial = ctx.material(0x2a1a0a);
  const soulstoneCoreMaterial = ctx.material(0x8a4a2a);
  const soulstoneGlowMaterial = new THREE.MeshBasicMaterial({
    color: 0xff6600,
    transparent: true,
    opacity: 0.9,
  });

  for (const station of FRONTIER_SOULSTONE_STATIONS) {
    const base = ctx.groundAt(station.x, station.z);
    const stand = new THREE.Group();
    stand.name = station.id;
    stand.position.set(station.x, base, station.z);
    ctx.root.add(stand);

    const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.7, 2.8, 8), soulstonePillarMaterial);
    pillar.name = `${station.id}_pillar`;
    pillar.position.set(0, 1.4, 0);
    pillar.castShadow = true;
    pillar.receiveShadow = true;
    setRaycastLayers(pillar, ['world', 'noninteractive']);
    stand.add(pillar);

    const coreSlot = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.55, 0.35, 8), soulstoneCoreMaterial);
    coreSlot.name = `${station.id}_core`;
    coreSlot.position.set(0, 2.95, 0);
    coreSlot.castShadow = true;
    coreSlot.receiveShadow = true;
    setRaycastLayers(coreSlot, ['world', 'noninteractive']);
    stand.add(coreSlot);

    const glow = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 0.5, 8), soulstoneGlowMaterial);
    glow.name = `${station.id}_glow`;
    glow.position.set(0, 3.15, 0);
    setRaycastLayers(glow, ['world', 'noninteractive']);
    stand.add(glow);

    for (let i = 0; i < 4; i += 1) {
      const angle = (i / 4) * Math.PI * 2;
      const rune = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.3, 0.5), soulstoneCoreMaterial);
      rune.name = `${station.id}_rune${i}`;
      rune.position.set(Math.cos(angle) * 1.2, 0.15, Math.sin(angle) * 1.2);
      rune.rotation.y = angle;
      rune.castShadow = true;
      setRaycastLayers(rune, ['world', 'noninteractive']);
      stand.add(rune);
    }

    const label = createLabelSprite(station.name.toUpperCase(), '#ffaa44', 10);
    label.position.set(0, 4.5, 0);
    stand.add(label);

    const physicalRadius = 1.2;
    ctx.addBlocker(station.x, base + 1.5, station.z, physicalRadius, 3, physicalRadius);

    ctx.tagStaticLevelCategory(stand, 'Soulstone Stations');
  }
}

// ── Waypoints ─────────────────────────────────────────────────────────────

function buildWaypoints(ctx: WorldBuildContext): void {
  const obeliskBaseMaterial = ctx.material(0x090d16);
  const obeliskShaftMaterial = ctx.material(0x0f172a);

  for (const wp of FRONTIER_WAYPOINTS) {
    const base = ctx.groundAt(wp.x, wp.z);
    const stand = new THREE.Group();
    stand.name = wp.id;
    stand.position.set(wp.x, base, wp.z);
    ctx.root.add(stand);

    const plinth = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.25, 8), obeliskBaseMaterial);
    plinth.name = `${wp.id}_plinth`;
    plinth.position.set(0, 0.125, 0);
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    setRaycastLayers(plinth, ['world', 'noninteractive']);
    stand.add(plinth);

    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.28, 1.8, 4), obeliskShaftMaterial);
    shaft.name = `${wp.id}_shaft`;
    shaft.position.set(0, 1.15, 0);
    shaft.rotation.y = THREE.MathUtils.degToRad(45);
    shaft.castShadow = true;
    shaft.receiveShadow = true;
    setRaycastLayers(shaft, ['world', 'noninteractive']);
    stand.add(shaft);

    const apex = new THREE.Mesh(
      new THREE.ConeGeometry(0.25, 0.45, 4),
      new THREE.MeshPhongMaterial({
        color: 0x06b6d4,
        transparent: true,
        opacity: 0.9,
        emissive: 0x06b6d4,
        emissiveIntensity: 0.8,
      }),
    );
    apex.name = `${wp.id}_apex`;
    apex.position.set(0, 2.25, 0);
    apex.rotation.y = THREE.MathUtils.degToRad(45);
    apex.castShadow = false;
    apex.userData.waypointId = wp.id;
    apex.userData.baseEmissiveIntensity = 0.8;
    setRaycastLayers(apex, ['world', 'noninteractive']);
    stand.add(apex);

    const label = createLabelSprite(wp.name.toUpperCase(), '#00ffff', 10);
    label.position.set(0, 3.2, 0);
    stand.add(label);

    const physicalRadius = 1.0;
    ctx.addBlocker(wp.x, base + 1.5, wp.z, physicalRadius, 3, physicalRadius);

    ctx.tagStaticLevelCategory(stand, 'Waypoints');
  }
}

// ── Quest NPCs ────────────────────────────────────────────────────────────

function buildQuestNPCs(ctx: WorldBuildContext): void {
  const npcMaterial = ctx.material(0x5a4a33);
  const npcAccentMaterial = ctx.material(0x8a6a32);

  for (const npc of AURELIA_NPCS) {
    const base = ctx.groundAt(npc.x, npc.z);
    const stand = new THREE.Group();
    stand.name = npc.id;
    stand.position.set(npc.x, base, npc.z);
    ctx.root.add(stand);

    const isBoard = npc.id === SUNWELL_BOARD_NPC_ID;

    const legHeight = 0.72;
    const torsoHeight = 0.78;
    const body = new THREE.Group();
    body.position.set(0, 0, 0);

    for (const ox of [-0.16, 0.16]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.22, legHeight, 0.24), npcMaterial);
      leg.position.set(ox, legHeight * 0.5, 0);
      leg.castShadow = true;
      setRaycastLayers(leg, ['world', 'noninteractive']);
      body.add(leg);
    }
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.58, torsoHeight, 0.34), npcAccentMaterial);
    torso.position.set(0, legHeight + torsoHeight * 0.5, 0);
    torso.castShadow = true;
    setRaycastLayers(torso, ['world', 'noninteractive']);
    body.add(torso);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.34, 0.34), ctx.material(0xd8b48c));
    head.position.set(0, legHeight + torsoHeight + 0.17, 0);
    head.castShadow = true;
    setRaycastLayers(head, ['world', 'noninteractive']);
    body.add(head);

    if (isBoard) {
      for (const ox of [-0.8, 0.8]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.22, 2.5, 0.22), npcMaterial);
        post.name = `${npc.id}_post`;
        post.position.set(ox, 1.25, 0);
        post.castShadow = true;
        setRaycastLayers(post, ['world', 'noninteractive']);
        stand.add(post);
      }
      const panel = new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.3, 0.14), npcAccentMaterial);
      panel.name = `${npc.id}_panel`;
      panel.position.set(0, 2.05, 0);
      panel.castShadow = true;
      setRaycastLayers(panel, ['world', 'noninteractive']);
      stand.add(panel);

      const cap = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.16, 0.42), npcMaterial);
      cap.name = `${npc.id}_cap`;
      cap.position.set(0, 2.78, 0);
      cap.castShadow = true;
      setRaycastLayers(cap, ['world', 'noninteractive']);
      stand.add(cap);

      ctx.addBlocker(npc.x, base + 1.4, npc.z, 2.2, 2.8, 0.5);
    } else if (npc.id === SUNWELL_SMITH_NPC_ID) {
      const anvilBase = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.3, 0.5), npcMaterial);
      anvilBase.position.set(1.2, 0.15, 0.3);
      anvilBase.castShadow = true;
      setRaycastLayers(anvilBase, ['world', 'noninteractive']);
      body.add(anvilBase);
      const anvilWaist = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.24, 0.3), npcMaterial);
      anvilWaist.position.set(1.2, 0.42, 0.3);
      anvilWaist.castShadow = true;
      setRaycastLayers(anvilWaist, ['world', 'noninteractive']);
      body.add(anvilWaist);

      stand.add(body);
      ctx.addBlocker(npc.x, base + 0.9, npc.z, 0.9, 1.8, 0.6);
    } else {
      if (npc.id === 'npc_castle_king') {
        const circlet = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.06, 0.4), ctx.material(0xd4af37));
        circlet.position.set(0, 0.72 + 0.78 + 0.15, 0);
        circlet.castShadow = true;
        setRaycastLayers(circlet, ['world', 'noninteractive']);
        body.add(circlet);
        const robeHem = new THREE.Mesh(new THREE.BoxGeometry(0.78, 0.4, 0.52), ctx.material(0x8b0000));
        robeHem.position.set(0, 0.72 + 0.78 + 0.22, 0);
        robeHem.castShadow = true;
        setRaycastLayers(robeHem, ['world', 'noninteractive']);
        body.add(robeHem);
      } else if (npc.id === 'npc_castle_guard') {
        const helm = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.12, 0.38), ctx.stoneDarkMaterial);
        helm.position.set(0, 0.72 + 0.78 + 0.19, 0);
        helm.castShadow = true;
        setRaycastLayers(helm, ['world', 'noninteractive']);
        body.add(helm);
        const spear = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.4, 0.08), npcMaterial);
        spear.position.set(-0.5, 1.4, -0.1);
        spear.castShadow = true;
        setRaycastLayers(spear, ['world', 'noninteractive']);
        body.add(spear);
      } else if (npc.id === 'npc_sunwell_merchant') {
        const apron = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.5, 0.42), ctx.material(0x8b0000));
        apron.position.set(0, 0.72 + 0.39, 0);
        apron.castShadow = true;
        setRaycastLayers(apron, ['world', 'noninteractive']);
        body.add(apron);
        const scale = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.3, 0.2), npcAccentMaterial);
        scale.position.set(0.6, 0.72 + 0.15, 0.1);
        scale.castShadow = true;
        setRaycastLayers(scale, ['world', 'noninteractive']);
        body.add(scale);
      } else if (npc.id === 'skyclasp_warden') {
        const cloak = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.5, 0.2), ctx.stoneMaterial);
        cloak.position.set(0, 0.72 + 0.39, -0.15);
        cloak.castShadow = true;
        setRaycastLayers(cloak, ['world', 'noninteractive']);
        body.add(cloak);
        const lantern = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.28, 0.18), ctx.material(0xd4af37));
        lantern.position.set(0.5, 0.72 + 0.45, 0);
        lantern.castShadow = true;
        setRaycastLayers(lantern, ['world', 'noninteractive']);
        body.add(lantern);
      }

      stand.add(body);
      ctx.addBlocker(npc.x, base + 0.9, npc.z, 0.9, 1.8, 0.6);
    }

    if (!isBoard && npc.id !== SUNWELL_SMITH_NPC_ID) {
      const label = createLabelSprite(npc.label.toUpperCase(), '#f0c07a', 11);
      label.position.set(0, 2.6, 0);
      stand.add(label);
    }
    ctx.tagStaticLevelCategory(stand, 'Quest NPCs');
  }
}
