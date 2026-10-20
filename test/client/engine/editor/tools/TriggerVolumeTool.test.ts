import * as THREE from 'three'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../../../client/src/engine/core/public-api', async () => {
  const actual = await vi.importActual<any>('../../../../../client/src/engine/core/public-api')
  return actual
})

import { gameBus } from '../../../../../client/src/1-kernel/core/EventBus'
import { Entity } from '../../../../../client/src/1-kernel/core/Entity'
import { TriggerVolumeTool } from '../../../../../client/src/4-runtime/editor/tools/TriggerVolumeTool'

describe('TriggerVolumeTool compatibility export', () => {
  beforeEach(() => {
    gameBus.clear()
  })

  it('creates a paintable solid whitebox from a snapped drag', () => {
    const createdEntity = new Entity('whitebox_1', 'Whitebox')
    const endWhiteboxDrag = vi.fn(() => true)
    const finalizePlacedEntity = vi.fn()
    const entityRenderer = { syncEntity: vi.fn() }
    const pickGroundPointFromPointer = vi
      .fn()
      .mockReturnValueOnce({ entityId: 'ground', point: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 } })
      .mockReturnValueOnce({ entityId: 'ground', point: { x: 4.2, y: 0, z: 5.8 }, normal: { x: 0, y: 1, z: 0 } })
      .mockReturnValueOnce({ entityId: 'ground', point: { x: 4.2, y: 0, z: 5.8 }, normal: { x: 0, y: 1, z: 0 } })

    const tool = new TriggerVolumeTool({
      scene: new THREE.Scene(),
      toolCoordinator: {
        getActiveTool: () => 'WHITEBOX',
        beginWhiteboxDrag: vi.fn(() => true),
        endWhiteboxDrag,
      },
      placementSystem: {
        pickGroundPointFromPointer,
        finalizePlacedEntity,
        recordSpawnedEntity: vi.fn(),
        selectPlacedEntity: vi.fn(),
        syncEntityPhysics: vi.fn(),
      } as any,
      entityManager: {
        createEntity: () => createdEntity,
      },
      entityRenderer,
      defaultHeight: 3,
      minDimension: 0.5,
      gridSnap: 0.5,
    })

    const createdPayloads: any[] = []
    const offCreated = gameBus.on('EDITOR_WHITEBOX_CREATED', (payload) => createdPayloads.push(payload))

    expect(tool.handlePointerDown({ button: 0, clientX: 0, clientY: 0, preventDefault: vi.fn() } as unknown as MouseEvent)).toBe(true)
    expect(tool.handlePointerMove({ clientX: 20, clientY: 20 } as unknown as MouseEvent)).toBe(true)
    expect(tool.handlePointerUp({ button: 0, clientX: 20, clientY: 20 } as unknown as MouseEvent)).toBe(true)

    expect(createdEntity.getComponent('render')?.data).toEqual(expect.objectContaining({
      meshType: 'box',
      geometry: { width: 4, height: 3, depth: 6 },
      roughness: 0.7,
      metalness: 0.1,
    }))
    expect(createdEntity.getComponent('collider')?.data).toEqual(expect.objectContaining({
      isStatic: true,
      isTrigger: false,
    }))
    expect(createdEntity.getComponent('editorPlacement')?.data).toEqual(expect.objectContaining({
      kind: 'whitebox',
      isWhitebox: true,
      paintable: true,
    }))
    expect(entityRenderer.syncEntity).toHaveBeenCalledWith(createdEntity)
    expect(finalizePlacedEntity).toHaveBeenCalledWith(createdEntity, { entityType: 'Whitebox' })
    expect(endWhiteboxDrag).toHaveBeenCalledWith('pointer_up')
    expect(createdPayloads).toHaveLength(1)
    expect(createdPayloads[0]).toEqual(expect.objectContaining({ entityId: 'whitebox_1', size: { x: 4, y: 3, z: 6 } }))

    offCreated()
    tool.destroy()
  })
})