import { describe, expect, it, vi, beforeEach } from 'vitest'
import { WorldObjectAuthorityService } from '@engine/gameplay/game/WorldObjectAuthorityService'

/**
 * A server-driven actor with no client prefab must still materialise.
 *
 * THE BUG THIS LOCKS
 * ------------------
 * The Phase 2 frontier mob replicates as a world object with
 * `entityType: 'prop'` (`server/src/actor/FrontierServerMob.ts`), but no prefab
 * in `client/src/assets/prefabs` registers that entityType — all of them are
 * `Prefab_*`, and `'prop'` only ever appears as a tag. So the PLACE fell into
 * `dropped_remote_stale_prefab`, no mapping was installed, and every per-tick
 * UPDATE landed in `applyRemoteUpdate`'s "Remote update dropped; no mapping
 * for authorityId" warning: a server-live, client-invisible mob spamming the
 * console at tick rate.
 *
 * The fix is a renderData fallback: the mob carries complete renderData (box +
 * colour + bounds), so the service builds a generic entity from it instead of
 * dropping the place — and later updates apply to the installed mapping.
 */

// Exactly the shape the server puts on the wire for its mob: the profile in
// `FrontierServerMob.ts` mints `frontier_mob_<sessionId>_<n>` with
// `entityType: 'prop'` and box renderData. No prefab answers to `'prop'`.
function serverMob(overrides: Record<string, unknown> = {}) {
  return {
    id: 'frontier_mob_lobby_1_1',
    entityType: 'prop',
    position: { x: 24, y: 2.9, z: -10 },
    rotation: { x: 0, y: 0, z: 0 },
    renderData: { meshType: 'box', color: 0x8b3a3a, geometry: { width: 1, height: 1.8, depth: 1 } },
    ...overrides,
  }
}

interface Harness {
  service: WorldObjectAuthorityService
  entities: Map<string, FakeEntity>
  synced: string[]
  prefabLookups: string[]
  colliders: string[]
}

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
    // Mirrors the real registry: nothing answers to `'prop'`, anything named
    // `Prefab_*` does. The finder is present, the way the production bootstrap
    // wires it — so a miss must reach the fallback WITHOUT touching
    // `createByEntityType` (and its stale-entity log).
    prefabSystem: {
      findPrefabNameByEntityType: (entityType: string) => (entityType.startsWith('Prefab_') ? entityType : null),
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
    readHalfExtents: () => ({ x: 0.5, y: 0.9, z: 0.5 }),
  })

  return { service, entities, synced, prefabLookups, colliders }
}

describe('WorldObjectAuthorityService — prefab-less server actors', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('spawns the mob from renderData instead of dropping it as stale', () => {
    const { service, entities, synced, prefabLookups } = makeHarness()

    const result = service.spawnOrUpdateRemoteObject(serverMob() as never)

    expect(result).not.toBeNull()
    expect(result!.spawned).toBe(true)
    expect(entities.size).toBe(1)
    expect(synced).toHaveLength(1)
    // The miss never reaches `createByEntityType`, so its `[DANGER] Dropping
    // stale entity` log stays silent for a place nothing drops.
    expect(prefabLookups).toEqual([])
    // The mapping is what later UPDATEs resolve against — its absence was the
    // whole warning.
    expect(service.getLocalEntityId('frontier_mob_lobby_1_1')).toBe(result!.localEntityId)
  })

  it('renders the server box, not a default', () => {
    const { service, entities } = makeHarness()

    const result = service.spawnOrUpdateRemoteObject(serverMob() as never)!
    const render = entities.get(result.localEntityId)!.getComponent('render')!.data as {
      meshType: string
      color: number
      geometry: Record<string, unknown>
    }

    expect(render.meshType).toBe('box')
    expect(render.color).toBe(0x8b3a3a)
    expect(render.geometry.height).toBe(1.8)
  })

  it('applies the per-tick update that used to warn', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { service, entities } = makeHarness()
    const result = service.spawnOrUpdateRemoteObject(serverMob() as never)!

    const applied = service.applyRemoteUpdate({
      id: 'frontier_mob_lobby_1_1',
      position: { x: 25, y: 2.9, z: -9 },
      rotation: { x: 0, y: 0, z: 0 },
    } as never)

    expect(applied).toBe(true)
    expect(entities.get(result.localEntityId)!.getPosition()).toEqual({ x: 25, y: 2.9, z: -9 })
    expect(warn).not.toHaveBeenCalledWith(
      '[WorldObjectAuthorityService] Remote update dropped; no mapping for authorityId',
      expect.anything(),
    )
  })

  it('recovers a server mob when its first received packet is an UPDATE', () => {
    const { service, entities, synced, colliders } = makeHarness()
    const update = serverMob({
      position: { x: 25, y: 2.9, z: -9 },
    })

    expect(service.applyRemoteUpdate(update as never)).toBe(true)
    const localId = service.getLocalEntityId('frontier_mob_lobby_1_1')
    expect(localId).not.toBeNull()
    expect(entities.get(localId!)?.getPosition()).toEqual(update.position)
    expect(synced).toHaveLength(1)
    expect(colliders).toContain('frontier_mob_lobby_1_1')
  })

  it('keeps the movement collider a server-driven mob needs', () => {
    const { service, colliders } = makeHarness()

    service.spawnOrUpdateRemoteObject(serverMob() as never)

    // Drops deliberately get none; a mob the server blocks on must block here
    // too, or the player walks through it until the first update re-adds one.
    expect(colliders).toContain('frontier_mob_lobby_1_1')
  })

  it('still drops a legacy grunt instead of rendering it', () => {
    const { service, entities } = makeHarness()

    const result = service.spawnOrUpdateRemoteObject(
      serverMob({ id: 'npc_enemy_grunt_3', entityType: 'prefab_enemygrunt' }) as never,
    )

    // No `Prefab_` prefix, so the finder misses and the fallback is asked — and
    // the fallback must refuse what the grunt filter owns, even with usable
    // renderData on the payload.
    expect(result).toBeNull()
    expect(entities.size).toBe(0)
    expect(service.getLocalEntityId('npc_enemy_grunt_3')).toBeNull()
  })

  it('drops an unrenderable payload instead of guessing a mesh', () => {
    const { service, entities } = makeHarness()

    const result = service.spawnOrUpdateRemoteObject(
      serverMob({ renderData: { meshType: 'monkey', color: 0xffffff, geometry: {} } }) as never,
    )

    expect(result).toBeNull()
    expect(entities.size).toBe(0)
  })

  it('drops a non-finite colour instead of poisoning the material', () => {
    const { service, entities } = makeHarness()

    const result = service.spawnOrUpdateRemoteObject(
      serverMob({ renderData: { meshType: 'box', color: Number.NaN, geometry: {} } }) as never,
    )

    expect(result).toBeNull()
    expect(entities.size).toBe(0)
  })

  it('leaves ordinary prefab objects on the prefab path', () => {
    const { service, prefabLookups } = makeHarness()

    const result = service.spawnOrUpdateRemoteObject({
      id: 'crate-1',
      entityType: 'Prefab_CrateSupply',
      position: { x: 1, y: 0, z: 1 },
      rotation: { x: 0, y: 0, z: 0 },
      renderData: { meshType: 'box', color: 0x884422, geometry: {} },
    } as never)

    expect(prefabLookups).toEqual(['Prefab_CrateSupply'])
    expect(result!.spawned).toBe(true)
  })

  it('removes the actor and its mapping on WORLD_OBJECT_REMOVE', () => {
    const { service, entities } = makeHarness()
    const result = service.spawnOrUpdateRemoteObject(serverMob() as never)!
    const entity = entities.get(result.localEntityId)!

    service.removeRemoteObject('frontier_mob_lobby_1_1')

    expect(entity.destroyed).toBe(true)
    expect(service.getLocalEntityId('frontier_mob_lobby_1_1')).toBeNull()
  })
})
