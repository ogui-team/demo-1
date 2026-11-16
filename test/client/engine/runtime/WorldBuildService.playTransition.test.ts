import { describe, expect, it, vi } from 'vitest'
import { WorldBuildService } from '@engine/4-runtime/runtime/WorldBuildService'

const baseEntity = {
  id: 'base',
  type: 'EditorObject_Cube',
  active: true,
  transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
  components: { editorPlacement: { serialize: true } },
}

function buildService(overrides: Record<string, unknown> = {}) {
  const runtimeEntity = {
    ...baseEntity,
    id: 'runtime',
    transform: { ...baseEntity.transform, position: { x: 5, y: 20, z: 3 } },
  }
  const entity = {
    id: runtimeEntity.id,
    type: runtimeEntity.type,
    active: true,
    getPosition: vi.fn(() => runtimeEntity.transform.position),
    setPosition: vi.fn((position) => { runtimeEntity.transform.position = { ...position } }),
    hasComponent: vi.fn(() => false),
  }
  const physicsSystem = {
    update: vi.fn(() => new Map([[runtimeEntity.id, { x: 5, y: 0.4, z: 3 }]])),
    getBody: vi.fn(() => ({ isStatic: false })),
    setVelocity: vi.fn(),
    raycastFirst: vi.fn(() => ({ entityId: 'floor', point: { x: 5, y: 0.25, z: 3 }, normal: { x: 0, y: 1, z: 0 } })),
  }
  const service = new WorldBuildService({
    sceneSerializationSystem: {
      serializeScene: vi.fn(() => ({ version: 'editor-scene-v1', savedAt: 1, entityCount: 2, entities: [
        { sourceEntityId: 'base', kind: 'entity', entityType: 'EditorObject_Cube', authority: 'local', transform: baseEntity.transform, components: {} },
        { sourceEntityId: 'runtime', kind: 'entity', entityType: 'EditorObject_Cube', authority: 'local', transform: runtimeEntity.transform, components: {} },
      ] })),
      deserializeScene: vi.fn(() => ({ cleared: 0, recreated: 0 })),
    } as never,
    saveLoadManager: {
      serializeWorld: vi.fn(() => ({ version: '2.0', entities: [baseEntity], hierarchy: {}, settings: {}, engineState: {}, systemData: {} })),
      deserializeWorld: vi.fn(() => ({ entitiesCreated: 1, settingsApplied: 0 })),
    } as never,
    sceneGraph: {
      getAllNodes: vi.fn(() => new Map()),
      unregisterEntity: vi.fn(),
      getWorldTransform: vi.fn((id: string) => entity.id === id ? entity.getPosition() : { position: { x: 0, y: 0, z: 0 } }),
      setWorldPosition: vi.fn((id: string, position) => entity.setPosition(position)),
    } as never,
    entityManager: {
      getEntities: vi.fn(() => [entity]),
      getEntity: vi.fn(() => entity),
    } as never,
    entityRenderer: null,
    physicsSystem: physicsSystem as never,
    snapshotSceneRoot: vi.fn(() => null),
    setSceneRoot: vi.fn(),
    ...overrides,
  })
  return { service, entity, physicsSystem, runtimeEntity }
}

describe('WorldBuildService play-to-editor commit', () => {
  it('runs a final physics tick, writes world positions back, and ground-snaps new objects', async () => {
    const { service, entity, physicsSystem, runtimeEntity } = buildService()
    await service.buildActiveWorldBuffer('play')

    const physics = service.commitRuntimePhysics('onExitPlayMode')
    expect(physics.success).toBe(true)
    expect(physicsSystem.update).toHaveBeenCalledTimes(1)
    expect(entity.setPosition).toHaveBeenCalledWith({ x: 5, y: 0.4, z: 3 })

    ;(service as any).saveLoadManager.serializeWorld = vi.fn(() => ({
      version: '2.0',
      entities: [baseEntity, { ...runtimeEntity, transform: { ...runtimeEntity.transform } }],
      hierarchy: {},
      settings: {},
      engineState: {},
      systemData: {},
    }))
    service.mergeRuntimeWorldIntoActiveBuffer('onExitPlayMode')

    // The ground snap is a MERGE step, not part of the physics commit.
    // `commitRuntimePhysics` writes only what the final tick produced — 0.4 —
    // and `validateRuntimeTransforms` raycasts down to the floor and writes 0.25
    // while the runtime world is merged back. Asserting 0.25 straight after the
    // commit was asserting a later phase from inside an earlier one, and it read
    // as "the snap wrote the wrong height" when the snap had not run yet.
    expect(entity.setPosition).toHaveBeenCalledWith({ x: 5, y: 0.25, z: 3 })
    expect(service.getActiveWorldBuffer()?.runtimeWorld.entities.some((entry: { id: string }) => entry.id === 'runtime')).toBe(true)
  })

  it('rejects malformed runtime transforms from the editor baseline', async () => {
    const { service, runtimeEntity } = buildService()
    await service.buildActiveWorldBuffer('play')
    runtimeEntity.transform.position = { x: Number.POSITIVE_INFINITY, y: 1000, z: 0 }
    const saveLoadManager = {
      serializeWorld: vi.fn(() => ({
        version: '2.0',
        entities: [runtimeEntity],
        hierarchy: {},
        settings: {},
        engineState: {},
        systemData: {},
      })),
      deserializeWorld: vi.fn(() => ({ entitiesCreated: 1, settingsApplied: 0 })),
    }
    ;(service as any).saveLoadManager = saveLoadManager

    const result = service.mergeRuntimeWorldIntoActiveBuffer('onExitPlayMode')

    expect(result.rejectedEntityIds).toContain('runtime')
    expect(service.getActiveWorldBuffer()?.runtimeWorld.entities.some((entry: { id: string }) => entry.id === 'runtime')).toBe(false)
  })

  it('restores the editor world from the runtime buffer and reapplies saved entities', async () => {
    const makeNode = (name: string): any => ({
      name,
      position: { set: vi.fn() },
      children: [] as any[],
      traverse: vi.fn(function (this: any, fn: (n: any) => void) {
        fn(this)
        for (const child of this.children) child.traverse(fn)
      }),
      clone: vi.fn(() => makeRoot('ordered-root')),
      clear: vi.fn(function (this: any) { this.children = [] }),
      add: vi.fn(function (this: any, ...nodes: any[]) { this.children.push(...nodes) }),
    })
    const makeRoot = (name: string): any => {
      const root = makeNode(name)
      root.children = [makeNode('child-a')]
      return root
    }
    const sceneRoot = makeRoot('snapshot-root')
    const deserializeScene = vi.fn(() => ({ cleared: 1, recreated: 99 }))
    const deserializeWorld = vi.fn(() => ({ entitiesCreated: 2, settingsApplied: 3 }))
    const entityRenderer = { syncEntity: vi.fn(), rebindSceneMeshes: vi.fn() }
    const onWorldApplied = vi.fn()
    const onEditorWorldRestored = vi.fn()
    const { service } = buildService({
      sceneSerializationSystem: {
        serializeScene: vi.fn(() => ({ version: 'editor-scene-v1', savedAt: 1, entityCount: 1, entities: [
          { sourceEntityId: 'base', kind: 'entity', entityType: 'EditorObject_Cube', authority: 'local', transform: baseEntity.transform, components: {} },
        ] })),
        deserializeScene,
      },
      saveLoadManager: {
        serializeWorld: vi.fn(() => ({ version: '2.0', entities: [baseEntity], hierarchy: {}, settings: {}, engineState: {}, systemData: {} })),
        deserializeWorld,
      },
      entityRenderer,
      snapshotSceneRoot: vi.fn(() => sceneRoot),
      onWorldApplied,
      onEditorWorldRestored,
      getScene: vi.fn(() => ({ add: vi.fn(), traverse: vi.fn() } as any)),
    })

    await service.buildActiveWorldBuffer('editor-snapshot')
    const result = await service.restoreEditorWorldFromBuffer()

    expect(result.success).toBe(true)
    expect(result.entitiesCreated).toBe(2)
    expect(deserializeWorld).toHaveBeenCalledTimes(1)
    expect(deserializeWorld).toHaveBeenCalledWith(service.getActiveWorldBuffer()?.runtimeWorld)
    expect(deserializeScene).not.toHaveBeenCalled()
    expect(onWorldApplied).toHaveBeenCalledTimes(1)
    expect(onEditorWorldRestored).toHaveBeenCalledTimes(1)
  })
})
