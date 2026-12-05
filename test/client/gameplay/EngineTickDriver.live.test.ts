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

import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { EngineController } from '@engine/1-kernel/core/EngineController'
import { EntityManager } from '@engine/1-kernel/core/EntityManager'
import { PlayController } from '@engine/4-runtime/runtime/foundation/PlayController'
import { initCamera } from '@engine/2-systems/render/Camera'
import { onUpdate, startGameLoop, stopGameLoop, getGameLoopStats } from '@engine/4-runtime/runtime/foundation/GameLoop'

/**
 * THE WALKING CHAIN, WITH THE REAL PARTS
 * ═══════════════════════════════════════
 *
 * The guard next door proves the LIVE boot files are wired. This file proves
 * the wiring WORKS, using the real `EngineController`, the real `EntityManager`,
 * the real `PlayController` and the real `GameLoop`.
 *
 * The chain under test, in the order production runs it:
 *
 *   keydown 'w'  →  PlayController.handleKeyDown  →  this.keys
 *                →  PlayController.getMovementInput()  →  { forward: true }
 *                →  the `multiplayerInput` auxiliary system  →  entity.setPosition
 *
 * and the frame that carries it:
 *
 *   GameLoop frame  →  the `onUpdate` subscriber  →  EngineController.update(dt)
 *                   →  the auxiliary systems  →  the movement system
 *
 * The one piece that is test-local is the auxiliary system that applies the
 * movement. Production supplies it as `multiplayerInput`
 * (`RuntimeAuxiliaryAssembly.ts`), and the guard next door pins that
 * registration — so the two files together cover the whole chain, and neither
 * of them can pass while the chain is broken.
 *
 * The negative cases are the point. A test that only asserts the happy path
 * passes against the original bug if the harness itself does the work; every
 * case below therefore also asserts the thing that must NOT happen.
 */

/** A frame of movement, applied the way `stepLocalInput` applies it. */
const SPEED = 6
const STEP = 1 / 60

interface Harness {
  entityManager: EntityManager
  engineController: EngineController
  playController: PlayController
  entityId: string
  /** The position the entity had when the harness was built. */
  start: { x: number; y: number; z: number }
}

function buildHarness(): Harness {
  const entityManager = new EntityManager({ enableLogging: false, maxEntities: 100 })
  const entity = entityManager.createEntity('LocalPlayer', {
    position: { x: 0, y: 1, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
  })

  const playController = new PlayController({ moveSpeed: SPEED })
  playController.bind(entity.id)
  playController.enable()

  const engineController = new EngineController()

  // The `multiplayerInput` auxiliary system, in the shape production registers
  // it. It reads the REAL controller's movement payload and applies it to the
  // REAL entity — the same two ends production connects.
  //
  // Forward moves along -Z, which is the engine's forward axis, so the
  // assertion below is about a coordinate that actually changed.
  engineController.registerSystems({
    entityManager,
    playController,
    auxiliarySystems: {
      multiplayerInput: {
        update: (dt: number) => {
          const movement = playController.getMovementInput()
          if (!movement.forward && !movement.backward && !movement.left && !movement.right) return
          const current = entity.getPosition()
          entity.setPosition({
            x: current.x + (movement.right ? SPEED * dt : 0) - (movement.left ? SPEED * dt : 0),
            y: current.y,
            z: current.z - (movement.forward ? SPEED * dt : 0) + (movement.backward ? SPEED * dt : 0),
          })
        },
      },
    },
  })

  // The state machine's transition table is part of the contract under test:
  // `boot` may only go to `menu`, and `menu` may go straight to `in_game` (the
  // freeplay / singleplayer bypass). So the harness walks the same path the
  // app does, rather than jumping straight to `in_game` — a jump would be
  // BLOCKED, and the controller would never enter the state whose `update()`
  // ticks the play controller at all.
  engineController.setAppState('menu')
  engineController.setAppState('in_game')
  // Runtime mode LAST. `syncGameplayActivation` enables the play controller
  // only when the state is `in_game` AND the mode is `play`, so entering the
  // state in editor mode leaves the controller disabled, and flipping the
  // mode afterwards is what turns it on.
  engineController.setRuntimeMode('play', 'test')

  return {
    entityManager,
    engineController,
    playController,
    entityId: entity.id,
    start: { ...entity.getPosition() },
  }
}

const pressW = (playController: PlayController) =>
  playController.handleKeyDown(new KeyboardEvent('keydown', { key: 'w', code: 'KeyW' }))

describe('the tick driver — the controller ticks what it was given', () => {
  it('runs an always-active system and an auxiliary system in the same update', () => {
    const controller = new EngineController()
    const order: string[] = []
    controller.registerSystems({
      entityManager: { update: () => order.push('entityManager') } as never,
      auxiliarySystems: {
        movement: { update: () => order.push('movement') },
      },
    })

    controller.update(STEP)

    expect(order).toEqual(['entityManager', 'movement'])
  })

  it('fires the entity-update bridge, which is what moves a mesh', () => {
    // `EntityManager.update` is what fires `onEntityUpdated`, and
    // `EntityRenderer`'s bridge hangs off that. With the manager unregistered
    // the entity moved and the body stayed at its spawn pose.
    const entityManager = new EntityManager({ enableLogging: false, maxEntities: 10 })
    const entity = entityManager.createEntity('LocalPlayer', { position: { x: 1, y: 2, z: 3 }, rotation: { x: 0, y: 0, z: 0 } })
    const seen: string[] = []
    entityManager.onEntityUpdated((updated) => seen.push(updated.id))

    expect(seen).toEqual([])

    entityManager.update(STEP)

    expect(seen).toEqual([entity.id])
  })
})

describe('the walking chain — the player moves when the driver ticks the controller', () => {
  it('moves the local player entity forward when W is held', () => {
    const h = buildHarness()
    pressW(h.playController)

    // The input reached the controller: the movement payload reports forward.
    expect(h.playController.getMovementInput().forward).toBe(true)

    h.engineController.update(STEP)

    const after = h.entityManager.getEntity(h.entityId)!.getPosition()
    expect(after.z).not.toBeCloseTo(h.start.z, 5)
  })

  it('does NOT move the player when the controller is never updated', () => {
    // THE NEGATIVE CASE, and the one that makes the suite worth having.
    //
    // This is the original bug reproduced exactly: the input path is intact,
    // the entity exists, the payload says "forward" — and nothing happens,
    // because the thing that applies it was never ticked.
    const h = buildHarness()
    pressW(h.playController)
    expect(h.playController.getMovementInput().forward).toBe(true)

    // No `engineController.update(STEP)`. The driver is what is missing.
    const after = h.entityManager.getEntity(h.entityId)!.getPosition()
    expect(after.z).toBeCloseTo(h.start.z, 5)
  })

  it('does not move the player when W is not held', () => {
    // The other half of the pair: movement must be CAUSED by the input, not
    // merely coincident with a tick. A harness that moved the player on every
    // frame would pass the first case and fail this one.
    const h = buildHarness()

    h.engineController.update(STEP)

    const after = h.entityManager.getEntity(h.entityId)!.getPosition()
    expect(after.z).toBeCloseTo(h.start.z, 5)
  })
})

describe('the camera follows the look, which needs the play controller to be ticked', () => {
  afterEach(() => {
    // The pointer-lock stub is PER-TEST state. Leaving it set would make the
    // next test's controller believe it is locked, and its `disable()` would
    // then call `document.exitPointerLock()`.
    ;(document as unknown as { pointerLockElement: unknown }).pointerLockElement = null
  })

  /**
   * THE THIRD BREAK.
   *
   * `playController` was registered with the controller only on the dead
   * `bootstrapEngine` path, so on the live route `PlayController.update` never
   * ran. That method is what writes the accumulated look rotation onto the
   * camera — the player could look around and the rendered view stayed fixed.
   *
   * The look rotation is changed here through the REAL pointer path
   * (`handlePointerMove`), not by reaching into a private field, because the
   * thing under test is the chain from "the mouse moved" to "the camera turned"
   * and a private-field poke would skip the first link.
   */
  function buildCameraHarness(): Harness & { camera: THREE.PerspectiveCamera } {
    // The camera has to exist BEFORE the controller is constructed: the
    // controller captures `getPerspectiveCamera()` in its constructor, and
    // `handlePointerMove` refuses to do anything without one.
    const camera = initCamera()
    const harness = buildHarness()

    // Pointer lock is what turns a mouse move into a look delta. happy-dom has
    // no pointer lock, so the element is stubbed — the controller reads
    // `document.pointerLockElement`, which is the same DOM surface the browser
    // exposes.
    //
    // Stubbed AFTER the harness is built, deliberately. The state transitions
    // the harness walks call `playController.disable()` on the way through
    // (the controller is only enabled in `in_game` + `play` mode), and
    // `disable()` calls `document.exitPointerLock()` — which happy-dom does not
    // implement. Setting the element later keeps the stub out of that path.
    ;(document as unknown as { pointerLockElement: unknown }).pointerLockElement = document.body
    return { ...harness, camera }
  }

  it('turns the camera when the look changes and the controller is ticked', () => {
    const h = buildCameraHarness()

    // One tick to settle: `PlayController.update` re-derives the pointer-lock
    // state from the DOM every frame, so this is the frame in which the
    // controller learns it is locked.
    h.engineController.update(STEP)
    const before = h.camera.rotation.y

    // The look moves. The camera does NOT — yet.
    h.playController.handlePointerMove(new MouseEvent('mousemove', { movementX: 120, movementY: 0 }))
    expect(h.camera.rotation.y).toBeCloseTo(before, 5)

    // The tick. This is the line that was missing.
    h.engineController.update(STEP)

    expect(h.camera.rotation.y).not.toBeCloseTo(before, 5)
  })

  it('leaves the camera alone when the controller is never ticked', () => {
    // The negative case, and the one that makes the case above mean something.
    const h = buildCameraHarness()
    h.engineController.update(STEP)
    const before = h.camera.rotation.y

    h.playController.handlePointerMove(new MouseEvent('mousemove', { movementX: 120, movementY: 0 }))

    // No further `engineController.update(STEP)`.
    expect(h.camera.rotation.y).toBeCloseTo(before, 5)
  })
})

describe('the tick driver — the game loop actually dispatches to onUpdate subscribers', () => {
  it('runs an onUpdate subscriber once the loop is running', async () => {
    // The last link: `onUpdate` is only a mechanism if the loop calls it.
    let ticks = 0
    const unsubscribe = onUpdate(() => { ticks += 1 })
    const before = getGameLoopStats().frameIndex

    try {
      startGameLoop()
      // Wait for real frames rather than a fixed sleep: the assertion is that
      // the loop dispatched, and a sleep would assert the clock instead.
      const deadline = Date.now() + 5000
      while (getGameLoopStats().frameIndex < before + 3 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 16))
      }
    } finally {
      unsubscribe()
      stopGameLoop()
    }

    expect(getGameLoopStats().frameIndex).toBeGreaterThanOrEqual(before + 3)
    expect(ticks).toBeGreaterThan(0)
  })

  it('stops dispatching after the subscriber unsubscribes', async () => {
    // Teardown symmetry. A driver that outlives the engine keeps ticking a
    // torn-down controller, and every `P`-cycle adds another live subscriber.
    let ticks = 0
    const unsubscribe = onUpdate(() => { ticks += 1 })
    unsubscribe()

    startGameLoop()
    const before = getGameLoopStats().frameIndex
    try {
      const deadline = Date.now() + 5000
      while (getGameLoopStats().frameIndex < before + 3 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 16))
      }
    } finally {
      stopGameLoop()
    }

    expect(ticks).toBe(0)
  })
})
