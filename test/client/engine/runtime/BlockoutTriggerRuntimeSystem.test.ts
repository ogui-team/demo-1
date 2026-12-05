import { beforeEach, describe, expect, it, vi } from 'vitest'
import { gameBus } from '@engine/1-kernel/core/public-api'
import { Entity } from '@engine/1-kernel/core/Entity'
import { BlockoutTriggerRuntimeSystem } from '@engine/2-systems/gameplay/systems/world/BlockoutTriggerRuntimeSystem'

function createPhysics() {
  let triggerCallback: ((collision: { entityA: string; entityB: string; info: object }) => void) | null = null
  let exitCallback: ((collision: { entityA: string; entityB: string; info: object }) => void) | null = null
  return {
    addBody: vi.fn(),
    removeBody: vi.fn(),
    onTriggerEnter: vi.fn((callback: typeof triggerCallback) => {
      triggerCallback = callback
      return () => { triggerCallback = null }
    }),
    onTriggerExit: vi.fn((callback: typeof exitCallback) => {
      exitCallback = callback
      return () => { exitCallback = null }
    }),
    getVelocity: vi.fn(() => ({ x: 0, y: 1, z: 0 })),
    addVelocity: vi.fn(),
    fire(a: string, b: string) {
      triggerCallback?.({ entityA: a, entityB: b, info: {} })
    },
    fireExit(a: string, b: string) {
      exitCallback?.({ entityA: a, entityB: b, info: {} })
    },
  }
}

function createEntityManager(entities: Entity[]) {
  const created: Array<(entity: Entity) => void> = []
  const updated: Array<(entity: Entity) => void> = []
  const destroyed: Array<(entity: Entity) => void> = []
  return {
    getEntity: (id: string) => entities.find((entity) => entity.id === id),
    getEntities: () => entities,
    onEntityCreated: (callback: (entity: Entity) => void) => { created.push(callback); return () => {} },
    onEntityUpdated: (callback: (entity: Entity) => void) => { updated.push(callback); return () => {} },
    onEntityDestroyed: (callback: (entity: Entity) => void) => { destroyed.push(callback); return () => {} },
    created,
    updated,
    destroyed,
  }
}

describe('BlockoutTriggerRuntimeSystem', () => {
  beforeEach(() => gameBus.clear())

  it('stores checkpoints and applies jump-pad impulse', () => {
    const player = new Entity('player-1', 'LocalPlayer')
    const checkpoint = new Entity('checkpoint-1', 'EditorObject_TriggerVolume')
    checkpoint.addComponent({ name: 'triggerVolume', data: { type: 'triggerVolume', size: { x: 2, y: 2, z: 2 }, enabled: true, triggerType: 'Checkpoint' } })
    const jumpPad = new Entity('jump-1', 'EditorObject_TriggerVolume')
    jumpPad.addComponent({ name: 'triggerVolume', data: { type: 'triggerVolume', size: { x: 2, y: 1, z: 2 }, enabled: true, triggerType: 'JumpPad', impulse: 15 } })
    const entities = [player, checkpoint, jumpPad]
    const physics = createPhysics()
    const state = { set: vi.fn() }
    const health = { applyDamage: vi.fn(() => 1000) }
    const system = new BlockoutTriggerRuntimeSystem(physics as any, health as any, state)
    system.init({ entityManager: createEntityManager(entities) } as any)

    const event = vi.fn()
    const off = gameBus.on('BLOCKOUT_TRIGGER_ENTERED', event)
    physics.fire(player.id, checkpoint.id)
    expect(state.set).toHaveBeenCalledWith(`blockout.checkpoints.${player.id}`, expect.any(Object))
    expect(event).toHaveBeenCalledWith(expect.objectContaining({ triggerType: 'Checkpoint', entityId: player.id }))

    physics.fire(player.id, jumpPad.id)
    expect(physics.addVelocity).toHaveBeenCalledWith(player.id, { x: 0, y: 15, z: 0 })

    off()
    system.destroy()
  })

  it('kills an entering player and emits custom event names', () => {
    const player = new Entity('player-2', 'LocalPlayer')
    const kill = new Entity('kill-1', 'EditorObject_TriggerVolume')
    kill.addComponent({ name: 'triggerVolume', data: { type: 'triggerVolume', size: { x: 2, y: 2, z: 2 }, enabled: true, triggerType: 'KillZone' } })
    const custom = new Entity('custom-1', 'EditorObject_TriggerVolume')
    custom.addComponent({ name: 'triggerVolume', data: { type: 'triggerVolume', size: { x: 2, y: 2, z: 2 }, enabled: true, triggerType: 'CustomEvent', customEvent: 'level.secret' } })
    const physics = createPhysics()
    const health = { applyDamage: vi.fn(() => 1000) }
    const system = new BlockoutTriggerRuntimeSystem(physics as any, health as any, { set: vi.fn() })
    system.init({ entityManager: createEntityManager([player, kill, custom]) } as any)

    physics.fire(player.id, kill.id)
    expect(health.applyDamage).toHaveBeenCalledWith(player.id, expect.objectContaining({ sourceId: kill.id }))

    const customEvents: unknown[] = []
    const emit = gameBus.emit as unknown as (name: string, payload: unknown) => void
    const originalEmit = gameBus.emit as unknown as (name: string, payload: unknown) => void
    ;(gameBus as any).emit = (name: string, payload: unknown) => {
      if (name === 'level.secret') customEvents.push(payload)
      return originalEmit.call(gameBus, name, payload)
    }
    physics.fire(player.id, custom.id)
    ;(gameBus as any).emit = originalEmit
    expect(customEvents).toHaveLength(1)

    system.destroy()
  })

  it('dispatches trigger.exit to scripts when the actor leaves', () => {
    const player = new Entity('player-3', 'LocalPlayer')
    const door = new Entity('door-1', 'EditorObject_TriggerVolume')
    door.addComponent({ name: 'triggerVolume', data: { type: 'triggerVolume', size: { x: 2, y: 2, z: 2 }, enabled: true, triggerType: 'CustomEvent' } })
    const physics = createPhysics()
    const dispatch = vi.fn()
    const system = new BlockoutTriggerRuntimeSystem(physics as any, { applyDamage: vi.fn() } as any, { set: vi.fn() })
    system.init({ entityManager: createEntityManager([player, door]), systems: { scriptingSystem: { dispatch } } } as any)

    physics.fireExit(player.id, door.id)
    expect(dispatch).toHaveBeenCalledWith(door.id, 'trigger.exit', expect.objectContaining({ entityId: player.id }))

    system.destroy()
  })
})
