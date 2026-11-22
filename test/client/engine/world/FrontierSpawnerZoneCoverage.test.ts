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
 * The real builder places spawner sites across the whole frontier — MOB-003.
 *
 * The table-level half (`aurelia-zoneSpawnerCoverage.test.ts`) proves the ZONES
 * exist out there and unlock on a walk-in. This file proves the other failure
 * the ticket names: "if spawners are radius-limited to the centre, extend to
 * chunk/proximity-based zones so all regions populate" — that is cause 2, and
 * it lives in the BUILDER's placement loop, not in any table.
 *
 * `AureliaFrontierWorldBuilder` rejection-samples `spawnerCount` sites per zone
 * on walkable, above-water ground inside the zone's own radius, then hands each
 * one an `enemySpawner` component tagged `aureliaZoneId`. The spawn system keys
 * off that tag, so a site that never gets placed is a district that never
 * populates even with a perfect table — and nothing in the world would say so.
 *
 * Harness: the same one `FrontierBuilderGeometryGuard` uses — the real builder,
 * a stubbed scene and surface-texture library, and a capturing
 * `Engine.getEntityManager()`. The build is ~12 s and worth it: a re-
 * implementation of the placement loop would assert this file's own idea of
 * the algorithm, not the algorithm.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { AURELIA_SPAWN_ZONES } from '@shared/contracts';

vi.mock('@engine/2-systems/render/textures/SurfaceTextureLibrary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/2-systems/render/textures/SurfaceTextureLibrary')>()
  return { ...actual, getTiledSurfaceTexture: () => new THREE.Texture() }
})

// The builder constructs a real TerrainWorkerClient (module-level `new Worker`),
// which happy-dom cannot provide — the build threw `ReferenceError: Worker is
// not defined` at the terrain stage and every assertion below failed as a
// consequence, whatever the spawner placement did. The same stub the other
// frontier-builder suites use: the build continues on the placeholder ground
// and the spawner placement (the subject here) runs for real.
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

interface CapturedSpawner {
  zoneId: string;
  x: number;
  y: number;
  z: number;
  maxAlive: number;
  spawnRadius: number;
  zoneLabel: string;
  locked: boolean;
}

/** How far from the starting spawn a zone must be to count as "beyond the centre". */
const BEYOND_CENTRE_METRES = 500;

async function buildAndCapture(): Promise<CapturedSpawner[]> {
  vi.spyOn(Engine, 'getEngineScene').mockReturnValue(new THREE.Scene())

  const captured: CapturedSpawner[] = [];
  vi.spyOn(Engine, 'getEntityManager').mockReturnValue({
    createEntity: (name: string, config: { position: { x: number; y: number; z: number } }) => {
      if (name !== 'AureliaEnemySpawner') return null;
      return {
        addComponent: (component: { name: string; data: Record<string, unknown> }) => {
          if (component.name !== 'enemySpawner') return;
          captured.push({
            zoneId: String(component.data.aureliaZoneId),
            x: config.position.x,
            y: config.position.y,
            z: config.position.z,
            maxAlive: Number(component.data.maxAlive),
            spawnRadius: Number(component.data.spawnRadius),
            zoneLabel: String(component.data.zone),
            locked: Boolean(component.data.locked),
          });
        },
      };
    },
  } as never)

  const { buildAureliaFrontierWorld } = await import('@engine/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder')
  await buildAureliaFrontierWorld(
    {
      collisionAuthority: {
        batchRegisterStaticColliders: (boxes: unknown[]) => boxes.length,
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
    'spawner-coverage',
  )

  return captured;
}

describe('the frontier builder places spawner sites across the whole map (MOB-003)', () => {
  let spawners: CapturedSpawner[];

  beforeEach(async () => {
    spawners = await buildAndCapture();
  }, 180_000);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('places sites at all — the vacuity guard', () => {
    // A builder that stopped placing spawners would pass every per-zone
    // assertion below, because every zone would simply be absent from the list.
    expect(spawners.length).toBeGreaterThan(50);
    // Every site is tagged with the zone id the spawn system keys off.
    for (const spawner of spawners) {
      expect(AURELIA_SPAWN_ZONES.some((zone) => zone.id === spawner.zoneId), spawner.zoneId).toBe(true);
    }
  });

  it('puts at least one site inside EVERY zone of the table', () => {
    // THE coverage claim, per zone. A zone with zero sites is a district that
    // exists, unlocks, has a roster — and never produces a mob.
    const perZone = new Map<string, number>();
    for (const spawner of spawners) {
      perZone.set(spawner.zoneId, (perZone.get(spawner.zoneId) ?? 0) + 1);
    }
    const empty = AURELIA_SPAWN_ZONES.filter((zone) => (perZone.get(zone.id) ?? 0) === 0);
    expect(empty.map((zone) => zone.id)).toEqual([]);
  });

  it('places every site inside its zone disc, on legal ground', () => {
    // The builder's own placement filter, verified from the outside: sites are
    // sampled inside `zone.radius` of the centre and must sit above the sea
    // level. A site outside its disc would leash mobs out of the district the
    // registry charged them to.
    for (const spawner of spawners) {
      const zone = AURELIA_SPAWN_ZONES.find((entry) => entry.id === spawner.zoneId)!;
      const where = `${spawner.zoneId} @ (${spawner.x.toFixed(1)}, ${spawner.z.toFixed(1)})`;
      const distance = Math.hypot(spawner.x - zone.x, spawner.z - zone.z);
      expect(distance, where).toBeLessThanOrEqual(zone.radius + 0.001);
      // Placed a little above the ground it was sampled on (the builder adds 0.2).
      expect(spawner.y, where).toBeGreaterThan(-1.6 + 0.5);
    }
  });

  it('populates at least three regions beyond the map centre', () => {
    // THE MILESTONE. "Beyond the centre" is measured from the starting spawn,
    // which is the meadow at the citadel's doorstep — the world the report calls
    // "the map centre". The ids are listed so a failure says WHICH districts
    // are empty rather than only how many.
    const farZones = AURELIA_SPAWN_ZONES.filter((zone) => {
      const distance = Math.hypot(zone.x - AURELIA_SPAWN_ZONES[0].x, zone.z - AURELIA_SPAWN_ZONES[0].z);
      return distance > BEYOND_CENTRE_METRES;
    });
    expect(farZones.length).toBeGreaterThanOrEqual(3);

    const populatedFar: Array<{ id: string; sites: number; metresOut: number }> = [];
    for (const zone of farZones) {
      const sites = spawners.filter((spawner) => spawner.zoneId === zone.id);
      if (sites.length === 0) continue;
      populatedFar.push({
        id: zone.id,
        sites: sites.length,
        metresOut: Math.round(Math.hypot(zone.x - AURELIA_SPAWN_ZONES[0].x, zone.z - AURELIA_SPAWN_ZONES[0].z)),
      });
    }
    expect(populatedFar.length).toBeGreaterThanOrEqual(3);
    // And they are genuinely far, not the near belt renamed.
    for (const entry of populatedFar) {
      expect(entry.metresOut, entry.id).toBeGreaterThan(BEYOND_CENTRE_METRES);
      expect(entry.sites, entry.id).toBeGreaterThan(0);
    }
  });

  it('splits one world rig budget across spawners instead of a per-zone free-for-all', () => {
    // The 9,316-rigs bug, pinned. `maxAlive` is derived from ONE world number
    // (`AURELIA_MAX_LIVE_ENEMY_RIGS`) split by each zone's share of the total
    // cap and its placed sites. The floor of 1 per spawner is what makes every
    // zone populate, and the inflation above 96 is its documented price (167
    // measured by hand when the formula landed). The assertion is a ceiling, so
    // raising the world budget deliberately still passes while re-deriving
    // `maxAlive` per zone — the ~384-rig regression — fails.
    const sum = spawners.reduce((total, spawner) => total + spawner.maxAlive, 0);
    for (const spawner of spawners) {
      expect(spawner.maxAlive, spawner.zoneId).toBeGreaterThanOrEqual(1);
    }
    expect(sum).toBeLessThanOrEqual(200);
    // The documented measurement, as a regression pin rather than a magic number.
    expect(sum).toBe(167);
  });

  it('gives every site its zone roster information for the Inspector and the roll', () => {
    // The component is what the evaluator reads: `aureliaZoneId` decides the
    // roster, `spawnRadius` the cluster, `zone`/`locked` the display. A site
    // missing its tag silently drops out of the zone system entirely.
    for (const spawner of spawners) {
      const zone = AURELIA_SPAWN_ZONES.find((entry) => entry.id === spawner.zoneId)!;
      expect(spawner.zoneLabel).toBe(zone.label);
      expect(spawner.locked).toBe(zone.locked);
      expect(spawner.spawnRadius).toBe(zone.spawnRadius);
    }
  });
});
