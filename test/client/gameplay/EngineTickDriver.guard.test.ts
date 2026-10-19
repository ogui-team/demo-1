import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * THE TICK DRIVER GUARD
 * ═════════════════════
 *
 * The player could not walk. Not "walked oddly", not "jittered": the entity did
 * not move, in singleplayer, with no network in the picture.
 *
 * It was THREE breaks, each of which reproduces the same symptom on its own:
 *
 *   1. NO DRIVER. The live boot path (`bootstrapCoreEngine`) registered an
 *      `onRender` callback and no `onUpdate` one. `EngineController.update` is
 *      the only per-frame entry point for the systems registered with it, so
 *      nothing it owns was ticked — including the `multiplayerInput` auxiliary
 *      system that applies local movement. `onUpdate` and `updateGlobalSunlight`
 *      were IMPORTED by the file and used nowhere: the fossil of the deleted
 *      block, and the reason the break was invisible.
 *
 *   2. NO ENTITY MANAGER. `entityManager` was registered with the controller
 *      only on `bootstrapEngine` — the path reachable solely through
 *      `Engine.init()`, which has no call site. So `EntityManager.update` never
 *      fired `onEntityUpdated`, so `EntityRenderer`'s bridge never ran, so the
 *      entity moved and the MESH stayed at its spawn pose.
 *
 *   3. NO PLAY CONTROLLER. Same story, same dead path. `PlayController.update`
 *      is what writes the accumulated look rotation onto the camera, so the
 *      player moved while the view stayed fixed.
 *
 * WHY THIS FILE IS A SOURCE SCAN
 * ───────────────────────────────
 * `bootstrapCoreEngine` cannot be booted under vitest: it constructs a WebGL
 * renderer, and happy-dom has no WebGL. So the wiring cannot be observed by
 * running it — only by reading it. That makes the scan's BLIND SPOTS the whole
 * risk, and every region extraction below asserts that it actually matched
 * something. A scan that quietly stops matching — because a refactor renamed a
 * variable — would otherwise leave this file green on any input whatsoever,
 * including the original bug. That is the "the test that can't fail" shape
 * AGENTS.md §3 calls out by name.
 *
 * Every assertion below names a LIVE file. `EngineBootstrapper.ts` is the dead
 * path and this suite deliberately does NOT read it for the registrations: a
 * scan that matched the dead path would pass against the bug, which is the
 * exact mistake that let the break survive.
 */

const ROOT = resolve(__dirname, '../../..')
const read = (relative: string) => readFileSync(resolve(ROOT, relative), 'utf8')

const CORE_BOOTSTRAP = 'client/src/4-runtime/runtime/foundation/EngineBootstrapCore.ts'
const INPUT_STACK = 'client/src/4-runtime/runtime/bootstrap/bootstrapInputStack.ts'
const CONTROLLER = 'client/src/1-kernel/core/EngineController.ts'
const ASSEMBLY = 'client/src/4-runtime/runtime/RuntimeAuxiliaryAssembly.ts'

/**
 * Extract the body of a `registerSystems({ ... })` call.
 *
 * Returns `null` when the call is not present. The caller asserts on the
 * RESULT, so a missing registration is a failure rather than a silently
 * skipped check.
 */
function extractRegisterSystemsBody(source: string, label: string): string | null {
  const start = source.indexOf(`registerSystems({`)
  if (start === -1) return null
  // Walk braces from the opening one to find the end of the call's argument.
  let depth = 0
  let end = -1
  for (let i = start + 'registerSystems('.length; i < source.length; i++) {
    const ch = source[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) {
        end = i
        break
      }
    }
  }
  if (end === -1) return null
  const body = source.slice(start, end + 1)
  // The label is only used to make a failure readable.
  return body.includes(label) ? body : body
}

/** Extract the body of the FIRST `onUpdate((...) => { ... })` registration. */
function extractOnUpdateBody(source: string): string | null {
  const start = source.indexOf('onUpdate(')
  if (start === -1) return null
  const arrow = source.indexOf('=>', start)
  if (arrow === -1) return null
  const brace = source.indexOf('{', arrow)
  if (brace === -1) return null
  let depth = 0
  for (let i = brace; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}') {
      depth--
      if (depth === 0) return source.slice(brace, i + 1)
    }
  }
  return null
}

describe('the tick driver — the live boot path registers an onUpdate subscriber', () => {
  it('the core bootstrap file is the one being scanned', () => {
    // The region guard. A renamed file or a failed read yields '' and every
    // pattern below is false for a reason that has nothing to do with the
    // wiring.
    const source = read(CORE_BOOTSTRAP)
    expect(source.length).toBeGreaterThan(1000)
    expect(source).toContain('export function bootstrapCoreEngine')
  })

  it('registers an onUpdate subscriber that drives the controller', () => {
    const source = read(CORE_BOOTSTRAP)
    const body = extractOnUpdateBody(source)
    // The region guard: the extraction must have found a real block.
    expect(body).not.toBeNull()
    expect(body).toContain('engineController.update(')
  })

  it('drives the sun-follow from the same subscriber', () => {
    // The same block, for the same reason. `updateGlobalSunlight` was imported
    // by this file and used nowhere; it is the other half of the deleted
    // block, and a driver that ticks the controller but not the sun would leave
    // the world's key light frozen at the origin.
    const source = read(CORE_BOOTSTRAP)
    const body = extractOnUpdateBody(source)
    expect(body).not.toBeNull()
    expect(body).toContain('updateGlobalSunlight(')
  })

  it('unsubscribes the driver on teardown', () => {
    // A driver that outlives the engine would keep ticking a torn-down
    // controller — every `P`-cycle would add another live subscriber.
    const source = read(CORE_BOOTSTRAP)
    const unsub = source.indexOf('cleanupCallbacks.push(updateUnsub)')
    expect(unsub).toBeGreaterThan(-1)
  })
})

describe('the tick driver — the live path registers the systems the driver ticks', () => {
  it('registers the entity manager with the controller, in the LIVE bootstrap', () => {
    // NOT in `EngineBootstrapper.ts`. That file registers it too, and a scan
    // that accepted either would pass against the bug.
    const source = read(CORE_BOOTSTRAP)
    const body = extractRegisterSystemsBody(source, 'entityManager')
    expect(body).not.toBeNull()
    expect(body).toContain('entityManager')
  })

  it('registers the network manager and the rendering pipeline alongside it', () => {
    // The dead path registered all three. `networkManager` drives the periodic
    // local-state send and the remote-player interpolation; `renderingPipeline`
    // advances the shockwave and blood-splat clocks, which are render-LENGTH
    // effects and were frozen without it.
    const source = read(CORE_BOOTSTRAP)
    const body = extractRegisterSystemsBody(source, 'entityManager')
    expect(body).not.toBeNull()
    expect(body).toContain('networkManager')
    expect(body).toContain('renderingPipeline')
  })

  it('registers the play controller in the input stack, where it is constructed', () => {
    // `playController` is built by `bootstrapGameplayInputStack`, so that is
    // where it is registered. A registration somewhere else is a second place
    // to forget.
    const source = read(INPUT_STACK)
    const body = extractRegisterSystemsBody(source, 'playController')
    expect(body).not.toBeNull()
    expect(body).toContain('playController')
  })

  it('registers the editor controller in the same call', () => {
    // The editor camera has to keep working. The registration grew from one
    // entry to two, and a test that only asserted "a registration exists"
    // would have passed before and after the change without noticing which
    // one was lost.
    const source = read(INPUT_STACK)
    const body = extractRegisterSystemsBody(source, 'playController')
    expect(body).not.toBeNull()
    expect(body).toContain('editorController')
  })

  it('reports the case where there is no controller to register with', () => {
    // The skip is LOUD. A quiet skip reads as "registered" in a review and in
    // the console, and the symptom it produces — a camera that does not
    // respond — has no obvious cause.
    //
    // The assertion is on the CALL, not on the message text. A guard that only
    // looks for the words would still pass with the call replaced by
    // something harmless that happens to mention them — which is the "the test
    // that cannot fail" shape, one level down.
    const source = read(INPUT_STACK)
    expect(/console\.warn\([\s\S]{0,200}EngineController unavailable/.test(source)).toBe(true)
  })
})

describe('the tick driver — the systems that apply movement are registered as auxiliary systems', () => {
  it('registers the multiplayer input system', () => {
    // `multiplayerInput` is the auxiliary system that reads
    // `PlayController.getMovementInput()` and applies it. It was registered
    // correctly all along — on a controller that was never ticked. Pinning it
    // here means a rename that breaks walking again has to break THIS test
    // too, rather than only the browser.
    const source = read(ASSEMBLY)
    expect(source.length).toBeGreaterThan(1000)
    expect(/multiplayerInput:\s*\{/.test(source)).toBe(true)
  })
})

describe('the tick driver — the order the controller ticks in is load-bearing', () => {
  /**
   * TWO WRITERS OF ONE MAPPING.
   *
   * `EntityRenderer.updateMeshForEntity` writes the mesh's Euler rotation from
   * the ECS transform. `DummyEnemyVisualSync` writes the mesh's QUATERNION,
   * because a mob's rendered orientation is a composition — authoritative yaw,
   * cornering lean, terrain alignment — that no Euler can express. three.js
   * keeps `rotation` and `quaternion` in sync, so whichever writes last wins,
   * and a bridge write after the synchroniser would flatten every mob's lean.
   *
   * The order that protects it is structural: `EngineController.update` ticks
   * its always-active systems (`entityManager` among them) BEFORE its
   * auxiliary systems (`dummyEnemySystem` among them). A reorder compiles
   * silently and turns every mob into a walker that does not lean.
   */

  /**
   * The body of `EngineController.update`.
   *
   * Scoped to the method on purpose. `_cachedAuxEntries` also appears in
   * `registerSystems`, where the cache is BUILT — a scan over the whole file
   * would find that occurrence first and compare the wrong two positions, and
   * the assertion would pass for a reason that has nothing to do with the tick
   * order. That is the "the scanned region must have matched" rule applied to
   * a region that matched the wrong thing.
   */
  function extractUpdateBody(source: string): string | null {
    const start = source.indexOf('update(dt: number): void {')
    if (start === -1) return null
    const brace = source.indexOf('{', start)
    let depth = 0
    for (let i = brace; i < source.length; i++) {
      if (source[i] === '{') depth++
      else if (source[i] === '}') {
        depth--
        if (depth === 0) return source.slice(brace, i + 1)
      }
    }
    return null
  }

  it('ticks the always-active systems before the auxiliary loop', () => {
    const source = read(CONTROLLER)
    expect(source.length).toBeGreaterThan(1000)
    const body = extractUpdateBody(source)
    // The region guard: the extraction must have found the real method.
    expect(body).not.toBeNull()
    const alwaysActive = body!.indexOf("this._safeUpdate('entityManager'")
    const auxLoop = body!.indexOf('this._cachedAuxEntries')
    expect(alwaysActive).toBeGreaterThan(-1)
    expect(auxLoop).toBeGreaterThan(-1)
    expect(alwaysActive).toBeLessThan(auxLoop)
  })

  it('keeps the auxiliary loop after the state-dependent block', () => {
    // The auxiliary systems are last, so an auxiliary system always observes
    // the frame the always-active systems produced. The same ordering claim,
    // from the other side.
    const source = read(CONTROLLER)
    const body = extractUpdateBody(source)
    expect(body).not.toBeNull()
    const stateBlock = body!.indexOf('switch (this._state)')
    const auxLoop = body!.indexOf('this._cachedAuxEntries')
    expect(stateBlock).toBeGreaterThan(-1)
    expect(auxLoop).toBeGreaterThan(stateBlock)
  })
})
