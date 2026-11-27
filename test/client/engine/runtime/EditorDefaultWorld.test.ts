import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import {
  createEditorGroundGroup,
  editorTerrainHeight,
} from '@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorLevelBuilders'
import { WorldBuildService } from '@engine/4-runtime/runtime/WorldBuildService'

/**
 * The default world is the surface a designer builds on. Two independent
 * promises are pinned here, and they failed separately in playtest:
 *
 *  1. the middle of the map is EXACTLY flat, with a mountain ring around it, and
 *  2. entering play no longer loses that surface, because the editor's ground is
 *     a mesh rather than an entity and the play rebuild only restores entities.
 */

const FLAT_RADIUS = 110
const MAP_HALF_EXTENT = 250

describe('default world terrain', () => {
  it('is exactly flat everywhere inside the working radius', () => {
    // Exact zero, not "close to zero": the spawn marker, the sample crate and
    // every walkable assumption in the editor sit on y = 0, and a designer
    // placing a row of objects must be able to trust that.
    for (const radius of [0, 12, 55, FLAT_RADIUS - 0.001]) {
      for (let step = 0; step < 16; step += 1) {
        const angle = (step / 16) * Math.PI * 2
        expect(editorTerrainHeight(Math.cos(angle) * radius, Math.sin(angle) * radius)).toBe(0)
      }
    }
    // And the boundary itself is not the start of a ramp: sampling ON the flat
    // radius lands on the plateau, up to the last bit of `hypot` rounding.
    expect(editorTerrainHeight(FLAT_RADIUS, 0)).toBe(0)
    expect(editorTerrainHeight(0, -FLAT_RADIUS)).toBe(0)
  })

  it('rings the flat middle with mountains on every bearing', () => {
    const heights: number[] = []
    for (let step = 0; step < 24; step += 1) {
      const angle = (step / 24) * Math.PI * 2
      heights.push(editorTerrainHeight(Math.cos(angle) * (MAP_HALF_EXTENT - 5), Math.sin(angle) * (MAP_HALF_EXTENT - 5)))
    }

    // Every bearing rises, so the map has a horizon in every direction and no
    // view over a cliff edge.
    expect(Math.min(...heights)).toBeGreaterThan(8)
    // And the ring is not one extruded wall: the peak-to-pass spread is what
    // makes it read as mountains rather than as the rim of a bowl.
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(10)
  })

  it('leaves the surface clear of scenery', () => {
    const group = createEditorGroundGroup()
    const meshes: THREE.Mesh[] = []
    group.traverse((object) => {
      if ((object as THREE.Mesh).isMesh) meshes.push(object as THREE.Mesh)
    })

    // ONE mesh. The reference rocks and trees that used to be welded into this
    // function were removed on request: they were raycast targets, and the
    // terrain itself is a better one because it is where the object will land.
    expect(meshes).toHaveLength(1)

    const ground = meshes[0]
    // The name is load bearing: TexturePaintTool and InspectorPanel resolve the
    // paintable surface by `surfaceId: 'static_level_ground'`.
    expect(ground.name).toBe('static_level_ground')
    expect(ground.userData.isStaticLevelGround).toBe(true)
    // The Scene Hierarchy groups a level's meshes by `userData.staticLevelCategory`.
    // Without this tag the empty editor's ground was the one level mesh that
    // never appeared as a "Ground" row (the forest ground sets it; this did not).
    expect(ground.userData.staticLevelCategory).toBe('Ground')

    const geometry = ground.geometry as THREE.PlaneGeometry
    expect(geometry.parameters.width).toBe(MAP_HALF_EXTENT * 2)
    expect(geometry.parameters.height).toBe(MAP_HALF_EXTENT * 2)
  })
})

const worldEntity = {
  id: 'prefab_1',
  type: 'EditorObject_Cube',
  active: true,
  transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
  components: { editorPlacement: { serialize: true } },
}

function buildService(options: {
  scene: THREE.Object3D
  createDefaultGround?: (() => THREE.Object3D | null) | null
}) {
  return new WorldBuildService({
    sceneSerializationSystem: {
      serializeScene: vi.fn(() => ({
        version: 'editor-scene-v1',
        savedAt: 1,
        entityCount: 1,
        entities: [{ sourceEntityId: 'prefab_1', kind: 'entity', entityType: 'EditorObject_Cube', authority: 'local', transform: worldEntity.transform, components: {} }],
      })),
      deserializeScene: vi.fn(() => ({ cleared: 0, recreated: 1 })),
    } as never,
    saveLoadManager: {
      serializeWorld: vi.fn(() => ({
        version: '2.0',
        entities: [worldEntity],
        hierarchy: {},
        settings: {},
        engineState: {},
        systemData: {},
      })),
      deserializeWorld: vi.fn(() => ({ entitiesCreated: 1, settingsApplied: 0 })),
    } as never,
    sceneGraph: { getAllNodes: vi.fn(() => new Map()), unregisterEntity: vi.fn(), getWorldTransform: vi.fn(), setWorldPosition: vi.fn() } as never,
    entityManager: { getEntities: vi.fn(() => []), getEntity: vi.fn(() => undefined) } as never,
    entityRenderer: null,
    snapshotSceneRoot: () => null,
    setSceneRoot: vi.fn(),
    getScene: () => options.scene,
    createDefaultGround: options.createDefaultGround ?? null,
  })
}

function groundsIn(root: THREE.Object3D): THREE.Object3D[] {
  const found: THREE.Object3D[] = []
  root.traverse((object) => {
    if (object.userData?.isStaticLevelGround === true) found.push(object)
  })
  return found
}

function meshGroundScene(): { scene: THREE.Group; ground: THREE.Group } {
  const scene = new THREE.Group()
  const ground = createEditorGroundGroup()
  scene.add(ground)
  return { scene, ground }
}

describe('the surface the authored world stands on survives play mode', () => {
  it('puts the authored mesh ground back when the scene rebuild lost it', async () => {
    const { scene, ground } = meshGroundScene()
    const createDefaultGround = vi.fn(() => createEditorGroundGroup())
    const service = buildService({ scene, createDefaultGround })

    const built = await service.buildActiveWorldBuffer('play')
    expect(built.success).toBe(true)
    // Recorded at snapshot time: this world WAS authored on a surface.
    expect(service.getActiveWorldBuffer()?.hasMeshGround).toBe(true)

    // The play path rebuilds the scene from entities and detaches the level
    // group that owned the terrain — the exact state the player fell into.
    scene.remove(ground)
    expect(scene.children).toHaveLength(0)

    await service.applyActiveWorldBuffer()

    expect(createDefaultGround).toHaveBeenCalledTimes(1)
    const restored = scene.children.find((child) => child.userData?.isStaticLevelGround === true
      || child.getObjectByName('static_level_ground') !== undefined)
    expect(restored).toBeDefined()
    expect(restored?.getObjectByName('static_level_ground')).toBeDefined()
  })

  it('replaces an inherited ground instead of trusting it', async () => {
    const { scene } = meshGroundScene()
    const createDefaultGround = vi.fn(() => createEditorGroundGroup())
    const service = buildService({ scene, createDefaultGround })

    await service.buildActiveWorldBuffer('play')
    await service.applyActiveWorldBuffer()

    // The snapshot's ground is a CLONE that shares geometry with the level group
    // `clearActiveLevel` disposed on the way into play — present, correctly
    // placed, and rendering nothing. Trusting it is what left the player falling
    // through a world that "had a ground" if you only counted objects.
    expect(createDefaultGround).toHaveBeenCalledTimes(1)
    expect(groundsIn(scene)).toHaveLength(1)
    // The dead group the stale mesh lived in is pruned, so the hierarchy does
    // not list a level that has no content left in it.
    expect(scene.children).toHaveLength(1)
    expect(scene.children[0]?.getObjectByName('static_level_ground')).toBeDefined()
  })

  it('never invents a ground for a world that was authored without one', async () => {
    const scene = new THREE.Group()
    const createDefaultGround = vi.fn(() => createEditorGroundGroup())
    const service = buildService({ scene, createDefaultGround })

    const built = await service.buildActiveWorldBuffer('play')
    expect(built.success).toBe(true)
    expect(service.getActiveWorldBuffer()?.hasMeshGround).toBe(false)

    await service.applyActiveWorldBuffer()

    expect(createDefaultGround).not.toHaveBeenCalled()
    expect(scene.children).toHaveLength(0)
  })
})

describe('the editor gets the same surface back after a play cycle', () => {
  it('rebuilds the authored mesh ground when the editor world is restored', async () => {
    const { scene } = meshGroundScene()
    const createDefaultGround = vi.fn(() => createEditorGroundGroup())
    const service = buildService({ scene, createDefaultGround })

    await service.buildActiveWorldBuffer('play')
    // Returning from play: `clearActiveLevel` released the level group's
    // geometry and the captured snapshot is a CLONE sharing those same
    // instances, so the ground object in the graph draws nothing. That is the
    // state the editor reopened in — terrain gone, no collision floor under the
    // props — while pressing play again made it "reappear", because only the
    // play path rebuilt it.
    scene.clear()

    const restored = await service.restoreEditorWorldFromBuffer()

    expect(restored.success).toBe(true)
    expect(createDefaultGround).toHaveBeenCalledTimes(1)
    expect(groundsIn(scene)).toHaveLength(1)
    expect(scene.getObjectByName('static_level_ground')).toBeDefined()
  })

  it('does not rebuild a ground the editor world never had', async () => {
    const scene = new THREE.Group()
    const createDefaultGround = vi.fn(() => createEditorGroundGroup())
    const service = buildService({ scene, createDefaultGround })

    await service.buildActiveWorldBuffer('play')
    await service.restoreEditorWorldFromBuffer()

    expect(createDefaultGround).not.toHaveBeenCalled()
  })
})
