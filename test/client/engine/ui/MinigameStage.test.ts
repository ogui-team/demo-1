// The presentation layer for the 52 action minigames.
//
// Every case here pins something that was SILENTLY wrong in the first version of
// this file: a scene global with another per-frame owner, a light the day/night
// tandem adopted and re-aimed, a camera pitch that put the horizon off the top of
// the frame, and a floor slab the stage forgot it had replaced. None of them
// threw, and none of them was visible in a type-check.

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import * as THREE from 'three'
import { MinigameStage, MINIGAME_STAGE_LAYER } from '../../../../client/src/4-runtime/ui/MinigameStage'
import { getCameraStateAdapter } from '@engine/2-systems/camera/CameraStateAdapter'

// The adapter module is a bootstrap singleton — in tests it is always null,
// which would make a missing sync call indistinguishable from a correct
// `?.` no-op. The mock makes the call observable.
vi.mock('@engine/2-systems/camera/CameraStateAdapter', () => ({
  getCameraStateAdapter: vi.fn(),
}))

/** The pose the main menu leaves the camera in before a game borrows it. */
function makeCamera(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.1, 5000)
  camera.position.set(3, 4, 5)
  camera.updateMatrixWorld()
  return camera
}

/** A stand-in for a real game: one flat 30x30 floor slab and a couple of props. */
function makeGameGroup(): { group: THREE.Group; floor: THREE.Mesh; prop: THREE.Mesh } {
  const group = new THREE.Group()
  group.name = 'minigame_stage'

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(30, 30),
    new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.3 }),
  )
  floor.rotation.x = -Math.PI / 2
  floor.position.y = -0.5
  floor.name = 'game_floor'
  group.add(floor)

  const prop = new THREE.Mesh(
    new THREE.SphereGeometry(0.7, 8, 8),
    new THREE.MeshLambertMaterial({ color: 0xff6b1a }),
  )
  prop.position.set(-5, 1.2, 0)
  group.add(prop)

  const prop2 = new THREE.Mesh(
    new THREE.TorusGeometry(0.5, 0.2, 6, 8),
    new THREE.MeshLambertMaterial({ color: 0x4ad6c8 }),
  )
  prop2.position.set(5, 1, 2)
  group.add(prop2)

  return { group, floor, prop }
}

describe('MinigameStage', () => {
  let scene: THREE.Scene
  let camera: THREE.PerspectiveCamera
  let group: THREE.Group
  let floor: THREE.Mesh
  let stage: MinigameStage

  beforeEach(() => {
    scene = new THREE.Scene()
    camera = makeCamera()
    const game = makeGameGroup()
    group = game.group
    floor = game.floor
    scene.add(group)
    stage = new MinigameStage(scene, camera)
  })

  afterEach(() => {
    stage.unmount()
  })

  describe('scene globals it borrows', () => {
    it('suspends scene.fog while mounted and restores the SAME object afterwards', () => {
      const fog = new THREE.FogExp2(0x123456, 0.01)
      scene.fog = fog

      stage.mount(group)
      // The day/night tandem rewrites `scene.fog.color` for every fog type on
      // every frame (DayNightCycle.applyDayNightToScene), so a stage that left a
      // fog in place had its horizon colour replaced by the world's day sky
      // within one frame. The distance fade is baked into the apron instead.
      expect(scene.fog).toBeNull()

      stage.unmount()
      // Same instance, not an equal one: the world owns that fog object and
      // `FogEffects` and the editor both hold references to it.
      expect(scene.fog).toBe(fog)
    })

    it('gives back the camera mask, fov and pose it borrowed', () => {
      const maskBefore = camera.layers.mask
      const fovBefore = camera.fov
      const positionBefore = camera.position.clone()

      stage.mount(group)
      expect(camera.layers.mask).toBe(1 << MINIGAME_STAGE_LAYER)
      expect(camera.fov).not.toBe(fovBefore)
      expect(camera.position.equals(positionBefore)).toBe(false)

      stage.unmount()
      expect(camera.layers.mask).toBe(maskBefore)
      expect(camera.fov).toBe(fovBefore)
      expect(camera.position.distanceTo(positionBefore)).toBeCloseTo(0, 5)
    })

    it('isolates on a layer rather than by clearing visible flags', () => {
      // `CullingSystem` writes `visible` on every registered object every frame,
      // so hiding the world that way would be undone within one frame - silently,
      // because nothing errors. The layer mask is a single number with one owner.
      stage.mount(group)
      group.traverse((object) => {
        expect(object.layers.test(stageLayer())).toBe(true)
      })
    })

    it('suspends world shadow passes while the isolated minigame is mounted, then restores them', () => {
      const worldCaster = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshBasicMaterial(),
      )
      worldCaster.castShadow = true
      scene.add(worldCaster)

      const worldLight = new THREE.DirectionalLight(0xffffff, 1)
      worldLight.castShadow = true
      scene.add(worldLight)

      stage.mount(group)
      expect(worldCaster.castShadow).toBe(false)
      expect(worldLight.castShadow).toBe(false)

      stage.unmount()
      expect(worldCaster.castShadow).toBe(true)
      expect(worldLight.castShadow).toBe(true)
    })
  })

  describe('lamps', () => {
    it('lights the game with PointLights, never a DirectionalLight', () => {
      stage.mount(group)
      const lights: THREE.Light[] = []
      group.traverse((object) => {
        if ((object as THREE.Light).isLight === true) lights.push(object as THREE.Light)
      })

      expect(lights.length).toBeGreaterThanOrEqual(2)
      // THE BUG THIS PINS: the state's key light was a DirectionalLight at 1.35
      // against the world's 1.1, so `resolveWorldLights` adopted it as the world
      // sun and re-aimed it around the camera. Measured on the live build, the
      // light authored 1.35 above the stage came back from `toJSON()` at
      // intensity 3.4 and position (-54, 235, 33) - 220 m away, on the sun's
      // bearing. That function's own docblock says a point light is "a lamp, not
      // a sky body, and must never be aimed at the moon", which is exactly why
      // the stage is allowed to own one.
      expect(lights.some((light) => (light as THREE.DirectionalLight).isDirectionalLight === true)).toBe(false)
      expect(lights.every((light) => (light as unknown as { isPointLight: boolean }).isPointLight === true)).toBe(true)
    })
  })

  describe('the frame', () => {
    it('puts the horizon inside the frame, so the game has a sky and not only floor', () => {
      stage.mount(group)

      const direction = new THREE.Vector3()
      camera.getWorldDirection(direction)
      const pitchDegrees = (Math.asin(-direction.y) * 180) / Math.PI
      const halfVerticalFov = camera.fov / 2

      // A camera pitched steeper than half its vertical fov puts the horizon
      // ABOVE the top edge of the frame. The frame is then entirely floor, and
      // the night sky is never once in shot - which is precisely
      // what "a still of a weird place with no background" was. Measured at the
      // old 34 deg against fov 55 (half = 27.5): zero sky, for all 52 games.
      expect(pitchDegrees).toBeLessThan(halfVerticalFov)
      // ...but a camera at zero elevation is not a 3/4 view either.
      expect(pitchDegrees).toBeGreaterThan(10)
    })

    it('frames the game from above it, looking at it', () => {
      stage.mount(group)

      expect(camera.position.y).toBeGreaterThan(0)
      const direction = new THREE.Vector3()
      camera.getWorldDirection(direction)
      // Looking down: the forward vector has a negative Y.
      expect(direction.y).toBeLessThan(0)
    })

    it('frames an empty game instead of producing a NaN camera', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const empty = new THREE.Group()
      scene.add(empty)

      stage.mount(empty)

      expect(warn).toHaveBeenCalled()
      expect(Number.isFinite(camera.position.x)).toBe(true)
      expect(Number.isFinite(camera.position.y)).toBe(true)
      expect(Number.isFinite(camera.position.z)).toBe(true)
      warn.mockRestore()
    })

    it('refuses a second mount without an unmount', () => {
      stage.mount(group)
      // A second mount would leak the first room's GPU resources and double the
      // lamps, and nothing downstream would report it.
      expect(() => stage.mount(group)).toThrow(/mount\(\) called twice/)
    })
  })

  describe('the backdrop', () => {
    it('owns the floor and attaches the engine sky to the isolated stage layer', () => {
      stage.mount(group)
      const apron = group.getObjectByName('minigame_stage_floor') as THREE.Mesh
      const sky = scene.getObjectByName('atmospheric_sky') as THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>

      expect(apron).toBeDefined()
      expect(sky).toBeDefined()
      expect(sky.layers.test(stageLayer())).toBe(true)
      expect(sky.material.uniforms.uStarVisibility.value).toBeGreaterThan(0.9)
      expect(stage.getDiagnostics().nightSkyAttached).toBe(true)

      const material = apron.material as THREE.MeshBasicMaterial
      expect(material.toneMapped).toBe(false)
      expect(material.fog).toBe(false)
      expect(material.vertexColors).toBe(true)
    })

    it('matches the apron rim to the atmospheric sky horizon', () => {
      stage.mount(group)
      const apron = group.getObjectByName('minigame_stage_floor') as THREE.Mesh
      const sky = scene.getObjectByName('atmospheric_sky') as THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>

      const rim = strongestColour(apron, (x, y) => Math.hypot(x, y), 'max')
      const horizon = sky.material.uniforms.uSkyHorizon.value as THREE.Color

      expect(horizon.r).toBeCloseTo(rim[0], 5)
      expect(horizon.g).toBeCloseTo(rim[1], 5)
      expect(horizon.b).toBeCloseTo(rim[2], 5)
    })

    it('advances sky animation only when the minigame stage is ticked', () => {
      stage.mount(group)
      const sky = scene.getObjectByName('atmospheric_sky') as THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>

      stage.syncLayer(0.25)
      expect(sky.material.uniforms.uTimeSeconds.value).toBeCloseTo(0.25)
    })
  })

  describe("the game's own floor", () => {
    it('suspends the floor slab the game drew and puts the flag back on unmount', () => {
      stage.mount(group)
      stage.syncLayer()

      // All 52 games create exactly one PlaneGeometry and nothing else, always
      // 30x30 or 40x40, laid flat: a stand-in floor written because the game had
      // none. Left visible over the apron it reads as a hard-edged dark quad.
      expect(floor.visible).toBe(false)

      const apron = group.getObjectByName('minigame_stage_floor') as THREE.Mesh
      // The stage's own floor is a flat plane too, and it is the one that must
      // stay visible - ownership, not a name prefix, decides that.
      expect(apron.visible).toBe(true)

      stage.unmount()
      expect(floor.visible).toBe(true)
    })

    it('re-asserts the suspended floor every frame, because another system owns visible', () => {
      stage.mount(group)
      stage.syncLayer()
      expect(floor.visible).toBe(false)

      // `CullingSystem` sets `visible` on everything it owns, every frame. A
      // one-shot hide at mount would be undone and the slab would come back
      // mid-game with no error.
      floor.visible = true
      stage.syncLayer()
      expect(floor.visible).toBe(false)
    })

    it('stamps the stage layer onto objects a game spawns after mount', () => {
      stage.mount(group)
      const spawned = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())
      group.add(spawned)

      // Born on layer 0, which this camera does not render. Several games create
      // meshes inside `tick`, so stamping once at mount would leave them all
      // invisible - the game would look alive in the harness and empty on screen.
      expect(spawned.layers.test(stageLayer())).toBe(false)
      stage.syncLayer()
      expect(spawned.layers.test(stageLayer())).toBe(true)
    })
  })

  describe('disposal', () => {
    it('disposes the geometry and material of everything it created', () => {
      stage.mount(group)
      const apron = group.getObjectByName('minigame_stage_floor') as THREE.Mesh
      const sky = scene.getObjectByName('atmospheric_sky') as THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>

      const spied = [
        vi.spyOn(apron.geometry, 'dispose'),
        vi.spyOn(apron.material as THREE.Material, 'dispose'),
        vi.spyOn(sky.geometry, 'dispose'),
        vi.spyOn(sky.material, 'dispose'),
      ]

      stage.unmount()

      // Ownership runs one level deeper than the object graph: a material does
      // not dispose the map it references. Both the apron and the sky shader
      // are created here, so their geometry and material are released here.
      for (const spy of spied) expect(spy).toHaveBeenCalled()
      expect(scene.getObjectByName('atmospheric_sky')).toBeUndefined()
      expect(stage.getDiagnostics().nightSkyAttached).toBe(false)
    })

    it('is idempotent, because teardown runs on paths where no game started', () => {
      stage.mount(group)
      stage.unmount()
      expect(() => stage.unmount()).not.toThrow()
      expect(stage.isMounted()).toBe(false)
    })
  })
})

describe('MinigameStage — camera-state adapter hand-off', () => {
  let scene: THREE.Scene
  let camera: THREE.PerspectiveCamera
  let group: THREE.Group
  let stage: MinigameStage

  beforeEach(() => {
    scene = new THREE.Scene()
    camera = makeCamera()
    group = makeGameGroup().group
    scene.add(group)
    stage = new MinigameStage(scene, camera)
    vi.mocked(getCameraStateAdapter).mockReturnValue(null)
  })

  afterEach(() => {
    stage.unmount()
    vi.mocked(getCameraStateAdapter).mockReturnValue(null)
  })

  it('syncs the adapter to the framed pose at mount, so channel offsets land on it', () => {
    const sync = vi.fn()
    vi.mocked(getCameraStateAdapter).mockReturnValue({ syncCameraToState: sync } as never)

    stage.mount(group)

    // The stage poses the camera by direct write; TraumaShake, FovImpulse and
    // friends write `base + offset` through the adapter, whose base was last
    // captured at bootstrap — a pose from a different room. Without this sync
    // the first offset write snaps the camera from the framing back to that
    // stale base, and releasing the channel snaps it there again.
    expect(sync).toHaveBeenCalledTimes(1)

    // The camera does not move again until unmount, so mount is the only sync:
    // at unmount the game's channels are still open (teardown runs after the
    // stage gives the camera back) and `captureCameraBase` would subtract them.
    stage.unmount()
    expect(sync).toHaveBeenCalledTimes(1)
  })

  it('stays a no-op when no adapter exists, so headless runs mount the same way', () => {
    vi.mocked(getCameraStateAdapter).mockReturnValue(null)
    expect(() => stage.mount(group)).not.toThrow()
    expect(stage.isMounted()).toBe(true)
  })
})

/**
 * A `Layers` value that only contains the stage layer.
 *
 * `Layers.set()` in this three build (0.152.2) mutates in place and returns
 * `undefined` - `set() { this.mask = ... }` with no `return this`. So
 * `object.layers.test(new THREE.Layers().set(n))` passes `undefined` into
 * `test()` and throws. Same half-in-place API family as `Vector3.cross()`, but
 * worse: `cross()` at least hands back a wrong object. The instance has to be
 * held in a variable before it is read.
 */
function stageLayer(): THREE.Layers {
  const layers = new THREE.Layers()
  layers.set(MINIGAME_STAGE_LAYER)
  return layers
}

/**
 * The colour on one extreme of a mesh's vertex-colour attribute, found by a
 * caller-supplied measure over the POSITION attribute.
 */
function strongestColour(
  mesh: THREE.Mesh,
  measure: (x: number, y: number) => number,
  pick: 'min' | 'max',
): [number, number, number] {
  const positions = mesh.geometry.getAttribute('position')
  const colours = mesh.geometry.getAttribute('color')
  expect(colours).toBeDefined()

  let bestIndex = 0
  let bestValue = pick === 'min' ? Infinity : -Infinity
  for (let i = 0; i < positions.count; i++) {
    const value = measure(positions.getX(i), positions.getY(i))
    if (pick === 'min' ? value < bestValue : value > bestValue) {
      bestValue = value
      bestIndex = i
    }
  }
  return [colours.getX(bestIndex), colours.getY(bestIndex), colours.getZ(bestIndex)]
}
