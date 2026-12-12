// @vitest-environment happy-dom

/**
 * The render budgets, ARMED AT A MEASUREMENT.
 *
 * WHY A MEASUREMENT AND NOT A NUMBER I MADE UP
 * ---------------------------------------------
 * `PerformanceBudgets.RENDER_PERFORMANCE_BUDGETS` is a set of ceilings on what
 * a frame may cost. A ceiling that is invented is a claim wearing a budget's
 * clothes: it either never fires (a decoration) or fires on every frame (a
 * permanently red step). The webpack bundle budget in this repo is armed at
 * the measured bundle size, with the measurement written into the comment
 * next to the number — this file is where the render budgets' measurement
 * comes from.
 *
 * WHAT IS MEASURED, AND WHAT EACH NUMBER MEANS
 * ---------------------------------------------
 * The real frontier world (`buildAureliaFrontierWorld`, the same harness the
 * foliage-density guard uses), at the vantages a player actually stands at,
 * with the real `CullingSystem` deciding what is visible — because the
 * draw-call count a frame pays is the number of objects that survived the
 * cull, NOT the number of objects that exist.
 *
 *   drawCalls     — visible meshes at the vantage (one draw call each; an
 *                   `InstancedMesh` is ONE call however many instances it
 *                   holds, which is the whole point of instancing).
 *   triangles     — the triangles those visible meshes carry.
 *   shadowCasters — the visible meshes with `castShadow` set: each one is a
 *                   draw call in the sun's shadow map, paid a second time.
 *   materials     — the distinct materials among the visible meshes: each one
 *                   is a shader program and a uniform upload.
 *
 * WHY THE VIGNETTES ARE THREE
 * ---------------------------
 * The budget has to hold at the WORST vantage, not the average one. The
 * Verdant Deep is the dense forest; the spawn meadow is the open one. A
 * budget armed at the meadow would be a budget the forest breaks on the
 * first step.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { RENDER_PERFORMANCE_BUDGETS } from '@engine/1-kernel/core/PerformanceBudgets';
import { CullingSystem } from '@engine/2-systems/gameplay/systems/rendering/CullingSystem';
import { isVisibleThroughAncestors } from '@engine/render/PS1RenderingPipeline';

vi.mock('@engine/2-systems/render/textures/SurfaceTextureLibrary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/2-systems/render/textures/SurfaceTextureLibrary')>();
  return { ...actual, getTiledSurfaceTexture: () => new THREE.Texture() };
});

// The builder constructs a real TerrainWorkerClient (module-level `new Worker`),
// which happy-dom cannot provide — the build throws `ReferenceError: Worker is
// not defined` at the terrain stage. The same stub the other frontier-builder
// suites use: the build continues on the placeholder ground and the measured
// render path runs for real.
vi.mock('@engine/workers/TerrainWorkerClient', () => ({
  TerrainWorkerClient: class {
    ready = Promise.resolve()
    async init(): Promise<void> { return undefined }
    async buildChunksInRange(): Promise<never[]> { return [] }
    async buildChunk(chunkX: number, chunkZ: number) {
      return {
        chunkX,
        chunkZ,
        positions: new Float32Array(0),
        colors: new Float32Array(0),
        uvs: new Float32Array(0),
        indices: new Uint32Array(0),
      }
    }
    dispose(): void { return undefined }
  },
}));

/** The vantages a player stands at: open meadow, forest, and the castle gate. */
const VIGNETTES: ReadonlyArray<{ label: string; x: number; y: number; z: number }> = [
  { label: 'spawn meadow', x: 181, y: 6, z: 128 },
  { label: 'Verdant Deep', x: 2200, y: 6, z: 1400 },
  { label: 'Castle Gate', x: 0, y: 6, z: 12 },
];

/**
 * The draw calls the mob pack may add to a frame.
 *
 * The static world's measurement above is only PART of a frame: the frontier
 * pack presenter draws each mob as its registered 22-mesh model, and a full
 * pack is 64 mobs. That is 1,408 extra draw calls, and the draw-call budget
 * is allowed exactly that much headroom over the static measurement — no
 * more, so the budget cannot quietly become a decoration.
 */
const MOB_PACK_DRAW_CALL_ALLOWANCE = 1408;

/**
 * The triangles the mob pack may add to a frame.
 *
 * Same reasoning as the draw-call allowance: the frontier pack presenter draws
 * each mob as its registered 22-mesh model, and this harness builds only the
 * static world. The figure is CARRIED OVER from the budget table's original
 * arithmetic (390,000 − 238,784 − 4.7 %) rather than re-derived here, because
 * no mob pack is built in this suite; if the mob model changes, it has to be
 * re-measured with it. What the test enforces is that the budget COVERS it and
 * is not far above world + allowance together.
 */
const MOB_PACK_TRIANGLE_ALLOWANCE = 133_638;

/**
 * The materials the live scene carries that this harness does not build: the
 * mob pack's per-archetype materials, the streamed terrain chunks (the
 * terrain worker is mocked empty above), the avatar and its weapon, and the
 * health-bar/prompt overlays.
 *
 * Measured live 2026-12-10 on a guest frontier launch at steady state: 336
 * materials in frame against this harness's 121-material static worst
 * (Castle Gate). Delta: 215. The 2026-12-09 re-arm armed materials at the
 * static measurement + 29 with NO allowance — the only metric denied one —
 * and the live game threw `RenderBudgetExceededError` on materials every
 * frame. Like the triangle allowance, this figure is a live measurement to
 * be re-derived when the pack models change; this suite cannot measure it.
 */
// Re-measured 2026-12-12 (S5-T3 smoke): live hub steady-state distinct
// visible materials read 326–417 across two sessions (budget-sampled 403),
// against the harness static measurement of 53 — a delta of up to ~364.
// 370 covers the observed top of that range with the static spots'
// own variance; the band ceiling (⌊53 × 1.25⌋ + 370 = 436) still binds.
const LIVE_SCENE_MATERIAL_ALLOWANCE = 370;

interface Vantage {
  label: string;
  /** The frame's draw calls: the visible world plus the shadow pass's re-draw. */
  drawCalls: number;
  /** The frame's triangles: the visible world plus the shadow pass's re-draw. */
  triangles: number;
  /** The visible meshes only — what the main pass draws. */
  mainPassDrawCalls: number;
  shadowCasters: number;
  materials: number;
  totalObjects: number;
}

function trianglesOf(geometry: THREE.BufferGeometry): number {
  const position = geometry.getAttribute('position');
  if (!position) return 0;
  const index = geometry.getIndex();
  return index ? Math.floor(index.count / 3) : Math.floor(position.count / 3);
}

async function buildFrontierWorld(): Promise<THREE.Group> {
  vi.spyOn(Engine, 'getEngineScene').mockReturnValue(new THREE.Scene());
  const { buildAureliaFrontierWorld } = await import(
    '@engine/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder'
  );
  return buildAureliaFrontierWorld(
    {
      collisionAuthority: {
        batchRegisterStaticColliders: () => 0,
        setDeclaredStructureColliders: () => undefined,
        getLocalColliderChecksum: () => '',
        getRemoteColliderChecksum: () => null,
        getRemoteColliderMapId: () => 'aurelia_frontier',
        verifyRemoteColliderChecksum: () => 'unavailable',
        getBroadphaseDebugState: () => ({ boxes: 0, cells: 0, cellSizeMeters: 0 }),
        upsertDynamicCollider: () => undefined,
        removeDynamicCollider: () => undefined,
      },
      registerStaticLevelGeometryForCulling: () => undefined,
      registerTerrainHeightSampler: () => undefined,
      tagGeneratedBoundsEntity: () => undefined,
      reportBuildProgress: () => undefined,
    } as never,
    'render-budget-measurement',
  );
}

describe('the render budgets are armed at the real frontier world', () => {
  let world: THREE.Group;
  let vantages: Vantage[];

  beforeAll(async () => {
    world = await buildFrontierWorld();
    world.updateMatrixWorld(true);

    vantages = VIGNETTES.map((vantage) => {
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 5000);
      camera.position.set(vantage.x, vantage.y, vantage.z);
      camera.lookAt(vantage.x + 1, vantage.y, vantage.z - 1);
      camera.updateMatrixWorld(true);
      scene.add(camera);

      const culling = new CullingSystem(camera, scene, 1 / 60);
      world.traverse((object) => {
        if (!(object instanceof THREE.Mesh)) return;
        object.userData.cullingRegistrationId = `static_level:${object.uuid}`;
        culling.registerForCulling(object, `static_level:${object.uuid}`, 'render');
      });

      const frustum = new THREE.Frustum().setFromProjectionMatrix(
        new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
      );
      // `CullingSystem.update(deltaTime)` runs the frustum pass only once the
      // accumulated delta crosses its 0.1 s interval, and it builds the frustum
      // from its OWN camera — so the delta is the argument that matters and the
      // frustum built here is only used to assert the pass ran.
      culling.update(1.0);
      console.log('[probe-cull]', vantage.label, JSON.stringify(culling.getDiagnostics()));
      expect(culling.getDiagnostics().lastCullChecks, `${vantage.label}: the cull pass did not run`)
        .toBeGreaterThan(0);

      let mainPassDrawCalls = 0;
      let visibleTriangles = 0;
      let shadowCasters = 0;
      let shadowTriangles = 0;
      let totalObjects = 0;
      const materials = new Set<THREE.Material>();
      world.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (!mesh.geometry) return;
        totalObjects += 1;
        if (!isVisibleThroughAncestors(mesh)) return;
        mainPassDrawCalls += 1;
        const perInstance = trianglesOf(mesh.geometry);
        const instances = (mesh as unknown as THREE.InstancedMesh).isInstancedMesh
          ? Math.max(1, (mesh as unknown as THREE.InstancedMesh).count)
          : 1;
        visibleTriangles += perInstance * instances;
        if (mesh.castShadow) {
          // The shadow pass draws it a SECOND time, into the sun's map.
          shadowCasters += 1;
          shadowTriangles += perInstance * instances;
        }
        const material = mesh.material;
        if (Array.isArray(material)) material.forEach((entry) => materials.add(entry));
        else if (material) materials.add(material);
      });

      return {
        label: vantage.label,
        // The FRAME's cost: the main pass plus the shadow pass's re-draw of
        // every shadow caster. A budget that only counted the main pass would
        // be beaten by every frame the sun is on.
        drawCalls: mainPassDrawCalls + shadowCasters,
        triangles: visibleTriangles + shadowTriangles,
        mainPassDrawCalls,
        shadowCasters,
        materials: materials.size,
        totalObjects,
      };
    });
  }, 300_000);

  it('measured the real world at every vantage', () => {
    // The measurement is printed so the NEXT reader of the budget table can
    // see where the numbers came from without re-running this suite.
    for (const vantage of vantages) {
      console.log(
        `[render-budget] ${vantage.label}: ${vantage.drawCalls} draw calls, ` +
        `${vantage.triangles} triangles, ${vantage.shadowCasters} shadow casters, ` +
        `${vantage.materials} materials (${vantage.totalObjects} objects in the world)`,
      );
    }
    // A measurement that measured nothing is a guard pointing at an empty
    // region — the failure mode this wave found seven times.
    expect(vantages.length).toBe(VIGNETTES.length);
    for (const vantage of vantages) {
      expect(vantage.totalObjects, `${vantage.label}: the world built nothing`).toBeGreaterThan(100);
      expect(vantage.drawCalls, `${vantage.label}: nothing was visible`).toBeGreaterThan(0);
    }
  });

  it('holds the world inside every render budget', () => {
    for (const vantage of vantages) {
      expect(
        vantage.drawCalls,
        `${vantage.label}: ${vantage.drawCalls} draw calls is over the budget of ${RENDER_PERFORMANCE_BUDGETS.maxDrawCalls}`,
      ).toBeLessThanOrEqual(RENDER_PERFORMANCE_BUDGETS.maxDrawCalls);
      expect(
        vantage.triangles,
        `${vantage.label}: ${vantage.triangles} triangles is over the budget of ${RENDER_PERFORMANCE_BUDGETS.maxTriangles}`,
      ).toBeLessThanOrEqual(RENDER_PERFORMANCE_BUDGETS.maxTriangles);
      expect(
        vantage.shadowCasters,
        `${vantage.label}: ${vantage.shadowCasters} shadow casters is over the budget of ${RENDER_PERFORMANCE_BUDGETS.maxShadowCasters}`,
      ).toBeLessThanOrEqual(RENDER_PERFORMANCE_BUDGETS.maxShadowCasters);
      expect(
        vantage.materials,
        `${vantage.label}: ${vantage.materials} materials is over the budget of ${RENDER_PERFORMANCE_BUDGETS.maxMaterials}`,
      ).toBeLessThanOrEqual(RENDER_PERFORMANCE_BUDGETS.maxMaterials);
    }
  });

  it('keeps the budgets ARMED at the measurement, not far above it', () => {
    // A budget with a hundred times the headroom it needs is a decoration: it
    // never fires, so it reports nothing, and the number it names is a claim
    // about the engine that nobody checked. The ceiling is here so that
    // raising a budget is a DECISION with a measurement attached — the same
    // rule the webpack bundle budget follows.
    //
    // Each metric is armed at ITS OWN worst vantage. The old version reduced
    // to one `worst` by draw calls and then read all four metrics from it,
    // which understated triangles: at Castle Gate (the draw-call worst) the
    // frame carries 81,963 triangles, while the Verdant Deep carries 200,560.
    const worstDrawCalls = vantages.reduce((left, right) => (right.drawCalls > left.drawCalls ? right : left));
    const worstTriangles = vantages.reduce((left, right) => (right.triangles > left.triangles ? right : left));
    const worstShadowCasters = vantages.reduce((left, right) => (right.shadowCasters > left.shadowCasters ? right : left));
    const worstMaterials = vantages.reduce((left, right) => (right.materials > left.materials ? right : left));

    // The draw-call and triangle budgets cover the static world PLUS the mob
    // pack, so both ends are asserted: the FLOOR catches a budget a full pack
    // would trip on every frame, the CEILING catches one that is a decoration.
    expect(
      RENDER_PERFORMANCE_BUDGETS.maxDrawCalls,
      `the draw-call budget (${RENDER_PERFORMANCE_BUDGETS.maxDrawCalls}) does not cover the measured world (${worstDrawCalls.drawCalls}) plus the 64-mob pack allowance (${MOB_PACK_DRAW_CALL_ALLOWANCE})`,
    ).toBeGreaterThanOrEqual(worstDrawCalls.drawCalls + MOB_PACK_DRAW_CALL_ALLOWANCE);
    expect(
      RENDER_PERFORMANCE_BUDGETS.maxDrawCalls,
      `the draw-call budget (${RENDER_PERFORMANCE_BUDGETS.maxDrawCalls}) is more than the measurement (${worstDrawCalls.drawCalls}) plus the 64-mob pack allowance (${MOB_PACK_DRAW_CALL_ALLOWANCE}) by over a quarter — re-arm it`,
    ).toBeLessThanOrEqual(Math.floor(worstDrawCalls.drawCalls * 1.25) + MOB_PACK_DRAW_CALL_ALLOWANCE);

    expect(
      RENDER_PERFORMANCE_BUDGETS.maxTriangles,
      `the triangle budget (${RENDER_PERFORMANCE_BUDGETS.maxTriangles}) does not cover the measured world (${worstTriangles.triangles}) plus the mob pack allowance (${MOB_PACK_TRIANGLE_ALLOWANCE})`,
    ).toBeGreaterThanOrEqual(worstTriangles.triangles + MOB_PACK_TRIANGLE_ALLOWANCE);
    expect(
      RENDER_PERFORMANCE_BUDGETS.maxTriangles,
      `the triangle budget (${RENDER_PERFORMANCE_BUDGETS.maxTriangles}) is more than the measurement (${worstTriangles.triangles}) plus the mob pack allowance (${MOB_PACK_TRIANGLE_ALLOWANCE}) by over a quarter — re-arm it`,
    ).toBeLessThanOrEqual(Math.floor(worstTriangles.triangles * 1.25) + MOB_PACK_TRIANGLE_ALLOWANCE);

    // MATERIALS: same floor/ceiling shape as triangles, with the live-scene
    // allowance above. Floor: the budget must cover static + live delta or
    // every steady frame throws (the 2026-12-10 bug). Ceiling: no more than
    // a quarter over the static measurement plus the allowance, or the
    // budget is a decoration. Band at the current measurement: [336 … 366].
    expect(
      RENDER_PERFORMANCE_BUDGETS.maxMaterials,
      `the material budget (${RENDER_PERFORMANCE_BUDGETS.maxMaterials}) does not cover the measured static world (${worstMaterials.materials}) plus the live pack/terrain/avatar allowance (${LIVE_SCENE_MATERIAL_ALLOWANCE})`,
    ).toBeGreaterThanOrEqual(worstMaterials.materials + LIVE_SCENE_MATERIAL_ALLOWANCE);
    expect(
      RENDER_PERFORMANCE_BUDGETS.maxMaterials,
      `the material budget (${RENDER_PERFORMANCE_BUDGETS.maxMaterials}) is more than the static measurement (${worstMaterials.materials}) plus the live allowance (${LIVE_SCENE_MATERIAL_ALLOWANCE}) by over a quarter — re-arm it`,
    ).toBeLessThanOrEqual(Math.floor(worstMaterials.materials * 1.25) + LIVE_SCENE_MATERIAL_ALLOWANCE);

    // SHADOW CASTERS: the ratio rule is undefined at a zero measurement (0
    // divided by any budget is 0), and zero is the real number here. On
    // 2026-12-05 the world held ONE mesh with `castShadow` set: ground cover and
    // instanced props deliberately stopped casting (see `AureliaInstancedProps`
    // and the sun note in `AureliaFrontierWorldBuilder.lighting`). The budget
    // therefore cannot be "armed at the measurement" in the ratio sense; what it
    // can be is a TRIPWIRE that fires the moment shadow casting returns, which
    // is a decision that owes a fresh measurement. A non-zero measurement keeps
    // the original ratio rule.
    if (worstShadowCasters.shadowCasters === 0) {
      expect(
        RENDER_PERFORMANCE_BUDGETS.maxShadowCasters,
        `the shadow-caster budget (${RENDER_PERFORMANCE_BUDGETS.maxShadowCasters}) is a decoration while the world casts nothing — a re-enable would not trip it`,
      ).toBeLessThanOrEqual(400);
    } else {
      expect(
        worstShadowCasters.shadowCasters / RENDER_PERFORMANCE_BUDGETS.maxShadowCasters,
        `the shadow-caster budget (${RENDER_PERFORMANCE_BUDGETS.maxShadowCasters}) is more than 1.67x the measurement (${worstShadowCasters.shadowCasters}) — re-arm it`,
      ).toBeGreaterThan(0.6);
    }
  });
});
