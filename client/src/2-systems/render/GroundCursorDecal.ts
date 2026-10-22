/**
 * GROUND CURSOR DECAL — the second half of the dual cursor.
 *
 * THE SPLIT
 * ---------
 * The arrow itself is an OS hardware cursor (`render/GameCursor`), because a cursor
 * drawn inside the canvas inherits the frame's latency and a cursor composited by
 * the OS does not. This is the other half: a ring on the ground that shows WHERE
 * the arrow is pointing, in world space, in the colour of whatever the player is
 * aiming at.
 *
 * The point of the split is that the two halves are allowed to answer at different
 * speeds. The arrow tracks the physical mouse at input latency. The ring is a
 * render-loop object and updates once per frame, because it carries spatial
 * information the eye reads as a shape — a ring a fraction of a millisecond stale
 * is invisible, whereas a cursor a frame stale feels like the mouse is dragging.
 *
 * WHY AN ANALYTIC MARCH AND NOT A PHYSICS RAYCAST
 * ----------------------------------------------
 * The ground is a height function, and a height function can be intersected by
 * walking the ray. The physics raycast would find real collision boxes, which is
 * the more correct answer for *shooting* and the wrong one for a cursor: a wall
 * between the player and the ground would send the ring to the wall's base, so the
 * ring would jump away from the point the player is aiming at exactly when the
 * terrain is interesting. A cursor answers "where does this ray meet the ground",
 * and the ground is a height field.
 *
 * THE MARCH IS BOUNDED
 * --------------------
 * 150 coarse steps of 2 m, then 14 bisections. Fixed and bounded rather than
 * adaptive: an adaptive step size that shrinks near the surface is cheaper, but it
 * needs a convergence test, and the test is where this kind of code usually grows a
 * loop that can run forever on a ray that never meets the ground.
 */

import * as THREE from 'three';
import { TerrainHeightProvider } from '@engine/0-foundation/foundation/TerrainHeightProvider';

/** Ring inner/outer radius in metres at unit scale. Scaled with distance. */
const RING_INNER = 0.34;
const RING_OUTER = 0.46;

/** Coarse march step, metres. */
const MARCH_STEP = 2;

/** How far the march will go before giving up. */
const MARCH_LIMIT = 300;

/** Bisection refinements after the coarse step. 14 halvings of 2 m is 0.12 mm. */
const REFINE_STEPS = 14;

/**
 * Height above the surface the ring is drawn at, metres.
 *
 * Small, and paired with a polygon offset rather than replacing it. The lift keeps
 * the ring off the ground on the steepest slope its normal-alignment can produce;
 * the offset handles the flat case, where no amount of lifting is enough and every
 * extra centimetre is visibly floating.
 */
const SURFACE_LIFT = 0.02;

/**
 * Apparent-size compensation, as a fraction of hit distance.
 *
 * A world-fixed ring is the honest choice up to a few metres and then falls apart
 * in both directions: up close it fills the screen, and at range it is a single
 * pixel that the eye loses entirely. Scaling with distance and clamping keeps it
 * readable at both ends — a targeting reticle that vanishes at 40 m is not a
 * reticle.
 */
const DISTANCE_SCALE = 0.035;
const SCALE_MIN = 0.55;
const SCALE_MAX = 2.6;

const RING_NORMAL = new THREE.Vector3(0, 0, 1);

let sharedGeometry: THREE.RingGeometry | null = null;
let sharedMaterial: THREE.MeshBasicMaterial | null = null;
let sharedInstance: GroundCursorDecal | null = null;

function acquireGeometry(): THREE.RingGeometry {
  // Built once and shared: the ring is a single flat polygon, and a second copy
  // costs a buffer upload for no visible difference.
  if (!sharedGeometry) {
    sharedGeometry = new THREE.RingGeometry(RING_INNER, RING_OUTER, 40);
  }
  return sharedGeometry;
}

function acquireMaterial(): THREE.MeshBasicMaterial {
  if (!sharedMaterial) {
    sharedMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
      // Depth TEST stays ON: the ring must be hidden by a wall or a rock. A cursor
      // that draws through geometry stops being a statement about where the player
      // is aiming and becomes a sticker on the screen.
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
  }
  return sharedMaterial;
}

export class GroundCursorDecal {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly mesh: THREE.Mesh;
  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly point = new THREE.Vector3();
  private readonly normal = new THREE.Vector3();
  private readonly terrainAvailable = (): boolean =>
    TerrainHeightProvider.getBaseProvider() !== null || TerrainHeightProvider.hasActiveMesh();

  /** Distance from the camera to the last hit, metres. Zero when there is none. */
  private distance = 0;
  private hasHit = false;

  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.scene = scene;
    this.camera = camera;
    this.mesh = new THREE.Mesh(acquireGeometry(), acquireMaterial());
    this.mesh.name = 'GroundCursorDecal';
    this.mesh.visible = false;
    // Kept out of every picking layer the rest of the world uses: a cursor is not a
    // target, and a player clicking their own reticle should not hit anything.
    this.mesh.raycast = () => {};
    this.scene.add(this.mesh);
  }

  /** True when the ring is on the ground right now. */
  get isHitting(): boolean {
    return this.hasHit;
  }

  get hitDistance(): number {
    return this.distance;
  }

  /**
   * Place the ring for an aim direction.
   *
   * @param ndcX, ndcY Normalised device coordinates of the aim point, (-1..1).
   *   Under pointer lock this is the screen centre, because there is no cursor to
   *   point with — the camera's forward axis IS the aim, and feeding a stale
   *   pointer position there would put the ring somewhere the player is not looking.
   */
  update(ndcX: number, ndcY: number): void {
    if (!this.terrainAvailable()) {
      // No world built yet. Drawing a ring on a fallback height of zero would put
      // it at the world origin, which is a lie the player can see.
      this.hide();
      return;
    }

    if (!Number.isFinite(ndcX) || !Number.isFinite(ndcY)) {
      this.hide();
      return;
    }

    this.ndc.set(ndcX, ndcY);
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const origin = this.raycaster.ray.origin;
    const direction = this.raycaster.ray.direction;

    // A ray going level or upward never meets a height field within any sane
    // distance. Checking this first is what keeps the march from walking its full
    // 300 m budget on every frame the player looks at the sky.
    if (direction.y >= -1e-4) {
      this.hide();
      return;
    }

    const hit = this.marchToGround(origin, direction);
    if (hit === null) {
      this.hide();
      return;
    }

    this.hasHit = true;
    this.distance = hit;
    this.mesh.visible = true;
    this.mesh.position.set(
      origin.x + direction.x * hit,
      origin.y + direction.y * hit,
      origin.z + direction.z * hit,
    );

    this.mesh.position.y = TerrainHeightProvider.getHeightAt(
      this.mesh.position.x,
      this.mesh.position.z,
      this.mesh.position.y,
    ) + SURFACE_LIFT;

    // Aligned to the slope, so a ring on a hillside lies ON the hillside instead of
    // intersecting it. Same central-difference normal the mob alignment uses; the
    // half-metre span is what keeps it from picking up single-step noise.
    const span = 0.5;
    const x = this.mesh.position.x;
    const z = this.mesh.position.z;
    const dzdx = (TerrainHeightProvider.getHeightAt(x + span, z) - TerrainHeightProvider.getHeightAt(x - span, z)) / (2 * span);
    const dzdz = (TerrainHeightProvider.getHeightAt(x, z + span) - TerrainHeightProvider.getHeightAt(x, z - span)) / (2 * span);
    if (Number.isFinite(dzdx) && Number.isFinite(dzdz)) {
      this.normal.set(-dzdx, 1, -dzdz);
      const lengthSq = this.normal.lengthSq();
      if (lengthSq > 1e-8) {
        this.normal.multiplyScalar(1 / Math.sqrt(lengthSq));
        this.mesh.quaternion.setFromUnitVectors(RING_NORMAL, this.normal);
      }
    }

    const scale = Math.min(SCALE_MAX, Math.max(SCALE_MIN, hit * DISTANCE_SCALE));
    this.mesh.scale.setScalar(scale);
  }

  /**
   * Distance along the ray at which it goes under the ground, or null.
   *
   * The coarse pass finds the first step that is below the surface; the bisection
   * then narrows that interval. Twelve or fourteen halvings of a 2 m step is well
   * below a pixel of ground at any playable distance, and the cost is fixed.
   */
  private marchToGround(origin: THREE.Vector3, direction: THREE.Vector3): number | null {
    this.point.copy(origin);

    let previous = 0;
    let current = MARCH_STEP;
    while (current <= MARCH_LIMIT) {
      this.point.copy(origin).addScaledVector(direction, current);
      if (this.point.y <= TerrainHeightProvider.getHeightAt(this.point.x, this.point.z, this.point.y)) {
        let low = previous;
        let high = current;
        for (let i = 0; i < REFINE_STEPS; i += 1) {
          const mid = (low + high) * 0.5;
          this.point.copy(origin).addScaledVector(direction, mid);
          if (this.point.y <= TerrainHeightProvider.getHeightAt(this.point.x, this.point.z, this.point.y)) {
            high = mid;
          } else {
            low = mid;
          }
        }
        return high;
      }
      previous = current;
      current += MARCH_STEP;
    }
    // Nothing within range. A ring placed at the limit of the march would be a
    // guess, and a guess drawn on the ground reads as a fact.
    return null;
  }

  hide(): void {
    this.hasHit = false;
    this.distance = 0;
    this.mesh.visible = false;
  }

  dispose(): void {
    this.scene.remove(this.mesh);
    this.mesh.visible = false;
    // Geometry and material are shared and outlive any single decal; disposing them
    // here would take out every other instance still alive.
  }
}

/**
 * The process-wide decal, created on first use.
 *
 * A singleton because there is exactly one cursor and exactly one camera; handing
 * it an instance would mean threading a constructor parameter through the input
 * layer for a value with one owner.
 */
export function getGroundCursorDecal(
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
): GroundCursorDecal {
  if (!sharedInstance) sharedInstance = new GroundCursorDecal(scene, camera);
  return sharedInstance;
}

export function disposeGroundCursorDecal(): void {
  sharedInstance?.dispose();
  sharedInstance = null;
}