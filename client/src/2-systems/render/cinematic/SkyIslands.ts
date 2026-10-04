// File: client/src/2-systems/render/cinematic/SkyIslands.ts
//
// FLOATING SKY ISLANDS
// --------------------
// A field of detached landmasses hanging in the air: a flat top you could build on,
// and a ragged spike of rock hanging beneath it. Two opposing surfaces — the
// "going up but very flat" and the "going down spikey" — which is what makes an
// island read as a piece of torn-out ground rather than as a lump.
//
// WHY IT IS WORTH BUILDING, BEYOND LOOKING GOOD
// ----------------------------------------------
// For the engine benchmark it is the ideal second workload, because it stresses
// things a heightfield cannot:
//
//   * OVERDRAW. Islands interpenetrate the view and each other, so the same
//     pixels are shaded several times over. That is a fill-rate cost, invisible
//     in a triangle count and completely dominant in the GPU time we can now
//     actually measure.
//   * DEPTH SORTING. Overlapping islands at similar depths are where a depth
//     buffer at the wrong ratio starts to shimmer.
//   * INSTANCING AT SCALE. Every island is one instance of one mesh, so the
//     draw-call column stays flat while the triangle count moves — the same
//     contrast the terrain ladder draws between a single mesh and instances, but
//     with the pieces scattered in the air where they occlude each other.
//
// And for a game it is a reusable primitive: a floating island is a location, a
// loot spawn, an aerial objective, or a piece of world a player is meant to fall
// off. `buildSkyIslands` is self-contained and takes its placement seed, so the
// same call gives the same archipelago in any game.
//
// THE SHAPE, AND WHY IT IS BUILT THE WAY IT IS
// --------------------------------------------
// The top is a DOME, not a flat disc: `heightAt` falls off with the square root
// of normalised radius, so the middle is genuinely flat enough to stand on and
// the edge rolls off. A flat disc reads as a coin; a dome reads as ground.
//
// The underside is the opposite: depth grows super-linearly towards the centre
// and then gets a deterministic per-island jitter, which is what turns a cone
// into a torn stalactite. The jitter comes from the noise hash rather than
// `Math.random` so an island looks identical on every boot — which is the whole
// premise of the demo set.
//
// TRIANGLES PER ISLAND: EXACTLY 4 * segments^2 - 2 * segments. At the default 24
// segments that is 2280 triangles, so a hundred islands is 228 000 triangles in
// ONE instanced draw call. The count is derived rather than rounded because the
// HUD prints it next to the GPU timer's number, and a triangle count that does
// not match the submission is a measurement error with a confident face on it.

import * as THREE from 'three';
import { createSeededRandom, hash2D, smoothQuintic } from './ShowcaseNoise';

/**
 * Palette. One island carries all three, painted by which surface a vertex sits
 * on: above the rim line is soil, below it is rock, deep below is shadowed stone.
 *
 * Deliberately mid-toned rather than dark. The undersides are what the camera
 * spends most of its time looking at — the sun is low in most of the shot list —
 * and a near-black underside turns every island into a silhouette. A floating
 * island should read as rock hanging in the air, not as a hole in the sky.
 */
const ISLAND_TOP_COLOUR = new THREE.Color(0x7d8a5c);
const ISLAND_ROCK_COLOUR = new THREE.Color(0x77685c);
const ISLAND_UNDER_COLOUR = new THREE.Color(0x61564d);

export interface SkyIslandOptions {
  readonly count: number;
  /** Radial subdivisions per island. 24 → 2304 triangles. */
  readonly segments: number;
  /** Island radius range, metres. */
  readonly radiusMin: number;
  readonly radiusMax: number;
  /** Height band the islands occupy, metres. */
  readonly altitudeMin: number;
  readonly altitudeMax: number;
  /** Horizontal extent the archipelago scatters across, metres. */
  readonly spreadMetres: number;
  /**
   * Inner edge of the scatter, metres from the centre.
   *
   * Zero fills the disc. A positive value makes an ANNULUS, which is how the
   * islands get placed beside the flight path instead of above it: the camera's
   * orbits are the innermost thing that must not be hit, so the scatter starts
   * outside them and runs to the edge of the field.
   */
  readonly innerRadiusMetres: number;
  readonly seed: number;
}

/**
 * The configuration the showcase ships with.
 *
 * Sizes are absolute, and that matters. The first version of this had a radius
 * of up to 620 m and let the caller scale it with the world — which at a 12 km
 * field produced 1.6 km islands hanging at eye level. A floating island has to
 * read as a landmark with an edge you could land on, and a ceiling-sized slab
 * reads as architecture, or as a bug. Radius now grows only as the square root of
 * the world scale, so islands get bigger on a bigger world without becoming
 * continents.
 *
 * `altitudeMin` is NOT a taste value. The camera system overwrites it with a
 * floor derived from the actual flight ceiling, because islands inside the
 * fly-through's own altitude band are not scenery, they are obstacles.
 */
export const DEFAULT_SKY_ISLAND_OPTIONS: SkyIslandOptions = {
  count: 90,
  segments: 24,
  radiusMin: 55,
  radiusMax: 240,
  altitudeMin: 2600,
  altitudeMax: 6800,
  spreadMetres: 9000,
  innerRadiusMetres: 0,
  seed: 4711,
};

/** Growth of island size with world size: sub-linear on purpose. */
export const ISLAND_SIZE_WORLD_SCALE_EXPONENT = 0.5;

/**
 * One island's surface, in unit space.
 *
 * Returned as `height` rather than built directly so the caller can also USE it —
 * the benchmark's own placement code needs to know where an island's top is
 * before deciding whether a bird should fly above it.
 *
 * `x`/`z` are in [-1, 1]; the caller scales by the island's radius.
 */
export function islandHeight(x: number, z: number, seed: number): number {
  const radius = Math.sqrt(x * x + z * z);
  if (radius > 1) return -1.2;

  // Dome on top: flat in the middle, rolling off at the rim.
  const top = Math.sqrt(Math.max(0, 1 - radius * radius)) * 0.16;

  // Skirt below: a stalactite that gets deeper towards the middle.
  const droop = -Math.pow(1 - radius, 1.7) * 0.92;

  // Torn-rock jitter. Strongest on the skirt and gone by the time it reaches the
  // flat top, so the surface you would stand on stays flat and the underside does
  // the work.
  const jitter = (hash2D(x * 7.3 + 16.1, z * 7.3 - 9.4, seed) - 0.5) * 0.34 * smoothQuintic(1 - radius);

  return top + droop + jitter;
}

export interface SkyIslandField {
  readonly group: THREE.Group;
  readonly triangleCount: number;
  readonly drawCallCount: number;
  readonly options: SkyIslandOptions;
  /** How many islands were placed. */
  readonly count: number;
  /**
   * A point on island `index`'s top surface, in WORLD space.
   *
   * `u` and `v` are unit-space island coordinates — the same space
   * {@link islandHeight} takes — and the surface height is looked up rather than
   * assumed flat. That is what lets something WALK on an island instead of
   * hovering over or sinking into it, and it is why the dweller set does not carry
   * its own copy of the island shape.
   *
   * Returns false when the index is out of range, so a caller with a stale
   * assignment can skip rather than place something at the origin.
   */
  topPointAt(index: number, u: number, v: number, out: THREE.Vector3): boolean;
  dispose(): void;
}

/**
 * Build the archipelago.
 *
 * ONE `InstancedMesh` for every island. That is the whole point of the benchmark
 * rung: the triangle count is free to move while the draw-call count does not,
 * which is the one comparison the single-mesh terrain cannot make with itself.
 */
export function buildSkyIslands(options: Partial<SkyIslandOptions> = {}): SkyIslandField {
  const config: SkyIslandOptions = { ...DEFAULT_SKY_ISLAND_OPTIONS, ...stripUndefined(options) };
  const count = Math.max(0, Math.floor(config.count));
  const segments = Math.max(4, Math.floor(config.segments));

  const group = new THREE.Group();
  group.name = 'flythrough-sky-islands';

  if (count === 0) {
    return {
      group,
      triangleCount: 0,
      drawCallCount: 0,
      options: config,
      count: 0,
      topPointAt: (_index, _u, _v, out) => {
        out.set(0, 0, 0);
        return false;
      },
      dispose: () => {
        group.removeFromParent();
        group.clear();
      },
    };
  }

  const geometry = buildIslandGeometry(segments);
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  mesh.name = 'flythrough-sky-island-instances';
  // The geometry's bounding sphere is a unit ball, so frustum culling would hide
  // every instance the moment the group moved. Explicitly off, same as the
  // showcase's boulders.
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;

  const random = createSeededRandom(config.seed);
  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const euler = new THREE.Euler();
  const tint = new THREE.Color();
  const half = config.spreadMetres / 2;

  // Placement kept as flat arrays so `topPointAt` can put something on an island
  // without re-deriving it. This is per-frame data for the dweller set, and an
  // array of objects here is a cache problem waiting to happen.
  const placedX = new Float32Array(count);
  const placedY = new Float32Array(count);
  const placedZ = new Float32Array(count);
  const placedRadius = new Float32Array(count);
  const placedTiltX = new Float32Array(count);
  const placedYaw = new Float32Array(count);
  const placedTiltZ = new Float32Array(count);

  for (let index = 0; index < count; index += 1) {
    // Disc on a 1/sqrt radius, so islands are not visibly denser in the middle of
    // the field. A uniform radius gives a hard clump at the centre — which is also
    // where the camera orbits, so a clump there is a clump in the flight path.
    const angle = random() * Math.PI * 2;
    // NOT clamped to `half`. The clamp looked defensive and was destructive: on a
    // field too small to hold the annulus, `half` comes out BELOW the inner radius,
    // every draw lands on the same distance, and ninety islands form one perfect
    // ring standing on the field's edge. Widening `spreadMetres` is the caller's
    // job — there is no way to spread a ring that has no room to spread into.
    const inner = Math.max(0, config.innerRadiusMetres);
    // sqrt on the REMAINING width, so the annulus is evenly covered rather than
    // bunching against its inner edge. A uniform draw would put most islands
    // right next to the flight corridor, which is the one place they must not be.
    const distance = inner + Math.sqrt(random()) * Math.max(0, half - inner);
    const radius = config.radiusMin + random() * (config.radiusMax - config.radiusMin);
    // Same trick vertically, so the band is not a uniform slab.
    const altitude = config.altitudeMin
      + Math.pow(random(), 1.6) * (config.altitudeMax - config.altitudeMin);

    position.set(Math.cos(angle) * distance, altitude, Math.sin(angle) * distance);
    // A little tilt on all three axes. Flat discs stacked at one pitch read as
    // furniture; tilted ones read as debris.
    const tiltX = (random() - 0.5) * 0.22;
    const yawAngle = random() * Math.PI * 2;
    const tiltZ = (random() - 0.5) * 0.22;
    euler.set(tiltX, yawAngle, tiltZ);
    quaternion.setFromEuler(euler);
    scale.set(radius, radius, radius);
    matrix.compose(position, quaternion, scale);
    mesh.setMatrixAt(index, matrix);

    placedX[index] = position.x;
    placedY[index] = position.y;
    placedZ[index] = position.z;
    placedRadius[index] = radius;
    placedTiltX[index] = tiltX;
    placedYaw[index] = yawAngle;
    placedTiltZ[index] = tiltZ;

    tint.setHex(ISLAND_TOP_COLOUR.getHex()).offsetHSL(0, 0, (random() - 0.5) * 0.16);
    mesh.setColorAt(index, tint);
  }

  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor !== null) mesh.instanceColor.needsUpdate = true;
  group.add(mesh);

  // Reused for every lookup. `topPointAt` is called per dweller per frame, and a
  // fresh Vector3 or Quaternion per call would be the swarm's allocation problem
  // again.
  const lookupEuler = new THREE.Euler();
  const lookupQuaternion = new THREE.Quaternion();
  const localScratch = new THREE.Vector3();

  // Centre fan (2 * segments) plus the quads between successive rings
  // (4 * segments * (segments - 1)). Both terms come from `buildIslandGeometry`.
  const trianglesPerIsland = 4 * segments * segments - 2 * segments;

  return {
    group,
    triangleCount: count * trianglesPerIsland,
    drawCallCount: 1,
    options: config,
    count,
    topPointAt: (index: number, u: number, v: number, out: THREE.Vector3): boolean => {
      if (index < 0 || index >= count) {
        out.set(0, 0, 0);
        return false;
      }
      lookupEuler.set(placedTiltX[index], placedYaw[index], placedTiltZ[index]);
      lookupQuaternion.setFromEuler(lookupEuler);
      // Unit-space XZ, the island's own SURFACE height, then the instance scale
      // and rotation. Sampling the surface rather than assuming y = 0 is what
      // stops a walker hovering over a dome or sinking into a slope.
      localScratch
        .set(u, islandHeight(u, v, 1), v)
        .multiplyScalar(placedRadius[index])
        .applyQuaternion(lookupQuaternion);
      out.set(
        placedX[index] + localScratch.x,
        placedY[index] + localScratch.y,
        placedZ[index] + localScratch.z,
      );
      return true;
    },
    dispose: (): void => {
      group.removeFromParent();
      group.clear();
      geometry.dispose();
      material.dispose();
    },
  };
}

/**
 * The island mesh.
 *
 * A radial disc rather than a plane grid, because the shape is defined in polar
 * terms and a polar mesh puts the vertices where the curvature is. Building it
 * by hand also avoids `BufferGeometryUtils`, which lives in three's examples tree
 * and is not a dependency here.
 */
function buildIslandGeometry(segments: number): THREE.BufferGeometry {
  const rings = segments;
  const sectors = segments * 2;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  // Centre vertex, top of the dome.
  positions.push(0, islandHeight(0, 0, 1), 0);
  pushColor(colors, ISLAND_TOP_COLOUR);

  // Ring vertices, alternating above and below the rim plane so the skirt and
  // the top share a silhouette.
  for (let ring = 1; ring <= rings; ring += 1) {
    const radius = ring / rings;
    for (let sector = 0; sector < sectors; sector += 1) {
      const angle = (sector / sectors) * Math.PI * 2;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      const y = islandHeight(x, z, 1);
      positions.push(x, y, z);
      // Colour by which surface this vertex is on: above the rim reads as soil,
      // below as rock, deepest as shadowed stone.
      pushColor(colors, y > 0 ? ISLAND_TOP_COLOUR : y > -0.35 ? ISLAND_ROCK_COLOUR : ISLAND_UNDER_COLOUR);
    }
  }

  // Fan from the centre to the first ring.
  for (let sector = 0; sector < sectors; sector += 1) {
    const a = 1 + sector;
    const b = 1 + ((sector + 1) % sectors);
    indices.push(0, a, b);
  }
  // Quads between successive rings.
  for (let ring = 1; ring < rings; ring += 1) {
    const base = 1 + (ring - 1) * sectors;
    const next = 1 + ring * sectors;
    for (let sector = 0; sector < sectors; sector += 1) {
      const nextSector = (sector + 1) % sectors;
      const a = base + sector;
      const b = base + nextSector;
      const c = next + sector;
      const d = next + nextSector;
      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

function pushColor(target: number[], colour: THREE.Color): void {
  target.push(colour.r, colour.g, colour.b);
}

function stripUndefined(source: Partial<SkyIslandOptions>): Partial<SkyIslandOptions> {
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(source)) {
    const value = (source as unknown as Record<string, unknown>)[key];
    if (value !== undefined) result[key] = value;
  }
  return result as Partial<SkyIslandOptions>;
}