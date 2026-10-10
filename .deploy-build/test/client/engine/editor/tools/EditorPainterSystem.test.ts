import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'

vi.mock('@engine/1-kernel/core/public-api', async () => {
  const actual = await vi.importActual<any>('@engine/1-kernel/core/public-api')
  return actual
})

import { gameBus } from '@engine/1-kernel/core/EventBus'
import { EditorPainterSystem } from '@engine/4-runtime/editor/tools/EditorPainterSystem'
import { FOLIAGE_PAINT_TEST_PREFAB_IDS, resolveFoliagePaintTestPrefabs } from '@engine/4-runtime/editor/tools/FoliagePaintPrefabs'

describe('EditorPainterSystem', () => {
  beforeEach(() => {
    gameBus.clear()
  })

  it('paints prefabs with spacing enforcement during an active paint stroke', () => {
    const beginPaintStroke = vi.fn(() => true)
    const endPaintStroke = vi.fn(() => true)
    // Must model SUCCESS. `paintAtPointer` records lastPaintPoint/lastPaintAt only
    // after a placement came back, so a double returning undefined reads as a
    // failed paint, never records a position, and spacing never suppresses
    // anything — which places a third prefab.
    const placePrefab = vi.fn(() => ({ id: 'painted' }))
    const groundHit = (x: number) => ({
      entityId: 'ground',
      point: { x, y: 0, z: 0 },
      normal: { x: 0, y: 1, z: 0 },
    })
    // v0.3.1: pickGroundPointFromPointer is called TWICE per pointer event
    // (once for the paint indicator, once for the paint itself) — see
    // EditorPainterSystem.handlePointerDown/Move.
    const pickGroundPointFromPointer = vi
      .fn()
      .mockReturnValueOnce(groundHit(0)) // pointer-down: paint (0,0,0)
      .mockReturnValueOnce(groundHit(0)) // pointer-down: indicator
      .mockReturnValueOnce(groundHit(1)) // move 1: indicator
      .mockReturnValueOnce(groundHit(1)) // move 1: paint — within spacing 2 of (0,0,0), suppressed
      .mockReturnValueOnce(groundHit(3)) // move 2: indicator
      .mockReturnValueOnce(groundHit(3)) // move 2: paint — beyond spacing, placed

    const system = new EditorPainterSystem({
      toolCoordinator: {
        getActiveTool: () => 'PAINT',
        beginPaintStroke,
        endPaintStroke,
      },
      placementSystem: {
        pickGroundPointFromPointer,
        placePrefab,
      } as any,
      scene: new THREE.Scene(),
    })

    gameBus.emit('EDITOR_PAINTER_CONFIG_CHANGED', {
      selectedPrefabId: 'GrassPatch',
      spacing: 2,
      randomRotation: 0,
      randomScaleMin: 1,
      randomScaleMax: 1,
      timestamp: Date.now(),
    })

    let now = 1000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)

    const pointerEvent = { button: 0, preventDefault: vi.fn() } as unknown as MouseEvent

    expect(system.handlePointerDown(pointerEvent)).toBe(true)
    now = 1100
    expect(system.handlePointerMove({} as MouseEvent)).toBe(true)
    now = 1200
    expect(system.handlePointerMove({} as MouseEvent)).toBe(true)
    expect(system.handlePointerUp({ button: 0 } as MouseEvent)).toBe(true)

    expect(beginPaintStroke).toHaveBeenCalledTimes(1)
    expect(placePrefab).toHaveBeenCalledTimes(2)
    expect(placePrefab).toHaveBeenNthCalledWith(1, 'GrassPatch', expect.objectContaining({ position: { x: 0, y: 0.05, z: 0 } }))
    expect(placePrefab).toHaveBeenNthCalledWith(2, 'GrassPatch', expect.objectContaining({ position: { x: 3, y: 0.05, z: 0 } }))
    expect(endPaintStroke).toHaveBeenCalledWith('pointer_up')

    nowSpy.mockRestore()
    system.destroy()
  })

  it('exposes exactly the three built-in foliage paint test prefabs', () => {
    const entries = [
      { id: 'tree_dead' },
      { id: 'vegetation_mushroom_cluster' },
      { id: 'vegetation_grass_cluster' },
      { id: 'tree_pine' },
    ]
    expect(FOLIAGE_PAINT_TEST_PREFAB_IDS).toEqual([
      'tree_pine',
      'vegetation_grass_cluster',
      'vegetation_mushroom_cluster',
    ])
    expect(resolveFoliagePaintTestPrefabs(entries)).toEqual([
      { id: 'tree_pine' },
      { id: 'vegetation_grass_cluster' },
      { id: 'vegetation_mushroom_cluster' },
    ])
  })

  it('offsets foliage above the surface and safely handles failed placement', () => {
    const placePrefab = vi.fn(() => null)
    const system = new EditorPainterSystem({
      toolCoordinator: {
        getActiveTool: () => 'PAINT',
        beginPaintStroke: vi.fn(() => true),
        endPaintStroke: vi.fn(() => true),
      },
      placementSystem: {
        pickGroundPointFromPointer: vi.fn(() => ({
          entityId: 'editor_ground_plane',
          point: { x: 0, y: 0, z: 0 },
          normal: { x: 0, y: 1, z: 0 },
        })),
        placePrefab,
      } as any,
      scene: new THREE.Scene(),
    })
    gameBus.emit('EDITOR_PAINTER_CONFIG_CHANGED', {
      selectedPrefabId: 'tree_pine',
      spacing: 0.1,
      randomRotation: 0,
      randomScaleMin: 1,
      randomScaleMax: 1,
      timestamp: Date.now(),
    })

    const event = { button: 0, preventDefault: vi.fn() } as unknown as MouseEvent
    expect(system.handlePointerDown(event)).toBe(true)
    expect(placePrefab).toHaveBeenCalledWith('tree_pine', expect.objectContaining({
      position: { x: 0, y: 0.05, z: 0 },
      source: 'paint',
    }))
    expect(() => system.handlePointerUp({ button: 0 } as MouseEvent)).not.toThrow()
    system.destroy()
  })
})