import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { setRaycastLayers } from '@engine/1-kernel/core/public-api';
import { getGeneratedItemTexture } from "@engine/2-systems/render/ui/GeneratedItemTextures";
import { createLevelSun } from '@engine/2-systems/render/Lights';
import type { Entity } from '../../../1-kernel/core/Entity';
import type { ScriptedLevelSystem } from '../../../2-systems/gameplay/game/ScriptedLevelSystem';
import type { MapGeneratorCleanupLayer } from '../MapGeneratorCleanupService';
import { WORLD_LABELS_ENABLED } from './worldLabels';
import type { CollisionAuthoritySystem } from '../../../3-network/network/CollisionAuthoritySystem';
import type { HealthSystem } from '../../../2-systems/gameplay/systems/HealthSystem';
import type { CollisionBox } from '../../../3-network/network/MapCollisionData';
import {
  beginForestHeightMemo,
  createForestTerrainSampler,
  getForestTerrainHeight,
} from './ForestArenaTerrain';
import {
  beginClassicHeightMemo,
  createClassicTerrainSampler,
  getClassicTerrainHeight,
} from './DriftBombClassicTerrain';
import { FOREST_ARENA_RETURN_PORTAL } from '@shared/contracts';

export interface LevelBuilderContext {
  scriptedLevelSystem: ScriptedLevelSystem | null;
  registerStaticLevelGeometryForCulling: (group: THREE.Group) => void;
  tagGeneratedBoundsEntity: (entity: Entity, layer: MapGeneratorCleanupLayer) => void;
  /**
   * The collision authority, so a builder can REGISTER static geometry with it
   * instead of creating an ECS entity per collider.
   *
   * OPTIONAL, and the reason is not defensiveness — it is that this context is
   * assembled in six places and five of them are test arenas which have no
   * business paying for a broadphase.
   *
   * It was absent while a builder already reached for it through a cast, and
   * that is the worst shape this field could have had: the code compiled, the
   * batch path was unreachable, and the 95–99 % loading phase kept building three
   * thousand entities with no error and no warning anywhere. Declaring it means
   * the compiler can see a builder using it, and a builder NOT using it says so
   * by not asking.
   */
  collisionAuthority?: CollisionAuthoritySystem;
  healthSystem?: HealthSystem;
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
  setRaycastLayers(ground, ['world', 'noninteractive']);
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

export function buildFlatTestMap(context: LevelBuilderContext, sessionId: string, includeGround = true, name?: string): THREE.Group {
  const scene = Engine.getEngineScene();
  if (!scene) throw new Error('Scene not available');

  const group = new THREE.Group();
  group.name = name ?? `flat_test_map_${sessionId}`;

  if (includeGround) {
    // The displaced terrain replaces the old flat checkerboard outright rather
    // than being added alongside it: two coplanar grounds would z-fight across
    // the whole surface and the placement raycast could hit either one.
    group.add(createEditorGroundGroup());
  }

  // No skybox BOX. The level uses `scene.background` (set below) for its sky.
  // The old 520×220×520 BackSide box read as a literal box around the terrain —
  // hiding the level revealed the real sky behind it. A flat colour background
  // is the honest sky for a flat test map.

  const spawnMarker = new THREE.Mesh(
    new THREE.CylinderGeometry(1.8, 1.8, 0.08, 18),
    new THREE.MeshLambertMaterial({ color: 0xc8913f, flatShading: true }),
  );
  spawnMarker.name = 'editor_debug_spawn_marker';
  spawnMarker.position.set(0, 0.04, 0);
  spawnMarker.visible = false;
  // Culling owns Object3D.visible for registered static meshes. Preserve the
  // intentionally hidden test marker instead of making it visible on the first
  // culling pass.
  spawnMarker.userData.forceHidden = true;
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
  sampleCrate.name = 'editor_debug_sample_crate';
  sampleCrate.position.set(4, 1.1, -4);
  sampleCrate.castShadow = true;
  sampleCrate.visible = false;
  sampleCrate.userData.forceHidden = true;
  group.add(sampleCrate);

  // TERRAIN, so placement has something to aim at.
  //
  // The flat checkerboard is a `PlaneGeometry` — a single quad whose raycast
  // requires a near-perfect hit and which has no relief to judge height against.
  // More importantly, the level group was not reliably present in the scene the
  // placement raycast reads, so every drop fell through to the INFINITE y=0
  // fallback plane and landed at the origin or kilometres away.
  //
  // Displacing the grid gives three things the flat plane could not:
  //   - a mesh that `raycastScene` actually hits, so `pickGroundPointFromScreen`
  //     returns a real surface point instead of the fallback,
  //   - readable relief, so "is that object sitting on the ground or floating"
  //     becomes answerable at a glance,
  //   - a slope to place things on, which is the case the placement code was
  //     never exercised against.
  //
  // Deterministic and seeded, so reopening the editor gives the same scene.
  //
  // The fog reaches PAST the mountain ring on purpose. At the old 220 m far
  // plane the ring the map is built around sat entirely inside the fog and was
  // invisible — a 0.5 km map whose far half you cannot see is a 0.25 km map with
  // extra steps.
  scene.background = new THREE.Color(0xa7cbe7);
  (scene as THREE.Scene & { fog?: THREE.Fog }).fog = new THREE.Fog(0xa7cbe7, 320, 1200);
  scene.add(group);
  context.registerStaticLevelGeometryForCulling(group);
  return group;
}

/**
 * Extent of the default world terrain, in metres.
 *
 * 0.5 km square, because that is the working area a designer was asked for: a
 * wide flat middle to build in, with the map's edge far enough away that the
 * build never touches it. This is a WORKBENCH, not a playable arena — playable
 * arenas stay their own size and their own builders.
 */
const EDITOR_TERRAIN_SIZE = 500;
/**
 * Grid resolution. 128 gives ~3.9 m cells: fine enough that the mountain ring
 * reads as separate ridges rather than one extruded wall, cheap enough (16k
 * quads) to build synchronously during boot.
 */
const EDITOR_TERRAIN_SEGMENTS = 128;
/**
 * Radius of the DEAD FLAT centre, in metres.
 *
 * Exactly zero is the contract, not "approximately level". The spawn marker, the
 * sample crate and every walkable assumption in the editor sit on y = 0, and a
 * designer placing a row of objects along a line must be able to trust that the
 * ground under them is level. Relief only begins outside this radius.
 */
const EDITOR_FLAT_RADIUS = 110;
/** Half-extent of the terrain, in metres. */
const EDITOR_TERRAIN_RADIUS = EDITOR_TERRAIN_SIZE / 2;
/**
 * Height of the tallest ridge, in metres.
 *
 * Chosen against the camera's default height and the fog far plane: tall enough
 * to read as a horizon from the middle of the flat area, short enough that it
 * never escapes the fog and becomes a hard silhouette against the skybox.
 */
const EDITOR_RIDGE_HEIGHT = 62;

/**
 * Deterministic height of the default world's ground, in metres.
 *
 * Two regions, and the boundary between them is the whole point:
 *
 * - inside {@link EDITOR_FLAT_RADIUS} the answer is exactly 0. This is the area
 *   a designer builds in, and "the ground is at y = 0" has to be true there
 *   without measuring.
 * - outside it, a ring of hills rises toward the map edge, with angular
 *   harmonics so the horizon is a ridge line rather than the rim of a bowl.
 *
 * Self-contained rather than reusing `ForestArenaTerrain`, because that module's
 * constants (`FOREST_HALF_EXTENT = 58`, a walkability rule that blocks the old
 * growth) describe a PLAYABLE MAP. Coupling the editor's working surface to
 * playable-map rules would mean an editor-only change silently altered where
 * things can be placed in a shipped level.
 */
export function editorTerrainHeight(localX: number, localZ: number): number {
  const radius = Math.hypot(localX, localZ);
  if (radius <= EDITOR_FLAT_RADIUS) return 0;

  const outward = Math.min(1, (radius - EDITOR_FLAT_RADIUS) / (EDITOR_TERRAIN_RADIUS - EDITOR_FLAT_RADIUS));
  // Squared, so the foothills leave the flat area gently and the ridge line
  // steepens toward the edge. A linear ramp reads as a bowl.
  const rise = outward * outward;

  const angle = Math.atan2(localZ, localX);
  // Harmonics are the difference between "mountains" and "a cone". Three
  // frequencies of coprime-ish period give peaks and passes all the way round;
  // the amplitudes keep the lowest pass well above the flat area (0.32 of the
  // peak) so there is never a gap you can see the skybox through at eye level.
  const ridge = 0.66
    + 0.19 * Math.sin(angle * 3 + 0.7)
    + 0.12 * Math.sin(angle * 7 - 1.9)
    + 0.03 * Math.sin(angle * 13 + 2.4);

  // Surface detail, only ever multiplied into the ring (never into the flat
  // centre, which returned above). Deliberately low amplitude: the terrain is a
  // reference surface, and rocks that float 2 m over a slope read as a bug.
  const detail = 1
    + 0.10 * Math.sin(localX * 0.055) * Math.cos(localZ * 0.062)
    + 0.06 * Math.sin((localX + localZ) * 0.14);

  return rise * EDITOR_RIDGE_HEIGHT * ridge * detail;
}

/**
 * Builds the default world's ground as a standalone group.
 *
 * Standalone because it has TWO lives. The editor preview mounts it into its
 * level group; play mode mounts it directly into the scene, because entering
 * play detaches the editor's level group (`setActiveLevelGroup(null)` in the
 * freeplay launch path) and the world buffer's raw scene snapshot is not
 * guaranteed to carry a preview mesh that was never an entity. When that
 * happened the ground vanished and the player fell into the void — the fix is
 * one builder called from both places, not a second terrain.
 */
export function createEditorGroundGroup(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'editor_static_ground';

  const geometry = new THREE.PlaneGeometry(EDITOR_TERRAIN_SIZE, EDITOR_TERRAIN_SIZE, EDITOR_TERRAIN_SEGMENTS, EDITOR_TERRAIN_SEGMENTS);
  const positions = geometry.attributes.position as THREE.BufferAttribute;
  // A PlaneGeometry is authored in XY and rotated flat afterwards, so the
  // displacement has to read localY as world Z — getting this backwards puts the
  // hills on the wrong axis and the terrain no longer matches what was aimed at.
  for (let i = 0; i < positions.count; i++) {
    const localX = positions.getX(i);
    const localZ = positions.getY(i);
    positions.setZ(i, editorTerrainHeight(localX, -localZ));
  }
  positions.needsUpdate = true;
  geometry.computeVertexNormals();

  const ground = new THREE.Mesh(
    geometry,
    new THREE.MeshLambertMaterial({
      color: 0xffffff,
      map: createCheckerboardTexture(),
      flatShading: true,
    }),
  );
  // Name kept as `static_level_ground`, NOT renamed to something editor-specific.
  // `TexturePaintTool` and `InspectorPanel` resolve the paintable surface by this
  // exact name (`surfaceId: 'static_level_ground'`), so a rename would silently
  // make the terrain unpaintable while everything still looked fine. The
  // `isStaticLevelGround` userData flag is what the other four call sites check;
  // this one consumer reads the name, and both have to stay.
  ground.name = 'static_level_ground';
  ground.userData.isStaticLevelGround = true;
  // Required for the Scene Hierarchy: `StaticLevelHierarchyMarkers` groups a
  // level's meshes by `userData.staticLevelCategory`, and without this tag the
  // empty editor's ground was the one level mesh that never appeared as a
  // "Ground" row (the forest ground sets it; this one did not).
  ground.userData.staticLevelCategory = 'Ground';
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  // `world` so `pickGroundPointFromScreen`'s scene raycast considers it. The
  // flat plane used `['world', 'noninteractive']`; `world` is the layer the
  // placement raycast actually filters on, which is the whole point of this mesh.
  setRaycastLayers(ground, ['world']);
  group.add(ground);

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
  // The arena is 110 m square with its perimeter walls at ±54, so ±58 is the level
  // and the shadow box has to be that big. This used to be
  // `sun.castShadow = true` on a bare DirectionalLight, which is a TEN METRE box at
  // the origin paying a full-scene depth pass per frame — and stacking a second,
  // pointless shadow on the global sun's real one. `createLevelSun` sizes the box,
  // gives the light a target, and stands the global sun down.
  const { light: sun, target: sunTarget } = createLevelSun({
    color: 0xf4f1df,
    intensity: 1.1,
    position: { x: 40, y: 70, z: 30 },
    extent: 60,
    mapSize: 2048,
    far: 200,
  });
  group.add(sun);
  group.add(sunTarget);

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
  setRaycastLayers(ground, ['world', 'noninteractive']);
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

  const campfireLight = new THREE.PointLight(0xff9a44, 2.4, 24, 2.0);
  campfireLight.position.set(6, 1.2, 6);
  campfireLight.castShadow = true;
  group.add(campfireLight);

  const campfireGlow = new THREE.Mesh(
    new THREE.SphereGeometry(0.6, 12, 8),
    new THREE.MeshStandardMaterial({ color: 0xffc27a, emissive: 0xff6a1a, emissiveIntensity: 3.6, transparent: true, opacity: 0.9 }),
  );
  campfireGlow.position.set(6, 0.6, 6);
  group.add(campfireGlow);

  const campfireStones = new THREE.Mesh(
    new THREE.TorusGeometry(1.1, 0.18, 10, 24),
    new THREE.MeshLambertMaterial({ color: 0x3b2a1e, flatShading: true }),
  );
  campfireStones.rotation.x = Math.PI / 2;
  campfireStones.position.set(6, 0.12, 6);
  group.add(campfireStones);

  for (let i = 0; i < 5; i += 1) {
    const angle = (i / 5) * Math.PI * 2;
    const log = new THREE.Mesh(
      new THREE.CylinderGeometry(0.12, 0.14, 1.35, 6),
      new THREE.MeshLambertMaterial({ color: 0x5a3a22, flatShading: true }),
    );
    log.position.set(6 + Math.cos(angle) * 0.72, 0.22, 6 + Math.sin(angle) * 0.72);
    log.rotation.z = Math.PI / 2;
    log.rotation.y = angle;
    log.castShadow = true;
    group.add(log);
  }

  const campfireFlame = new THREE.Mesh(
    new THREE.ConeGeometry(0.3, 0.9, 7),
    new THREE.MeshBasicMaterial({ color: 0xffe0a0, transparent: true, opacity: 0.92 }),
  );
  campfireFlame.position.set(6, 0.9, 6);
  group.add(campfireFlame);

  const campfireScorch = new THREE.Mesh(
    new THREE.CircleGeometry(1.5, 16),
    new THREE.MeshBasicMaterial({ color: 0x1a0f08, transparent: true, opacity: 0.42 }),
  );
  campfireScorch.rotation.x = -Math.PI / 2;
  campfireScorch.position.set(6, 0.03, 6);
  group.add(campfireScorch);

  const campfireLight2 = new THREE.PointLight(0xff9a44, 1.8, 18, 2.0);
  campfireLight2.position.set(-7, 1.2, -7);
  group.add(campfireLight2);

  const campfireGlow2 = new THREE.Mesh(
    new THREE.SphereGeometry(0.5, 12, 8),
    new THREE.MeshStandardMaterial({ color: 0xffc27a, emissive: 0xff6a1a, emissiveIntensity: 3.0, transparent: true, opacity: 0.85 }),
  );
  campfireGlow2.position.set(-7, 0.6, -7);
  group.add(campfireGlow2);

  const campfireStones2 = new THREE.Mesh(
    new THREE.TorusGeometry(1.0, 0.16, 10, 24),
    new THREE.MeshLambertMaterial({ color: 0x3b2a1e, flatShading: true }),
  );
  campfireStones2.rotation.x = Math.PI / 2;
  campfireStones2.position.set(-7, 0.12, -7);
  group.add(campfireStones2);

  for (let i = 0; i < 4; i += 1) {
    const angle = (i / 4) * Math.PI * 2;
    const log = new THREE.Mesh(
      new THREE.CylinderGeometry(0.1, 0.12, 1.15, 6),
      new THREE.MeshLambertMaterial({ color: 0x5a3a22, flatShading: true }),
    );
    log.position.set(-7 + Math.cos(angle) * 0.62, 0.2, -7 + Math.sin(angle) * 0.62);
    log.rotation.z = Math.PI / 2;
    log.rotation.y = angle;
    log.castShadow = true;
    group.add(log);
  }

  const campfireFlame2 = new THREE.Mesh(
    new THREE.ConeGeometry(0.25, 0.75, 7),
    new THREE.MeshBasicMaterial({ color: 0xffe0a0, transparent: true, opacity: 0.9 }),
  );
  campfireFlame2.position.set(-7, 0.8, -7);
  group.add(campfireFlame2);

  const campfireScorch2 = new THREE.Mesh(
    new THREE.CircleGeometry(1.25, 16),
    new THREE.MeshBasicMaterial({ color: 0x1a0f08, transparent: true, opacity: 0.38 }),
  );
  campfireScorch2.rotation.x = -Math.PI / 2;
  campfireScorch2.position.set(-7, 0.03, -7);
  group.add(campfireScorch2);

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

  // Tessellated finely enough that the displaced mesh agrees with the analytic
  // sampler. 8 segments over 120 m is one quad per 15 m, which cannot represent
  // hills at all — the vertices would land on the heightfield but the faces
  // between them would cut straight through it, and the player would appear to
  // walk on air over every rise. 96 segments is 1.25 m per quad, comfortably
  // finer than the 22 m noise wavelength, so the mesh interpolates the
  // heightfield rather than approximating it.
  const GROUND_SEGMENTS = 96;
  const groundGeo = new THREE.PlaneGeometry(120, 120, GROUND_SEGMENTS, GROUND_SEGMENTS);
  // Displace every vertex onto the SAME function the sampler reads, before the
  // mesh exists in the scene. Built in the plane's local space (x, y) and then
  // rotated flat, so local +Y becomes world −Z — hence sampling with `-y`.
  const groundPositions = groundGeo.getAttribute('position');
  for (let index = 0; index < groundPositions.count; index += 1) {
    const localX = groundPositions.getX(index);
    const localY = groundPositions.getY(index);
    groundPositions.setZ(index, getForestTerrainHeight(localX, -localY, seed));
  }
  groundPositions.needsUpdate = true;
  groundGeo.computeVertexNormals();

  const ground = new THREE.Mesh(groundGeo, createMaterial(0x2a4a1e));
  ground.name = 'forest_ground';
  ground.userData.isStaticLevelGround = true;
  ground.userData.staticLevelCategory = 'Ground';
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.05;
  ground.receiveShadow = true;
  setRaycastLayers(ground, ['world', 'noninteractive']);
  group.add(ground);

  // ── Terrain sampler: THE reason the player does not fall out of the world ──
  //
  // Installed BEFORE anything is placed, and it is the single authority for
  // "where is the ground" in this level. Aurelia has always done this
  // (`AureliaFrontierWorldBuilder` → `registerTerrainHeightSampler`) and no
  // other map did, which is why forest_arena dropped the player through itself:
  // the movement code rests the player on `terrainSampler.sample()`, not on the
  // broadphase floor box, so with no sampler gravity integrated forever and
  // `groundHeight` never updated.
  //
  // `closeHeightMemo` is returned so the caller can scope the cache to the
  // build. It is deliberately NOT called here: the memo is read by the movement
  // step long after this function returns, so closing it inside the builder
  // would just throw away the cache the runtime still wants.
  const closeHeightMemo = beginForestHeightMemo();
  try {
    context.collisionAuthority?.setTerrainHeightSampler(createForestTerrainSampler(seed));
  } finally {
    closeHeightMemo();
  }

  // ── Lighting ──────────────────────────────────────────────────────────────
  //
  // The arena used to ship with NO lights at all: it set `scene.background` and
  // a dense `FogExp2`, so every surface was lit by nothing and the level read as
  // a black void. That is the "pitch black" half of the report, and it is
  // independent of the fall — with the floor fixed you would still be standing
  // in the dark.
  //
  // Three lights, deliberately not one: a hemisphere for sky-vs-ground bounce
  // (so canopies are lit from above and trunks from below), a warm sun for
  // shape and shadow, and a dim fill from the opposite side so the north face
  // of a trunk is not pure black. A single directional would leave half of
  // every box unlit and the low-poly forms would lose their facets.
  const ambient = new THREE.HemisphereLight(0x9fc490, 0x2a3a20, 0.85);
  group.add(ambient);
  const sun = createLevelSun({
    color: 0xfff0d0,
    intensity: 1.15,
    position: { x: 40, y: 70, z: 25 },
    // `FOREST_HALF_EXTENT` is 58, so 62 covers the props on the boundary. The old
    // `castShadow = true` on a bare DirectionalLight was a 10 m box at the origin
    // paying a full-scene pass per frame, on top of the global sun's shadow.
    extent: 62,
    mapSize: 2048,
    far: 220,
  });
  group.add(sun.light);
  group.add(sun.target);
  const fill = new THREE.DirectionalLight(0x6f8fa8, 0.35);
  fill.position.set(-35, 20, -30);
  group.add(fill);

  for (let index = 0; index < 20; index += 1) {
    const width = rngRange(2, 7);
    const depth = rngRange(2, 6);
    const patch = new THREE.Mesh(new THREE.BoxGeometry(width, 0.05, depth), createMaterial(0x3a2e18));
    patch.name = `forest_dirt_patch_${index + 1}`;
    patch.userData.staticLevelCategory = 'Dirt Patches';
    const patchX = rngRange(-50, 50);
    const patchZ = rngRange(-50, 50);
    // Follow the terrain: a flat disc at y=0.01 on a 0.85 m hill is either buried
    // or floating, and 20 of them read as litter either way.
    patch.position.set(patchX, getForestTerrainHeight(patchX, patchZ, seed) + 0.03, patchZ);
    patch.rotation.y = rng() * Math.PI;
    group.add(patch);
  }

  const trunkMat = createMaterial(0x4a3018);
  const canopyMat = createMaterial(0x1a4a18);
  const darkCanopyMat = createMaterial(0x0e321a);
  let firepitGroupCount = 0;
  for (let index = 0; index < 60; index += 1) {
    let tx: number;
    let tz: number;
    do { tx = rngRange(-55, 55); tz = rngRange(-55, 55); } while (tx * tx + tz * tz < 100);
    const treeH = rngRange(4, 10);
    const trunkR = rngRange(0.2, 0.5);
    const canopyR = rngRange(1.5, 3.5);
    const canopyH = rngRange(3, 6);

    const treeIndex = index + 1;
    const groundY = getForestTerrainHeight(tx, tz, seed);
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(trunkR * 0.6, trunkR, treeH, 6), trunkMat);
    trunk.name = `forest_tree_${treeIndex}_trunk`;
    trunk.userData.staticLevelCategory = 'Trees';
    // Trunk base ON the terrain, so `groundY + treeH / 2` and not `treeH / 2`.
    trunk.position.set(tx, groundY + treeH / 2, tz);
    group.add(trunk);

    const canopy = new THREE.Mesh(new THREE.ConeGeometry(canopyR, canopyH, 7), rng() > 0.3 ? canopyMat : darkCanopyMat);
    canopy.name = `forest_tree_${treeIndex}_canopy`;
    canopy.userData.staticLevelCategory = 'Trees';
    canopy.position.set(tx, groundY + treeH + canopyH * 0.35, tz);
    group.add(canopy);

    if (rng() > 0.5) {
      const upperCanopy = new THREE.Mesh(new THREE.ConeGeometry(canopyR * 0.65, canopyH * 0.8, 6), canopyMat);
      upperCanopy.name = `forest_tree_${treeIndex}_canopy_top`;
      upperCanopy.userData.staticLevelCategory = 'Trees';
      upperCanopy.position.set(tx, groundY + treeH + canopyH * 0.85, tz);
      group.add(upperCanopy);
    }
  }

  const rockMat = createMaterial(0x4a4a40);
  const darkRockMat = createMaterial(0x303028);
  for (let index = 0; index < 30; index += 1) {
    const radius = rngRange(0.3, 1.8);
    const rock = new THREE.Mesh(new THREE.IcosahedronGeometry(radius, 1), rng() > 0.5 ? rockMat : darkRockMat);
    rock.name = `forest_rock_${index + 1}`;
    rock.userData.staticLevelCategory = 'Rocks';
    const rockX = rngRange(-55, 55);
    const rockZ = rngRange(-55, 55);
    // Half-buried on the terrain, matching the previous `radius * 0.4` intent.
    rock.position.set(rockX, getForestTerrainHeight(rockX, rockZ, seed) + radius * 0.4, rockZ);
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
    barrier.name = `forest_barrier_post_${index + 1}`;
    barrier.userData.staticLevelCategory = 'Perimeter Barriers';
    barrier.position.set(bx, getForestTerrainHeight(bx, bz, seed) + height / 2, bz);
    barrier.rotation.y = rng() * 0.4;
    group.add(barrier);
  }

  const createFirepit = (x: number, z: number) => {
    const firepit = new THREE.Group();
    const pitMat = createMaterial(0x4b3320);
    const emberMat = new THREE.MeshBasicMaterial({ color: 0xff8b3d, transparent: true, opacity: 0.85 });
    const logMat = createMaterial(0x5e452d);
    // One ground height for the whole group, so the pit, its logs and its glow
    // cannot disagree about where the floor is.
    const base = getForestTerrainHeight(x, z, seed);

    const pit = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.2, 0.3, 12), pitMat);
    pit.position.set(x, base + 0.15, z);
    firepit.add(pit);

    const ember = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, 0.05, 12), emberMat);
    ember.position.set(x, base + 0.25, z);
    ember.rotation.x = -Math.PI / 2;
    firepit.add(ember);

    const logCount = 4;
    for (let logIndex = 0; logIndex < logCount; logIndex += 1) {
      const angle = (logIndex / logCount) * Math.PI * 2 + rng() * 0.4;
      const log = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.1, 6), logMat);
      log.position.set(x + Math.cos(angle) * 0.5, base + 0.2, z + Math.sin(angle) * 0.5);
      log.rotation.z = angle + Math.PI / 2;
      firepit.add(log);
    }

    const light = new THREE.PointLight(0xffb56a, 1.2, 18, 2);
    light.position.set(x, base + 0.5, z);
    firepit.add(light);
    const glow = new THREE.Mesh(
      new THREE.CircleGeometry(1.3, 16),
      new THREE.MeshBasicMaterial({ color: 0xffa350, transparent: true, opacity: 0.28, side: THREE.DoubleSide }),
    );
    glow.rotation.x = -Math.PI / 2;
    glow.position.set(x, base + 0.05, z);
    firepit.add(glow);

    firepit.name = `forest_firepit_${firepitGroupCount + 1}`;
    firepit.userData.staticLevelCategory = 'Firepits';
    firepitGroupCount += 1;
    group.add(firepit);
  };

  const spawnMat = createMaterial(0x3a5a2a);
  for (let index = 0; index < 8; index += 1) {
    const angle = (index / 8) * Math.PI * 2;
    const stone = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.3, 0.5), spawnMat);
    stone.name = `forest_spawn_stone_${index + 1}`;
    stone.userData.staticLevelCategory = 'Spawn Stones';
    const stoneX = Math.cos(angle) * 3;
    const stoneZ = Math.sin(angle) * 3;
    stone.position.set(stoneX, getForestTerrainHeight(stoneX, stoneZ, seed) + 0.15, stoneZ);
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
  mist.name = 'forest_mist';
  mist.userData.staticLevelCategory = 'Atmosphere';
  mist.rotation.x = -Math.PI / 2;
  mist.position.y = 0.5;
  group.add(mist);

  // ── Return portal back to the hub ─────────────────────────────────────────
  //
  // The forest arena is a playtest map; without a return portal the only way
  // out was to close the browser. Renders the authored `FOREST_ARENA_RETURN_PORTAL`
  // at (45, 5) so players can press E and go home.
  //
  const portalStone = createMaterial(0x2b2438);
  const portalGlow = new THREE.MeshBasicMaterial({ color: 0x6fd3ff, transparent: true, opacity: 0.75 });
  const portal = FOREST_ARENA_RETURN_PORTAL;
  const portalBaseY = getForestTerrainHeight(portal.x, portal.z, seed);
  const rootPortal = new THREE.Group();
  rootPortal.name = portal.id;
  rootPortal.position.set(portal.x, portalBaseY, portal.z);
  rootPortal.userData.isDungeonPortal = true;
  rootPortal.userData.portalId = portal.id;
  rootPortal.userData.dungeonId = portal.dungeonId;
  rootPortal.userData.instanceKind = portal.instanceKind;
  rootPortal.userData.maxPlayers = portal.maxPlayers;
  rootPortal.userData.topology = portal.topology;
  rootPortal.userData.interactRadius = portal.interactRadius;
  rootPortal.userData.interactionType = 'dungeon_portal';

  const left = new THREE.Mesh(new THREE.BoxGeometry(0.45, 3.2, 0.45), portalStone);
  left.name = `${portal.id}_left`;
  left.position.set(-1.0, portalBaseY + 1.6, 0);
  left.castShadow = false;
  left.receiveShadow = true;
  rootPortal.add(left);

  const right = new THREE.Mesh(new THREE.BoxGeometry(0.45, 3.2, 0.45), portalStone);
  right.name = `${portal.id}_right`;
  right.position.set(1.0, portalBaseY + 1.6, 0);
  right.castShadow = false;
  right.receiveShadow = true;
  rootPortal.add(right);

  const lintel = new THREE.Mesh(new THREE.BoxGeometry(2.45, 0.45, 0.55), portalStone);
  lintel.name = `${portal.id}_lintel`;
  lintel.position.set(0, portalBaseY + 3.2, 0);
  lintel.castShadow = false;
  lintel.receiveShadow = true;
  rootPortal.add(lintel);

  const gate = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 2.7), portalGlow);
  gate.name = `${portal.id}_gate`;
  gate.position.set(0, portalBaseY + 1.35, 0);
  gate.rotation.x = -Math.PI / 2;
  gate.castShadow = false;
  gate.receiveShadow = true;
  rootPortal.add(gate);

  // ── Label sprite for the return portal (inlined to avoid importing from a
  // file whose name carries domain vocabulary) ───────────────────────────────
  // Floating map labels removed 2026-12-11 (WORLD_LABELS_ENABLED): the portal
  // banner no longer creates a CanvasTexture sprite.
  if (WORLD_LABELS_ENABLED) {
  const labelCanvas = document.createElement('canvas');
  labelCanvas.width = 512;
  labelCanvas.height = 96;
  const labelCtx = labelCanvas.getContext('2d')!;
  labelCtx.clearRect(0, 0, 512, 96);
  labelCtx.fillStyle = 'rgba(14, 12, 10, 0.84)';
  labelCtx.fillRect(8, 14, 496, 68);
  labelCtx.strokeStyle = '#6fd3ff';
  labelCtx.lineWidth = 5;
  labelCtx.strokeRect(8, 14, 496, 68);
  labelCtx.fillStyle = '#6fd3ff';
  labelCtx.font = 'bold 32px Georgia';
  labelCtx.textAlign = 'center';
  labelCtx.textBaseline = 'middle';
  labelCtx.fillText(portal.label.toUpperCase(), 256, 50);
  const labelTexture = new THREE.CanvasTexture(labelCanvas);
  labelTexture.magFilter = THREE.NearestFilter;
  labelTexture.minFilter = THREE.NearestFilter;
  const labelMaterial = new THREE.SpriteMaterial({ map: labelTexture, transparent: true, depthWrite: false });
  const label = new THREE.Sprite(labelMaterial);
  label.scale.set(11, 11 * 0.1875, 1);
  label.userData.cullMaxDistance = 200;
  label.userData.cullRadius = 11 * 0.6;
  label.position.set(0, portalBaseY + 4.2, 0);
  rootPortal.add(label);
  }

  group.add(rootPortal);

  group.userData.staticLevelMapId = 'forest_arena';
  group.userData.staticLevelLabel = 'Forest Arena';

  const engineScene = Engine.getEngineScene();
  if (engineScene) {
    // Linear fog, and a much lighter one than the 0.018 `FogExp2` this used to
    // ship. Exponential density 0.018 is near-opaque by 100 m — on a 116 m arena
    // it swallowed everything past the spawn stones, so even with the lights
    // fixed the level would read as a dark tunnel rather than a forest.
    //
    // The background is also lifted from near-black 0x0f1b0e to a canopy green.
    // Fog blends toward the background colour, so a black background made the
    // fog itself black and there was nothing to see even at close range; the
    // two have to agree or the horizon shows a seam.
    engineScene.background = new THREE.Color(0x2a3f24);
    (engineScene as THREE.Scene & { fog?: THREE.Fog }).fog = new THREE.Fog(0x2a3f24, 26, 105);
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
  setRaycastLayers(ground, ['world', 'noninteractive']);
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

export function buildDriftBombClassicMapHelper(context: LevelBuilderContext, sessionId: string): THREE.Group {
  const scene = Engine.getEngineScene();
  if (!scene) throw new Error('Scene not available');

  const group = new THREE.Group();
  group.name = `drift_bomb_classic_${sessionId}`;
  const material = (color: number) => new THREE.MeshLambertMaterial({ color, flatShading: true });

  const FLOOR = 0xe8e4d4;
  const WALL = 0x9a917e;
  const COVER = 0x8a7c6b;
  const SITE = 0x4caf50;
  const TEAM_ATTACKER = 0xf44336;
  const TEAM_DEFENDER = 0x2196f3;

  // Deterministic seed for terrain, matching mapColliders.json layout.
  const seed = hashSeed(sessionId);

  const SIDE = 120;
  const HALF = SIDE / 2;
  const WALL_H = 4;
  const WALL_T = 1;

  // Collision boxes mirrored 1:1 with the rendered geometry, registered with the
  // collision authority so the player (and projectiles) actually collide.
  const collisionBoxes: CollisionBox[] = [];
  let boxIndex = 0;
  const addCollisionBox = (x: number, y: number, z: number, w: number, h: number, d: number) => {
    collisionBoxes.push({
      id: `drift_bomb_classic_collider_${boxIndex++}`,
      position: { x, y, z },
      halfExtents: { x: w / 2, y: h / 2, z: d / 2 },
    });
  };

  // Floor slab centred on origin — displaced onto the analytic heightfield so
  // the visual mesh agrees with the terrain sampler (same contract as the
  // forest arena builder).
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(SIDE, SIDE, 96, 96), material(FLOOR));
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(0, -0.5, 0);
  const groundPositions = ground.geometry.getAttribute('position');
  for (let index = 0; index < groundPositions.count; index += 1) {
    const localX = groundPositions.getX(index);
    const localY = groundPositions.getY(index);
    groundPositions.setZ(index, getClassicTerrainHeight(localX, -localY, seed));
  }
  groundPositions.needsUpdate = true;
  ground.geometry.computeVertexNormals();
  ground.name = 'static_level_ground';
  ground.userData.isStaticLevelGround = true;
  group.add(ground);
  addCollisionBox(0, -0.5, 0, SIDE, 1, SIDE);

  // Perimeter walls.
  const addWall = (x: number, y: number, z: number, w: number, h: number, d: number, label: string) => {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material(WALL));
    wall.position.set(x, y, z);
    wall.receiveShadow = true;
    setRaycastLayers(wall, ['world', 'noninteractive']);
    wall.name = label;
    group.add(wall);
    addCollisionBox(x, y, z, w, h, d);
  };
  addWall(0, WALL_H / 2, -HALF, SIDE, WALL_H, WALL_T, 'Wall South');
  addWall(0, WALL_H / 2, HALF, SIDE, WALL_H, WALL_T, 'Wall North');
  addWall(-HALF, WALL_H / 2, 0, WALL_T, WALL_H, SIDE, 'Wall West');
  addWall(HALF, WALL_H / 2, 0, WALL_T, WALL_H, SIDE, 'Wall East');

  // Mid cover boxes.
  const addCover = (x: number, z: number, label: string) => {
    const cover = new THREE.Mesh(new THREE.BoxGeometry(8, 2, 8), material(COVER));
    cover.position.set(x, 1, z);
    cover.receiveShadow = true;
    setRaycastLayers(cover, ['world', 'noninteractive']);
    cover.name = label;
    group.add(cover);
    addCollisionBox(x, 1, z, 8, 2, 8);
  };
  addCover(0, -14, 'Cover Mid South');
  addCover(0, 14, 'Cover Mid North');
  addCover(-14, 0, 'Cover Mid West');
  addCover(14, 0, 'Cover Mid East');

  // Site pads.
  const addSite = (x: number, z: number, color: number, label: string) => {
    const site = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), material(color));
    site.rotation.x = -Math.PI / 2;
    site.position.set(x, 0, z);
    site.receiveShadow = true;
    setRaycastLayers(site, ['world']);
    site.name = label;
    group.add(site);
    addCollisionBox(x, 0, z, 14, 0.4, 14);
  };
  addSite(34, 14, SITE, 'Site A (Spot 1)');
  addSite(-34, -14, SITE, 'Site B (Spot 2)');

  // Team spawn markers (flat cylinders at team spawn zones).
  const addSpawnMarker = (x: number, z: number, color: number, label: string) => {
    const marker = new THREE.Mesh(new THREE.CylinderGeometry(1.8, 1.8, 0.08, 18), material(color));
    marker.position.set(x, 0.04, z);
    marker.name = label;
    group.add(marker);
    addCollisionBox(x, 0.04, z, 1.8, 0.08, 1.8);
  };
  addSpawnMarker(0, -44, TEAM_ATTACKER, 'T Spawn');
  addSpawnMarker(0, -38, TEAM_ATTACKER, 'T Spawn');
  addSpawnMarker(0, -32, TEAM_ATTACKER, 'T Spawn');
  addSpawnMarker(0, 44, TEAM_DEFENDER, 'CT Spawn');
  addSpawnMarker(0, 38, TEAM_DEFENDER, 'CT Spawn');
  addSpawnMarker(0, 32, TEAM_DEFENDER, 'CT Spawn');

  // Register static collision boxes so the player doesn't fall through.
  if (context.collisionAuthority && collisionBoxes.length > 0) {
    context.collisionAuthority.batchRegisterStaticColliders(collisionBoxes);
    console.log(
      `[Drift Bomb Classic] Registered ${collisionBoxes.length} static collider(s) for map "${sessionId}"`,
    );
  }

  // ── Terrain sampler: THE reason the player does not fall out of the world ──
  //
  // Installed BEFORE anything is placed, and it is the single authority for
  // "where is the ground" in this level. With no sampler the movement code
  // never updates `groundHeight` from geometry and gravity integrates forever,
  // so the player falls through the floor. Same bug, same fix: register a
  // deterministic heightfield so `y` always has an answer even far from a box.
  const closeClassicMemo = beginClassicHeightMemo();
  try {
    context.collisionAuthority?.setTerrainHeightSampler(createClassicTerrainSampler(hashSeed(sessionId)));
  } finally {
    closeClassicMemo();
  }

  // Skybox so it's not a void.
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

  const engineScene = Engine.getEngineScene();
  if (engineScene) {
    (engineScene as THREE.Scene & { fog?: THREE.Fog }).fog = new THREE.Fog(0xe8e4d4, 60, 160);
  }

  scene.add(group);
  context.registerStaticLevelGeometryForCulling(group);
  return group;
}

/**
 * Minimal instanced dungeon test room for `sunwell_catacombs`.
 *
 * Explicit topology: this is a SEPARATE INSTANCE entered via portal/teleporter
 * from the persistent overworld. Server loads the same map id with its own
 * spawn points/colliders; this builder provides deterministic visuals and
 * static collision registration for the client.
 */
export function buildSunwellCatacombs(context: LevelBuilderContext, sessionId: string): THREE.Group {
  const scene = Engine.getEngineScene();
  if (!scene) throw new Error('Scene not available');

  const group = new THREE.Group();
  group.name = `sunwell_catacombs_${sessionId}`;
  const material = (color: number) => new THREE.MeshLambertMaterial({ color, flatShading: true });

  const collisionBoxes: CollisionBox[] = [];
  let boxIndex = 0;
  const addBox = (x: number, y: number, z: number, w: number, h: number, d: number, color: number, label: string, collides = true) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material(color));
    mesh.name = label;
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    setRaycastLayers(mesh, ['world']);
    group.add(mesh);
    if (collides) {
      collisionBoxes.push({
        id: `sunwell_catacombs_${boxIndex++}`,
        position: { x, y, z },
        halfExtents: { x: w / 2, y: h / 2, z: d / 2 },
      });
    }
  };

  // Floor and walls match `client/src/assets/mapColliders.json` / server spawn area.
  addBox(0, -0.5, 0, 20, 1, 20, 0x2f3440, 'floor', true);
  addBox(0, 1.75, 10, 20, 3.5, 1, 0x3a2f4a, 'north_wall', true);
  addBox(0, 1.75, -10, 20, 3.5, 1, 0x3a2f4a, 'south_wall', true);
  addBox(10, 1.75, 0, 1, 3.5, 20, 0x3a2f4a, 'east_wall', true);
  addBox(-10, 1.75, 0, 1, 3.5, 20, 0x3a2f4a, 'west_wall', true);
  addBox(0, 0.6, -4, 2.4, 1.2, 1.6, 0x6fd3ff, 'altar', true);

  const portalGlow = new THREE.Mesh(
    new THREE.RingGeometry(0.8, 1.35, 24),
    new THREE.MeshBasicMaterial({ color: 0x8be9ff, transparent: true, opacity: 0.7, side: THREE.DoubleSide }),
  );
  portalGlow.name = 'sunwell_catacombs_return_hint';
  portalGlow.rotation.x = -Math.PI / 2;
  portalGlow.position.set(0, 0.03, 6);
  group.add(portalGlow);

  if (context.collisionAuthority && collisionBoxes.length > 0) {
    context.collisionAuthority.batchRegisterStaticColliders(collisionBoxes);
    console.log(`[Sunwell Catacombs] Registered ${collisionBoxes.length} static collider(s) for session "${sessionId}"`);
  }
  context.collisionAuthority?.setTerrainHeightSampler({ sample: (_x: number, _z: number) => 0 });

  const ambient = new THREE.AmbientLight(0x607090, 0.65);
  group.add(ambient);
  const light = new THREE.PointLight(0x7fdcff, 1.2, 24, 2);
  light.position.set(0, 4, 0);
  group.add(light);

  scene.background = new THREE.Color(0x0f1320);
  (scene as THREE.Scene & { fog?: THREE.Fog }).fog = new THREE.Fog(0x0f1320, 8, 28);
  scene.add(group);
  context.registerStaticLevelGeometryForCulling(group);
  return group;
}
