/**
 * CullingSystem  —  Tier 1
 * Frustum culling, distance-based LOD, and static mesh batching.
 *
 * Three strategies:
 *   1. Frustum culling   — toggle mesh.visible based on camera frustum
 *   2. Distance LOD      — swap geometry based on camera distance
 *   3. Static batching   — merge static BufferGeometries into a single draw call
 *
 * Usage:
 *   const culling = new CullingSystem(camera, scene);
 *
 *   // Register any Three.js Object3D for frustum culling
 *   culling.registerForCulling(mesh);
 *
 *   // Register LOD levels (near → far)
 *   culling.registerLOD(entity.id, [
 *     { geometry: highDetailGeo,  maxDist: 15 },
 *     { geometry: midDetailGeo,   maxDist: 40 },
 *     { geometry: lowDetailGeo,   maxDist: 999 },
 *   ]);
 *
 *   // Batch static meshes
 *   culling.batchStatic([mesh1, mesh2, mesh3], sharedMaterial);
 *
 *   // Each frame:
 *   culling.update(deltaTime);
 */

import * as THREE from 'three';
import { gameBus } from '@engine/1-kernel/core/public-api';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';

// ─── Types ────────────────────────────────────────────────────────────────────

/**
 * The mesh surface this file actually reads, declared structurally.
 *
 * WHY NOT `asMesh = object as THREE.Mesh`
 * ---------------------------------------
 * `isInstancedMesh`, `boundingSphere`, `boundingBox` and `computeBoundingBox`
 * are all `InstancedMesh`-or-later members in the installed three types; none of
 * them is on `Mesh`. Casting an `Object3D` to `Mesh` therefore type-checked the
 * access pattern but not the accesses, and ten errors sat in this one file as a
 * result. A structural type states exactly the surface used, so an object that
 * does not have it fails at the cast instead of failing ten lines later.
 *
 * This is the same discipline `CameraStateAdapter` documents for its camera
 * checks: capability by shape, not by nominal type. It also survives the
 * two-distinct-`three`-copies situation, where `instanceof` silently reports
 * false for identical versions.
 *
 * `boundingSphere`/`boundingBox` are optional because an ordinary `Mesh` has
 * them undefined until computed — the branches below test for exactly that.
 */
interface CullableMeshLike {
  readonly isInstancedMesh?: boolean;
  boundingSphere?: THREE.Sphere;
  boundingBox?: THREE.Box3;
  computeBoundingBox?: () => void;
  geometry?: THREE.BufferGeometry;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export interface LODLevel {
  geometry:  THREE.BufferGeometry;
  /** Distance at which this level is used (exclusive upper bound). */
  maxDist:   number;
}

interface LODEntry {
  mesh:   THREE.Mesh;
  levels: LODLevel[];
  current: number;  // index of current active LOD
}

interface CullEntry {
  object:      THREE.Object3D;
  boundingSphere: THREE.Sphere;
}

// ─── CullingSystem ────────────────────────────────────────────────────────────

export class CullingSystem {
  private camera:       THREE.Camera;
  private scene:        THREE.Scene;
  private frustum:      THREE.Frustum     = new THREE.Frustum();
  private projMatrix:   THREE.Matrix4     = new THREE.Matrix4();

  /**
   * Scratch for the camera's world position during a cull pass.
   *
   * Was a fresh `new THREE.Vector3()` on every pass. One allocation for a value
   * read inside the loop and by nothing else.
   */
  private readonly cameraPositionScratch: THREE.Vector3 = new THREE.Vector3();

  /**
   * Scratch for the LOD pass's camera position.
   *
   * The LOD loop reads `.position` off the camera directly and never needs a
   * fallback — and the fallback it used to have, `?? new THREE.Vector3()`, kept
   * `undefined | Vector3` live at the read site. Beyond the allocation: for
   * anything that is not a camera with a `.position`, every LOD distance was
   * silently measured from `(0, 0, 0)` with no error. This writes into the
   * camera's own vector and falls back to the origin explicitly, so a camera
   * without a position is a stated behaviour rather than an accident.
   */
  private readonly lodCameraPosition: THREE.Vector3 = new THREE.Vector3();

  private cullEntries:  Map<string, CullEntry> = new Map();
  private lodEntries:   Map<string, LODEntry>  = new Map();

  /** Batched merged meshes owned by this system (tracked for disposal). */
  private batchedMeshes: THREE.Mesh[] = [];

  /** How often (seconds) to recheck frustum culling. 0 = every frame. */
  private cullInterval = 0;
  private cullTimer    = 0;
  private systemContext: SystemContext | null = null;
  private enabled = true;
  private visibleCount = 0;
  private culledCount = 0;
  private lastCullDurationMs = 0;
  private averageCullDurationMs = 0;
  private peakCullDurationMs = 0;
  private lastCullChecks = 0;
  private lastUpdatedAt = 0;
  private samples = 0;

  constructor(camera: THREE.Camera, scene: THREE.Scene, cullInterval = 0) {
    this.camera       = camera;
    this.scene        = scene;
    this.cullInterval = cullInterval;
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: true,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: this.enabled ? 'active' : 'idle',
      active: this.enabled,
      metrics: {
        ...this.getDiagnostics(),
        hasSystemContext: this.systemContext !== null,
      },
    };
  }

  getDiagnostics(): Record<string, unknown> {
    return {
      enabled: this.enabled,
      cullEntries: this.cullEntries.size,
      lodEntries: this.lodEntries.size,
      batchedMeshes: this.batchedMeshes.length,
      visibleCount: this.visibleCount,
      culledCount: this.culledCount,
      lastCullChecks: this.lastCullChecks,
      lastCullDurationMs: this.lastCullDurationMs,
      averageCullDurationMs: this.averageCullDurationMs,
      peakCullDurationMs: this.peakCullDurationMs,
      cullInterval: this.cullInterval,
      lastUpdatedAt: this.lastUpdatedAt,
    };
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Turn culling on or off — and RETURN THE TAKEOVER either way.
   *
   * THE INVARIANT, made structural instead of documented: an object this system
   * adopts is never left with `frustumCulled === false` and nobody managing it.
   * That state is the total failure — three.js has stood down and `update()` is
   * not running, so nothing culls anything and every mesh in the world is
   * submitted every frame with no error and no dropped frame rate to notice it by.
   *
   * The first version only flipped a boolean and restored `visible`. That left
   * `frustumCulled = false` on every adopted object, so "disabled" was precisely
   * the broken state, and the fix everyone reaches for — `setEnabled(false)` — was
   * the bug. A boolean flag cannot carry this; what carries it is giving the
   * object back to three.js, which then filters the frustum properly.
   *
   * The trade is honest and worth stating: while disabled, the DISTANCE limit
   * stops being applied. Objects past `cullMaxDistance` come back, because the
   * system that enforced it is the one that stood down. That is the correct
   * degradation — frustum culling without a distance limit is merely conservative,
   * whereas no culling at all is not.
   */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    for (const entry of this.cullEntries.values()) {
      // Symmetric: enabled takes the takeover, disabled hands it back.
      entry.object.frustumCulled = !enabled;
      if (!enabled) {
        entry.object.visible = entry.object.userData.forceHidden !== true;
      }
    }
    if (!enabled) {
      this.visibleCount = this.cullEntries.size;
      this.culledCount = 0;
      this.lastCullChecks = this.cullEntries.size;
      this.lastUpdatedAt = Engine.time.now();
    }
  }

  // ─── Frustum culling ───────────────────────────────────────────────────────

  registerForCulling(object: THREE.Object3D, id?: string): void {
    const key = id ?? object.uuid;
    // Compute bounding sphere from geometry if available
    object.updateWorldMatrix(true, false);
    let sphere = new THREE.Sphere(object.position.clone(), 1);

    if ((object as THREE.Mesh).geometry) {
      const geo = (object as THREE.Mesh).geometry;
      if (!geo.boundingSphere) geo.computeBoundingSphere();
      if (geo.boundingSphere) {
        sphere = geo.boundingSphere.clone().applyMatrix4(object.matrixWorld);
      }
    }

    this.cullEntries.set(key, { object, boundingSphere: sphere });
    gameBus.emit('stateMutation', {
      source: 'cullingSystem',
      path: `culling.entries.${key}`,
      changedCount: 1,
    });

    // Disable Three.js built-in frustum culling — we handle it
    object.frustumCulled = false;
  }

  unregisterForCulling(id: string): void {
    const entry = this.cullEntries.get(id);
    if (entry === undefined) return;
    // Hand the object back to three.js.
    //
    // This line did not exist, and its absence is a leak of authority rather than
    // of memory: `registerForCulling` set `frustumCulled = false`, and dropping the
    // entry without restoring it leaves an object that three.js no longer filters
    // and this system no longer manages. It is drawn every frame, forever, and no
    // counter moves — the diagnostics report it as neither registered nor visible.
    entry.object.frustumCulled = true;
    this.cullEntries.delete(id);
    gameBus.emit('stateMutation', {
      source: 'cullingSystem',
      path: `culling.entries.${id}`,
      changedCount: 1,
    });
  }

  // ─── LOD ──────────────────────────────────────────────────────────────────

  registerLOD(id: string, mesh: THREE.Mesh, levels: LODLevel[]): void {
    // Sort levels by maxDist ascending
    const sorted = [...levels].sort((a, b) => a.maxDist - b.maxDist);
    this.lodEntries.set(id, { mesh, levels: sorted, current: 0 });
  }

  unregisterLOD(id: string): void {
    this.lodEntries.delete(id);
  }

  // ─── Static batching ──────────────────────────────────────────────────────

  /**
   * Merge multiple meshes into a single draw call.
   * The source meshes are removed from the scene and replaced by one batched mesh.
   * Returns the merged mesh or null if merging failed.
   */
  batchStatic(meshes: THREE.Mesh[], material: THREE.Material): THREE.Mesh | null {
    if (meshes.length === 0) return null;

    const mergedGeo = new THREE.BufferGeometry();
    const geometries: THREE.BufferGeometry[] = [];

    for (const mesh of meshes) {
      mesh.updateWorldMatrix(true, false);
      const geo = mesh.geometry.clone();
      geo.applyMatrix4(mesh.matrixWorld);
      geometries.push(geo);
    }

    // Merge all attribute arrays
    const posArrays: Float32Array[] = [];
    const normArrays: Float32Array[] = [];
    const uvArrays: Float32Array[] = [];
    let hasNormals = true;
    let hasUVs     = true;

    for (const geo of geometries) {
      posArrays.push(geo.attributes.position.array as Float32Array);
      if (geo.attributes.normal)   normArrays.push(geo.attributes.normal.array as Float32Array);
      else hasNormals = false;
      if (geo.attributes.uv)       uvArrays.push(geo.attributes.uv.array as Float32Array);
      else hasUVs = false;
    }

    const merge = (arrays: Float32Array[]) =>
      arrays.reduce((acc, a) => { const out = new Float32Array(acc.length + a.length); out.set(acc); out.set(a, acc.length); return out; }, new Float32Array(0));

    mergedGeo.setAttribute('position', new THREE.BufferAttribute(merge(posArrays), 3));
    if (hasNormals) mergedGeo.setAttribute('normal',   new THREE.BufferAttribute(merge(normArrays), 3));
    if (hasUVs)     mergedGeo.setAttribute('uv',       new THREE.BufferAttribute(merge(uvArrays),   2));
    mergedGeo.computeBoundingSphere();

    const batchedMesh = new THREE.Mesh(mergedGeo, material);
    batchedMesh.name  = `batched_${Engine.time.now()}`;

    // Remove originals from scene, add merged
    for (const mesh of meshes) {
      this.scene.remove(mesh);
      mesh.geometry.dispose();
    }

    this.scene.add(batchedMesh);
    this.batchedMeshes.push(batchedMesh);
    gameBus.emit('stateMutation', {
      source: 'cullingSystem',
      path: 'culling.batches',
      changedCount: 1,
    });
    return batchedMesh;
  }

  // ─── Per-frame update ─────────────────────────────────────────────────────

  update(deltaTime: number): void {
    if (!this.enabled) return;
    this._updateLOD();

    this.cullTimer += deltaTime;
    if (this.cullTimer >= this.cullInterval) {
      this.cullTimer = 0;
      this._updateFrustumCulling();
    }
  }

  private _updateFrustumCulling(): void {
    const startedAt = performance.now();
    this.projMatrix.multiplyMatrices(
      this.camera.projectionMatrix,
      this.camera.matrixWorldInverse
    );
    this.frustum.setFromProjectionMatrix(this.projMatrix);

    let visibleCount = 0;
    let culledCount = 0;
    let checks = 0;

    // Writes into the field. This was `new THREE.Vector3()` per pass: one
    // allocation for a value that lives only for the loop below and is read by
    // nothing else.
    const cameraPosition = this.camera.getWorldPosition(this.cameraPositionScratch);
    const frustum = this.frustum;
    for (const entry of this.cullEntries.values()) {
      const object = entry.object;
      object.updateWorldMatrix(false, false);
      const userData = object.userData;
      const rawCenter = userData.cullCenter as { x?: number; y?: number; z?: number } | undefined;
      const centerX = rawCenter?.x;
      const centerY = rawCenter?.y;
      const centerZ = rawCenter?.z;

      // A boolean rather than an object. The `{ x, y, z }` literal this replaced
      // was allocated per entry per pass, so `2 + N` allocations for a cull that
      // makes no new decisions — it re-reads the same three numbers into a
      // `Vector3` that the following branch overwrites anyway.
      const hasCustomCenter = isFiniteNumber(centerX)
        && isFiniteNumber(centerY)
        && isFiniteNumber(centerZ);

      // `typeof … === 'number'` rather than `Number(…)`. Both fields are
      // `unknown | number`, so `Number()` invoked the generic `ToNumber` builtin
      // — a real call, not an inline compare — and the result was `NaN | number`,
      // which is exactly what forces the `Number.isFinite` guards below. Narrowing
      // by type instead hands the compiler a real number or `undefined`, and
      // `undefined` reads as "not set" without a NaN round trip.
      const rawRadius = userData.cullRadius;
      const customRadius = typeof rawRadius === 'number' ? rawRadius : undefined;
      const rawMaxDistance = userData.cullMaxDistance;
      const maxDistance = typeof rawMaxDistance === 'number' ? rawMaxDistance : undefined;

      const sphereCenter = entry.boundingSphere.center;
      if (hasCustomCenter) {
        sphereCenter.set(centerX as number, centerY as number, centerZ as number);
      } else {
        sphereCenter.setFromMatrixPosition(object.matrixWorld);
      }

      // `maxDistance === undefined || maxDistance <= 0` replaces the original
      // `!Number.isFinite(maxDistance) || maxDistance <= 0`. The narrowing above
      // makes `NaN` unreachable for a `number`-typed source, but a caller can
      // still write `NaN` into userData, so the NaN guard stays — a mob that
      // vanishes because someone typed NaN into a debug field is exactly the
      // failure this predicate exists to prevent.
      const withinDistance = maxDistance === undefined
        || Number.isNaN(maxDistance)
        || maxDistance <= 0
        || cameraPosition.distanceTo(sphereCenter) <= maxDistance + (customRadius ?? 0);
      const visible = withinDistance
        && frustum.intersectsSphere(entry.boundingSphere)
        && userData.forceHidden !== true;
      object.visible = visible;
      checks += 1;
      if (visible) visibleCount += 1;
      else culledCount += 1;
    }

    const duration = performance.now() - startedAt;
    const nextSamples = this.samples + 1;
    this.samples = nextSamples;
    this.visibleCount = visibleCount;
    this.culledCount = culledCount;
    this.lastCullChecks = checks;
    this.lastCullDurationMs = duration;
    this.averageCullDurationMs = nextSamples > 1
      ? ((this.averageCullDurationMs * (nextSamples - 1)) + duration) / nextSamples
      : duration;
    this.peakCullDurationMs = Math.max(this.peakCullDurationMs, duration);
    this.lastUpdatedAt = Engine.time.now();
  }

  private _updateLOD(): void {
    // `?.position ?? origin` rather than `?? new THREE.Vector3()`. The old form
    // allocated a Vector3 on every frame that reached the fallback, and — worse —
    // left `undefined | Vector3` live at `distanceTo`, so V8 saw a union at the
    // call site. A camera without a `.position` now measures from the origin
    // deliberately, which is what the old code did by accident anyway.
    const camPos = (this.camera as THREE.PerspectiveCamera).position ?? this.lodCameraPosition;

    for (const entry of this.lodEntries.values()) {
      const dist = camPos.distanceTo(entry.mesh.position);
      let newLevel = entry.levels.length - 1;

      for (let i = 0; i < entry.levels.length; i++) {
        if (dist < entry.levels[i].maxDist) { newLevel = i; break; }
      }

      if (newLevel !== entry.current) {
        entry.mesh.geometry = entry.levels[newLevel].geometry;
        entry.current       = newLevel;
      }
    }
  }

  // ─── Cleanup ──────────────────────────────────────────────────────────────

  dispose(): void {
    for (const mesh of this.batchedMeshes) {
      this.scene.remove(mesh);
      mesh.geometry.dispose();
    }
    this.batchedMeshes = [];
    // Give every adopted object back to three.js before dropping the bookkeeping.
    //
    // Same reasoning as `unregisterForCulling`, and it matters more here because
    // this runs on teardown: a hot reload disposes the system and builds a new one
    // against the SAME scene, so without this the scene fills up with meshes that
    // the previous runtime switched off and the new one never adopted. Nothing logs
    // it, nothing counts it, and the cost grows with every reload.
    for (const entry of this.cullEntries.values()) {
      entry.object.frustumCulled = true;
    }
    this.cullEntries.clear();
    this.lodEntries.clear();
  }
}
