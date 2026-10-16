import { beforeEach, describe, expect, it, vi } from 'vitest'

// Partial: `TitanStreamingSystem` does `import * as Engine`, which reaches
// `EngineBootstrapper → TexturePaintTool` and builds an `EventBus` at module
// scope. The closed factory left it undefined, so the suite failed at load.
vi.mock('@engine/1-kernel/core/public-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/1-kernel/core/public-api')>()
  return {
    ...actual,
    gameBus: { ...actual.gameBus, emit: vi.fn() },
  }
})

import { TitanContentPipeline } from '../../../../client/src/4-runtime/content/TitanContentPipeline'
import { clearRegistry, getAsset, listRuntimeAssets, registerAsset } from '../../../../client/src/2-systems/gameplay/systems/assets/AssetRegistry'

const prefabDefinition = {
  entityType: 'tree_oak',
  assetKey: 'tree_oak',
  color: 0x88aa44,
  pickup: false,
}

describe('TitanContentPipeline', () => {
  const editorMenu = { setSpawnLibrary: vi.fn() }
  const prefabSystem = {
    listPrefabs: vi.fn(() => ['tree_oak']),
    getPrefab: vi.fn((name: string) => (name === 'tree_oak' ? prefabDefinition : null)),
    getSpawnCatalog: vi.fn(() => [{
      id: 'tree_oak',
      entityType: 'tree_oak',
      label: 'Tree Oak',
      category: 'Foliage',
      description: 'Tree Oak prefab',
      glyph: '🌿',
      accentColor: '#88aa44',
      assetUrl: '/assets/models/tree_oak.glb',
      defaultScale: { x: 1, y: 1, z: 1 },
      colliderType: null,
      aliases: [],
    }]),
    remove: vi.fn(),
  }
  const spawnSystem = {
    spawnPrefab: vi.fn((prefabId: string) => ({ id: `spawned-${prefabId}`, prefabId })),
  }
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

  it('registers runtime assets from prefab definitions', () => {
    registerAsset({ id: 'tree_oak', type: 'prefab', data: prefabDefinition })
    expect(getAsset('tree_oak')).toBeTruthy()
    expect(listRuntimeAssets().some((asset) => asset.id === 'tree_oak')).toBe(true)
  })

  it('constructs with core engine systems', () => {
    const pipeline = new TitanContentPipeline({
      editorMenu,
      prefabSystem,
      spawnSystem,
      saveLoadManager,
    } as never)
    expect(pipeline).toBeTruthy()
  })
})