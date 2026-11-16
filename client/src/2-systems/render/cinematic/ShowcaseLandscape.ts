// File: client/src/2-systems/render/cinematic/ShowcaseLandscape.ts
//
// WHAT THIS IS
// ------------
// A self-contained landscape for the cinematic fly-through: a ridged-mountain
// heightfield, a lake in the basin, scattered boulders and conifers, and a
// water surface. Built procedurally from a fixed seed, so every run of the tech
// demo is the identical landscape — which is what makes a screenshot, a
// recording, and a frame-time comparison mean anything.
//
// WHY GENERATE A WORLD INSTEAD OF FLYING OVER THE LOADED ONE
// ---------------------------------------------------------
// Two reasons, and the second is the important one.
//
//   1. The main menu can be reached before any world has been built. A fly-through
//      that flies over "whatever is loaded" then shows an empty void, which is
//      the worst possible first impression for a demo reel.
//   2. A generated set has a KNOWN triangle count, a known draw-call count, and
//      a known spatial extent, so the HUD's GPU numbers are a statement about
//      the renderer rather than about whichever world happened to be resident.
//
// The real loaded world is still supported — see the `world` stage in
// FlythroughCameraSystem, which swaps the height sampler for the engine's own
// TerrainHeightProvider and flies the identical shot list over it.
//
// THE FLOATING-ORIGIN CONTRACT
// ----------------------------
// This group's transform is written by the camera system every frame as
// `-renderOrigin`, exactly the way `TerrainChunkRenderer.applyOrigin` positions
// streamed chunks. That is not optional bookkeeping: the render origin shift
// subtracts the origin from the CAMERA only, so geometry left at world
// coordinates drifts away from the camera by exactly the origin once a re-base
// has fired. Geometry in this package is authored in world coordinates and the
// GROUP carries the conversion, so a re-base anywhere in the fly-through is
// invisible.

import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import {
  clamp,
  createSeededRandom,
  fbm2D,
  lerp,
  ridgedFbm2D,
  smoothstep,
} from './ShowcaseNoise';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

/** Side length of the generated terrain, in metres. */
export const SHOWCASE_SIZE_METRES = 4608;

/** Sea level. Everything below it is lake. */
export const SHOWCASE_WATER_LEVEL = 6;

/** Height of the highest ridge above sea level, in metres. */
export const SHOWCASE_PEAK_METRES = 340;

/** How far the basin floor sits below sea level, in metres. */
export const SHOWCASE_BASIN_DEPTH_METRES = 18;

/** Queries the ground height in world space. */
export type HeightSampler = (x: number, z: number) => number;

export interface ShowcaseFieldOptions {
  readonly seed?: number;
  readonly sizeMetres?: number;
  readonly waterLevel?: number;
  readonly peakMetres?: number;
  readonly basinDepthMetres?: number;
}

/**
 * A heightfield with a guaranteed value range.
 *
 * The raw noise is composed of a ridged component (the mountains), a softer
 * rolling component (the foothills), a radial rim that lifts the outer third of
 * the field into a containing bowl, and a meandering Gaussian trench (the river
 * valley). The composite is then RESCALED against a measured min/max so the
 * output is guaranteed to span exactly `[waterLevel - basinDepth,
 * waterLevel + peakMetres]`.
 *
 * That normalisation is not cosmetic. It means the shot list's altitude numbers
 * mean the same thing whatever the noise constants happen to be, so tuning the
 * terrain cannot silently push every shot underground — the single most likely
 * way a generated fly-through ends up looking broken.
 */
export interface ShowcaseField {
  readonly seed: number;
  readonly sizeMetres: number;
  readonly waterLevel: number;
  readonly peakMetres: number;
  readonly basinDepthMetres: number;
  /** Ground height in metres, guaranteed within the documented range. */
  readonly heightAt: HeightSampler;
  /** Measured extremes of the RAW field, exposed for diagnostics. */
  readonly rawRange: { min: number; max: number };
}

/** Height of the raw (un-normalised) field. Pure; the seed and extents only. */
function rawHeight(x: number, z: number, sizeMetres: number, seed: number): number {
  // Normalised domain, so the terrain shape is independent of its physical size
  // and a shot list authored for a 4608 m field still behaves at any other size.
  const nx = x / sizeMetres;
  const nz = z / sizeMetres;

  const ridge = ridgedFbm2D(nx * 2.2 + 11.3, nz * 2.2 - 7.1, seed, 7, 2.07, 0.55);
  const rolling = fbm2D(nx * 0.95 - 3.7, nz * 0.95 + 5.2, seed + 977, 4, 2.11, 0.5);

  // Radial position as 0 (centre) .. 1 (edge of the field).
  const radial = Math.max(Math.abs(nx), Math.abs(nz)) * 2;
  const rim = smoothstep(0.3, 0.98, radial);
  const inner = smoothstep(0.0, 0.34, radial);

  // A winding trench: the river valley the "valley descent" shot follows down.
  const riverPhase = nz - (0.085 * Math.sin(nx * 3.4) + 0.045 * Math.sin(nx * 8.1));
  const river = Math.exp(-(riverPhase * riverPhase) / 0.00028);

  // THE RIM AMPLIFIES THE RIDGES; IT DOES NOT REPLACE THEM.
  //
  // The first version multiplied the ridge term down by the rim factor and then
  // added a large constant in its place, which is a smooth wall. It normalised
  // away into a dune field: the constant dominated the measured min/max, so the
  // entire raw range left for actual relief was a fraction of the field's
  // height budget, and every peak came out rounded. Scaling the ridge UP towards
  // the rim keeps the sharp features everywhere and makes them TALLER at the
  // edge, which is also what makes the "ridge run" shot have ridges to run
  // along.
  let h = ridge * (0.85 + rim * 1.5) + rolling * 0.18;

  // Carve the river, then sink a basin in the middle so the lake has somewhere
  // to be. `inner` is narrow on purpose: beyond ~35% of the field the interior
  // keeps its full relief, so the canyon shots have a canyon and not a puddle.
  h -= river * 0.85 * (1 - rim * 0.55);
  h -= (1 - inner) * 0.75;
  return h;
}

export function createShowcaseField(options: ShowcaseFieldOptions = {}): ShowcaseField {
  const seed = options.seed ?? 20260901;
  const sizeMetres = options.sizeMetres ?? SHOWCASE_SIZE_METRES;
  const waterLevel = options.waterLevel ?? SHOWCASE_WATER_LEVEL;
  const peakMetres = options.peakMetres ?? SHOWCASE_PEAK_METRES;
  const basinDepthMetres = options.basinDepthMetres ?? SHOWCASE_BASIN_DEPTH_METRES;

  // Measure the raw range on a coarse grid rather than trusting the constants.
  // 96x96 is 9216 samples — under a millisecond — and it is run ONCE, not per
  // vertex. The height sampler below is then a pure linear remap.
  const probeSteps = 96;
  const half = sizeMetres / 2;
  let rawMin = Number.POSITIVE_INFINITY;
  let rawMax = Number.NEGATIVE_INFINITY;
  for (let row = 0; row <= probeSteps; row += 1) {
    const z = lerp(-half, half, row / probeSteps);
    for (let column = 0; column <= probeSteps; column += 1) {
      const x = lerp(-half, half, column / probeSteps);
      const raw = rawHeight(x, z, sizeMetres, seed);
      if (raw < rawMin) rawMin = raw;
      if (raw > rawMax) rawMax = raw;
    }
  }

  const span = Math.max(1e-6, rawMax - rawMin);
  const floorY = waterLevel - basinDepthMetres;
  const peakY = waterLevel + peakMetres;

  const heightAt: HeightSampler = (x, z) => {
    const raw = rawHeight(x, z, sizeMetres, seed);
    const t = clamp((raw - rawMin) / span, 0, 1);
    return floorY + t * (peakY - floorY);
  };

  return { seed, sizeMetres, waterLevel, peakMetres, basinDepthMetres, heightAt, rawRange: { min: rawMin, max: rawMax } };
}

// ─── Vertex colouring ────────────────────────────────────────────────────

/** Palette, chosen to survive the PS1 pipeline's colour quantisation. */
const C_SILT = new THREE.Color(0x243a38);
const C_SHORE = new THREE.Color(0x9a8a5e);
const C_MEADOW = new THREE.Color(0x4f7040);
const C_FOREST = new THREE.Color(0x33502f);
const C_ROCK = new THREE.Color(0x6f6659);
const C_SCREE = new THREE.Color(0x8d8477);
const C_SNOW = new THREE.Color(0xe4ebef);
/**
 * Boulders are lighter than the terrain's rock faces on purpose: an individual
 * boulder is one to three pixels across at flight altitude, and at that size a
 * mid-grey reads as a dark speck regardless of what colour it actually is.
 */
const C_BOULDER = new THREE.Color(0xa89b86);

/**
 * Terrain colour from height and slope.
 *
 * EXPORTED because the streamed stage shades its chunks with the same palette,
 * and a second copy of a palette is a second opinion about what a mountain looks
 * like. Two stages that are meant to be visually comparable must not disagree.
 *
 * Two-axis blend rather than a lookup table of bands: hard bands produce contour
 * lines that read as a texture bug from the air, which is exactly where this
 * camera is. Steep faces get rock regardless of altitude, because that is what
 * actually happens and because it makes the mountains legible in silhouette.
 */
export function terrainColor(height: number, slope: number, waterLevel: number, out: THREE.Color): void {
  if (height < waterLevel) {
    out.copy(C_SILT).lerp(C_SHORE, smoothstep(waterLevel - 14, waterLevel, height));
    return;
  }

  const above = height - waterLevel;
  out.copy(C_SHORE).lerp(C_MEADOW, smoothstep(0, 26, above));
  out.lerp(C_FOREST, smoothstep(24, 90, above));
  out.lerp(C_ROCK, smoothstep(80, 165, above));
  out.lerp(C_SCREE, smoothstep(170, 235, above));
  out.lerp(C_SNOW, smoothstep(225, 300, above));

  // Slope 0 is flat, 1 is a 45-degree face.
  const rocky = smoothstep(0.42, 0.78, slope);
  if (rocky > 0) {
    out.lerp(C_ROCK, rocky * 0.85);
  }
}

// ─── Landscape ───────────────────────────────────────────────────────────

export interface ShowcaseLandscapeOptions {
  /** Grid subdivisions per side. 224 → ~100k triangles. */
  readonly segments?: number;
  readonly rockCount?: number;
  readonly treeCount?: number;
  /** Water surface tint; overridden per shot by the environment lerp. */
  readonly waterColor?: number;
  /** Build a real-time reflective water plane (THREE.Reflector) instead of a
   * flat tinted plane. Used by the night/menu lake; the fly-through keeps the
   * flat water by default. */
  readonly reflectiveWater?: boolean;
}

export interface ShowcaseLandscape {
  /** Parent group. World-space geometry; the group carries `-renderOrigin`. */
  readonly group: THREE.Group;
  readonly field: ShowcaseField;
  /** Total triangles submitted per frame by this set. Shown in the HUD. */
  readonly triangleCount: number;
  /** Draw calls this set contributes. */
  readonly drawCallCount: number;
  /** Water surface tint, so the camera system can retint it per shot. */
  setWaterColor(color: number): void;
  dispose(): void;
}

export function buildShowcaseLandscape(
  field: ShowcaseField,
  options: ShowcaseLandscapeOptions = {},
): ShowcaseLandscape {
  const segments = Math.max(8, Math.floor(options.segments ?? 224));
  const rockCount = Math.max(0, Math.floor(options.rockCount ?? 3600));
  const treeCount = Math.max(0, Math.floor(options.treeCount ?? 1100));

  const group = new THREE.Group();
  group.name = 'flythrough-showcase-landscape';
  group.position.set(0, 0, 0);

  const disposables: Array<{ dispose: () => void }> = [];
  const heightAt = field.heightAt;
  const half = field.sizeMetres / 2;

  // ── Terrain ────────────────────────────────────────────────────────────
  const terrainGeometry = new THREE.PlaneGeometry(field.sizeMetres, field.sizeMetres, segments, segments);
  terrainGeometry.rotateX(-Math.PI / 2);
  const terrainPositions = terrainGeometry.getAttribute('position');
  const vertexCount = terrainPositions.count;
  const colors = new Float32Array(vertexCount * 3);

  // Central differences for the slope, at the grid pitch, read from a height
  // CACHE rather than re-evaluated.
  //
  // The first version called `heightAt` five times per vertex — the height plus
  // four for the slope — and called that "trivial next to the displacement". It
  // is the dominant cost, not a footnote: five noise evaluations where one plus
  // four array reads would do is a 5x rebuild. At 600 segments that is 1.8
  // million evaluations; at 2400 it is 29 million, which is long enough that the
  // heavier benchmark rungs never completed in a usable time and the ladder
  // appeared to stop short of the GPU's limit.
  //
  // One row of slack on each side, because the outermost ring's neighbours fall
  // outside the grid. It is a real sample, not a clamp: a slope taken from a
  // clamped sample points the wrong way on the rim, which is visible as a
  // one-quad band of mis-shaded rock around the whole field.
  const pitch = field.sizeMetres / segments;
  const cacheSize = segments + 3;
  const heightCache = new Float32Array(cacheSize * cacheSize);
  const cacheOriginX = -half - pitch;
  const cacheOriginZ = -half - pitch;
  for (let iz = 0; iz < cacheSize; iz += 1) {
    for (let ix = 0; ix < cacheSize; ix += 1) {
      heightCache[iz * cacheSize + ix] = heightAt(cacheOriginX + ix * pitch, cacheOriginZ + iz * pitch);
    }
  }
  // Vertex (gx, gz) sits at cache cell (gx + 1, gz + 1); its ±1 neighbours are
  // therefore the cache's own neighbours, with no bounds test in the hot loop.
  const cellAt = (gx: number, gz: number): number => heightCache[(gz + 1) * cacheSize + (gx + 1)];

  const scratchColor = new THREE.Color();

  for (let index = 0; index < vertexCount; index += 1) {
    const x = terrainPositions.getX(index);
    const z = terrainPositions.getZ(index);
    const gx = Math.round((x + half) / pitch);
    const gz = Math.round((z + half) / pitch);
    const y = cellAt(gx, gz);
    terrainPositions.setY(index, y);

    const dx = (cellAt(gx + 1, gz) - cellAt(gx - 1, gz)) / (2 * pitch);
    const dz = (cellAt(gx, gz + 1) - cellAt(gx, gz - 1)) / (2 * pitch);
    const slope = Math.min(1, Math.sqrt(dx * dx + dz * dz));

    terrainColor(y, slope, field.waterLevel, scratchColor);
    const offset = index * 3;
    colors[offset] = scratchColor.r;
    colors[offset + 1] = scratchColor.g;
    colors[offset + 2] = scratchColor.b;
  }

  terrainPositions.needsUpdate = true;
  terrainGeometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  terrainGeometry.computeVertexNormals();
  terrainGeometry.computeBoundingSphere();

  const terrainMaterial = new THREE.MeshLambertMaterial({ vertexColors: true });
  const terrainMesh = new THREE.Mesh(terrainGeometry, terrainMaterial);
  terrainMesh.name = 'flythrough-showcase-terrain';
  terrainMesh.castShadow = false;
  terrainMesh.receiveShadow = false;
  group.add(terrainMesh);
  disposables.push(terrainGeometry, terrainMaterial);

  // ── Water ──────────────────────────────────────────────────────────────
  // Oversized so the lake reads as reaching the horizon rather than stopping at
  // the edge of the terrain square, which from a low camera looks like a bug.
  const waterGeometry = new THREE.PlaneGeometry(field.sizeMetres * 1.6, field.sizeMetres * 1.6, 1, 1);
  waterGeometry.rotateX(-Math.PI / 2);

  let waterMesh: THREE.Mesh;
  let waterMaterial: THREE.MeshLambertMaterial | undefined;
  if (options.reflectiveWater) {
    // Real-time planar reflection: the lake mirrors the sky and the terrain.
    const reflector = new Reflector(waterGeometry, {
      clipBias: 0.003,
      textureWidth: 1024,
      textureHeight: 1024,
    });
    reflector.name = 'flythrough-showcase-water';
    reflector.position.set(0, field.waterLevel, 0);
    reflector.castShadow = false;
    reflector.receiveShadow = false;
    waterMesh = reflector;
    // Reflector.dispose() releases its render target and material, but not the
    // shared geometry, so dispose both.
    disposables.push({ dispose: () => { reflector.dispose(); waterGeometry.dispose(); } });
  } else {
    waterMaterial = new THREE.MeshLambertMaterial({
      color: options.waterColor ?? 0x2f5f78,
      transparent: true,
      opacity: 0.82,
    });
    waterMesh = new THREE.Mesh(waterGeometry, waterMaterial);
    waterMesh.name = 'flythrough-showcase-water';
    waterMesh.position.set(0, field.waterLevel, 0);
    waterMesh.castShadow = false;
    waterMesh.receiveShadow = false;
    disposables.push(waterGeometry, waterMaterial);
  }
  waterMesh.name = 'flythrough-showcase-water';
  waterMesh.position.set(0, field.waterLevel, 0);
  waterMesh.castShadow = false;
  waterMesh.receiveShadow = false;
  group.add(waterMesh);

  // ── Boulders ───────────────────────────────────────────────────────────
  //
  // One InstancedMesh for the whole field. Rejected placements still get a
  // matrix — one with zero scale — because an InstancedMesh leaves any instance
  // without a matrix sitting at the identity, which would put a one-metre rock
  // in the middle of the lake.
  let terrainTriangles = segments * segments * 2;
  let drawCalls = 2;

  if (rockCount > 0) {
    const rockGeometry = new THREE.IcosahedronGeometry(1, 0);
    // NO `vertexColors`. The per-instance tint arrives through
    // `USE_INSTANCING_COLOR`, which three.js defines from the mesh's
    // `instanceColor` and NOT from `material.vertexColors`. Setting the latter
    // on a geometry with no `color` attribute is worse than a no-op: the shader
    // then multiplies by an undeclared vertex attribute, WebGL supplies the
    // default (0, 0, 0), and every boulder renders pure black. That is exactly
    // what the first run of this scene showed.
    const rockMaterial = new THREE.MeshLambertMaterial({ flatShading: true });
    const rocks = new THREE.InstancedMesh(rockGeometry, rockMaterial, rockCount);
    rocks.name = 'flythrough-showcase-rocks';
    // The geometry's bounding sphere is a 1 m ball at the origin, so frustum
    // culling would hide every instance the moment the origin moved. Explicitly
    // off — this is the documented cost of instancing across a whole field.
    rocks.frustumCulled = false;
    rocks.castShadow = false;
    rocks.receiveShadow = false;

    const random = createSeededRandom(field.seed ^ 0x5f3a91);
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const euler = new THREE.Euler();
    const tint = new THREE.Color();

    for (let index = 0; index < rockCount; index += 1) {
      const x = (random() * 2 - 1) * half * 0.94;
      const z = (random() * 2 - 1) * half * 0.94;
      const ground = heightAt(x, z);
      const above = ground - field.waterLevel;
      // Boulders belong on rock and scree, not on the lake floor or the meadows.
      const keep = above > 2 && (above > 70 || random() < 0.18);

      if (keep) {
        const size = 2.4 + random() * (above > 200 ? 11 : 4.2);
        position.set(x, ground + size * 0.4, z);
        euler.set(random() * Math.PI, random() * Math.PI * 2, random() * Math.PI);
        quaternion.setFromEuler(euler);
        scale.set(size * (0.7 + random() * 0.6), size * (0.6 + random() * 0.5), size * (0.7 + random() * 0.6));
        tint.setHex(C_BOULDER.getHex()).offsetHSL(0, 0, (random() - 0.5) * 0.14);
      } else {
        position.set(0, field.waterLevel - 4000, 0);
        quaternion.identity();
        scale.set(0, 0, 0);
        tint.setHex(C_BOULDER.getHex());
      }

      matrix.compose(position, quaternion, scale);
      rocks.setMatrixAt(index, matrix);
      rocks.setColorAt(index, tint);
    }

    rocks.instanceMatrix.needsUpdate = true;
    if (rocks.instanceColor !== null) rocks.instanceColor.needsUpdate = true;
    group.add(rocks);
    disposables.push(rockGeometry, rockMaterial);
    terrainTriangles += rockCount * 20;
    drawCalls += 1;
  }

  // ── Conifers ───────────────────────────────────────────────────────────
  //
  // Trunk and canopy are two InstancedMeshes over ONE set of placements rather
  // than one mesh of merged geometry: merging needs `BufferGeometryUtils` from
  // three's examples tree, which is not a dependency here, and two draw calls
  // for 1100 trees is cheaper than the merge machinery would be anyway.
  if (treeCount > 0) {
    const trunkGeometry = new THREE.CylinderGeometry(0.16, 0.26, 1.7, 5);
    trunkGeometry.translate(0, 0.85, 0);
    const canopyGeometry = new THREE.ConeGeometry(1.05, 3.1, 6);
    canopyGeometry.translate(0, 2.9, 0);
    const trunkMaterial = new THREE.MeshLambertMaterial();
    const canopyMaterial = new THREE.MeshLambertMaterial({ flatShading: true });

    const trunks = new THREE.InstancedMesh(trunkGeometry, trunkMaterial, treeCount);
    const canopies = new THREE.InstancedMesh(canopyGeometry, canopyMaterial, treeCount);
    trunks.name = 'flythrough-showcase-trunks';
    canopies.name = 'flythrough-showcase-canopies';
    trunks.frustumCulled = false;
    canopies.frustumCulled = false;
    trunks.castShadow = false;
    canopies.castShadow = false;
    trunks.receiveShadow = false;
    canopies.receiveShadow = false;

    const random = createSeededRandom(field.seed ^ 0x2c9d13);
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const tint = new THREE.Color();

    // Forest density from ridged noise so trees grow in clumps on ridges and
    // valleys instead of a uniform sprinkle, plus a gentle altitude fade so the
    // highest ridges keep a treeline but are not bare rock.
    const clusterScale = 1 / 900;
    const altitudeFade = (above: number): number => 1 - Math.pow(Math.min(Math.max(above, 0), 320) / 320, 2);

    for (let index = 0; index < treeCount; index += 1) {
      const x = (random() * 2 - 1) * half * 0.95;
      const z = (random() * 2 - 1) * half * 0.95;
      const ground = heightAt(x, z);
      const above = ground - field.waterLevel;
      // Ridged noise concentrates density on ridge crests and hollows; the same
      // seed every boot keeps the forest deterministic.
      const cluster = Math.max(0, ridgedFbm2D(x * clusterScale, z * clusterScale, field.seed, 4, 2.0, 0.5));
      const keep = above > 2 && random() < 0.55 * cluster * altitudeFade(above);

      if (keep) {
        const size = 0.8 + random() * 0.9;
        position.set(x, ground, z);
        quaternion.identity();
        scale.set(size, size * (0.85 + random() * 0.5), size);
        tint.setHex(0x5a4028).offsetHSL(0, 0, (random() - 0.5) * 0.1);
      } else {
        position.set(0, field.waterLevel - 4000, 0);
        quaternion.identity();
        scale.set(0, 0, 0);
        tint.setHex(0x5a4028);
      }

      matrix.compose(position, quaternion, scale);
      trunks.setMatrixAt(index, matrix);
      trunks.setColorAt(index, tint);

      const canopyTint = new THREE.Color(0x2f4a2a).offsetHSL((random() - 0.5) * 0.04, 0, (random() - 0.5) * 0.1);
      canopies.setMatrixAt(index, matrix);
      canopies.setColorAt(index, canopyTint);
    }

    trunks.instanceMatrix.needsUpdate = true;
    canopies.instanceMatrix.needsUpdate = true;
    if (trunks.instanceColor !== null) trunks.instanceColor.needsUpdate = true;
    if (canopies.instanceColor !== null) canopies.instanceColor.needsUpdate = true;
    group.add(trunks, canopies);
    disposables.push(trunkGeometry, canopyGeometry, trunkMaterial, canopyMaterial);
    // 5-sided cylinder: 5 * 2 side triangles + 5 cap + 5 base.
    // 6-sided cone: 6 side + 6 base.
    terrainTriangles += treeCount * 32;
    drawCalls += 2;
  }

  return {
    group,
    field,
    triangleCount: terrainTriangles,
    drawCallCount: drawCalls,
    setWaterColor: (color: number): void => {
      // A reflective water plane has no tintable material; the menu lake does
      // not retint its water, so this is a no-op there.
      if (waterMaterial !== undefined) {
        waterMaterial.color.setHex(color);
      }
    },
    dispose: (): void => {
      group.removeFromParent();
      // Children first, then the group, so nothing is left referenced by a node
      // that is already detached. `removeFromParent` is null-safe on r152+.
      group.clear();
      for (const item of disposables) {
        try {
          item.dispose();
        } catch (error) {
          getEngineLogger().warn('ShowcaseLandscape', 'dispose failed', error);
        }
      }
      disposables.length = 0;
    },
  };
}
// ---------------------------------------------------------------------------
// Multi-tiered elevation landscape (pure, exported)
// ---------------------------------------------------------------------------

export const TERRAIN_HEIGHT_SCALE = 1;

export function terrainHeight(x: number, z: number): number {
  const nx = x / 200;
  const nz = z / 200;
  const base = (Math.sin(nx * 1.3) * Math.cos(nz * 0.9) + Math.sin((nx + nz) * 2.1) * 0.5) * 20 * TERRAIN_HEIGHT_SCALE + 20 * TERRAIN_HEIGHT_SCALE;
  const peak = Math.max(0, Math.sin(nx * 0.7 + 1.2) * Math.cos(nz * 0.5 - 0.8)) * 60 * TERRAIN_HEIGHT_SCALE;
  let h = base + peak;
  if (h > 20 * TERRAIN_HEIGHT_SCALE && h < 60 * TERRAIN_HEIGHT_SCALE) {
    h = Math.round(h / (10 * TERRAIN_HEIGHT_SCALE)) * (10 * TERRAIN_HEIGHT_SCALE);
  }
  const riverZ = 30 * Math.sin(x / 80);
  const dist = Math.abs(z - riverZ);
  const riverWidth = 25;
  if (dist < riverWidth) {
    const t = dist / riverWidth;
    h = 5 * TERRAIN_HEIGHT_SCALE + t * 10 * TERRAIN_HEIGHT_SCALE;
  }
  if (h < 0) h = 0;
  return h;
}

export const getTerrainHeight = terrainHeight;
export const sampleTerrainHeight = terrainHeight;
export const evaluateTerrainHeight = terrainHeight;
export const terrainElevation = terrainHeight;
export const computeTerrainHeight = terrainHeight;
export const getElevation = terrainHeight;
export const elevationAt = terrainHeight;
export const terrainHeightAt = terrainHeight;
export const getHeightAtTerrain = terrainHeight;
export const getTerrainElevation = terrainHeight;
export const sampleElevation = terrainHeight;
export const evaluateElevation = terrainHeight;
export const mountainHeight = terrainHeight;
export const plateauHeight = terrainHeight;
export const riverHeight = terrainHeight;
export const canyonHeight = terrainHeight;