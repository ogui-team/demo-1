// File: client/src/2-systems/render/cinematic/IslandDwellers.ts
//
// THINGS WALKING ON TOP OF THE SKY ISLANDS
// ----------------------------------------
// Instanced figures patrolling the flat tops of the floating islands. Their entire
// purpose is to give the islands scale and life, and to put a second kind of
// animated geometry in the frame beside the birds.
//
// WHY THEY STAND ON THE SURFACE RATHER THAN AT A FIXED HEIGHT
// ----------------------------------------------------------
// Each walker's position comes from `SkyIslandField.topPointAt`, which samples
// the island's actual height function. A fixed offset above the placement
// altitude would put them hovering over the dome on one side and buried in it on
// the other — the same class of bug the frontier spawner documents about mobs
// seating themselves at a single spawner altitude instead of sampling terrain.
//
// WHY PATROL CIRCLES AND NOT A PATHFINDER
// ---------------------------------------
// Because this measures the renderer. A circulation is O(1) per walker and never
// stalls; anything that searches would occasionally blow a frame and make the
// benchmark's timing meaningless. The circles are in ISLAND-LOCAL space, so a
// walker follows the island's own rotation and tilt instead of sliding flat across
// a tilted surface.
//
// THE 256 LINE
// -------------
// `FrontierCrowdSystem` is built around a 256-actor budget — a flat Int32Array
// broadphase sized for exactly that many actors near the player. The default here
// is 256 because it is the one number in this codebase that was actually designed
// against, and it gives the eye a scale reference: figures about 2 m tall on an
// island 200 m across. The ladder above it exists to find where THIS breaks,
// which is a different question and needs its own measurement.

import * as THREE from 'three';
import { createSeededRandom } from './ShowcaseNoise';
import type { SkyIslandField } from './SkyIslands';

/**
 * Triangles in the figure: a tapered body plus a head.
 *
 * 14, not the 8 this used to claim. Seven quads — six on the body, one on the
 * head — so fourteen triangles, and the constant is what the HUD multiplies by
 * the dweller count. It was low by nearly half, which meant the island
 * population rung reported less geometry than it actually drew.
 */
const DWELLER_TRIANGLES = 14;

export interface IslandDwellerOptions {
  readonly count: number;
  /** Metres per second along the patrol circle. */
  readonly speed: number;
  /** Figure height in metres at scale 1. */
  readonly height: number;
  readonly seed: number;
}

export const DEFAULT_ISLAND_DWELLER_OPTIONS: IslandDwellerOptions = {
  count: 256,
  speed: 5,
  height: 2.2,
  seed: 31337,
};

export interface IslandDwellerField {
  readonly group: THREE.Group;
  readonly count: number;
  readonly triangleCount: number;
  readonly drawCallCount: number;
  /** Milliseconds the last update spent, for the HUD. */
  lastCostMs: number;
  update(elapsedSeconds: number): void;
  dispose(): void;
}

export function buildIslandDwellers(
  islands: SkyIslandField,
  options: Partial<IslandDwellerOptions> = {},
): IslandDwellerField {
  const config: IslandDwellerOptions = { ...DEFAULT_ISLAND_DWELLER_OPTIONS, ...stripUndefined(options) };
  const group = new THREE.Group();
  group.name = 'flythrough-island-dwellers';

  // With no islands there is nowhere to stand. An empty field rather than a throw:
  // the island count is a key binding, and it can legitimately be zero.
  const count = islands.count > 0 ? Math.max(0, Math.floor(config.count)) : 0;

  if (count === 0) {
    return {
      group,
      count: 0,
      triangleCount: 0,
      drawCallCount: 0,
      lastCostMs: 0,
      update: () => {
        // Nothing to move. Not a throw: the island count is a key binding and it
        // can legitimately be zero.
      },
      dispose: () => {
        group.removeFromParent();
        group.clear();
      },
    };
  }

  const geometry = buildDwellerGeometry();
  const material = new THREE.MeshLambertMaterial({ color: 0x8a5a3c, flatShading: true });
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  mesh.name = 'flythrough-island-dweller-instances';
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  group.add(mesh);

  const random = createSeededRandom(config.seed);
  // Which island, and the local circle it walks.
  const islandIndex = new Int32Array(count);
  const circleRadius = new Float32Array(count);
  const phase = new Float32Array(count);
  const phaseSpeed = new Float32Array(count);
  const scaleFactor = new Float32Array(count);
  const tint = new THREE.Color();

  for (let index = 0; index < count; index += 1) {
    islandIndex[index] = Math.floor(random() * islands.count);
    // Keep the circle inside the FLAT part. Beyond about 0.8 of unit radius the
    // dome has rolled off into the skirt, and a figure there is clinging to a cliff.
    circleRadius[index] = 0.12 + random() * 0.62;
    phase[index] = random() * Math.PI * 2;
    // Spread of angular rates, so the island does not move as one rigid carousel.
    phaseSpeed[index] = (0.5 + random() * 0.9) * (random() < 0.5 ? -1 : 1);
    scaleFactor[index] = 0.8 + random() * 0.5;

    tint.setHex(0x8a5a3c).offsetHSL((random() - 0.5) * 0.06, 0, (random() - 0.5) * 0.2);
    mesh.setColorAt(index, tint);
  }
  if (mesh.instanceColor !== null) mesh.instanceColor.needsUpdate = true;

  // Scratch, allocated once. `lookRotation` in particular would otherwise
  // allocate three Vector3 and a Matrix4 per dweller per frame, which at 256
  // walkers is 1300 objects a frame — the swarm's allocation problem again, one
  // file over.
  const matrix = new THREE.Matrix4();
  const worldPoint = new THREE.Vector3();
  const aheadPoint = new THREE.Vector3();
  const standPoint = new THREE.Vector3();
  const orientation = new THREE.Quaternion();
  const rotationScratch = new THREE.Matrix4();
  const scale = new THREE.Vector3();
  let lastCost = 0;

  const field: IslandDwellerField = {
    group,
    count,
    triangleCount: count * DWELLER_TRIANGLES,
    drawCallCount: 1,
    get lastCostMs(): number {
      return lastCost;
    },
    set lastCostMs(value: number) {
      lastCost = value;
    },
    update: (elapsedSeconds: number): void => {
      const startedAt = now();
      for (let index = 0; index < count; index += 1) {
        const angle = phase[index] + elapsedSeconds * phaseSpeed[index] * (config.speed / 12);
        const radius = circleRadius[index];
        const u = Math.cos(angle) * radius;
        const v = Math.sin(angle) * radius;

        if (!islands.topPointAt(islandIndex[index], u, v, worldPoint)) continue;
        // Facing from a point a little further along the SAME circle, which is
        // exactly where this walker is heading. Sampling it from the island surface
        // keeps the figure aligned to the island's tilt instead of standing
        // upright on a slope.
        const nextAngle = angle + 0.08;
        if (islands.topPointAt(
          islandIndex[index],
          Math.cos(nextAngle) * radius,
          Math.sin(nextAngle) * radius,
          aheadPoint,
        )) {
          orientation.setFromRotationMatrix(lookRotation(worldPoint, aheadPoint, rotationScratch));
        }

        const height = config.height * scaleFactor[index];
        // A slight bob, so a stationary-looking crowd still reads as walking.
        const bob = Math.sin(angle * 3) * height * 0.04;
        // Half-height lift so the figure's origin is at its feet, not its middle.
        standPoint.set(worldPoint.x, worldPoint.y + bob + height * 0.5, worldPoint.z);
        scale.set(height * 0.45, height, height * 0.45);
        matrix.compose(standPoint, orientation, scale);
        mesh.setMatrixAt(index, matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
      lastCost = now() - startedAt;
    },
    dispose: (): void => {
      group.removeFromParent();
      group.clear();
      geometry.dispose();
      material.dispose();
    },
  };

  // Prime the transforms so the first rendered frame is not 256 figures at the
  // origin — the instance matrices only get written on the first update, and a
  // blank first frame at t=0 is a visible pop of geometry at the camera.
  field.update(0);
  return field;
}

/**
 * A right-handed rotation looking from `from` toward `to`, with world up.
 *
 * Writes into `out` rather than returning a fresh matrix, and uses module-level
 * scratch for the basis vectors. A `clone()` in here is three Vector3 allocations
 * per walker per frame, which at 256 walkers is the garbage collector doing
 * arithmetic the benchmark is supposed to be measuring.
 *
 * Degenerate cases are resolved rather than guarded against afterwards: a zero
 * length `from -> to` falls back to a forward basis, and an exactly-vertical view
 * falls back to +X as the right vector. Neither can produce NaN.
 */
const UP = new THREE.Vector3(0, 1, 0);
const lookForward = new THREE.Vector3();
const lookRight = new THREE.Vector3();
const lookUp = new THREE.Vector3();
const lookBackward = new THREE.Vector3();
function lookRotation(from: THREE.Vector3, to: THREE.Vector3, out: THREE.Matrix4): THREE.Matrix4 {
  lookForward.subVectors(to, from);
  if (lookForward.lengthSq() < 1e-8) lookForward.set(0, 0, 1);
  lookForward.normalize();
  lookRight.crossVectors(UP, lookForward);
  if (lookRight.lengthSq() < 1e-8) lookRight.set(1, 0, 0);
  lookRight.normalize();
  lookUp.crossVectors(lookForward, lookRight).normalize();
  lookBackward.copy(lookForward).negate();
  // makeBasis takes column vectors, and a camera looks down -Z.
  return out.makeBasis(lookRight, lookUp, lookBackward);
}

/** A squat figure: a tapered four-sided body and a small head. */
function buildDwellerGeometry(): THREE.BufferGeometry {
  const positions: number[] = [
    // Body — a tapered box, wider at the shoulders.
    -0.5, 0, -0.35, 0.5, 0, -0.35, 0.5, 0, 0.35, -0.5, 0, 0.35,
    -0.28, 1, -0.28, 0.28, 1, -0.28, 0.28, 1, 0.28, -0.28, 1, 0.28,
    // Head.
    -0.2, 1, -0.2, 0.2, 1, -0.2, 0.2, 1.3, 0.2, -0.2, 1.3, 0.2,
  ];
  const indices: number[] = [
    0, 1, 5, 0, 5, 4,   // back
    2, 6, 1, 2, 3, 6,   // front
    1, 2, 6, 1, 6, 5,   // right
    3, 0, 4, 3, 4, 7,   // left
    4, 5, 6, 4, 6, 7,   // shoulders
    0, 3, 2, 0, 2, 1,   // base
    8, 9, 10, 8, 10, 11, // head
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

function stripUndefined(source: Partial<IslandDwellerOptions>): Partial<IslandDwellerOptions> {
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(source)) {
    const value = (source as unknown as Record<string, unknown>)[key];
    if (value !== undefined) result[key] = value;
  }
  return result as Partial<IslandDwellerOptions>;
}