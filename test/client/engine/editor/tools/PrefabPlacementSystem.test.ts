// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import * as THREE from 'three'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@engine/1-kernel/core/public-api', async () => {
  const actual = await vi.importActual<any>('../../../../../client/src/engine/core/public-api')
  return {
    ...actual,
    Engine: {
      ...actual.Engine,
      getEngineScene: vi.fn(() => null),
    },
  }
})

import { gameBus } from '../../../../../client/src/1-kernel/core/EventBus'
import { Entity } from '../../../../../client/src/1-kernel/core/Entity'
import { PrefabPlacementSystem } from '../../../../../client/src/4-runtime/editor/tools/PrefabPlacementSystem'

describe('PrefabPlacementSystem', () => {
  beforeEach(() => {
    gameBus.clear()
    const engineGlobal = globalThis as unknown as { Engine?: Record<string, unknown> }
    engineGlobal.Engine = {
      ...(engineGlobal.Engine ?? {}),
      getEngineScene: vi.fn(() => null),
    }
  })

  it('places prefabs from editor spawn events and emits placement state', () => {
    const entityRenderer = { syncEntity: vi.fn() }
    const worldObjectAuthorityService = {
      sendPlacedEntity: vi.fn(() => true),
      syncAuthorityTransformForEntity: vi.fn(() => true),
    }
    const system = new PrefabPlacementSystem({
      selectionSystem: { getSelectedEntity: () => null },
      toolCoordinator: {
        getActiveTool: () => 'SELECT',
        isBusy: () => false,
        setActiveTool: vi.fn(() => true),
      },
      entityManager: {
        getEntity: () => null,
        getEntities: () => [],
        destroyEntity: () => false, createEntityFromData: vi.fn(() => null as any),
      },
      entityRenderer,
      camera: new THREE.PerspectiveCamera(),
    })

    system.setRuntimeServices({
      prefabSystem: {
        create: (prefabName, position) => {
          const entity = new Entity('placed_tree', prefabName)
          entity.setPosition({ ...position })
          return entity
        },
        getPrefab: (name) => (name === 'TreePrefab' ? { name } : null),
        findPrefabNameByEntityType: (entityType) => entityType === 'Tree' ? 'TreePrefab' : null,
      },
      worldObjectAuthorityService,
      isMultiplayerConnected: () => false,
    })

    const placedPayloads: any[] = []
    const offPlaced = gameBus.on('EDITOR_PREFAB_PLACED', (payload) => placedPayloads.push(payload))

    gameBus.emit('EDITOR_SPAWN_PREFAB', {
      prefabId: 'Tree',
      position: { x: 1, y: 2, z: 3 },
      rotation: { x: 0, y: 0.5, z: 0 },
      source: 'ui',
      timestamp: Date.now(),
    })

    expect(entityRenderer.syncEntity).toHaveBeenCalled()
    expect(worldObjectAuthorityService.sendPlacedEntity).toHaveBeenCalledWith(expect.objectContaining({ id: 'placed_tree' }), 'TreePrefab')
    expect(placedPayloads).toHaveLength(1)
    expect(placedPayloads[0]).toEqual(expect.objectContaining({ entityId: 'placed_tree', prefabId: 'TreePrefab', authority: 'local' }))

    offPlaced()
    system.destroy()
  })

  it('places exactly one prefab when the selection system is null (drag-in duplicate guard)', () => {
    // THE BUG: the runtime bootstrap constructs this system before the
    // SelectionSystem exists, so `selectionSystem` is null. `placePrefab` created
    // the entity and THEN threw in `getEditorCommandServices` on
    // `this.selectionSystem.setSelectedIds`; `ItemSpawnService.spawnAt` caught it,
    // returned null, and the caller ran its fallback and spawned a SECOND copy at
    // the same spot. A null selection must degrade, not throw.
    const entityRenderer = { syncEntity: vi.fn() }
    const created: Entity[] = []
    const system = new PrefabPlacementSystem({
      selectionSystem: null,
      toolCoordinator: {
        getActiveTool: () => 'SELECT',
        isBusy: () => false,
        setActiveTool: vi.fn(() => true),
      },
      entityManager: {
        getEntity: () => null,
        getEntities: () => [],
        destroyEntity: () => false,
        createEntityFromData: vi.fn(() => null as any),
      },
      entityRenderer,
      camera: new THREE.PerspectiveCamera(),
    })

    system.setRuntimeServices({
      prefabSystem: {
        create: (prefabName, position) => {
          const entity = new Entity('placed_tree', prefabName)
          entity.setPosition({ ...position })
          created.push(entity)
          return entity
        },
        getPrefab: (name) => (name === 'TreePrefab' ? { name } : null),
        findPrefabNameByEntityType: (entityType) => (entityType === 'Tree' ? 'TreePrefab' : null),
      },
      // undoRedoSystem is what makes `recordSpawnCommand` call
      // `getEditorCommandServices` — the line that used to throw.
      undoRedoSystem: { pushCompletedAction: vi.fn() } as any,
      worldObjectAuthorityService: {
        sendPlacedEntity: vi.fn(() => true),
        syncAuthorityTransformForEntity: vi.fn(() => true),
      },
      isMultiplayerConnected: () => false,
    })

    const entity = system.placePrefab('Tree', { position: { x: 0, y: 0, z: 0 } })
    expect(entity).not.toBeNull()
    expect(created).toHaveLength(1)

    system.destroy()
  })

  it('rejects non-upward physics hits and falls back to the y=0 placement plane', () => {
    document.body.innerHTML = '<canvas></canvas>'
    const canvas = document.querySelector('canvas')!
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600,
      toJSON: () => ({}),
    })
    const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 1000)
    camera.position.set(0, 5, 0)
    camera.lookAt(0, 0, 0)
    // `lookAt` writes the quaternion AFTER its own matrix update, so matrixWorld
    // is still identity. `Raycaster.setFromCamera` reads matrixWorld, and an
    // identity-world ray starts inside the y=0 plane and never intersects it —
    // which reads as "no ground". The render loop keeps this fresh in production.
    camera.updateMatrixWorld(true)
    const system = new PrefabPlacementSystem({
      selectionSystem: { getSelectedEntity: () => null },
      toolCoordinator: { getActiveTool: () => 'SELECT', isBusy: () => false, setActiveTool: vi.fn(() => true) },
      entityManager: { getEntity: () => null, getEntities: () => [], destroyEntity: () => false, createEntityFromData: vi.fn(() => null as any) },
      entityRenderer: { syncEntity: vi.fn() },
      camera,
    })
    system.setRuntimeServices({
      physicsSystem: {
        raycastFirst: vi.fn(() => ({ entityId: 'wall', point: { x: 0, y: 4, z: 0 }, normal: { x: 0, y: -1, z: 0 } })),
      },
    })

    const hit = system.pickGroundPointFromScreen(400, 300)
    // The last-resort plane is y=0 EXACTLY, matching this test's own name. The
    // 0.05 m lift above the surface is the caller's job — `handleDrop`'s no-hit
    // branch and `EditorPainterSystem.offsetAboveSurface(..., 0.05)` — so baking
    // it in here would double-offset every painted prefab.
    expect(hit).toEqual(expect.objectContaining({ entityId: 'editor_ground_plane', point: expect.objectContaining({ y: 0 }), normal: { x: 0, y: 1, z: 0 } }))

    system.destroy()
    canvas.remove()
  })

  it('grounds a newly placed prefab by its mesh bounding-box minimum', () => {
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 2, 1),
      new THREE.MeshBasicMaterial(),
    )
    const entity = new Entity('placed_tree', 'TreePrefab')
    const system = new PrefabPlacementSystem({
      selectionSystem: { getSelectedEntity: () => null },
      toolCoordinator: { getActiveTool: () => 'SELECT', isBusy: () => false, setActiveTool: vi.fn(() => true) },
      entityManager: { getEntity: () => entity, getEntities: () => [entity], destroyEntity: () => false, createEntityFromData: vi.fn(() => null as any) },
      entityRenderer: { syncEntity: vi.fn(), getMeshForEntity: () => mesh },
      camera: new THREE.PerspectiveCamera(),
    })
    system.setRuntimeServices({
      prefabSystem: {
        create: () => entity,
        getPrefab: (name: string) => name === 'TreePrefab' ? { name } : null,
        findPrefabNameByEntityType: () => null,
        listPrefabs: () => ['TreePrefab'],
      },
    })

    system.placePrefab('TreePrefab', { position: { x: 2, y: 3, z: -1 } })

    expect(entity.getPosition()).toEqual({ x: 2, y: 4, z: -1 })
    system.destroy()
    mesh.geometry.dispose()
    ;(mesh.material as THREE.Material).dispose()
  })

  it('returns null instead of aborting a paint stroke when prefab creation throws', () => {
    const system = new PrefabPlacementSystem({
      selectionSystem: { getSelectedEntity: () => null },
      toolCoordinator: {
        getActiveTool: () => 'PAINT',
        isBusy: () => false,
        setActiveTool: vi.fn(() => true),
      },
      entityManager: {
        getEntity: () => null,
        getEntities: () => [],
        destroyEntity: () => false, createEntityFromData: vi.fn(() => null as any),
      },
      entityRenderer: { syncEntity: vi.fn() },
      camera: new THREE.PerspectiveCamera(),
    })
    system.setRuntimeServices({
      prefabSystem: {
        create: vi.fn(() => { throw new Error('broken prefab asset') }),
        getPrefab: vi.fn((name: string) => ({ name })),
        findPrefabNameByEntityType: (entityType: string) => entityType === 'tree_pine' ? 'tree_pine' : null,
        listPrefabs: () => ['tree_pine'],
      },
    })

    expect(system.placePrefab('tree_pine', { position: { x: 1, y: 0, z: 2 }, source: 'paint' })).toBeNull()
    system.destroy()
  })

  it('snaps arbitrary entities to the floor by entity id instead of relying on the current selection', () => {
    const entity = new Entity('crate_1', 'Crate')
    entity.setPosition({ x: 5, y: 10, z: -2 })

    const entityRenderer = { syncEntity: vi.fn() }
    const worldObjectAuthorityService = {
      sendPlacedEntity: vi.fn(() => true),
      syncAuthorityTransformForEntity: vi.fn(() => true),
    }
    const system = new PrefabPlacementSystem({
      selectionSystem: { getSelectedEntity: () => null },
      toolCoordinator: {
        getActiveTool: () => 'SELECT',
        isBusy: () => false,
        setActiveTool: vi.fn(() => true),
      },
      entityManager: {
        getEntity: (entityId: string) => entityId === entity.id ? entity : null,
        getEntities: () => [entity],
        destroyEntity: () => false, createEntityFromData: vi.fn(() => null as any),
      },
      entityRenderer,
      camera: new THREE.PerspectiveCamera(),
    })

    system.setRuntimeServices({
      physicsSystem: {
        raycastFirst: () => ({
          entityId: 'ground',
          point: { x: 5, y: 1, z: -2 },
          normal: { x: 0, y: 1, z: 0 },
        }),
      },
      worldObjectAuthorityService,
    })

    expect(system.snapEntityToFloor(entity.id, 100, 0.1)).toBe(true)
    expect(entity.getPosition()).toEqual({ x: 5, y: 1.1, z: -2 })
    expect(entityRenderer.syncEntity).toHaveBeenCalledWith(entity)
    expect(worldObjectAuthorityService.syncAuthorityTransformForEntity).toHaveBeenCalledWith(entity.id)

    system.destroy()
  })

  it('snaps to the surface at the AIM height, not the highest stacked surface (editor ground vs arena top)', () => {
    // Live-probed stack: editor ground at y=0 under a transparent arena box
    // whose top is y=270. The cast starts ~1024m up, so nearest-hit snapped
    // every placement to 270 ("placed, then gone" out of the editor frustum).
    const entity = new Entity('door_1', 'Prefab_Cc0QArchDoor')
    entity.setPosition({ x: 0, y: 0.5, z: 0 })

    const entityRenderer = { syncEntity: vi.fn() }
    const system = new PrefabPlacementSystem({
      selectionSystem: { getSelectedEntity: () => null },
      toolCoordinator: {
        getActiveTool: () => 'SELECT',
        isBusy: () => false,
        setActiveTool: vi.fn(() => true),
      },
      entityManager: {
        getEntity: (entityId: string) => entityId === entity.id ? entity : null,
        getEntities: () => [entity],
        destroyEntity: () => false, createEntityFromData: vi.fn(() => null as any),
      },
      entityRenderer,
      camera: new THREE.PerspectiveCamera(),
    })

    system.setRuntimeServices({
      physicsSystem: {
        raycastFirst: (_origin: unknown, _dir: unknown, cfg: { ignore?: string[] }) => {
          if (!cfg?.ignore?.includes('arena_box')) {
            return { entityId: 'arena_box', point: { x: 0, y: 270, z: 0 }, normal: { x: 0, y: 1, z: 0 } }
          }
          return { entityId: 'editor_ground', point: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 } }
        },
      },
    })

    expect(system.snapEntityToFloor(entity.id)).toBe(true)
    expect(entity.getPosition().y).toBeCloseTo(0.05)
    system.destroy()
  })
})
