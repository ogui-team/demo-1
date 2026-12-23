import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../../../client/src/engine/foundation/CorridorOrchestrator', () => ({
  orchestrateCorridorManifest: vi.fn(),
}))

// Partial mock, NOT a replacement. This used to return only `registerSystemMetadata`,
// and that made the whole file uncollectable: `EngineBootstrapper.ts:78` pulls in
// `TexturePaintTool.ts`, which does `new EventBus(...)` at module scope, so the
// missing export threw `No "EventBus" export is defined on the "@engine/core/
// public-api" mock` during collection and the suite reported zero tests — a green-
// looking skip, not a failure anyone had to notice.
//
// Spreading the real module keeps the mock from having to track the production
// surface by hand, which is what rotted in the first place: the next transitive
// import to need another export would have failed the same way.
vi.mock('@engine/core/public-api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  registerSystemMetadata: vi.fn(),
}))

vi.mock('../../../../../client/src/engine/runtime/bootstrap/support', () => ({
  getContextDeps: vi.fn(() => ({
    eventBus: {},
    entityManager: null,
    networkManager: null,
    networkSyncSystem: null,
    replicationSystem: null,
    multiplayerClient: null,
    resourceManager: null,
  })),
}))

import { registerRuntimeSystems, registerSaveLoadHandlers } from '../../../../../client/src/4-runtime/runtime/bootstrap/systemRegistration'
import { orchestrateCorridorManifest } from '../../../../../client/src/4-runtime/runtime/foundation/CorridorOrchestrator'
import { registerSystemMetadata } from '@engine/core/public-api'
import { getContextDeps } from '../../../../../client/src/4-runtime/runtime/bootstrap/support'

const mockedOrchestrateCorridorManifest = vi.mocked(orchestrateCorridorManifest)
const mockedRegisterSystemMetadata = vi.mocked(registerSystemMetadata)
const mockedGetContextDeps = vi.mocked(getContextDeps)

describe('registerRuntimeSystems', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('registers primary and secondary runtime systems and assigns multiplayer metadata', () => {
    const options: any = {
      mpClient: { connected: false },
      gameModeManager: {},
      stateManager: { get: vi.fn(), set: vi.fn(), update: vi.fn() },
      systemContext: {},
      collisionAuthoritySystem: {},
      worldObjectAuthorityService: {},
      characterActorSystem: {},
      physicsSystem: {},
      spriteAtlasSystem: {},
      camera2DSystem: {},
      featureManager: {},
      gameModeSystem: {},
      playerModelSystem: { getPlayerCount: vi.fn(() => 0), getPlayerIds: vi.fn(() => []) },
      weaponSystem: {},
      healthSystem: {},
      physics2DSystem: {},
      input2DAdapterSystem: {},
      spriteAnimationSystem: {},
      objectCreator: { getDebugState: vi.fn(() => ({ metrics: { objectCount: 0, prefabCount: 0 } })) },
      prefabSystem: { listPrefabs: vi.fn(() => []) },
      abilitySystem: { getDebugState: vi.fn(() => ({ metrics: { cooldownCount: 0, projectileCount: 0, aoeZoneCount: 0 } })) },
      weaponPresentationSystem: {},
      spawnSystem: {},
      undoRedoSystem: {},
      inventorySystem: {},
      tilemapSystem: {},
      parallax2DSystem: {},
      spriteRenderSystem: {},
      ui2DSystem: {},
      adaptiveRuntime: {},
      materialManager: {},
      audioManager: {},
      debugManager: {},
      scriptedLevelSystem: null,
    }

    registerRuntimeSystems(options)

    expect(mockedOrchestrateCorridorManifest).toHaveBeenCalled()
    expect(mockedRegisterSystemMetadata).toHaveBeenCalledWith('multiplayerClient', expect.objectContaining({ getState: expect.any(Function) }))
    expect(mockedGetContextDeps).toHaveBeenCalledWith(options.mpClient)
  })
})

describe('systemRegistration — weapon telemetry in the F3 inspector', () => {
  /**
   * DEBUG-002: the Weapon System entry carried `exposesDebug: true` with no
   * `properties` and no `getState`, so the F3 inspector rendered a bare status
   * row — nothing told you what was held, whether a cooldown was running, or
   * what was in flight. The data existed (`getDiagnostics()`,
   * `getEquippedState()`); it simply was not registered.
   */
  function manifestEntry(id: string): any {
    for (const call of mockedOrchestrateCorridorManifest.mock.calls) {
      const entry = call[0]?.manifest?.find((candidate: { id: string }) => candidate.id === id);
      if (entry) return entry;
    }
    throw new Error(`no manifest entry for ${id}`);
  }

  function baseOptions(weaponSystem: unknown, weaponPresentationSystem: unknown): any {
    return {
      mpClient: { connected: false },
      gameModeManager: {},
      stateManager: { get: vi.fn(), set: vi.fn(), update: vi.fn() },
      systemContext: {},
      collisionAuthoritySystem: {},
      worldObjectAuthorityService: {},
      characterActorSystem: {},
      physicsSystem: {},
      spriteAtlasSystem: {},
      camera2DSystem: {},
      featureManager: {},
      gameModeSystem: {},
      playerModelSystem: { getPlayerCount: vi.fn(() => 0), getPlayerIds: vi.fn(() => []) },
      weaponSystem,
      healthSystem: {},
      physics2DSystem: {},
      input2DAdapterSystem: {},
      spriteAnimationSystem: {},
      objectCreator: {},
      prefabSystem: { listPrefabs: vi.fn(() => []) },
      abilitySystem: { getDebugState: vi.fn(() => ({ metrics: {} })) },
      weaponPresentationSystem,
      spawnSystem: {},
      undoRedoSystem: {},
      inventorySystem: {},
      tilemapSystem: {},
      parallax2DSystem: {},
      backdropSpriteSystem: { getRenderPasses: () => [] },
      spriteRenderSystem: {},
      ui2DSystem: {},
      adaptiveRuntime: {},
      materialManager: {},
      audioManager: {},
      debugManager: {},
      scriptedLevelSystem: null,
    };
  }

  it('registers backdropSpriteSystem so its background render pass is collected', () => {
    // REGRESSION: the backdrop was constructed and ticked but missing from the
    // corridor manifest, so listSystems() never returned it and
    // collectExternalRenderPasses() never saw its getRenderPasses() — the
    // backdrop never rendered. Pin the registration so a future refactor can't
    // drop it again.
    const options = baseOptions({}, {});
    vi.clearAllMocks();
    registerRuntimeSystems(options);

    expect(manifestEntry('backdropSpriteSystem')).toBeDefined();
    expect(manifestEntry('backdropSpriteSystem').system).toBe(options.backdropSpriteSystem);
  });

  it('registers readable weapon parameters', () => {
    const weaponSystem = {
      getDebugState: () => ({ status: 'ok', active: true }),
      getDiagnostics: () => ({
        registeredWeapons: 4,
        trackedPlayers: 1,
        equippedPlayers: 1,
        reloadingWeapons: 0,
        coolingWeapons: 1,
        burstingWeapons: 0,
        activeProjectiles: 2,
        players: [{
          playerId: 'player-1',
          equippedWeaponId: 'rifle',
          weaponCount: 2,
          reloading: false,
          coolingDown: true,
          bursting: false,
          triggerHeld: true,
        }],
      }),
      getEquippedState: () => ({
        itemDefId: 'rifle',
        currentAmmo: 17,
        reserveAmmo: 90,
        fireCooldown: 0.42,
        isReloading: false,
      }),
    };

    vi.clearAllMocks();
    registerRuntimeSystems(baseOptions(weaponSystem, {}));

    const properties: any[] = manifestEntry('weaponSystem').metadata.properties;
    const keys = properties.map((property) => property.key);
    expect(keys).toEqual(expect.arrayContaining([
      'status', 'trackedPlayers', 'equippedPlayers', 'registeredWeapons',
      'cooldownWeapons', 'reloadingWeapons', 'burstingWeapons', 'activeProjectiles',
      'heldWeapon', 'fireCooldown',
    ]));

    // Every row is READABLE, not writable: this is telemetry, and an inspector
    // that can write a weapon's ammo is a cheat control wearing a debug hat.
    for (const property of properties) {
      expect(property.type).toBe('readonly');
      expect(property.set).toBeUndefined();
    }

    const read = (key: string): unknown => properties.find((p) => p.key === key)!.get(weaponSystem, {} as any);
    expect(read('status')).toBe('ok');
    expect(read('cooldownWeapons')).toBe(1);
    expect(read('activeProjectiles')).toBe(2);
    expect(read('heldWeapon')).toContain('rifle');
    expect(read('heldWeapon')).toContain('17 / 90');
    expect(read('fireCooldown')).toBe('0.42 s');
  });

  it('degrades to a readable placeholder with no tracked players', () => {
    const weaponSystem = {
      getDebugState: () => ({ status: 'ok', active: true }),
      getDiagnostics: () => ({
        registeredWeapons: 0, trackedPlayers: 0, equippedPlayers: 0,
        reloadingWeapons: 0, coolingWeapons: 0, burstingWeapons: 0,
        activeProjectiles: 0, players: [],
      }),
      getEquippedState: () => undefined,
    };

    vi.clearAllMocks();
    registerRuntimeSystems(baseOptions(weaponSystem, {}));

    const properties: any[] = manifestEntry('weaponSystem').metadata.properties;
    const read = (key: string): unknown => properties.find((p) => p.key === key)!.get(weaponSystem, {} as any);
    expect(read('heldWeapon')).toBe('no tracked players');
    expect(read('fireCooldown')).toBe('no tracked players');
    expect(read('trackedPlayers')).toBe(0);
  });

  it('registers readable viewmodel presentation parameters', () => {
    const weaponPresentationSystem = {
      getDiagnostics: () => ({
        tracers: 3,
        tracerPoolAvailable: 12,
        tracerPoolActive: 3,
        tracerPoolTotal: 15,
        viewModelVisible: true,
        viewModelLayerOccupied: false,
      }),
    };

    vi.clearAllMocks();
    registerRuntimeSystems(baseOptions({}, weaponPresentationSystem));

    const properties: any[] = manifestEntry('weaponPresentationSystem').metadata.properties;
    const read = (key: string): unknown => properties.find((p) => p.key === key)!.get(weaponPresentationSystem, {} as any);
    expect(read('viewModelVisible')).toBe(true);
    expect(read('viewModelLayerOccupied')).toBe(false);
    expect(read('tracers')).toBe('3 live (pool 3/15)');
  });
})

describe('registerSaveLoadHandlers', () => {
  it('registers save/load handlers for supported systems', () => {
    const handlers: Record<string, { save: () => unknown; load: (data: unknown) => void }> = {}
    const saveLoadManager = {
      registerSystemDataHandler: vi.fn((key, save, load) => {
        handlers[key] = { save, load }
      }),
    }

    const weaponSystem = {
      exportState: vi.fn(() => ({ weapons: 1 })),
      importState: vi.fn(),
    }
    const inventorySystem = {
      exportState: vi.fn(() => ({ inventory: [] })),
      importState: vi.fn(),
    }
    const prefabSystem = {
      exportState: vi.fn(() => ({ prefabs: [] })),
      importState: vi.fn(),
    }
    const spawnSystem = {
      exportState: vi.fn(() => ({ spawns: [] })),
      importState: vi.fn(),
      exportAnchors: vi.fn(() => ({ anchors: [] })),
      importAnchors: vi.fn(),
    }
    const engineGameModes = {
      captureSnapshot: vi.fn(() => ({ gameMode: 'ffa' })),
      restoreSnapshot: vi.fn(),
    }

    registerSaveLoadHandlers({ saveLoadManager: saveLoadManager as any, weaponSystem: weaponSystem as any, inventorySystem: inventorySystem as any, prefabSystem: prefabSystem as any, spawnSystem: spawnSystem as any, engineGameModes: engineGameModes as any })

    expect(saveLoadManager.registerSystemDataHandler).toHaveBeenCalledTimes(6)
    expect(handlers.weapons.save()).toEqual({ weapons: 1 })
    expect(handlers.inventories.save()).toEqual({ inventory: [] })
    expect(handlers.prefabs.save()).toEqual({ prefabs: [] })
    expect(handlers.spawns.save()).toEqual({ spawns: [] })
    expect(handlers.spawnAnchors.save()).toEqual({ anchors: [] })
    expect(handlers.gameModes.save()).toEqual({ gameMode: 'ffa' })

    handlers.gameModes.load({ gameMode: 'ffa' })
    expect(engineGameModes.restoreSnapshot).toHaveBeenCalledWith({ gameMode: 'ffa' })
  })
})
