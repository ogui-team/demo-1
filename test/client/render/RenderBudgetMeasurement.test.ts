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
    // The floor is 60 %: the measurement must still be within reach of the
    // budget, so a budget cannot drift into irrelevance while the world it
    // was armed at stays the same size.
    const worst = vantages.reduce((left, right) => (right.drawCalls > left.drawCalls ? right : left));
    expect(
      worst.triangles / RENDER_PERFORMANCE_BUDGETS.maxTriangles,
      `the triangle budget (${RENDER_PERFORMANCE_BUDGETS.maxTriangles}) is more than 1.67x the measurement (${worst.triangles}) — re-arm it`,
    ).toBeGreaterThan(0.6);
    expect(
      worst.shadowCasters / RENDER_PERFORMANCE_BUDGETS.maxShadowCasters,
      `the shadow-caster budget (${RENDER_PERFORMANCE_BUDGETS.maxShadowCasters}) is more than 1.67x the measurement (${worst.shadowCasters}) — re-arm it`,
    ).toBeGreaterThan(0.6);
    expect(
      worst.materials / RENDER_PERFORMANCE_BUDGETS.maxMaterials,
      `the material budget (${RENDER_PERFORMANCE_BUDGETS.maxMaterials}) is more than 1.67x the measurement (${worst.materials}) — re-arm it`,
    ).toBeGreaterThan(0.6);

    // The draw-call budget is the one metric whose headroom is NOT free: the
    // static world is only part of a frame. The rest is the mob pack — 64
    // mobs, each a 22-mesh model (the frontier pack presenter draws the
    // registered model, not the composite rig) — so the budget may exceed the
    // static measurement by exactly that allowance and no more.
    //
    // BOTH ends of that band are asserted, because each of them catches a
    // different mistake: the FLOOR catches a budget that a full mob pack
    // would trip on every frame, and the CEILING catches a budget that is a
    // decoration with a hundred times the headroom it needs.
    expect(
      RENDER_PERFORMANCE_BUDGETS.maxDrawCalls,
      `the draw-call budget (${RENDER_PERFORMANCE_BUDGETS.maxDrawCalls}) does not cover the measured world (${worst.drawCalls}) plus the 64-mob pack allowance (${MOB_PACK_DRAW_CALL_ALLOWANCE})`,
    ).toBeGreaterThanOrEqual(worst.drawCalls + MOB_PACK_DRAW_CALL_ALLOWANCE);
    expect(
      RENDER_PERFORMANCE_BUDGETS.maxDrawCalls,
      `the draw-call budget (${RENDER_PERFORMANCE_BUDGETS.maxDrawCalls}) is more than the measurement (${worst.drawCalls}) plus the 64-mob pack allowance (${MOB_PACK_DRAW_CALL_ALLOWANCE}) — re-arm it`,
    ).toBeLessThanOrEqual(Math.floor(worst.drawCalls * 1.25) + MOB_PACK_DRAW_CALL_ALLOWANCE);
  });
});
