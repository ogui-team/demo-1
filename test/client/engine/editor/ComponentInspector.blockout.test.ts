import { beforeEach, describe, expect, it, vi } from 'vitest'
import { gameBus } from '@engine/1-kernel/core/public-api'
import { Entity } from '@engine/1-kernel/core/Entity'
import { ComponentInspector } from '@engine/4-runtime/editor/ComponentInspector'

function createInspector(entity: Entity, physics: { addBody: ReturnType<typeof vi.fn>; removeBody: ReturnType<typeof vi.fn> }) {
  const inspector = new ComponentInspector({
    selectionSystem: {
      onSelect: () => () => {},
      onDeselect: () => () => {},
      getSelected: () => null,
    },
    entityManager: {
      getEntity: (entityId) => entityId === entity.id ? entity : null,
      onEntityUpdated: () => () => {},
    },
  })
  inspector.init({
    systems: { physicsSystem: physics },
    resolveSystem: (name: string) => name === 'physicsSystem' ? physics : null,
  } as any)
  return inspector
}

describe('ComponentInspector blockout updates', () => {
  beforeEach(() => gameBus.clear())

  it('rebuilds wedge geometry and a solid collider together', () => {
    const entity = new Entity('wedge-1', 'EditorObject_Primitive')
    entity.addComponent({ name: 'render', data: { type: 'render', meshType: 'box', geometry: {} } })
    const physics = { addBody: vi.fn(), removeBody: vi.fn() }
    const inspector = createInspector(entity, physics)

    gameBus.emit('EDITOR_UPDATE_COMPONENT', {
      entityId: entity.id,
      componentName: 'blockout',
      path: [],
      value: {
        form: 'wedge',
        width: 6,
        height: 2,
        depth: 3,
        collisionMode: 'solid',
        triggerType: 'CustomEvent',
        customEvent: 'trigger.custom',
        impulse: 12,
        enabled: true,
      },
      source: 'editor_inspector',
      timestamp: Date.now(),
    })

    expect(entity.getComponent('render')?.data).toMatchObject({
      meshType: 'wedge',
      geometry: { width: 6, height: 2, depth: 3 },
    })
    expect(entity.getComponent('collider')?.data).toMatchObject({
      shape: 'box',
      size: { width: 6, height: 2, depth: 3 },
      isTrigger: false,
    })
    expect(physics.addBody).toHaveBeenCalledWith(entity.id, expect.objectContaining({
      shape: 'aabb',
      halfExtents: { x: 3, y: 1, z: 1.5 },
      isTrigger: false,
    }))

    inspector.destroy()
  })

  it('adds and removes trigger components when switching collision modes', () => {
    const entity = new Entity('trigger-1', 'EditorObject_TriggerVolume')
    entity.addComponent({ name: 'render', data: { type: 'render', meshType: 'box', geometry: { width: 2, height: 3, depth: 4 } } })
    const physics = { addBody: vi.fn(), removeBody: vi.fn() }
    const inspector = createInspector(entity, physics)
    const emitMode = (collisionMode: 'trigger' | 'none') => gameBus.emit('EDITOR_UPDATE_COMPONENT', {
      entityId: entity.id,
      componentName: 'blockout',
      path: [],
      value: {
        form: 'box', width: 2, height: 3, depth: 4,
        collisionMode, triggerType: 'JumpPad', customEvent: 'trigger.custom', impulse: 9,
      },
      source: 'editor_inspector', timestamp: Date.now(),
    })

    emitMode('trigger')
    expect(entity.getComponent('triggerVolume')?.data).toMatchObject({ triggerType: 'JumpPad', impulse: 9 })
    expect(entity.getComponent('collider')?.data.isTrigger).toBe(true)

    emitMode('none')
    expect(entity.hasComponent('collider')).toBe(false)
    expect(entity.hasComponent('triggerVolume')).toBe(false)
    expect(physics.removeBody).toHaveBeenCalledWith(entity.id)

    inspector.destroy()
  })
})
