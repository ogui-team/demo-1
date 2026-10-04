import { describe, expect, it, vi, beforeEach } from 'vitest'
import { WorldObjectAuthorityService } from '@engine/gameplay/game/WorldObjectAuthorityService'

/**
 * A server-placed drop must arrive as a thing the player can walk up to and take.
 *
 * THE BUG THIS LOCKS
 * ------------------
 * The server builds every drop — frontier mob loot and the Phase 2 `inventory_drop`
 * alike — with `entityType: 'pickup'` plus a `renderData` block, and no prefab in
 * `client/src/assets/prefabs` carries that entityType. The pickup prefabs are all
 * `Prefab_PickupPistol` and friends: one per authored weapon, which is exactly why
 * a data-driven loot table cannot use them.
 *
 * So `spawnOrUpdateRemoteObject` looked the entityType up, found nothing, and
 * returned null after logging `[DANGER] Dropping stale entity from snapshot:
 * pickup`. Nothing was created. The drop existed on the server and nowhere else —
 * and because `inventory_drop` consumes the item server-side BEFORE placing it, a
 * player who dropped something watched it vanish with nothing appearing.
 *
 * That is the destroy button this whole transport work exists to remove, relocated
 * from the client's hands to the network. The tests below are the ways it can come
 * back, including the one that matters most: the drop must be pickupable, or the
 * authoritative pickup path never runs at all.
 */

interface Harness {
  service: WorldObjectAuthorityService
  entities: Map<string, FakeEntity>
  synced: string[]
  prefabLookups: string[]
  droppedEvents: Array<Record<string, unknown>>
  colliders: string[]
}

/** The kernel surface the service actually calls on an entity. */
class FakeEntity {
  readonly components = new Map<string, { data: unknown }>()
  readonly position: { x: number; y: number; z: number }
  readonly rotation: { x: number; y: number; z: number }
  destroyed = false

  constructor(
    readonly id: string,
    readonly type: string,
    transform: { position?: { x: number; y: number; z: number }; rotation?: { x: number; y: number; z: number } },
  ) {
    this.position = { ...(transform.position ?? { x: 0, y: 0, z: 0 }) }
    this.rotation = { ...(transform.rotation ?? { x: 0, y: 0, z: 0 }) }
  }

  addComponent(component: { name: string; data: unknown }): void {
    this.components.set(component.name, { data: component.data })
  }

  getComponent(name: string): { data: unknown } | undefined {
    return this.components.get(name)
  }

  getPosition(): { x: number; y: number; z: number } {
    return this.position
  }

  setPosition(p: { x: number; y: number; z: number }): void {
    this.position.x = p.x
    this.position.y = p.y
    this.position.z = p.z
  }

  setRotation(r: { x: number; y: number; z: number }): void {
    this.rotation.x = r.x
    this.rotation.y = r.y
    this.rotation.z = r.z
  }

  destroy(): void {
    this.destroyed = true
  }
}

function makeHarness(): Harness {
  const entities = new Map<string, FakeEntity>()
  const synced: string[] = []
  const prefabLookups: string[] = []
  const colliders: string[] = []
  const droppedEvents: Array<Record<string, unknown>> = []
  let nextId = 1

  const service = new WorldObjectAuthorityService({
    entityManager: {
      createEntity: (type: string, transform) => {
        const entity = new FakeEntity(`local-${nextId++}`, type, transform ?? {})
        entities.set(entity.id, entity)
        return entity as never
      },
      destroyEntity: (id: never) => {
        const entity = entities.get(id as string)
        if (entity) entity.destroy()
        entities.delete(id as string)
        return true
      },
      getEntity: (id: string) => entities.get(id) as never,
    },
    entityRenderer: {
      syncEntity: (entity: { id: string }) => {
        synced.push(entity.id)
      },
      getMeshForEntity: () => undefined,
    },
    // Mirrors the real registry: nothing answers to `'pickup'`. If a future prefab
    // ever does, the drop branch must still win, which `expect(prefabLookups)`
    // below pins.
    prefabSystem: {
      createByEntityType: (entityType: string) => {
        prefabLookups.push(entityType)
        return null
      },
    },
    collisionAuthority: {
      upsertDynamicCollider: (id: string) => {
        colliders.push(id)
      },
      removeDynamicCollider: () => {},
    },
    readHalfExtents: () => ({ x: 0.175, y: 0.175, z: 0.175 }),
  })

  return { service, entities, synced, prefabLookups, droppedEvents, colliders }
}

/** Exactly the shape `buildDropWorldObject` puts on the wire. */
function serverDrop(overrides: Record<string, unknown> = {}) {
  return {
    id: 'drop-7',
    entityType: 'pickup',
    position: { x: 12, y: 0.2, z: -4 },
    rotation: { x: 0, y: 0, z: 0 },
    renderData: { meshType: 'box', color: 0xd8b048, geometry: { width: 0.35, height: 0.35, depth: 0.35 } },
    metadata: { kind: 'loot_drop', itemId: 'weapon_pistol', quantity: 2, availableAt: 0 },
    ...overrides,
  }
}

describe('WorldObjectAuthorityService — server-placed drops', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('spawns a drop instead of dropping it as a stale snapshot entity', () => {
    const { service, entities, synced, prefabLookups } = makeHarness()

    const result = service.spawnOrUpdateRemoteObject(serverDrop() as never)

    expect(result).not.toBeNull()
    expect(result!.spawned).toBe(true)
    expect(entities.size).toBe(1)
    expect(synced).toHaveLength(1)
    // Never reaches the prefab registry, which is what used to log the `[DANGER]`
    // and throw the drop away.
    expect(prefabLookups).toEqual([])
  })

  it('makes the drop pickupable, with the item the server said', () => {
    const { service, entities } = makeHarness()

    const result = service.spawnOrUpdateRemoteObject(serverDrop() as never)
    const entity = entities.get(result!.localEntityId)!

    const interactable = entity.getComponent('interactable')?.data as Record<string, unknown>
    expect(interactable).toBeDefined()
    expect(interactable.pickupable).toBe(true)
    expect(interactable.interactionType).toBe('item')
    expect(interactable.itemId).toBe('weapon_pistol')
    expect(interactable.quantity).toBe(2)

    // The render component is what `EntityRenderer.syncEntity` builds a mesh from,
    // so the drop has to carry the server's own renderData — not a default box.
    const render = entity.getComponent('render')?.data as Record<string, unknown>
    expect(render.color).toBe(0xd8b048)
  })

  it('maps the local entity to the SERVER drop id, so `dropIdFor` can address it', () => {
    const { service } = makeHarness()

    const result = service.spawnOrUpdateRemoteObject(serverDrop() as never)!

    // The whole pickup path turns on this difference: a self-mapped id means WE
    // placed it and the server has never heard of it, which routes the pickup to
    // the local grant instead of `item_pickup_intent`.
    expect(service.getAuthorityIdForLocalEntity(result.localEntityId)).toBe('drop-7')
    expect(result.localEntityId).not.toBe('drop-7')
    expect(service.isServerReplicatedEntity(result.localEntityId)).toBe(true)
    expect(service.getOwnedAuthorityId(result.localEntityId)).toBeNull()
  })

  it('does not resolve a duplicate place into a second entity', () => {
    const { service, entities } = makeHarness()

    service.spawnOrUpdateRemoteObject(serverDrop() as never)
    const second = service.spawnOrUpdateRemoteObject(serverDrop() as never)

    expect(second!.spawned).toBe(false)
    expect(entities.size).toBe(1)
  })

  it('removes the drop and its mapping on WORLD_OBJECT_REMOVE', () => {
    const { service, entities } = makeHarness()
    const result = service.spawnOrUpdateRemoteObject(serverDrop() as never)!
    // Held across the call: the destroy is what removes it from the registry, so
    // asking the registry afterwards would be asking about the deletion, not it.
    const entity = entities.get(result.localEntityId)!

    service.removeRemoteObject('drop-7')

    expect(entity.destroyed).toBe(true)
    expect(service.getLocalEntityId('drop-7')).toBeNull()
    expect(service.getAuthorityIdForLocalEntity(result.localEntityId)).toBeNull()
  })

  it('shows a drop with no item id but leaves it unpickable', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { service, entities } = makeHarness()

    const result = service.spawnOrUpdateRemoteObject(
      serverDrop({ metadata: { kind: 'loot_drop' } }) as never,
    )!
    const entity = entities.get(result.localEntityId)!

    // An empty itemId would be a pickup that SUCCEEDS and grants nothing.
    expect(entity.getComponent('interactable')).toBeUndefined()
    expect(entity.getComponent('render')).toBeDefined()
    expect(warn).toHaveBeenCalled()
  })

  it('leaves ordinary prefab world objects on the prefab path', () => {
    const { service, prefabLookups } = makeHarness()

    const result = service.spawnOrUpdateRemoteObject({
      id: 'crate-1',
      entityType: 'Prefab_CrateSupply',
      position: { x: 1, y: 0, z: 1 },
      rotation: { x: 0, y: 0, z: 0 },
      renderData: { meshType: 'box', color: 0x884422, geometry: {} },
      metadata: { colliderHalfExtents: { x: 0.5, y: 0.5, z: 0.5 } },
    } as never)

    expect(prefabLookups).toEqual(['Prefab_CrateSupply'])
    expect(result).toBeNull()
  })

  it('leaves a payload that merely claims to be a pickup to the prefab path', () => {
    const { service, prefabLookups } = makeHarness()

    // The branch is keyed on `metadata.kind`, not on the bare `entityType` string.
    service.spawnOrUpdateRemoteObject(
      serverDrop({ entityType: 'Prefab_CrateSupply', metadata: { itemId: 'weapon_pistol' } }) as never,
    )

    expect(prefabLookups).toEqual(['Prefab_CrateSupply'])
  })

  it('applies a later position update to the spawned drop', () => {
    const { service, entities } = makeHarness()
    const result = service.spawnOrUpdateRemoteObject(serverDrop() as never)!

    service.applyRemoteUpdate({
      id: 'drop-7',
      position: { x: 30, y: 1, z: 6 },
      rotation: { x: 0, y: 0, z: 0 },
    } as never)

    expect(entities.get(result.localEntityId)!.getPosition()).toEqual({ x: 30, y: 1, z: 6 })
  })
})
