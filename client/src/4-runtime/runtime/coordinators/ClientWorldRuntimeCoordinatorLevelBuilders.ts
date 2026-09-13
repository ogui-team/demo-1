import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { setRaycastLayers } from '@engine/1-kernel/core/public-api';
import { getGeneratedItemTexture } from "@engine/2-systems/render/ui/GeneratedItemTextures";
import type { Entity } from '../../../1-kernel/core/Entity';
import type { ScriptedLevelSystem } from '../../../2-systems/gameplay/game/ScriptedLevelSystem';
import type { MapGeneratorCleanupLayer } from '../MapGeneratorCleanupService';

export interface LevelBuilderContext {
  scriptedLevelSystem: ScriptedLevelSystem | null;
  registerStaticLevelGeometryForCulling: (group: THREE.Group) => void;
  tagGeneratedBoundsEntity: (entity: Entity, layer: MapGeneratorCleanupLayer) => void;
}

function hashSeed(str: string): number {
  let hash = 5381;
  for (let index = 0; index < str.length; index += 1) hash = ((hash << 5) + hash) ^ str.charCodeAt(index);
  return hash >>> 0;
}

function createCheckerboardTexture(colorA = '#d4d4d4', colorB = '#999999'): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.fillStyle = colorA;
  context.fillRect(0, 0, 128, 128);
  context.fillStyle = colorB;
  context.fillRect(0, 0, 64, 64);
  context.fillRect(64, 64, 64, 64);
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(32, 32);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.needsUpdate = true;
  return texture;
}

export function buildMinimalTestArena(context: LevelBuilderContext, sessionId: string): THREE.Group {
  const scene = Engine.getEngineScene();
  if (!scene) throw new Error('Scene not available');

  const group = new THREE.Group();
  group.name = `test_arena_${sessionId}`;
  const material = (color: number) => new THREE.MeshLambertMaterial({ color, flatShading: true });

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(28, 28), material(0x45413a));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  group.add(ground);

  for (const [x, z, width, depth] of [
    [0, 14, 28, 1],
    [0, -14, 28, 1],
    [14, 0, 1, 28],
    [-14, 0, 1, 28],
  ] as Array<[number, number, number, number]>) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(width, 3.5, depth), material(0x26211d));
    wall.position.set(x, 1.75, z);
    group.add(wall);
  }

  for (const [x, z] of [[-4, -4], [4, -4], [-4, 4], [4, 4]] as Array<[number, number]>) {
    const crate = new THREE.Mesh(new THREE.BoxGeometry(1.75, 1.75, 1.75), material(0x675239));
    crate.position.set(x, 0.875, z);
    group.add(crate);
  }

  const lightPole = new THREE.Mesh(new THREE.BoxGeometry(0.3, 4, 0.3), material(0x77716a));
  lightPole.position.set(0, 2, 0);
  group.add(lightPole);

  (scene as THREE.Scene & { fog?: THREE.Fog }).fog = new THREE.Fog(0x201c18, 18, 48);
  scene.add(group);
  context.registerStaticLevelGeometryForCulling(group);
  return group;
}

export function buildFlatTestMap(context: LevelBuilderContext, sessionId: string, includeGround = true): THREE.Group {
  const scene = Engine.getEngineScene();
  if (!scene) throw new Error('Scene not available');

  const group = new THREE.Group();
  group.name = `flat_test_map_${sessionId}`;

  if (includeGround) {
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(160, 160, 32, 32),
      new THREE.MeshLambertMaterial({
        color: 0xffffff,
        map: createCheckerboardTexture(),
        flatShading: true,
      }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    setRaycastLayers(ground, ['world', 'noninteractive']);
    group.add(ground);
  }

  const skybox = new THREE.Mesh(
    new THREE.BoxGeometry(520, 220, 520),
    [
      new THREE.MeshBasicMaterial({ color: 0x8eb6d8, side: THREE.BackSide }),
      new THREE.MeshBasicMaterial({ color: 0x8eb6d8, side: THREE.BackSide }),
      new THREE.MeshBasicMaterial({ color: 0xc7dff2, side: THREE.BackSide }),
      new THREE.MeshBasicMaterial({ color: 0x5c6670, side: THREE.BackSide }),
      new THREE.MeshBasicMaterial({ color: 0x9bbfdc, side: THREE.BackSide }),
      new THREE.MeshBasicMaterial({ color: 0x9bbfdc, side: THREE.BackSide }),
    ],
  );
  skybox.position.set(0, 70, 0);
  setRaycastLayers(skybox, ['world', 'noninteractive']);
  group.add(skybox);

  const spawnMarker = new THREE.Mesh(
    new THREE.CylinderGeometry(1.8, 1.8, 0.08, 18),
    new THREE.MeshLambertMaterial({ color: 0xc8913f, flatShading: true }),
  );
  spawnMarker.position.set(0, 0.04, 0);
  spawnMarker.visible = false;
  group.add(spawnMarker);

  const sampleCrate = new THREE.Mesh(
    new THREE.BoxGeometry(2.2, 2.2, 2.2),
    [
      new THREE.MeshLambertMaterial({ map: getGeneratedItemTexture('weapon_shotgun'), color: 0xffffff, flatShading: true }),
      new THREE.MeshLambertMaterial({ map: getGeneratedItemTexture('ammo_shells'), color: 0xffffff, flatShading: true }),
      new THREE.MeshLambertMaterial({ map: getGeneratedItemTexture('weapon_pistol'), color: 0xffffff, flatShading: true }),
      new THREE.MeshLambertMaterial({ map: getGeneratedItemTexture('health_small'), color: 0xffffff, flatShading: true }),
      new THREE.MeshLambertMaterial({ map: getGeneratedItemTexture('physgun_tool'), color: 0xffffff, flatShading: true }),
      new THREE.MeshLambertMaterial({ map: getGeneratedItemTexture('ammo_9mm'), color: 0xffffff, flatShading: true }),
    ],
  );
  sampleCrate.position.set(4, 1.1, -4);
  sampleCrate.castShadow = true;
  sampleCrate.visible = false;
  group.add(sampleCrate);

  scene.background = new THREE.Color(0xa7cbe7);
  (scene as THREE.Scene & { fog?: THREE.Fog }).fog = new THREE.Fog(0xa7cbe7, 90, 220);
  scene.add(group);
  context.registerStaticLevelGeometryForCulling(group);
  return group;
}

export function buildRTSTestMap(context: LevelBuilderContext, sessionId: string): THREE.Group {
  const scene = Engine.getEngineScene();
  if (!scene) throw new Error('Scene not available');

  const group = new THREE.Group();
  group.name = `rts_test_arena_${sessionId}`;

  const groundMat = new THREE.MeshLambertMaterial({ color: 0x4d6f5a, flatShading: true });
  const wallMat = new THREE.MeshLambertMaterial({ color: 0x3f4b36, flatShading: true });
  const teamBlueMat = new THREE.MeshLambertMaterial({ color: 0x3f7db8, flatShading: true });
  const teamRedMat = new THREE.MeshLambertMaterial({ color: 0xb83f4b, flatShading: true });
  const resourceMat = new THREE.MeshLambertMaterial({ color: 0xd4c56f, flatShading: true });

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(110, 110, 24, 24), groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  setRaycastLayers(ground, ['world', 'noninteractive']);
  group.add(ground);

  const perimeter = new THREE.Mesh(new THREE.BoxGeometry(116, 3.5, 3.5), wallMat);
  perimeter.position.set(0, 1.75, -54);
  group.add(perimeter);
  const perimeter2 = perimeter.clone();
  perimeter2.position.set(0, 1.75, 54);
  group.add(perimeter2);
  const sideWall = new THREE.Mesh(new THREE.BoxGeometry(3.5, 3.5, 116), wallMat);
  sideWall.position.set(-54, 1.75, 0);
  group.add(sideWall);
  const sideWall2 = sideWall.clone();
  sideWall2.position.set(54, 1.75, 0);
  group.add(sideWall2);

  const basePlatform = (x: number, z: number, material: THREE.Material): THREE.Group => {
    const base = new THREE.Group();
    const pad = new THREE.Mesh(new THREE.CylinderGeometry(6, 6, 0.4, 24), material);
    pad.rotation.x = -Math.PI / 2;
    pad.position.set(x, 0.2, z);
    base.add(pad);

    const tower = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.2, 4, 12), material);
    tower.position.set(x, 2.2, z);
    tower.castShadow = true;
    base.add(tower);

    const marker = new THREE.Mesh(new THREE.TorusGeometry(2.8, 0.18, 10, 30), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    marker.rotation.x = -Math.PI / 2;
    marker.position.set(x, 0.32, z);
    base.add(marker);
    return base;
  };

  group.add(basePlatform(-36, 0, teamBlueMat));
  group.add(basePlatform(36, 0, teamRedMat));

  const obstaclePositions: Array<[number, number]> = [[-18, -8], [-18, 8], [0, -16], [0, 16], [18, -8], [18, 8]];
  for (const [x, z] of obstaclePositions) {
    const obstacle = new THREE.Mesh(new THREE.BoxGeometry(5, 2.5, 5), wallMat);
    obstacle.position.set(x, 1.25, z);
    obstacle.castShadow = true;
    obstacle.receiveShadow = true;
    group.add(obstacle);
  }

  const resourcePositions: Array<[number, number]> = [[-12, 0], [0, 0], [12, 0]];
  for (const [x, z] of resourcePositions) {
    const resource = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, 0.3, 16), resourceMat);
    resource.rotation.x = -Math.PI / 2;
    resource.position.set(x, 0.15, z);
    group.add(resource);
    const glow = new THREE.Mesh(
      new THREE.CircleGeometry(3.2, 20),
      new THREE.MeshBasicMaterial({ color: 0xffffa0, transparent: true, opacity: 0.4, side: THREE.DoubleSide }),
    );
    glow.rotation.x = -Math.PI / 2;
    glow.position.set(x, 0.08, z);
    group.add(glow);
  }

  const centerWall = new THREE.Mesh(new THREE.BoxGeometry(3.5, 2.5, 22), wallMat);
  centerWall.position.set(0, 1.25, 0);
  group.add(centerWall);
  const centerBarrier = new THREE.Mesh(new THREE.BoxGeometry(22, 2.5, 3.5), wallMat);
  centerBarrier.position.set(0, 1.25, 0);
  centerBarrier.rotation.y = Math.PI / 2;
  group.add(centerBarrier);

  const ambientLight = new THREE.AmbientLight(0x8aa79a, 0.75);
  group.add(ambientLight);
  const sun = new THREE.DirectionalLight(0xf4f1df, 1.1);
  sun.position.set(40, 70, 30);
  sun.castShadow = true;
  group.add(sun);

  scene.background = new THREE.Color(0xb2d8d0);
  (scene as THREE.Scene & { fog?: THREE.Fog }).fog = new THREE.Fog(0xb2d8d0, 60, 120);

  scene.add(group);
  context.registerStaticLevelGeometryForCulling(group);

  const em = Engine.getEntityManager();
  if (em) {
    const navBlockers: Array<[number, number, number, number, number, number]> = [
      [0, 1.25, -55, 58, 1.25, 1.5],
      [0, 1.25, 55, 58, 1.25, 1.5],
      [-55, 1.25, 0, 1.5, 1.25, 58],
      [55, 1.25, 0, 1.5, 1.25, 58],
    ];
    for (const [x, y, z, hw, hh, hd] of navBlockers) {
      const blocker = em.createEntity('NavBlocker', {
        position: { x, y, z },
        rotation: { x: 0, y: 0, z: 0 },
      });
      context.tagGeneratedBoundsEntity(blocker, 'generated-collision-hull');
      blocker.addComponent({
        name: 'collider',
        data: {
          shape: 'box',
          size: { width: hw * 2, height: hh * 2, depth: hd * 2 },
          isTrigger: false,
        },
      });
    }
  }

  return group;
}

export function buildHordeArena(context: LevelBuilderContext, sessionId: string): THREE.Group {
  const scene = Engine.getEngineScene();
  if (!scene) throw new Error('Scene not available');

  const group = new THREE.Group();
  group.name = `horde_arena_${sessionId}`;

  const groundMat = new THREE.MeshLambertMaterial({ color: 0x2e2c28, flatShading: true });
  const wallMat = new THREE.MeshLambertMaterial({ color: 0x1c1a18, flatShading: true });
  const hazardMat = new THREE.MeshLambertMaterial({ color: 0x7c1f1f, flatShading: true });

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(48, 48), groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  group.add(ground);

  const walls = [
    [0, 2.2, -24, 48, 4, 1],
    [0, 2.2, 24, 48, 4, 1],
    [-24, 2.2, 0, 1, 4, 48],
    [24, 2.2, 0, 1, 4, 48],
  ] as Array<[number, number, number, number, number, number]>;
  for (const [x, y, z, width, height, depth] of walls) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), wallMat);
    wall.position.set(x, y, z);
    wall.receiveShadow = true;
    wall.castShadow = true;
    group.add(wall);
  }

  const obstacles = [
    [-10, 1, -6, 4, 2, 4],
    [10, 1, -6, 4, 2, 4],
    [-10, 1, 6, 4, 2, 4],
    [10, 1, 6, 4, 2, 4],
  ] as Array<[number, number, number, number, number, number]>;
  for (const [x, y, z, width, height, depth] of obstacles) {
    const obstacle = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), wallMat);
    obstacle.position.set(x, y, z);
    obstacle.receiveShadow = true;
    obstacle.castShadow = true;
    group.add(obstacle);
  }

  const hazard = new THREE.Mesh(new THREE.CylinderGeometry(4.5, 4.5, 0.1, 24), hazardMat);
  hazard.position.set(0, 0.05, 0);
  hazard.rotation.x = -Math.PI / 2;
  group.add(hazard);

  const ambientLight = new THREE.AmbientLight(0x554433, 0.45);
  group.add(ambientLight);

  const campfireLight = new THREE.PointLight(0xff8844, 2.0, 20, 2.0);
  campfireLight.position.set(6, 1.2, 6);
  campfireLight.castShadow = true;
  group.add(campfireLight);

  const campfireGlow = new THREE.Mesh(
    new THREE.SphereGeometry(0.6, 12, 8),
    new THREE.MeshStandardMaterial({ color: 0xffab52, emissive: 0xff5f1a, emissiveIntensity: 3.0, transparent: true, opacity: 0.85 }),
  );
  campfireGlow.position.set(6, 0.6, 6);
  group.add(campfireGlow);

  const campfireStones = new THREE.Mesh(
    new THREE.TorusGeometry(1.1, 0.18, 10, 24),
    new THREE.MeshLambertMaterial({ color: 0x4b3527, flatShading: true }),
  );
  campfireStones.rotation.x = Math.PI / 2;
  campfireStones.position.set(6, 0.12, 6);
  group.add(campfireStones);

  const campfireLight2 = new THREE.PointLight(0xff8844, 1.6, 16, 2.0);
  campfireLight2.position.set(-7, 1.2, -7);
  group.add(campfireLight2);

  const campfireGlow2 = new THREE.Mesh(
    new THREE.SphereGeometry(0.5, 12, 8),
    new THREE.MeshStandardMaterial({ color: 0xffab52, emissive: 0xff5f1a, emissiveIntensity: 2.5, transparent: true, opacity: 0.8 }),
  );
  campfireGlow2.position.set(-7, 0.6, -7);
  group.add(campfireGlow2);

  const campfireStones2 = new THREE.Mesh(
    new THREE.TorusGeometry(1.0, 0.16, 10, 24),
    new THREE.MeshLambertMaterial({ color: 0x4b3527, flatShading: true }),
  );
  campfireStones2.rotation.x = Math.PI / 2;
  campfireStones2.position.set(-7, 0.12, -7);
  group.add(campfireStones2);

  scene.background = new THREE.Color(0x251814);
  (scene as THREE.Scene & { fog?: THREE.Fog }).fog = new THREE.Fog(0x251814, 12, 60);
  scene.add(group);
  context.registerStaticLevelGeometryForCulling(group);

  const em = Engine.getEntityManager();
  if (em) {
    const navBlockers: Array<[number, number, number, number, number, number]> = [
      [0, 2.2, -24, 24, 2, 0.6],
      [0, 2.2, 24, 24, 2, 0.6],
      [-24, 2.2, 0, 0.6, 2, 24],
      [24, 2.2, 0, 0.6, 2, 24],
      [-10, 1, -6, 2, 1, 2],
      [10, 1, -6, 2, 1, 2],
      [-10, 1, 6, 2, 1, 2],
      [10, 1, 6, 2, 1, 2],
    ];
    for (const [x, y, z, hw, hh, hd] of navBlockers) {
      const blocker = em.createEntity('NavBlocker', {
        position: { x, y, z },
        rotation: { x: 0, y: 0, z: 0 },
      });
      context.tagGeneratedBoundsEntity(blocker, 'generated-collision-hull');
      blocker.addComponent({
        name: 'collider',
        data: {
          shape: 'box',
          size: { width: hw * 2, height: hh * 2, depth: hd * 2 },
          isTrigger: false,
        },
      });
    }
    console.log('[buildHordeArena] Registered', navBlockers.length, 'nav-blocker entities');
  }

  return group;
}

export function buildForestArena(context: LevelBuilderContext, sessionId: string): THREE.Group {
  const scene = Engine.getEngineScene();
  if (!scene) throw new Error('Scene not available');

  const seed = hashSeed(sessionId);
  const group = new THREE.Group();
  let randomSeed = seed;
  const rng = (): number => { randomSeed = (randomSeed * 1664525 + 1013904223) & 0xffffffff; return (randomSeed >>> 0) / 0xffffffff; };
  const rngRange = (min: number, max: number) => min + rng() * (max - min);
  const createMaterial = (hex: number) => new THREE.MeshLambertMaterial({ color: hex, flatShading: true });

  const groundGeo = new THREE.PlaneGeometry(120, 120, 8, 8);
  const ground = new THREE.Mesh(groundGeo, createMaterial(0x2a4a1e));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.05;
  ground.receiveShadow = true;
  group.add(ground);

  for (let index = 0; index < 20; index += 1) {
    const width = rngRange(2, 7);
    const depth = rngRange(2, 6);
    const patch = new THREE.Mesh(new THREE.BoxGeometry(width, 0.05, depth), createMaterial(0x3a2e18));
    patch.position.set(rngRange(-50, 50), 0.01, rngRange(-50, 50));
    patch.rotation.y = rng() * Math.PI;
    group.add(patch);
  }

  const trunkMat = createMaterial(0x4a3018);
  const canopyMat = createMaterial(0x1a4a18);
  const darkCanopyMat = createMaterial(0x0e321a);
  for (let index = 0; index < 60; index += 1) {
    let tx: number;
    let tz: number;
    do { tx = rngRange(-55, 55); tz = rngRange(-55, 55); } while (tx * tx + tz * tz < 100);
    const treeH = rngRange(4, 10);
    const trunkR = rngRange(0.2, 0.5);
    const canopyR = rngRange(1.5, 3.5);
    const canopyH = rngRange(3, 6);

    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(trunkR * 0.6, trunkR, treeH, 6), trunkMat);
    trunk.position.set(tx, treeH / 2, tz);
    group.add(trunk);

    const canopy = new THREE.Mesh(new THREE.ConeGeometry(canopyR, canopyH, 7), rng() > 0.3 ? canopyMat : darkCanopyMat);
    canopy.position.set(tx, treeH + canopyH * 0.35, tz);
    group.add(canopy);

    if (rng() > 0.5) {
      const upperCanopy = new THREE.Mesh(new THREE.ConeGeometry(canopyR * 0.65, canopyH * 0.8, 6), canopyMat);
      upperCanopy.position.set(tx, treeH + canopyH * 0.85, tz);
      group.add(upperCanopy);
    }
  }

  const rockMat = createMaterial(0x4a4a40);
  const darkRockMat = createMaterial(0x303028);
  for (let index = 0; index < 30; index += 1) {
    const radius = rngRange(0.3, 1.8);
    const rock = new THREE.Mesh(new THREE.IcosahedronGeometry(radius, 1), rng() > 0.5 ? rockMat : darkRockMat);
    rock.position.set(rngRange(-55, 55), radius * 0.4, rngRange(-55, 55));
    rock.rotation.set(rng() * Math.PI, rng() * Math.PI, rng() * Math.PI);
    group.add(rock);
  }

  const barrierMat = createMaterial(0x5a3a18);
  const perimeterR = 58;
  const postCount = 32;
  for (let index = 0; index < postCount; index += 1) {
    const angle = (index / postCount) * Math.PI * 2;
    const bx = Math.cos(angle) * perimeterR;
    const bz = Math.sin(angle) * perimeterR;
    const height = rngRange(0.8, 2.2);
    const barrier = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.4, height, 5), barrierMat);
    barrier.position.set(bx, height / 2, bz);
    barrier.rotation.y = rng() * 0.4;
    group.add(barrier);
  }

  const createFirepit = (x: number, z: number) => {
    const firepit = new THREE.Group();
    const pitMat = createMaterial(0x4b3320);
    const emberMat = new THREE.MeshBasicMaterial({ color: 0xff8b3d, transparent: true, opacity: 0.85 });
    const logMat = createMaterial(0x5e452d);

    const pit = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.2, 0.3, 12), pitMat);
    pit.position.set(x, 0.15, z);
    firepit.add(pit);

    const ember = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, 0.05, 12), emberMat);
    ember.position.set(x, 0.25, z);
    ember.rotation.x = -Math.PI / 2;
    firepit.add(ember);

    const logCount = 4;
    for (let logIndex = 0; logIndex < logCount; logIndex += 1) {
      const angle = (logIndex / logCount) * Math.PI * 2 + rng() * 0.4;
      const log = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.1, 6), logMat);
      log.position.set(x + Math.cos(angle) * 0.5, 0.2, z + Math.sin(angle) * 0.5);
      log.rotation.z = angle + Math.PI / 2;
      firepit.add(log);
    }

    const light = new THREE.PointLight(0xffb56a, 1.2, 18, 2);
    light.position.set(x, 0.5, z);
    firepit.add(light);
    const glow = new THREE.Mesh(
      new THREE.CircleGeometry(1.3, 16),
      new THREE.MeshBasicMaterial({ color: 0xffa350, transparent: true, opacity: 0.28, side: THREE.DoubleSide }),
    );
    glow.rotation.x = -Math.PI / 2;
    glow.position.set(x, 0.05, z);
    firepit.add(glow);

    group.add(firepit);
  };

  const spawnMat = createMaterial(0x3a5a2a);
  for (let index = 0; index < 8; index += 1) {
    const angle = (index / 8) * Math.PI * 2;
    const stone = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.3, 0.5), spawnMat);
    stone.position.set(Math.cos(angle) * 3, 0.15, Math.sin(angle) * 3);
    stone.rotation.y = angle;
    group.add(stone);
  }

  const firepitPositions: Array<[number, number]> = [
    [8, 5],
    [-10, -7],
    [12, -12],
    [-14, 14],
  ];
  for (const [x, z] of firepitPositions) {
    createFirepit(x, z);
  }

  const mistGeo = new THREE.CircleGeometry(60, 32);
  const mistMat = new THREE.MeshBasicMaterial({ color: 0x3a6040, transparent: true, opacity: 0.08, depthWrite: false });
  const mist = new THREE.Mesh(mistGeo, mistMat);
  mist.rotation.x = -Math.PI / 2;
  mist.position.y = 0.5;
  group.add(mist);

  const engineScene = Engine.getEngineScene();
  if (engineScene) {
    engineScene.background = new THREE.Color(0x0f1b0e);
    (engineScene as THREE.Scene & { fog?: THREE.FogExp2 }).fog = new THREE.FogExp2(0x1a2e14, 0.018);
  }

  scene.add(group);
  context.registerStaticLevelGeometryForCulling(group);
  return group;
}

export function buildDefaultArena(context: LevelBuilderContext, sessionId: string): THREE.Group {
  const scene = Engine.getEngineScene();
  if (!scene) throw new Error('Scene not available');

  const seed = hashSeed(sessionId);
  let randomSeed = seed;
  const rng = (): number => { randomSeed = (randomSeed * 1664525 + 1013904223) & 0xffffffff; return (randomSeed >>> 0) / 0xffffffff; };
  const rngRange = (min: number, max: number) => min + rng() * (max - min);

  const group = new THREE.Group();
  const createMaterial = (hex: number) => new THREE.MeshLambertMaterial({ color: hex, flatShading: true });

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), createMaterial(0x3a3530));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.05;
  ground.receiveShadow = true;
  group.add(ground);

  const wallMat = createMaterial(0x2a2520);
  const wallH = 4;
  const halfWall = 40;
  const wallDefs = [
    [0, 0, halfWall, 0, wallH, 1],
    [0, 0, -halfWall, 0, wallH, 1],
    [halfWall, 0, 0, 1, wallH, 0],
    [-halfWall, 0, 0, 1, wallH, 0],
  ] as [number, number, number, number, number, number][];
  for (const [x, , z, rx, , rz] of wallDefs) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(rx ? 1 : 80, wallH, rz ? 1 : 80), wallMat);
    wall.position.set(x, wallH / 2, z);
    group.add(wall);
  }

  const crateMat = createMaterial(0x5a4a30);
  const darkCrateMat = createMaterial(0x3a3020);
  for (let index = 0; index < 18; index += 1) {
    let cx: number;
    let cz: number;
    do { cx = rngRange(-34, 34); cz = rngRange(-34, 34); } while (cx * cx + cz * cz < 25);
    const stackH = Math.floor(rng() * 3) + 1;
    for (let height = 0; height < stackH; height += 1) {
      const crate = new THREE.Mesh(
        new THREE.BoxGeometry(1.8, 1.8, 1.8),
        rng() > 0.4 ? crateMat : darkCrateMat,
      );
      crate.position.set(cx, 0.9 + height * 1.8, cz);
      crate.rotation.y = rng() * 0.25;
      group.add(crate);
    }
  }

  const spawnMat = createMaterial(0x6a5a40);
  for (let index = 0; index < 8; index += 1) {
    const angle = (index / 8) * Math.PI * 2;
    const stone = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.15, 0.4), spawnMat);
    stone.position.set(Math.cos(angle) * 3, 0.075, Math.sin(angle) * 3);
    stone.rotation.y = angle;
    group.add(stone);
  }

  const engineScene = Engine.getEngineScene();
  if (engineScene) {
    (engineScene as THREE.Scene & { fog?: THREE.Fog }).fog = new THREE.Fog(0x1a1715, 40, 120);
  }

  scene.add(group);
  context.registerStaticLevelGeometryForCulling(group);
  return group;
}
