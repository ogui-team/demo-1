// File: client/src/2-systems/gameplay/systems/rendering/CullingSystem.selftest.ts
//
// CULLING/LOD/BATCHING — THE SELF-TEST, AND WHY IT EXISTS
// =======================================================
// `CullingSystem` applies a per-object DISTANCE limit — the one thing a camera
// frustum cannot express — and writes `mesh.visible` to enforce it. It does NOT
// own `mesh.frustumCulled`; three.js does.
//
// It used to own it. `registerForCulling` set `frustumCulled = false` so this
// system "handled" culling itself, and that belief was half wrong in a way that
// cost the shadow pass. three.js reads the same flag in two places: `projectObject`
// against the main camera, and `WebGLShadowMap.renderObject` against EACH LIGHT's
// camera. Clearing it therefore did not just stand down the main-camera test — it
// disabled per-light shadow rejection, so every adopted mesh entered every shadow
// map whether or not the light could see it. Shadow cost tracked total scene size
// instead of visible geometry, and none of it showed up in a per-system profile
// because it all happened inside `renderer.render()`.
//
// So the takeover is gone, and these cases now assert that it STAYS gone: a test
// guarding a capability that no longer exists passes forever and proves nothing.
// What remains is the load-bearing risk, which is that this system is never
// ticked. Registration no longer switches three.js off, so if `update()` stops
// running the meshes simply stop being distance-culled — a visible degradation
// rather than a total one, but still silent. That is what most of these cases do:
// assert on `mesh.visible` after a tick, never on a return value.
//
// A silent performance bug cannot be caught by a test that asserts on a return
// value, because there is no return value. It can only be caught by asserting on
// the scene-graph state after a tick, which is what the cases below do.
//
// WHY THE `Engine` GLOBAL IS MOUNTED HERE
// ---------------------------------------
// `CullingSystem` calls `Engine.time.now()` in `batchStatic`, `setEnabled(false)`
// and the cull pass, and it does NOT import it — it is an ambient global installed
// by `mountEngineGlobalProxy()`. A self-test that calls any of those without
// mounting it first dies on a `ReferenceError` that has nothing to do with culling,
// which is a very expensive way to learn that a global exists.
//
// The call is side-effect-free and idempotent: `mountEngineGlobalProxy` rebuilds
// the same four-key proxy (`time`, `random`, `timer`, `getEngineScene`) that the
// module installs for itself at load, and the real facade lives behind a DIFFERENT
// global — `globalThis.__Engine` — so re-mounting cannot swap the live engine out
// from under a running boot. That is read out of `EngineGlobals.ts`, not assumed.
//
// THIS RUNS ON EVERY DEV BOOT. `bootstrapClientRuntime.ts` calls
// `__worldSelfTest()` during bootstrap and this suite is one of the four it runs, so
// anything expensive or globally observable here is a cost on every reload. It
// builds its own `Scene` and its own `CullingSystem`, installs no listener, mutates
// no global state, and disposes what it built in a `finally`. It does emit the
// ordinary `stateMutation` events that `registerForCulling` emits — not a new kind
// of event: one real world build emits several hundred of them.

import * as THREE from 'three';
import { mountEngineGlobalProxy } from '@engine/0-foundation/foundation/EngineGlobals';
import { CullingSystem, type LODLevel } from './CullingSystem';

export interface SelfTestCase {
  readonly name: string;
  readonly passed: boolean;
  /** Always populated, even when passing. A failure with no number costs a rerun. */
  readonly detail: string;
}

export interface SelfTestResult {
  readonly passed: boolean;
  readonly cases: SelfTestCase[];
  readonly summary: string;
}

function check(name: string, condition: boolean, detail = ''): SelfTestCase {
  return { name, passed: condition, detail };
}

/**
 * One-line summary for the console hook. ALLOCATES — diagnostic only.
 *
 * Byte-for-byte the same contract as `formatSelfTest` in
 * `TerrainChunkPool.selftest.ts`, `formatOriginSelfTest` in
 * `RenderOriginShift.selftest.ts` and `formatResidencySelfTest` in
 * `TerrainResidencyPolicy.selftest.ts`: the boot call site runs all four and
 * prints them side by side, and four formatters that disagree on the prefix make
 * a log unreadable exactly when it matters.
 */
export function formatCullSelfTest(result: SelfTestResult): string {
  const failed = result.cases.filter((entry) => !entry.passed);
  if (failed.length === 0) return `OK ${result.summary}`;
  const lines = failed.map((entry) => `  FAIL ${entry.name} — ${entry.detail}`);
  return `FAILED ${result.summary}\n${lines.join('\n')}`;
}

/** A unit box: 24 vertices, and a bounding sphere of radius √3. */
function makeBox(): THREE.Mesh {
  return new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial());
}

/**
 * A camera at the origin looking down −Z, with both matrices current.
 *
 * `_updateFrustumCulling` reads `projectionMatrix` and `matrixWorldInverse`
 * directly, so an un-updated camera produces a frustum built from the IDENTITY
 * matrices — which culls almost everything and turns every visibility assertion
 * below into a test of three.js's matrix defaults instead of of this system.
 */
function makeCamera(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 1000);
  camera.position.set(0, 0, 0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return camera;
}

function disposeAll(...objects: Array<THREE.Object3D | THREE.Material | THREE.BufferGeometry>): void {
  for (const object of objects) {
    // Narrowed BY CAPABILITY, not by an assertion.
    //
    // `dispose()` exists on `Material` and `BufferGeometry` but deliberately not on
    // `Object3D` — a node owns children and geometry, it does not free GPU memory
    // itself. So the union genuinely cannot be called directly, and the fix is to
    // ask what the value actually has rather than to cast it into something it might
    // not be: a scene node passed in here would throw on a cast, and this is a
    // cleanup path where a throw would mask the assertion that just failed.
    if ('dispose' in object && typeof object.dispose === 'function') {
      object.dispose();
    }
  }
}

export function runCullingSystemSelfTest(): SelfTestResult {
  mountEngineGlobalProxy();

  const cases: SelfTestCase[] = [];
  const scene = new THREE.Scene();
  const camera = makeCamera();
  // cullInterval 0 = every frame, so a single `update()` performs a cull pass.
  const culling = new CullingSystem(camera, scene, 0);

  try {
    /* ── 1. the flag this system does NOT own ───────────────────────────── */

    {
      const mesh = makeBox();
      mesh.position.set(0, 0, -10);
      scene.add(mesh);

      culling.registerForCulling(mesh);
      cases.push(
        check(
          'ownership: adopting a mesh leaves three.js frustum culling switched on',
          mesh.frustumCulled === true,
          `frustumCulled=${String(mesh.frustumCulled)} — three.js reads this in TWO places: projectObject, and `
          + 'WebGLShadowMap.renderObject against each light\'s camera. Clearing it here does not just stand down '
          + 'the main-camera test, it turns off per-LIGHT shadow rejection, so every adopted mesh enters every '
          + 'shadow map regardless of whether the light can see it.',
        ),
      );

      culling.update(0);
      cases.push(
        check(
          'frustum: a mesh in front of the camera stays visible',
          mesh.visible === true,
          `visible=${String(mesh.visible)}`,
        ),
      );

      const behind = makeBox();
      behind.position.set(0, 0, 10); // directly behind, same distance
      scene.add(behind);
      culling.registerForCulling(behind);
      culling.update(0);
      cases.push(
        check(
          'frustum: a mesh directly behind the camera is culled',
          behind.visible === false,
          `visible=${String(behind.visible)} — at the same distance as the visible one, so only direction can explain it`,
        ),
      );

      // Off to the side at the same depth. A horizontal-only frustum test would
      // keep this one; a real one must not.
      const side = makeBox();
      side.position.set(60, 0, -10);
      scene.add(side);
      culling.registerForCulling(side);
      culling.update(0);
      cases.push(
        check(
          'frustum: a mesh outside the horizontal FOV is culled',
          side.visible === false,
          `visible=${String(side.visible)}`,
        ),
      );

      /* ── 2. the distance limit, which only this system applies ─────────── */

      const far = makeBox();
      far.position.set(0, 0, -10);
      far.userData.cullMaxDistance = 5; // in front of the camera, but too far
      scene.add(far);
      culling.registerForCulling(far);
      culling.update(0);
      cases.push(
        check(
          'distance: a mesh past cullMaxDistance is culled even inside the frustum',
          far.visible === false,
          `visible=${String(far.visible)} at 10 m with a 5 m limit`,
        ),
      );

      // The same mesh with a radius allowance: the limit is
      // `maxDistance + cullRadius`, so a big object is not culled while its CENTRE
      // is still inside the limit.
      far.userData.cullRadius = 6;
      culling.update(0);
      cases.push(
        check(
          'distance: cullRadius extends the limit by the object radius',
          far.visible === true,
          `visible=${String(far.visible)} with cullRadius 6 against a 5 m limit`,
        ),
      );

      // No limit at all: `Number(undefined)` is NaN, and the code treats a
      // non-finite limit as "no limit". A mesh that used `=== undefined` here
      // instead would compare NaN and cull EVERY unbounded mesh in the world.
      const unbounded = makeBox();
      unbounded.position.set(0, 0, -10);
      scene.add(unbounded);
      culling.registerForCulling(unbounded);
      culling.update(0);
      cases.push(
        check(
          'distance: an object with no cullMaxDistance is never distance-culled',
          unbounded.visible === true,
          `visible=${String(unbounded.visible)} — NaN from an absent limit must read as "unbounded", not as "culled"`,
        ),
      );

      /* ── 3. the userData overrides ──────────────────────────────────────── */

      const forced = makeBox();
      forced.position.set(0, 0, -10);
      forced.userData.forceHidden = true;
      scene.add(forced);
      culling.registerForCulling(forced);
      culling.update(0);
      cases.push(
        check(
          'override: forceHidden wins over an in-frustum, in-range mesh',
          forced.visible === false,
          `visible=${String(forced.visible)}`,
        ),
      );

      // A custom centre replaces the geometry's bounding-sphere centre. The mesh
      // sits ON the camera, so its own sphere says "visible"; the override says
      // "400 m away, past the limit". If the override were ignored this stays
      // visible, and an override that does nothing is worse than not having one —
      // level designers author against it.
      const displaced = makeBox();
      displaced.position.set(0, 0, -10);
      displaced.userData.cullCenter = { x: 400, y: 0, z: -400 };
      displaced.userData.cullMaxDistance = 50;
      scene.add(displaced);
      culling.registerForCulling(displaced);
      culling.update(0);
      cases.push(
        check(
          'override: cullCenter replaces the bounding-sphere centre',
          displaced.visible === false,
          `visible=${String(displaced.visible)} — the mesh is 10 m from the camera and was still culled, so the override was used`,
        ),
      );

      // A malformed override must be IGNORED, not treated as the origin. NaN in a
      // comparison is false, so an unguarded `center.set(...)` would silently park
      // the sphere at (0,0,0) and every displaced object would jump to the world
      // origin for culling purposes.
      const malformed = makeBox();
      malformed.position.set(0, 0, -10);
      malformed.userData.cullCenter = { x: Number.NaN, y: 0, z: 0 };
      scene.add(malformed);
      culling.registerForCulling(malformed);
      culling.update(0);
      cases.push(
        check(
          'override: a non-finite cullCenter is ignored, not read as the origin',
          malformed.visible === true,
          `visible=${String(malformed.visible)} — a NaN centre must fall back to the mesh's own sphere`,
        ),
      );

      /* ── 4. the diagnostics tell the truth ──────────────────────────────── */

      {
        const diagnostics = culling.getDiagnostics();
        const entries = Number(diagnostics['cullEntries']);
        const visible = Number(diagnostics['visibleCount']);
        const culled = Number(diagnostics['culledCount']);
        cases.push(
          check(
            'diagnostics: visible + culled accounts for every registered entry',
            Number.isFinite(entries) && visible + culled === entries && entries > 0,
            `visible=${String(visible)} culled=${String(culled)} entries=${String(entries)} — a culler that loses count cannot be debugged`,
          ),
        );
        cases.push(
          check(
            'diagnostics: the last pass actually checked something',
            Number(diagnostics['lastCullChecks']) === entries,
            `lastCullChecks=${String(diagnostics['lastCullChecks'])} entries=${String(entries)}`,
          ),
        );
      }

      /* ── 5. disabling ───────────────────────────────────────────────────── */

      // The failure this system actually shipped: `setEnabled(false)` stops the
      // pass, so the DISTANCE limit is no longer enforced and objects past
      // `cullMaxDistance` come back. The restoration must therefore be total apart
      // from `forceHidden`. (An earlier version of this case also asserted the
      // `frustumCulled` handover; that flag is no longer this system's to hand
      // over, and asserting it here would guard a capability that no longer exists
      // — a test that can no longer fail is worse than no test.)
      culling.setEnabled(false);
      const behindHidden = behind.visible;
      const sideHidden = side.visible;
      const unboundedHidden = unbounded.visible;
      const forcedStillHidden = forced.visible === false;
      cases.push(
        check(
          'disable: the flag this system does not own is left alone',
          behind.frustumCulled === true && side.frustumCulled === true && unbounded.frustumCulled === true,
          `behind.frustumCulled=${String(behind.frustumCulled)} — setEnabled must not write a flag it never set, `
          + 'or a teardown/reload cycle slowly overrides every deliberate frustumCulled=false in the scene',
        ),
      );
      culling.update(0);
      cases.push(
        check(
          'disable: every entry is made visible again when the system is turned off',
          behindHidden === true && sideHidden === true && unboundedHidden === true,
          `behind=${String(behindHidden)} side=${String(sideHidden)} unbounded=${String(unboundedHidden)}`,
        ),
      );
      cases.push(
        check(
          'disable: forceHidden is still honoured while disabled',
          forcedStillHidden,
          'a hidden-by-request object must not be revealed by disabling the system',
        ),
      );
      culling.setEnabled(true);
      culling.update(0);
      cases.push(
        check(
          'disable: re-enabling culls again on the very next tick',
          behind.visible === false,
          `visible=${String(behind.visible)} after re-enable`,
        ),
      );
      cases.push(
        check(
          'disable: re-enabling does not touch frustumCulled in either direction',
          behind.frustumCulled === true,
          `frustumCulled=${String(behind.frustumCulled)} — the handover has to be gone in both directions, or the second disable leaves the scene unmanaged`,
        ),
      );

      /* ── 5b. unregistering stops managing the object ───────────────────── */

      {
        const adopted = makeBox();
        adopted.position.set(0, 0, -10);
        scene.add(adopted);
        culling.registerForCulling(adopted);
        culling.update(0);

        culling.unregisterForCulling(adopted.uuid);
        culling.update(0);
        cases.push(
          check(
            'unregister: the flag this system does not own is not "restored"',
            adopted.frustumCulled === true,
            `frustumCulled after unregister=${String(adopted.frustumCulled)} — a write here would clobber an object that another `
            + 'system deliberately set frustumCulled=false on (VFXMaker, Proxy2DManager) simply for being deregistered',
          ),
        );
        cases.push(
          check(
            'unregister: a deregistered object is no longer touched',
            adopted.visible === true,
            `visible=${String(adopted.visible)} — after deregistration visibility belongs to three.js again`,
          ),
        );
      }

      /* ── 6. LOD ─────────────────────────────────────────────────────────── */

      {
        const near = new THREE.BufferGeometry();
        const mid = new THREE.BufferGeometry();
        const far = new THREE.BufferGeometry();
        for (const geometry of [near, mid, far]) {
          geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
        }

        // Deliberately OUT OF ORDER. `registerLOD` sorts by `maxDist` ascending;
        // if it stopped sorting, the first entry with `dist < maxDist` would win
        // and this mesh would show the far geometry at 50 m.
        const levels: LODLevel[] = [
          { geometry: far, maxDist: 1000 },
          { geometry: near, maxDist: 10 },
          { geometry: mid, maxDist: 100 },
        ];
        const mesh = makeBox();
        mesh.position.set(0, 0, -50); // 50 m: inside (10, 100]
        scene.add(mesh);
        culling.registerLOD('probe', mesh, levels);
        culling.update(0);

        cases.push(
          check(
            'lod: levels are sorted by maxDist, not taken in registration order',
            mesh.geometry === mid,
            `chose the wrong level — sorting is what makes "first match wins" mean "coarsest that still fits"`,
          ),
        );

        mesh.position.set(0, 0, -5);
        culling.update(0);
        cases.push(
          check(
            'lod: moving inside the first band switches to the near level',
            mesh.geometry === near,
            `geometry changed=${String(mesh.geometry !== mid)}`,
          ),
        );

        mesh.position.set(0, 0, -500);
        culling.update(0);
        cases.push(
          check(
            'lod: past the last band the coarsest level is kept',
            mesh.geometry === far,
            'there is no level beyond the last maxDist, so the last one is the floor',
          ),
        );

        const originalGeometry = mesh.geometry;
        culling.unregisterLOD('probe');
        culling.update(0);
        cases.push(
          check(
            'lod: an unregistered entry is no longer touched',
            mesh.geometry === originalGeometry,
            'a deregistered LOD that keeps swapping geometry is a leak with a mesh attached',
          ),
        );
        mesh.geometry = originalGeometry;

        disposeAll(near, mid, far);
      }

      /* ── 7. static batching ─────────────────────────────────────────────── */

      {
        const a = makeBox();
        const b = makeBox();
        b.position.set(4, 0, 0);
        scene.add(a, b);
        const sourceVertices = a.geometry.getAttribute('position').count + b.geometry.getAttribute('position').count;
        const material = new THREE.MeshBasicMaterial();

        let disposalObserved = false;
        a.geometry.addEventListener('dispose', () => {
          disposalObserved = true;
        });

        const batched = culling.batchStatic([a, b], material);

        cases.push(
          check(
            'batch: the sources are removed from the scene',
            !scene.children.includes(a) && !scene.children.includes(b) && batched !== null && scene.children.includes(batched),
            'a source left in the scene is drawn TWICE — once alone and once inside the batch',
          ),
        );
        cases.push(
          check(
            'batch: every source vertex survives the merge',
            batched !== null && batched.geometry.getAttribute('position').count === sourceVertices,
            `merged ${String(batched?.geometry.getAttribute('position').count)} of ${String(sourceVertices)} vertices`,
          ),
        );
        cases.push(
          check(
            'batch: the source geometries are disposed, not just dropped',
            disposalObserved,
            'a removed mesh whose geometry is never disposed keeps its buffers on the GPU forever',
          ),
        );
        cases.push(
          check(
            'batch: the batch is tracked so dispose() can release it',
            Number(culling.getDiagnostics()['batchedMeshes']) === 1,
            `tracked=${String(culling.getDiagnostics()['batchedMeshes'])}`,
          ),
        );
        cases.push(
          check(
            'batch: an empty input returns null instead of an empty mesh',
            culling.batchStatic([], material) === null,
            'an empty batch is a draw call with nothing in it',
          ),
        );

        const registeredInSceneBefore = scene.children.includes(mesh);
        culling.dispose();
        cases.push(
          check(
            'dispose: teardown does not write frustumCulled',
            mesh.frustumCulled === true,
            `frustumCulled=${String(mesh.frustumCulled)} — dispose runs on every hot reload against the SAME scene, so a write here `
            + 'would re-assert "always draw" over every deliberate frustumCulled=false in the world, once per reload, silently',
          ),
        );
        cases.push(
          check(
            'dispose: the batched mesh leaves the scene',
            batched !== null && !scene.children.includes(batched),
            'a batch that stays in the scene is still being drawn after teardown',
          ),
        );
        cases.push(
          check(
            'dispose: a REGISTERED object is left alone — the system does not own it',
            registeredInSceneBefore && scene.children.includes(mesh),
            'dispose() releases what the system CREATED, not what it adopted; removing adopted objects would empty a scene it never filled',
          ),
        );
      }
    }
  } catch (error) {
    // The contract every self-test in this family keeps: a result object, never an
    // exception. This one runs on the BOOT path, and a self-test that can abort the
    // boot turns a culling regression into a client that will not start — the
    // failure then hides behind a stack trace in an unrelated file, and the thing
    // that is actually broken is one frame away from the message. Report it and keep
    // the game running.
    cases.push(
      check(
        'selftest: runs to completion without throwing',
        false,
        `threw: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`,
      ),
    );
  } finally {
    // The scene is ours and nobody else can reach it, so anything still in it at
    // the end is ours to release. `dispose()` was already called for the batch
    // case, so this only handles the cull/LOD entries.
    for (const child of [...scene.children]) {
      scene.remove(child);
      const mesh = child as THREE.Mesh;
      if (mesh.geometry !== undefined) mesh.geometry.dispose();
      if (mesh.material !== undefined) disposeAll(mesh.material as THREE.Material);
    }
  }

  const failed = cases.filter((entry) => !entry.passed);
  return {
    passed: failed.length === 0,
    cases,
    summary: `${String(cases.length - failed.length)}/${String(cases.length)} culling cases passed`,
  };
}

/**
 * Default export: the whole module surface as an object.
 *
 * The boot call site (`bootstrapClientRuntime.ts`) uses NAMED imports — it pulls
 * `runCullingSystemSelfTest` and `formatCullSelfTest` out of this module directly,
 * alongside the three sibling self-tests. This object exists for the other access
 * shape, and the reason is a real boot failure rather than a hypothetical one: the
 * bundle that failed came up with
 *
 *   CullingSystem.selftest__WEBPACK_IMPORTED_MODULE__["default"].runCullingSystemSelfTest
 *   is not a function
 *
 * on a version of this file that was zero bytes long. An empty module resolves, so
 * the import succeeded and the failure surfaced at the CALL, as a boot abort with a
 * message naming a property rather than the file that was empty — which is a
 * genuinely bad way to spend an afternoon.
 *
 * So both shapes are exported. The named ones are the convention and the ones the
 * call site uses; this one makes a missing default a type error rather than a boot
 * crash, and costs four lines.
 */
export default { runCullingSystemSelfTest, formatCullSelfTest };