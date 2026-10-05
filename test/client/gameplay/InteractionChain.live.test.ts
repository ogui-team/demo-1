import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { InteractionManager } from '@engine/2-systems/gameplay/systems/interaction/InteractionManager'
import { PickupSystem } from '@engine/2-systems/gameplay/systems/interaction/PickupSystem'
import { InputRouter } from '@engine/1-kernel/core/InputRouter'

/**
 * THE E KEY WAS DEAD, AND IT WAS THREE BREAKS, NOT ONE
 * ══════════════════════════════════════════════════
 *
 * "E doesn't pick items up" had three independent causes stacked on top of each
 * other, and each one alone reproduces the same symptom:
 *
 *   1. THE SYSTEMS DID NOT EXIST on the live boot route. `bootstrapCoreEngine`
 *      binds `interactionManager: null, pickupSystem: null`
 *      (EngineBootstrapCore.ts:607-608); the only construction was in
 *      `EngineBootstrapper`, reached solely by `Engine.init()`, which has no
 *      call site.
 *   2. NOTHING TICKED THEM. `InteractionManager.update` and `PickupSystem.update`
 *      had no call site anywhere in `client/src`. A proximity target is a
 *      per-frame answer; a system nobody updates has no target, so the E handler
 *      reads `null` however correct it is.
 *   3. THE ROUTER SLOT WAS NEVER FILLED. `InputRouter.interactionSystem` was
 *      constructor-only and the live path builds the router first, so the
 *      `physGun → interactionSystem → toolbar → …` chain invoked `undefined` and
 *      short-circuited.
 *
 * These tests pin each link in the chain, because "the system exists" is not
 * evidence that any of the three is still connected.
 */

/** A minimal entity the interaction scanners can read. */
function makeEntity(id: string, interactable: unknown, position: THREE.Vector3) {
  return {
    id,
    type: 'WorldItem',
    hasComponent: (name: string) => name === 'interactable',
    getComponent: (name: string) => (name === 'interactable' ? { data: interactable } : undefined),
    getPosition: () => ({ x: position.x, y: position.y, z: position.z }),
  }
}

const dropItem = (itemId: string) => ({
  type: 'interactable' as const,
  interactionType: 'item' as const,
  pickupable: true,
  highlightable: true,
  itemId,
  quantity: 1,
})

interface Wired {
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  manager: InteractionManager
  pickup: PickupSystem
  destroyed: string[]
  mesh: THREE.Mesh
}

/**
 * The whole live chain in one object: real `InteractionManager`, real
 * `PickupSystem`, a real scene and camera, and a real `THREE.Mesh` for the
 * dropped item. No stubs between the tick and the press, because the bug lived
 * precisely in the wiring between them.
 */
function wireUp(): Wired {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 200)
  camera.position.set(0, 1.6, 0)
  camera.updateMatrixWorld(true)

  const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.35, 0.35), new THREE.MeshBasicMaterial())
  mesh.position.set(0, 0.2, 1.2)
  mesh.updateMatrixWorld(true)

  const entity = makeEntity('e_drop', dropItem('gold_coin'), mesh.position)
  const entities = [entity]

  const manager = new InteractionManager({
    scene,
    getCamera: () => camera,
    entityManager: { getEntities: () => entities },
    entityRenderer: { getMeshForEntity: (id: string) => (id === 'e_drop' ? mesh : null) },
  })

  const destroyed: string[] = []
  const pickup = new PickupSystem({
    entityManager: {
      getEntity: (id: string) => (id === 'e_drop' ? entity : undefined),
      destroyEntity: (id: string) => { destroyed.push(id) },
    },
    // THE REAL MANAGER, not a stub that always reports a target.
    //
    // A stubbed `getProximityTarget` would make the "never ticked" test below
    // assert nothing: the press would find a target no matter what the manager
    // had computed, and the test would pass against exactly the wiring it is
    // supposed to catch. Reading through `manager` is what makes "no tick" and
    // "ticked" distinguishable at all.
    interactionManager: { getProximityTarget: () => manager.getProximityTarget() },
    scene,
    getCamera: () => camera,
  })
  pickup.enable()

  return { scene, camera, manager, pickup, destroyed, mesh }
}

describe('interaction chain — proximity target requires a tick', () => {
  it('finds a dropped item only after update() runs', () => {
    const w = wireUp()
    // The break this pins: a constructed-but-never-updated manager has no answer,
    // so the E press reads null. The tick is what turns "exists" into "works".
    expect(w.manager.getProximityTarget()).toBeNull()

    // 0.15 s stability window (ProximityInteraction default), so a real number of
    // frames rather than one.
    for (let i = 0; i < 10; i++) w.manager.update(0.05)

    expect(w.manager.getProximityTarget()?.entityId).toBe('e_drop')
  })

  it('collects the item when E is pressed after a tick', () => {
    const w = wireUp()
    for (let i = 0; i < 10; i++) w.manager.update(0.05)

    let granted: string | null = null
    w.pickup.onPickup = (result, settle) => {
      granted = result.interactable.itemId ?? null
      settle(true)
    }

    expect(w.pickup.handleKeyDown({ key: 'e' } as KeyboardEvent)).toBe(true)
    expect(granted).toBe('gold_coin')
    expect(w.destroyed).toEqual(['e_drop'])
  })

  it('does nothing on E when the manager was never ticked', () => {
    // The negative case for the same fix. If the tick were removed from the
    // runtime, this is the assertion that notices — and it must NOT quietly pass
    // because the handler "looks right".
    const w = wireUp()
    let pressed = false
    w.pickup.onPickup = (_r, settle) => { pressed = true; settle(true) }

    w.pickup.handleKeyDown({ key: 'e' } as KeyboardEvent)

    expect(pressed).toBe(false)
    expect(w.destroyed).toEqual([])
  })

  it('ignores an item beyond the 2.4 m proximity radius', () => {
    const w = wireUp()
    // 4 m away: inside the raycast's 22 m, outside proximity. E is a proximity
    // verb, so this must not collect.
    w.mesh.position.set(0, 0.2, 4)
    w.mesh.updateMatrixWorld(true)
    for (let i = 0; i < 10; i++) w.manager.update(0.05)

    expect(w.manager.getProximityTarget()).toBeNull()
  })
})

describe('InputRouter — the E press must reach the interaction slot', () => {
  const pressE = (router: InputRouter) =>
    router.handleKeyDown(new KeyboardEvent('keydown', { key: 'e', bubbles: true }))

  const makeRouter = () =>
    new InputRouter({ canvas: document.createElement('canvas'), enableDebugOverlay: false })

  it('routes E to a handler installed after construction', () => {
    // Break 3. The router is built BEFORE the interaction stack exists on the live
    // route, so a constructor-only slot could never be filled — which is exactly
    // why the setter exists.
    const router = makeRouter()
    const handler = { handleKeyDown: vi.fn(() => true) }
    router.forceMode('play')
    router.setInteractionSystem(handler)

    expect(pressE(router)).toBe(true)
    expect(handler.handleKeyDown).toHaveBeenCalledTimes(1)
  })

  it('reports E unhandled when no interaction handler is bound', () => {
    // The legitimate case that must stay clean: with the slot empty the chain
    // falls through, so this is NOT a regression and must not be asserted as one.
    const router = makeRouter()
    router.forceMode('play')

    expect(pressE(router)).toBe(false)
  })

  it('clears the slot on rebind so a disposed system stops receiving keys', () => {
    const router = makeRouter()
    const first = { handleKeyDown: vi.fn(() => true) }
    const second = { handleKeyDown: vi.fn(() => true) }
    router.forceMode('play')
    router.setInteractionSystem(first)
    router.setInteractionSystem(second)

    pressE(router)

    expect(first.handleKeyDown).not.toHaveBeenCalled()
    expect(second.handleKeyDown).toHaveBeenCalledTimes(1)
  })

  it('reaches the interaction slot before the toolbar and combat handlers', () => {
    // Order in the chain is load-bearing: a physgun that consumes E, or a toolbar
    // that claims it first, would swallow every pickup press. Asserted because a
    // reorder compiles silently and changes gameplay.
    const router = makeRouter()
    const order: string[] = []
    router.forceMode('play')
    router.setInteractionSystem({ handleKeyDown: () => { order.push('interaction'); return true } })
    router.setToolbarSystem({ handleKeyDown: () => { order.push('toolbar'); return true } })
    router.setCombatSystem({ handleKeyDown: () => { order.push('combat'); return true } })

    pressE(router)

    expect(order).toEqual(['interaction'])
  })
})

describe('world-space "press E" label', () => {
  /** The one sprite the system adds to the scene, if any. */
  const promptSprite = (scene: THREE.Scene) =>
    scene.children.find((c): c is THREE.Sprite => c instanceof THREE.Sprite)

  /**
   * A wired stack with the proximity target actually resolved.
   *
   * The tick is required here for the same reason it is the subject of the tests
   * above: the prompt can only describe a target the interaction manager has
   * found, and a target is a per-frame answer.
   */
  const wireTicked = () => {
    const w = wireUp()
    for (let i = 0; i < 10; i++) w.manager.update(0.05)
    return w
  }

  it('adds a billboard above the target while one is in range', () => {
    const w = wireTicked()
    w.pickup.update(0.016)

    const sprite = promptSprite(w.scene)
    expect(sprite).toBeDefined()
    expect(sprite!.visible).toBe(true)
    // Above the box top (0.375) plus the clearance, never inside the crate.
    expect(sprite!.position.y).toBeGreaterThan(0.375)
    // Horizontally centred on the item.
    expect(sprite!.position.x).toBeCloseTo(0, 5)
    expect(sprite!.position.z).toBeCloseTo(1.2, 5)
  })

  it('follows the target while it is still settling', () => {
    // The label is positioned per frame, not on show. A drop arcs out of the
    // player's hand and lands (`FrontierGroundDropSystem.stepSpills`), so a
    // position captured once leaves the label hanging where the item used to be.
    const w = wireTicked()
    w.pickup.update(0.016)
    const before = promptSprite(w.scene)!.position.z

    w.mesh.position.z = 1.9
    w.mesh.updateMatrixWorld(true)
    w.pickup.update(0.016)

    expect(promptSprite(w.scene)!.position.z).toBeCloseTo(1.9, 5)
    expect(promptSprite(w.scene)!.position.z).not.toBeCloseTo(before, 3)
  })

  it('takes the label off the scene when the system is disabled', () => {
    // `disable()` runs on every exit from play, and a label left parented to the
    // scene keeps rendering in the editor view of the same world with no system
    // driving it.
    const w = wireTicked()
    w.pickup.update(0.016)
    expect(promptSprite(w.scene)!.visible).toBe(true)

    w.pickup.disable()
    w.pickup.update(0.016)

    expect(promptSprite(w.scene)!.visible).toBe(false)
  })

  it('hides the label when the camera goes away', () => {
    // The P-editor swaps in an orthographic camera. There is no perspective
    // frustum to place a billboard against, and leaving it visible would draw the
    // prompt into the editor view.
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 200)
    camera.position.set(0, 1.6, 0)
    camera.updateMatrixWorld(true)

    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.35, 0.35), new THREE.MeshBasicMaterial())
    mesh.position.set(0, 0.2, 1.2)
    mesh.updateMatrixWorld(true)
    const entity = makeEntity('e_drop', dropItem('gold_coin'), mesh.position)

    let live = true
    const manager = new InteractionManager({
      scene,
      getCamera: () => (live ? camera : null),
      entityManager: { getEntities: () => [entity] },
      entityRenderer: { getMeshForEntity: () => mesh },
    })
    const pickup = new PickupSystem({
      entityManager: { getEntity: () => entity, destroyEntity: () => {} },
      interactionManager: { getProximityTarget: () => manager.getProximityTarget() },
      scene,
      getCamera: () => (live ? camera : null),
    })
    pickup.enable()

    for (let i = 0; i < 10; i++) manager.update(0.05)
    pickup.update(0.016)
    expect(promptSprite(scene)!.visible).toBe(true)

    live = false
    manager.update(0.05)
    pickup.update(0.016)

    expect(promptSprite(scene)!.visible).toBe(false)
    // The detection target goes too, so E cannot collect through a camera that
    // is not rendering anything.
    expect(manager.getProximityTarget()).toBeNull()
  })

  it('releases the sprite and its texture on destroy', () => {
    // `__reloadPhase` runs teardown; a sprite left parented to the scene and a
    // CanvasTexture left undisposed accumulate one of each per cycle.
    const w = wireTicked()
    w.pickup.update(0.016)
    expect(promptSprite(w.scene)).toBeDefined()

    w.pickup.destroy()

    expect(promptSprite(w.scene)).toBeUndefined()
    expect(w.scene.children.filter((c) => c instanceof THREE.Sprite)).toHaveLength(0)
  })

  it('rebuilds one sprite across many targets rather than one per target', () => {
    // A `CanvasTexture` is a real GPU upload. Creating a sprite per target change
    // would churn one per item picked up and leak the previous material each time.
    const w = wireTicked()
    for (let i = 0; i < 25; i++) {
      w.mesh.position.x = i * 0.01
      w.mesh.updateMatrixWorld(true)
      w.pickup.update(0.016)
    }

    expect(w.scene.children.filter((c) => c instanceof THREE.Sprite)).toHaveLength(1)
  })
})
