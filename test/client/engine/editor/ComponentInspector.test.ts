import { beforeEach, describe, expect, it } from 'vitest'

import { gameBus } from '@engine/1-kernel/core/EventBus'
import { Entity } from '@engine/1-kernel/core/Entity'
import { ComponentInspector } from '@engine/4-runtime/editor/ComponentInspector'

describe('ComponentInspector', () => {
  beforeEach(() => {
    gameBus.clear()
  })

  it('publishes normalized entity data on selection and writes component updates back into ECS memory', () => {
    const entity = new Entity('entity_1', 'TestEntity')
    entity.addComponent({
      name: 'stats',
      data: {
        nested: {
          speed: 4,
        },
        values: [1, 2, 3],
      },
    })

    const selectSubscribers: Array<(entityId: string) => void> = []
    const deselectSubscribers: Array<() => void> = []
    const selectedPayloads: any[] = []
    const updatePayloads: any[] = []

    const entityUpdateListeners: Array<(entity: Entity) => void> = []

    const inspector = new ComponentInspector({
      selectionSystem: {
        onSelect(callback) {
          selectSubscribers.push(callback)
          return () => {}
        },
        onDeselect(callback) {
          deselectSubscribers.push(() => callback())
          return () => {}
        },
        getSelected() {
          return null
        },
      },
      entityManager: {
        getEntity(entityId) {
          return entityId === entity.id ? entity : null
        },
        onEntityUpdated(callback) {
          entityUpdateListeners.push(callback)
          return () => {}
        },
      },
    })

    const offSelected = gameBus.on('EDITOR_ENTITY_SELECTED', (payload) => selectedPayloads.push(payload))
    const offUpdated = gameBus.on('EDITOR_COMPONENT_UPDATED', (payload) => updatePayloads.push(payload))

    selectSubscribers[0](entity.id)

    expect(selectedPayloads).toHaveLength(1)
    expect(selectedPayloads[0]).toEqual(expect.objectContaining({ entityId: entity.id, entityType: 'TestEntity' }))
    expect(selectedPayloads[0].components[0]).toEqual(expect.objectContaining({ name: 'stats' }))

    gameBus.emit('EDITOR_UPDATE_COMPONENT', {
      entityId: entity.id,
      componentName: 'stats',
      path: 'nested.speed',
      value: 9,
      source: 'ui',
      timestamp: Date.now(),
    })

    expect(entity.getComponent('stats')?.data.nested.speed).toBe(9)
    expect(updatePayloads.at(-1)).toEqual(expect.objectContaining({ entityId: entity.id, componentName: 'stats', value: 9 }))

    // Simulate the EntityManager update tick: the real EntityManager fires
    // onEntityUpdated listeners from update()/setEntityActive (EntityManager.ts:349).
    for (const listener of entityUpdateListeners) {
      listener(entity)
    }
    expect(selectedPayloads).toHaveLength(2)

    deselectSubscribers[0]()
    offSelected()
    offUpdated()
    inspector.destroy()
  })

  it('does not republish for a transform-only tick, and does republish when a component changes', () => {
    const entity = new Entity('entity_2', 'TestEntity')
    entity.addComponent({ name: 'stats', data: { speed: 4 } })

    const selectSubscribers: Array<(entityId: string) => void> = []
    const entityUpdateListeners: Array<(entity: Entity) => void> = []
    const selectedPayloads: any[] = []

    const inspector = new ComponentInspector({
      selectionSystem: {
        onSelect(callback) {
          selectSubscribers.push(callback)
          return () => {}
        },
        onDeselect() {
          return () => {}
        },
        getSelected() {
          return null
        },
      },
      entityManager: {
        getEntity(entityId) {
          return entityId === entity.id ? entity : null
        },
        onEntityUpdated(callback) {
          entityUpdateListeners.push(callback)
          return () => {}
        },
      },
    })
    const offSelected = gameBus.on('EDITOR_ENTITY_SELECTED', (payload) => selectedPayloads.push(payload))

    selectSubscribers[0](entity.id)
    expect(selectedPayloads).toHaveLength(1)

    // THE REAL SHAPE OF THE TICK: EntityManager.update() notifies every
    // listener for every entity, every frame (EntityManager.ts:462). Nothing
    // about the authored data changed here — the object was dragged.
    const tick = (): void => {
      for (const listener of entityUpdateListeners) listener(entity)
    }
    entity.setPosition({ x: 12, y: 0, z: 0 })
    entity.setRotation({ x: 0, y: Math.PI / 3, z: 0 })
    tick()
    tick()
    tick()
    expect(selectedPayloads).toHaveLength(1)

    // A component edit is authored data, so it still has to reach the panel.
    entity.getComponent('stats')!.data.speed = 11
    tick()
    expect(selectedPayloads).toHaveLength(2)
    expect(selectedPayloads[1].components[0].data.speed).toBe(11)

    offSelected()
    inspector.destroy()
  })
})
