import { describe, expect, it, vi, beforeEach } from 'vitest'
import { buildLootChestParts, buildLootChestRenderData, LOOT_CHEST_COLOR } from '@shared/contracts'
import { WorldObjectAuthorityService } from '@engine/gameplay/game/WorldObjectAuthorityService'
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger'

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
  let prefabSeq = 1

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
    // Mirrors the real registry closely enough to catch the bug: nothing answers to
    // `'pickup'` (the server's drop entityType has no prefab), and anything named
    // `Prefab_*` does, the way `Prefab_CrateSupply` does.
    prefabSystem: {
      createByEntityType: (entityType: string, position: { x: number; y: number; z: number }) => {
        prefabLookups.push(entityType);
        if (!entityType.startsWith('Prefab_')) return null;
        const entity = new FakeEntity(`prefab-${prefabSeq++}`, entityType, { position });
        entities.set(entity.id, entity);
        return entity as never;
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

/**
 * Exactly the shape `buildDropWorldObject` puts on the wire — built from the
 * SHARED chest definition rather than restated here, so these tests can never
 * drift away from the payload the server actually sends: the server test pins
 * `buildDropWorldObject` to `buildLootChestRenderData()`, and this fixture IS
 * `buildLootChestRenderData()`.
 */
function serverDrop(overrides: Record<string, unknown> = {}) {
  return {
    id: 'drop-7',
    entityType: 'pickup',
    position: { x: 12, y: 0.2, z: -4 },
    rotation: { x: 0, y: 0, z: 0 },
    renderData: buildLootChestRenderData(),
    metadata: { kind: 'loot_drop', itemId: 'weapon_pistol', quantity: 2, availableAt: 0 },
    ...overrides,
  }
}

describe('WorldObjectAuthorityService — server-placed drops', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    // The logger is a process-wide singleton with a one-second dedup window, and
    // two of these tests warn the SAME message. Without a clean slate the second
    // warn collapses into the first and never reaches the console.warn spy.
    getEngineLogger().resetForTest()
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
    expect(render.color).toBe(LOOT_CHEST_COLOR)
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
    expect(result!.spawned).toBe(true)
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

  it('still gives a drop no collider after the server moves it', () => {
    const { service, colliders } = makeHarness()
    service.spawnOrUpdateRemoteObject(serverDrop() as never)!
    colliders.length = 0

    // The server lets a physgun drag a drop — `WorldObjectStore.claim` checks the
    // holder and the range, never `serverAuthoritative` — so "drops never move" is
    // not a guarantee this client can rely on. A move must not produce the 35 cm
    // blocker the spawn branch deliberately withholds.
    service.applyRemoteUpdate({
      id: 'drop-7',
      position: { x: 30, y: 1, z: 6 },
      rotation: { x: 0, y: 0, z: 0 },
    } as never)

    expect(colliders).toEqual([])
  })

  it('clamps a wire tessellation count that would allocate a geometry storm', () => {
    const { service, entities } = makeHarness()

    // `createWorldObjectFromRequest` copies `geometry` verbatim from any client that
    // authors a `WORLD_OBJECT_PLACE`, and `EntityRenderer` feeds `segments` straight
    // into `new THREE.SphereGeometry(radius, segments, segments)`. Unbounded, one
    // packet freezes every client in the session.
    const result = service.spawnOrUpdateRemoteObject(serverDrop({
      renderData: {
        meshType: 'sphere',
        color: 0xd8b048,
        geometry: { radius: 0.2, segments: 100000, heightSegments: 4 },
      },
    }) as never)!

    const geometry = (entities.get(result.localEntityId)!.getComponent('render')!.data as {
      geometry: Record<string, unknown>;
    }).geometry;
    expect(geometry.segments).toBe(32);
    expect(geometry.heightSegments).toBe(4);
    expect(geometry.radius).toBe(0.2);
  })

  it('drops a non-numeric tessellation count rather than guessing one', () => {
    const { service, entities } = makeHarness()

    const result = service.spawnOrUpdateRemoteObject(serverDrop({
      renderData: {
        meshType: 'sphere',
        color: 0xd8b048,
        geometry: { segments: 'lots', radialSegments: Infinity },
      },
    }) as never)!

    const geometry = (entities.get(result.localEntityId)!.getComponent('render')!.data as {
      geometry: Record<string, unknown>;
    }).geometry;
    // Absent, so `EntityRenderer`'s own default applies — not our idea of one.
    expect('segments' in geometry).toBe(false);
    expect('radialSegments' in geometry).toBe(false);
  })

  it('lifts composite parts to the top level, where EntityRenderer reads them', () => {
    const { service, entities } = makeHarness()

    const result = service.spawnOrUpdateRemoteObject(serverDrop() as never)!
    const render = entities.get(result.localEntityId)!.getComponent('render')!.data as {
      meshType: string;
      compositeParts?: unknown[];
      geometry: Record<string, unknown>;
    };

    // THE convention seam, and the reason this fix is more than a data swap.
    // The wire nests the parts in `geometry` (`buildLootChestRenderData`,
    // `RenderDataPreview`); `createCompositeObject` reads
    // `data.compositeParts` at the TOP. Without the lift the renderer gets
    // `buildCompositeObject(undefined)` — the grey 1×1 fallback cube, which is
    // worse than the plain box this path used to render. Mutation-checked:
    // delete the lift and this fails while every other test stays green.
    expect(render.meshType).toBe('composite');
    expect(render.compositeParts).toEqual(buildLootChestParts());
    // Kept in `geometry` as well: that is where the wire put it and where the
    // preview path looks, so the hoist must not take it away from them.
    expect(render.geometry.compositeParts).toEqual(buildLootChestParts());
  })

  it('downgrades a composite with no usable parts to a box on the server bounds', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { service, entities } = makeHarness()

    const result = service.spawnOrUpdateRemoteObject(serverDrop({
      renderData: {
        meshType: 'composite',
        color: LOOT_CHEST_COLOR,
        geometry: { width: 0.76, height: 0.58, depth: 0.59, compositeParts: 'not-an-array' },
      },
    }) as never)!
    const render = entities.get(result.localEntityId)!.getComponent('render')!.data as {
      meshType: string;
      compositeParts?: unknown[];
      geometry: Record<string, unknown>;
    };

    // `buildCompositeObject(undefined)` would be the grey cube; a box on the
    // server's own bounds is chest-sized and chest-coloured instead. And the
    // refusal is said out loud — a payload this wrong must stay observable.
    expect(render.meshType).toBe('box');
    expect(render.compositeParts).toBeUndefined();
    expect(render.geometry.width).toBe(0.76);
    // The logger owns the console sink now: the structured payload arrives as
    // the final console.warn argument (the sink prepends `%c` styling args), and
    // `resetForTest()` in beforeEach keeps this warn from collapsing into
    // another test's identical message.
    const call = warn.mock.calls.find((c) =>
      String(c[0]).includes('Composite drop has no usable parts; rendering a box instead'),
    )
    expect(call).toBeDefined()
    expect(call![call!.length - 1]).toEqual({ received: 'string' })
  })

  it('rejects malformed composite parts and keeps the valid ones', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { service, entities } = makeHarness()

    const result = service.spawnOrUpdateRemoteObject(serverDrop({
      renderData: {
        meshType: 'composite',
        color: LOOT_CHEST_COLOR,
        geometry: {
          compositeParts: [
            { type: 'box', color: '#5c3f22', scale: [0.7, 0.44, 0.52], position: [0, 0.22, 0] },
            { type: 'monkey', color: '#ffffff', scale: [1, 1, 1], position: [0, 0, 0] },
            { type: 'box', color: 0xffffff, scale: [1, 1, 1], position: [0, 0, 0] },
            { type: 'box', color: '#fff', scale: [Number.NaN], position: null },
            'garbage',
          ],
        },
      },
    }) as never)!
    const render = entities.get(result.localEntityId)!.getComponent('render')!.data as {
      meshType: string;
      compositeParts?: Array<{ position: readonly [number, number, number] }>;
    };

    // Four different ways to be wrong — unknown type, non-string colour,
    // malformed vector, not an object at all — and each costs only ITS OWN
    // part. A NaN reaching `mesh.position.set` would poison the matrix with
    // no error anywhere, which is why the residual is "throw this entry away"
    // and never a coerced triple.
    expect(render.meshType).toBe('composite');
    expect(render.compositeParts).toHaveLength(1);
    expect(render.compositeParts![0].position).toEqual([0, 0.22, 0]);
    const call = warn.mock.calls.find((c) =>
      String(c[0]).includes('Dropped unusable remote composite parts'),
    )
    expect(call).toBeDefined()
    expect(call![call!.length - 1]).toEqual({ rejected: 4, overCap: 0, kept: 1 })
  })

  it('caps the part count so one packet cannot allocate a mesh storm', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { service, entities } = makeHarness()

    // `createWorldObjectFromRequest` copies `geometry` verbatim from whichever
    // client authored the place, and every part below would become a Mesh with
    // its own geometry and material — on every client in the session, from one
    // packet. Same threat model as the tessellation clamp above it.
    const result = service.spawnOrUpdateRemoteObject(serverDrop({
      renderData: {
        meshType: 'composite',
        color: LOOT_CHEST_COLOR,
        geometry: {
          compositeParts: Array.from({ length: 500 }, (_, i) => ({
            type: 'box',
            color: '#5c3f22',
            scale: [0.1, 0.1, 0.1],
            position: [i * 0.1, 0, 0],
          })),
        },
      },
    }) as never)!
    const render = entities.get(result.localEntityId)!.getComponent('render')!.data as {
      compositeParts?: unknown[];
    };

    expect(render.compositeParts!.length).toBeLessThanOrEqual(24);
    expect(render.compositeParts!.length).toBeGreaterThan(0);
    const call = warn.mock.calls.find((c) =>
      String(c[0]).includes('Dropped unusable remote composite parts'),
    )
    expect(call).toBeDefined()
    expect(call![call!.length - 1]).toEqual({ rejected: 0, overCap: 476, kept: 24 })
  })

  it('caps a quantity that would become a per-unit allocation loop', () => {
    const { service, entities } = makeHarness()

    const result = service.spawnOrUpdateRemoteObject(serverDrop({
      metadata: { kind: 'loot_drop', itemId: 'weapon_pistol', quantity: 1e9 },
    }) as never)!

    const interactable = entities.get(result.localEntityId)!.getComponent('interactable')!.data as {
      quantity: number;
    };
    // `GASBridge.onPickup` runs one createInstance + addToBackpack per unit with no
    // capacity break, so this number is a number of allocations.
    expect(interactable.quantity).toBeLessThanOrEqual(999);
  })

  it('forgets a drop when it is removed, so a reused id inherits no stale rule', () => {
    const { service, colliders } = makeHarness()
    service.spawnOrUpdateRemoteObject(serverDrop() as never)!
    service.removeRemoteObject('drop-7')
    colliders.length = 0

    // The same authority id, now a prefab prop. If the drop bookkeeping leaked, this
    // prop would silently lose its collider — which is the same freeze bug wearing
    // the opposite mask.
    service.spawnOrUpdateRemoteObject({
      id: 'drop-7',
      entityType: 'Prefab_CrateSupply',
      position: { x: 1, y: 0, z: 1 },
      rotation: { x: 0, y: 0, z: 0 },
      renderData: { meshType: 'box', color: 0x884422, geometry: {} },
    } as never)

    expect(colliders).toContain('drop-7')
  })

  it('reports a drop to the physgun, and stops reporting it once removed', () => {
    const { service } = makeHarness()
    const result = service.spawnOrUpdateRemoteObject(serverDrop() as never)!

    // Both id forms: the physgun raycast yields a local entity id, the store's flags
    // live under the authority id.
    expect(service.isServerDropEntity(result.localEntityId)).toBe(true)
    expect(service.isServerDropEntity('drop-7')).toBe(true)

    service.removeRemoteObject('drop-7')
    expect(service.isServerDropEntity('drop-7')).toBe(false)
    expect(service.isServerDropEntity(result.localEntityId)).toBe(false)
  })

  it('does not report an ordinary replicated prop as a drop', () => {
    const { service } = makeHarness()

    // Server-placed crates are replicated too. Keying the physgun's refusal on
    // "was this replicated" would take crate handling away from the game.
    const prop = service.spawnOrUpdateRemoteObject({
      id: 'crate-9',
      entityType: 'Prefab_CrateSupply',
      position: { x: 1, y: 0, z: 1 },
      rotation: { x: 0, y: 0, z: 0 },
      renderData: { meshType: 'box', color: 0x884422, geometry: {} },
    } as never)!

    expect(service.isServerReplicatedEntity(prop.localEntityId)).toBe(true)
    expect(service.isServerDropEntity(prop.localEntityId)).toBe(false)
  })
})
