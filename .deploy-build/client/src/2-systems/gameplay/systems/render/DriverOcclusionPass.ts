/**
 * 2-systems/gameplay/systems/render/DriverOcclusionPass.ts — point 23.
 *
 * THE DRIVER that `EntityRenderer.setOcclusionVisibility` never had.
 *
 * THE STATE OF PLAY BEFORE THIS FILE
 * ----------------------------------
 * Three pieces were already finished and independently correct:
 *
 *   - `EntityRenderer.applyDitherOcclusionHook(material)` installs a
 *     `uOcclusionVisibility` uniform and an ordered-dither `discard` patch.
 *     The uniform DEFAULTS TO 1, which discards nothing.
 *   - `feel/DitherOcclusion.ts` holds the curve (`occlusionVisibility`), the
 *     Bayer kernel, and the GLSL chunk — with the CPU and GLSL forms derived
 *     from one shared formula so they cannot drift.
 *   - `EntityRenderer.setOcclusionVisibility(entityId, visibility)` writes it.
 *
 * Nothing called the last one. `feel/INTEGRATION.md` recorded this honestly:
 *
 *     HOOK INSTALLED, DRIVER MISSING
 *
 * So this file is only the missing third of a completed design. It does not
 * invent an occlusion technique; it decides WHICH entity is an occluder and
 * WHEN.
 *
 * WHY DISTANCE AND NOT LINE-OF-SIGHT
 * ---------------------------------
 * The obvious design — raycast from the camera, fade whatever blocks the
 * player — is the wrong one here, and deliberately so:
 *
 *  - There is already a LOS system (`FrontierVisibilitySystem`) doing a 2D DDA
 *    march against collision boxes. Reusing its output for RENDERING would
 *    couple two unrelated concerns: gameplay asks "can this mob see me", the
 *    renderer asks "is this roof between me and the player". They disagree
 *    legitimately, and a mob standing behind a tree it can see through would
 *    then be invisible.
 *  - A per-entity camera raycast every frame is a second traversal on top of
 *    the LOS march that already runs. This pass is a projection problem, not a
 *    visibility problem.
 *
 * What the camera actually needs is narrower: "is this geometry sitting on top
 * of me". That is a CONTAINMENT question, answerable in O(1) from the entity's
 * own bounding box against the player's position. So this pass uses distance —
 * the same signal the fade curve was already written around
 * (`nearDistance` 0, `farDistance` 2.4) — and fades anything the player is
 * standing inside.
 *
 * That matches the curve's own documentation, which describes "a wall you are
 * leaning against can be nearly invisible while one twenty metres away is still
 * fully solid". Distance is what it was built for.
 *
 * WHY IT IS OFF BY DEFAULT
 * ------------------------
 * An occlusion pass that hides geometry is the highest-consequence thing in
 * this file: if it mis-classifies, a mob or a wall disappears and the cause is
 * not local. So it is opt-in twice over:
 *
 *   - `?occlusion=1` in the URL, and
 *   - `enabled === true` passed to the constructor,
 *
 * and the default leaves every uniform at exactly 1, which is bit-identical to
 * the renderer as it behaved before this file existed. A default-on fade can
 * hide a mob the player needs to see; a default-off pass costs nothing until
 * it is asked for.
 */

import * as THREE from 'three';
import { occlusionVisibility, DEFAULT_DITHER_OCCLUSION_CONFIG, type DitherOcclusionConfig } from '@engine/2-systems/gameplay/systems/feel/DitherOcclusion';

/** The slice of EntityRenderer this pass needs. */
export interface OcclusionVisibilitySink {
  setOcclusionVisibility(entityId: string, visibility: number): void;
}

export interface DriverOcclusionPassConfig {
  /** Master switch. Default false — see the file header. */
  readonly enabled: boolean;
  /** Player position in world space. Reused each frame; do not mutate. */
  readonly playerPosition: THREE.Vector3;
  /** Fade curve override. Defaults to the shared feel-layer config. */
  readonly fade?: Partial<DitherOcclusionConfig>;
  /**
   * Seconds between evaluations. The pass is a dissolve, not a silhouette: at
   * 20 Hz the dither is in the same place for five frames, which the ordered
   * Bayer pattern hides completely. Matching the other systems' 0.05–0.1
   * cadence keeps the cost off the frame budget.
   */
  readonly intervalSeconds?: number;
}

/**
 * One candidate occluder. `halfExtents` is the local-space box; the pass
 * transforms by `matrixWorld`, so a rotated or scaled body still tests correctly.
 */
export interface OccluderCandidate {
  readonly entityId: string;
  readonly object: THREE.Object3D;
}

const DEFAULT_INTERVAL_SECONDS = 0.05;

/** How far outside its box a body may be and still count as "on top of you". */
const GRACE_METRES = 0.35;

/** Bounding boxes of bodies this large are world shells, never occluders. */
const MAX_HALF_EXTENT_METRES = 12;

export class DriverOcclusionPass {
  private readonly sink: OcclusionVisibilitySink;
  /**
   * The caller's shared scratch vector, re-used each frame.
   *
   * PUBLIC AND `readonly`, and the two are not in tension: `readonly` forbids
   * REASSIGNING the reference, not writing through it. `EngineBootstrapCore` does
   * `occlusionPass.playerPosition.copy(camera.position)` once per frame — that is
   * the whole contract. The pass must not own this vector, because the camera moves
   * and reallocating per frame is exactly the cost the pass exists to avoid, and it
   * must not be reassigned either, because the pass reads it as its fixed reference.
   */
  readonly playerPosition: THREE.Vector3;
  private readonly fade: Partial<DitherOcclusionConfig>;
  private readonly intervalSeconds: number;
  private readonly enabled: boolean;

  /** entityId → the visibility currently written, so unchanged frames cost nothing. */
  private readonly lastWritten = new Map<string, number>();

  private elapsed = 0;
  private sweptCount = 0;
  private fadedCount = 0;

  /** Scratch box, reused — never allocate inside the loop. */
  private readonly scratchBox = new THREE.Box3();
  private readonly scratchCenter = new THREE.Vector3();
  private readonly scratchSize = new THREE.Vector3();

  constructor(sink: OcclusionVisibilitySink, config: DriverOcclusionPassConfig) {
    this.sink = sink;
    this.playerPosition = config.playerPosition;
    this.fade = config.fade ?? DEFAULT_DITHER_OCCLUSION_CONFIG;
    this.intervalSeconds = config.intervalSeconds ?? DEFAULT_INTERVAL_SECONDS;
    this.enabled = config.enabled;
  }

  /**
   * Advance the pass. Call from the render tick, not from a system update.
   *
   * `dt` gates the cadence only; the actual test is cheap and runs against the
   * most recent transform, which the renderer has already uploaded this frame.
   */
  update(dt: number, candidates: readonly OccluderCandidate[]): void {
    if (!this.enabled) return;

    this.elapsed += dt;
    if (this.elapsed < this.intervalSeconds) return;
    this.elapsed = 0;

    this.sweptCount = candidates.length;
    this.fadedCount = 0;

    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      if (!candidate) continue;

      const visibility = this.evaluate(candidate);
      this.apply(candidate.entityId, visibility);
    }
  }

  /**
   * 1 when the body is somewhere other than on top of the player, and a
   * dissolve-driven value in [0,1] when it is.
   *
   * The distance fed to the curve is the distance from the player to the
   * NEAREST point of the box, not to its centre. Using the centre makes a long
   * floor or a wide roof read as "far" while the player is standing on it,
   * because the centre of a 40 m slab is 20 m away even when its surface is at
   * the player's feet.
   */
  private evaluate(candidate: OccluderCandidate): number {
    const object = candidate.object;
    if (!object || !object.visible) return 1;
    // An object whose world matrix has never been computed has an identity
    // matrix, which would place it at the origin and can produce a false
    // positive. Skip rather than guess.
    if (object.parent === null && object.matrixWorldNeedsUpdate) return 1;

    this.scratchBox.setFromObject(object, true);
    if (this.scratchBox.isEmpty()) return 1;

    this.scratchBox.getCenter(this.scratchCenter);
    this.scratchBox.getSize(this.scratchSize);

    // A shell the size of a district is terrain, not an occluder. Fading it
    // would dissolve the world.
    const largest = Math.max(this.scratchSize.x, this.scratchSize.y, this.scratchSize.z);
    if (largest > MAX_HALF_EXTENT_METRES * 2) return 1;

    // Distance from the player to the nearest point on the box: 0 when inside.
    const dx = Math.max(this.scratchBox.min.x - this.playerPosition.x, 0, this.playerPosition.x - this.scratchBox.max.x);
    const dy = Math.max(this.scratchBox.min.y - this.playerPosition.y, 0, this.playerPosition.y - this.scratchBox.max.y);
    const dz = Math.max(this.scratchBox.min.z - this.playerPosition.z, 0, this.playerPosition.z - this.scratchBox.max.z);
    const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);

    if (distance > GRACE_METRES) return 1;

    const visibility = occlusionVisibility(distance, this.fade);
    if (visibility < 1) this.fadedCount++;
    return visibility;
  }

  /**
   * Write only on change.
   *
   * `material.needsUpdate` is NOT set here — the uniform object is shared by
   * reference with the patched shader, so mutating `.value` is enough and
   * forcing a recompile every frame would be a far larger cost than the fade.
   */
  private apply(entityId: string, visibility: number): void {
    const previous = this.lastWritten.get(entityId);
    if (previous !== undefined && Math.abs(previous - visibility) < 0.002) return;
    this.lastWritten.set(entityId, visibility);
    this.sink.setOcclusionVisibility(entityId, visibility);
  }

  /**
   * Restore every entity this pass has touched to fully solid.
   *
   * MUST be called before the entities are destroyed or the materials are
   * released. A body that was faded to 0 and is then reused — from an object
   * pool, an editor prefab re-preview, a mode transition — would come back
   * invisible, and the cause would be a pool that nobody suspects.
   */
  resetAll(): void {
    for (const [entityId, visibility] of this.lastWritten) {
      if (visibility >= 1) continue;
      this.sink.setOcclusionVisibility(entityId, 1);
    }
    this.lastWritten.clear();
    this.fadedCount = 0;
    this.sweptCount = 0;
  }

  get stats(): { swept: number; faded: number; tracked: number } {
    return { swept: this.sweptCount, faded: this.fadedCount, tracked: this.lastWritten.size };
  }
}

/**
 * Parse the URL opt-in.
 *
 * Absent, empty, or anything other than a truthy value leaves the pass off.
 * Reading it here rather than at the call site keeps "is this on" a single
 * decision in one place, which matters for a flag whose failure mode is
 * invisible geometry.
 */
export function isOcclusionPassRequested(search: string = typeof window !== 'undefined' ? window.location.search : ''): boolean {
  return /[?&]occlusion=1\b/.test(search);
}

/**
 * Collect the occluder candidates from a mesh source, into a caller-owned array.
 *
 * WHY THIS EXISTS RATHER THAN A CALLER LOOP
 * -----------------------------------------
 * Both obvious sources allocate per call, and this runs every tick:
 * `EntityManager.getEntities()` is `Array.from(activeEntities.values())`, and
 * `EntityRenderer.getAllMeshes()` is `new Map(meshMap)`. Either one would put a
 * full copy of the world's entity or mesh table on the heap 20 times a second,
 * which is precisely the class of garbage this pass is otherwise careful to
 * avoid — it reuses one `Box3` and three `Vector3` for exactly this reason.
 *
 * So `meshEntries` is iterated directly and entries are pushed into the
 * caller's array. The array is owned by the caller and reused across frames;
 * `DriverOcclusionPass` truncates it, so its length never grows past the number
 * of meshes that actually exist.
 *
 * WHY THIS TRAVERSES INSTEAD OF CHECKING `object.material`
 * -------------------------------------------------------
 * The mesh table is keyed by ENTITY, and the object stored there is not always a
 * `Mesh`. A composed enemy is a `Group` of twenty sub-meshes — torso, waist,
 * head, jaw, brow, eyes, legs, arms — and `Group.material` is `undefined`. A
 * check on the root would therefore never match anything for exactly the bodies
 * that most need to fade, and the pass would report `swept: 0` while looking
 * correctly wired.
 *
 * So the candidate is the ROOT object, and the HOOKED LEAF is found by
 * traversal at write time. Fading the root's bounding box covers the whole
 * rig, which is the behaviour the dissolve curve was tuned for: it is a
 * silhouette dissolve, not a per-limb one.
 *
 * Only objects that actually carry the uniform somewhere beneath them are kept,
 * so a level mesh that never opted in is never swept.
 */
export function collectOccluderCandidates(
  meshEntries: Iterable<[string | number, THREE.Object3D]>,
  out: OccluderCandidate[],
): OccluderCandidate[] {
  out.length = 0;
  for (const [entityId, object] of meshEntries) {
    if (!object) continue;
    // A rig whose materials are shared cannot carry a per-entity uniform — the
    // renderer deliberately declines to install the hook there, because writing
    // one uniform would fade every other body using the same material. Detecting
    // that here means the pass never sweeps something it cannot actually fade.
    if (!hasOcclusionHookDeep(object)) continue;
    out.push({ entityId: String(entityId), object });
  }
  return out;
}

/**
 * Whether any mesh at or below `root` carries the occlusion uniform.
 *
 * Breadth-first and allocation-free: the queue is the caller's scratch array,
 * reused across frames. A `traverse` with a closure would allocate one closure
 * per call, which at 20 Hz across a populated rig table is real garbage.
 */
export function hasOcclusionHookDeep(
  root: THREE.Object3D,
  scratch?: THREE.Object3D[],
): boolean {
  const queue = scratch ?? [];
  queue.length = 0;
  queue.push(root);

  for (let i = 0; i < queue.length; i++) {
    const node = queue[i];
    if (!node) continue;

    const material = (node as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if (material && material.userData && material.userData.occlusionVisibility) return true;

    const children = (node as unknown as { children?: THREE.Object3D[] }).children;
    if (children) {
      for (let c = 0; c < children.length; c++) {
        const child = children[c];
        if (child) queue.push(child);
      }
    }
  }
  return false;
}

/**
 * Write the visibility to every hooked material at or below `root`.
 *
 * One entity can hold several hooked leaves (a rig with per-limb materials), so
 * the uniform is written to all of them rather than to the first hit. Writing
 * only the first would fade one arm.
 */
export function writeOcclusionDeep(
  root: THREE.Object3D,
  visibility: number,
  scratch?: THREE.Object3D[],
): number {
  const queue = scratch ?? [];
  queue.length = 0;
  queue.push(root);

  let written = 0;
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i];
    if (!node) continue;

    const material = (node as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    const uniform = material?.userData?.occlusionVisibility as { value: number } | undefined;
    if (uniform) {
      uniform.value = visibility;
      written++;
    }

    const children = (node as unknown as { children?: THREE.Object3D[] }).children;
    if (children) {
      for (let c = 0; c < children.length; c++) {
        const child = children[c];
        if (child) queue.push(child);
      }
    }
  }
  return written;
}


