// File: client/src/2-systems/render/cinematic/Swarm.ts
//
// THOUSANDS OF AGENTS, ONE DRAW CALL
// ---------------------------------
// A flock of low-poly birds that fills the sky. Its purpose is to be the exact
// opposite of the terrain ladder: the terrain is ONE draw call holding four
// million triangles, and the swarm is ONE draw call holding a few thousand small
// moving things. Between them they bracket what a renderer is actually bad at.
//
// WHY THIS IS THE RIGHT COUNTERWEIGHT TO 4M TRIANGLES IN ONE DRAW
// ----------------------------------------------------------------
// The terrain measured 38.94 ms of GPU time at 4.00M triangles. That is a
// VERTEX and fill problem in one giant submission, and the obvious conclusion —
// "the GPU cannot do many triangles" — would be wrong. A swarm of 20 000 birds
// is 160 000 triangles and 20 000 separate animated transforms in the SAME draw
// call, so it separates the two questions the terrain rung cannot:
//   * is the cost the triangles, or
//   * is the cost the per-instance work?
//
// O(n), NEVER O(n²)
// -----------------
// A real boids implementation compares every agent against every neighbour, which
// at 20 000 agents is 400 million pair tests per frame — about four seconds of
// CPU, and it would measure the simulation rather than the renderer.
//
// So this is not boids. Each agent flies a deterministic Lissajous loop around a
// seed-derived home point, and the flock LOOKS coherent because the loops share a
// band of altitude and a common heading bias. That is a deliberate cheat and it is
// documented here rather than hidden: the thing under test is the renderer, and a
// simulation that costs four seconds a frame would drown it completely.
//
// WHY THE PER-INSTANCE MATRIX UPDATE IS PART OF THE MEASUREMENT
// -----------------------------------------------------------
// Rewriting 20 000 matrices on the CPU every frame IS the cost, and it is meant to
// be visible in `cpu update`. An instanced flock whose transforms are static would
// measure nothing at all: one upload, then free, forever. Motion is the point.
//
// DETERMINISM
// -----------
// No `Math.random` and no wall clock. Each agent's home point, phase and heading
// come from the integer noise hash, so the same seed gives the same flock — which
// is what makes a frame time comparable to the previous run's.

import * as THREE from 'three';
import { createSeededRandom } from './ShowcaseNoise';

/**
 * Triangles in the bird silhouette: body diamond plus two swept wings.
 *
 * 10, not the 8 this used to claim. The constant feeds the HUD's triangle
 * readout, so a wrong one under-reports a quarter of the flock — and a benchmark
 * that reports fewer triangles than it submits is worse than one that reports
 * none. Counted from `buildBirdGeometry`'s index buffer below: 2 body + 1 per
 * wing + 4 tail fill + 2 wing roots.
 */
export const BIRD_TRIANGLES = 10;

export interface SwarmOptions {
  readonly count: number;
  /** Horizontal extent the flock spreads across, metres. */
  readonly spreadMetres: number;
  /** Vertical band the flock occupies, metres. */
  readonly altitudeMin: number;
  readonly altitudeMax: number;
  /** Metres per second. */
  readonly speed: number;
  readonly scale: number;
  readonly seed: number;
}

export const DEFAULT_SWARM_OPTIONS: SwarmOptions = {
  count: 5000,
  spreadMetres: 7000,
  altitudeMin: 260,
  altitudeMax: 1200,
  speed: 26,
  scale: 3.2,
  seed: 90210,
};

/** Per-agent state. Structure-of-arrays, not an array of objects. */
interface SwarmAgents {
  readonly count: number;
  /** Home position — the centre of each agent's loop. */
  readonly homeX: Float32Array;
  readonly homeY: Float32Array;
  readonly homeZ: Float32Array;
  /** Phase offsets, so the flock does not pulse in unison. */
  readonly phaseA: Float32Array;
  readonly phaseB: Float32Array;
  /** Loop radii and vertical radii. */
  readonly radius: Float32Array;
  readonly climb: Float32Array;
  /** Per-agent scale, so the flock has a size distribution. */
  readonly size: Float32Array;
}

export interface Swarm {
  readonly group: THREE.Group;
  readonly options: SwarmOptions;
  readonly triangleCount: number;
  readonly drawCallCount: number;
  /** Absolute agent count actually instanced. */
  readonly count: number;
  /**
   * Advance every agent. Returns the time spent, in ms, measured inside the call
   * rather than inferred afterwards — the whole point is to attribute the cost.
   */
  update(elapsedSeconds: number): number;
  dispose(): void;
}

export function buildSwarm(options: Partial<SwarmOptions> = {}): Swarm {
  const config: SwarmOptions = { ...DEFAULT_SWARM_OPTIONS, ...stripUndefined(options) };
  const count = Math.max(0, Math.floor(config.count));

  const group = new THREE.Group();
  group.name = 'flythrough-swarm';

  if (count === 0) {
    return {
      group,
      options: config,
      triangleCount: 0,
      drawCallCount: 0,
      count: 0,
      update: () => 0,
      dispose: () => {
        group.removeFromParent();
        group.clear();
      },
    };
  }

  const agents = seedAgents(config);
  const geometry = buildBirdGeometry();
  const material = new THREE.MeshLambertMaterial({
    color: 0x2b2b33,
    side: THREE.DoubleSide,
    flatShading: true,
  });
  // NOT `vertexColors` — see the boulders in ShowcaseLandscape: a geometry with no
  // `color` attribute under a `vertexColors` material multiplies by an undeclared
  // attribute, and WebGL hands that the default (0, 0, 0). Every bird renders
  // black. This bit me once already.
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  mesh.name = 'flythrough-swarm-birds';
  // Unit-sized geometry scattered across kilometres: the bounding sphere is
  // meaningless, so culling is off. This is the documented cost of instancing at
  // this scale.
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  group.add(mesh);

  // Scratch, allocated once. A swarm that allocates matrices per frame would
  // measure the garbage collector.
  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const euler = new THREE.Euler();

  const update = (elapsedSeconds: number): number => {
    const startedAt = now();
    const t = elapsedSeconds * config.speed;

    for (let index = 0; index < count; index += 1) {
      const phaseA = agents.phaseA[index] + t / agents.radius[index];
      const phaseB = agents.phaseB[index] + t / (agents.radius[index] * 1.7);
      const radius = agents.radius[index];

      position.set(
        agents.homeX[index] + Math.cos(phaseA) * radius,
        agents.homeY[index] + Math.sin(phaseB) * agents.climb[index],
        agents.homeZ[index] + Math.sin(phaseA) * radius,
      );

      // Heading from the velocity of this same loop, which is what makes the
      // banks into the turns line up. Cheaper than a finite difference over the
      // previous frame's positions, and it cannot lag by a frame.
      const heading = Math.atan2(Math.cos(phaseA), -Math.sin(phaseA));
      const bank = Math.cos(phaseA) * 0.42;
      euler.set(0, heading, bank, 'YXZ');
      quaternion.setFromEuler(euler);

      const size = config.scale * agents.size[index];
      scale.set(size, size, size);
      matrix.compose(position, quaternion, scale);
      mesh.setMatrixAt(index, matrix);
    }

    mesh.instanceMatrix.needsUpdate = true;
    return now() - startedAt;
  };

  return {
    group,
    options: config,
    triangleCount: count * BIRD_TRIANGLES,
    drawCallCount: 1,
    count,
    update,
    dispose: (): void => {
      group.removeFromParent();
      group.clear();
      geometry.dispose();
      material.dispose();
    },
  };
}

/** Deterministic per-agent state from the seed. Structure-of-arrays throughout. */
function seedAgents(config: SwarmOptions): SwarmAgents {
  const count = Math.floor(config.count);
  const random = createSeededRandom(config.seed);
  const half = config.spreadMetres / 2;
  const altitudeSpan = config.altitudeMax - config.altitudeMin;

  const homeX = new Float32Array(count);
  const homeY = new Float32Array(count);
  const homeZ = new Float32Array(count);
  const phaseA = new Float32Array(count);
  const phaseB = new Float32Array(count);
  const radius = new Float32Array(count);
  const climb = new Float32Array(count);
  const size = new Float32Array(count);

  for (let index = 0; index < count; index += 1) {
    // sqrt again: a uniform radius would pile every bird into the middle.
    const angle = random() * Math.PI * 2;
    const distance = Math.sqrt(random()) * half;
    homeX[index] = Math.cos(angle) * distance;
    homeZ[index] = Math.sin(angle) * distance;
    homeY[index] = config.altitudeMin + Math.pow(random(), 1.4) * altitudeSpan;
    phaseA[index] = random() * Math.PI * 2;
    phaseB[index] = random() * Math.PI * 2;
    radius[index] = 90 + random() * 320;
    climb[index] = (random() - 0.5) * 140;
    // Biased small, with a long tail — a flock where every bird is identical
    // reads as a particle system rather than as animals.
    size[index] = 0.55 + Math.pow(random(), 2.2) * 1.3;
  }

  return { count, homeX, homeY, homeZ, phaseA, phaseB, radius, climb, size };
}

/**
 * The bird: a body diamond and two swept wings, eight triangles.
 *
 * `DoubleSide` because a flat silhouette disappears edge-on, and a flock of
 * birds seen exactly edge-on is most of them.
 */
function buildBirdGeometry(): THREE.BufferGeometry {
  const positions: number[] = [
    // Body: a thin diamond along -Z (the bird's forward axis).
    0, 0, 0.55,
    0.09, 0, -0.35,
    0, 0, -0.2,
    -0.09, 0, -0.35,
    // Left wing.
    0, 0, 0.1,
    0.62, 0.04, -0.22,
    0.05, 0, -0.3,
    // Right wing.
    0, 0, 0.1,
    -0.05, 0, -0.3,
    -0.62, 0.04, -0.22,
  ];
  const indices = [
    0, 1, 2, 0, 2, 3,   // body, two triangles
    4, 5, 6,             // left wing
    7, 8, 9,             // right wing
    1, 4, 6, 1, 6, 2,   // tail fill
    3, 2, 8, 3, 8, 7,   // tail fill
    5, 4, 2,             // wing root
    9, 7, 2,             // wing root
  ];

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

function now(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function stripUndefined(source: Partial<SwarmOptions>): Partial<SwarmOptions> {
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(source)) {
    const value = (source as unknown as Record<string, unknown>)[key];
    if (value !== undefined) result[key] = value;
  }
  return result as Partial<SwarmOptions>;
}