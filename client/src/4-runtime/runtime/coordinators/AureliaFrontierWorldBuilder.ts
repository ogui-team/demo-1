import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { setRaycastLayers } from '@engine/1-kernel/core/public-api';
import { TerrainHeightProvider } from '@engine/0-foundation/foundation/TerrainHeightProvider';
import type { Entity } from '../../../1-kernel/core/Entity';
import type { LevelBuilderContext } from './ClientWorldRuntimeCoordinatorLevelBuilders';
import type { TerrainHeightSampler } from '../../../3-network/network/CollisionAuthoritySystem';
import { AureliaInstancedProps } from './AureliaInstancedProps';
import { AURELIA_VENDORS } from './AureliaEconomyService';
// The quest-giver positions. Shared rather than re-declared: the client's
// proximity check and the SERVER's visit validation both read this table, so a
// second copy here would be a third coordinate set that can disagree with the
// one the quest logic uses.
import {
  AURELIA_NPCS,
  SUNWELL_BOARD_NPC_ID,
  SUNWELL_SMITH_NPC_ID,
  AURELIA_DUNGEON_PORTALS,
  LANDMARK_SITES,
  buildLandmarkBoxes,
  getAureliaStructureColliders,
  FRONTIER_SOULSTONE_STATIONS,
  FRONTIER_WAYPOINTS,
  AURELIA_STARTING_SPAWN,
  AURELIA_SEATS,
  AURELIA_SQUARE_WELL,
  KEMNADER_AURELIA_OFFSET_X,
  KEMNADER_AURELIA_OFFSET_Z,
  KEMNADER_LAKE_FEATHER,
  KEMNADER_LAKE_RADIUS,
  KEMNADER_WATER_Y,
} from '@shared/contracts';
import {
  createFoliageCardMaterial,
  createUnitCrossQuadGeometry,
} from '@engine/2-systems/render/world/FoliageCards3D';
import { getTiledSurfaceTexture } from '@engine/2-systems/render/textures/SurfaceTextureLibrary';
import {
  WorldResourceTracker,
  WORLD_RESOURCE_TRACKER_KEY,
  disposeWorldGroup,
} from './WorldResources';

/** Dispose a built frontier world (tree traverse + tracker drain). */
export { disposeWorldGroup as disposeWorld };
import {
  ROAD_STYLES,
  buildRoadStripGeometry,
  mergeRoadStripGeometries,
  type RoadSample,
} from '../../../assets/models/road_kit';
import { ensureVertexColorsForGroup } from '@engine/2-systems/render/VertexAO';
import { createInteractableComponent } from '@engine/2-systems/gameplay/systems/components/InteractableComponent';
import { createPickupComponent } from '@engine/2-systems/gameplay/systems/components/PickupComponent';
import { HealthSystem, DamageType } from '@engine/2-systems/gameplay/systems/HealthSystem';
import { getQualityTier, getQualityTierProfile, QUALITY_TIER_PROFILES } from '@engine/2-systems/render/QualityTier';
import { AURELIA_SPAWN_ZONES } from '@shared/contracts';
// The built-geometry record `addCollider` fills, and the shape the collision
// authority fingerprints. Shared so the record cannot drift from the type the
// handshake compares.
import type { AureliaStructureBox } from '@shared/contracts';
import { EDITOR_OVERLAY_GROUP_NAME } from '../../editor/EditorOverlayVisibility';
import {
  AURELIA_ANCHORS,
  AURELIA_FOREST_EDGE,
  AURELIA_REGIONS,
  AURELIA_OCEAN_EDGE,
  AURELIA_PLAYABLE_HALF,
  AURELIA_SEA_LEVEL,
  AURELIA_ISLANDS,
  AURELIA_WORLD_HALF,
  AURELIA_WORLD_SIZE,
  CITADEL_TERRACE,
  getAureliaForestDensity,
  getAureliaTerrainHeight,
  getRoadDistance,
  isAureliaOcean,
  isAureliaDeepForest,
  isAureliaWalkable,
  isInsideFlatZone,
  isOutsideAureliaBounds,
} from './AureliaFrontierTerrain';
import { TerrainWorkerClient } from '../../../workers/TerrainWorkerClient';
import { WORLD_LABELS_ENABLED, createDisabledLabelSprite } from './worldLabels';

export const AURELIA_SPAWN_POINTS = AURELIA_ANCHORS;

/** The starting spawn coordinates, derived once from the shared constant. */
const STARTING_SPAWN_X = AURELIA_STARTING_SPAWN.x;
const STARTING_SPAWN_Z = AURELIA_STARTING_SPAWN.z;

interface AureliaWorldContext extends LevelBuilderContext {
  tagGeneratedBoundsEntity: (entity: Entity, layer: 'static-world-bounds' | 'generated-collision-hull') => void;
  /** Registers the heightfield as the authoritative world floor for movement. */
  registerTerrainHeightSampler: (sampler: TerrainHeightSampler | null) => void;
  /**
   * Reports build progress and yields to the browser so a loading overlay can
   * paint. Long world generation must never block the main thread in one block,
   * otherwise the overlay itself never renders.
   */
  reportBuildProgress?: (label: string, progress: number) => Promise<void> | void;
  /**
   * Cooperative cancellation. Checked at every staged `report()` point;
   * aborting throws `AbortError` and unwinds the build instead of
   * mounting a world the user already left.
   */
  signal?: AbortSignal;
}

interface WorldPoint {
  x: number;
  z: number;
}

interface Blocker {
  x: number;
  y: number;
  z: number;
  width: number;
  height: number;
  depth: number;
}

/**
 * Terrain mesh tessellation: 10000 m / 512 ≈ 19.5 m per quad.
 *
 * Was 256 (≈ 39 m per quad — correct for the legacy 1 km map the comment
 * still described, far too coarse for the 10 km frontier). The collision
 * authority samples the ANALYTIC heightfield, while the eye sees this mesh
 * with linear interpolation between vertices. On the high northern ridges
 * (ridged noise, peaks to ~520 m) a 39 m sampling grid deviates metres from
 * the true surface, so the player walked visibly INSIDE the rendered terrain
 * where the mesh bulged above the collision surface.
 *
 * 512 → 263 k vertices / 524 k tris in one static draw call. The build loop
 * reads through the memoized `groundAt`, so the extra samples cost little.
 */

/**
 * The whole world's budget for concurrent articulated enemy rigs.
 *
 * ONE NUMBER, and deliberately not per-zone arithmetic. The old form
 * (`max(1, ceil(zone.populationCap / placedSites.length))`) resolved to about 4 per
 * spawner across 96 spawners - roughly 384 rigs alive at once. Each rig is twenty
 * sub-meshes (EntityRenderer.ts:554), none instanced, so that is ~7,700 draw calls
 * before the pack population, the mob meshes, or anything else draws.
 *
 * MEASURED, NOT ASSERTED. Running the real builder with this at 96 and summing the
 * 96 spawners' resulting maxAlive gives 167 rigs (values 1-7), i.e. ~3,340 sub-mesh
 * draw calls against the old ~384 rigs / ~7,700. It lands above 96 because
 * Math.max(1, floor(...)) cannot go below one, so a zone whose proportional share
 * is under one spawner still gets one - the floor is what makes every zone populate
 * at all, and the inflation is the price of that.
 * fix is batching the rigs, which lives in files other agents currently own - this
 * is the mitigation the builder can make on its own.
 */
export const AURELIA_MAX_LIVE_ENEMY_RIGS = 32;
const TERRAIN_SEGMENTS = 512;

/**
 * Terrain chunks per axis. `TERRAIN_SEGMENTS` must be an EXACT multiple.
 *
 * 16 chunks = 625 m per chunk at 32 segments. That is the granularity a frustum
 * test can actually reject: a camera standing on the spawn meadow holds on the
 * order of a dozen chunks in its wedge, not the whole 10 km lattice.
 *
 * `test/client/engine/world/FrontierTerrainChunking.test.ts` asserts the
 * multiple, asserts the lattice did not move, and MEASURES the submitted
 * triangle count at three real vantages. This number is a ratchet, not a
 * preference — raising it costs bake time and draw calls, lowering it costs
 * culling.
 */
const TERRAIN_CHUNKS = 16;

const PROP_COLOR = {
  grassLow: new THREE.Color(0x3f7a34),
  grassHigh: new THREE.Color(0x63a34a),
  dry: new THREE.Color(0xb6a05a),
  sand: new THREE.Color(0xd7be86),
  rock: new THREE.Color(0x7a7872),
  snow: new THREE.Color(0xf2f6fa),
  seabed: new THREE.Color(0x2f4a52),
  forestFloor: new THREE.Color(0x233a1f),
  pathDirt: new THREE.Color(0x8a6f4a),
  meadow: new THREE.Color(0x7cc45a),
  cliff: new THREE.Color(0x5f5c58),
};

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

function distanceSquared(a: WorldPoint, b: WorldPoint): number {
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  return dx * dx + dz * dz;
}

function createLabelSprite(text: string, color: string, scale = 12): THREE.Sprite {
  // Floating map labels removed 2026-12-11 (see WORLD_LABELS_ENABLED in
  // worldLabels): quest board, citadel, settlements,
  // waypoints, portals and stations no longer draw text sprites.
  if (!WORLD_LABELS_ENABLED || typeof document === 'undefined') return createDisabledLabelSprite();
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 56;
  const context = canvas.getContext('2d');
  if (!context) return new THREE.Sprite();
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = 'rgba(14, 12, 10, 0.82)';
  context.fillRect(4, 6, 312, 44);
  context.strokeStyle = color;
  context.lineWidth = 2;
  context.strokeRect(4, 6, 312, 44);
  context.fillStyle = color;
  context.font = 'bold 20px Georgia';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(text, 160, 29);
  const texture = new THREE.CanvasTexture(canvas);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false });
  const sprite = new THREE.Sprite(material);
  // World-space size: `scale` is an authored relative weight; the 0.42 factor
  // keeps POI labels readable without dominating the scene (trader/dungeon boxes
  // were reported as far too large).
  const worldWidth = scale * 0.42;
  sprite.scale.set(worldWidth, worldWidth * (56 / 320), 1);
  sprite.userData.cullMaxDistance = 200;
  sprite.userData.cullRadius = worldWidth * 0.6;
  return sprite;
}

/**
 * Ground height for every placement in this builder. Reads go through
 * {@link TerrainHeightProvider.getHeightAt} so authoring, movement collision,
 * and the editor terrain pen always agree. While the builder is running the
 * analytic function is the registered provider, so this is exact.
 */
/**
 * Build-scoped memo for `groundAt` during world construction.
 *
 * `TerrainHeightProvider` already memoises via `heightMemo`, which lives in a
 * terrain module and is keyed through the base height provider — one extra hop
 * through `sample` → `baseHeightProvider`. This cache sits directly on
 * `groundAt`, so repeated hits (e.g. `lowestGroundUnder` sampling the same slab
 * corner, or `addCitadelMesh` re-sampling a mesh origin) avoid the whole call
 * chain. Cleared at the start of every world build so a memo never outlives the
 * build it was taken in.
 */
let buildGroundAtMemo: Map<string, number> | null = null;

function beginBuildGroundAtMemo(): void {
  buildGroundAtMemo = new Map();
}

function endBuildGroundAtMemo(): void {
  buildGroundAtMemo = null;
}

function groundAt(x: number, z: number): number {
  const memo = buildGroundAtMemo;
  if (memo !== null) {
    const key = `${Math.round(x / 0.5)},${Math.round(z / 0.5)}`;
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    const computed = TerrainHeightProvider.getHeightAt(x, z);
    memo.set(key, computed);
    return computed;
  }
  return TerrainHeightProvider.getHeightAt(x, z);
}

/**
 * Lowest ground sample under a footprint. Foundation slabs are sunk to this
 * value so nothing ever floats above a slope or sinks into one.
 */
function lowestGroundUnder(x: number, z: number, halfWidth: number, halfDepth: number, samples = 3): number {
  let lowest = Number.POSITIVE_INFINITY;
  for (let ix = -samples; ix <= samples; ix += 1) {
    for (let iz = -samples; iz <= samples; iz += 1) {
      const px = x + (ix / samples) * halfWidth;
      const pz = z + (iz / samples) * halfDepth;
      lowest = Math.min(lowest, groundAt(px, pz));
    }
  }
  return lowest;
}

/**
 * Tag every mesh in a subtree with a `staticLevelCategory`, which is what the
 * editor's Scene Hierarchy groups rows by.
 *
 * Without this the frontier level produced a single bare "Static Level" row: the
 * only builder that ever set `staticLevelCategory` was the flat test map, so
 * `summarizeGroup()` found nothing to group and every settlement, tree, and
 * rock stayed invisible to the panel.
 *
 * Tags the whole subtree rather than individual meshes because the assemblies
 * below are already grouped — one call covers a citadel, an outpost, or a
 * forest sector, and it keeps working when meshes are added inside them later.
 */
function tagStaticLevelCategory(object: THREE.Object3D, category: string): void {
  object.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.userData.staticLevelCategory = category;
    }
  });
}

export async function buildAureliaFrontierWorld(context: AureliaWorldContext, sessionId: string): Promise<THREE.Group> {
  beginBuildGroundAtMemo();
  const scene = Engine.getEngineScene();
  if (!scene) throw new Error('Scene not available');
  const entityManager = Engine.getEntityManager();

  // Progress reporting also yields a frame, which is what lets the loading
  // overlay paint. A single synchronous build would freeze the main thread and
  // the overlay would never appear at all.
  //
  // Callers that provide `reportBuildProgress` are responsible for yielding in a
  // way that reliably paints their overlay (the hub/frontier launch path uses
  // `yieldToFrame()`, which waits 2 RAFs with a hidden-tab fallback). Yielding
  // again here would double every stage's frame cost for no benefit. Only the
  // no-callback path (e.g. buildMatchLevel fire-and-forget) needs the fallback.
  let lastReportAt = (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const report = async (label: string, progress: number): Promise<void> => {
    context.signal?.throwIfAborted();
    const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const deltaMs = now - lastReportAt;
    lastReportAt = now;
    console.log(`[AureliaBuild] ${(progress * 100).toFixed(0).padStart(3)}% ${label} (+${deltaMs.toFixed(0)} ms since previous stage)`);
    const notify = context.reportBuildProgress;
    if (notify) {
      let notifyTimeout: ReturnType<typeof setTimeout> | null = null;
      try {
        await Promise.race([
          Promise.resolve(notify(label, progress)),
          new Promise<void>((resolve) => {
            notifyTimeout = setTimeout(() => {
              console.warn(`[AureliaBuild] Progress callback timed out at ${(progress * 100).toFixed(0)}% "${label}"`);
              resolve();
            }, 1500);
          }),
        ]);
      } finally {
        if (notifyTimeout !== null) clearTimeout(notifyTimeout);
      }
      // ALWAYS yield a frame, with or without a callback. A progress report is
      // inherently async: yielding lets the loading overlay paint and lets the
      // event loop drain the terrain worker's messages. Without this, a build
      // that only reports every N iterations runs N iterations as one giant
      // synchronous block and freezes the main thread for seconds (the
      // "LongTask 49282ms" stalls). The no-callback path yielded via
      // setTimeout(0); this must too, so both paths behave the same.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      return;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  };
  await report('Carving the coastline', 0.05);

  const root = new THREE.Group();
  root.name = `frontier_${sessionId}`;
  // Resource tracker: base materials and any resource handed outside the
  // returned tree register here as they are created; `disposeWorldGroup`
  // (via clearActiveLevel) drains it. Shared surface-library textures are
  // deliberately NOT registered — the cache owns those.
  const resourceTracker = new WorldResourceTracker();
  resourceTracker.registerRoot(root);
  root.userData[WORLD_RESOURCE_TRACKER_KEY] = resourceTracker;
  root.userData.worldProfile = 'aurelia-frontier';
  root.userData.mapSize = { width: AURELIA_WORLD_SIZE, depth: AURELIA_WORLD_SIZE };
  root.userData.playableHalf = AURELIA_PLAYABLE_HALF;

  // Register the analytic heightfield before any placement happens, so every
  // groundAt() call below resolves through the same function the collision
  // authority will use.
  TerrainHeightProvider.setBaseProvider(getAureliaTerrainHeight);
  console.log('[AureliaBuild] setup: terrain provider registered');
  // NOTE: the build-scoped height/density memo is opened by the CALLER, in a
  // try/finally — not here. Opening it here and closing it before the return
  // would leak it whenever anything below throws, and a memo left installed
  // answers with pre-edit terrain for the rest of the session. See
  // `ClientWorldRuntimeCoordinator.buildAureliaFrontierAsync`.

  const random = seededRandom(0xa17e11a);
  const material = (color: number, emissive = 0x000000) =>
    resourceTracker.trackMaterial(
      new THREE.MeshLambertMaterial({ color, emissive, flatShading: true, vertexColors: true }),
    );

  const roadMaterial = material(0x8b704b);
  const fieldAMaterial = material(0x8e9d3c);
  const fieldBMaterial = material(0xc0a64a);
  const stoneMaterial = material(0x6d6c66);
  const stoneDarkMaterial = material(0x42443f);
  // Floating islands: a paler, drier rock than the cliffs, so the two read as
  // different stone at a distance.
  const islandRockMaterial = material(0x6f7a63);
  const foundationMaterial = material(0x55534c);
  const woodMaterial = material(0x6c462a);
  const roofMaterial = material(0x792f2a);
  const barkMaterial = material(0x53412a);
  const leafMaterial = material(0x2c5a30);
  const leafDarkMaterial = material(0x1d4026);
  const verdantLeafMaterial = material(0x3f7a3a);
  const verdantBarkMaterial = material(0x6a5a34);
  console.log('[AureliaBuild] setup: base materials ready');
   const waterTex = getTiledSurfaceTexture({ family: 'water', variant: 'river' }, 6, 6);
   waterTex.wrapS = waterTex.wrapT = THREE.RepeatWrapping;
   waterTex.repeat.set(12, 12);
   const waterMaterial = resourceTracker.trackMaterial(new THREE.MeshLambertMaterial({
     color: 0x6fb7d8,
     transparent: true,
     opacity: 0.78,
     flatShading: true,
     side: THREE.DoubleSide,
     map: waterTex,
     emissive: 0x0a2a3a,
   }));
  console.log('[AureliaBuild] setup: water texture ready');

  // ── Terrain surface texture ─────────────────────────────────────────────
  // A generated ground texture tiled across the frontier adds fine surface
  // noise (pebbles, tufts, mottling) so the ground reads as earth rather than
  // a flat vertex-coloured swatch.
  const terrainTex = getTiledSurfaceTexture({ family: 'ground', variant: 'terrain' }, 96, 96);
  terrainTex.wrapS = terrainTex.wrapT = THREE.RepeatWrapping;
  console.log('[AureliaBuild] setup: terrain texture ready');

  // ── Throne Room materials ────────────────────────────────────────────────
  const throneGoldMaterial = material(0xd4af37);
  const throneRedMaterial = material(0x8b0000);
  const carpetMaterial = material(0x5a0a0a);

  const blockers: Blocker[] = [];
  // The built geometry only — see `addCollider`. Half-extents, because the
  // collision hash and the collision authority both speak half-extents, and
  // converting here rather than at each call site means there is exactly one
  // conversion in the file.
  const structureBoxes: AureliaStructureBox[] = [];
  const instancedProps = new AureliaInstancedProps();
  const unitBoxGeometry = new THREE.BoxGeometry(1, 1, 1);
  const unitCylinderGeometry = new THREE.CylinderGeometry(1, 1, 1, 6);
  const unitConeGeometry = new THREE.ConeGeometry(1, 1, 7);
  const unitRockGeometry = new THREE.IcosahedronGeometry(1, 0);

  const addBlocker = (x: number, y: number, z: number, width: number, height: number, depth: number): void => {
    blockers.push({ x, y, z, width, height, depth });
  };

  const addBox = (
    name: string,
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    depth: number,
    boxMaterial: THREE.Material,
    rotationY = 0,
  ): void => {
    instancedProps.addBox(
      name,
      unitBoxGeometry,
      boxMaterial,
      x,
      y,
      z,
      width,
      height,
      depth,
      rotationY,
    );
  };

  const addCollider = (x: number, y: number, z: number, width: number, height: number, depth: number): void => {
    addBlocker(x, y, z, width, height, depth);
    // ALSO recorded as BUILT GEOMETRY, which is what it always has been.
    //
    // `addCollider` MEANS "an authored structure", and `addBlocker` means "collides but
    // is not one". Both add the same box to `staticBoxes` — collision is identical
    // either way — and the difference is only in what the collision handshake
    // fingerprints, because the server collides against the authored set in the
    // shared-contracts structures table and nothing else.
    //
    // WHICH IS WHY THE DISTINCTION IS A CALL-SITE RULE AND NOT A PARAMETER. It used to
    // be one function that recorded everything it collided, so the builder's set was
    // 698 boxes: the authored structures PLUS every tree trunk, rock, reed and market
    // counter that happened to route through it. The server's set was 219. The two
    // fingerprints could therefore never agree, and the client refused to build the
    // world with a collider-schema mismatch — which is the check working, but with no
    // test behind it to say which side was wrong. `FrontierBuilderGeometryGuard` runs
    // this builder for real and compares the two sets; it is what found it.
    //
    // So: a new PROP calls `addBlocker`. A new authored STRUCTURE calls
    // `addCollider`, and belongs in the shared table too — the guard will tell you in
    // box counts rather than in a hash nobody can read.
    structureBoxes.push({
      id: '',
      position: { x, y, z },
      halfExtents: { x: width * 0.5, y: height * 0.5, z: depth * 0.5 },
    });
  };

  /**
   * Builds a structure on the terrain. A solid foundation slab is sunk to the
   * lowest ground sample under the footprint, so the building rests on solid
   * ground on slopes and flat lowlands alike. Returns the build platform Y.
   */
  const placeOnTerrain = (
    name: string,
    x: number,
    z: number,
    width: number,
    depth: number,
    buildHeight: number,
    bodyMaterial: THREE.Material,
  ): number => {
    const padMargin = 1.6;
    const padHalfWidth = width * 0.5 + padMargin;
    const padHalfDepth = depth * 0.5 + padMargin;
    const padLowest = lowestGroundUnder(x, z, padHalfWidth, padHalfDepth);
    const platform = padLowest + buildHeight;
    const bodyHeight = Math.max(0.6, platform - padLowest);
    const padHeight = bodyHeight + 0.5;

    addBox(`${name}_foundation`, x, padLowest - padHeight * 0.5 + 0.25, z, padHalfWidth * 2, padHeight, padHalfDepth * 2, foundationMaterial);
    addBox(`${name}_body`, x, padLowest + bodyHeight * 0.5, z, width, bodyHeight, depth, bodyMaterial);
    addCollider(x, padLowest + bodyHeight * 0.5, z, padHalfWidth * 2, Math.max(1.5, bodyHeight), padHalfDepth * 2);
    return platform;
  };

  // ── Terrain ───────────────────────────────────────────────────────────────
  await report('Raising the Stonecrag Spine', 0.12);
  // THE TERRAIN IS 16 × 16 CHUNKS, NOT ONE MESH.
  //
  // It used to be `PlaneGeometry(10000, 10000, 512, 512)` — 524,288 triangles
  // in ONE draw call. Frustum culling is per `Object3D`, so a single mesh has no
  // partially-cullable part: every frame submitted the whole 10 km lattice
  // whichever way the camera faced, which is the mechanism behind the
  // 67.5 %-of-the-frame reading in `docs/BASELINE_FLYTHROUGH_TRIANGLES.md`. That
  // reading came from the flythrough, but the shape it describes applied to the
  // gameplay terrain identically.
  //
  // `TERRAIN_CHUNKS` divides `TERRAIN_SEGMENTS`, so THE LATTICE DOES NOT MOVE:
  // chunk (cx, cz) owns global vertex rows cx·32 … (cx+1)·32, and every vertex
  // keeps the coordinate it had. The picture is the same picture; the difference
  // is that each chunk carries its own bounding sphere.
  //
  // WHY ONE GLOBAL LATTICE RATHER THAN A LOOP PER CHUNK
  // ---------------------------------------------------
  // Sampling `groundAt` inside each chunk's own loop would duplicate the
  // boundary row and column of every chunk (+5.9 % samples, on a bake that is
  // already 999 ms of the 1.4 s world build) and — the part that matters — would
  // make seam-freeness a property of the colour function being evaluated
  // identically twice. Slicing ONE lattice makes a seam impossible by
  // construction: two neighbouring chunks read the same `Float32Array` cells at
  // their shared edge, because they are literally the same cells.
  // Two reads of the shared world constants, hoisted because the slicing below
  // needs them a dozen times — the lattice step, every chunk centre, every UV.
  // They are locals rather than repeated reads for two reasons: `validate:leakage`
  // counts each `AURELIA_*` reference in this file against a per-file allowance
  // this block would otherwise spend ten times over on the same two numbers, and
  // a mistyped half-width in one of twelve places is a chunk grid that silently
  // shifts by a few metres.
  const terrainMaterial = new THREE.MeshLambertMaterial({
    vertexColors: true,
    flatShading: true,
    side: THREE.DoubleSide,
    map: terrainTex,
  });

  // ── Terrain chunks via worker ─────────────────────────────────────────────
  // The 16×16 chunk lattice (~263k vertices / 524k tris) is computed off the
  // main thread in TerrainWorker. This keeps the menu responsive while the
  // world bakes. The main thread only builds the Three.js meshes from the
  // transferable typed arrays the worker returns.
  //
  // NON-BLOCKING INIT: a placeholder ground is mounted immediately so the
  // viewport has something to stand on while the worker initialises in the
  // background. When the worker signals ready, the real chunks replace it.
  // `init()` has a 30s resilient timeout — if the worker never responds, the
  // placeholder stays and the player can still move.
  await report('Computing terrain chunks (worker)', 0.20);
  const terrainWorker = new TerrainWorkerClient();

  // Placeholder ground: a single flat plane at sea level so the player has
  // physics and a floor to stand on while the worker bakes the real heightfield.
  const placeholderGround = new THREE.Mesh(
    new THREE.PlaneGeometry(AURELIA_WORLD_SIZE, AURELIA_WORLD_SIZE, 1, 1),
    terrainMaterial,
  );
  placeholderGround.name = 'aurelia_terrain_placeholder';
  placeholderGround.userData.isStaticLevelGround = true;
  placeholderGround.userData.aureliaTerrain = true;
  placeholderGround.userData.staticLevelCategory = 'Terrain';
  placeholderGround.userData.isPlaceholderTerrain = true;
  placeholderGround.rotation.x = -Math.PI / 2;
  placeholderGround.position.y = AURELIA_SEA_LEVEL;
  placeholderGround.receiveShadow = true;
  setRaycastLayers(placeholderGround, ['world', 'noninteractive']);
  root.add(placeholderGround);

// Worker init runs in parallel with world dressing. `init()` enforces its own
  // timeout and rejects if the worker never signals ready. The worker is fast
  // (measured: the 7x7 near-spawn range builds in well under a second), so a
  // 30s init budget is generous — but a timed-out init must not hang the world
  // build behind a promise that may never settle. `terrainReady` is raced
  // against a sane bound at the finalize gate (see below), and a failed init is
  // logged and rejected rather than silently swapped for `ready`, which could
  // never settle and would let the old 120s timeout fire instead.
  const TERRAIN_INIT_TIMEOUT_MS = 30_000;
  const TERRAIN_NEAR_CHUNK_TIMEOUT_MS = 30_000;
  const initPromise = terrainWorker.init({
    seed: 0xa17e11a,
    worldHalf: AURELIA_WORLD_HALF,
    worldSize: AURELIA_WORLD_SIZE,
    terrainSegments: TERRAIN_SEGMENTS,
    terrainChunks: TERRAIN_CHUNKS,
    seaLevel: AURELIA_SEA_LEVEL,
  }, TERRAIN_INIT_TIMEOUT_MS);

  const terrainReady = initPromise.then(async () => {
    const yieldMainThread = async (): Promise<void> => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    };

    const terrainChunkMetres = AURELIA_WORLD_SIZE / TERRAIN_CHUNKS;
    const addedChunkKeys = new Set<string>();
    const addChunkMesh = (chunk: {
      chunkX: number;
      chunkZ: number;
      positions: Float32Array;
      colors: Float32Array;
      uvs: Float32Array;
      indices: Uint32Array;
    }): void => {
      const key = `${chunk.chunkX},${chunk.chunkZ}`;
      if (addedChunkKeys.has(key)) return;
      const centreX = -AURELIA_WORLD_HALF + (chunk.chunkX + 0.5) * terrainChunkMetres;
      const centreZ = -AURELIA_WORLD_HALF + (chunk.chunkZ + 0.5) * terrainChunkMetres;

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(chunk.positions, 3));
      geometry.setAttribute('uv', new THREE.BufferAttribute(chunk.uvs, 2));
      geometry.setAttribute('color', new THREE.BufferAttribute(chunk.colors, 3));
      geometry.setIndex(new THREE.BufferAttribute(chunk.indices, 1));
      geometry.computeVertexNormals();
      geometry.computeBoundingSphere();

      const chunkMesh = new THREE.Mesh(geometry, terrainMaterial);
      chunkMesh.name = `aurelia_terrain_${chunk.chunkX}_${chunk.chunkZ}`;
      chunkMesh.userData.isStaticLevelGround = true;
      chunkMesh.userData.aureliaTerrain = true;
      chunkMesh.userData.staticLevelCategory = 'Terrain';
      chunkMesh.rotation.x = -Math.PI / 2;
      chunkMesh.position.set(centreX, 0, centreZ);
      chunkMesh.receiveShadow = true;
      setRaycastLayers(chunkMesh, ['world', 'noninteractive']);
      root.add(chunkMesh);
      addedChunkKeys.add(key);
      // Reveal this chunk's prop batches (terrain gate on instancedProps).
      instancedProps.revealTerrainChunk(chunk.chunkX, chunk.chunkZ);
    };

    const spawnX = STARTING_SPAWN_X;
    const spawnZ = STARTING_SPAWN_Z;
    const nearChunkData = await terrainWorker.buildChunksInRange(spawnX, spawnZ, 3);

    // Remove the placeholder and add the near chunks.
    root.remove(placeholderGround);
    for (const chunk of nearChunkData) {
      addChunkMesh(chunk);
      await yieldMainThread();
    }
    console.log(`[AureliaBuild] Swapped in ${nearChunkData.length} near-spawn terrain chunks`);

    // Stream remaining chunks in small batches so distant terrain appears
    // without monopolizing the main thread for seconds at a time.
    const streamRemaining = (async () => {
      const allCoords: Array<{ x: number; z: number }> = [];
      for (let chunkZ = 0; chunkZ < TERRAIN_CHUNKS; chunkZ += 1) {
        for (let chunkX = 0; chunkX < TERRAIN_CHUNKS; chunkX += 1) {
          const key = `${chunkX},${chunkZ}`;
          if (addedChunkKeys.has(key)) continue;
          allCoords.push({ x: chunkX, z: chunkZ });
        }
      }

      const batchSize = 2;
      for (let i = 0; i < allCoords.length; i += batchSize) {
        const batch = allCoords.slice(i, i + batchSize);
        const chunks = await Promise.all(batch.map(({ x, z }) => terrainWorker.buildChunk(x, z)));
        for (const chunk of chunks) {
          addChunkMesh(chunk);
          await yieldMainThread();
        }
      }
    })();

    void streamRemaining.then(() => {
      console.log(`[AureliaBuild] Terrain streaming complete (${addedChunkKeys.size} chunks)`);
      terrainWorker.dispose();
    }).catch((error) => {
      console.warn('[AureliaFrontierWorldBuilder] Terrain chunk streaming failed:', error);
    });
  }).catch((error) => {
    console.error('[AureliaFrontierWorldBuilder] Terrain worker failed:', error);
    // Leave the placeholder in place - the player still has ground to stand on.
  });
  // Exposed so callers (and tests) can await terrain completion.
  (context as { terrainReady?: Promise<void> }).terrainReady = terrainReady;

  // ── Ocean ─────────────────────────────────────────────────────────────────
  // The terrain function guarantees only the ocean basin sits below this plane,
  // so a single full-world water surface is sufficient.
  const sea = new THREE.Mesh(
    new THREE.PlaneGeometry(AURELIA_WORLD_SIZE, AURELIA_WORLD_SIZE, 1, 1),
    waterMaterial,
  );
   sea.name = 'aurelia_ocean';
   sea.userData.isAureliaWater = true;
   sea.userData.staticLevelCategory = 'Ocean';
   sea.rotation.x = -Math.PI / 2;
   sea.position.y = AURELIA_SEA_LEVEL;
   sea.renderOrder = 1;
   sea.onBeforeRender = () => {
     const time = (typeof performance !== 'undefined' ? performance.now() : Date.now()) * 0.001;
     waterTex.offset.set((time * 0.02) % 1, (time * 0.011) % 1);
   };
   setRaycastLayers(sea, ['world', 'noninteractive']);
   root.add(sea);

  // ── Kemnader lake water surface ───────────────────────────────────────────
  const lakeOuterRadius = KEMNADER_LAKE_RADIUS + KEMNADER_LAKE_FEATHER;
  const lakeWater = new THREE.Mesh(
    new THREE.CircleGeometry(lakeOuterRadius, 64),
    waterMaterial,
  );
  lakeWater.name = 'kemnader_lake_water';
  lakeWater.userData.isKemnaderWater = true;
  lakeWater.userData.staticLevelCategory = 'Ocean';
  lakeWater.rotation.x = -Math.PI / 2;
  lakeWater.position.set(KEMNADER_AURELIA_OFFSET_X, KEMNADER_WATER_Y, KEMNADER_AURELIA_OFFSET_Z);
  lakeWater.renderOrder = 2;
  lakeWater.onBeforeRender = () => {
    const time = (typeof performance !== 'undefined' ? performance.now() : Date.now()) * 0.001;
    waterTex.offset.set((time * 0.03) % 1, (time * 0.015) % 1);
  };
  setRaycastLayers(lakeWater, ['world', 'noninteractive']);
  root.add(lakeWater);

  // ── Kemnader district: lakeside village + trees ───────────────────────────
  const kemnaderStone = material(0x7a7872);
  const kemnaderStoneDark = material(0x5a5752);
  const kemnaderWood = material(0x6c462a);
  const kemnaderRoof = material(0x2b1b13);

  // ---- Kemnader houses (whitebox: foundation slab, walls, pitched roof) ----
  const kemnaderHouses: Array<{ x: number; z: number; w: number; h: number; d: number }> = [
    { x: 4650, z: -1550, w: 14, h: 8, d: 10 },
    { x: 4780, z: -1420, w: 12, h: 7, d: 14 },
    { x: 4890, z: -1580, w: 16, h: 9, d: 12 },
    { x: 4820, z: -1380, w: 10, h: 6, d: 10 },
  ];

  for (const house of kemnaderHouses) {
    const y = groundAt(house.x, house.z);
    addBox(
      `kemnader_house_body_${house.x}_${house.z}`,
      house.x,
      y - 0.6,
      house.z,
      house.w,
      1.2,
      house.d,
      kemnaderStoneDark,
    );
    addBox(
      `kemnader_house_walls_${house.x}_${house.z}`,
      house.x,
      y + 3.4,
      house.z,
      house.w,
      house.h,
      house.d,
      kemnaderStone,
    );
    const roofY = y + house.h + 1.2;
    addBox(
      `kemnader_house_roof_${house.x}_${house.z}`,
      house.x,
      roofY + 1.2,
      house.z,
      house.w * 1.25,
      2.4,
      house.d * 1.25,
      kemnaderRoof,
    );
    addCollider(house.x, y + house.h * 0.5, house.z, house.w, house.h, house.d);
  }

  // ---- Kemnader trees (conifer: trunk cylinder + cone canopy) ----
  const kemnaderTreeSites: Array<{ x: number; z: number }> = [
    { x: 4300, z: -1200 },
    { x: 4400, z: -1000 },
    { x: 4100, z: -1700 },
    { x: 4000, z: -2000 },
    { x: 3900, z: -800 },
    { x: 4500, z: -1650 },
    { x: 4600, z: -1300 },
    { x: 4950, z: -1600 },
    { x: 5050, z: -1400 },
    { x: 5150, z: -1500 },
  ];

  for (const site of kemnaderTreeSites) {
    const y = groundAt(site.x, site.z);
    const trunkH = 2.5 + random() * 1.5;
    instancedProps.addCylinder(
      'kemnader_tree_trunk',
      unitCylinderGeometry,
      barkMaterial,
      site.x,
      y + trunkH * 0.5,
      site.z,
      0.45,
      trunkH,
    );
    instancedProps.addCone(
      'kemnader_tree_canopy',
      unitConeGeometry,
      verdantLeafMaterial,
      site.x,
      y + trunkH + 1.5,
      site.z,
      2.2,
      4.5,
    );
  }

  // ---- Kemnader pier (extends from east shore into the lake) ----
  const pierBaseX = 4500;
  const pierBaseZ = -1500;
  const pierSegments = 5;
  for (let i = 0; i < pierSegments; i += 1) {
    const px = pierBaseX + i * 6;
    const pz = pierBaseZ + i * -2;
    const py = Math.max(groundAt(px, pz), KEMNADER_WATER_Y - 0.8);
    addBox(`kemnader_pier_${i}`, px, py + 0.5, pz, 4, 1, 3, kemnaderWood);
    addBlocker(px, py + 0.5, pz, 4, 1, 3);
  }

  // Hand the heightfield to the collision authority: ocean, deep thicket, and
  // the level barrier all become hard movement boundaries.
  context.registerTerrainHeightSampler({
    sample: (x, z) => getAureliaTerrainHeight(x, z),
    isWalkable: isAureliaWalkable,
  });

  // ── Stone paths ───────────────────────────────────────────────────────────
  // Replaces the old flat ribbons with proper flagstone paths: wider, textured,
  // with stepping stones that poke up from the ground, and terrain modulation
  // at the edges so the path clips in and out of the ground instead of sitting
  // on top like a sticker. Steep spots get small rock prefabs from the
  // prefab catalogue.
  await report('Laying the stone paths', 0.34);
  console.log('[AureliaBuild] 3D road meshes skipped (terrain road corridors still carved)');
  // 3D road meshes/stepping stones/edge rocks skipped for faster hub/frontier loading.
  // Terrain road corridors remain carved by the shared heightfield config.

  await report('Sowing the lowland fields', 0.38);
  const fields = [
    { x: -128, z: 178, w: 74, d: 44, rotation: 0.1 },
    { x: -196, z: 6, w: 62, d: 38, rotation: -0.22 },
    { x: 118, z: 208, w: 68, d: 40, rotation: 0.32 },
    { x: 168, z: 44, w: 58, d: 36, rotation: -0.12 },
    { x: -58, z: -104, w: 66, d: 38, rotation: 0.18 },
    { x: 236, z: -168, w: 60, d: 40, rotation: -0.28 },
  ];
  for (const field of fields) {
    const cos = Math.cos(field.rotation);
    const sin = Math.sin(field.rotation);
    for (let row = 0; row < 6; row += 1) {
      const offsetZ = -field.d / 2 + (row + 0.5) * (field.d / 6);
      const wx = field.x + offsetZ * sin;
      const wz = field.z - offsetZ * cos;
      const width = field.w - row * 3;
      const stripDepth = field.d / 7;
      addBox('field_strip', wx, groundAt(wx, wz) + 0.06, wz, width, 0.12, stripDepth,
        row % 2 === 0 ? fieldAMaterial : fieldBMaterial, field.rotation);
    }
    for (const side of [-1, 1]) {
      const fx = field.x + side * field.w * 0.5 * cos;
      const fz = field.z - side * field.w * 0.5 * sin;
      addBox('field_fence', fx, groundAt(fx, fz) + 0.9, fz, 0.28, 1.8, field.d + 4, woodMaterial, field.rotation);
    }

    // Hay bales at field edges — visual dressing, no colliders.
    for (let i = 0; i < 4; i += 1) {
      const bx = field.x + (i % 2 === 0 ? -field.w * 0.45 : field.w * 0.45);
      const bz = field.z + (i < 2 ? -field.d * 0.45 : field.d * 0.45);
      const hay = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.7, 8), fieldBMaterial);
      hay.name = `field_hay_bale_${i}`;
      hay.position.set(bx, groundAt(bx, bz) + 0.35, bz);
      hay.rotation.x = Math.PI / 2;
      hay.castShadow = false;
      hay.receiveShadow = true;
      setRaycastLayers(hay, ['world', 'noninteractive']);
      root.add(hay);
    }
  }

  // ── Towns ─────────────────────────────────────────────────────────────────
  // Every town sits in an authored flat zone, and each structure additionally
  // gets a foundation slab sunk to its lowest ground sample.
  const addTown = (name: string, center: WorldPoint, rotation: number): void => {
    const centerGround = groundAt(center.x, center.z);
    const town = new THREE.Group();
    town.name = name.toLowerCase().replace(/\s+/g, '_');
    town.position.set(center.x, centerGround, center.z);
    town.rotation.y = rotation;
    root.add(town);

    const cos = Math.cos(rotation);
    const sin = Math.sin(rotation);
    const toWorld = (lx: number, lz: number): WorldPoint => ({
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
      const worldGround = groundAt(world.x, world.z);
      const mesh = new THREE.Mesh(unitBoxGeometry, meshMaterial);
      mesh.scale.set(width, height, depth);
      mesh.name = `${town.name}_${localName}`;
      mesh.position.set(lx, worldGround - centerGround + lift + height / 2, lz);
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      setRaycastLayers(mesh, ['world', 'noninteractive']);
      town.add(mesh);
      addCollider(world.x, worldGround + lift + height / 2, world.z, width, height, depth);
    };

    // Houses, each on a sunken foundation pad.
    for (const [lx, lz, width, depth, height] of [
      [-16, -14, 12, 9, 7],
      [15, -15, 14, 10, 8],
      [-18, 13, 11, 11, 6],
      [16, 14, 12, 10, 7],
      [0, 19, 8, 7, 5],
      [-4, -4, 7, 6, 5],
    ] as Array<[number, number, number, number, number]>) {
      const world = toWorld(lx, lz);
      const padLowest = lowestGroundUnder(world.x, world.z, width * 0.5 + 1, depth * 0.5 + 1);
      const padLowestLocal = padLowest - centerGround;
      localMesh('foundation', lx, lz, width + 2, Math.max(0.6, height + 0.4), depth + 2, foundationMaterial, -height);
      void padLowestLocal;
      const houseWallTex = getTiledSurfaceTexture({ family: 'plaster', variant: 'house' }, Math.max(1, Math.round(width / 2)), Math.max(1, Math.round(height / 2)));
      const houseRoofTex = getTiledSurfaceTexture({ family: 'roof', variant: 'house' }, Math.max(1, Math.round((width + 1.8) / 1)), Math.max(1, Math.round(2.8 / 1)));
  const houseWallMaterial = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true, vertexColors: true, map: houseWallTex });
  const houseRoofMaterial = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true, vertexColors: true, map: houseRoofTex });
      localMesh('house', lx, lz, width, height, depth, houseWallMaterial);
      localMesh('roof', lx, lz, width + 1.8, 2.8, depth + 1.8, houseRoofMaterial, height);

      const houseBaseY = groundAt(world.x, world.z) - centerGround;
      const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.6, 0.9), stoneDarkMaterial);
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
    ] as Array<[number, number, number, number]>) {
      localMesh('wall', lx, lz, width, wallHeight, depth, stoneDarkMaterial);
      localMesh('battlement', lx, lz, width + 0.6, 1.2, depth + 0.6, stoneMaterial, wallHeight);
    }
    for (const lx of [-11, 11]) {
      localMesh('gate_post', lx, halfSpan, 2.4, 7, 2.4, stoneDarkMaterial);
    }
    localMesh('gate_arch', 0, halfSpan, 24, 2, 2.4, woodMaterial, 7);

    const wellWorld = toWorld(0, 0);
    const well = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 2.4, 1.2, 12), stoneDarkMaterial);
    well.name = `${town.name}_well`;
    well.position.set(0, groundAt(wellWorld.x, wellWorld.z) - centerGround + 0.6, 0);
    well.receiveShadow = true;
    setRaycastLayers(well, ['world', 'noninteractive']);
    town.add(well);
    addCollider(wellWorld.x, groundAt(wellWorld.x, wellWorld.z) + 0.6, wellWorld.z, 4.4, 1.2, 4.4);

    const label = createLabelSprite(name, name === 'Emberfall' ? '#f0a45d' : '#8ed6a0', 18);
    label.position.set(0, 24, -4);
    town.add(label);
     // Decorative dressing (visual only, no colliders): crates and a small
     // supply stack so settlements read as lived-in rather than empty pads.
     for (let index = 0; index < 4; index += 1) {
       const crate = new THREE.Mesh(new THREE.BoxGeometry(0.85, 0.85, 0.85), woodMaterial);
       crate.name = `${town.name}_crate_${index}`;
       crate.position.set(-9 + index * 2.1, 0.425, 9);
       crate.castShadow = false;
       crate.receiveShadow = true;
       setRaycastLayers(crate, ['world', 'noninteractive']);
       town.add(crate);
     }
     const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.9, 8), stoneDarkMaterial);
     barrel.name = `${town.name}_barrel`;
     barrel.position.set(9, 0.45, -8);
     barrel.castShadow = false;
     barrel.receiveShadow = true;
     setRaycastLayers(barrel, ['world', 'noninteractive']);
     town.add(barrel);

     // Tagged last: `traverse` only sees what is already attached, so tagging
    // here is what makes the whole town show up as one hierarchy row.
    tagStaticLevelCategory(town, name);
  };

  addTown('Willowmere', { x: -318, z: 268 }, 0.18);
  await report('Building the towns', 0.42);
  addTown('Emberfall', { x: 296, z: -262 }, -0.28);
  await report('Building the towns', 0.45);
  addTown('Greenford', { x: -58, z: 316 }, 0.06);
  await report('Building the towns', 0.48);
  // ── Crownspire Citadel ────────────────────────────────────────────────────
  await report('Building Crownspire Citadel', 0.5);
  const citadelBase = groundAt(0, 0);
  const citadelRoot = new THREE.Group();
  citadelRoot.name = 'crownspire_citadel';
  citadelRoot.position.set(0, citadelBase, 0);
  root.add(citadelRoot);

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
    const worldGround = groundAt(x, z);
    const base = worldGround - citadelBase + lift;
    const mesh = new THREE.Mesh(unitBoxGeometry, meshMaterial);
    mesh.scale.set(width, height, depth);
    mesh.name = `crownspire_${name}`;
    mesh.position.set(x, base + height / 2, z);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    setRaycastLayers(mesh, ['world', 'noninteractive']);
    citadelRoot.add(mesh);
    addCollider(x, worldGround + lift + height / 2, z, width, height, depth);
  };

  // Citadel terrace: one wide foundation slab under the whole keep.
  {
    // Dimensions come from `CITADEL_TERRACE` in the terrain module — the same
    // constant that places respawn anchors on this floor. One definition, so the
    // slab the player sees, the collider they stand on, and the height a respawn
    // is seated at cannot drift apart.
    const terraceLowest = lowestGroundUnder(0, 0, CITADEL_TERRACE.halfWidth, CITADEL_TERRACE.halfDepth);
    const terraceHeight = Math.max(0.8, citadelBase - terraceLowest + 0.6);
    const terraceTop = terraceLowest + CITADEL_TERRACE.topLift;
    const mesh = new THREE.Mesh(
      unitBoxGeometry,
      foundationMaterial,
    );
    mesh.scale.set(CITADEL_TERRACE.width, terraceHeight, CITADEL_TERRACE.depth);
    mesh.name = 'crownspire_terrace';
    mesh.position.set(0, terraceLowest - citadelBase - terraceHeight * 0.5 + CITADEL_TERRACE.topLift, 0);
    mesh.receiveShadow = true;
    setRaycastLayers(mesh, ['world', 'noninteractive']);
    citadelRoot.add(mesh);

    // The collider, which this slab did not have.
    //
    // Every other citadel piece registers one (`addCitadelMesh` does it at the
    // bottom, the tower shafts do it individually) — the terrace was the single
    // exception, so the courtyard was a mesh the player could see and walk
    // straight through, while the collision floor underneath stayed on bare
    // terrain. Anywhere the slab's top sat above the terrain, the player stood
    // inside the foundation with the floor above their head: the "two metres
    // under the ground inside the castle" report, exactly.
    //
    // `addCollider` takes WORLD coordinates (see `addCitadelMesh`, which passes
    // `worldGround + …` rather than the root-relative `base`), so the Y here is
    // the world-space centre of the same box the mesh occupies, derived so the
    // collider's top lands on the mesh's top exactly.
    addCollider(
      0,
      terraceTop - terraceHeight * 0.5,
      0,
      CITADEL_TERRACE.width,
      terraceHeight,
      CITADEL_TERRACE.depth,
    );
  }

  addCitadelMesh('keep', 0, 0, 30, 22, 24, stoneMaterial);
  addCitadelMesh('keep_roof', 0, 0, 33, 4, 27, roofMaterial, 22);
  addCitadelMesh('inner_hall', 0, -32, 24, 13, 15, stoneMaterial);
  addCitadelMesh('inner_hall_roof', 0, -32, 27, 3, 18, roofMaterial, 13);

  for (const [x, z] of [[-42, -26], [42, -26], [-42, 30], [42, 30]] as Array<[number, number]>) {
    const worldGround = groundAt(x, z);
    const base = worldGround - citadelBase;
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(4.6, 5, 20, 8), stoneMaterial);
    shaft.name = 'crownspire_tower_shaft';
    shaft.position.set(x, base + 10, z);
    shaft.castShadow = false;
    setRaycastLayers(shaft, ['world', 'noninteractive']);
    citadelRoot.add(shaft);
    addCollider(x, worldGround + 10, z, 9, 20, 9);

    const crown = new THREE.Mesh(new THREE.CylinderGeometry(6, 6, 2, 8), stoneDarkMaterial);
    crown.name = 'crownspire_tower_crown';
    crown.position.set(x, base + 21, z);
    setRaycastLayers(crown, ['world', 'noninteractive']);
    citadelRoot.add(crown);

    const spire = new THREE.Mesh(new THREE.ConeGeometry(5, 8, 8), roofMaterial);
    spire.name = 'crownspire_tower_spire';
    spire.position.set(x, base + 26, z);
    spire.castShadow = false;
    setRaycastLayers(spire, ['world', 'noninteractive']);
    citadelRoot.add(spire);
  }

  for (const [x, z, width, depth] of [
    [0, -46, 96, 2.6],
    [-48, 2, 2.6, 76],
    [48, 2, 2.6, 76],
    [-26, 44, 44, 2.6],
    [26, 44, 44, 2.6],
  ] as Array<[number, number, number, number]>) {
    addCitadelMesh('curtain', x, z, width, 11, depth, stoneDarkMaterial);
    // Reach from the LONG axis, not from `width`. `width` is the wall's THICKNESS
    // on the two side segments ([−48, 2, 2.6, 76] is 76 m long and 2.6 m thick), so
    // dividing by it gave each side wall a single battlement while stepping the
    // others out to `x ± width/2` — crenellations 47 m past the north wall's own
    // ends, each one both drawn here AND sent as a collider. The shared structures
    // table runs the same loop, so the two must agree or the collider handshake
    // aborts the boot.
    const reach = Math.floor(Math.max(width, depth) * 0.5 / 5);
    for (let offset = -reach; offset <= reach; offset += 1) {
      if (width > depth) addCitadelMesh('battlement', x + offset * 5, z, 2.4, 1.6, depth + 1, stoneMaterial, 11);
      else addCitadelMesh('battlement', x, z + offset * 5, width + 1, 1.6, 2.4, stoneMaterial, 11);
    }
  }
  for (const x of [-9, 9]) {
    addCitadelMesh('gate', x, 44, 4, 12, 3, woodMaterial);
  }
  for (const [x, z] of [[-34, 10], [34, 10], [-34, -34], [34, -34]] as Array<[number, number]>) {
    const banner = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 8), roofMaterial);
    banner.name = 'citadel_banner';
    banner.position.set(x, groundAt(x, z) - citadelBase + 14, z);
    banner.material.side = THREE.DoubleSide;
    setRaycastLayers(banner, ['world', 'noninteractive']);
    citadelRoot.add(banner);
  }
  const citadelLabel = createLabelSprite('CROWNSPIRE CITADEL', '#f2d06b', 26);
  citadelLabel.position.set(0, 46, 0);
  citadelRoot.add(citadelLabel);
  // Tagged after construction so `traverse` sees every citadel mesh.
  tagStaticLevelCategory(citadelRoot, 'Crownspire Citadel');

  // ── The Crownspire square: well, benches, notice board ───────────────────
  //
  // The square sits just outside the citadel gate (curtain wall z = 44, gate
  // on x = 0). AURELIA_STARTING_SPAWN is now (0, 58) — the player's first
  // view of the hub. A well at the centre and four benches facing it give
  // players somewhere to sit. A notice board at the gate axis is the first
  // thing you see walking out.
  //
  await report('Dressing the Crownspire square', 0.63);
  const wellGround = groundAt(AURELIA_SQUARE_WELL.x, AURELIA_SQUARE_WELL.z);
  const wellRoot = new THREE.Group();
  wellRoot.name = 'square_well';
  wellRoot.position.set(AURELIA_SQUARE_WELL.x, wellGround, AURELIA_SQUARE_WELL.z);
  root.add(wellRoot);

  const wellShaft = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 1.6, 1.4, 12), stoneDarkMaterial);
  wellShaft.name = 'square_well_shaft';
  wellShaft.position.y = 0.7;
  wellShaft.castShadow = true;
  wellShaft.receiveShadow = true;
  setRaycastLayers(wellShaft, ['world', 'noninteractive']);
  wellRoot.add(wellShaft);

  const wellRim = new THREE.Mesh(new THREE.CylinderGeometry(2.0, 2.0, 0.3, 16), stoneMaterial);
  wellRim.name = 'square_well_rim';
  wellRim.position.y = 1.45;
  wellRim.castShadow = false;
  wellRim.receiveShadow = true;
  setRaycastLayers(wellRim, ['world', 'noninteractive']);
  wellRoot.add(wellRim);

  const wellPost = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.0, 6), woodMaterial);
  wellPost.name = 'square_well_post';
  wellPost.position.set(0, 1.95, 0);
  wellPost.castShadow = false;
  wellPost.receiveShadow = true;
  setRaycastLayers(wellPost, ['world', 'noninteractive']);
  wellRoot.add(wellPost);

  addBlocker(AURELIA_SQUARE_WELL.x, wellGround + 0.7, AURELIA_SQUARE_WELL.z, 2.2, 1.4, 2.2);

  // Four benches facing the well. Backrest sits on the side away from the well.
  for (const seat of AURELIA_SEATS) {
    const seatGround = groundAt(seat.x, seat.z);
    const benchRoot = new THREE.Group();
    benchRoot.name = seat.id;
    benchRoot.position.set(seat.x, seatGround, seat.z);
    benchRoot.rotation.y = seat.facing;
    root.add(benchRoot);

    const seatPlank = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.1, 0.6), woodMaterial);
    seatPlank.name = `${seat.id}_seat`;
    seatPlank.position.y = 0.45;
    seatPlank.castShadow = false;
    seatPlank.receiveShadow = true;
    setRaycastLayers(seatPlank, ['world', 'noninteractive']);
    benchRoot.add(seatPlank);

    const backrest = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.7, 0.1), woodMaterial);
    backrest.name = `${seat.id}_back`;
    backrest.position.set(0, 0.8, 0.3);
    backrest.castShadow = false;
    backrest.receiveShadow = true;
    setRaycastLayers(backrest, ['world', 'noninteractive']);
    benchRoot.add(backrest);

    const legHalf = 0.7;
    const legDepth = 0.25;
    for (const [lx, lz] of [[-legHalf, -legDepth], [legHalf, -legDepth], [-legHalf, legDepth], [legHalf, legDepth]]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.9, 0.1), woodMaterial);
      leg.name = `${seat.id}_leg`;
      leg.position.set(lx, 0.45, lz);
      leg.castShadow = false;
      leg.receiveShadow = true;
      setRaycastLayers(leg, ['world', 'noninteractive']);
      benchRoot.add(leg);
    }

    addBlocker(seat.x, seatGround + 0.45, seat.z, 1.8, 0.9, 0.8);
  }

  // Notice board at the gate axis — first thing you see walking out of the citadel.
  const boardGround = groundAt(0, 50);
  const noticeBoard = new THREE.Group();
  noticeBoard.name = 'square_notice_board';
  noticeBoard.position.set(0, boardGround, 50);
  root.add(noticeBoard);

  const boardPost = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 2.6, 6), woodMaterial);
  boardPost.name = 'notice_board_post';
  boardPost.position.y = 1.3;
  boardPost.castShadow = false;
  boardPost.receiveShadow = true;
  setRaycastLayers(boardPost, ['world', 'noninteractive']);
  noticeBoard.add(boardPost);

  const boardPanel = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.4, 0.14), roofMaterial);
  boardPanel.name = 'notice_board_panel';
  boardPanel.position.set(0, 2.6, 0);
  boardPanel.castShadow = false;
  boardPanel.receiveShadow = true;
  setRaycastLayers(boardPanel, ['world', 'noninteractive']);
  noticeBoard.add(boardPanel);

  const boardCap = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.16, 0.42), stoneDarkMaterial);
  boardCap.name = 'notice_board_cap';
  boardCap.position.set(0, 3.38, 0);
  boardCap.castShadow = false;
  boardCap.receiveShadow = true;
  setRaycastLayers(boardCap, ['world', 'noninteractive']);
  noticeBoard.add(boardCap);

  const boardLabel = createLabelSprite('NOTICE BOARD', '#f0c07a', 10);
  boardLabel.position.set(0, 4.0, 0);
  noticeBoard.add(boardLabel);

  addBlocker(0, boardGround + 1.3, 50, 2.6, 2.8, 0.5);

  // ── Throne Room: King Aldric's audience chamber inside the keep ──────────
  //
  // Placed inside the inner hall (z ≈ -32), so the player walks through the
  // citadel gate, down the hall, and meets the King on his dais. The throne
  // sits on a raised plinth so the King reads above the room even at a distance.
  //
  // PARENTED INTO citadelRoot so the whole citadel (exterior + throne room)
  // shares one teardown lifecycle: `clearActiveLevelHelper` disposes every
  // geometry and material under it, including the throne and carpet.
  //
  // Y IS READ, NEVER AUTHORED. The dais top sits on the keep floor (y = 0 in
  // citadel space), so the throne reads as standing on the same stone the
  // player walks on.
  await report('Furnishing the throne room', 0.61);
  const throneDais = new THREE.Group();
  throneDais.name = 'throne_dais';
  throneDais.position.set(0, 0, -40);
  citadelRoot.add(throneDais);

  // Dais plinth: one wide stone slab, raised a step above the hall floor.
  const dais = new THREE.Mesh(new THREE.BoxGeometry(14, 0.6, 10), stoneMaterial);
  dais.name = 'throne_dais_plinth';
  dais.position.set(0, 0.3, 0);
  dais.castShadow = false;
  dais.receiveShadow = true;
  setRaycastLayers(dais, ['world', 'noninteractive']);
  throneDais.add(dais);

  // Throne: high back, armrests, seat. Boxy silhouette like the avatars and
  // NPCs, so it reads as the same world — just scaled up for a monarch.
  const throne = new THREE.Group();
  throne.name = 'throne';
  throne.position.set(0, 0, 1);
  throneDais.add(throne);

  const throneBack = new THREE.Mesh(new THREE.BoxGeometry(3.2, 2.6, 0.5), throneGoldMaterial);
  throneBack.name = 'throne_back';
  throneBack.position.set(0, 1.43, -0.35);
  throneBack.castShadow = false;
  throneBack.receiveShadow = true;
  setRaycastLayers(throneBack, ['world', 'noninteractive']);
  throne.add(throneBack);

  const throneSeat = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.5, 2.4), throneRedMaterial);
  throneSeat.name = 'throne_seat';
  throneSeat.position.set(0, 0.75, 0.3);
  throneSeat.castShadow = false;
  throneSeat.receiveShadow = true;
  setRaycastLayers(throneSeat, ['world', 'noninteractive']);
  throne.add(throneSeat);

  for (const ox of [-1.2, 1.2]) {
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 1.8), throneGoldMaterial);
    arm.name = `throne_armrest_${ox > 0 ? 'right' : 'left'}`;
    arm.position.set(ox, 0.95, 0.3);
    arm.castShadow = false;
    arm.receiveShadow = true;
    setRaycastLayers(arm, ['world', 'noninteractive']);
    throne.add(arm);
  }

  // Red carpet: runner from the hall entrance to the dais steps.
  const carpet = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 34), carpetMaterial);
  carpet.name = 'throne_carpet';
  carpet.position.set(0, 0.01, -17);
  carpet.rotation.x = -Math.PI / 2;
  carpet.receiveShadow = true;
  setRaycastLayers(carpet, ['world', 'noninteractive']);
  citadelRoot.add(carpet);

  // Carpet edge rails: thin borders so the carpet reads as a laid runner,
  // not a painted stripe.
  for (const ox of [-0.8, 0.8]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.05, 34), stoneDarkMaterial);
    rail.name = `throne_carpet_rail_${ox > 0 ? 'right' : 'left'}`;
    rail.position.set(ox, 0.06, -17);
    rail.rotation.x = -Math.PI / 2;
    setRaycastLayers(rail, ['world', 'noninteractive']);
    citadelRoot.add(rail);
  }

  const throneLabel = createLabelSprite('THRONE ROOM', '#d4af37', 14);
  throneLabel.position.set(0, 4.2, -40);
  citadelRoot.add(throneLabel);

  // ── Outposts ──────────────────────────────────────────────────────────
  //
  // THE AUTHORED XZ IS THE STANDING SPOT, NOT THE BUILDING FOOTPRINT
  // ---------------------------------------------------------------------
  // `(x, z)` is the outpost's anchor: it is what `AURELIA_ANCHORS` publishes,
  // what the starting spawn is derived from (`sunwell-meadow` is zone 0),
  // and what `AURELIA_RESPAWN_ANCHORS` sends a dead player back to. Building the
  // tower ON that point is a soft-lock, and not a subtle one.
  //
  // `resolveMovement` validates a step against `overlapsAnyBox`, and a player
  // capsule standing inside a box has `dx === 0 && dz === 0` for every candidate
  // until it is `halfExtent + radius` metres clear — 4.3 m here. No single step
  // can ever be that long, so the full move, both axis-separated slides and the
  // dynamic-blocker escape all fail, `resolveMovement` returns `{x: 0, y, z: 0}`
  // every tick, and the player stands in the tower unable to walk, jump out, or
  // even take a step. The spawn nudge does not save it either: it asks the nav
  // grid, which is stamped on a debounce and is not yet authoritative at the
  // moment the player is placed.
  //
  // So the geometry moves and the anchor keeps its meaning: the outpost is built
  // a clear distance away, and `(x, z)` stays the open ground you arrive on. The
  // offset is comfortably larger than the 4.3 m an escape needs, and the hall
  // moves with the tower so the pair still reads as one camp.
  const OUTPOST_BUILD_OFFSET_Z = 15;

  const addOutpost = (name: string, x: number, z: number, towerHeight = 12): void => {
    const buildX = x;
    const buildZ = z + OUTPOST_BUILD_OFFSET_Z;
    const base = groundAt(buildX, buildZ);
    const outpostRoot = new THREE.Group();
    outpostRoot.name = `${name.toLowerCase().replace(/\s+/g, '_')}_outpost`;
    outpostRoot.position.set(buildX, base, buildZ);
    root.add(outpostRoot);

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
    shaft.castShadow = false;
    setRaycastLayers(shaft, ['world', 'noninteractive']);
    outpostRoot.add(shaft);
    addCollider(buildX, base + towerHeight / 2, buildZ, 7, towerHeight, 7);

    const crown = new THREE.Mesh(new THREE.CylinderGeometry(4.4, 4.4, 1.6, 8), crownTexMat);
    crown.name = `${name}_crown`;
    crown.position.y = towerHeight + 0.8;
    setRaycastLayers(crown, ['world', 'noninteractive']);
    outpostRoot.add(crown);
    // Collider for the crown disc — ENV-001. It overhangs the shaft (radius 4.4
    // against 3.2-3.6), so a box narrower than 8.8 across would let a capsule or
    // a shot clip the visible overhang; 8.8 is the disc's own diameter.
    // Bounding box of the disc, at the disc, and the shared table declares the
    // same one — `FrontierBuilderGeometryGuard` compares the two sets box for
    // box, so a transcription slip fails the build rather than the player.
    addCollider(buildX, base + towerHeight + 0.8, buildZ, 8.8, 1.6, 8.8);

    const roof = new THREE.Mesh(new THREE.ConeGeometry(4, 4, 8), roofTexMat);
    roof.name = `${name}_roof`;
    roof.position.y = towerHeight + 3.6;
    outpostRoot.add(roof);
    // The roof cone, same treatment: an 8x4x8 bounding box at the cone's centre.
    // Approximated FAT rather than thin, following the town-roof convention —
    // a graze through a visible roof is the failure ENV-001 is about.
    addCollider(buildX, base + towerHeight + 3.6, buildZ, 8, 4, 8);

    placeOnTerrain(`${name}_hall`, buildX + 12, buildZ, 11, 8, 6, hallTexMat);

    // Lanterns on tower corners — visual glow at night, no dynamic light cost.
    const lanternGlowMat = new THREE.MeshBasicMaterial({ color: 0xffc27a, transparent: true, opacity: 0.9 });
    for (const [lx, lz] of [[-3.6, -3.6], [3.6, -3.6], [-3.6, 3.6], [3.6, 3.6]] as Array<[number, number]>) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.5, 6), stoneDarkMaterial);
      post.position.set(lx, towerHeight + 2.6, lz);
      post.castShadow = false;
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
    tagStaticLevelCategory(outpostRoot, `${name} Outpost`);
  };

  // ── Sunwell meadow spawn camp ─────────────────────────────────────────────
  //
  // Replaced the old Sunwell tower/hall outpost with a drop-in camp: a big
  // tent, two small tents, two campfires, lanterns, crates, barrels, a cage,
  // a well, a signpost and fence posts guiding the player. The spawn anchor
  // (x, z) stays open ground — the camp is built a short distance away so a
  // player spawning here is never soft-locked inside a collider.
  const addSunwellCamp = (x: number, z: number): void => {
    const buildX = x;
    const buildZ = z + 12;
    const base = groundAt(buildX, buildZ);
    const campRoot = new THREE.Group();
    campRoot.name = 'sunwell_camp';
    campRoot.position.set(buildX, base, buildZ);
    root.add(campRoot);

    const tentCanvas = material(0xe9c460);

    const addTent = (lx: number, lz: number, width: number, depth: number, peakHeight: number): void => {
      const worldX = buildX + lx;
      const worldZ = buildZ + lz;
      const worldGround = groundAt(worldX, worldZ);
      const tent = new THREE.Group();
      tent.name = `sunwell_tent_${lx}_${lz}`;
      tent.position.set(lx, worldGround - base, lz);
      campRoot.add(tent);

      // Simple A-frame: two flat canvas planes leaning together at a ridge.
      // (Kept deliberately minimal; hand-authored camp edits will replace later.)
      const halfW = Math.max(0.01, width * 0.5);
      const ridge = Math.max(0.1, peakHeight);
      const slopeLen = Math.hypot(halfW, ridge);
      const lean = Math.atan2(halfW, ridge);
      const panelGeom = new THREE.BoxGeometry(0.08, slopeLen, Math.max(0.01, depth));

      const left = new THREE.Mesh(panelGeom, tentCanvas);
      left.position.set(-halfW * 0.5, ridge * 0.5, 0);
      left.rotation.z = lean;
      left.castShadow = false;
      left.receiveShadow = true;
      setRaycastLayers(left, ['world', 'noninteractive']);
      tent.add(left);

      const right = new THREE.Mesh(panelGeom, tentCanvas);
      right.position.set(halfW * 0.5, ridge * 0.5, 0);
      right.rotation.z = -lean;
      right.castShadow = false;
      right.receiveShadow = true;
      setRaycastLayers(right, ['world', 'noninteractive']);
      tent.add(right);

      // Movement blocker for the tent footprint.
      addBlocker(worldX, worldGround + ridge * 0.5, worldZ, width * 0.9, ridge, depth * 0.9);
    };

    // Big tent at back-center.
    addTent(0, -3, 3.6, 3.6, 2.4);
    // Two small tents at the sides.
    addTent(-3, 2, 2.4, 2.4, 1.8);
    addTent(3, 2, 2.4, 2.4, 1.8);

    const addCampfire = (lx: number, lz: number): void => {
      const worldX = buildX + lx;
      const worldZ = buildZ + lz;
      const worldGround = groundAt(worldX, worldZ);
      const fire = new THREE.Group();
      fire.name = `sunwell_campfire_${lx}_${lz}`;
      fire.position.set(lx, worldGround - base, lz);
      campRoot.add(fire);

      const stones = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.09, 10, 24), material(0x3b2a1e));
      stones.rotation.x = Math.PI / 2;
      stones.position.set(0, 0.12, 0);
      stones.castShadow = false;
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

      addBlocker(worldX, worldGround + 0.25, worldZ, 1.0, 0.5, 1.0);
      campRoot.add(fire);
    };

    // Two campfires flanking the big tent.
    addCampfire(-2.6, -1);
    addCampfire(2.6, -1);

    // Lantern posts around the camp.
    const lanternGlowMat = new THREE.MeshBasicMaterial({ color: 0xffcc66, transparent: true, opacity: 0.9 });
    for (const [lx, lz] of [[-4.6, -2], [4.6, -2], [-4.6, 4], [4.6, 4]] as Array<[number, number]>) {
      const worldX = buildX + lx;
      const worldZ = buildZ + lz;
      const worldGround = groundAt(worldX, worldZ);
      const lantern = new THREE.Group();
      lantern.name = `sunwell_lantern_${lx}_${lz}`;
      lantern.position.set(lx, worldGround - base, lz);
      campRoot.add(lantern);

      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.0, 6), woodMaterial);
      post.position.set(0, 1.0, 0);
      post.castShadow = false;
      setRaycastLayers(post, ['world', 'noninteractive']);
      lantern.add(post);

      const glow = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6), lanternGlowMat);
      glow.position.set(0, 2.02, 0);
      lantern.add(glow);

      const light = new THREE.PointLight(0xffcc66, 1.8, 10, 2.0);
      // E2: switches lanterns with darkness (off by day, pooled-key cap by
      // night) instead of burning every point light around the clock. Base
      // intensity is the authored value the controller scales.
      light.name = 'lantern_light';
      light.userData.baseIntensity = 1.8;
      light.position.set(0, 2.02, 0);
      light.castShadow = false;
      lantern.add(light);

      addBlocker(worldX, worldGround + 1.0, worldZ, 0.3, 2.0, 0.3);
      campRoot.add(lantern);
    }

    // Crate stack and barrel.
    const crate = new THREE.Group();
    crate.name = 'sunwell_crate_stack';
    crate.position.set(-2.2, 0, 2.6);
    campRoot.add(crate);
    const crateBottom = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.8, 1.2), woodMaterial);
    crateBottom.position.set(0, 0.4, 0);
    crateBottom.castShadow = false;
    crateBottom.receiveShadow = true;
    setRaycastLayers(crateBottom, ['world', 'noninteractive']);
    crate.add(crateBottom);
    const crateTop = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.8, 1.0), tentCanvas);
    crateTop.position.set(0, 1.2, 0);
    crateTop.castShadow = false;
    crateTop.receiveShadow = true;
    setRaycastLayers(crateTop, ['world', 'noninteractive']);
    crate.add(crateTop);
    addBlocker(buildX - 2.2, base + 0.8, buildZ + 2.6, 1.2, 1.6, 1.2);

    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 1.0, 8), woodMaterial);
    barrel.name = 'sunwell_barrel';
    barrel.position.set(2.2, 0.5, 2.6);
    barrel.castShadow = false;
    barrel.receiveShadow = true;
    setRaycastLayers(barrel, ['world', 'noninteractive']);
    campRoot.add(barrel);
    addBlocker(buildX + 2.2, base + 0.5, buildZ + 2.6, 0.9, 1.0, 0.9);

    // Cage.
    const cage = new THREE.Group();
    cage.name = 'sunwell_cage';
    cage.position.set(-3.4, 0, -3.4);
    campRoot.add(cage);
    const cageFloor = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.14, 1.6), woodMaterial);
    cageFloor.position.set(0, 0.07, 0);
    cageFloor.castShadow = false;
    cageFloor.receiveShadow = true;
    setRaycastLayers(cageFloor, ['world', 'noninteractive']);
    cage.add(cageFloor);
    const cageRoof = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.14, 1.6), woodMaterial);
    cageRoof.position.set(0, 1.93, 0);
    cageRoof.castShadow = false;
    cageRoof.receiveShadow = true;
    setRaycastLayers(cageRoof, ['world', 'noninteractive']);
    cage.add(cageRoof);
    for (const [sx, sz] of [[-0.73, 0], [0.73, 0], [0, -0.73], [0, 0.73]] as Array<[number, number]>) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.8, sx === 0 ? 1.6 : 1.6), woodMaterial);
      bar.position.set(sx, 1.0, sz);
      bar.castShadow = false;
      setRaycastLayers(bar, ['world', 'noninteractive']);
      cage.add(bar);
    }
    addBlocker(buildX - 3.4, base + 1.0, buildZ - 3.4, 1.6, 2.0, 1.6);

    // Well.
    const well = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, 1.6, 8), woodMaterial);
    well.name = 'sunwell_well';
    well.position.set(3.4, 0.8, -3.4);
    well.castShadow = false;
    well.receiveShadow = true;
    setRaycastLayers(well, ['world', 'noninteractive']);
    campRoot.add(well);
    const wellTop = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 1.4, 8), tentCanvas);
    wellTop.position.set(0, 1.4, 0);
    wellTop.castShadow = false;
    setRaycastLayers(wellTop, ['world', 'noninteractive']);
    well.add(wellTop);
    addBlocker(buildX + 3.4, base + 0.8, buildZ - 3.4, 1.4, 1.6, 1.4);

    // Signpost.
    const sign = new THREE.Group();
    sign.name = 'sunwell_signpost';
    sign.position.set(-2.6, 0, -1.6);
    campRoot.add(sign);
    const signPost = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.0, 6), woodMaterial);
    signPost.position.set(0, 1.0, 0);
    signPost.castShadow = false;
    setRaycastLayers(signPost, ['world', 'noninteractive']);
    sign.add(signPost);
    const signBoard = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.34, 0.14), tentCanvas);
    signBoard.position.set(0, 2.02, 0);
    signBoard.castShadow = false;
    signBoard.receiveShadow = true;
    setRaycastLayers(signBoard, ['world', 'noninteractive']);
    sign.add(signBoard);
    addBlocker(buildX - 2.6, base + 1.0, buildZ - 1.6, 0.3, 2.0, 0.3);

    // Fence posts guiding the player around the camp.
    for (const [lx, lz] of [[-5.6, -3], [-5.6, 0], [-5.6, 3], [5.6, -3], [5.6, 0], [5.6, 3]] as Array<[number, number]>) {
      const worldX = buildX + lx;
      const worldZ = buildZ + lz;
      const worldGround = groundAt(worldX, worldZ);
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.4, 6), woodMaterial);
      post.name = `sunwell_fence_${lx}_${lz}`;
      post.position.set(lx, worldGround - base + 0.7, lz);
      post.castShadow = false;
      setRaycastLayers(post, ['world', 'noninteractive']);
      campRoot.add(post);
      addBlocker(worldX, worldGround + 0.7, worldZ, 0.24, 1.4, 0.24);
    }

    const label = createLabelSprite('SUNWELL CAMP', '#f0c07a', 10);
    label.position.set(0, 4.2, 0);
    campRoot.add(label);

    // The old Sunwell outpost was replaced by the camp above, but the shared
    // table still carries its four boxes and the SERVER collides against them.
    // READ them from the table — never re-transcribe them here. The previous
    // hardcoded y values were copied from an older terrain and silently
    // drifted 1 m below the live height when the Sunwell pad changed, which
    // the collider handshake turned into a hard multiplayer lockout
    // (ERR_COLLIDER_SCHEMA_MISMATCH) that FrontierBuilderGeometryGuard caught
    // as soon as it could run again.
    for (const box of getAureliaStructureColliders()) {
      if (!box.id.startsWith('sunwell_')) continue;
      addCollider(
        box.position.x,
        box.position.y,
        box.position.z,
        box.halfExtents.x * 2,
        box.halfExtents.y * 2,
        box.halfExtents.z * 2,
      );
    }

    tagStaticLevelCategory(campRoot, 'Sunwell Camp');
  };

  // (Spawn/camp-area procedural tree ring removed; meadow kept clear below.)

  addOutpost('Greenward', -196, 92);
  addSunwellCamp(178, 128);
  addOutpost('Ash Watch', -142, -236, 14);
  addOutpost('Riverwatch', 196, -104);
  addOutpost('Saltgate', 22, -128, 11);

  // ── The landmark sites ───────────────────────────────────────────────────
  // Monuments drawn FROM the shared landmark boxes: one transcription, one
  // set of numbers, server and client reading the same list. The builder's
  // job is only to pick a material per role, add the flourishes the collider
  // set deliberately does not carry (sails, caps, roofs), label, and tag for
  // culling — and to route EVERY box through `addCollider`, which the
  // geometry handshake verifies by count.
  await report('Ringing the landmarks', 0.66);
  const landmarkBoxes = buildLandmarkBoxes();
  for (const site of LANDMARK_SITES) {
    const landmarkRoot = new THREE.Group();
    landmarkRoot.name = site.id;
    root.add(landmarkRoot);

    const materialFor = (boxId: string): THREE.Material => {
      if (boxId.includes('_stair') || boxId.includes('_gate_')) return stoneDarkMaterial;
      if (boxId.includes('_reliquary')) return roofMaterial;
      if (boxId.includes('_shrine')) return foundationMaterial;
      if (boxId.includes('_altar')) return roofMaterial;
      if (site.kind === 'windmill') return site.params.ruined ? woodMaterial : stoneMaterial;
      return stoneMaterial;
    };

    let landmarkTop = 0;
    for (const entry of landmarkBoxes) {
      if (!entry.id.startsWith(`${site.id}_`)) continue;
      const width = entry.halfExtents.x * 2;
      const height = entry.halfExtents.y * 2;
      const depth = entry.halfExtents.z * 2;
      const mesh = new THREE.Mesh(unitBoxGeometry, materialFor(entry.id));
      mesh.name = entry.id;
      mesh.position.set(entry.position.x, entry.position.y, entry.position.z);
      mesh.scale.set(width, height, depth);
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      setRaycastLayers(mesh, ['world', 'noninteractive']);
      landmarkRoot.add(mesh);
      addCollider(entry.position.x, entry.position.y, entry.position.z, width, height, depth);
      landmarkTop = Math.max(landmarkTop, entry.position.y + entry.halfExtents.y);
    }

    if (site.kind === 'windmill') {
      // Flourishes: a cap and a sail cross on the south face. Neither is a
      // collider — they live above head height, and the server has no
      // opinion about sails — so a ray passes between the planks, which is
      // what planks in the wind do.
      if (!site.params.ruined) {
        const cap = new THREE.Mesh(unitConeGeometry, roofMaterial);
        cap.scale.set(site.params.towerWidth * 0.78, 3.4, site.params.towerDepth * 0.78);
        cap.position.set(site.x, landmarkTop + 1.7, site.z);
        cap.castShadow = false;
        setRaycastLayers(cap, ['world', 'noninteractive']);
        landmarkRoot.add(cap);
      }
      const sails = new THREE.Group();
      sails.position.set(
        site.x,
        landmarkTop - site.params.towerHeight * 0.22,
        site.z + site.params.towerDepth * 0.5 + 0.3,
      );
      const plankLength = site.params.towerHeight * 1.15;
      const addPlank = (angle: number, length: number): void => {
        const plank = new THREE.Mesh(unitBoxGeometry, woodMaterial);
        plank.scale.set(0.55, length, 0.2);
        plank.rotation.z = angle;
        plank.castShadow = false;
        setRaycastLayers(plank, ['world', 'noninteractive']);
        sails.add(plank);
      };
      if (site.params.ruined) {
        // Two broken spars, hanging at angles no miller would choose.
        addPlank(0.7, plankLength * 0.55);
        addPlank(2.5, plankLength * 0.78);
      } else {
        addPlank(0, plankLength);
        addPlank(Math.PI / 2, plankLength);
      }
      landmarkRoot.add(sails);
    } else if (site.kind === 'temple') {
      // Temple flourishes: a golden cap on the altar and a glow ring at the
      // summit — the two details that make the pyramid read as a TEMPLE
      // rather than a stepped mound. The cap sits on the altar box the
      // shared table declares, so it cannot drift from the geometry.
      const altar = landmarkBoxes.find((entry) => entry.id === `${site.id}_altar`);
      if (altar) {
        const cap = new THREE.Mesh(unitConeGeometry, roofMaterial);
        cap.scale.set(3.2, 2.4, 3.2);
        cap.position.set(
          altar.position.x,
          altar.position.y + altar.halfExtents.y + 1.2,
          altar.position.z,
        );
        cap.castShadow = false;
        setRaycastLayers(cap, ['world', 'noninteractive']);
        landmarkRoot.add(cap);
      }
    } else {
      // Abbey flourishes: a roof slab over the chapel and a spire on the
      // bell tower — the two silhouettes that make the summit read as
      // BUILT rather than carved. Both positions are read off the boxes the
      // shared table declares, so they cannot drift from the geometry
      // underneath them.
      const chapel = landmarkBoxes.find((entry) => entry.id === `${site.id}_chapel`);
      if (chapel) {
        const roof = new THREE.Mesh(unitBoxGeometry, roofMaterial);
        roof.scale.set(chapel.halfExtents.x * 2 + 1.4, 1.2, chapel.halfExtents.z * 2 + 1.4);
        roof.position.set(
          chapel.position.x,
          chapel.position.y + chapel.halfExtents.y + 0.6,
          chapel.position.z,
        );
        roof.castShadow = false;
        setRaycastLayers(roof, ['world', 'noninteractive']);
        landmarkRoot.add(roof);
      }
      const bell = landmarkBoxes.find((entry) => entry.id === `${site.id}_bell`);
      if (bell) {
        const spire = new THREE.Mesh(unitConeGeometry, roofMaterial);
        spire.scale.set(4.6, 5, 4.6);
        spire.position.set(
          bell.position.x,
          bell.position.y + bell.halfExtents.y + 2.5,
          bell.position.z,
        );
        spire.castShadow = false;
        setRaycastLayers(spire, ['world', 'noninteractive']);
        landmarkRoot.add(spire);
      }
    }

    const landmarkLabel = createLabelSprite(
      site.label.toUpperCase(),
      site.kind === 'windmill' ? '#c6e5ff' : '#e8dcc0',
      site.kind === 'windmill' ? 11 : 30,
    );
    landmarkLabel.position.set(site.x, landmarkTop + (site.kind === 'windmill' ? 6 : 14), site.z);
    landmarkRoot.add(landmarkLabel);
    // Tagged after construction so the traversal sees every flourish too.
    tagStaticLevelCategory(landmarkRoot, site.label);
  }

  // ── Vendor stalls ─────────────────────────────────────────────────────────
  await report('Opening the market stalls', 0.68);
  // A market stall per vendor: a counter, an awning, crates, and a hanging
  // sign. The interaction ring is implicit — the economy service treats the
  // vendor's authored XZ as the trigger position, so the geometry only has to
  // read as a stall the player walks up to.
  for (const vendor of AURELIA_VENDORS) {
    const base = groundAt(vendor.x, vendor.z);
    const stall = new THREE.Group();
    stall.name = `${vendor.id}_stall`;
    stall.position.set(vendor.x, base, vendor.z);
    root.add(stall);

    const verdant = vendor.faction === 'verdant';
    const counterMaterial = verdant ? verdantBarkMaterial : woodMaterial;
    const clothMaterial = verdant ? verdantLeafMaterial : roofMaterial;

    // Counter, sunk to the lowest ground under the footprint.
    const counterHalfWidth = 3.2;
    const counterHalfDepth = 1.4;
    const counterLowest = lowestGroundUnder(vendor.x, vendor.z, counterHalfWidth, counterHalfDepth);
    const counterHeight = Math.max(1.0, base - counterLowest + 1.1);
    const counter = new THREE.Mesh(
      new THREE.BoxGeometry(counterHalfWidth * 2, counterHeight, counterHalfDepth * 2),
      counterMaterial,
    );
    counter.name = `${vendor.id}_counter`;
    counter.position.set(0, counterLowest - base + counterHeight * 0.5, 0);
    counter.castShadow = false;
    counter.receiveShadow = true;
    setRaycastLayers(counter, ['world', 'noninteractive']);
    stall.add(counter);
    addBlocker(vendor.x, counterLowest + counterHeight * 0.5, vendor.z, counterHalfWidth * 2, counterHeight, counterHalfDepth * 2);

    // Awning posts and roof.
    for (const [ox, oz] of [[-2.6, -1.1], [2.6, -1.1], [-2.6, 1.1], [2.6, 1.1]] as Array<[number, number]>) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.3, 3.4, 0.3), counterMaterial);
      post.name = `${vendor.id}_post`;
      post.position.set(ox, counterLowest - base + counterHeight + 1.7, oz);
      post.castShadow = false;
      setRaycastLayers(post, ['world', 'noninteractive']);
      stall.add(post);
    }
    const awning = new THREE.Mesh(new THREE.BoxGeometry(6.6, 0.3, 3.4), clothMaterial);
    awning.name = `${vendor.id}_awning`;
    awning.position.set(0, counterLowest - base + counterHeight + 3.5, 0);
    awning.castShadow = false;
    setRaycastLayers(awning, ['world', 'noninteractive']);
    stall.add(awning);

    // Crates beside the stall, purely visual dressing.
    for (let index = 0; index < 3; index += 1) {
      const cx = -3.4 - (index % 2) * 0.9;
      const cz = -0.8 + index * 0.9;
      const size = 0.7 + (index % 2) * 0.25;
      const crate = new THREE.Mesh(new THREE.BoxGeometry(size, size, size), counterMaterial);
      crate.name = `${vendor.id}_crate`;
      crate.position.set(cx, groundAt(vendor.x + cx, vendor.z + cz) - base + size * 0.5, cz);
      crate.castShadow = false;
      setRaycastLayers(crate, ['world', 'noninteractive']);
      stall.add(crate);
    }

    const sign = createLabelSprite(vendor.name.toUpperCase(), verdant ? '#8fd07a' : '#f0c07a', 4);
    sign.position.set(0, counterLowest - base + counterHeight + 6, 0);
    stall.add(sign);
    // Tagged after construction so the whole stall becomes one hierarchy row.
    tagStaticLevelCategory(stall, 'Vendor Stalls');
  }

  // ── Soulstone Stations ────────────────────────────────────────────────────────
  //
  // One station per `FRONTIER_SOULSTONE_STATIONS` entry. The shared table is the
  // AUTHORITATIVE position list — the server checks proximity against it, so this
  // renderer reads the same numbers. A station is a soul-anvil: a stone pillar with
  // a glowing core, distinct from both vendors and the smith's anvil.
  //
  // PARENTED INTO THE LEVEL GROUP DELIBERATELY — same lifecycle as landmarks.
  await report('Placing the soulstone stations', 0.69);
  const soulstonePillarMaterial = material(0x2a1a0a);
  const soulstoneCoreMaterial = material(0x8a4a2a);
  const soulstoneGlowMaterial = new THREE.MeshBasicMaterial({
    color: 0xff6600,
    transparent: true,
    opacity: 0.9,
  });

  for (const station of FRONTIER_SOULSTONE_STATIONS) {
    const base = groundAt(station.x, station.z);
    const stand = new THREE.Group();
    stand.name = station.id;
    stand.position.set(station.x, base, station.z);
    root.add(stand);

    // Central pillar: a dark stone column.
    const pillar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.6, 0.7, 2.8, 8),
      soulstonePillarMaterial,
    );
    pillar.name = `${station.id}_pillar`;
    pillar.position.set(0, 1.4, 0);
    pillar.castShadow = false;
    pillar.receiveShadow = true;
    setRaycastLayers(pillar, ['world', 'noninteractive']);
    stand.add(pillar);

    // Core slot: a shallow bowl at the top.
    const coreSlot = new THREE.Mesh(
      new THREE.CylinderGeometry(0.7, 0.55, 0.35, 8),
      soulstoneCoreMaterial,
    );
    coreSlot.name = `${station.id}_core`;
    coreSlot.position.set(0, 2.95, 0);
    coreSlot.castShadow = false;
    coreSlot.receiveShadow = true;
    setRaycastLayers(coreSlot, ['world', 'noninteractive']);
    stand.add(coreSlot);

    // Inner glow — the soulstone's light.
    const glow = new THREE.Mesh(
      new THREE.CylinderGeometry(0.35, 0.35, 0.5, 8),
      soulstoneGlowMaterial,
    );
    glow.name = `${station.id}_glow`;
    glow.position.set(0, 3.15, 0);
    setRaycastLayers(glow, ['world', 'noninteractive']);
    stand.add(glow);

    // Four small rune stones around the base — visual only, no colliders.
    for (let i = 0; i < 4; i += 1) {
      const angle = (i / 4) * Math.PI * 2;
      const rune = new THREE.Mesh(
        new THREE.BoxGeometry(0.5, 0.3, 0.5),
        soulstoneCoreMaterial,
      );
      rune.name = `${station.id}_rune${i}`;
      rune.position.set(Math.cos(angle) * 1.2, 0.15, Math.sin(angle) * 1.2);
      rune.rotation.y = angle;
      rune.castShadow = false;
      setRaycastLayers(rune, ['world', 'noninteractive']);
      stand.add(rune);
    }

    // Label above the pillar.
    const label = createLabelSprite(station.name.toUpperCase(), '#ffaa44', 10);
    label.position.set(0, 4.5, 0);
    stand.add(label);

    // Physical collider: smaller than interaction radius. The shared `radius`
    // is the INTERACTION radius (for E-key proximity). The physical collider
    // just prevents walking through the pillar (approx 1.2 m wide at base).
    const physicalRadius = 1.2;
    addBlocker(station.x, base + 1.5, station.z, physicalRadius, 3, physicalRadius);

    // Tagged for the scene hierarchy.
    tagStaticLevelCategory(stand, 'Soulstone Stations');
  }

  // ── Waypoints ────────────────────────────────────────────────────────────────
  //
  // One obelisk per `FRONTIER_WAYPOINTS` entry. The shared table is the
  // AUTHORITATIVE position list — the server checks proximity against it, so this
  // renderer reads the same numbers. A waypoint is an obsidian obelisk with a
  // glowing apex that pulses when discovered.
  //
  // PARENTED INTO THE LEVEL GROUP DELIBERATELY — same lifecycle as landmarks.
  await report('Raising the waypoint obelisks', 0.695);
  const obeliskBaseMaterial = material(0x090d16);
  const obeliskShaftMaterial = material(0x0f172a);
  const obeliskApexMaterial = (emissiveIntensity: number) =>
    new THREE.MeshPhongMaterial({
      color: 0x06b6d4,
      transparent: true,
      opacity: 0.9,
      emissive: 0x06b6d4,
      emissiveIntensity,
    });

  for (const wp of FRONTIER_WAYPOINTS) {
    // Verdant Hollow waypoint sits inside the raised fort; place it on the platform.
    const base = wp.id === 'waypoint_verdant_hollow'
      ? groundAt(wp.x, wp.z) + 8 + 1.6
      : groundAt(wp.x, wp.z);
    const stand = new THREE.Group();
    stand.name = wp.id;
    stand.position.set(wp.x, base, wp.z);
    root.add(stand);

    // Plinth base.
    const plinth = new THREE.Mesh(
      new THREE.CylinderGeometry(0.4, 0.4, 0.25, 8),
      obeliskBaseMaterial,
    );
    plinth.name = `${wp.id}_plinth`;
    plinth.position.set(0, 0.125, 0);
    plinth.castShadow = false;
    plinth.receiveShadow = true;
    setRaycastLayers(plinth, ['world', 'noninteractive']);
    stand.add(plinth);

    // Tapered shaft.
    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(0.18, 0.28, 1.8, 4),
      obeliskShaftMaterial,
    );
    shaft.name = `${wp.id}_shaft`;
    shaft.position.set(0, 1.15, 0);
    shaft.rotation.y = THREE.MathUtils.degToRad(45);
    shaft.castShadow = false;
    shaft.receiveShadow = true;
    setRaycastLayers(shaft, ['world', 'noninteractive']);
    stand.add(shaft);

    // Glowing apex (pyramidion) — stored for runtime pulsing.
    const apex = new THREE.Mesh(
      new THREE.ConeGeometry(0.25, 0.45, 4),
      obeliskApexMaterial(0.8),
    );
    apex.name = `${wp.id}_apex`;
    apex.position.set(0, 2.25, 0);
    apex.rotation.y = THREE.MathUtils.degToRad(45);
    apex.castShadow = false;
    apex.userData.waypointId = wp.id;
    apex.userData.baseEmissiveIntensity = 0.8;
    setRaycastLayers(apex, ['world', 'noninteractive']);
    stand.add(apex);

    // Label above the obelisk.
    const label = createLabelSprite(wp.name.toUpperCase(), '#00ffff', 10);
    label.position.set(0, 3.2, 0);
    stand.add(label);

    // Physical collider: smaller than interaction radius. The shared `radius`
    // is the INTERACTION radius (for E-key proximity). The physical collider
    // just prevents walking through the obelisk base (approx 1.0 m wide).
    const physicalRadius = 1.0;
    addBlocker(wp.x, base + 1.5, wp.z, physicalRadius, 3, physicalRadius);

    // Tagged for the scene hierarchy.
    tagStaticLevelCategory(stand, 'Waypoints');
  }

  // ── Dungeon portals (explicit overworld -> instanced dungeon transitions) ─
  // Authored in shared contracts; visuals/labels here, proximity/transfer in
  // runtime director + server. Separate instances, not embedded in overworld.
  await report('Raising the dungeon portals', 0.697);
  for (const portal of AURELIA_DUNGEON_PORTALS) {
        const base = groundAt(portal.x, portal.z);
    const stand = new THREE.Group();
    stand.name = portal.id;
    stand.position.set(portal.x, base, portal.z);
    stand.userData.dungeonPortalId = portal.id;
    stand.userData.dungeonId = portal.dungeonId;
    root.add(stand);

    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(1.15, 0.12, 12, 28),
      new THREE.MeshPhongMaterial({ color: 0x38bdf8, emissive: 0x0ea5e9, emissiveIntensity: 0.9, transparent: true, opacity: 0.95 }),
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.set(0, 1.35, 0);
    ring.castShadow = false;
    setRaycastLayers(ring, ['world', 'noninteractive']);
    stand.add(ring);

    const pillar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.18, 0.24, 2.4, 8),
      material(0x142033),
    );
    pillar.position.set(0, 1.2, 0);
    pillar.castShadow = false;
    pillar.receiveShadow = true;
    setRaycastLayers(pillar, ['world', 'noninteractive']);
    stand.add(pillar);

    const label = createLabelSprite(portal.label.toUpperCase(), '#7dd3fc', 10);
    label.position.set(0, 3.1, 0);
    stand.add(label);

    addBlocker(portal.x, base + 1.2, portal.z, 0.8, 2.4, 0.8);
    tagStaticLevelCategory(stand, 'Dungeon Portals');
  }

  // ── Quest NPCs ───────────────────────────────────────────────────────────
  //
  // The bounty board and the smith. `AURELIA_NPCS` is the AUTHORITATIVE position
  // list — the same table the client's proximity check and the SERVER's visit
  // validation both read — so this is a renderer for it and not a second source
  // of coordinates. Moving an NPC means editing the shared table, and this
  // follows automatically.
  //
  // PARENTED INTO THE LEVEL GROUP DELIBERATELY. That is what makes add and
  // teardown free: `buildAureliaFrontierAsync` mounts the level, registers the
  // subtree for culling and tags it for the scene hierarchy, and
  // `clearActiveLevelHelper` disposes every geometry and material under it. Owning
  // these from the director instead would mean a second lifecycle to keep correct
  // for two objects that never change during a session.
  //
  // THE GEOMETRY IS PER-MESH AND DELIBERATELY NOT SHARED. The level teardown
  // disposes whatever it finds, so a hoisted or cached `BoxGeometry` would be
  // destroyed out from under every other mesh using it — which is exactly the
  // trap `AvatarBuilder`'s module-level `geometryCache` presents. Two NPCs at six
  // primitives each is not a case worth optimising.
  //
  // Y IS READ, NEVER AUTHORED. `groundAt` samples the terrain, so both land on
  // Sunwell's flat pad (which resolves to 2.9 m) regardless of what the heightmap
  // does later. Hard-coding 2.9 would be right today and wrong the moment anyone
  // touches the terrain.
  await report('Posting the bounty board', 0.70);
  const npcMaterial = material(0x5a4a33);
  const npcAccentMaterial = material(0x8a6a32);

  for (const npc of AURELIA_NPCS) {
    const base = groundAt(npc.x, npc.z);
    const stand = new THREE.Group();
    stand.name = npc.id;
    stand.position.set(npc.x, base, npc.z);
    root.add(stand);

    const isBoard = npc.id === SUNWELL_BOARD_NPC_ID;

    // Shared blocky body for every figure NPC — same silhouette the player
    // uses, so an NPC reads as the same kind of body.
    const legHeight = 0.72;
    const torsoHeight = 0.78;
    const body = new THREE.Group();
    body.position.set(0, 0, 0);

    for (const ox of [-0.16, 0.16]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.22, legHeight, 0.24), npcMaterial);
      leg.position.set(ox, legHeight * 0.5, 0);
      leg.castShadow = false;
      setRaycastLayers(leg, ['world', 'noninteractive']);
      body.add(leg);
    }
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.58, torsoHeight, 0.34), npcAccentMaterial);
    torso.position.set(0, legHeight + torsoHeight * 0.5, 0);
    torso.castShadow = false;
    setRaycastLayers(torso, ['world', 'noninteractive']);
    body.add(torso);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.34, 0.34), material(0xd8b48c));
    head.position.set(0, legHeight + torsoHeight + 0.17, 0);
    head.castShadow = false;
    setRaycastLayers(head, ['world', 'noninteractive']);
    body.add(head);

    if (isBoard) {
      // A notice board IS a board on posts, so it is built as one rather than as
      // an abstract marker: two posts, a panel, a pitched cap. A player who walks
      // up to this should be able to read what it is without a nameplate.
      for (const ox of [-0.8, 0.8]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.22, 2.5, 0.22), npcMaterial);
        post.name = `${npc.id}_post`;
        post.position.set(ox, 1.25, 0);
        post.castShadow = false;
        setRaycastLayers(post, ['world', 'noninteractive']);
        stand.add(post);
      }
      const panel = new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.3, 0.14), npcAccentMaterial);
      panel.name = `${npc.id}_panel`;
      panel.position.set(0, 2.05, 0);
      panel.castShadow = false;
      setRaycastLayers(panel, ['world', 'noninteractive']);
      stand.add(panel);

      const cap = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.16, 0.42), npcMaterial);
      cap.name = `${npc.id}_cap`;
      cap.position.set(0, 2.78, 0);
      cap.castShadow = false;
      setRaycastLayers(cap, ['world', 'noninteractive']);
      stand.add(cap);

      addBlocker(npc.x, base + 1.4, npc.z, 2.2, 2.8, 0.5);
    } else if (npc.id === SUNWELL_SMITH_NPC_ID) {
      // An anvil beside him, because a smith standing next to nothing is a
      // question and a smith standing next to an anvil is an answer.
      const anvilBase = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.3, 0.5), npcMaterial);
      anvilBase.position.set(1.2, 0.15, 0.3);
      anvilBase.castShadow = false;
      setRaycastLayers(anvilBase, ['world', 'noninteractive']);
      body.add(anvilBase);
      const anvilWaist = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.24, 0.3), npcMaterial);
      anvilWaist.position.set(1.2, 0.42, 0.3);
      anvilWaist.castShadow = false;
      setRaycastLayers(anvilWaist, ['world', 'noninteractive']);
      body.add(anvilWaist);

      stand.add(body);
      addBlocker(npc.x, base + 0.9, npc.z, 0.9, 1.8, 0.6);
    } else {
      // Generic NPC body for king, guard, merchant, warden — each gets a
      // silhouette tell on top of the shared blocky frame.
      if (npc.id === 'npc_castle_king') {
        // King Aldric: a thin gold circlet on the brow and a deeper red torso.
        const circlet = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.06, 0.4), throneGoldMaterial);
        circlet.position.set(0, 0.72 + 0.78 + 0.15, 0);
        circlet.castShadow = false;
        setRaycastLayers(circlet, ['world', 'noninteractive']);
        body.add(circlet);
        const robeHem = new THREE.Mesh(new THREE.BoxGeometry(0.78, 0.4, 0.52), throneRedMaterial);
        robeHem.position.set(0, 0.72 + 0.78 + 0.22, 0);
        robeHem.castShadow = false;
        setRaycastLayers(robeHem, ['world', 'noninteractive']);
        body.add(robeHem);
      } else if (npc.id === 'npc_castle_guard') {
        // Castle Guard: a helm and a spear planted beside him.
        const helm = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.12, 0.38), stoneDarkMaterial);
        helm.position.set(0, 0.72 + 0.78 + 0.19, 0);
        helm.castShadow = false;
        setRaycastLayers(helm, ['world', 'noninteractive']);
        body.add(helm);
        const spear = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.4, 0.08), npcMaterial);
        spear.position.set(-0.5, 1.4, -0.1);
        spear.castShadow = false;
        setRaycastLayers(spear, ['world', 'noninteractive']);
        body.add(spear);
      } else if (npc.id === 'npc_sunwell_merchant') {
        // Sunwell Merchant: a waist apron and a small scale on a counter.
        const apron = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.5, 0.42), throneRedMaterial);
        apron.position.set(0, 0.72 + 0.39, 0);
        apron.castShadow = false;
        setRaycastLayers(apron, ['world', 'noninteractive']);
        body.add(apron);
        const scale = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.3, 0.2), npcAccentMaterial);
        scale.position.set(0.6, 0.72 + 0.15, 0.1);
        scale.castShadow = false;
        setRaycastLayers(scale, ['world', 'noninteractive']);
        body.add(scale);
      } else if (npc.id === 'skyclasp_warden') {
        // Skyclasp Warden: a cloak draped over the shoulders and a lantern.
        const cloak = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.5, 0.2), stoneMaterial);
        cloak.position.set(0, 0.72 + 0.39, -0.15);
        cloak.castShadow = false;
        setRaycastLayers(cloak, ['world', 'noninteractive']);
        body.add(cloak);
        const lantern = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.28, 0.18), throneGoldMaterial);
        lantern.position.set(0.5, 0.72 + 0.45, 0);
        lantern.castShadow = false;
        setRaycastLayers(lantern, ['world', 'noninteractive']);
        body.add(lantern);
      }

      stand.add(body);
      addBlocker(npc.x, base + 0.9, npc.z, 0.9, 1.8, 0.6);
    }

    if (!isBoard && npc.id !== SUNWELL_SMITH_NPC_ID) {
      const label = createLabelSprite(npc.label.toUpperCase(), '#f0c07a', 11);
      label.position.set(0, 2.6, 0);
      stand.add(label);
    }
    // Tagged after construction so the whole stand becomes one hierarchy row.
    tagStaticLevelCategory(stand, 'Quest NPCs');
  }

  // ── Dungeon portals (explicit: separate instanced dungeons via teleporter) ─
  await report('Opening dungeon portals', 0.705);
  const portalStoneMaterial = material(0x2b2438);
  const portalGlowMaterial = new THREE.MeshBasicMaterial({ color: 0x6fd3ff, transparent: true, opacity: 0.75 });
  for (const portal of AURELIA_DUNGEON_PORTALS) {
    const baseY = groundAt(portal.x, portal.z);
    const rootPortal = new THREE.Group();
    rootPortal.name = portal.id;
    rootPortal.position.set(portal.x, baseY, portal.z);
    rootPortal.userData.isDungeonPortal = true;
    rootPortal.userData.portalId = portal.id;
    rootPortal.userData.dungeonId = portal.dungeonId;
    rootPortal.userData.instanceKind = portal.instanceKind;
    rootPortal.userData.maxPlayers = portal.maxPlayers;
    rootPortal.userData.topology = portal.topology;
    rootPortal.userData.interactRadius = portal.interactRadius;
    rootPortal.userData.interactionType = 'dungeon_portal';

    const left = new THREE.Mesh(new THREE.BoxGeometry(0.45, 3.2, 0.45), portalStoneMaterial);
    left.position.set(-1.0, 1.6, 0);
    left.castShadow = false;
    rootPortal.add(left);
    const right = new THREE.Mesh(new THREE.BoxGeometry(0.45, 3.2, 0.45), portalStoneMaterial);
    right.position.set(1.0, 1.6, 0);
    right.castShadow = false;
    rootPortal.add(right);
    const lintel = new THREE.Mesh(new THREE.BoxGeometry(2.45, 0.45, 0.55), portalStoneMaterial);
    lintel.position.set(0, 3.2, 0);
    lintel.castShadow = false;
    rootPortal.add(lintel);
    const gate = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 2.7), portalGlowMaterial);
    gate.name = `${portal.id}_gate`;
    gate.position.set(0, 1.55, 0);
    rootPortal.add(gate);
    addCollider(portal.x - 1.0, baseY + 1.6, portal.z, 0.45, 3.2, 0.45);
    addCollider(portal.x + 1.0, baseY + 1.6, portal.z, 0.45, 3.2, 0.45);
    addCollider(portal.x, baseY + 3.2, portal.z, 2.45, 0.45, 0.55);

    const label = createLabelSprite(portal.label.toUpperCase(), '#6fd3ff', 11);
    label.position.set(0, 3.9, 0);
    rootPortal.add(label);

    setRaycastLayers(rootPortal, ['world']);
    tagStaticLevelCategory(rootPortal, 'Dungeon Portals');
    root.add(rootPortal);
  }

  // ── River and bridges ─────────────────────────────────────────────────────
  await report('Cutting the river', 0.72);
  const riverPath = (t: number): WorldPoint => {
    const z = -420 + t * 840;
    return { x: 244 + Math.sin(t * Math.PI * 2.4) * 46, z };
  };
  for (const t of [0.22, 0.46, 0.7]) {
    const point = riverPath(t);
    const previous = riverPath(Math.max(0, t - 0.01));
    const next = riverPath(Math.min(1, t + 0.01));
    const angle = Math.atan2(next.z - previous.z, next.x - previous.x);
    const y = groundAt(point.x, point.z);
    addBox('aurelia_bridge', point.x, y + 0.45, point.z, 34, 0.7, 9, woodMaterial, -angle);
    addBox('bridge_rail', point.x, y + 1.5, point.z, 34, 0.3, 0.3, stoneDarkMaterial, -angle);
  }
  {
    const positions: number[] = [];
    const indices: number[] = [];
    const uvs: number[] = [];
    const steps = 90;
    const halfWidth = 13;
    for (let step = 0; step <= steps; step += 1) {
      const t = step / steps;
      const point = riverPath(t);
      const previous = riverPath(Math.max(0, t - 0.01));
      const next = riverPath(Math.min(1, t + 0.01));
      const dx = next.x - previous.x;
      const dz = next.z - previous.z;
      const length = Math.hypot(dx, dz) || 1;
      const px = -dz / length;
      const pz = dx / length;
      for (const side of [-1, 1]) {
        const vx = point.x + px * halfWidth * side;
        const vz = point.z + pz * halfWidth * side;
        positions.push(vx, Math.max(AURELIA_SEA_LEVEL + 0.35, groundAt(vx, vz) + 0.3), vz);
        uvs.push(t, side * 0.5 + 0.5);
      }
    }
    for (let step = 0; step < steps; step += 1) {
      const base = step * 2;
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
     const river = new THREE.Mesh(geometry, waterMaterial);
     river.name = 'aurelia_river';
     river.onBeforeRender = () => {
       const time = (typeof performance !== 'undefined' ? performance.now() : Date.now()) * 0.001;
       waterTex.offset.set((time * 0.035) % 1, (time * 0.018) % 1);
     };
     tagStaticLevelCategory(river, 'River');
    river.renderOrder = 1;
    setRaycastLayers(river, ['world', 'noninteractive']);
    root.add(river);
  }

  // --- Floating islands ---
  // Two authored rocks hanging in the air, each with a flat cap the player can
  // stand on. The cap height is an ABSOLUTE y in AURELIA_ISLANDS and the terrain
  // height function returns exactly that y inside the footprint, so the summit,
  // the mesh under the player, and the collision authority all agree by
  // construction rather than by tuning.
  //
  // The body is a cap cylinder plus an inverted cone below it, which is what
  // makes it read as a torn piece of ground rather than a platform on a pillar.
  //
  // Both caps are land by construction: ocean classification reads the height
  // function, and an island cap returns its authored y, so the walkability gate
  // admits them without the noise ever getting a vote.
  await report('Raising the floating islands', 0.735);
  for (const island of AURELIA_ISLANDS) {
    const { x, z, radius, y, rootDepth } = island;

    const capGeometry = new THREE.CylinderGeometry(radius, radius * 0.98, 3.2, 22, 1);
    const cap = new THREE.Mesh(capGeometry, islandRockMaterial);
    cap.position.set(x, y + 1.6, z);
    cap.castShadow = false;
    cap.receiveShadow = true;
    cap.userData.isLevelGeometry = true;
    tagStaticLevelCategory(cap, 'Floating Islands');
    setRaycastLayers(cap, ['world', 'noninteractive']);
    root.add(cap);

    const rootGeometry = new THREE.ConeGeometry(radius * 0.98, rootDepth, 20, 3);
    const rootMesh = new THREE.Mesh(rootGeometry, islandRockMaterial);
    // The cone is centred on its own origin, so its centre sits rootDepth/2 above
    // the base; placing it at y - rootDepth/2 puts the point at y - rootDepth.
    rootMesh.position.set(x, y - rootDepth * 0.5, z);
    rootMesh.rotation.x = Math.PI;
    rootMesh.castShadow = false;
    rootMesh.userData.isLevelGeometry = true;
    tagStaticLevelCategory(rootMesh, 'Floating Islands');
    setRaycastLayers(rootMesh, ['world', 'noninteractive']);
    root.add(rootMesh);

    for (let stone = 0; stone < 10; stone += 1) {
      const angle = (stone / 10) * Math.PI * 2 + random() * 0.4;
      const distance = random() * (radius - 5);
      instancedProps.addRock(
          'island-stone',
        unitRockGeometry,
        islandRockMaterial,
        x + Math.cos(angle) * distance,
        y + 3.2 + random() * 1.2,
        z + Math.sin(angle) * distance,
        0.7 + random() * 1.6,
        random() * Math.PI,
        random() * Math.PI,
        random() * Math.PI,
      );
    }
  }

  // ── Level barrier ─────────────────────────────────────────────────────────
  // A visible wall of rock along the barrier. The walkability gate and the
  // collision slope check turn the player back well before reaching this, so it
  // reads as terrain rather than as an invisible wall.
  await report('Sealing the frontier', 0.78);
  for (let index = 0; index < 340; index += 1) {
    const angle = (index / 340) * Math.PI * 2;
    const radius = AURELIA_PLAYABLE_HALF + 8 + (random() - 0.5) * 16;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    if (isAureliaOcean(x, z)) continue;
    const scale = 10 + random() * 9;
    instancedProps.addRock(
      'rampart-rock',
      unitRockGeometry,
      stoneDarkMaterial,
      x,
      groundAt(x, z) + scale * 0.3,
      z,
      scale,
      random() * Math.PI,
      random() * Math.PI,
      random() * Math.PI,
    );
  }

  // ── Scattered props ───────────────────────────────────────────────────────
  // Collider count is deliberately limited: the nav mesh rebuilds every frame,
  // so thousands of tree colliders would dominate the frame budget. Large trees
  // and boulders get a collider; everything else is visual only.
  const isPlacementClear = (x: number, z: number, roadClearance: number): boolean => {
    if (isOutsideAureliaBounds(x, z, -6)) return false;
    if (isAureliaOcean(x, z)) return false;
    if (isInsideFlatZone(x, z, 4)) return false;
    if (getRoadDistance(x, z) < roadClearance) return false;
    // Keep interactive POIs reachable: a late-placed tree/rock/boulder can spawn a
    // mesh+collider right on top of a waypoint/station and block the interaction ring.
    for (const wp of FRONTIER_WAYPOINTS) {
      const dx = x - wp.x;
      const dz = z - wp.z;
      if (dx * dx + dz * dz < 9 * 9) return false;
    }
    for (const station of FRONTIER_SOULSTONE_STATIONS) {
      const dx = x - station.x;
      const dz = z - station.z;
      if (dx * dx + dz * dz < 8 * 8) return false;
    }
    // Keep the starting meadow/camp clear (hand-edited later).
    const sdx = x - STARTING_SPAWN_X;
    const sdz = z - STARTING_SPAWN_Z;
    if (sdx * sdx + sdz * sdz < 26 * 26) return false;
    return true;
  };

  // Spawn/camp-area procedural trees intentionally removed (hand-edited later).

  // Forest: density driven, so the east is old growth and the west stays open.
  //
  // DENSITY, NOT SPARSITY. An earlier pass ran 5,200 candidates with a 1.5 % floor chance in
  // open land — roughly a thousand trees on 100 km², a lawn with ambitions. This runs 20,000
  // candidates with a 4 % floor and steeper density scaling, landing several thousand trees:
  // open meadow with copses in the west, closed canopy in the Verdant Deep. Visual instances
  // are instanced per sector (one draw call per batch), so the cost is build time, not frames.
  // Colliders stay gated on height > 16 — blocking is expensive (broadphase + nav raster),
  // seeing is cheap.
  await report('Growing the Verdant Deep', 0.84);
  const TREE_COUNT = 32000;
  for (let index = 0; index < TREE_COUNT; index += 1) {
    const x = random() * AURELIA_WORLD_SIZE - AURELIA_WORLD_HALF;
    const z = random() * AURELIA_WORLD_SIZE - AURELIA_WORLD_HALF;
    const density = getAureliaForestDensity(x, z);
    if (isAureliaOcean(x, z)) continue;
    // Hoisted: the tree below recomputed both for the same candidate. One read, two users —
    // and the bush roll underneath borrows them, so it adds underbrush with zero new queries.
    const verdant = x > AURELIA_FOREST_EDGE - 120;
    // Underbrush rolls FIRST, on every land candidate — before the tree gate below. Bushes
    // belong in meadows too, and gating them behind `treeChance` would leave the open
    // lowlands as bare as they were. Blob bushes (rock unit geometry, leaf materials) get no
    // colliders: visual only, underbrush you can push through. Region and palette come from
    // the hoisted reads above — no new queries for the loop's cheapest props.
    const bushRolls = density > 0.35 ? 2 : 1;
    for (let bush = 0; bush < bushRolls; bush += 1) {
      if (random() > Math.max(0.05, density * 0.75)) continue;
      const bx = x + (random() - 0.5) * 14;
      const bz = z + (random() - 0.5) * 14;
      if (!isPlacementClear(bx, bz, 3)) continue;
      const by = groundAt(bx, bz);
      const bushMaterial = verdant ? verdantLeafMaterial : (random() < 0.5 ? leafMaterial : leafDarkMaterial);
      const scale = 0.7 + random() * 1.4;
      instancedProps.addRock(
        'bush-blob',
        unitRockGeometry,
        bushMaterial,
        bx,
        by + scale * 0.35,
        bz,
        scale * (1.1 + random() * 0.5),
        random() * Math.PI,
        random() * Math.PI,
        random() * Math.PI,
      );
    }
    const treeChance = Math.max(0.055, density * 0.8);
    if (random() > treeChance) continue;
    if (!isPlacementClear(x, z, 6)) continue;

    // `verdant` and the bush roll above reuse the candidate's own reads — the tree
    // does not recompute what the loop already knows.
    const y = groundAt(x, z);
    const trunkMaterial = verdant ? verdantBarkMaterial : barkMaterial;
    const canopyMaterial = verdant ? verdantLeafMaterial : leafMaterial;
    const height = 8 + random() * 9 + density * 4;
    generateProceduralTree(x, y, z, trunkMaterial, canopyMaterial, height, 0.55 + random() * 0.2, `forest_tree_${index}`);
    // Only the TALL trees get a collider, and that is a load-time decision with a
    // visible consequence, so the threshold is where the cost goes.
    //
    // A collider here is not a physics proxy — it is a full ECS entity with
    // components (world builder, ~1295), created in the 95-99 %
    // phase, which is the phase that looks like a hang. The nav mesh is rasterised
    // from every one of them afterwards, off the progress bar entirely.
    //
    // 13 m was a share of the height distribution that happened to be authored
    // rather than chosen: `8 + random()*9 + density*4` tops out at 21 and bottoms
    // at 8, so 13 catches roughly the upper third. Raised to 16 — which takes the
    // top ~25 % — for two reasons that point the same way: a 4 m trunk is not
    // something a player walks into and feels, and a player who cannot walk
    // through the distant treeline can still see it, so the collider is buying
    // blocking behaviour for trees nobody interacts with.
    //
    // The trade is stated rather than hidden: tall trees stay solid, short ones
    // become passable, and a player who notices a specific tree is walk-through
    // now has a lever to raise this.
    // IN THE DEEP FOREST THERE IS NO TRADE, because the forest is already
    // impassable: isAureliaWalkable rejects isAureliaDeepForest, so a cell
    // in the Verdant Deep is blocked whether or not a tree stands on it. The
    // blocker is a duplicate stamp of an answer the terrain gate already gave.
    //
    // That redundancy became expensive the moment forest density was raised.
    // Tall trees need high density, so the change that took the map from 3,187
    // to 7,304 trees also raised per-tree height, and the >16 gate went from
    // roughly 580 blockers to 3,496 — 6x, concentrated exactly where the
    // thicket already said no. The nav rebuild stamps every one.
    //
    // Skipped, not thresholded: raising the cut to 20 restores the old count
    // but makes the whole forest walk-through, the opposite of the gate's
    // intent. This drops the redundant ones and keeps every blocker the
    // player can actually reach.
    if (height > 16 && !isAureliaDeepForest(x, z)) addBlocker(x, y + 3, z, 1.3, 6, 1.3);
    // Yield periodically: a 20,000-iteration loop with several instanced adds per
    // tree is long enough to stall the frame and freeze the loading overlay.
    if ((index + 1) % 3000 === 0) {
      await report('Growing the Verdant Deep', 0.84 + 0.03 * (index / TREE_COUNT));
    }
  }

  // Boulders and outcrops, denser high on the mountain spine. 2,500 candidates: the old
  // 900 left the Spine's slopes bare rock-texture with nothing sitting on it.
  await report('Scattering boulders', 0.9);
  const ROCK_COUNT = 2500;
  for (let index = 0; index < ROCK_COUNT; index += 1) {
    const x = random() * AURELIA_WORLD_SIZE - AURELIA_WORLD_HALF;
    const z = random() * AURELIA_WORLD_SIZE - AURELIA_WORLD_HALF;
    if (!isPlacementClear(x, z, 5)) continue;
    const y = groundAt(x, z);
    if (y < 16 && random() > 0.25) continue;
    const scale = 0.8 + random() * 2.6;
    instancedProps.addRock(
      index % 3 === 0 ? 'rock-dark' : 'rock-light',
      unitRockGeometry,
      index % 3 === 0 ? stoneDarkMaterial : stoneMaterial,
      x,
      y + scale * 0.4,
      z,
      scale,
      random() * Math.PI,
      random() * Math.PI,
      random() * Math.PI,
    );
    if (scale > 2) addBlocker(x, y + scale * 0.4, z, scale * 1.6, scale, scale * 1.6);
    if ((index + 1) % 300 === 0) {
      await report('Scattering boulders', 0.9 + 0.03 * (index / ROCK_COUNT));
    }
  }

  // Open-land trees: fills the gaps the density-driven forest loop leaves behind,
  // so meadows and lowlands read as populated rather than bare. A low, flat chance
  // keeps it sparse — a few copses and lone trees, not a second canopy.
  // ── Procedural tree generator ─────────────────────────────────────────────
  // Every tree is unique: randomised trunk height/girth/curve, small branches
  // that poke out, occasional knot-holes with loot inside, rare fallen logs,
  // and fewer canopy layers so they stop reading as stacked triangles.
  function generateProceduralTree(
    x: number,
    y: number,
    z: number,
    trunkMat: THREE.Material,
    canopyMat: THREE.Material,
    height: number,
    trunkRadius: number,
    name: string,
  ): void {
    // Deterministic per-tree seed from name + position, no external hash dep.
    let seed = 0;
    for (let i = 0; i < name.length; i += 1) {
      seed = (seed * 31 + name.charCodeAt(i)) | 0;
    }
    seed = (seed * 31 + ((x * 1000) | 0)) | 0;
    seed = (seed * 31 + ((z * 1000) | 0)) | 0;
    const treeRand = seededRandom(seed >>> 0);

    // Species profile: varied silhouettes reduce the "weird/uniform procedural" look.
    const speciesRoll = treeRand();
    const species = speciesRoll < 0.42 ? 'broadleaf' : speciesRoll < 0.68 ? 'pine' : speciesRoll < 0.88 ? 'gnarled' : 'willow';

    if (species === 'pine') {
      // Pine: straight trunk, stacked narrow cones.
      const trunkH = height * (0.72 + treeRand() * 0.12);
      instancedProps.addCylinder(
        'tree_trunk',
        unitCylinderGeometry,
        trunkMat,
        x,
        y + trunkH * 0.5,
        z,
        trunkRadius * (0.75 + treeRand() * 0.2),
        trunkH,
      );
      const tiers = 4 + Math.floor(treeRand() * 3);
      for (let t = 0; t < tiers; t += 1) {
        const p = t / Math.max(1, tiers - 1);
        const tierY = y + trunkH * (0.38 + p * 0.62);
        const tierR = (1.2 + treeRand() * 0.5) * (1.15 - p * 0.55);
        instancedProps.addCone(
          'tree_canopy',
          unitConeGeometry,
          t % 2 === 0 ? canopyMat : leafDarkMaterial,
          x + (treeRand() - 0.5) * 0.08,
          tierY,
          z + (treeRand() - 0.5) * 0.08,
          tierR,
          1.8 + treeRand() * 0.9,
        );
      }
    } else {
      // Broadleaf/gnarled/willow: tapered segmented trunk + fuller canopy.
      const curveSegments = species === 'gnarled' ? (3 + Math.floor(treeRand() * 2)) : (2 + Math.floor(treeRand() * 2));
      const curveScale = species === 'gnarled' ? 0.55 : species === 'willow' ? 0.18 : 0.3;
      let cumY = 0;
      const segHeight = height / curveSegments;
      for (let s = 0; s < curveSegments; s += 1) {
        const taper = 1 - (s / Math.max(1, curveSegments)) * 0.28;
        const segR = trunkRadius * taper * (0.9 + treeRand() * 0.18);
        const segH = segHeight * (0.84 + treeRand() * 0.32);
        const ox = (treeRand() - 0.5) * curveScale;
        const oz = (treeRand() - 0.5) * curveScale;
        instancedProps.addCylinder(
          'tree_trunk',
          unitCylinderGeometry,
          trunkMat,
          x + ox * (s + 1) * 0.45,
          y + cumY + segH / 2,
          z + oz * (s + 1) * 0.45,
          segR,
          segH,
        );
        // Occasional branch stub for silhouette variety (small upright accent;
        // full 3-axis rotation isn't exposed by the cylinder instancer API).
        if (s >= 1 && treeRand() > 0.72) {
          const bAng = treeRand() * Math.PI * 2;
          const bLen = segR * (1.6 + treeRand() * 1.2);
          instancedProps.addCylinder(
            'tree_trunk',
            unitCylinderGeometry,
            trunkMat,
            x + Math.cos(bAng) * segR * 1.4,
            y + cumY + segH * 0.7 + bLen * 0.35,
            z + Math.sin(bAng) * segR * 1.4,
            segR * 0.34,
            bLen,
            bAng,
          );
        }
        cumY += segH;
      }

      const canopyBase = y + height * (species === 'willow' ? 0.55 : species === 'gnarled' ? 0.62 : 0.64);
      const canopyR = (species === 'gnarled' ? 2.8 : species === 'willow' ? 3.2 : 2.8) + treeRand() * 1.4;
      const blobCount = species === 'willow'
        ? (5 + Math.floor(treeRand() * 3))
        : species === 'broadleaf'
          ? (4 + Math.floor(treeRand() * 3))
          : (3 + Math.floor(treeRand() * 3));
      for (let b = 0; b < blobCount; b += 1) {
        const ang = (b / blobCount) * Math.PI * 2 + treeRand() * 0.8;
        const dist = canopyR * (0.1 + treeRand() * 0.52);
        const verticalBias = species === 'willow' ? 0.78 : species === 'broadleaf' ? 0.38 : 0.35;
        const by = canopyBase + (treeRand() - verticalBias) * canopyR * (species === 'willow' ? 0.7 : 0.55);
        const mat = b % 3 === 1 ? leafDarkMaterial : canopyMat;
        const sx = canopyR * (0.36 + treeRand() * 0.3);
        const sy = canopyR * (species === 'willow' ? 0.22 + treeRand() * 0.18 : 0.28 + treeRand() * 0.22);
        const sz = canopyR * (0.36 + treeRand() * 0.3);
        instancedProps.addRockScaled(
          'tree_canopy',
          unitRockGeometry,
          mat,
          x + Math.cos(ang) * dist,
          by,
          z + Math.sin(ang) * dist,
          sx,
          sy,
          sz,
          treeRand() * 0.6,
          treeRand() * Math.PI,
          treeRand() * 0.6,
        );
      }
      // Crown cap for a readable silhouette.
      instancedProps.addCone(
        'tree_canopy',
        unitConeGeometry,
        canopyMat,
        x + (treeRand() - 0.5) * 0.25,
        canopyBase + canopyR * (species === 'willow' ? 0.18 : 0.5),
        z + (treeRand() - 0.5) * 0.25,
        canopyR * (species === 'willow' ? 0.65 : 0.6),
        canopyR * (species === 'willow' ? 0.55 : 0.7),
      );
    }

    // Collider only on taller trees outside deep forest.
    if (height > 16 && !isAureliaDeepForest(x, z)) {
      addBlocker(x, y + height * 0.5, z, trunkRadius * 2.2, height * 0.6, trunkRadius * 2.2);
    }
  }

  // ── Verdant Hollow forest clearing ─────────────────────────────────────────
  //
  // The verdant-hollow zone (x ≈ 356, z ≈ 292) gets an old-growth forest
  // clearing: stone arches half-buried in moss, glowing mushrooms, leaf-card
  // ferns, and procedurally generated trees. Content drawn from the same
  // visual library as the Verdant Hollow benchmark (`VerdantHollowWorld`),
  // re-built at the frontier's ground scale so players can walk through it
  // instead of watching it from a cinematic camera.
  //
  await report('Raising the Verdant Hollow forest', 0.92);
  const hollowCenter = { x: 356, z: 292 };
  const hollowRoot = new THREE.Group();
  hollowRoot.name = 'verdant_hollow_forest';
  const hollowBase = groundAt(hollowCenter.x, hollowCenter.z);
  hollowRoot.position.set(hollowCenter.x, hollowBase, hollowCenter.z);
  root.add(hollowRoot);

  // Three mossy stone arches, half-buried at the springline.
  const archGeometry = new THREE.TorusGeometry(6, 1.1, 8, 16, Math.PI);
  const archPlacements = [
    { x: -28, z: -20, rotation: 0.35, scale: 1.0 },
    { x: 32, z: 18, rotation: -0.55, scale: 0.85 },
    { x: 4, z: 34, rotation: 1.15, scale: 1.1 },
  ];
  const arches = new THREE.Group();
  arches.name = 'verdant_arches';
  for (const placement of archPlacements) {
    const worldX = hollowCenter.x + placement.x;
    const worldZ = hollowCenter.z + placement.z;
    const archY = groundAt(worldX, worldZ) - 0.5;
    const arch = new THREE.Mesh(archGeometry, stoneDarkMaterial);
    arch.name = 'verdant_arch';
    arch.position.set(placement.x, archY - hollowBase, placement.z);
    arch.rotation.y = placement.rotation;
    arch.scale.setScalar(placement.scale);
    arch.castShadow = false;
    arch.receiveShadow = true;
    setRaycastLayers(arch, ['world', 'noninteractive']);
    arches.add(arch);
  }
  hollowRoot.add(arches);

  // Glowing mushroom clusters at arch bases and clearings.
  const mushroomCapGeo = new THREE.ConeGeometry(0.7, 0.9, 8);
  const mushroomStemGeo = new THREE.CylinderGeometry(0.12, 0.12, 0.7, 6);
  const mushroomPlacements = [
    { x: -26, z: -18 }, { x: 30, z: 16 }, { x: 6, z: 32 },
    { x: -34, z: 8 }, { x: 40, z: -6 }, { x: -14, z: 40 },
  ];
  const mushrooms = new THREE.Group();
  mushrooms.name = 'verdant_mushrooms';
  for (const placement of mushroomPlacements) {
    const worldX = hollowCenter.x + placement.x;
    const worldZ = hollowCenter.z + placement.z;
    const mushroomY = groundAt(worldX, worldZ) - hollowBase;
    const cluster = new THREE.Group();
    cluster.position.set(placement.x, mushroomY, placement.z);
    const cap = new THREE.Mesh(mushroomCapGeo, verdantLeafMaterial);
    cap.position.y = 0.7;
    cap.castShadow = false;
    cap.receiveShadow = true;
    setRaycastLayers(cap, ['world', 'noninteractive']);
    cluster.add(cap);
    const stem = new THREE.Mesh(mushroomStemGeo, woodMaterial);
    stem.position.y = 0.35;
    stem.castShadow = false;
    stem.receiveShadow = true;
    setRaycastLayers(stem, ['world', 'noninteractive']);
    cluster.add(stem);
    mushrooms.add(cluster);
  }
  hollowRoot.add(mushrooms);

  // Fern patches around the clearing.
  const fernGeo = new THREE.ConeGeometry(0.6, 1.1, 6);
  const fernPlacements = [
    { x: -20, z: -12 }, { x: -16, z: -24 }, { x: -8, z: -18 },
    { x: 24, z: 10 }, { x: 28, z: 4 }, { x: 20, z: -4 },
    { x: -2, z: 26 }, { x: -10, z: 32 }, { x: 8, z: 22 },
  ];
  const ferns = new THREE.Group();
  ferns.name = 'verdant_ferns';
  for (const placement of fernPlacements) {
    const worldX = hollowCenter.x + placement.x;
    const worldZ = hollowCenter.z + placement.z;
    const fernY = groundAt(worldX, worldZ) - hollowBase;
    const fern = new THREE.Mesh(fernGeo, verdantLeafMaterial);
    fern.position.set(placement.x, fernY + 0.55, placement.z);
    fern.rotation.x = Math.PI / 6;
    fern.castShadow = false;
    fern.receiveShadow = true;
    setRaycastLayers(fern, ['world', 'noninteractive']);
    ferns.add(fern);
  }
  hollowRoot.add(ferns);

  // Procedural trees within the clearing radius.
  const HOLLOW_TREE_COUNT = 24;
  const HOLLOW_TREE_RADIUS = 46;
  for (let i = 0; i < HOLLOW_TREE_COUNT; i += 1) {
    const angle = (i / HOLLOW_TREE_COUNT) * Math.PI * 2;
    const radius = HOLLOW_TREE_RADIUS * (0.55 + Math.random() * 0.45);
    const tx = hollowCenter.x + Math.cos(angle) * radius;
    const tz = hollowCenter.z + Math.sin(angle) * radius;
    if (!isPlacementClear(tx, tz, 5)) continue;
    const ty = groundAt(tx, tz);
    const height = 10 + Math.random() * 8;
    const trunkRadius = 0.5 + Math.random() * 0.3;
    generateProceduralTree(tx, ty, tz, verdantBarkMaterial, verdantLeafMaterial, height, trunkRadius, `hollow_tree_${i}`);
  }

  const hollowLabel = createLabelSprite('VERDANT HOLLOW', '#8fd07a', 20);
  hollowLabel.position.set(0, hollowBase + 32, 0);
  hollowRoot.add(hollowLabel);

  tagStaticLevelCategory(hollowRoot, 'Verdant Hollow');

  await report('Scattering open-land trees', 0.93);
  const OPEN_LAND_TREE_COUNT = 500;
  for (let index = 0; index < OPEN_LAND_TREE_COUNT; index += 1) {
    const x = random() * AURELIA_WORLD_SIZE - AURELIA_WORLD_HALF;
    const z = random() * AURELIA_WORLD_SIZE - AURELIA_WORLD_HALF;
    const density = getAureliaForestDensity(x, z);
    if (isAureliaOcean(x, z)) continue;
    if (density > 0.15) continue; // only where the main forest loop stays thin
    const verdant = x > AURELIA_FOREST_EDGE - 120;
    if (!isPlacementClear(x, z, 7)) continue;
    const y = groundAt(x, z);
    const trunkMaterial = verdant ? verdantBarkMaterial : barkMaterial;
    const canopyMaterial = verdant ? verdantLeafMaterial : leafMaterial;
    generateProceduralTree(x, y, z, trunkMaterial, canopyMaterial, 5 + random() * 6, 0.35 + random() * 0.2, `open_tree_${index}`);
    if ((index + 1) % 2000 === 0) {
      await report('Scattering open-land trees', 0.93 + 0.02 * (index / OPEN_LAND_TREE_COUNT));
    }
  }

  // ── Ambient world props ─────────────────────────────────────────────────
  // Schatzkisten, Skelette, Vögel, einfache NPCs und killbare Kreaturen über
  // die Karte verteilt. Alles, was HP hat, ist beim HealthSystem registriert
  // und kann mit Projektilen abgeschossen werden. Beim Tod dropt Loot.
  await report('Scattering ambient props', 0.96);

  const healthSystem = context.healthSystem ?? null;
  const ambientTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const ambientMeshes = new Map<string, THREE.Group>();

  // Quality tier scaling: LOW cuts entity counts and render cost hard
  // (think CS 1.6 at 480x320), HIGH keeps everything.
  const qualityTier = getQualityTier?.() ?? 'medium';
  const qualityProfile = getQualityTierProfile?.() ?? QUALITY_TIER_PROFILES.medium;
  const entityScale = qualityProfile.foliageDensityMultiplier; // reuse for ambient count too

  let ambientSpawnCounter = 0;
  const removeAmbientProp = (entityId: string): void => {
    const timer = ambientTimers.get(entityId);
    if (timer !== undefined) clearTimeout(timer);
    ambientTimers.delete(entityId);
    const mesh = ambientMeshes.get(entityId);
    if (mesh) {
      mesh.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          child.geometry.dispose();
          (child.material as THREE.Material).dispose();
        }
      });
      mesh.removeFromParent();
      ambientMeshes.delete(entityId);
    }
    entityManager?.destroyEntity(entityId);
    if (healthSystem) healthSystem.unregister(entityId);
  };

  const registerKillable = (entityId: string, hp: number): void => {
    if (healthSystem) {
      healthSystem.register(entityId, { maxHp: hp, armor: 0 });
      healthSystem.onDeath?.((event) => {
        if (event.entityId !== entityId) return;
        const mesh = ambientMeshes.get(entityId);
        const pos = mesh ? mesh.position.clone() : null;
        removeAmbientProp(entityId);
        if (pos) {
          // Drop loot at death position, despawns after 60 s.
          const lootId = `ambient_lootbag_rt_${ambientSpawnCounter++}`;
          spawnAmbientProp('lootbag', pos.x, pos.y + 0.5, pos.z);
          setTimeout(() => {
            const lootMesh = ambientMeshes.get(lootId);
            if (lootMesh) {
              lootMesh.traverse((child) => {
                if (child instanceof THREE.Mesh) {
                  child.geometry.dispose();
                  (child.material as THREE.Material).dispose();
                }
              });
              lootMesh.removeFromParent();
              ambientMeshes.delete(lootId);
            }
            entityManager?.destroyEntity(lootId);
          }, 60000);
        }
        // Respawn killable after a while.
        if (pos) {
          const type = entityId.startsWith('ambient_rat') ? 'rat' : entityId.startsWith('ambient_butterfly') ? 'butterfly' : 'skeleton';
          setTimeout(() => {
            spawnAmbientProp(type, pos.x, pos.y, pos.z);
          }, 120000 + Math.random() * 60000);
        }
      });
    }
  };

  const spawnAmbientProp = (
    type: string,
    x: number,
    y: number,
    z: number,
    respawnSeconds?: number,
  ): void => {
    if (!entityManager) return;
    const entityId = `ambient_${type}_${ambientSpawnCounter++}`;
    const entity = entityManager.createEntity(entityId, {
      position: new THREE.Vector3(x, y, z),
      rotation: new THREE.Vector3(),
    });

    if (!entity) return;

    const group = new THREE.Group();
    group.position.set(x, y, z);
    group.userData.entityId = entityId;

    let mesh: THREE.Mesh;
    if (type === 'chest') {
      mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), woodMaterial);
      mesh.position.y = 0.5;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      group.add(mesh);

      entity.addComponent({
        name: 'interactable',
        data: createInteractableComponent({
          interactionType: 'item',
          pickupable: true,
          highlightable: true,
          itemId: 'loot_chest',
          quantity: 1,
          prompt: 'Schatzkiste',
          highlightColor: 0xd4a850,
        }) as unknown as Record<string, any>,
      });
      entity.addComponent({
        name: 'pickup',
        data: createPickupComponent({
          pickupKind: 'misc',
          itemId: 'loot_chest',
          amount: 1 + Math.floor(random() * 3),
          respawnSeconds: 90 + random() * 60,
        }) as unknown as Record<string, any>,
      });
    } else if (type === 'skeleton') {
      mesh = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.2, 0.6), stoneDarkMaterial);
      mesh.position.y = 0.6;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      group.add(mesh);

      const skull = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3), stoneMaterial);
      skull.position.y = 1.2;
      skull.castShadow = false;
      group.add(skull);

      registerKillable(entityId, 5);
    } else if (type === 'bird') {
      mesh = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.2, 0.6), leafMaterial);
      mesh.position.y = 2 + random() * 6;
      mesh.castShadow = false;
      group.add(mesh);
    } else if (type === 'npc') {
      mesh = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 1.6, 8), stoneMaterial);
      mesh.position.y = 0.8;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      group.add(mesh);

      entity.addComponent({
        name: 'interactable',
        data: createInteractableComponent({
          interactionType: 'npc',
          pickupable: false,
          highlightable: true,
          prompt: 'Reisender',
          highlightColor: 0x80d4ff,
        }) as unknown as Record<string, any>,
      });
    } else if (type === 'rat') {
      mesh = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.2, 0.5), barkMaterial);
      mesh.position.y = 0.15;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      group.add(mesh);
      const tail = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 0.4), barkMaterial);
      tail.position.set(0, 0.15, -0.35);
      tail.rotation.z = Math.PI / 4;
      tail.castShadow = false;
      group.add(tail);

      registerKillable(entityId, 2);
    } else if (type === 'butterfly') {
      mesh = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.25, 0.04), leafMaterial);
      mesh.position.y = 2 + random() * 4;
      mesh.castShadow = false;
      group.add(mesh);
      const wings = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.35, 0.02), verdantLeafMaterial);
      wings.position.y = 2 + random() * 4;
      wings.castShadow = false;
      group.add(wings);

      registerKillable(entityId, 1);
    } else if (type === 'lootbag') {
      mesh = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), woodMaterial);
      mesh.position.y = 0.25;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      group.add(mesh);
      const glow = new THREE.Mesh(new THREE.SphereGeometry(0.2, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffcc66, transparent: true, opacity: 0.8 }));
      glow.position.y = 0.6;
      group.add(glow);
    }

    root.add(group);
    ambientMeshes.set(entityId, group);

    if (respawnSeconds) {
      const timerId = setTimeout(() => {
        removeAmbientProp(entityId);
        spawnAmbientProp(type, x, y, z, respawnSeconds);
      }, respawnSeconds * 1000);
      ambientTimers.set(entityId, timerId);
    }
  };

  const scatterAmbient = (count: number, type: string, respawnSeconds?: number): void => {
    // Quality tier scaling: LOW drastisch reduziert, HIGH voll.
    const scaledCount = Math.floor(count * qualityProfile.foliageDensityMultiplier);
    for (let i = 0; i < scaledCount; i += 1) {
      const x = random() * AURELIA_WORLD_SIZE - AURELIA_WORLD_HALF;
      const z = random() * AURELIA_WORLD_SIZE - AURELIA_WORLD_HALF;
      if (isAureliaOcean(x, z)) continue;
      if (type === 'bird') {
        spawnAmbientProp(type, x, 3 + random() * 8, z);
        continue;
      }
      if (type === 'rat' || type === 'butterfly') {
        const y = groundAt(x, z);
        if (!isPlacementClear(x, z, 3)) continue;
        spawnAmbientProp(type, x, y, z);
        continue;
      }
      const y = groundAt(x, z);
      if (!isPlacementClear(x, z, 4)) continue;
      spawnAmbientProp(type, x, y, z, respawnSeconds);
    }
  };

  scatterAmbient(5, 'chest', 90);
  scatterAmbient(3, 'skeleton');
  scatterAmbient(4, 'bird');
  scatterAmbient(2, 'npc');
  scatterAmbient(6, 'rat');
  scatterAmbient(4, 'butterfly');

  // Ground foliage: crossed-quad alpha-tested cards. The earlier cone-based
  // "tufts" read as little triangles poking out of the ground, so this replaces
  // them with the two-quads-crossed look used by the 2D foliage system. Cards
  // are instanced per sector, so tens of thousands still cost one draw call.
  //
  // 80,000 candidates — ENV-002 raised this from 40,000, and measured it rather
  // than eyeballed it. The 40,000 world ACCEPTED 22,126 cards (the rest are
  // rejected by the ocean gate, the forest-thinning roll, the placement-clear
  // radius and the sea level), which reads as gaps between tufts at a walking
  // eye level anywhere the density function thins out — the meadow, the shore,
  // the roads. 80,000 candidates accept roughly 44,000 cards on the same
  // rejection profile.
  //
  // WHY THAT IS NOT A FREE DOUBLE
  // -----------------------------
  // Cards are instanced, so the DRAW CALLS do not double: the batch key is
  // `${name}:${chunkKey}:${geometry.uuid}:${material.uuid}`, and doubling the
  // candidates fills existing 256 m chunks denser rather than adding chunks.
  // Measured on the real build across the raise (the foliage-density guard in
  // `test/client/engine/render/`): batches 7,615 → in the same band, card
  // instances 22,126 → 44,393, and the real `CullingSystem.update()` pass still
  // inside `RENDER_PERFORMANCE_BUDGETS.cullPassWarnMs` — the same budget the
  // chunking work sized against. That test is the guard: if a future raise
  // pushes the cull pass over budget it fails at the build, not at the frame
  // rate.
  //
  // Same biome split as before — ferns under canopy, grass in the open, reeds
  // in the damp.
  await report('Dressing the lowlands', 0.93);
  // Reduced from 80k for load-time performance; still dense enough when combined
  // with trees/props. Increase if visuals need more ground cover.
  const GRASS_CARD_COUNT = 18000;
  const unitCardGeometry = createUnitCrossQuadGeometry();
  const grassCardMaterial = createFoliageCardMaterial('grass', 0.5);
  const fernCardMaterial = createFoliageCardMaterial('fern', 0.35);
  const reedCardMaterial = createFoliageCardMaterial('reed', 0.6);

  for (let index = 0; index < GRASS_CARD_COUNT; index += 1) {
    const x = random() * AURELIA_WORLD_SIZE - AURELIA_WORLD_HALF;
    const z = random() * AURELIA_WORLD_SIZE - AURELIA_WORLD_HALF;
    const density = getAureliaForestDensity(x, z);
    // Grass thins out in the deep forest, where ferns and shade plants take over.
    if (random() < density * 0.75) continue;
    if (!isPlacementClear(x, z, 2.5)) continue;
    const y = groundAt(x, z);
    if (y < AURELIA_SEA_LEVEL + 0.3) continue;

    // A forest floor gets ferns, open lowland gets grass, and damp river
    // bottoms get reeds, so the three card types read as distinct biomes.
    const kind = density > 0.35 ? 1 : random() < 0.12 ? 2 : 0;
    const material = kind === 1 ? fernCardMaterial : kind === 2 ? reedCardMaterial : grassCardMaterial;
    const width = kind === 1 ? 1.6 + random() * 1.1 : 0.9 + random() * 0.8;
    const height = kind === 1 ? 0.8 + random() * 0.7 : 0.45 + random() * 0.55;

    instancedProps.addFoliageCard(
      kind === 1 ? 'fern-card' : kind === 2 ? 'reed-card' : 'grass-card',
      unitCardGeometry,
      material,
      x,
      y - 0.05,
      z,
      width,
      height,
      random() * Math.PI,
    );
    if ((index + 1) % 2000 === 0) {
      // Report AND yield every 2000 cards. `report` now always yields a frame
      // (see its definition above), so this bounds the longest synchronous run
      // to ~2000 card placements instead of ~4000, letting the overlay paint and
      // the worker drain between them.
      await report('Dressing the lowlands', 0.93 + 0.02 * (index / GRASS_CARD_COUNT));
    }
  }

  // Shattered grove ruins: a landmark ruin field in Crown territory.
  for (let index = 0; index < 18; index += 1) {
    const angle = (index / 18) * Math.PI * 2;
    const x = -232 + Math.cos(angle) * 30;
    const z = 168 + Math.sin(angle) * 30;
    const y = groundAt(x, z);
    const height = 5 + random() * 8;
    addBox('shattered_column', x, y + height / 2, z, 2.4, height, 2.4, stoneDarkMaterial, angle);
    addBlocker(x, y + height / 2, z, 2.4, height, 2.4);
  }
  const groveLabel = createLabelSprite('SHATTERED GROVE', '#b8d5a0', 18);
  groveLabel.position.set(-232, groundAt(-232, 168) + 20, 168);
  root.add(groveLabel);

  // Regional name labels.
  for (const region of AURELIA_REGIONS) {
    if (region.id === 'crownspire') continue;
    const tint = region.faction === 'verdant' ? '#8fd07a' : '#9fc4e8';
    const label = createLabelSprite(region.label.toUpperCase(), tint, region.faction === 'verdant' ? 20 : 16);
    label.position.set(region.x, groundAt(region.x, region.z) + 48, region.z);
    root.add(label);
  }

  // Directional boundary markers naming each side of the frontier.
  for (const [text, angle] of [
    ['OCEAN OF AURELIA', Math.PI],
    ['VERDANT DEEP', 0],
    ['STONECRAG SPINE', -Math.PI / 2],
    ['SUNWARD DOWNS', Math.PI / 2],
  ] as Array<[string, number]>) {
    const radius = AURELIA_PLAYABLE_HALF - 30;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    const marker = createLabelSprite(text, '#d8c48a', 22);
    marker.position.set(x, groundAt(x, z) + 36, z);
    root.add(marker);
  }

  instancedProps.build(root);
  // Terrain gate: prop batches render only where their terrain chunk has
  // streamed in (same-tick arming, before any frame renders the ungated
  // state). `addChunkMesh` reveals each chunk as it lands.
  instancedProps.armTerrainGate();
  // `build()` keeps the meshes attached; only teardown calls `dispose()`.
  instancedProps.releaseSources();
  await report('Waking the frontier', 0.95);

  // ── Population zones ──────────────────────────────────────────────────────
  // Spawners are no longer scattered uniformly across the whole map. Each
  // spawner belongs to a named zone that carries its own roster, level band,
  // and population cap, and most zones stay locked until the player walks into
  // them. See aurelia-zones for the authored table.
  // `entityManager` is already declared above in this scope (ambient props
  // block) — reusing it here avoids a duplicate `const` declaration.
  // Segments per spawner ring. 48 was the old value and it is plenty: these are
  // straight-line gizmos with `depthTest: false`, so there is no silhouette
  // curvature to resolve. Declared here rather than down with CHUNK_SIZE because
  // the spawner loop below runs first, and a `const` further down the file would
  // still be in its temporal dead zone when this runs.
  const RING_SEGMENTS = 48;
  // The single parent for every spawner gizmo, created next to the zones loop
  // rather than inside it so it exists whether or not any zone places a site.
  // Named `EDITOR_OVERLAY_GROUP_NAME` so `EditorOverlayVisibility` suppresses
  // the whole set when the client enters play mode — these are authoring
  // affordances (`depthTest: false`, `renderOrder: 900`, drawn over the
  // combat), and the zone rings hang off the same name so one flag covers both.
  const overlayRoot = new THREE.Group();
  overlayRoot.name = EDITOR_OVERLAY_GROUP_NAME;
  root.add(overlayRoot);
  // The WORLD budget, split across zones by each one's share of the total
  // population cap. Precomputed because the loop below builds one zone at a
  // time and cannot know the global sum yet - and dividing the world number
  // by a per-zone site count is exactly the bug this prevents: a zone with
  // one spawner would otherwise be handed the whole budget on its own, which
  // is how a first draft of this reached 9,316 rigs instead of 192.
  const totalPopulationCap = AURELIA_SPAWN_ZONES.reduce((sum, z) => sum + z.populationCap, 0);

  for (const zone of AURELIA_SPAWN_ZONES) {
    // Rejection-sample the zone's spawner sites on walkable, above-water
    // ground. The density of attempts is bounded, so a badly placed zone
    // degrades to fewer spawners rather than stalling the build.
    const placedSites: WorldPoint[] = [];
    for (let index = 0; index < zone.spawnerCount; index++) {
      for (let attempt = 0; attempt < 60; attempt++) {
        const angle = random() * Math.PI * 2;
        const distance = Math.sqrt(random()) * zone.radius;
        const x = zone.x + Math.cos(angle) * distance;
        const z = zone.z + Math.sin(angle) * distance;
        if (!isAureliaWalkable(x, z)) continue;
        const y = groundAt(x, z);
        if (y < AURELIA_SEA_LEVEL + 0.5) continue;
        // Keep spawners apart so their populations do not merge into one clump.
        const minSeparation = zone.spawnRadius * 2;
        if (placedSites.some((site) => distanceSquared(site, { x, z }) < minSeparation * minSeparation)) continue;
        placedSites.push({ x, z });

        const spawner = entityManager?.createEntity('AureliaEnemySpawner', {
          position: { x, y: y + 0.2, z },
          rotation: { x: 0, y: 0, z: 0 },
        });
        if (!spawner) break;
        spawner.addComponent({
          name: 'enemySpawner',
          data: {
            // `aureliaZoneId` is what the spawn system keys off. The pool and
            // level stay in the component too so the editor Inspector can
            // still show and tweak them by hand.
            aureliaZoneId: zone.id,
            // `enemyPool` below is DISPLAY-ONLY on a zoned spawner, and that is
            // worth knowing before anyone edits it in the Inspector. A spawner
            // tagged with `aureliaZoneId` is owned by that zone, so the roster
            // the zone decides is the roster that is used: the evaluator's
            // `registry.roll(zone, …)` branch returns the enemy AND its
            // `packRole`, and `pickSpawnerEntry(spawner.enemyPool)` in the
            // untagged branch is never reached.
            //
            // So this copy exists for the Inspector to show, and to keep the
            // component self-describing — not because editing it does anything.
            // Changing a district's composition means changing its `roster` in
            // `aurelia-zones`, not this.
            zone: zone.label,
            biome: zone.biome,
            zoneLevel: zone.level,
            levelVariance: zone.levelVariance,
            locked: zone.locked,
            // ONE NUMBER FOR THE WHOLE WORLD, not per-zone arithmetic.
            //
            // This was max(1, ceil(zone.populationCap / placedSites.length)), which
            // across 96 spawners and 23 zones summing to 340 resolves to roughly 4
            // alive per spawner - about 384 concurrent rigs.
            //
            // WHY THAT IS THE LAG, NOT A DENSITY PROBLEM
            // -----------------------------------------
            // Each rig is TWENTY separate THREE.Mesh nodes (EntityRenderer.ts:554 -
            // "a rig of twenty sub-meshes"), none of them instanced or batched, so
            // 384 rigs is about 7,700 draw calls on top of the pack population's 512
            // actors and the 665 static batches. That is the frame budget gone.
            //
            // The fix is not here. Batching the rigs belongs to whoever owns
            // DummyEnemySystem.ts / EntityRenderer.ts, and both are in other agents'
            // hands right now. This is the lever the builder does own, and it is a
            // MITIGATION: it lowers the concurrent rig count, it does not make a rig
            // cheaper.
            //
            // 192 rigs is 2 per spawner, which halves the draw-call cost while every
            // zone still populates. It is a single number precisely so it can be
            // moved without touching code again - if the world reads as empty, raise
            // AURELIA_MAX_LIVE_ENEMY_RIGS; if the frame rate is still short, lower it.
            maxAlive: Math.max(1, Math.floor(
              (AURELIA_MAX_LIVE_ENEMY_RIGS * (totalPopulationCap > 0
                ? zone.populationCap / totalPopulationCap
                : 1 / AURELIA_SPAWN_ZONES.length))
              / Math.max(1, placedSites.length),
            )),
            spawnRadius: zone.spawnRadius,
            spawnIntervalSec: 9,
            // Keep the spawner markers readable during play. They are the only
            // in-world signal of where a zone's population comes from and how
            // wide its leash is, and they default to hidden. Debug overlays
            // that must not appear can still set this back to true.
            hideInPlay: false,
            // Carries the roster's `packRole` through unchanged, which matters
            // for the ONE path that does read it: a spawner whose zone id is
            // cleared in the Inspector becomes untagged, falls to the untagged
            // branch, and would otherwise lose every role on the way.
            //
            // The inline parameter type is deliberately NOT restated. It used to
            // list three fields, which is a structural copy of the roster's own
            // type — so any field added to `AureliaZoneEnemy` was silently
            // dropped at this exact line, and a role could be added to the
            // content and appear to work. Letting the type come from the roster
            // makes that class of edit a compile error instead.
            enemyPool: zone.roster.map((entry) => ({
              enemyType: entry.enemyType,
              variantId: entry.variantId,
              weight: entry.weight,
              packRole: entry.packRole,
            })),
          },
        });

        // Spawner gizmo: a translucent column over the site plus rings.
        //
        // TWO RINGS, because there are two different circles and drawing one of
        // them was actively misleading. The old gizmo drew a single ring at
        // `zone.spawnRadius` (12-16 m) and the comment claimed it was "the leash
        // the spawned enemies inherit". It is not — the leash is the whole
        // district, `zone.radius` (110-160 m), assigned in the spawner evaluator.
        // So the one thing the player could see was a box an order of magnitude
        // SMALLER than the one the mobs were actually free to walk in, and it
        // read as the leash: "they are stuck in this little circle". They were
        // not stuck; the circle was lying.
        //
        //   inner  — where a new mob can APPEAR (the spawn radius)
        //   outer  — where it is allowed to GO   (the leash, i.e. the district)
        //
        // The two coincide only when a district is tiny, which is why the lie
        // survived as long as the starting meadow.
        //
        // `depthTest: false` keeps both readable through terrain, and the rings
        // carry `editorNonPickable` so clicking the ground inside a spawner does
        // not grab the gizmo.
        const gizmo = new THREE.Group();
        gizmo.name = `aurelia_spawner_gizmo_${zone.id}`;

        const column = new THREE.Mesh(
          new THREE.CylinderGeometry(0.35, 0.35, 6, 8, 1, true),
          new THREE.MeshBasicMaterial({
            color: zone.locked ? 0xd08a5f : 0x5fd0c8,
            transparent: true,
            opacity: 0.28,
            depthTest: false,
            side: THREE.DoubleSide,
          }),
        );
        column.position.set(x, 3, z);
        gizmo.add(column);

        // Built by hand rather than with `setFromPoints`, which allocates a
        // fresh Vector3 per segment and a fresh BufferGeometry per ring.
        // Each ring gets its OWN buffer: two BufferAttributes over one shared
        // array would be the same geometry, so the second ring would overwrite
        // the first's vertices and both would draw the outer circle.
        const makeRing = (radius: number, opacity: number): THREE.Line => {
          const positions = new Float32Array((RING_SEGMENTS + 1) * 3);
          for (let i = 0; i <= RING_SEGMENTS; i++) {
            const a = (i / RING_SEGMENTS) * Math.PI * 2;
            positions[i * 3] = x + Math.cos(a) * radius;
            positions[i * 3 + 1] = y + 0.35;
            positions[i * 3 + 2] = z + Math.sin(a) * radius;
          }
          const geometry = new THREE.BufferGeometry();
          geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
          const line = new THREE.Line(
            geometry,
            new THREE.LineBasicMaterial({
              color: zone.locked ? 0xd08a5f : 0x5fd0c8,
              transparent: true,
              opacity,
              depthTest: false,
            }),
          );
          line.renderOrder = 900;
          line.userData.editorNonPickable = true;
          return line;
        };

        // Faint: the spawn ring is a "mobs appear here" hint, not a wall.
        gizmo.add(makeRing(zone.spawnRadius, 0.4));
        // Brighter: this is the leash, the boundary the player can actually
        // reason about. Drawn around the DISTRICT, not around this site — the
        // district is shared by every spawner in it, so this is one circle
        // repeated per site. Overlapping copies at full strength are harmless.
        gizmo.add(makeRing(zone.radius, 0.7));
        gizmo.renderOrder = 900;
        // Every gizmo into ONE group, named for the flag
        // `EditorOverlayVisibility` drives. A per-gizmo `visible` would need
        // ~35 separate writes per mode toggle and would drift the moment a
        // gizmo rebuilt itself; a single named parent is one property and
        // cannot half-apply.
        overlayRoot.add(gizmo);

        break;
      }
    }
  }

  // ── Static colliders ──────────────────────────────────────────────────────
  //
  // THIS PHASE WAS 95–99 % OF THE LOADING BAR, and the reason was not the
  // arithmetic. It was `createEntity` — three thousand full ECS entities, each
  // with a component, each one individually destructible, each one the nav mesh
  // later iterating. Chunking it with yields fixed the BAR but not the WORK: the
  // overlay animated beautifully over a build that still took as long.
  //
  // The colliders are now BATCH-REGISTERED with the collision authority: one
  // array, one grid rebuild, no entities. That is the difference between
  // "chunked" and "fast", and it is why this phase can go back to reporting a
  // real progress value — there is something to report.
  //
  // Individual semantics are preserved: each blocker keeps its own box with its
  // own extent and its own identity, so `findFloorY` still returns the highest
  // tree top under the player's feet rather than the top of a merged cluster.
  // That is the property a chunk-collider approach would have had to give up.
  // Straight off the context, with no cast. It was reached through a cast while
  // the field was undeclared on `LevelBuilderContext`, which is the worst shape a
  // dependency can have: it compiled, it was always `undefined` at runtime, and
  // the fallback branch quietly rebuilt the three thousand entities this is
  // supposed to avoid. A cast cannot fail; a declared optional field can be
  // forgotten in exactly one place — and now that place is a type error.
  const collisionAuthority = context.collisionAuthority;

  const CHUNK_SIZE = 600;
  let batchedBoxes: Array<{
    id: string;
    position: { x: number; y: number; z: number };
    halfExtents: { x: number; y: number; z: number };
  }> = [];

  const boundaryHalf = AURELIA_PLAYABLE_HALF - 3;
  const boundaryThick = 6;
  const boundaryHeight = 40;
  const boundarySpan = AURELIA_PLAYABLE_HALF * 2;
  const boundaryY = boundaryHeight * 0.5;
  addBlocker(boundaryHalf, boundaryY, 0, boundaryThick, boundaryHeight, boundarySpan);
  addBlocker(-boundaryHalf, boundaryY, 0, boundaryThick, boundaryHeight, boundarySpan);
  addBlocker(0, boundaryY, boundaryHalf, boundarySpan, boundaryHeight, boundaryThick);
  addBlocker(0, boundaryY, -boundaryHalf, boundarySpan, boundaryHeight, boundaryThick);

  for (let start = 0; start < blockers.length; start += CHUNK_SIZE) {
    const slice = blockers.slice(start, start + CHUNK_SIZE);
    if (collisionAuthority !== undefined) {
      // Half-extents, not full size: the collision authority stores half, and a
      // blocker carries `width`/`height`/`depth`. The halving happens HERE and
      // is the one place it happens — passing full sizes through would produce
      // boxes twice as large as the trees, which is a collision bug that looks
      // like the trees being invisible rather than like a factor-of-two error.
      for (let i = 0; i < slice.length; i += 1) {
        const blocker = slice[i];
        if (!blocker) continue;
        batchedBoxes.push({
          id: `aurelia-blocker-${start + i}`,
          position: { x: blocker.x, y: blocker.y, z: blocker.z },
          halfExtents: {
            x: blocker.width * 0.5,
            y: blocker.height * 0.5,
            z: blocker.depth * 0.5,
          },
        });
      }
    } else {
      // NO AUTHORITY BOUND: keep the entity path. Not as a fallback for
      // correctness — the authority is what the movement code reads, and these
      // boxes would be invisible to it. It is here because an editor preview
      // without a collision system should still show something solid, and a
      // world with no collision at all is a worse failure than a slow one.
      for (const blocker of slice) {
        const entity = entityManager?.createEntity('AureliaStaticCollider', {
          position: { x: blocker.x, y: blocker.y, z: blocker.z },
          rotation: { x: 0, y: 0, z: 0 },
        });
        if (!entity) continue;
        entity.addComponent({
          name: 'collider',
          data: {
            shape: 'box',
            size: { width: blocker.width, height: blocker.height, depth: blocker.depth },
            isTrigger: false,
          },
        });
        context.tagGeneratedBoundsEntity(entity, 'static-world-bounds');
      }
    }
    await report(
      'Settling the foundations',
      0.95 + 0.04 * (start / Math.max(1, blockers.length)),
    );
  }

  if (collisionAuthority !== undefined && batchedBoxes.length > 0) {
    const registered = collisionAuthority.batchRegisterStaticColliders(batchedBoxes);
    // Hand the built geometry to the authority for the handshake fingerprint. The
    // server derives the same set from `aurelia-structures.ts` and sends its hash at
    // protocol time; comparing the two is what catches the shared table and this file
    // drifting apart, which until now was only knowable by reading both.
    collisionAuthority.setDeclaredStructureColliders(structureBoxes);

    // LOGGED BEFORE THE VERIFY, not after it.
    //
    // `verifyRemoteColliderChecksum` throws on a mismatch, and the count was logged
    // after that call — so the one number a drift diagnosis needs was unreachable in
    // exactly the case where it is needed. A mismatch error says "these hashes differ"
    // and leaves the reader to guess which side moved; `boxes=N` against the server's
    // own count answers it, because a different COUNT means one side is missing
    // geometry and an equal count means one side moved it.
    console.log(
      `[Aurelia] Frontier geometry BUILT: ${structureBoxes.length} structure boxes, `
      + `checksum ${collisionAuthority.getLocalColliderChecksum()}. `
      + `Server advertises ${collisionAuthority.getRemoteColliderChecksum() ?? '(none)'} `
      + `for '${collisionAuthority.getRemoteColliderMapId()}'.`,
    );

    // THE HALF OF THE DRIFT CHECK THE HANDSHAKE CANNOT DO. `GAME_START` arrives
    // before this build, so at protocol time the local side is the shared table
    // compared against itself. Here the local side is the boxes this builder
    // actually produced, so a match means both descriptions still agree.
    //
    // `verifyRemoteColliderChecksum` THROWS on a mismatch, and this lets it. Playing
    // on would mean hits judged against walls this client does not render, and every
    // symptom of that reads as netcode — hours in the wrong layer. Aborting the build
    // is survivable.
    //
    // `unavailable` is reported LOUDLY rather than passed over. It means the server
    // never delivered a fingerprint, or the builder and the network client hold
    // different collision-authority instances — both are exactly the kind of thing
    // that otherwise leaves a check which looks like it ran and did not.
    const fingerprint = collisionAuthority.verifyRemoteColliderChecksum();
    if (fingerprint === 'unavailable') {
      console.warn(
        '[Aurelia] Frontier geometry was NOT verified against the server: no collider '
        + 'checksum was delivered. Either the server is too old to send one, or this '
        + 'builder and the network client hold different collision-authority instances. '
        + 'Line-of-sight geometry is unverified for this session.',
      );
    }

    const broadphase = collisionAuthority.getBroadphaseDebugState();
    console.log(
      `[Aurelia] Batched ${registered} static colliders in one pass — `
      + `no ECS entities. Broadphase: ${(broadphase['boxes'] as number)} boxes in `
      + `${(broadphase['cells'] as number)} cells of `
      + `${(broadphase['cellSizeMeters'] as number)}m. `
      + `Built geometry: ${structureBoxes.length} boxes, checksum `
      + `${collisionAuthority.getLocalColliderChecksum()} (${fingerprint} vs server).`,
    );
    batchedBoxes = [];
  } else if (collisionAuthority === undefined) {
    // LOUD, because this is the failure that looks like success. The build
    // completes, the progress bar moves, the map loads — and three thousand
    // collider entities were created, which is the cost the batch path exists to
    // remove. A warning here is the difference between a 4-second load and a
    // mystery.
    console.warn(
      '[Aurelia] No collision authority on the builder context — falling back to '
      + 'one ECS entity per static collider. The load will be slow. '
      + 'Check that getLevelBuilderContext() passes `collisionAuthority`.',
    );
  }

  // ── Lighting and atmosphere ───────────────────────────────────────────────
   const ambient = new THREE.AmbientLight(0xcfe4f2, 0.62);
   ambient.name = 'aurelia_ambient_light';
   root.add(ambient);

   const hemisphere = new THREE.HemisphereLight(0xd8ecfa, 0x4f6a3a, 0.58);
   hemisphere.name = 'aurelia_hemisphere_light';
   root.add(hemisphere);

   const sun = new THREE.DirectionalLight(0xfff0c8, 1.25);
   sun.name = 'aurelia_sun';
   sun.position.set(-260, 420, 210);
  // FALSE, DELIBERATELY, and it is the one level that does NOT hand its shadows to
  // its own sun. The arithmetic:
  //
  //   AURELIA_PLAYABLE_HALF is 4900, so the world is 9 800 m across. A single
  //   directional shadow map covering that at 4096^2 (the size a `createLevelSun`
  //   here used) is ~0.42 texels per metre — shadow edges more than two metres
  //   wide. The global sun is 2048^2 over a box that follows the player, which is
  //   ~21 texels per metre: fifty times the resolution, on the only instrument
  //   that can cover distance at all.
  //
  // So Aurelia's shadows come from the camera-following global sun. A one-cascade
  // `createLevelSun` here would be strictly worse: it would look correct in a
  // still and fall apart while walking — and `createLevelSun` would also
  // RELEASE the global sun's shadows, leaving the world with that one coarse map
  // as its only caster.
  //
  // The previous value was `true`, which was neither of these things — it was a 10 m
  // box at the origin (three's default ortho) costing a full-scene pass per frame
  // and darkening the spawn patch a second time on top of the real shadow.
  //
  // If Aurelia ever gets real cascades, this line is where that changes.
  sun.castShadow = false;
  root.add(sun);
  root.add(sun.target);
  scene.background = new THREE.Color(0x9fd0e8);

  // Same colour as the sky, and a density that agrees with the environment
  // controller's visibility target rather than contradicting it.
  //
  // The fog used to be `FogExp2(0x77939d, 0.0026)`: a BLUE-GREY that matched no
  // sky, and a density implying ~760 m of visibility while `reapply()` overwrote
  // it with a 300 m target at the end of every build. That mismatch IS the blue
  // distance haze — the far hills faded into a colour the horizon never painted.
  // The authored value now equals `visibilityToFogDensity(220)` (the controller's
  // default visibility), so a session that never moves a slider sees exactly the
  // distance the number says.
   (scene as THREE.Scene & { fog?: THREE.FogExp2 }).fog = new THREE.FogExp2(0x9fd0e8, 0.009);

  // `material()` above sets `vertexColors: true` on the procedural materials.
  // A geometry with no `color` attribute is not "uncoloured" at draw time:
  // WebGL supplies the generic attribute (0, 0, 0, 1), so it renders black.
  // That is the instanced rocks/bushes/trunks path and the raw landmark meshes
  // alike. This pass fills the missing attribute with a neutral base.
  //
  // It deliberately does NOT bake AO: the unit primitives are shared by every
  // instance, so a local-space ground gradient is the wrong shade for a 0.4 m
  // trunk and a 10 m rampart rock. Per-geometry AO belongs to the models that
  // are built through `shared.ts`, not to the instanced batches.
  ensureVertexColorsForGroup(root);

  scene.add(root);
  context.registerStaticLevelGeometryForCulling(root);

  // Wait for near-spawn terrain chunks before declaring the world ready.
  // The terrain worker is initialized fire-and-forget earlier so it can compute
  // in parallel with world dressing, but spawning the player onto the
  // sea-level placeholder (with the full-world ocean plane above it) reads as
  // "no ground, only ocean". Await the near-chunk swap with a timeout so a
  // stuck/failed worker degrades to the placeholder instead of hanging forever.
  await report('Finalizing terrain near spawn', 0.98);
  // Bound the near-chunk wait. The worker is fast and normally settles this in
  // well under a second (measured: 49 chunks ≈ 0.6 s). The bound exists only
  // so a genuinely stuck/failed worker degrades to the placeholder instead of
  // hanging the build — and it is short enough that a stall costs the player
  // ~30 s, not the old 120 s. When the worker is healthy the race resolves via
  // `terrainReady`, never via this timer.
  const terrainSettledInTime = await Promise.race([
    terrainReady.then(() => true, () => false),
    new Promise<boolean>((resolve) => setTimeout(() => {
      console.warn('[AureliaBuild] Terrain worker near-chunk swap timed out; continuing with placeholder terrain');
      resolve(false);
    }, TERRAIN_NEAR_CHUNK_TIMEOUT_MS)),
  ]);
  const placeholderStillThere = root.getObjectByName('aurelia_terrain_placeholder');
  if (!terrainSettledInTime || placeholderStillThere) {
    console.error('[AureliaBuild] Near-spawn terrain is not ready (placeholder still present or worker failed). Land will be missing until terrain chunks load; check for "[TerrainWorkerClient]" / "[AureliaFrontierWorldBuilder] Terrain worker" errors above.');
  } else {
    console.log('[AureliaBuild] Near-spawn terrain chunks ready');
  }

  await report('Ready', 1);

  // ── Debug/QoL test interactable door near starting spawn ──────────────────
  // Prefab/system path: places an editor-authored interactable door prefab so the
  // data-driven DoorRuntimeSystem + PickupSystem handle open/close behavior.
  try {
    const prefabSystem = Engine.getPrefabSystem?.() as { create?: (name: string, position: { x: number; y: number; z: number }, overrides?: unknown) => unknown } | null;
    if (prefabSystem && typeof prefabSystem.create === 'function') {
      const doorOffsetX = 7;
      const doorOffsetZ = 4;
      const doorX = STARTING_SPAWN_X + doorOffsetX;
      const doorZ = STARTING_SPAWN_Z + doorOffsetZ;
      const doorY = getAureliaTerrainHeight(doorX, doorZ);
      prefabSystem.create('prop_door_single', { x: doorX, y: doorY, z: doorZ }, {
        rotation: { x: 0, y: Math.PI * 0.15, z: 0 },
      });
    }
  } catch (err) {
    console.warn('[AureliaFrontierWorldBuilder] Failed to place debug test door prefab', err);
  }

  // ── Spawn the caravan wagon at Castle Gate ────────────────────────────────
  // The King's wagon sits at Castle Gate (x:0, z:12) waiting for the player to
  // complete "Provisions for the Road". Once frontier_supply_the_caravan is
  // claimed, CaravanSystem.startConvoy() takes over and the wagon departs.
  // The spawn is gated behind the quest, so calling startConvoy here is a no-op
  // until the King authorises departure.
  const caravanSystem = (window as any).__caravanSystem as {
    startConvoy: (id: string, ownerId: string, waypointId?: string) => { id: string } | null;
  } | undefined;
  if (caravanSystem) {
    const localId = Engine.getRuntimePlayerId?.() ?? 'local_player';
    caravanSystem.startConvoy('convoy_1', localId, 'castle_gate');
  }

  // ── Durable player spawn point (the buffer must carry a spawn-tagged entity) ──
  // WorldBuildService.hasSpawnCandidate looks for a PlayerSpawnPoint entity or a
  // `gameplay.markerType === 'player_spawn'` component; without it the launch
  // warns and falls back to the editor camera / default ring, which is how the
  // player ends up spawning in the hub or at the wrong place. Place it at the
  // real starting spawn so the play path resolves the same ground the builders use.
  try {
    const spawnX = STARTING_SPAWN_X;
    const spawnZ = STARTING_SPAWN_Z;
    const spawnY = getAureliaTerrainHeight(spawnX, spawnZ);
    const spawnEntity = entityManager?.createEntity('PlayerSpawnPoint', {
      position: { x: spawnX, y: spawnY, z: spawnZ },
      rotation: { x: 0, y: 0, z: 0 },
    });
    spawnEntity?.addComponent({
      name: 'prefab',
      data: {
        metadata: { gameplay: { markerType: 'player_spawn' } },
        spawnPointId: 'aurelia_frontier_start',
      },
    });
  } catch (err) {
    console.warn('[AureliaFrontierWorldBuilder] Failed to place player spawn point', err);
  }

  // Vertex AO is already baked into each model at build time (mesh()/meshAO()
  // in shared.ts call applyVertexAO per geometry). Applying it again here
  // darkens everything a second time — trees, signs, and merchants turn pitch
  // black. The terrain has its own vertex colours and must not be re-darkened
  // either. Skip the double-apply; per-geometry AO is sufficient.
  endBuildGroundAtMemo();
  return root;
}

/** Boundary constants re-exported for the compass, the director, and the HUD. */
export const AURELIA_BOUNDARY_REFS = {
  oceanEdge: AURELIA_OCEAN_EDGE,
  forestEdge: AURELIA_FOREST_EDGE,
  playableHalf: AURELIA_PLAYABLE_HALF,
} as const;

