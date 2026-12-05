/**
 * Spawn point params — authoring data carried on a placement.
 *
 * THE GUARD THIS FILE IS
 * ------------------------
 * `SpawnPoint.params` used to be absent, so a spawn point could not say
 * "spawn this variant" or "chest contains X" without code. Params are now
 * stored, listed, and forwarded into entity component data; a regression
 * that drops them at any of those boundaries fails here.
 */

import { describe, expect, it, vi } from 'vitest';
import { SpawnSystem } from '@engine/gameplay/systems/spawning/SpawnSystem';

type Vector3 = { x: number; y: number; z: number };

type Entity = {
  addComponent: (component: { name: string; data: unknown }) => void;
};

const makeEntity = (position: Vector3): { getPosition: () => Vector3 } => ({
  getPosition: () => position,
});

const makePrefabSystem = () => ({
  create: vi.fn((prefabName: string, position: Vector3) => ({
    id: `entity-${prefabName}`,
    prefabName,
    position,
    addComponent: vi.fn(),
  } as unknown as Entity)),
});

const makeManager = () => ({ getEntities: () => [] as { getPosition: () => Vector3 }[] });

describe('SpawnSystem params', () => {
  it('listSpawnPoints returns the params registered on each point', () => {
    const prefabSystem = makePrefabSystem()
    const spawnSystem = new SpawnSystem(makeManager(), prefabSystem as never)

    spawnSystem.registerSpawnPoint({
      id: 'spawn-variant-a',
      position: { x: 1, y: 0, z: 1 },
      weight: 1,
      radius: 0.5,
      tags: ['variant'],
      params: { variant: 'elite', chest: 'chest_iron' },
    })

    const points = spawnSystem.listSpawnPoints()
    expect(points).toHaveLength(1)
    expect(points[0].params).toEqual({ variant: 'elite', chest: 'chest_iron' })
  })

  it('does not alias the registered params object', () => {
    const prefabSystem = makePrefabSystem()
    const spawnSystem = new SpawnSystem(makeManager(), prefabSystem as never)

    const source = { variant: 'elite' }
    spawnSystem.registerSpawnPoint({
      id: 'spawn-alias',
      position: { x: 0, y: 0, z: 0 },
      weight: 1,
      radius: 0.5,
      tags: [],
      params: source,
    })
    source.variant = 'mutated'

    expect(spawnSystem.listSpawnPoints()[0].params).toEqual({ variant: 'elite' })
  })

  it('spawnPrefab forwards params to entity component data', () => {
    const prefabSystem = makePrefabSystem()
    const spawnSystem = new SpawnSystem(makeManager(), prefabSystem as never)

    const entity = spawnSystem.spawnPrefab('hero', {
      position: { x: 5, y: 1, z: 5 },
      params: { variant: 'elite' },
    })

    expect(prefabSystem.create).toHaveBeenCalledWith('hero', { x: 5, y: 1, z: 5 })
    expect(entity.addComponent).toHaveBeenCalledWith({
      name: 'spawnParams',
      data: { params: { variant: 'elite' } },
    })
  })

  it('spawnPrefab adds no spawnParams component when params are absent', () => {
    const prefabSystem = makePrefabSystem()
    const spawnSystem = new SpawnSystem(makeManager(), prefabSystem as never)

    const entity = spawnSystem.spawnPrefab('hero', { position: { x: 5, y: 1, z: 5 } })

    const calls = (entity.addComponent as ReturnType<typeof vi.fn>).mock.calls as Array<[{ name: string; data: unknown }]>
    expect(calls.some(([component]) => component.name === 'spawnParams')).toBe(false)
  })

  it('importState round-trips params', () => {
    const prefabSystem = makePrefabSystem()
    const spawnSystem = new SpawnSystem(makeManager(), prefabSystem as never)

    spawnSystem.registerSpawnPoint({
      id: 'spawn-rt',
      position: { x: 0, y: 0, z: 0 },
      weight: 1,
      radius: 0.5,
      tags: [],
      params: { chest: 'chest_gold' },
    })

    const exported = spawnSystem.exportState()
    spawnSystem.clearSpawnPoints()
    spawnSystem.importState(exported)

    expect(spawnSystem.listSpawnPoints()[0].params).toEqual({ chest: 'chest_gold' })
  })
})
