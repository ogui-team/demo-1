import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@engine/1-kernel/core/public-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/1-kernel/core/public-api')>()
  return {
    ...actual,
    gameBus: { ...actual.gameBus, emit: vi.fn() },
    Engine: { ...actual.Engine, time: { now: () => 0 } },
  }
})

import { TitanContentPipeline } from '../../../client/src/4-runtime/content/TitanContentPipeline'
import { clearRegistry, getAsset, listRuntimeAssets, registerAsset } from '../../../client/src/2-systems/gameplay/systems/assets/AssetRegistry'

const prefabDefinition = {
  entityType: 'tree_oak',
  // No assetKey: this suite is about registration idempotency, and an
  // assetKey with no real model behind it makes ModelIntegrity warn for a
  // reason that has nothing to do with what is under test here.
  color: 0x88aa44,
  pickup: false,
}

describe('content pipeline idempotency', () => {
  const editorMenu = { setSpawnLibrary: vi.fn() }
  const prefabSystem = {
    listPrefabs: vi.fn(() => ['tree_oak']),
    getPrefab: vi.fn((name: string) => (name === 'tree_oak' ? prefabDefinition : null)),
    getSpawnCatalog: vi.fn(() => []),
    remove: vi.fn(),
  }
  const spawnSystem = { spawnPrefab: vi.fn((prefabId: string) => ({ id: `spawned-${prefabId}`, prefabId })) }
  const saveLoadManager = {
    serializeWorld: vi.fn(() => ({ settings: { difficulty: 'easy' }, engineState: { version: '1.0' }, systemData: {} })),
    loadMap: vi.fn(() => ({ success: true, entitiesCreated: 0, settingsApplied: 0 })),
    listMaps: vi.fn(() => ['legacy-map']),
    deleteMap: vi.fn(() => false),
    exportMap: vi.fn(() => '{"entities":[]}'),
    importMap: vi.fn(() => ({ success: true })),
  }

  beforeEach(() => {
    vi.clearAllMocks()
    clearRegistry()
  })

  it('duplicate registration of same asset key is clean no-op with 0 warnings', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    registerAsset({ id: 'tree_oak', type: 'prefab', data: prefabDefinition })
    const pipeline = new TitanContentPipeline({
      editorMenu,
      prefabSystem,
      spawnSystem,
      saveLoadManager,
    } as never)
    pipeline.refreshAssetRegistry()
    expect(warnSpy).not.toHaveBeenCalled()
    warnSpy.mockRestore()
  })
})