// File: client/src/2-systems/render/cinematic/verdant/VerdantHollowWorld.ts
//
// THE HOLLOW
// ----------
// A procedural old-growth forest built for one purpose: to put as many
// instanced, wind-animated, light-scattered objects on screen as the machine can
// hold, and to report what that cost. No models, no image files, no textures —
// every triangle, colour and shaft of light is generated from the seed.
//
// WHY THIS IS A SEPARATE WORLD FROM `ShowcaseLandscape`
// ---------------------------------------------------
// The fly-through's landscape is one heightfield with a handful of instanced
// rocks and trees. The hollow is the opposite shape: a *population* — tens of
// thousands of leaf cards, ferns, mushrooms and motes, each one a separate
// instance, plus a dozen full-height transparent volumes. The two scenes stress
// different things, so they must not share a builder: a single `buildScenery`
// with a mode flag is how one benchmark quietly becomes a measurement of the
// other.
//
// DETERMINISM
// -----------
// `createSeededRandom` (the same generator the showcase uses) drives every
// placement, scale and colour. A given `(seed, load)` produces the same forest
// on every boot, which is the only way a frame-time number from one machine can
// be compared with a frame-time number from another.
//
// DISPOSAL
// --------
// Three levels of ownership, kept apart on purpose (AGENTS.md §3, "the texture
// the material owned"):
//
//   * STATIC  — terrain, leaf/fern/trunk/mushroom/shaft geometry and materials.
//               Built once, disposed by `dispose()`.
//   * DYNAMIC — one `InstancedMesh`/points object per population. Rebuilt on
//               every load change; `InstancedMesh.dispose()` releases its
//               instance buffers, never the shared geometry.
//   * SHARED  — the time uniform object. One object, read by every shader.
//
// The floating-origin contract is the showcase's: the group is re-based to
// `-origin` every frame so the forest stays under the camera when the renderer
// shifts the world.

import * as THREE from 'three';
import {
  clampVerdantLoad,
  DEFAULT_VERDANT_LOAD,
  VERDANT_FLOATING_ROCK_COUNT,
  VERDANT_PALETTE,
  type VerdantLoadConfig,
} from './VerdantHollowConfig';
import { createSeededRandom, fbm2D, lerp } from '../ShowcaseNoise';

/** Side length of the generated ground, in metres. */
export const VERDANT_FLOOR_SIZE_METRES = 460;

/** Subdivisions per side of the ground mesh. 180 → 64,800 triangles. */
export const VERDANT_FLOOR_SEGMENTS = 256;

/** Height of the canopy / sky ceiling, in metres above the floor datum. */
export const VERDANT_CANOPY_HEIGHT_METRES = 34;

/** The seed. Change it and the whole forest is a different forest. */
export const VERDANT_SEED = 0x5eed1e;

/** How far the camera path may stray from the origin, in metres. */
export const VERDANT_WORLD_RADIUS_METRES = 130;

/** Queries the ground height in world space. */
export type VerdantHeightSampler = (x: number, z: number) => number;

export interface VerdantWorldOptions {
  readonly seed?: number;
  readonly load?: Partial<VerdantLoadConfig>;
  readonly floorSizeMetres?: number;
  /**
   * Circles the tree plan must keep clear — the camera's walking line.
   *
   * The path lives in the system, not in the world, so it is handed in as a set
   * of sample points. Without it the camera walks through trunks: the ground is
   * correct, the forest is correct, and the shot is inside a tree for a second
   * and a half.
   */
  readonly clearings?: ReadonlyArray<{ x: number; z: number; radius: number }>;
}

export interface VerdantWorldStats {
  /** Triangles submitted by this world, estimated from the population. */
  readonly triangles: number;
  /** Mesh / points objects in the group — one draw call each, roughly. */
  readonly drawCalls: number;
  /** Every instance in every population, summed. */
  readonly instances: number;
  /** The load this world is currently built at. */
  readonly load: VerdantLoadConfig;
}

export interface VerdantWorld {
  readonly group: THREE.Group;
  readonly heightAt: VerdantHeightSampler;
  setLoad(config: Partial<VerdantLoadConfig>): VerdantLoadConfig;
  getLoad(): VerdantLoadConfig;
  update(elapsedSeconds: number, deltaSeconds: number, camera: THREE.PerspectiveCamera): void;
  applyRenderOrigin(origin: { x: number; y: number; z: number } | null): void;
  /** Push a walking body out of tree trunks and back inside the world. */
  collide(position: THREE.Vector3, radius: number): void;
  stats(): VerdantWorldStats;
  dispose(): void;
}

// ─── Geometry ────────────────────────────────────────────────────────────────

/**
 * A leaf: two crossed six-vertex leaf silhouettes.
 *
 * Eight triangles, twelve vertices. The outline is a real leaf — base, two
 * shoulders, two mid lobes and a tip — rather than a diamond, because a diamond
 * reads as confetti at any distance. Two crossed cards cover the view from above
 * and below without the cost of a third.
 */
function buildLeafGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const base = new THREE.Color(VERDANT_PALETTE.leafBase);
  const tip = new THREE.Color(VERDANT_PALETTE.leafTip);
  const mid = base.clone().lerp(tip, 0.55);

  // A rounded ovate leaf: ten outline points, widest just below the middle, a
  // soft shoulder and a pointed tip. A diamond reads as confetti; this reads as
  // foliage even at 150k instances.
  const outline = [
    { x: 0, y: 0 },
    { x: -0.26, y: 0.16 },
    { x: -0.44, y: 0.4 },
    { x: -0.4, y: 0.64 },
    { x: -0.2, y: 0.85 },
    { x: 0, y: 1 },
    { x: 0.2, y: 0.85 },
    { x: 0.4, y: 0.64 },
    { x: 0.44, y: 0.4 },
    { x: 0.26, y: 0.16 },
  ];
  const cards = [
    { yaw: 0, tilt: 0 },
    { yaw: Math.PI / 2, tilt: 0.22 },
  ];
  const transform = new THREE.Matrix4();
  const euler = new THREE.Euler();
  const vertex = new THREE.Vector3();
  const color = new THREE.Color();

  for (const card of cards) {
    const start = positions.length / 3;
    euler.set(card.tilt, card.yaw, 0);
    transform.makeRotationFromEuler(euler);
    for (const point of outline) {
      const fold = Math.sin(Math.PI * point.y) * 0.09;
      vertex.set(point.x, point.y, fold).applyMatrix4(transform);
      positions.push(vertex.x, vertex.y, vertex.z);
      uvs.push(point.x + 0.5, point.y);
      color.copy(base).lerp(tip, Math.pow(point.y, 0.8));
      if (point.y > 0.25 && point.y < 0.75) color.lerp(mid, 0.25);
      colors.push(color.r, color.g, color.b);
    }
    for (let i = 1; i < outline.length - 1; i += 1) {
      indices.push(start, start + i, start + i + 1);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * A fern blade: a tapered strip with a gentle curve, base at y = 0, tip at y = 1.
 *
 * Five segments is the point where a strip stops reading as a flat ribbon and
 * starts reading as a blade. Ten triangles per fern; the population is what makes
 * it expensive, not the blade.
 */
function buildFernGeometry(): THREE.BufferGeometry {
  const segments = 5;
  const positions: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const base = new THREE.Color(VERDANT_PALETTE.fernBase);
  const tip = new THREE.Color(VERDANT_PALETTE.fernTip);
  const color = new THREE.Color();

  for (let i = 0; i <= segments; i += 1) {
    const y = i / segments;
    const width = 0.09 * Math.pow(1 - y, 0.7) + 0.004;
    const z = Math.sin(y * 1.4) * 0.04;
    positions.push(-width, y, z, width, y, z);
    uvs.push(0, y, 1, y);
    color.copy(base).lerp(tip, y);
    colors.push(color.r, color.g, color.b, color.r, color.g, color.b);
  }

  for (let i = 0; i < segments; i += 1) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, b, d, a, d, c);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** A unit trunk: base at y = 0, top at y = 1, radius 1 at the base. */
function buildTrunkGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.CylinderGeometry(0.55, 1, 1, 7, 1, false);
  geometry.translate(0, 0.5, 0);
  return geometry;
}

/** A unit mushroom stem: base at y = 0, top at y = 1. */
function buildMushroomStemGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.CylinderGeometry(0.05, 0.08, 1, 5, 1, false);
  geometry.translate(0, 0.5, 0);
  return geometry;
}

/** A buttress root: a unit tapered cylinder, base at y = 0. */
function buildRootGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.CylinderGeometry(0.1, 0.42, 1, 5, 1, false);
  geometry.translate(0, 0.5, 0);
  return geometry;
}

/** A flat contact shadow disc, facing up. */
function buildContactShadowGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.CircleGeometry(1, 16);
  geometry.rotateX(-Math.PI / 2);
  return geometry;
}

/** A mushroom cap: a dome sitting on top of the stem. */
function buildMushroomCapGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.SphereGeometry(0.5, 8, 4, 0, Math.PI * 2, 0, Math.PI * 0.55);
  return geometry;
}

/** A unit light shaft: top radius small, bottom radius wide, top at y = 0. */
function buildShaftGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.CylinderGeometry(0.32, 3.1, 1, 8, 1, true);
  geometry.translate(0, -0.5, 0);
  return geometry;
}

/** A mossy boulder / standing stone: a faceted unit icosahedron. */
function buildRockGeometry(): THREE.BufferGeometry {
  return new THREE.IcosahedronGeometry(1, 0);
}

/**
 * A butterfly/moth: a dark body and two broad, warm wings.
 *
 * Same recipe as the Aurelia frontier's ambient critters — one body, two wings,
 * lit by the scene rather than painted with an unlit emissive — but with a
 * tapered body and a rounded wing instead of two boxes, because the boxes read as
 * yellow VFX at any distance.
 */
function buildInsectGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const body = new THREE.Color(0x3a2a1e);
  const wing = new THREE.Color(0xffd9a0);
  const wingEdge = new THREE.Color(0xffb060);

  const push = (x: number, y: number, z: number, color: THREE.Color): number => {
    const index = positions.length / 3;
    positions.push(x, y, z);
    colors.push(color.r, color.g, color.b);
    return index;
  };

  const b0 = push(0, 0, 0.14, body);
  const b1 = push(0.025, 0, 0, body);
  const b2 = push(0, 0, -0.12, body);
  const b3 = push(-0.025, 0, 0, body);
  const b4 = push(0, 0.03, 0, body);
  indices.push(b0, b1, b4, b0, b4, b3, b2, b4, b1, b2, b3, b4);

  const l0 = push(0, 0.01, 0.04, wing);
  const l1 = push(-0.26, 0.03, 0.0, wing);
  const l2 = push(-0.16, 0.01, -0.14, wingEdge);
  indices.push(l0, l1, l2);
  const r0 = push(0, 0.01, 0.04, wing);
  const r1 = push(0.16, 0.01, -0.14, wingEdge);
  const r2 = push(0.26, 0.03, 0.0, wing);
  indices.push(r0, r1, r2);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** A glowing ground flower: a tetrahedron, the cheapest solid there is. */
function buildFlowerGeometry(): THREE.BufferGeometry {
  return new THREE.TetrahedronGeometry(1, 0);
}

/** A bird: a dark body, a tail and two broad wings. Lit, not emissive. */
function buildBirdGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const body = new THREE.Color(0x3a2a1e);
  const wing = new THREE.Color(0x6a5a44);
  const wingEdge = new THREE.Color(0x8a7a5a);

  const push = (x: number, y: number, z: number, color: THREE.Color): number => {
    const index = positions.length / 3;
    positions.push(x, y, z);
    colors.push(color.r, color.g, color.b);
    return index;
  };

  const bFront = push(0, 0, 0.4, body);
  const bBack = push(0, 0, -0.34, body);
  const bLeft = push(-0.09, 0, 0, body);
  const bRight = push(0.09, 0, 0, body);
  const bTop = push(0, 0.09, 0, body);
  const bBottom = push(0, -0.07, 0, body);
  const bodyFaces = [
    [bFront, bRight, bTop], [bFront, bTop, bLeft], [bFront, bLeft, bBottom], [bFront, bBottom, bRight],
    [bBack, bTop, bRight], [bBack, bLeft, bTop], [bBack, bBottom, bLeft], [bBack, bRight, bBottom],
  ];
  for (const face of bodyFaces) indices.push(face[0], face[1], face[2]);

  const l0 = push(0, 0.02, 0.08, wing);
  const l1 = push(-0.62, 0.05, -0.02, wing);
  const l2 = push(-0.18, 0.01, -0.2, wingEdge);
  indices.push(l0, l1, l2);
  const r0 = push(0, 0.02, 0.08, wing);
  const r1 = push(0.18, 0.01, -0.2, wingEdge);
  const r2 = push(0.62, 0.05, -0.02, wing);
  indices.push(r0, r1, r2);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** Triangles in a geometry, indexed or not. */
function geometryTriangleCount(geometry: THREE.BufferGeometry): number {
  const index = geometry.getIndex();
  if (index !== null) return index.count / 3;
  return (geometry.getAttribute('position')?.count ?? 0) / 3;
}

// ─── Wind ────────────────────────────────────────────────────────────────────

/**
 * Inject a per-instance wind sway into a Lambert material.
 *
 * The phase is read from the instance translation, so every leaf and fern moves
 * on its own offset without a single per-instance uniform. The bend is weighted
 * by the vertex height (`position.y`) so the base of a blade stays planted.
 *
 * `customProgramCacheKey` is required: without it three reuses the compiled
 * program of the first Lambert material with the same defines, and the wind
 * silently applies to the wrong population — the exact "two owners of one
 * mapping" shape, in a shader cache.
 */
function applyWind(
  material: THREE.MeshPhongMaterial | THREE.MeshLambertMaterial,
  timeUniform: { value: number },
  strength: number,
): void {
  const key = `verdant-wind-${strength.toFixed(3)}`;
  material.onBeforeCompile = (shader: THREE.Shader) => {
    shader.uniforms.uWindTime = timeUniform;
    shader.vertexShader = `uniform float uWindTime;\n${shader.vertexShader}`;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
#ifdef USE_INSTANCING
  float windPhase = instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.29;
#else
  float windPhase = 0.0;
#endif
  float windH = max(position.y, 0.0);
  float windBend = pow(windH, 1.25) * ${(strength).toFixed(3)};
  transformed.x += (sin(uWindTime * 0.5 + windPhase + windH * 0.09) + 0.35 * sin(uWindTime * 1.3 + windPhase * 3.0 + windH * 0.3)) * windBend;
  transformed.z += (cos(uWindTime * 0.37 + windPhase * 1.3 + windH * 0.07) + 0.35 * cos(uWindTime * 1.1 + windPhase * 2.0 + windH * 0.23)) * windBend * 0.8;`,
    );
  };
  material.customProgramCacheKey = () => key;
}

/**
 * Inject a slow vertical bob into a rock material.
 *
 * Used only by the floating boulders. The grounded rocks share the geometry but
 * not this material, because a boulder that is half-buried in the terrain must
 * not bob out of it — one material, one behaviour.
 */
function applyRockBob(material: THREE.MeshLambertMaterial, timeUniform: { value: number }): void {
  material.onBeforeCompile = (shader: THREE.Shader) => {
    shader.uniforms.uRockTime = timeUniform;
    shader.vertexShader = `uniform float uRockTime;\n${shader.vertexShader}`;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
#ifdef USE_INSTANCING
  float rockPhase = instanceMatrix[3].x * 0.21 + instanceMatrix[3].z * 0.17;
#else
  float rockPhase = 0.0;
#endif
  transformed.y += sin(uRockTime * 0.45 + rockPhase) * 0.7;`,
    );
  };
  material.customProgramCacheKey = () => 'verdant-rock-bob';
}

/**
 * Flap a bird's wings in the vertex shader.
 *
 * The body follows a circle on the CPU; the wings are two triangles whose outer
 * vertices are lifted by a per-instance phase. Doing the flap on the GPU keeps a
 * 300-bird flock at one draw call and no per-frame matrix work beyond the flock's
 * slow circular drift.
 */
function applyWingFlap(
  material: THREE.MeshLambertMaterial | THREE.MeshBasicMaterial,
  timeUniform: { value: number },
  flapSpeed: number,
  key: string,
): void {
  material.onBeforeCompile = (shader: THREE.Shader) => {
    shader.uniforms.uWingTime = timeUniform;
    shader.vertexShader = `uniform float uWingTime;\n${shader.vertexShader}`;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
#ifdef USE_INSTANCING
  float wingPhase = instanceMatrix[3].x * 0.7 + instanceMatrix[3].z * 0.4;
#else
  float wingPhase = 0.0;
#endif
  transformed.y += sin(uWingTime * ${flapSpeed.toFixed(1)} + wingPhase) * abs(position.x) * 0.9;`,
    );
  };
  material.customProgramCacheKey = () => key;
}

function applyBirdFlap(material: THREE.MeshLambertMaterial, timeUniform: { value: number }): void {
  applyWingFlap(material, timeUniform, 7.0, 'verdant-bird-flap');
}

function applyInsectFlap(material: THREE.MeshLambertMaterial, timeUniform: { value: number }): void {
  applyWingFlap(material, timeUniform, 18.0, 'verdant-insect-flap');
}

// ─── Shaders ─────────────────────────────────────────────────────────────────

const TERRAIN_VERTEX = `
varying vec3 vWorld;
varying vec3 vNormalW;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const TERRAIN_FRAGMENT = `
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform vec3 uMoss;
uniform vec3 uSoil;
uniform vec3 uDeep;
varying vec3 vWorld;
varying vec3 vNormalW;

float hash21(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
             mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);
}
float dappledLight(vec2 p, float t) {
  // Ported from abyssal-garden's water caustic: a five-iteration warped sine
  // network. It is the same function the reference uses for light on the sea
  // floor, slowed down and tinted for a forest.
  vec2 q = p * 0.045;
  vec2 i = q * 6.2831853;
  float c = 0.0;
  for (int n = 1; n <= 5; n++) {
    float tt = t * (1.0 - 3.5 / float(n));
    i = q * 6.2831853 + vec2(cos(tt - i.x) + sin(tt + i.y), sin(tt - i.y) + cos(tt + i.x));
    float s = sin(i.x + tt);
    float k = cos(i.y + tt);
    c += abs(s * k) / (1.25 * sqrt(s * s + k * k) + 1e-4);
  }
  c = 1.17 - pow(c / 5.0, 1.4);
  return pow(abs(c), 8.0);
}
void main() {
  vec3 n = normalize(vNormalW);
  float slope = 1.0 - clamp(n.y, 0.0, 1.0);
  float grain = valueNoise(vWorld.xz * 0.35) * 0.55 + valueNoise(vWorld.xz * 1.7) * 0.3;
  vec3 base = mix(uMoss, uSoil, clamp(slope * 1.8 + grain * 0.35, 0.0, 1.0));
  base = mix(base, uDeep, clamp(grain * 0.3, 0.0, 1.0));
  float sun = max(dot(n, normalize(uSunDir)), 0.0);
  float dap = dappledLight(vWorld.xz, uTime * 0.45);
  vec3 color = base * (0.32 + 0.38 * sun);
  color += uSunColor * dap * (0.22 + 0.85 * sun);
  float dist = length(vWorld - cameraPosition);
  float fog = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
  color = mix(color, uFogColor, clamp(fog, 0.0, 1.0));
  gl_FragColor = vec4(color, 1.0);
  #include <tonemapping_fragment>
  #include <encodings_fragment>
}
`;

const SHAFT_VERTEX = `
uniform float uTime;
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewDir;
varying float vPhase;
void main() {
  vUv = uv;
  vec4 world = modelMatrix * vec4(position, 1.0);
  vPhase = world.x * 0.13 + world.z * 0.17;
  vec4 view = viewMatrix * world;
  vNormalV = normalize(mat3(viewMatrix) * mat3(modelMatrix) * normal);
  vViewDir = normalize(-view.xyz);
  gl_Position = projectionMatrix * view;
}
`;

const SHAFT_FRAGMENT = `
uniform float uTime;
uniform vec3 uColor;
uniform float uOpacity;
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewDir;
varying float vPhase;
void main() {
  float facing = abs(dot(normalize(vNormalV), normalize(vViewDir)));
  float core = pow(facing, 1.6);
  float fade = smoothstep(0.0, 0.28, vUv.y) * smoothstep(1.0, 0.72, vUv.y);
  float shimmer = 0.62 + 0.38 * sin(uTime * 0.6 + vPhase + vUv.y * 6.0);
  float alpha = core * fade * shimmer * uOpacity;
  if (alpha < 0.002) discard;
  gl_FragColor = vec4(uColor, alpha);
  #include <tonemapping_fragment>
  #include <encodings_fragment>
}
`;

const FIREFLY_VERTEX = `
uniform float uTime;
uniform float uPixelRatio;
attribute float aPhase;
attribute float aSpeed;
attribute float aSize;
varying float vAlpha;
void main() {
  vec3 p = position;
  float span = 33.0;
  p.y = mod(p.y + uTime * aSpeed, span) + 1.0;
  p.x += sin(uTime * 0.4 + aPhase) * 1.4;
  p.z += cos(uTime * 0.33 + aPhase * 1.7) * 1.4;
  vec4 view = modelViewMatrix * vec4(p, 1.0);
  float dist = max(0.35, -view.z);
  gl_PointSize = clamp(aSize * uPixelRatio * (220.0 / dist), 1.0, 9.0);
  gl_Position = projectionMatrix * view;
  // A mote that passes through the camera would otherwise become a full-screen
  // green flash: point size is an inverse-distance function, and the volume is
  // anchored to the camera. Fade the near ones out and cap the far size.
  vAlpha = (0.30 + 0.45 * (0.5 + 0.5 * sin(uTime * 2.0 + aPhase * 6.2831)))
    * smoothstep(0.8, 3.5, dist);
}
`;

const FIREFLY_FRAGMENT = `
uniform vec3 uColor;
varying float vAlpha;
void main() {
  float d = length(gl_PointCoord - vec2(0.5));
  float alpha = smoothstep(0.5, 0.08, d) * vAlpha;
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(uColor, alpha);
  #include <tonemapping_fragment>
  #include <encodings_fragment>
}
`;

const SKY_VERTEX = `
varying vec3 vDir;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vDir = normalize(world.xyz - cameraPosition);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const SKY_FRAGMENT = `
uniform vec3 uTop;
uniform vec3 uBottom;
uniform vec3 uSunColor;
uniform vec3 uSunDir;
varying vec3 vDir;
void main() {
  vec3 dir = normalize(vDir);
  float h = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 color = mix(uBottom, uTop, pow(h, 0.8));
  float sun = pow(max(dot(dir, normalize(uSunDir)), 0.0), 24.0);
  color += uSunColor * sun * 0.55;
  gl_FragColor = vec4(color, 1.0);
  #include <tonemapping_fragment>
  #include <encodings_fragment>
}
`;

// ─── Builder ─────────────────────────────────────────────────────────────────

interface TreePlacement {
  x: number;
  y: number;
  z: number;
  height: number;
  radius: number;
  yaw: number;
  tiltX: number;
  tiltZ: number;
  /** Share of the leaf population this tree's canopy receives. */
  weight: number;
}

interface Bird {
  cx: number;
  cz: number;
  radius: number;
  y: number;
  speed: number;
  phase: number;
  scale: number;
  perched: boolean;
  timer: number;
  px: number;
  py: number;
  pz: number;
}

interface Insect {
  cx: number;
  cz: number;
  radius: number;
  y: number;
  speed: number;
  phase: number;
  scale: number;
}

interface PerchPoint {
  x: number;
  y: number;
  z: number;
}

interface FallingLeaf {
  x: number;
  y: number;
  z: number;
  speed: number;
  sway: number;
  spin: number;
  scale: number;
}

export function buildVerdantHollowWorld(options: VerdantWorldOptions = {}): VerdantWorld {
  const seed = options.seed ?? VERDANT_SEED;
  const floorSize = Math.max(128, options.floorSizeMetres ?? VERDANT_FLOOR_SIZE_METRES);
  const clearings = options.clearings ?? [];

  function isClear(x: number, z: number): boolean {
    for (const clearing of clearings) {
      const dx = x - clearing.x;
      const dz = z - clearing.z;
      if (dx * dx + dz * dz < clearing.radius * clearing.radius) return false;
    }
    return true;
  }

  const heightAt: VerdantHeightSampler = (x: number, z: number): number => {
    const broad = fbm2D(x * 0.018 + 4.2, z * 0.018 - 1.7, seed, 4, 2.05, 0.5);
    const detail = fbm2D(x * 0.06 - 2.1, z * 0.06 + 8.3, seed + 91, 3, 2.1, 0.5);
    return (broad - 0.5) * 7.5 + (detail - 0.5) * 1.2;
  };

  const group = new THREE.Group();
  group.name = 'verdant-hollow';

  const timeUniform = { value: 0 };
  const disposables: Array<{ dispose: () => void }> = [];

  // ── Static: terrain ──────────────────────────────────────────────────────
  const terrainGeometry = new THREE.PlaneGeometry(floorSize, floorSize, VERDANT_FLOOR_SEGMENTS, VERDANT_FLOOR_SEGMENTS);
  terrainGeometry.rotateX(-Math.PI / 2);
  {
    const position = terrainGeometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < position.count; i += 1) {
      const x = position.getX(i);
      const z = position.getZ(i);
      position.setY(i, heightAt(x, z));
    }
    position.needsUpdate = true;
    terrainGeometry.computeVertexNormals();
    terrainGeometry.computeBoundingSphere();
  }

  const sunDirection = new THREE.Vector3();
  {
    const elevation = THREE.MathUtils.degToRad(58);
    const azimuth = THREE.MathUtils.degToRad(38);
    sunDirection.set(
      Math.cos(elevation) * Math.cos(azimuth),
      Math.sin(elevation),
      Math.cos(elevation) * Math.sin(azimuth),
    ).normalize();
  }

  const terrainMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: timeUniform,
      uSunDir: { value: sunDirection },
      uSunColor: { value: new THREE.Color(VERDANT_PALETTE.sun) },
      uFogColor: { value: new THREE.Color(VERDANT_PALETTE.fog) },
      uFogDensity: { value: 0.019 },
      uMoss: { value: new THREE.Color(VERDANT_PALETTE.moss) },
      uSoil: { value: new THREE.Color(VERDANT_PALETTE.soil) },
      uDeep: { value: new THREE.Color(0x0d1f12) },
    },
    vertexShader: TERRAIN_VERTEX,
    fragmentShader: TERRAIN_FRAGMENT,
  });
  const terrain = new THREE.Mesh(terrainGeometry, terrainMaterial);
  terrain.name = 'verdant-terrain';
  terrain.receiveShadow = false;
  terrain.frustumCulled = false;
  group.add(terrain);
  disposables.push(terrainGeometry, terrainMaterial);

  // ── Static: sky dome ─────────────────────────────────────────────────────
  // A real dome rather than `scene.background`: the host's sky gradient is a
  // screen-space texture, and a forest is mostly seen looking UP, where a screen
  // gradient reads as a flat wash. The dome gives a horizon, a zenith and a sun
  // that are all directions, and it follows the camera so it never runs out.
  const skyGeometry = new THREE.SphereGeometry(250, 32, 16);
  const skyMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTop: { value: new THREE.Color(VERDANT_PALETTE.skyTop) },
      uBottom: { value: new THREE.Color(VERDANT_PALETTE.skyBottom) },
      uSunColor: { value: new THREE.Color(VERDANT_PALETTE.sun) },
      uSunDir: { value: sunDirection },
    },
    vertexShader: SKY_VERTEX,
    fragmentShader: SKY_FRAGMENT,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
  });
  const sky = new THREE.Mesh(skyGeometry, skyMaterial);
  sky.name = 'verdant-sky';
  sky.frustumCulled = false;
  sky.renderOrder = -1;
  group.add(sky);
  disposables.push(skyGeometry, skyMaterial);

  // ── Static: stone arches ─────────────────────────────────────────────────
  // The forest's set pieces: three mossy half-torus arches, half-buried at the
  // springline so they read as ruins rather than props. A torus arc is the
  // cheapest true arch there is — no CSG, no model file, 288 triangles each.
  const archGeometry = new THREE.TorusGeometry(7, 1.4, 8, 18, Math.PI);
  const stoneMaterial = new THREE.MeshLambertMaterial({ color: 0x6f7a6a, flatShading: true });
  const archPlacements = [
    { x: -42, z: 28, rotation: 0.35, scale: 1.15 },
    { x: 46, z: -30, rotation: -0.55, scale: 0.9 },
    { x: 8, z: 62, rotation: 1.15, scale: 1.0 },
  ];
  const arches = new THREE.Group();
  arches.name = 'verdant-arches';
  for (const placement of archPlacements) {
    const arch = new THREE.Mesh(archGeometry, stoneMaterial);
    arch.name = 'verdant-arch';
    arch.position.set(placement.x, heightAt(placement.x, placement.z) - 0.6, placement.z);
    arch.rotation.y = placement.rotation;
    arch.scale.setScalar(placement.scale);
    arches.add(arch);
  }
  group.add(arches);
  disposables.push(archGeometry, stoneMaterial);

  // ── Static: hemisphere fill ──────────────────────────────────────────────
  // The host's sun and ambient are a single directional key and a flat colour.
  // Foliage needs a sky-to-ground gradient to read as volume: the top of every
  // leaf catches pale green, the underside sits in warm brown. A hemisphere
  // light is the cheapest way to get that, and it is part of the world (removed
  // with the group) rather than a second writer of the engine's ambient.
  const hemi = new THREE.HemisphereLight(0xcfe8c0, 0x2a1f12, 1.05);
  hemi.name = 'verdant-hemi';
  group.add(hemi);

  const staticTriangles =
    geometryTriangleCount(terrainGeometry) +
    geometryTriangleCount(skyGeometry) +
    geometryTriangleCount(archGeometry) * archPlacements.length;
  const staticDrawCalls = 2 + archPlacements.length;

  // ── Static: shared geometry and materials ────────────────────────────────
  const leafGeometry = buildLeafGeometry();
  const fernGeometry = buildFernGeometry();
  const trunkGeometry = buildTrunkGeometry();
  const stemGeometry = buildMushroomStemGeometry();
  const rootGeometry = buildRootGeometry();
  const contactShadowGeometry = buildContactShadowGeometry();
  const capGeometry = buildMushroomCapGeometry();
  const shaftGeometry = buildShaftGeometry();
  const shaftPoolGeometry = new THREE.CircleGeometry(1, 16);
  shaftPoolGeometry.rotateX(-Math.PI / 2);
  const shaftPoolMaterial = new THREE.MeshBasicMaterial({
    color: VERDANT_PALETTE.shaft,
    transparent: true,
    opacity: 0.1,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const rockGeometry = buildRockGeometry();
  const flowerGeometry = buildFlowerGeometry();
  const birdGeometry = buildBirdGeometry();
  const insectGeometry = buildInsectGeometry();
  const fallingLeafGeometry = buildLeafGeometry();
  fallingLeafGeometry.scale(0.16, 0.16, 0.16);

  const leafMaterial = new THREE.MeshPhongMaterial({
    color: 0xffffff,
    vertexColors: true,
    side: THREE.DoubleSide,
    emissive: new THREE.Color(0x0c2a12),
    emissiveIntensity: 0.45,
    specular: new THREE.Color(0x1a2a12),
    shininess: 8,
  });
  applyWind(leafMaterial, timeUniform, 0.16);

  const fernMaterial = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
    side: THREE.DoubleSide,
    emissive: new THREE.Color(0x061a08),
    emissiveIntensity: 0.3,
  });
  applyWind(fernMaterial, timeUniform, 0.22);

  const trunkMaterial = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    flatShading: true,
  });

  const stemMaterial = new THREE.MeshLambertMaterial({
    color: VERDANT_PALETTE.mushroomStem,
    flatShading: true,
  });

  const capMaterial = new THREE.MeshPhongMaterial({
    color: 0xffffff,
    emissive: new THREE.Color(VERDANT_PALETTE.mushroomEmissive),
    emissiveIntensity: 0.9,
    shininess: 90,
    side: THREE.DoubleSide,
  });

  const rockMaterial = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    flatShading: true,
  });

  const rootMaterial = new THREE.MeshLambertMaterial({
    color: 0x5a4a36,
    flatShading: true,
  });

  const contactShadowMaterial = new THREE.MeshBasicMaterial({
    color: 0x000000,
    transparent: true,
    opacity: 0.32,
    depthWrite: false,
  });

  const floatingRockMaterial = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    flatShading: true,
  });
  applyRockBob(floatingRockMaterial, timeUniform);

  const flowerMaterial = new THREE.MeshBasicMaterial({
    color: 0xffffff,
  });

  const birdMaterial = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
    side: THREE.DoubleSide,
    flatShading: true,
  });
  applyBirdFlap(birdMaterial, timeUniform);

  const insectMaterial = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
    side: THREE.DoubleSide,
    flatShading: true,
  });
  applyInsectFlap(insectMaterial, timeUniform);

  const shaftMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: timeUniform,
      uColor: { value: new THREE.Color(VERDANT_PALETTE.shaft) },
      uOpacity: { value: 0.22 },
    },
    vertexShader: SHAFT_VERTEX,
    fragmentShader: SHAFT_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    // FrontSide on purpose: a camera that walks into a shaft must see through
    // it, not be surrounded by the inside of a glowing cone.
    side: THREE.FrontSide,
  });

  const fireflyPixelRatio = typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number'
    ? Math.min(2, Math.max(1, window.devicePixelRatio))
    : 1;
  const fireflyMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: timeUniform,
      uPixelRatio: { value: fireflyPixelRatio },
      uColor: { value: new THREE.Color(VERDANT_PALETTE.firefly) },
    },
    vertexShader: FIREFLY_VERTEX,
    fragmentShader: FIREFLY_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const mushroomGlowMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uPixelRatio: { value: fireflyPixelRatio },
    },
    vertexShader: `
      uniform float uPixelRatio;
      attribute float aSize;
      attribute vec3 aColor;
      varying vec3 vColor;
      void main() {
        vec4 view = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp(aSize * uPixelRatio * (140.0 / max(0.5, -view.z)), 1.0, 22.0);
        gl_Position = projectionMatrix * view;
        vColor = aColor;
      }
    `,
    fragmentShader: `
      varying vec3 vColor;
      void main() {
        float d = length(gl_PointCoord - vec2(0.5));
        float alpha = smoothstep(0.5, 0.0, d) * 0.35;
        if (alpha < 0.004) discard;
        gl_FragColor = vec4(vColor, alpha);
        #include <tonemapping_fragment>
        #include <encodings_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const wispMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: timeUniform,
      uPixelRatio: { value: fireflyPixelRatio },
    },
    vertexShader: `
      uniform float uTime;
      uniform float uPixelRatio;
      attribute float aPhase;
      varying float vAlpha;
      varying float vPhase;
      void main() {
        vec3 p = position;
        p.x += sin(uTime * 0.2 + aPhase * 1.7) * 1.4;
        p.z += cos(uTime * 0.17 + aPhase) * 1.4;
        p.y += sin(uTime * 0.4 + aPhase) * 0.5;
        vec4 view = modelViewMatrix * vec4(p, 1.0);
        gl_PointSize = clamp(24.0 * uPixelRatio / max(1.0, -view.z), 2.0, 24.0);
        gl_Position = projectionMatrix * view;
        vAlpha = 0.12 + 0.1 * sin(uTime * 0.8 + aPhase * 3.0);
        vPhase = aPhase;
      }
    `,
    fragmentShader: `
      varying float vAlpha;
      varying float vPhase;
      void main() {
        float d = length(gl_PointCoord - vec2(0.5));
        float halo = smoothstep(0.5, 0.0, d);
        float core = pow(max(0.0, 1.0 - d * 2.0), 3.0);
        vec3 tint = mix(vec3(1.0, 0.9, 0.62), vec3(0.62, 1.0, 0.9), 0.5 + 0.5 * sin(vPhase * 2.3));
        gl_FragColor = vec4(tint, (halo * 0.15 + core * 0.3) * vAlpha);
        #include <tonemapping_fragment>
        #include <encodings_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const fallingLeafMaterial = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
    side: THREE.DoubleSide,
    emissive: new THREE.Color(0x0a1f0c),
    emissiveIntensity: 0.25,
  });

  disposables.push(
    leafGeometry,
    fernGeometry,
    trunkGeometry,
    stemGeometry,
    rootGeometry,
    contactShadowGeometry,
    capGeometry,
    shaftGeometry,
    shaftPoolGeometry,
    rockGeometry,
    flowerGeometry,
    birdGeometry,
    insectGeometry,
    fallingLeafGeometry,
    leafMaterial,
    fernMaterial,
    trunkMaterial,
    stemMaterial,
    rootMaterial,
    contactShadowMaterial,
    capMaterial,
    rockMaterial,
    floatingRockMaterial,
    flowerMaterial,
    birdMaterial,
    insectMaterial,
    shaftPoolMaterial,
    shaftMaterial,
    fireflyMaterial,
    mushroomGlowMaterial,
    wispMaterial,
    fallingLeafMaterial,
  );

  // ── Dynamic state ────────────────────────────────────────────────────────
  let load: VerdantLoadConfig = clampVerdantLoad(options.load ?? DEFAULT_VERDANT_LOAD);
  let dynamicMeshes: THREE.Object3D[] = [];
  /**
   * Per-load GPU resources that are NOT `InstancedMesh` instance buffers.
   *
   * A `Points` object owns a `BufferGeometry` of its own, and that geometry has
   * to be disposed when the population is rebuilt. Keeping it in
   * `dynamicMeshes` would make the draw-call count lie (it is not a draw) and
   * `disposeDynamic` would skip it (it only knows how to release instanced
   * buffers), so it gets its own list.
   */
  let dynamicDisposables: Array<{ dispose: () => void }> = [];
  let fallingLeaves: FallingLeaf[] = [];
  let fallingLeafMesh: THREE.InstancedMesh | null = null;
  let birdMesh: THREE.InstancedMesh | null = null;
  let birdData: Bird[] = [];
  let insectMesh: THREE.InstancedMesh | null = null;
  let insectData: Insect[] = [];
  let perchPoints: PerchPoint[] = [];
  let treeColliders: Array<{ x: number; z: number; radius: number }> = [];
  let fireflyPoints: THREE.Points | null = null;
  let cachedStats: VerdantWorldStats = {
    triangles: 0,
    drawCalls: 0,
    instances: 0,
    load,
  };

  const scratchMatrix = new THREE.Matrix4();
  const scratchPosition = new THREE.Vector3();
  const scratchQuaternion = new THREE.Quaternion();
  const scratchScale = new THREE.Vector3();
  const scratchEuler = new THREE.Euler();
  const scratchAxis = new THREE.Vector3();
  const scratchColor = new THREE.Color();
  const renderOrigin = new THREE.Vector3();
  const leafColorA = new THREE.Color(VERDANT_PALETTE.leafBase);
  const leafColorB = new THREE.Color(VERDANT_PALETTE.leafTip);
  const fernColorA = new THREE.Color(VERDANT_PALETTE.fernBase);
  const fernColorB = new THREE.Color(VERDANT_PALETTE.fernTip);
  const mushroomColors = [
    new THREE.Color(VERDANT_PALETTE.mushroomCap),
    new THREE.Color(0xff7ae0),
    new THREE.Color(0xffc46b),
    new THREE.Color(0x8affc1),
  ];
  const rockColorA = new THREE.Color(0x5f6b58);
  const rockColorB = new THREE.Color(0x8a8f6a);
  const flowerColors = [
    new THREE.Color(0xff5ad1),
    new THREE.Color(0xff9ad5),
    new THREE.Color(0x7af0ff),
    new THREE.Color(0xffd27a),
  ];

  function makeInstanced(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    count: number,
    name: string,
    dynamic: boolean,
  ): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, count));
    mesh.count = count;
    mesh.name = name;
    // The batch spans the whole wood, so its bounding sphere always intersects
    // the frustum; culling it per batch would be a no-op and culling it wrongly
    // would make the whole forest vanish. Three computes the sphere from the
    // geometry, not the instances, so it is not a useful test here.
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(dynamic ? THREE.DynamicDrawUsage : THREE.StaticDrawUsage);
    return mesh;
  }

  function addDynamic(object: THREE.Object3D): void {
    group.add(object);
    dynamicMeshes.push(object);
  }

  function disposeDynamic(): void {
    for (const mesh of dynamicMeshes) {
      mesh.removeFromParent();
      if (mesh instanceof THREE.InstancedMesh) {
        mesh.dispose();
      }
    }
    for (const item of dynamicDisposables) {
      item.dispose();
    }
    dynamicMeshes = [];
    dynamicDisposables = [];
    fallingLeaves = [];
    fallingLeafMesh = null;
    birdMesh = null;
    birdData = [];
    insectMesh = null;
    insectData = [];
    perchPoints = [];
    treeColliders = [];
    fireflyPoints = null;
  }

  function buildTrees(rng: () => number, count: number): TreePlacement[] {
    const trees: TreePlacement[] = [];
    if (count > 0) {
      // The heart tree: one landmark at the centre of the wood, with a canopy
      // several times the share of an ordinary tree. It is the thing the camera
      // sees from every point on the path, and the thing that makes the wood
      // read as a place rather than a distribution.
      trees.push({
        x: 0,
        y: heightAt(0, 0),
        z: 0,
        height: 68,
        radius: 4.2,
        yaw: 0.4,
        tiltX: 0,
        tiltZ: 0,
        weight: 10,
      });
    }
    for (let i = trees.length; i < count; i += 1) {
      let x = 0;
      let z = 0;
      // Re-sample rather than accept a trunk on the walking line. A rejected
      // position is not a skipped tree: the loop keeps the population exact and
      // the RNG sequence stays deterministic.
      for (let attempt = 0; attempt < 32; attempt += 1) {
        const angle = rng() * Math.PI * 2;
        const radius = Math.sqrt(rng()) * VERDANT_WORLD_RADIUS_METRES;
        x = Math.cos(angle) * radius;
        z = Math.sin(angle) * radius;
        if (isClear(x, z)) break;
      }
      const height = 16 + rng() * 26;
      trees.push({
        x,
        y: heightAt(x, z),
        z,
        height,
        radius: 0.32 + rng() * 0.5 + height * 0.012,
        yaw: rng() * Math.PI * 2,
        tiltX: (rng() - 0.5) * 0.06,
        tiltZ: (rng() - 0.5) * 0.06,
        weight: 1,
      });
    }
    return trees;
  }

  function buildPopulation(config: VerdantLoadConfig): void {
    const rng = createSeededRandom(seed);
    const trees = buildTrees(rng, config.trees);
    treeColliders = trees.map((tree) => ({ x: tree.x, z: tree.z, radius: tree.radius * 0.9 }));

    if (config.trees > 0) {
      const trunks = makeInstanced(trunkGeometry, trunkMaterial, config.trees, 'verdant-trunks', false);
      for (let i = 0; i < trees.length; i += 1) {
        const tree = trees[i];
        scratchPosition.set(tree.x, tree.y, tree.z);
        scratchEuler.set(tree.tiltX, tree.yaw, tree.tiltZ);
        scratchQuaternion.setFromEuler(scratchEuler);
        scratchScale.set(tree.radius, tree.height, tree.radius);
        scratchMatrix.compose(scratchPosition, scratchQuaternion, scratchScale);
        trunks.setMatrixAt(i, scratchMatrix);
        const shade = 0.55 + (i % 7) * 0.06;
        scratchColor.setHex(VERDANT_PALETTE.bark).multiplyScalar(shade);
        trunks.setColorAt(i, scratchColor);
      }
      trunks.instanceMatrix.needsUpdate = true;
      if (trunks.instanceColor) trunks.instanceColor.needsUpdate = true;
      addDynamic(trunks);

      const roots = makeInstanced(rootGeometry, rootMaterial, config.trees * 4, 'verdant-roots', false);
      let rootIndex = 0;
      for (const tree of trees) {
        for (let k = 0; k < 4; k += 1) {
          const angle = tree.yaw + (k / 4) * Math.PI * 2 + rng() * 0.4;
          const tilt = 1.0 + rng() * 0.25;
          scratchAxis.set(-Math.sin(angle), 0, Math.cos(angle)).normalize();
          scratchQuaternion.setFromAxisAngle(scratchAxis, tilt);
          scratchPosition.set(
            tree.x + Math.cos(angle) * tree.radius * 0.5,
            tree.y + 0.08,
            tree.z + Math.sin(angle) * tree.radius * 0.5,
          );
          scratchScale.set(tree.radius * 0.85, tree.radius * 3.6, tree.radius * 0.85);
          scratchMatrix.compose(scratchPosition, scratchQuaternion, scratchScale);
          roots.setMatrixAt(rootIndex, scratchMatrix);
          scratchColor.setHex(0x5a4a36).multiplyScalar(0.7 + rng() * 0.5);
          roots.setColorAt(rootIndex, scratchColor);
          rootIndex += 1;
        }
      }
      roots.instanceMatrix.needsUpdate = true;
      if (roots.instanceColor) roots.instanceColor.needsUpdate = true;
      addDynamic(roots);

      const shadows = makeInstanced(contactShadowGeometry, contactShadowMaterial, config.trees, 'verdant-tree-shadows', false);
      for (let i = 0; i < trees.length; i += 1) {
        const tree = trees[i];
        scratchPosition.set(tree.x, tree.y + 0.06, tree.z);
        scratchQuaternion.identity();
        const spread = tree.radius * 3.6;
        scratchScale.set(spread, 1, spread);
        scratchMatrix.compose(scratchPosition, scratchQuaternion, scratchScale);
        shadows.setMatrixAt(i, scratchMatrix);
      }
      shadows.instanceMatrix.needsUpdate = true;
      shadows.renderOrder = 1;
      addDynamic(shadows);
    }

    if (config.leaves > 0 && trees.length > 0) {
      const leaves = makeInstanced(leafGeometry, leafMaterial, config.leaves, 'verdant-leaves', false);
      const totalWeight = trees.reduce((sum, tree) => sum + tree.weight, 0);
      let leafIndex = 0;

      const placeLeaf = (tree: TreePlacement): void => {
        if (leafIndex >= config.leaves) return;
        const clusterAngle = rng() * Math.PI * 2;
        const clusterRadius = tree.radius * (2.2 + rng() * 6.5);
        const x = tree.x + Math.cos(clusterAngle) * clusterRadius;
        const z = tree.z + Math.sin(clusterAngle) * clusterRadius;
        const y = tree.y + tree.height * (0.55 + rng() * 0.45) + (rng() - 0.5) * 2.4;
        const size = 1.0 + rng() * 1.8;
        scratchPosition.set(x, Math.max(tree.y + 1.5, y), z);
        scratchEuler.set(rng() * Math.PI, rng() * Math.PI * 2, rng() * Math.PI);
        scratchQuaternion.setFromEuler(scratchEuler);
        scratchScale.set(size, size, size);
        scratchMatrix.compose(scratchPosition, scratchQuaternion, scratchScale);
        leaves.setMatrixAt(leafIndex, scratchMatrix);
        const heightMix = THREE.MathUtils.clamp((y - tree.y) / tree.height, 0, 1);
        scratchColor.copy(leafColorA).lerp(leafColorB, 0.25 + heightMix * 0.6 + rng() * 0.15);
        leaves.setColorAt(leafIndex, scratchColor);
        leafIndex += 1;
      };

      for (const tree of trees) {
        const share = Math.round((config.leaves * tree.weight) / totalWeight);
        for (let i = 0; i < share && leafIndex < config.leaves; i += 1) {
          placeLeaf(tree);
        }
      }
      // Rounding can leave a handful of leaves unassigned; the heart tree is the
      // right place for them, not a random tree.
      while (leafIndex < config.leaves) {
        placeLeaf(trees[0]);
      }

      leaves.instanceMatrix.needsUpdate = true;
      if (leaves.instanceColor) leaves.instanceColor.needsUpdate = true;
      addDynamic(leaves);
    }

    if (config.ferns > 0) {
      const ferns = makeInstanced(fernGeometry, fernMaterial, config.ferns, 'verdant-ferns', false);
      for (let i = 0; i < config.ferns; i += 1) {
        const angle = rng() * Math.PI * 2;
        const radius = Math.sqrt(rng()) * (VERDANT_WORLD_RADIUS_METRES - 8);
        const x = Math.cos(angle) * radius;
        const z = Math.sin(angle) * radius;
        const y = heightAt(x, z);
        const size = 0.36 + rng() * 0.72;
        scratchPosition.set(x, y, z);
        scratchEuler.set((rng() - 0.5) * 0.25, rng() * Math.PI * 2, (rng() - 0.5) * 0.25);
        scratchQuaternion.setFromEuler(scratchEuler);
        scratchScale.set(size, size * (0.7 + rng() * 0.9), size);
        scratchMatrix.compose(scratchPosition, scratchQuaternion, scratchScale);
        ferns.setMatrixAt(i, scratchMatrix);
        scratchColor.copy(fernColorA).lerp(fernColorB, rng());
        ferns.setColorAt(i, scratchColor);
      }
      ferns.instanceMatrix.needsUpdate = true;
      if (ferns.instanceColor) ferns.instanceColor.needsUpdate = true;
      addDynamic(ferns);
    }

    if (config.mushrooms > 0) {
      const stems = makeInstanced(stemGeometry, stemMaterial, config.mushrooms, 'verdant-mushroom-stems', false);
      const caps = makeInstanced(capGeometry, capMaterial, config.mushrooms, 'verdant-mushroom-caps', false);
      const glowPositions = new Float32Array(config.mushrooms * 3);
      const glowColors = new Float32Array(config.mushrooms * 3);
      const glowSizes = new Float32Array(config.mushrooms);
      for (let i = 0; i < config.mushrooms; i += 1) {
        const angle = rng() * Math.PI * 2;
        const radius = Math.sqrt(rng()) * (VERDANT_WORLD_RADIUS_METRES - 10);
        const x = Math.cos(angle) * radius;
        const z = Math.sin(angle) * radius;
        const y = heightAt(x, z);
        const stemHeight = 0.25 + rng() * 1.1;
        const stemRadius = 0.6 + rng() * 0.8;
        const capRadius = 0.16 + rng() * 0.42;
        scratchPosition.set(x, y, z);
        scratchQuaternion.identity();
        scratchScale.set(stemRadius, stemHeight, stemRadius);
        scratchMatrix.compose(scratchPosition, scratchQuaternion, scratchScale);
        stems.setMatrixAt(i, scratchMatrix);
        scratchPosition.set(x, y + stemHeight, z);
        scratchScale.set(capRadius, capRadius * 0.7, capRadius);
        scratchMatrix.compose(scratchPosition, scratchQuaternion, scratchScale);
        caps.setMatrixAt(i, scratchMatrix);
        scratchColor.copy(mushroomColors[i % mushroomColors.length]);
        caps.setColorAt(i, scratchColor);
        glowPositions[i * 3] = x;
        glowPositions[i * 3 + 1] = y + stemHeight + capRadius * 0.35;
        glowPositions[i * 3 + 2] = z;
        glowColors[i * 3] = scratchColor.r;
        glowColors[i * 3 + 1] = scratchColor.g;
        glowColors[i * 3 + 2] = scratchColor.b;
        glowSizes[i] = 8 + capRadius * 40;
      }
      stems.instanceMatrix.needsUpdate = true;
      caps.instanceMatrix.needsUpdate = true;
      if (caps.instanceColor) caps.instanceColor.needsUpdate = true;
      addDynamic(stems);
      addDynamic(caps);

      const glowGeometry = new THREE.BufferGeometry();
      glowGeometry.setAttribute('position', new THREE.BufferAttribute(glowPositions, 3));
      glowGeometry.setAttribute('aColor', new THREE.BufferAttribute(glowColors, 3));
      glowGeometry.setAttribute('aSize', new THREE.BufferAttribute(glowSizes, 1));
      const glow = new THREE.Points(glowGeometry, mushroomGlowMaterial);
      glow.name = 'verdant-mushroom-glow';
      glow.frustumCulled = false;
      glow.renderOrder = 3;
      addDynamic(glow);
      dynamicDisposables.push(glowGeometry);
    }

    if (config.rocks > 0) {
      const rocks = makeInstanced(rockGeometry, rockMaterial, config.rocks, 'verdant-rocks', false);
      const placements: Array<{ x: number; z: number; y: number; size: number }> = [];
      for (let i = 0; i < config.rocks; i += 1) {
        const angle = rng() * Math.PI * 2;
        const radius = Math.sqrt(rng()) * (VERDANT_WORLD_RADIUS_METRES - 6);
        const x = Math.cos(angle) * radius;
        const z = Math.sin(angle) * radius;
        const base = heightAt(x, z);
        const standing = i % 9 === 0;
        const size = 0.7 + rng() * 3.4;
        const sx = standing ? size * 0.55 : size;
        const sy = standing ? size * (1.8 + rng() * 1.6) : size * (0.6 + rng() * 0.5);
        const sz = standing ? size * 0.55 : size * (0.8 + rng() * 0.5);
        scratchPosition.set(x, base + sy * 0.35, z);
        scratchEuler.set((rng() - 0.5) * 0.5, rng() * Math.PI * 2, (rng() - 0.5) * 0.5);
        scratchQuaternion.setFromEuler(scratchEuler);
        scratchScale.set(sx, sy, sz);
        scratchMatrix.compose(scratchPosition, scratchQuaternion, scratchScale);
        rocks.setMatrixAt(i, scratchMatrix);
        scratchColor.copy(rockColorA).lerp(rockColorB, rng());
        rocks.setColorAt(i, scratchColor);
        placements.push({ x, z, y: base, size: Math.max(sx, sz) });
      }
      rocks.instanceMatrix.needsUpdate = true;
      if (rocks.instanceColor) rocks.instanceColor.needsUpdate = true;
      addDynamic(rocks);

      const rockShadows = makeInstanced(contactShadowGeometry, contactShadowMaterial, config.rocks, 'verdant-rock-shadows', false);
      for (let i = 0; i < placements.length; i += 1) {
        const rock = placements[i];
        scratchPosition.set(rock.x, rock.y + 0.055, rock.z);
        scratchQuaternion.identity();
        scratchScale.set(rock.size * 1.5, 1, rock.size * 1.5);
        scratchMatrix.compose(scratchPosition, scratchQuaternion, scratchScale);
        rockShadows.setMatrixAt(i, scratchMatrix);
      }
      rockShadows.instanceMatrix.needsUpdate = true;
      rockShadows.renderOrder = 1;
      addDynamic(rockShadows);
    }

    // A fixed dozen floating boulders. Not part of the population ladder: they
    // are set dressing, and a benchmark that varies them would be measuring a
    // different scene at every rung.
    {
      const floaters = makeInstanced(rockGeometry, floatingRockMaterial, VERDANT_FLOATING_ROCK_COUNT, 'verdant-floating-rocks', false);
      for (let i = 0; i < VERDANT_FLOATING_ROCK_COUNT; i += 1) {
        const angle = (i / VERDANT_FLOATING_ROCK_COUNT) * Math.PI * 2 + rng() * 0.45;
        const radius = 16 + rng() * 72;
        const x = Math.cos(angle) * radius;
        const z = Math.sin(angle) * radius;
        const size = 1.1 + rng() * 2.2;
        scratchPosition.set(x, heightAt(x, z) + 5 + rng() * 7, z);
        scratchEuler.set(rng() * Math.PI, rng() * Math.PI * 2, rng() * Math.PI);
        scratchQuaternion.setFromEuler(scratchEuler);
        scratchScale.set(size, size * (0.7 + rng() * 0.5), size);
        scratchMatrix.compose(scratchPosition, scratchQuaternion, scratchScale);
        floaters.setMatrixAt(i, scratchMatrix);
        scratchColor.copy(rockColorA).lerp(rockColorB, rng());
        floaters.setColorAt(i, scratchColor);
      }
      floaters.instanceMatrix.needsUpdate = true;
      if (floaters.instanceColor) floaters.instanceColor.needsUpdate = true;
      addDynamic(floaters);
    }

    if (config.flowers > 0) {
      const flowers = makeInstanced(flowerGeometry, flowerMaterial, config.flowers, 'verdant-flowers', false);
      for (let i = 0; i < config.flowers; i += 1) {
        const angle = rng() * Math.PI * 2;
        const radius = Math.sqrt(rng()) * (VERDANT_WORLD_RADIUS_METRES - 4);
        const x = Math.cos(angle) * radius;
        const z = Math.sin(angle) * radius;
        const scale = 0.06 + rng() * 0.14;
        scratchPosition.set(x, heightAt(x, z) + 0.04, z);
        scratchEuler.set(rng() * Math.PI, rng() * Math.PI * 2, rng() * Math.PI);
        scratchQuaternion.setFromEuler(scratchEuler);
        scratchScale.set(scale, scale * (0.7 + rng() * 0.8), scale);
        scratchMatrix.compose(scratchPosition, scratchQuaternion, scratchScale);
        flowers.setMatrixAt(i, scratchMatrix);
        scratchColor.copy(flowerColors[i % flowerColors.length]);
        flowers.setColorAt(i, scratchColor);
      }
      flowers.instanceMatrix.needsUpdate = true;
      if (flowers.instanceColor) flowers.instanceColor.needsUpdate = true;
      addDynamic(flowers);
    }

    // A small amount of mystical light: ten slow wisps around the heart tree.
    // Fixed count and deliberately dim — atmosphere, not a second sun.
    {
      const count = 10;
      const positions = new Float32Array(count * 3);
      const phases = new Float32Array(count);
      for (let i = 0; i < count; i += 1) {
        const angle = (i / count) * Math.PI * 2 + rng() * 0.5;
        const radius = 3 + rng() * 7;
        positions[i * 3] = Math.cos(angle) * radius;
        positions[i * 3 + 1] = 1.2 + rng() * 2.8;
        positions[i * 3 + 2] = Math.sin(angle) * radius;
        phases[i] = rng() * Math.PI * 2;
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
      const wisps = new THREE.Points(geometry, wispMaterial);
      wisps.name = 'verdant-wisps';
      wisps.frustumCulled = false;
      wisps.renderOrder = 4;
      addDynamic(wisps);
      dynamicDisposables.push(geometry);
    }

    if (config.birds > 0) {
      const mesh = makeInstanced(birdGeometry, birdMaterial, config.birds, 'verdant-birds', true);
      const data: Bird[] = [];
      perchPoints = [];
      for (let i = 0; i < Math.min(trees.length, 64); i += 1) {
        const tree = trees[i];
        perchPoints.push({
          x: tree.x + (rng() - 0.5) * tree.radius * 5,
          y: tree.y + 4 + rng() * 8,
          z: tree.z + (rng() - 0.5) * tree.radius * 5,
        });
      }
      if (perchPoints.length === 0) {
        for (let i = 0; i < 16; i += 1) {
          const angle = rng() * Math.PI * 2;
          const radius = 12 + rng() * 80;
          const x = Math.cos(angle) * radius;
          const z = Math.sin(angle) * radius;
          perchPoints.push({ x, y: heightAt(x, z) + 2 + rng() * 5, z });
        }
      }

      for (let i = 0; i < config.birds; i += 1) {
        const perch = perchPoints[i % perchPoints.length];
        const perched = rng() < 0.55;
        const bird: Bird = {
          cx: perch.x,
          cz: perch.z,
          radius: 6 + rng() * 16,
          y: perch.y + 3 + rng() * 5,
          speed: 0.1 + rng() * 0.22,
          phase: rng() * Math.PI * 2,
          scale: 0.7 + rng() * 0.9,
          perched,
          timer: 2 + rng() * 8,
          px: perch.x,
          py: perch.y,
          pz: perch.z,
        };
        data.push(bird);
        if (perched) {
          scratchPosition.set(bird.px, bird.py, bird.pz);
          scratchEuler.set(0, rng() * Math.PI * 2, 0);
        } else {
          scratchPosition.set(
            bird.cx + Math.cos(bird.phase) * bird.radius,
            bird.y,
            bird.cz + Math.sin(bird.phase) * bird.radius,
          );
          scratchEuler.set(0, -bird.phase, 0);
        }
        scratchQuaternion.setFromEuler(scratchEuler);
        scratchScale.setScalar(bird.scale);
        scratchMatrix.compose(scratchPosition, scratchQuaternion, scratchScale);
        mesh.setMatrixAt(i, scratchMatrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
      addDynamic(mesh);
      birdMesh = mesh;
      birdData = data;
    }

    if (config.insects > 0) {
      const mesh = makeInstanced(insectGeometry, insectMaterial, config.insects, 'verdant-insects', true);
      const data: Insect[] = [];
      for (let i = 0; i < config.insects; i += 1) {
        const angle = rng() * Math.PI * 2;
        const radius = Math.sqrt(rng()) * (VERDANT_WORLD_RADIUS_METRES - 20);
        const insect: Insect = {
          cx: Math.cos(angle) * radius,
          cz: Math.sin(angle) * radius,
          radius: 1 + rng() * 4,
          y: 0.5 + rng() * 1.9,
          speed: 0.6 + rng() * 1.6,
          phase: rng() * Math.PI * 2,
          scale: 0.1 + rng() * 0.14,
        };
        data.push(insect);
        scratchPosition.set(insect.cx + insect.radius, insect.y, insect.cz);
        scratchEuler.set(0, -insect.phase, 0);
        scratchQuaternion.setFromEuler(scratchEuler);
        scratchScale.setScalar(insect.scale);
        scratchMatrix.compose(scratchPosition, scratchQuaternion, scratchScale);
        mesh.setMatrixAt(i, scratchMatrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
      addDynamic(mesh);
      insectMesh = mesh;
      insectData = data;
    }

    if (config.shafts > 0) {
      const shafts = new THREE.Group();
      shafts.name = 'verdant-light-shafts';
      for (let i = 0; i < config.shafts; i += 1) {
        const angle = rng() * Math.PI * 2;
        const radius = 12 + Math.sqrt(rng()) * 130;
        const x = Math.cos(angle) * radius;
        const z = Math.sin(angle) * radius;
        const floor = heightAt(x, z);
        const top = VERDANT_CANOPY_HEIGHT_METRES + (rng() - 0.5) * 4;
        const height = Math.max(8, top - floor);
        const shaft = new THREE.Mesh(shaftGeometry, shaftMaterial);
        shaft.name = `verdant-shaft-${i}`;
        shaft.position.set(x, top, z);
        shaft.scale.set(0.7 + rng() * 0.9, height, 0.7 + rng() * 0.9);
        shaft.rotation.y = rng() * Math.PI * 2;
        shaft.renderOrder = 2;
        shafts.add(shaft);

        const pool = new THREE.Mesh(shaftPoolGeometry, shaftPoolMaterial);
        pool.name = `verdant-shaft-pool-${i}`;
        pool.position.set(x, floor + 0.06, z);
        const poolRadius = 2.5 + rng() * 3.5;
        pool.scale.set(poolRadius, 1, poolRadius);
        pool.renderOrder = 2;
        shafts.add(pool);
      }
      addDynamic(shafts);
    }

    if (config.fireflies > 0) {
      const positions = new Float32Array(config.fireflies * 3);
      const phases = new Float32Array(config.fireflies);
      const speeds = new Float32Array(config.fireflies);
      const sizes = new Float32Array(config.fireflies);
      for (let i = 0; i < config.fireflies; i += 1) {
        positions[i * 3] = (rng() - 0.5) * 130;
        positions[i * 3 + 1] = 1 + rng() * 31;
        positions[i * 3 + 2] = (rng() - 0.5) * 130;
        phases[i] = rng() * Math.PI * 2;
        speeds[i] = 0.2 + rng() * 1.1;
        sizes[i] = 0.6 + rng() * 1.4;
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
      geometry.setAttribute('aSpeed', new THREE.BufferAttribute(speeds, 1));
      geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
      const points = new THREE.Points(geometry, fireflyMaterial);
      points.name = 'verdant-fireflies';
      points.frustumCulled = false;
      points.renderOrder = 3;
      addDynamic(points);
      fireflyPoints = points;
      // The points own their geometry; the material is shared and disposed once.
      dynamicDisposables.push(geometry);
    }

    if (config.fallingLeaves > 0) {
      const leaves: FallingLeaf[] = [];
      for (let i = 0; i < config.fallingLeaves; i += 1) {
        const angle = rng() * Math.PI * 2;
        const radius = Math.sqrt(rng()) * 70;
        const x = Math.cos(angle) * radius;
        const z = Math.sin(angle) * radius;
        leaves.push({
          x,
          y: 2 + rng() * 29,
          z,
          speed: 0.35 + rng() * 0.75,
          sway: rng() * Math.PI * 2,
          spin: (rng() - 0.5) * 2.4,
          scale: 0.7 + rng() * 0.9,
        });
      }
      const mesh = makeInstanced(fallingLeafGeometry, fallingLeafMaterial, config.fallingLeaves, 'verdant-falling-leaves', true);
      for (let i = 0; i < leaves.length; i += 1) {
        const leaf = leaves[i];
        scratchPosition.set(leaf.x, leaf.y, leaf.z);
        scratchEuler.set(leaf.sway, leaf.spin * 3, leaf.spin);
        scratchQuaternion.setFromEuler(scratchEuler);
        scratchScale.setScalar(leaf.scale);
        scratchMatrix.compose(scratchPosition, scratchQuaternion, scratchScale);
        mesh.setMatrixAt(i, scratchMatrix);
        scratchColor.copy(leafColorB).lerp(leafColorA, rng());
        mesh.setColorAt(i, scratchColor);
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      addDynamic(mesh);
      fallingLeafMesh = mesh;
      fallingLeaves = leaves;
    }
  }

  function recount(): void {
    let triangles = staticTriangles;
    let drawCalls = staticDrawCalls;
    for (const object of dynamicMeshes) {
      if (object instanceof THREE.InstancedMesh) {
        triangles += geometryTriangleCount(object.geometry) * object.count;
        drawCalls += 1;
      } else if (object instanceof THREE.Points) {
        // Points are not triangles; they are counted as instances only.
        drawCalls += 1;
      } else if (object instanceof THREE.Group) {
        object.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            triangles += geometryTriangleCount(child.geometry);
            drawCalls += 1;
          }
        });
      }
    }

    let instances = 0;
    for (const object of dynamicMeshes) {
      if (object instanceof THREE.InstancedMesh) instances += object.count;
      else if (object instanceof THREE.Points) instances += object.geometry.getAttribute('position').count;
    }

    cachedStats = {
      triangles: Math.round(triangles),
      drawCalls,
      instances,
      load,
    };
  }

  function applyLoad(config: Partial<VerdantLoadConfig>): VerdantLoadConfig {
    load = clampVerdantLoad(config);
    disposeDynamic();
    buildPopulation(load);
    recount();
    return load;
  }

  function updateBirds(elapsed: number, delta: number): void {
    const mesh = birdMesh;
    if (mesh === null || birdData.length === 0) return;
    for (let i = 0; i < birdData.length; i += 1) {
      const bird = birdData[i];
      bird.timer -= delta;
      if (bird.timer <= 0) {
        if (bird.perched) {
          // Take off: circle around the perch, then land somewhere else.
          bird.perched = false;
          bird.timer = 6 + Math.random() * 8;
          bird.cx = bird.px;
          bird.cz = bird.pz;
          bird.radius = 6 + Math.random() * 16;
          bird.y = bird.py + 3 + Math.random() * 5;
          bird.phase = Math.random() * Math.PI * 2;
        } else {
          bird.perched = true;
          bird.timer = 4 + Math.random() * 8;
          const perch = perchPoints[Math.floor(Math.random() * perchPoints.length)] ?? { x: bird.px, y: bird.py, z: bird.pz };
          bird.px = perch.x;
          bird.py = perch.y;
          bird.pz = perch.z;
        }
      }

      if (bird.perched) {
        scratchPosition.set(bird.px, bird.py, bird.pz);
        scratchEuler.set(0, Math.sin(elapsed * 0.4 + bird.phase) * 0.6, 0);
      } else {
        const angle = elapsed * bird.speed + bird.phase;
        scratchPosition.set(
          bird.cx + Math.cos(angle) * bird.radius,
          bird.y + Math.sin(elapsed * 0.7 + bird.phase) * 0.8,
          bird.cz + Math.sin(angle) * bird.radius,
        );
        scratchEuler.set(0, -angle, Math.sin(elapsed * 0.5 + bird.phase) * 0.18);
      }
      scratchQuaternion.setFromEuler(scratchEuler);
      scratchScale.setScalar(bird.scale);
      scratchMatrix.compose(scratchPosition, scratchQuaternion, scratchScale);
      mesh.setMatrixAt(i, scratchMatrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  function updateInsects(elapsed: number): void {
    const mesh = insectMesh;
    if (mesh === null || insectData.length === 0) return;
    for (let i = 0; i < insectData.length; i += 1) {
      const insect = insectData[i];
      const angle = elapsed * insect.speed + insect.phase;
      const x = insect.cx + Math.cos(angle) * insect.radius;
      const z = insect.cz + Math.sin(angle * 1.3) * insect.radius;
      const y = insect.y + Math.sin(elapsed * 3 + insect.phase) * 0.2;
      scratchPosition.set(x, y, z);
      scratchEuler.set(0, -angle, Math.sin(elapsed * 4 + insect.phase) * 0.3);
      scratchQuaternion.setFromEuler(scratchEuler);
      scratchScale.setScalar(insect.scale);
      scratchMatrix.compose(scratchPosition, scratchQuaternion, scratchScale);
      mesh.setMatrixAt(i, scratchMatrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  function updateFallingLeaves(delta: number, elapsed: number, camera: THREE.PerspectiveCamera): void {
    const mesh = fallingLeafMesh;
    if (mesh === null || fallingLeaves.length === 0) return;
    const range = 70;
    for (let i = 0; i < fallingLeaves.length; i += 1) {
      const leaf = fallingLeaves[i];
      leaf.y -= leaf.speed * delta;
      leaf.x += Math.sin(elapsed * 0.6 + leaf.sway) * 0.35 * delta;
      leaf.z += Math.cos(elapsed * 0.45 + leaf.sway * 1.3) * 0.35 * delta;

      // Wrap the flurry around the camera so the player is always inside it,
      // without moving the whole volume with the camera (which would look like
      // the leaves are nailed to the viewer).
      if (leaf.x - camera.position.x > range) leaf.x -= range * 2;
      else if (leaf.x - camera.position.x < -range) leaf.x += range * 2;
      if (leaf.z - camera.position.z > range) leaf.z -= range * 2;
      else if (leaf.z - camera.position.z < -range) leaf.z += range * 2;
      const floor = heightAt(leaf.x, leaf.z);
      if (leaf.y < floor + 0.15) {
        leaf.y = 26 + (i % 9);
      }

      scratchPosition.set(leaf.x, leaf.y, leaf.z);
      scratchEuler.set(
        elapsed * leaf.spin * 0.6 + leaf.sway,
        elapsed * leaf.spin * 0.4 + leaf.spin * 3,
        Math.sin(elapsed * 0.8 + leaf.sway) * 0.9,
      );
      scratchQuaternion.setFromEuler(scratchEuler);
      scratchScale.setScalar(leaf.scale);
      scratchMatrix.compose(scratchPosition, scratchQuaternion, scratchScale);
      mesh.setMatrixAt(i, scratchMatrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  buildPopulation(load);
  recount();

  return {
    group,
    heightAt,
    setLoad: applyLoad,
    getLoad: () => ({ ...load }),
    update(elapsedSeconds: number, deltaSeconds: number, camera: THREE.PerspectiveCamera): void {
      timeUniform.value = elapsedSeconds;
      // The dome is a child of the origin-shifted group, so its local position
      // has to undo the shift: local = camera + origin, world = camera.
      sky.position.set(
        camera.position.x + renderOrigin.x,
        camera.position.y + renderOrigin.y,
        camera.position.z + renderOrigin.z,
      );
      if (fireflyPoints !== null) {
        fireflyPoints.position.set(camera.position.x, 0, camera.position.z);
      }
      updateBirds(elapsedSeconds, deltaSeconds);
      updateInsects(elapsedSeconds);
      updateFallingLeaves(deltaSeconds, elapsedSeconds, camera);
    },
    applyRenderOrigin(origin: { x: number; y: number; z: number } | null): void {
      if (origin === null) {
        group.position.set(0, 0, 0);
        renderOrigin.set(0, 0, 0);
        return;
      }
      group.position.set(-origin.x, -origin.y, -origin.z);
      renderOrigin.set(origin.x, origin.y, origin.z);
    },
    collide(position: THREE.Vector3, radius: number): void {
      for (const collider of treeColliders) {
        const dx = position.x - collider.x;
        const dz = position.z - collider.z;
        const min = collider.radius + radius;
        const d2 = dx * dx + dz * dz;
        if (d2 < min * min && d2 > 1e-6) {
          const d = Math.sqrt(d2);
          position.x = collider.x + (dx / d) * min;
          position.z = collider.z + (dz / d) * min;
        }
      }
      const r = Math.hypot(position.x, position.z);
      if (r > 120) {
        position.x = (position.x / r) * 120;
        position.z = (position.z / r) * 120;
      }
      position.y = heightAt(position.x, position.z);
    },
    stats(): VerdantWorldStats {
      return cachedStats;
    },
    dispose(): void {
      disposeDynamic();
      group.removeFromParent();
      group.clear();
      for (const item of disposables) {
        item.dispose();
      }
      disposables.length = 0;
    },
  };
}