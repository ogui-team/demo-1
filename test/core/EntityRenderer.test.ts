import * as THREE from 'three'
import { Entity } from '../../client/src/1-kernel/core/Entity'
import { EntityRenderer } from '../../client/src/2-systems/render/EntityRenderer'

vi.mock('../../client/src/engine/gameplay/systems/assets/AssetRegistry', () => ({
  createInstance: vi.fn(() => null),
}))

const scene = new THREE.Scene()
const mockCulling = { registerForCulling: vi.fn(), unregisterForCulling: vi.fn() }

function makeEntityManager() {
  const createCallbacks: Array<(entity: Entity) => void> = []
  const destroyCallbacks: Array<(entity: Entity) => void> = []
  const updateCallbacks: Array<(entity: Entity) => void> = []
  const entities: Entity[] = []

  return {
    onEntityCreated: (cb: (entity: Entity) => void) => {
      createCallbacks.push(cb)
      return () => {}
    },
    onEntityDestroyed: (cb: (entity: Entity) => void) => {
      destroyCallbacks.push(cb)
      return () => {}
    },
    onEntityUpdated: (cb: (entity: Entity) => void) => {
      updateCallbacks.push(cb)
      return () => {}
    },
    getEntities: () => entities,
    addEntity: (entity: Entity) => {
      entities.push(entity)
      createCallbacks.forEach((cb) => cb(entity))
    },
    removeEntity: (entity: Entity) => {
      const idx = entities.indexOf(entity)
      if (idx !== -1) entities.splice(idx, 1)
      destroyCallbacks.forEach((cb) => cb(entity))
    },
    updateEntity: (entity: Entity) => updateCallbacks.forEach((cb) => cb(entity)),
  } as any
}

describe('EntityRenderer', () => {
  let entityManager: any
  let renderer: EntityRenderer

  beforeEach(() => {
    entityManager = makeEntityManager()
    scene.clear()
    // The current signature is (entityManager, scene, entityRoot?, enableLogging?).
    // The old call passed `false` in the THIRD slot — which the constructor's
    // `??` used to adopt as the scene. `undefined` is the honest "no separate
    // entity root" and `false` is still the logging flag; the constructor now
    // also guards the slot, but the call site should say what it means.
    renderer = new EntityRenderer(entityManager, scene, undefined, false)
    renderer.setCullingSystem(mockCulling)
    mockCulling.registerForCulling.mockClear()
    mockCulling.unregisterForCulling.mockClear()
  })

  it('syncs an entity with a render component and creates a mesh', () => {
    const entity = new Entity('e1', 'actor')
    entity.addComponent({ name: 'render', data: { meshType: 'box' } })
    entityManager.addEntity(entity)

    renderer.syncEntity(entity)
    expect(renderer.getMeshForEntity('e1')).toBeDefined()
    expect(scene.children.length).toBe(1)
  })

  it('adopts a real entity root but refuses a wrong-typed one', () => {
    // The `??` this replaced answered "was a value supplied", not "was a
    // valid node supplied": a boolean, a string or a stale import in the
    // third slot became the scene, and every later `this.scene.add` died
    // with "not a function" three layers from the mistake.
    const root = new THREE.Group()
    const withRoot = new EntityRenderer(entityManager, scene, root, false)
    expect((withRoot as any).scene).toBe(root)

    // A wrong-typed root must not be adopted: the renderer still works, and
    // it works on the scene it was given.
    const wrongTyped = new EntityRenderer(entityManager, scene, false as any, false)
    expect((wrongTyped as any).scene).toBe(scene)
    const entity = new Entity('e_wrong', 'actor')
    entity.addComponent({ name: 'render', data: { meshType: 'box' } } as any)
    wrongTyped.syncEntity(entity)
    expect(wrongTyped.getMeshForEntity('e_wrong')).toBeDefined()
    expect(scene.children.length).toBeGreaterThan(0)
  })

  it('handles dummy army spawn payload and creates fallback meshes', () => {
    const payload = { handles: [1, 2, 3], origin: { x: 0, y: 0, z: 0 }, spacing: 1.0, timestamp: Date.now() }
    ;(globalThis as any).__dummyEnemySystem = null
    ;(renderer as any).onDummyArmySpawned(payload)

    expect(renderer.getAllMeshes().size).toBe(3)
  })

  it('removes mesh when entity is destroyed', () => {
    const entity = new Entity('e2', 'actor')
    entity.addComponent({ name: 'render', data: { meshType: 'box' } })
    entityManager.addEntity(entity)
    renderer.syncEntity(entity)

    entityManager.removeEntity(entity)
    expect(renderer.getMeshForEntity('e2')).toBeUndefined()
    expect(scene.children.length).toBe(0)
  })
})
