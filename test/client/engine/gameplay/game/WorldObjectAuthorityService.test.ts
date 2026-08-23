import { describe, expect, it, vi } from 'vitest'
import { WorldObjectAuthorityService } from '../../../../../client/src/2-systems/gameplay/game/WorldObjectAuthorityService'

describe('WorldObjectAuthorityService', () => {
  it('falls back to generic entity creation when prefab lookup fails', () => {
    const mockEntity = {
      id: 'local-entity-1',
      type: 'GenericWorldObject',
      getPosition: vi.fn(() => ({ x: 1, y: 2, z: 3 })),
      getRotation: vi.fn(() => ({ x: 0, y: 0, z: 0 })),
      setPosition: vi.fn(),
      setRotation: vi.fn(),
      addComponent: vi.fn(),
      getComponent: vi.fn(() => undefined),
    } as any

    const entityManager = {
      createEntity: vi.fn(() => mockEntity),
      destroyEntity: vi.fn(() => true),
      getEntity: vi.fn(() => mockEntity),
    }

    const entityRenderer = {
      syncEntity: vi.fn(),
    }

    const prefabSystem = {
      createByEntityType: vi.fn(() => null),
    }

    const collisionAuthority = {
      upsertDynamicCollider: vi.fn(),
      removeDynamicCollider: vi.fn(),
    }

    const service = new WorldObjectAuthorityService({
      entityManager: entityManager as any,
      entityRenderer: entityRenderer as any,
      prefabSystem: prefabSystem as any,
      collisionAuthority: collisionAuthority as any,
      readHalfExtents: () => ({ x: 1, y: 1, z: 1 } as any),
    })

    const worldObject = {
      id: 'remote-object-1',
      entityType: 'GenericWorldObject',
      position: { x: 10, y: 0, z: -5 },
      rotation: { x: 0, y: Math.PI / 2, z: 0 },
      renderData: {
        meshType: 'box',
        color: 0xff6600,
        geometry: { width: 2, height: 2, depth: 2 },
      },
      components: {
        enemySpawnPoint: {
          spawnRadius: 5,
        },
      },
    }

    const result = service.spawnOrUpdateRemoteObject(worldObject)

    expect(result).toEqual({ localEntityId: 'local-entity-1', spawned: true })
    expect(entityManager.createEntity).toHaveBeenCalledWith('GenericWorldObject', {
      position: worldObject.position,
      rotation: worldObject.rotation,
    })
    expect(mockEntity.addComponent).toHaveBeenCalledWith({ name: 'render', data: worldObject.renderData })
    expect(mockEntity.addComponent).toHaveBeenCalledWith({ name: 'enemySpawnPoint', data: { spawnRadius: 5 } })
    expect(entityRenderer.syncEntity).toHaveBeenCalledWith(mockEntity)
    expect(service.getLocalEntityId('remote-object-1')).toBe('local-entity-1')
    expect(service.getAuthorityIdForLocalEntity('local-entity-1')).toBe('remote-object-1')
  })
})
