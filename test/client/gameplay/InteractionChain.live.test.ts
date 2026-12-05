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

import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { InteractionManager } from '@engine/2-systems/gameplay/systems/interaction/InteractionManager'
import { PickupSystem } from '@engine/2-systems/gameplay/systems/interaction/PickupSystem'
import { createInteractableComponent } from '@engine/2-systems/gameplay/systems/components/InteractableComponent'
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

describe('the outline and the E press must agree on reachability', () => {
  /**
   * Two scanners, two reach models, one verb.
   *
   * `RaycastInteraction` runs with `requireInteractable: true` and a 22 m default,
   * so the crosshair finds anything pickup-shaped across the room. The winner of
   * raycast-vs-proximity drives `HighlightSystem`, while
   * `PickupSystem.handleKeyDown` reads `getProximityTarget()` — proximity only.
   *
   * The reported symptom was a box appearing and disappearing around an enemy
   * chest with no combination of keys taking it: the outline was drawn on the
   * 22 m raycast winner, E bailed at the first null proximity target, and walking
   * made the two winners alternate. An affordance that lies about what the key
   * does is the defect — not the reach distance, which is the game's call.
   */
  const CHEST_AT_Z = 10

  function wireChestAt(z: number) {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 200)
    camera.position.set(0, 1.6, 0)
    camera.updateMatrixWorld(true)

    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.5, 0.5), new THREE.MeshBasicMaterial())
    mesh.position.set(0, 0.25, z)
    mesh.updateMatrixWorld(true)
    // `RaycastInteraction` accepts a hit only when the object (or an ancestor)
    // carries a `userData.entityId` tag — `EntityRenderer.syncEntity` writes it in
    // production. Without this tag the raycast returns null at EVERY range, so the
    // reachability tests below would pass while exercising nothing but the
    // proximity path, and would stay green with the gate deleted.
    mesh.userData.entityId = 'e_chest'

    const interactable = createInteractableComponent({
      interactionType: 'item',
      pickupable: true,
      highlightable: true,
      itemId: 'weapon_war_scythe',
      prompt: 'Take weapon_war_scythe',
    })
    const entity = {
      id: 'e_chest',
      type: 'interactable',
      hasComponent: (n: string) => n === 'interactable',
      getComponent: (n: string) => (n === 'interactable' ? { data: interactable } : undefined),
      getPosition: () => ({ x: mesh.position.x, y: mesh.position.y, z: mesh.position.z }),
    }
    const entities = [entity]

    const manager = new InteractionManager({
      scene,
      getCamera: () => camera,
      entityManager: { getEntities: () => entities },
      entityRenderer: { getMeshForEntity: (id: string) => (id === 'e_chest' ? mesh : null) },
    })

    const destroyed: string[] = []
    const pickup = new PickupSystem({
      entityManager: {
        getEntity: (id: string) => (id === 'e_chest' ? entity : undefined),
        destroyEntity: (id: string) => destroyed.push(id),
      },
      interactionManager: { getProximityTarget: () => manager.getProximityTarget() },
      scene,
      getCamera: () => camera,
    })
    pickup.enable()
    let granted = false
    pickup.onPickup = (_r, settle) => { granted = true; settle(true) }

    // Aiming straight at it, which is what the player does when they see a box.
    // `lookAt` FIRST, then `updateMatrixWorld` — the reverse order leaves the
    // camera's world matrix describing the direction it had BEFORE the aim, and
    // `Raycaster` reads that matrix rather than the camera's forward vector.
    // Getting this backwards made the raycast miss a chest dead ahead at every
    // range, so the tests below passed while asserting nothing about the raycast
    // path at all — they would have gone green again with the reachability gate
    // deleted, which is how a vacuous test announces itself if you check.
    camera.lookAt(mesh.position)
    camera.updateMatrixWorld(true)

    return { scene, camera, mesh, manager, pickup, destroyed, granted: () => granted }
  }

  const tick = (manager: InteractionManager, frames = 12) => {
    for (let i = 0; i < frames; i++) manager.update(0.05)
  }

  it('does not outline a chest that is out of pickup range', () => {
    // THE regression: 10 m is well inside the 22 m raycast and well outside the
    // 2.4 m proximity radius. It used to get a bright outline and refuse every E.
    const w = wireChestAt(CHEST_AT_Z)
    tick(w.manager)

    expect(w.manager.getActiveTarget()).toBeNull()
    expect(w.manager.getProximityTarget()).toBeNull()
  })

  it('refuses E for an out-of-range chest without pretending to have handled it', () => {
    const w = wireChestAt(CHEST_AT_Z)
    tick(w.manager)

    expect(w.pickup.handleKeyDown({ key: 'e' } as KeyboardEvent)).toBe(false)
    expect(w.granted()).toBe(false)
    expect(w.destroyed).toEqual([])
  })

  it('still outlines and takes a chest you are standing next to', () => {
    // The legitimate case that must stay clean. 1.2 m is inside the radius, and
    // this is the case the whole feature exists for.
    const w = wireChestAt(1.2)
    tick(w.manager)

    expect(w.manager.getActiveTarget()?.entityId).toBe('e_chest')
    expect(w.pickup.handleKeyDown({ key: 'e' } as KeyboardEvent)).toBe(true)
    expect(w.granted()).toBe(true)
    expect(w.destroyed).toEqual(['e_chest'])
  })

  it('stops flickering as the player crosses the range boundary', () => {
    // The flicker was the two winners alternating. Approaching a chest must give
    // one stable answer per frame, and it must only change when the answer does.
    const w = wireChestAt(CHEST_AT_Z)

    const seenAt: Array<string | null> = []
    for (let z = CHEST_AT_Z; z >= 1.0; z -= 0.5) {
      w.mesh.position.z = z
      w.mesh.updateMatrixWorld(true)
      w.camera.lookAt(w.mesh.position)
      tick(w.manager, 4)
      seenAt.push(w.manager.getActiveTarget()?.entityId ?? null)
    }

    // Exactly one transition: nothing, then the chest. No null/entity/null.
    const transitions = seenAt.filter((v, i) => i > 0 && v !== seenAt[i - 1]).length
    expect(transitions).toBe(1)
    expect(seenAt[0]).toBeNull()
    expect(seenAt[seenAt.length - 1]).toBe('e_chest')
  })

  it('moves the range boundary with setRadius, for both scanners at once', () => {
    // The reach test reads `proximity.getRadius()` rather than its own constant,
    // so the two scanners cannot drift apart. A single call has to move both, or
    // the outline and the key press disagree again — which is the whole bug.
    const w = wireChestAt(6)
    tick(w.manager)
    expect(w.manager.getActiveTarget()).toBeNull()

    w.manager.setProximityRadius(8)
    tick(w.manager)

    expect(w.manager.getActiveTarget()?.entityId).toBe('e_chest')
    // And the key agrees, because the proximity scanner took the same radius.
    expect(w.manager.getProximityTarget()?.entityId).toBe('e_chest')
    expect(w.pickup.handleKeyDown({ key: 'e' } as KeyboardEvent)).toBe(true)
  })
})

describe('the crosshair is a tie-break, not a target', () => {
  /**
   * THE OUTLINE NAMED A DIFFERENT OBJECT THAN THE KEY
   * ═════════════════════════════════════════════════
   *
   * `InteractionManager` used to enter the raycast as a candidate in its own
   * right, at priority 40, above the proximity target at 10. `PickupSystem`
   * reads `getProximityTarget()` and nothing else. So with two objects in range
   * the outline and the E press were two answers to one question and only one of
   * them was load-bearing — and when the higher-priority winner was the wrong
   * object, the player was told to press a key on something that cannot be
   * pressed.
   *
   * It was observable in the shipped loot. A Frontier coin bag carries an
   * `interactable` purely so the crosshair can see it, and sets
   * `highlightable: false, pickupable: false` — its gold is paid by walking over
   * it. `RaycastInteraction` asks only whether an `interactable` component
   * exists, so a bag was a full candidate: aim at a bag standing in front of a
   * chest and the box went on the bag while E took the chest.
   *
   * A distance gate on the raycast candidate was tried first and did not fix
   * this. It made the two agree about REACH and left them disagreeing about
   * IDENTITY, which is the harder half to notice from the outside.
   *
   * The fix is structural rather than comparative: the raycast hit is handed to
   * `ProximityInteraction` as a preference among candidates already inside the
   * radius, and the outline comes from that one answer. One candidate, taken
   * from the only scanner the verb reads.
   */

  const EYE = 1.65

  interface Placed {
    id: string
    highlightable: boolean
    pickupable: boolean
    /** Metres in front of the camera. Larger is further away. */
    z: number
  }

  function wire(placed: Placed[]) {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 200)
    camera.position.set(0, EYE, 0)

    const meshes = new Map<string, THREE.Mesh>()
    const entities = placed.map((p) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), new THREE.MeshBasicMaterial())
      mesh.position.set(0, 0.2, -p.z)
      mesh.userData.entityId = p.id
      scene.add(mesh)
      meshes.set(p.id, mesh)

      const interactable = createInteractableComponent({
        interactionType: 'item',
        pickupable: p.pickupable,
        highlightable: p.highlightable,
        itemId: p.pickupable ? p.id : undefined,
        prompt: `Take ${p.id}`,
      })
      return {
        id: p.id,
        type: 'WorldItem',
        hasComponent: (n: string) => n === 'interactable',
        getComponent: (n: string) => (n === 'interactable' ? { data: interactable } : undefined),
        getPosition: () => ({ x: mesh.position.x, y: mesh.position.y, z: mesh.position.z }),
      }
    })

    const manager = new InteractionManager({
      scene,
      getCamera: () => camera,
      entityManager: { getEntities: () => entities },
      entityRenderer: { getMeshForEntity: (id: string) => meshes.get(id) ?? null },
    })

    const destroyed: string[] = []
    const pickup = new PickupSystem({
      entityManager: {
        getEntity: (id: string) => entities.find((e) => e.id === id),
        destroyEntity: (id: string) => destroyed.push(id),
      },
      interactionManager: { getProximityTarget: () => manager.getProximityTarget() },
      scene,
      getCamera: () => camera,
    })
    pickup.enable()
    let granted: string | null = null
    pickup.onPickup = (r, settle) => { granted = r.entityId; settle(true) }

    const aimAt = (id: string) => {
      camera.lookAt(meshes.get(id)!.position)
      camera.updateMatrixWorld(true)
      for (const m of meshes.values()) m.updateMatrixWorld(true)
      for (let i = 0; i < 12; i++) manager.update(0.05)
    }
    const highlightMode = () =>
      (manager as unknown as { highlight: { getCurrentMode(): string | null } })
        .highlight.getCurrentMode()
    const pressE = () => pickup.handleKeyDown({ key: 'e' } as KeyboardEvent)

    return { manager, pickup, meshes, aimAt, highlightMode, pressE, granted: () => granted, destroyed }
  }

  it('outlines the object E collects, not the object the crosshair is on', () => {
    // THE regression. The bag is nearer AND under the crosshair, so it wins both
    // the raycast and the nearest-target race — and it is the one object here
    // that cannot be taken at all. The outline must land on the chest, because
    // that is what the key press does.
    const w = wire([
      { id: 'bag', z: 1.0, highlightable: false, pickupable: false },
      { id: 'chest', z: 1.4, highlightable: true, pickupable: true },
    ])
    w.aimAt('bag')

    // The crosshair really is on the bag — asserted so this case cannot quietly
    // stop exercising the disagreement it exists to catch.
    expect(w.manager.getRaycastTarget()?.entityId).toBe('bag')
    expect(w.manager.getActiveTarget()?.entityId).toBe('chest')
    expect(w.pressE()).toBe(true)
    expect(w.granted()).toBe('chest')
    expect(w.destroyed).toEqual(['chest'])
  })

  it('never outlines an object E cannot take', () => {
    // The bag alone, in range, under the crosshair. There is no press to honour
    // it, so there is nothing for an outline to offer.
    const w = wire([{ id: 'bag', z: 1.0, highlightable: false, pickupable: false }])
    w.aimAt('bag')

    expect(w.manager.getRaycastTarget()?.entityId).toBe('bag')
    expect(w.manager.getActiveTarget()).toBeNull()
    expect(w.pressE()).toBe(false)
  })

  it('lets the crosshair choose between two things you are standing between', () => {
    // The legitimate half: preferring the aimed object is the feature, and
    // without it the nearest always wins and looking at anything is pointless.
    // The chest at 1.8 m is FURTHER than the one at 0.8 m, so a nearest-wins
    // scan would take the near one and this case fails.
    const w = wire([
      { id: 'near', z: 0.8, highlightable: true, pickupable: true },
      { id: 'far', z: 1.8, highlightable: true, pickupable: true },
    ])
    w.aimAt('far')

    expect(w.manager.getRaycastTarget()?.entityId).toBe('far')
    expect(w.manager.getActiveTarget()?.entityId).toBe('far')
    expect(w.pressE()).toBe(true)
    expect(w.granted()).toBe('far')
  })

  it('shows the reach colour on a reachable interactable', () => {
    // `HighlightMode` has three values and two of them are physgun states. With
    // the raycast as a candidate, an interactable in reach was drawn in the
    // dim blue-grey crosshair colour, because the raycast outranked the
    // proximity target and `hover` is what a non-proximity source selects. The
    // amber — and the `highlightColor` override hung off it — were unreachable.
    const w = wire([{ id: 'chest', z: 1.2, highlightable: true, pickupable: true }])
    w.aimAt('chest')

    expect(w.manager.getActiveTarget()?.entityId).toBe('chest')
    expect(w.highlightMode()).toBe('proximity')
  })

  it('still lets a physgun override outrank the proximity target', () => {
    // The case that must stay clean: PHYSGUN_HOVER is a registered override, not
    // a scanner result, so folding the crosshair into proximity must not have
    // touched it. Physgun gets the blue-grey hover colour, not the amber one.
    const w = wire([{ id: 'crate', z: 1.0, highlightable: true, pickupable: true }])
    w.aimAt('crate')
    w.manager.setOverride('physgun', 'crate', w.meshes.get('crate')!, 50)
    w.manager.update(0.05)

    expect(w.manager.getActiveTarget()).toMatchObject({ source: 'physgun', priority: 50 })
    expect(w.highlightMode()).toBe('hover')
    // And the key press is still the proximity target's, which is the whole
    // reason the override exists.
    expect(w.pressE()).toBe(true)
    expect(w.granted()).toBe('crate')
  })

  it('gives one stable answer as the crosshair sweeps across two items', () => {
    // Flicker was two winners alternating. Sweeping the aim from the near item to
    // the far one must change the answer at most once, not once per swap.
    const w = wire([
      { id: 'near', z: 1.0, highlightable: true, pickupable: true },
      { id: 'far', z: 1.5, highlightable: true, pickupable: true },
    ])

    const seen: Array<string | null> = []
    for (const aim of ['near', 'near', 'far', 'far', 'near', 'near']) {
      w.aimAt(aim)
      seen.push(w.manager.getActiveTarget()?.entityId ?? null)
    }

    expect(seen).toEqual(['near', 'near', 'far', 'far', 'near', 'near'])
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
