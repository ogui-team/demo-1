import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as bootstrapInteractionStack from '@engine/4-runtime/runtime/bootstrap/bootstrapInteractionStack'
import * as engineRuntimeApi from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi'

/**
 * THE WIRING GUARD — THE PART NO UNIT TEST CAN REACH
 * ═══════════════════════════════════════════════════
 *
 * `InteractionManager` and `PickupSystem` are perfectly well covered by
 * `InteractionChain.live.test.ts`: constructed, ticked and pressed, they work.
 * That is exactly why they stayed broken. The defect was never inside them — it
 * was that nothing on the live boot route CONSTRUCTED them, TICKED them, or put
 * the handler in the router's chain. A system that is never ticked passes every
 * behavioural test you can write about its own behaviour.
 *
 * So these assertions are about the boot path, and they are source scans. A source
 * scan is only worth having if it CAN fail, so every region extraction below
 * asserts that it actually matched something. A regex that quietly stops matching
 * — because a refactor renamed a variable, say — would otherwise turn this file
 * into a suite that passes on any input whatsoever, including the original bug.
 * That is the failure mode §3 of AGENTS.md calls out by name, and it is the
 * reason the `expect(found).toBe(true)` lines are not noise.
 */

// `__dirname` is `test/client/gameplay`, so the repo root is two levels up.
const ROOT = resolve(__dirname, '../../..')
const read = (relative: string) => readFileSync(resolve(ROOT, relative), 'utf8')

const ASSEMBLY = 'client/src/4-runtime/runtime/RuntimeAuxiliaryAssembly.ts'
const RUNTIME_BOOTSTRAP = 'client/src/4-runtime/runtime/bootstrapClientRuntime.ts'
const CORE_BOOTSTRAP = 'client/src/4-runtime/runtime/foundation/EngineBootstrapCore.ts'
const INPUT_STACK = 'client/src/4-runtime/runtime/bootstrap/bootstrapInputStack.ts'

describe('interaction stack — the module and the binder exist', () => {
  it('exports the live bootstrap', () => {
    // If this module were deleted or renamed, the systems would go back to being
    // constructed only on the unreachable full-bootstrap path — silently, because
    // nothing else in the live route asks for them.
    expect(typeof bootstrapInteractionStack.bootstrapGameplayInteractionStack).toBe('function')
  })

  it('exports the context binder the bootstrap depends on', () => {
    expect(typeof engineRuntimeApi.bindEngineInteractionStack).toBe('function')
  })
})

describe('interaction stack — the kernel still binds null, which is WHY the bootstrap exists', () => {
  it('documents the null binding rather than quietly removing it', () => {
    const source = read(CORE_BOOTSTRAP)
    // If a future change made the kernel construct these directly, this file's
    // premise is void and the reason for the separate bootstrap has to be
    // re-examined. Failing here says "revisit this", not "you broke the build".
    expect(/interactionManager:\s*null/.test(source)).toBe(true)
    expect(/pickupSystem:\s*null/.test(source)).toBe(true)
  })
})

describe('interaction stack — the runtime bootstrap calls it, and calls it FIRST', () => {
  it('constructs the interaction stack during the gameplay bootstrap', () => {
    const source = read(RUNTIME_BOOTSTRAP)
    const call = source.indexOf('bootstrapGameplayInteractionStack({')
    expect(call).toBeGreaterThan(-1)
  })

  it('runs it before the inventory stack, or the grant never attaches', () => {
    // ORDER IS LOAD-BEARING. `bootstrapGameplayInventoryStack` looks up
    // `Engine.getPickupSystem()` to attach the E-press grant and warns "Loot
    // cannot be collected this session" when it is null. Run in the other order,
    // the warning stays, `onPickup` stays null, and pressing E refuses every
    // pickup with "no onPickup handler is wired" — a correct handler, unreachable.
    const source = read(RUNTIME_BOOTSTRAP)
    const interaction = source.indexOf('bootstrapGameplayInteractionStack({')
    const inventory = source.indexOf('bootstrapGameplayInventoryStack({')
    expect(interaction).toBeGreaterThan(-1)
    expect(inventory).toBeGreaterThan(-1)
    expect(interaction).toBeLessThan(inventory)
  })
})

describe('interaction stack — the two systems are actually ticked every frame', () => {
  /**
   * Asserts a pattern is present, and that the scan found a real region to search
   * rather than silently matching nothing.
   */
  function expectTicked(relative: string, pattern: RegExp, what: string): void {
    const source = read(relative)
    // Region guard: the file must be the one we think it is. Without this, a
    // renamed file or a failed read yields '' and every pattern below is false for
    // a reason that has nothing to do with the wiring.
    expect(source.length).toBeGreaterThan(1000)
    expect(pattern.test(source)).toBe(true)
    expect(what.length).toBeGreaterThan(0)
  }

  it('ticks InteractionManager', () => {
    // Without this the manager computes no proximity target, so the E handler
    // reads null however correct it is.
    expectTicked(ASSEMBLY, /getInteractionManager\(\)\?\.update\(/, 'InteractionManager tick')
  })

  it('ticks PickupSystem', () => {
    // Without this the prompt never updates and `getDebugState().promptVisible`
    // is permanently false.
    expectTicked(ASSEMBLY, /getPickupSystem\(\)\?\.update\(/, 'PickupSystem tick')
  })

  it('ticks PhysGunSystem', () => {
    // The physgun was constructed and bound by the bootstrap but NEVER ticked
    // until 2026-12-11: held objects never followed the camera, hover never
    // refreshed, and the grab list froze at activation. "Constructed is not
    // wired, wired is not ticked" — third instance of the shape.
    expectTicked(ASSEMBLY, /getPhysGunSystem\(\)\?\.update\(/, 'PhysGunSystem tick')
  })

  it('registers the physgun as a named auxiliary system, not an inline thunk', () => {
    const source = read(ASSEMBLY)
    expect(source.length).toBeGreaterThan(1000)
    expect(/^\s*physgunSystem:\s*\{/m.test(source)).toBe(true)
  })

  it('registers both as named auxiliary systems, not as inline thunks', () => {
    // Named entries are what makes them addressable by the debug overlay. An
    // anonymous arrow inside another entry would tick identically and be
    // invisible to every diagnostic that reports on a system by name.
    const source = read(ASSEMBLY)
    expect(source.length).toBeGreaterThan(1000)
    expect(/^\s*interactionManager:\s*\{/m.test(source)).toBe(true)
    expect(/^\s*pickupSystem:\s*\{/m.test(source)).toBe(true)
  })

  it('ticks them AFTER the camera write, not before', () => {
    // Object literal order IS the tick order (EngineController iterates
    // `Object.entries` verbatim). `InteractionManager` measures proximity from
    // `camera.position` and raycasts along its forward vector, so ticking it
    // before `localCamera` detects against the previous frame's camera.
    const source = read(ASSEMBLY)
    const camera = source.indexOf('localCamera:')
    const interaction = source.indexOf('interactionManager:')
    const pickup = source.indexOf('pickupSystem:')
    const physgun = source.indexOf('physgunSystem:')
    expect(camera).toBeGreaterThan(-1)
    expect(interaction).toBeGreaterThan(camera)
    expect(pickup).toBeGreaterThan(camera)
    // The physgun sits between the camera write and the interaction manager:
    // after `localCamera` (it raycasts from the committed camera) and BEFORE
    // `interactionManager` (it registers its held/hover override first, the
    // manager resolves priorities against it second).
    expect(physgun).toBeGreaterThan(camera)
    expect(physgun).toBeLessThan(interaction)
  })
})

describe('interaction stack — the input stack fills the router slot', () => {
  it('binds the pickup system into the InputRouter', () => {
    // `InputRouter.interactionSystem` was CONSTRUCTOR-ONLY. The live route builds
    // the router before the interaction stack exists, so the chain ran
    // `physGun → undefined → …`, short-circuited, and E reached nothing.
    const source = read(INPUT_STACK)
    expect(source.length).toBeGreaterThan(1000)
    expect(/setInteractionSystem\(\s*Engine\.getPickupSystem\(\)/.test(source)).toBe(true)
  })

  it('loads before the router exists, so the setter is what makes it reachable', () => {
    const runtime = read(RUNTIME_BOOTSTRAP)
    const stack = runtime.indexOf('bootstrapGameplayInteractionStack({')
    const input = runtime.indexOf('bootstrapGameplayInputStack({')
    expect(stack).toBeGreaterThan(-1)
    expect(input).toBeGreaterThan(-1)
    // Interaction first, so by the time the input stack runs there is something
    // to hand the router.
    expect(stack).toBeLessThan(input)
  })
})

describe('interaction stack — the pickup system is ENABLED, not merely constructed', () => {
  /**
   * A FOURTH break, and the one that survived the first fix.
   *
   * `PickupSystem` gates both `update()` and `handleKeyDown()` on an `_enabled`
   * latch. Constructing it is not enough: with the latch false the system is dark
   * and `handleKeyDown` returns `false` before it reads a single component. The
   * symptom is maddening precisely because the box IS drawn —
   * `InteractionManager` has no latch and ticks unconditionally — so the game
   * visibly detects the item and silently ignores the key.
   *
   * `enable()` had exactly one caller in `client/src`:
   * `EngineLifecycleManager.enablePlayRuntimeLifecycle`, reachable only through
   * `resumeRuntimeLifecycle()` — called once, from `Engine.start()` at boot, while
   * the engine is still in `editor` mode, so it took the editor branch. A correct
   * call, reachable from nowhere on the route the app actually boots.
   */
  const BOOTSTRAP = 'client/src/4-runtime/runtime/bootstrap/bootstrapInteractionStack.ts'
  const LIFECYCLE = 'client/src/4-runtime/runtime/foundation/EngineLifecycleManager.ts'

  it('enables the pickup system in the live bootstrap', () => {
    const source = read(BOOTSTRAP)
    expect(source.length).toBeGreaterThan(1000)
    expect(/pickupSystem\.enable\(\)/.test(source)).toBe(true)
  })

  it('feeds PickupSystem the network-synchronized clock, not the local one', () => {
    // `availableAt` is a SERVER wall-clock stamp. Comparing it with the local
    // clock rejects a valid cooldown whenever the two machines disagree — and
    // the pickup gate is the one place that comparison is allowed to happen.
    // The bootstrap must inject the synchronized clock; the engine-time fallback
    // covers offline play, where there is no network sync to ask.
    const source = read(BOOTSTRAP)
    expect(source.length).toBeGreaterThan(1000)
    expect(/getSynchronizedTimeMs\(\)/.test(source)).toBe(true)
    expect(
      /now:\s*\(\)\s*=>\s*Engine\.getNetworkSyncSystem\(\)\?\.getSynchronizedTimeMs\(\)/.test(source),
    ).toBe(true)
  })

  it('enables it before handing the instance back', () => {
    // Order inside the bootstrap: the caller must receive the ENABLED instance. A
    // reordering compiles silently and reintroduces the exact bug.
    const source = read(BOOTSTRAP)
    const enabled = source.indexOf('pickupSystem.enable()')
    const returned = source.lastIndexOf('return { interactionManager, pickupSystem }')
    expect(enabled).toBeGreaterThan(-1)
    expect(returned).toBeGreaterThan(enabled)
  })

  it('does not leave the lifecycle manager as the only enabler', () => {
    // The precise shape of the miss: a correct call sitting in a function nobody
    // reaches. Asserted across BOTH files, so "the lifecycle manager enables it"
    // and "the live bootstrap enables it" have to hold at the same time — which is
    // what makes the second one a real requirement rather than a duplicate.
    const live = read(BOOTSTRAP)
    const lifecycle = read(LIFECYCLE)
    expect(live.length).toBeGreaterThan(1000)
    expect(lifecycle.length).toBeGreaterThan(1000)
    expect(/pickupSystem\.enable\(\)/.test(live)).toBe(true)
    // The lifecycle manager keeps its call — it is correct for the full-bootstrap
    // path and harmless here. What must not happen is it being the ONLY one.
    expect(/pickupSystem\?\.enable\(\)/.test(lifecycle)).toBe(true)
  })

  it('keeps the interaction tick play-gated, which is what makes enabling safe', () => {
    // The whole argument for enabling at construction rests on this: no proximity
    // target outside play mode means nothing for an enabled system to draw. Remove
    // the gate and the enable becomes a prompt in the editor, so these two have to
    // move together and the coupling belongs in a test rather than a comment.
    const source = read(ASSEMBLY)
    expect(source.length).toBeGreaterThan(1000)
    const interaction = source.indexOf('interactionManager: {')
    expect(interaction).toBeGreaterThan(-1)
    expect(/isEngineInPlayMode\(\)/.test(source.slice(interaction, interaction + 400))).toBe(true)
  })
})
