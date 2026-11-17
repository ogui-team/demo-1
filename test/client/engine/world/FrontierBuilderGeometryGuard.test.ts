// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

/**
 * The builder's geometry and the shared table must describe the same world.
 *
 * WHY THIS FILE IS THE POINT
 * --------------------------
 * `AureliaFrontierWorldBuilder` builds its structures from its OWN literals and seats
 * each one on the terrain, recording them in `structureBoxes` so the collision
 * handshake can compare that set against the server's copy in
 * `shared-contracts/world/aurelia-structures.ts`.
 *
 * Two transcriptions of one world, with nothing asserting they agree. The other
 * tests around them do NOT close this gap, which is worth being precise about:
 *
 *   - `AureliaMultiplayerEntryPoint.test.ts` compares the server's LAYOUT against the
 *     shared TABLE. Both are transcriptions of the same source, so it proves the two
 *     agree with each other and says nothing about the builder. Its comment claims the
 *     stronger thing — "the geometry the server collides against is the geometry the
 *     client renders" — which is exactly the half it never asserts.
 *   - `AureliaStructureColliders.test.ts` tests the TABLE: determinism, unique ids,
 *     bounds, positive extents, and that the hash moves when a box moves. All true,
 *     none of it about the builder.
 *
 * So the drift was real, committed, and invisible to CI. It surfaced as a browser
 * refusing to build the world: `ERR_COLLIDER_SCHEMA_MISMATCH`, server `6d45ecfd` vs
 * built `b71cfbf0` — which is the check WORKING, since playing on would mean hits
 * adjudicated against walls this client does not render.
 *
 * WHY IT NEEDS THE BUILDER RUN FOR REAL
 * -------------------------------------
 * There is no cheap equality to assert. The builder does not read the table; it
 * derives its boxes from terrain sampling, so every `y` is a function call. A test
 * that compares the table against itself is the vacuous check AGENTS.md §3 warns
 * about, and a source check cannot see a geometry mismatch at all.
 */

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import * as THREE from 'three'
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine'
import {
  computeGeometryChecksum,
  getAureliaStructureColliders,
} from '@shared/contracts'
import type { AureliaStructureBox } from '@shared/contracts'

// The builder fetches tiled surface textures for water/roof/stone materials, and the
// library throws when the environment has no 2D canvas (`2D context unavailable`) —
// which jsdom without the `canvas` package never has. Geometry is what this file
// asserts, so the render-only dependency is replaced the same way `getEngineScene`
// is stubbed below: a bare `THREE.Texture` satisfies every use site (wrap mode
// assignment and material `map:`), and it cannot influence which colliders get
// declared. Every other export is kept via `importOriginal` — `PrefabSystem` shares
// this module and would otherwise lose `getSurfaceSwatch` / `resolveSurfaceFamily`.
// Before this mock existed the parity assertions below could not run at all — the
// build died in `createCanvas` first, which is this file's own "the guard was
// blind" failure mode one layer down.
vi.mock('@engine/2-systems/render/textures/SurfaceTextureLibrary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/2-systems/render/textures/SurfaceTextureLibrary')>()
  return { ...actual, getTiledSurfaceTexture: () => new THREE.Texture() }
})

// The builder builds its terrain chunks in a real Web Worker
// (`TerrainWorkerClient`), and happy-dom has no `Worker` — the guard died at
// `new Worker(...)` before a single structure was placed, which is how the
// drift it exists to catch landed silently. The chunk meshes are a RENDER
// dependency: every structure box is seated on the analytic heightfield via
// `groundAt`, which never reads a chunk, so a worker that yields no chunks
// leaves the collider assertions below untouched. Same rule as the texture
// mock above — stub the render-only dependency, keep the geometry path real.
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
}))

/** What the builder produced, captured at the moment it declared its geometry. */
interface BuiltGeometry {
  boxes: AureliaStructureBox[]
  localChecksum: string
}

async function buildAndCapture(): Promise<BuiltGeometry> {
  // The builder needs a scene to add to; every existing world-builder test mocks
  // `getEngineScene` the same way rather than booting the engine.
  vi.spyOn(Engine, 'getEngineScene').mockReturnValue(new THREE.Scene())

  let declared: readonly AureliaStructureBox[] = []
  let localChecksum = ''
  const collisionAuthority = {
    batchRegisterStaticColliders: (boxes: unknown[]) => boxes.length,
    setDeclaredStructureColliders: (boxes: readonly AureliaStructureBox[]) => {
      declared = boxes;
    },
    getLocalColliderChecksum: () => localChecksum,
    getRemoteColliderChecksum: () => null,
    getRemoteColliderMapId: () => 'aurelia_frontier',
    verifyRemoteColliderChecksum: () => 'unavailable',
    getBroadphaseDebugState: () => ({ boxes: 0, cells: 0, cellSizeMeters: 0 }),
    upsertDynamicCollider: () => undefined,
    removeDynamicCollider: () => undefined,
  }

  const { buildAureliaFrontierWorld } = await import('@engine/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder')
  await buildAureliaFrontierWorld(
    {
      collisionAuthority,
      registerStaticLevelGeometryForCulling: () => undefined,
      registerTerrainHeightSampler: () => undefined,
      tagGeneratedBoundsEntity: () => undefined,
      clearRect: () => undefined,
      fillRect: () => undefined,
      fillText: () => undefined,
      strokeRect: () => undefined,
      fillStyle: '',
      strokeStyle: '',
      font: '',
      textAlign: '',
      textBaseline: '',
      lineWidth: 0,
    } as never,
    'frontier-guard',
  )

  localChecksum = computeGeometryChecksum(declared)
  return { boxes: [...declared], localChecksum }
}

/**
 * Positions only, rounded to the millimetre.
 *
 * Y IS COMPARED. It would be easy, and wrong, to compare only the footprint: a wall
 * whose height differs is a wall that stops a different set of shots, which is the
 * entire failure this check exists to catch. It is compared because the builder SEATS
 * each structure on sampled terrain, so a `y` difference is a real disagreement
 * about where the ground is, not noise.
 */
function positions(boxes: readonly AureliaStructureBox[]): string[] {
  return boxes
    .map((box) => [
      box.position.x,
      box.position.y,
      box.position.z,
      box.halfExtents.x,
      box.halfExtents.y,
      box.halfExtents.z,
    ].map((value) => value.toFixed(3)).join(','))
    .sort();
}

describe('frontier geometry — the builder and the shared table must agree', () => {
  let built: BuiltGeometry

  beforeEach(async () => {
    built = await buildAndCapture()
  }, 180_000)

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('builds a non-empty set of structures, or nothing here means anything', () => {
    // The vacuity guard. A test that compares two lists which are both empty passes on
    // any input whatsoever, including a builder that stopped building.
    expect(built.boxes.length).toBeGreaterThan(0)
    expect(getAureliaStructureColliders().length).toBeGreaterThan(0)
  })

  it('hashes to the same value the server advertises', () => {
    // THE assertion. This is what the browser refused to do without.
    expect(built.localChecksum).toBe(computeGeometryChecksum(getAureliaStructureColliders()))
  })

  it('builds the same NUMBER of structures the table lists', () => {
    // Count first, because it is the diagnosis: fewer built boxes than the table lists
    // means the builder dropped structures; more means it invents some.
    expect(built.boxes.length).toBe(getAureliaStructureColliders().length)
  })

  it('places every structure where the table places it', () => {
    // Reported as a diff rather than an equality so a failure says WHICH structure
    // moved instead of leaving the reader to bisect 219 boxes by hand.
    const builtPositions = positions(built.boxes)
    const tablePositions = positions(getAureliaStructureColliders())
    const missing = tablePositions.filter((entry) => !builtPositions.includes(entry))
    const extra = builtPositions.filter((entry) => !tablePositions.includes(entry))

    expect({ missing, extra: extra.slice(0, 12), extraCount: extra.length }).toEqual({
      missing: [],
      extra: [],
      extraCount: 0,
    })
  })
})
