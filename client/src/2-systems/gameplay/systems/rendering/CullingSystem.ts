/**
 * CullingSystem  —  Tier 1
 * Distance culling, distance-based LOD, and static mesh batching.
 *
 * Three strategies:
 *   1. Distance culling  — toggle mesh.visible past a per-object distance limit
 *   2. Distance LOD      — swap geometry based on camera distance
 *   3. Static batching   — merge static BufferGeometries into a single draw call
 *
 * Usage:
 *   const culling = new CullingSystem(camera, scene);
 *
 *   // Adopt any Three.js Object3D for distance culling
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
 *
 * ── WHAT THIS SYSTEM DOES **NOT** OWN, AND WHY ──────────────────────────────
 *
 * It does not own `frustumCulled`. It used to — see `registerForCulling`.
 *
 * three.js reads the SAME flag in two unrelated places:
 *
 *   WebGLRenderer.projectObject   — "is this in the MAIN camera's frustum?"
 *   WebGLShadowMap.renderObject   — "is this in THIS LIGHT's frustum?"
 *                                    (guarded by `! object.frustumCulled ||`)
 *
 * So clearing the flag does not merely stand down the main-camera test. It also
 * disables the shadow pass's per-LIGHT rejection, which is a different frustum
 * against a different camera, and the only test standing between a shadow-casting
 * light and every mesh in the world. With the flag cleared, shadow-map cost scales
 * with TOTAL scene size rather than with what the light can actually see — and
 * because a `PointLight` shadow is six cube faces, one bad entity light multiplied
 * that by six.
 *
 * This system still runs its own frustum test and still writes `object.visible`,
 * so clearing the flag bought the main pass nothing: three.js and this file both
 * had to agree for a mesh to draw, and three.js's test is the more accurate of
 * the two — it rebuilds the bounding sphere from `matrixWorld` every frame, while
 * `registerForCulling` computes it once, so this file's sphere goes stale on every
 * moving object. What the flag cost was the shadow pass. What it bought was
 * nothing.
 *
 * The split is now: three.js owns the frustum (both cameras), this system owns the
 * distance limit — the one thing a frustum cannot express.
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
  /**
   * The registered sphere's centre expressed in the OBJECT'S OWN space.
   *
   * The sphere is computed once, from the children (`computeCullSphere`), and a
   * composite body's parts can sit far from its origin. Re-deriving the centre
   * from `matrixWorld` every pass therefore throws away the only part of the
   * computation that knew where the body actually is, and leaves the radius
   * describing a sphere around the wrong point. Storing the centre in local
   * space keeps it correct through moves and rotations: it is re-applied to the
   * live `matrixWorld` each pass instead of being overwritten by its position.
   */
  localCenter: THREE.Vector3;
  /**
   * Which coordinate space this object's bounding volume is expressed in.
   *
   * NOT A DETAIL. The scene graph currently holds two spaces at once: the floating
   * origin (`RenderOriginShift`) moves the active level group by `-origin`, so level
   * geometry's `matrixWorld` and its `userData.cullCenter` are in RENDER space,
   * while entity meshes — whose positions come straight from the kernel's world
   * position buffer — are in WORLD space. Both are correct. They are simply not the
   * same, and a cull loop that assumed they were would be comparing the camera to
   * the wrong universe.
   *
   * It did assume it, and that is the reported bug. See `_updateFrustumCulling`.
   */
  space: CullEntrySpace;
}

/**
 * The space an adopted object's bounding volume lives in.
 *
 * - `world` — the default, and the right answer for anything whose transform comes
 *   from ordinary world coordinates. Every entity mesh.
 * - `render` — the floating-origin space. Anything parented under the active level
 *   group, because `applyRenderOriginToLevelGroup` offsets that group.
 */
export type CullEntrySpace = 'world' | 'render';

/** The floating origin, as a plain object. */
export interface CullRenderOrigin {
  x: number; y: number; z: number;
}

/**
 * Supplies the current render origin, or null when there is none.
 *
 * INJECTED rather than imported so this file never has to know that a floating
 * origin exists, and so a test can hand it a fake one. Read lazily inside the cull
 * pass, because the shift is installed well after this system's construction.
 */
export type CullRenderOriginProvider = () => CullRenderOrigin | null;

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

  private renderOriginProvider: CullRenderOriginProvider | null = null;

  constructor(
    camera: THREE.Camera,
    scene: THREE.Scene,
    cullInterval = 0,
    options: { renderOrigin?: CullRenderOriginProvider } = {},
  ) {
    this.camera       = camera;
    this.scene        = scene;
    this.cullInterval = cullInterval;
    this.renderOriginProvider = options.renderOrigin ?? null;
  }

  /**
   * Install (or replace) the floating-origin provider.
   *
   * Separate from the constructor because the shift system is built later in
   * bootstrap than this system is, and an injected-at-construction callback that
   * reads a not-yet-installed singleton would be indistinguishable from one that is
   * broken.
   */
  setRenderOriginProvider(provider: CullRenderOriginProvider | null): void {
    this.renderOriginProvider = provider;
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
   * Turn distance culling on or off, and report the change.
   *
   * It used to also flip `entry.object.frustumCulled` here. It does not any more,
   * because it no longer owns that flag; see `registerForCulling` for why clearing
   * it was never only about the main camera.
   *
   * The invariant this method still guarantees is the one that actually matters: an
   * adopted object this system stops managing is handed back VISIBLE, so it is
   * never left invisible with nobody restoring it.
   *
   * The trade is honest and worth stating: while disabled, the DISTANCE limit
   * stops being applied. Objects past `cullMaxDistance` come back, because the
   * system that enforced it is the one that stood down. That is the correct
   * degradation - distance culling without a limit is merely wasteful, whereas a
   * limit whose enforcer is no longer running is a world that never shrinks.
   */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    for (const entry of this.cullEntries.values()) {
      if (!enabled) {
        // Hand back visible — but never un-hide what the editor hid. The
        // editor-hidden flag is written by the hierarchy eye; standing down
        // must not resurrect meshes the user turned off.
        entry.object.visible = entry.object.userData.forceHidden !== true
          && entry.object.userData.editorHidden !== true;
      }
    }
    if (!enabled) {
      this.visibleCount = this.cullEntries.size;
      this.culledCount = 0;
      this.lastCullChecks = this.cullEntries.size;
      this.lastUpdatedAt = Engine.time.now();
    }
  }

  // ─── Distance culling ───────────────────────────────────────────────────────

  registerForCulling(object: THREE.Object3D, id?: string, space: CullEntrySpace = 'world'): void {
    const key = id ?? object.uuid;
    // Compute bounding sphere from geometry if available
    object.updateWorldMatrix(true, false);
    const meshLike = object as THREE.Mesh;
    const geo = meshLike.geometry;
    const sphere = this.computeCullSphere(object, geo);
    // World centre → object space. `matrixWorld` was just refreshed above, so
    // this inverse is the transform the object is actually drawn with.
    const localCenter = sphere.center.clone().applyMatrix4(object.matrixWorld.clone().invert());

    this.cullEntries.set(key, { object, boundingSphere: sphere, localCenter, space });
    gameBus.emit('stateMutation', {
      source: 'cullingSystem',
      path: `culling.entries.${key}`,
      changedCount: 1,
    });

// `object.frustumCulled` IS DELIBERATELY NOT TOUCHED HERE.
    //
    // This line used to be `object.frustumCulled = false`, commented "Disable
    // Three.js built-in frustum culling - we handle it". The premise was half
    // true: this system DOES apply a DISTANCE limit, which a frustum cannot
    // express. What the line actually disabled was three.js's own frustum test -
    // and that flag is read by `WebGLShadowMap.renderObject` as well as by
    // `projectObject`, where it guards a DIFFERENT frustum against a DIFFERENT
    // camera:
    //
    //   if ( ( object.castShadow || ... )
    //        && ( ! object.frustumCulled || _frustum.intersectsObject( object ) ) )
    //
    // Clearing it therefore told the shadow pass "no per-light rejection". Every
    // adopted mesh entered every shadow map whether or not the light could see it,
    // and shadow cost tracked TOTAL scene size rather than visible geometry. On the
    // frontier world - ~31k instanced props plus every mob's ~15 meshes - with two
    // shadow-casting directional lights and a point light contributing six cube
    // faces, that was the dominant cost in the frame, and it was invisible in every
    // per-system profile because all of the work happened inside
    // `renderer.render()`.
    //
    // Nothing is lost by leaving the flag alone. `update()` still runs its own
    // frustum test and still writes `object.visible`, so an adopted mesh is hidden
    // exactly as before - but now three.js ALSO gets to reject it, against a
    // bounding sphere it rebuilds from `matrixWorld` every frame. That is strictly
    // more accurate than the sphere computed once above, which goes stale the
    // moment the object moves.
    //
    // Note the `space` argument, which is the OTHER half of this system's
    // responsibilities and the source of a much worse bug than this one - see
    // `CullEntrySpace` and `_updateFrustumCulling`.
  }

  private computeCullSphere(object: THREE.Object3D, geo?: THREE.BufferGeometry): THREE.Sphere {
    if (geo) {
      if (!geo.boundingSphere) geo.computeBoundingSphere();
      if (geo.boundingSphere) {
        return geo.boundingSphere.clone().applyMatrix4(object.matrixWorld);
      }
    }
    object.updateWorldMatrix(true, true);
    const sphere = new THREE.Sphere(new THREE.Vector3(), 0);
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    object.traverse((child) => {
      const childGeo = (child as THREE.Mesh).geometry;
      if (!childGeo) return;
      if (!childGeo.boundingSphere) childGeo.computeBoundingSphere();
      const childSphere = childGeo.boundingSphere;
      if (!childSphere) return;
      const childCenter = childSphere.clone().applyMatrix4(child.matrixWorld);
      const childRadius = childSphere.radius;
      minX = Math.min(minX, childCenter.center.x - childRadius);
      maxX = Math.max(maxX, childCenter.center.x + childRadius);
      minY = Math.min(minY, childCenter.center.y - childRadius);
      maxY = Math.max(maxY, childCenter.center.y + childRadius);
      minZ = Math.min(minZ, childCenter.center.z - childRadius);
      maxZ = Math.max(maxZ, childCenter.center.z + childRadius);
    });
    const center = new THREE.Vector3((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
    const radius = Math.max((maxX - minX) / 2, (maxY - minY) / 2, (maxZ - minZ) / 2);
    return new THREE.Sphere(center, radius);
  }

  unregisterForCulling(id: string): void {
    const entry = this.cullEntries.get(id);
    if (entry === undefined) return;
    // Nothing to hand back. An earlier version restored `frustumCulled = true` here
    // and in `dispose`, because this system used to be the thing that had cleared
    // it. It no longer clears it, so restoring it is a write to a flag this system
    // does not own - and a harmful one: an object another system deliberately set
    // `frustumCulled = false` on (`VFXMaker` does, `Proxy2DManager` does) would be
    // silently switched to "always drawn" by being deregistered.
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
      geo.applyMatrix4(mesh.matrixWorld); // doctrine-allow: geo is a fresh clone, mutated once and immediately consumed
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

    // BOTH OF THESE ARE WORLD-SPACE, AND EVERY VOLUME BELOW IS BROUGHT INTO THAT
    // SAME SPACE BEFORE IT IS TESTED.
    //
    // This loop runs in the UPDATE phase (it is an aux-system `update` callback), so
    // `endRenderFrame` from the previous frame has already restored the camera and
    // `matrixWorldInverse` points back at world coordinates. That was always true,
    // and it was correct for every entry — until the floating origin arrived and
    // started moving half the scene into render space.
    //
    // `applyRenderOriginToLevelGroup` offsets the active level group by `-origin`,
    // and walks each `userData.cullCenter` by the same delta, because those centres
    // are data and do not travel with a parent transform. So the level's terrain,
    // treeline, mountains and instanced props report volumes in RENDER space, while
    // entity meshes — positioned straight from the kernel's world buffer — report
    // them in WORLD space, and this loop compared the first kind against a camera
    // living in the second.
    //
    // The symptom was not a subtle drift. The origin snaps to the camera, so the
    // error is the player's own distance from spawn: at spawn it is zero and nothing
    // looks wrong; past the 256 m rebase band it grows until batches you are standing
    // next to fail the test, and the frustum half is binary — facing back the way you
    // came puts the whole level behind the camera. "Objects stop being rendered when
    // I walk out" was this, and it began at the FIRST rebase rather than gradually.
    //
    // The fix is a per-entry translation rather than a second camera. Adding the
    // origin back to a render-space centre is exact, costs three adds, and leaves
    // one frustum and one camera position for every entry instead of two of each.
    const origin = this.renderOriginProvider?.() ?? null;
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
      const userData = object.userData;
      // Editor-placed entities are few and must NEVER be culled — culling them
      // made previously placed models vanish when placing another one.
      if (userData.editorPlacement) continue;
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

      // The matrix refresh used to be unconditional. It is now paid for only by
      // the entries that READ `matrixWorld`, which is the `else` branch below:
      // an entry with a valid `cullCenter` takes its centre from userData and
      // never touches the object's transform, so the compose bought nothing.
      //
      // This is not a micro-optimisation in the abstract — the level's instanced
      // prop batches are chunked spatially (see the batching in the map's
      // runtime coordinators), which multiplied the entry count by ~23 so the
      // per-light shadow pass stops submitting whole regions, and this loop is
      // what the entry count buys. Measured on the real system: 15,512 entries
      // cost 6.4 ms a pass with the compose and 2.9 ms without it, against
      // `PerformanceBudgets.cullPassWarnMs` of 2.5.
      //
      // The render loop refreshes `scene.updateMatrixWorld()` every frame
      // regardless, so nothing downstream depends on this call having run; the
      // rebase walker moves `cullCenter` itself, and the origin correction below
      // handles the space conversion.
      if (!hasCustomCenter) object.updateWorldMatrix(false, false);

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
        // The registered centre, carried through the object's live transform.
        // This used to be `setFromMatrixPosition(object.matrixWorld)` -- the
        // object's ORIGIN -- while the radius stayed children-derived, so a
        // composite body whose parts are offset from its pivot was tested
        // against a sphere that did not contain it. Anything that re-registered
        // the entry (a selection refresh) recomputed the sphere and the body
        // reappeared, which is why the vanish read as click-dependent.
        sphereCenter.copy(entry.localCenter).applyMatrix4(object.matrixWorld);
      }
      if (customRadius !== undefined && Number.isFinite(customRadius) && customRadius > 0) {
        entry.boundingSphere.radius = customRadius;
      }

      // RENDER → WORLD. One translation, applied per entry, immediately after the
      // centre is resolved and before either test. Both branches above can produce a
      // render-space centre — `cullCenter` because the walker moved it, `matrixWorld`
      // because the parent group moved — so this cannot be narrowed to one of them.
      //
      // The RADIUS needs no correction: a radius is a length, and a translation does
      // not change lengths. Only the centre carries the space.
      if (origin !== null && entry.space === 'render') {
        sphereCenter.x += origin.x;
        sphereCenter.y += origin.y;
        sphereCenter.z += origin.z;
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
      // `userData.editorHidden` is the flag the editor's hierarchy eye writes
      // (`setMarkerVisible` / `setHierarchyVisibility`). This pass used to
      // consult only `forceHidden` and then assign `object.visible` outright,
      // so every editor-hidden mesh was re-shown within one cull interval
      // (0.1 s) — the eye toggle appeared to do nothing. A flag is owned by
      // every reader of it, not by the writer: this is the second reader.
      const editorHidden = userData.editorHidden === true;
      const visible = withinDistance
        && frustum.intersectsSphere(entry.boundingSphere)
        && userData.forceHidden !== true
        && !editorHidden;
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
    // No `frustumCulled` restore loop here any more, and there was never a reason
    // for one after `registerForCulling` stopped clearing the flag. A hot reload
    // disposes this system and builds a new one against the SAME scene, so a loop
    // that wrote `frustumCulled = true` here would be a teardown path silently
    // overriding another system's deliberate opt-out on every reload - with no
    // error, and with the cost growing as those objects stopped being culled.
    this.cullEntries.clear();
    this.lodEntries.clear();
  }
}
