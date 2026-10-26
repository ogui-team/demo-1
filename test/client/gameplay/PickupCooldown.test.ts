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

import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { PickupSystem } from '@engine/2-systems/gameplay/systems/interaction/PickupSystem'
import { createInteractableComponent } from '@engine/2-systems/gameplay/systems/components/InteractableComponent'
import { time as engineTime } from '@engine/0-foundation/foundation/EngineGlobals'

/**
 * THE SERVER SENT THE ANSWER AND THE CLIENT THREW IT AWAY
 * ════════════════════════════════════════════════════════════════════════════
 *
 * `_placeLootDrop` stamps every drop it places with
 * `availableAt = now + PICKUP_COOLDOWN_MS` (2500 ms) and puts it in the
 * `WORLD_OBJECT_PLACE` metadata, with the comment: "Replicated so the client can
 * grey out its own prompt at the same moment the server will accept."
 *
 * The client greyed out nothing. `availableAt` appeared in exactly two places in
 * `client/src`, both on the REJECTION parser, in a field nothing read — and
 * `spawnServerDrop` attached `pickupable: true` unconditionally. So the prompt
 * appeared instantly, E sent the intent, and the server refused at
 * `ItemPickupCommands.ts:188` with `on_cooldown` → "Not ready yet."
 *
 * The UI was promising a key press the game would refuse to honour, for two and a
 * half seconds after every single drop. This is §3 from the other end: the right
 * answer was computed, serialized onto the wire, and never read.
 */

/**
 * The clock production code actually reads.
 *
 * Pinned through the ENGINE SHIM, not by stubbing `Date.now`. That distinction is
 * the test: a suite that stubbed `Date.now` would still pass if the code regressed
 * to `Date.now()`, which is precisely the determinism non-negotiable in §5 this
 * change has to respect. Pinning the shim means the shim is load-bearing here.
 */
let pinnedNow = 0
;(engineTime as unknown as { now: () => number }).now = () => pinnedNow

const NOW = 1_700_000_000_000

interface Wired {
  pickup: PickupSystem
  destroyed: string[]
  granted: () => boolean
  setNow: (ms: number) => void
  promptEl: HTMLElement | null
}

function wireUp(
  extra: Record<string, unknown> = {},
  nowMs: number = NOW,
  now?: () => number,
): Wired {
  pinnedNow = nowMs

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 200)
  camera.position.set(0, 1.6, 0)
  camera.updateMatrixWorld(true)

  const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3), new THREE.MeshBasicMaterial())
  mesh.position.set(0, 0.15, 1)
  mesh.updateMatrixWorld(true)

  const interactable = createInteractableComponent({
    interactionType: 'item',
    pickupable: true,
    highlightable: true,
    itemId: 'weapon_pistol',
    quantity: 1,
    ...extra,
  } as never)

  const destroyed: string[] = []

  // ONE component object, handed to both the entity and the proximity target —
  // because production does the same thing. `ProximityInteraction` builds its
  // `ProximityTarget` from `entity.getComponent('interactable')`, and
  // `handleKeyDown` independently re-reads that component off the entity before
  // gating. Sharing the reference here is what makes the test faithful; giving the
  // two paths separate copies would let them drift and hide a real split.
  const entity = {
    id: 'e_drop',
    getComponent: (name: string) => (name === 'interactable' ? { data: interactable } : undefined),
  }

  const pickup = new PickupSystem({
    entityManager: {
      getEntity: (id: string) => (id === 'e_drop' ? entity : undefined),
      destroyEntity: (id: string) => destroyed.push(id),
    },
    interactionManager: {
      getProximityTarget: () => ({ entityId: 'e_drop', interactable, mesh }),
    },
    scene,
    getCamera: () => camera,
    now,
  })
  pickup.enable()

  let granted = false
  pickup.onPickup = (_result, settle) => { granted = true; settle(true) }

  return {
    pickup,
    destroyed,
    granted: () => granted,
    setNow: (ms: number) => { pinnedNow = ms },
    promptEl: (pickup as unknown as { _promptEl: HTMLElement | null })._promptEl,
  }
}

describe('PickupSystem — the server cool-down gate', () => {
  it('refuses E while the drop is still cooling down, and never grants', () => {
    const w = wireUp({ availableAt: NOW + 2500 })

    const handled = w.pickup.handleKeyDown({ key: 'e' } as KeyboardEvent)

    // HANDLED, not ignored: an unhandled press falls through the router to the
    // toolbar and then to combat, so a player mashing E during a cool-down would
    // fire their weapon at the item they are trying to pick up.
    expect(handled).toBe(true)
    expect(w.granted()).toBe(false)
    expect(w.destroyed).toEqual([])
  })

  it('allows E on the millisecond the unlock time passes', () => {
    // Boundary checked on both sides. `Math.max(0, availableAt - now)` means the
    // transition is at `remaining === 0`, and an off-by-one here is either a
    // permanent lockout or a gate that never fires.
    const before = wireUp({ availableAt: NOW + 2500 })
    before.setNow(NOW + 2499)
    before.pickup.handleKeyDown({ key: 'e' } as KeyboardEvent)
    expect(before.granted()).toBe(false)

    const after = wireUp({ availableAt: NOW + 2500 })
    after.setNow(NOW + 2500)
    expect(after.pickup.handleKeyDown({ key: 'e' } as KeyboardEvent)).toBe(true)
    expect(after.granted()).toBe(true)
    expect(after.destroyed).toEqual(['e_drop'])
  })

  it('answers about the CURRENT time, not a snapshot taken when the drop spawned', () => {
    // THE regression. Gating at spawn — `pickupable: availableAt <= now` — is the
    // cheap mistake and it is permanently false: the snapshot is taken while the
    // cool-down is still running and never refreshed. Standing still must be enough.
    const w = wireUp({ availableAt: NOW + 1500 })

    w.setNow(NOW + 500)
    expect(w.pickup.cooldownRemainingMs({ availableAt: NOW + 1500 } as never)).toBe(1000)
    w.pickup.handleKeyDown({ key: 'e' } as KeyboardEvent)
    expect(w.granted()).toBe(false)

    // No key press, no movement — just time passing.
    w.setNow(NOW + 1600)
    expect(w.pickup.cooldownRemainingMs({ availableAt: NOW + 1500 } as never)).toBe(0)
    w.pickup.handleKeyDown({ key: 'e' } as KeyboardEvent)

    expect(w.granted()).toBe(true)
  })

  it('compares a server-stamped cooldown against the injected synchronized clock', () => {
    // `availableAt` is stamped with the SERVER's wall clock. The engine clock is
    // deliberately left at 0 here: if the system regresses to `engineTime.now()`,
    // the remaining time reads as ~1.7e12 ms instead of 2500, and the drop is
    // locked for decades.
    let serverNow = NOW
    const availableAt = serverNow + 2500
    const w = wireUp({ availableAt }, 0, () => serverNow)
    const target = { availableAt } as never

    expect(w.pickup.cooldownRemainingMs(target)).toBe(2500)
    w.pickup.handleKeyDown({ key: 'e' } as KeyboardEvent)
    expect(w.granted()).toBe(false)

    serverNow += 2500
    expect(w.pickup.cooldownRemainingMs(target)).toBe(0)
    w.pickup.handleKeyDown({ key: 'e' } as KeyboardEvent)
    expect(w.granted()).toBe(true)
  })

  it('treats a drop with no cool-down as immediately collectable', () => {
    // The legitimate case that must stay clean: mob chests and client-authoritative
    // local drops carry no `availableAt` at all. A gate defaulting to "wait" would
    // break every one of them.
    const w = wireUp()

    expect(w.pickup.cooldownRemainingMs({ itemId: 'x' } as never)).toBe(0)
    expect(w.pickup.handleKeyDown({ key: 'e' } as KeyboardEvent)).toBe(true)
    expect(w.granted()).toBe(true)
  })

  it('ignores a nonsensical availableAt rather than locking the drop forever', () => {
    // Remote data. `NaN < x` is false so a naive `<` check reads it as "expired",
    // but a `??` or truthiness check reads it as "blocked" — and an item that can
    // never be picked up is a soft-lock the player cannot work around.
    for (const availableAt of [NaN, Infinity, undefined, 'soon', 0]) {
      const w = wireUp({ availableAt })
      expect(w.pickup.cooldownRemainingMs({ availableAt } as never)).toBe(0)
      expect(w.pickup.handleKeyDown({ key: 'e' } as KeyboardEvent)).toBe(true)
      expect(w.granted()).toBe(true)
    }
  })

  it('never reports a negative remaining time', () => {
    // Callers compare with `> 0`, so a negative would work — until something
    // formats it. Clamped at the source rather than at each call site.
    const w = wireUp({}, NOW + 60_000)
    expect(w.pickup.cooldownRemainingMs({ availableAt: NOW } as never)).toBe(0)
  })
})

describe('PickupSystem — the prompt counts down instead of latching', () => {
  it('re-evaluates the prompt every frame while the target stays the same', () => {
    // The old `_updatePrompt` early-outed on `target.entityId === _lastPromptId`,
    // which is right for the label and wrong for availability: the prompt showed
    // "ready in 2s" and never became "press E" unless the player stepped away and
    // back. A cached "no change" is a cached ANSWER, and this one is time-dependent.
    const w = wireUp({ availableAt: NOW + 2500 })

    w.pickup.update(0.016)
    expect(w.promptEl?.textContent).toMatch(/READY IN 3s/)

    w.setNow(NOW + 1200)
    w.pickup.update(0.016)
    expect(w.promptEl?.textContent).toMatch(/READY IN 2s/)

    w.setNow(NOW + 2400)
    w.pickup.update(0.016)
    expect(w.promptEl?.textContent).toMatch(/READY IN 1s/)

    w.setNow(NOW + 2500)
    w.pickup.update(0.016)
    expect(w.promptEl?.textContent).toMatch(/\[ E \]/)
    expect(w.promptEl?.textContent).not.toMatch(/READY IN/)
  })

  it('never displays a zero-second countdown', () => {
    // `Math.ceil`, not `floor`/`round`: a countdown stuck on "0s" while the cool-down
    // still runs reads as a frozen game.
    const w = wireUp({ availableAt: NOW + 60 })
    for (const offset of [0, 20, 40, 59]) {
      w.setNow(NOW + offset)
      w.pickup.update(0.016)
      expect(w.promptEl?.textContent).not.toMatch(/READY IN 0s/)
    }
  })

  it('keeps the prompt visible while cooling down', () => {
    // Hiding it would say "there is nothing here", which is false — the item is in
    // range and real. Only the PROMISE of a key press is withdrawn.
    const w = wireUp({ availableAt: NOW + 2500 })
    w.pickup.update(0.016)
    expect(w.promptEl?.style.display).toBe('block')
  })

  it('restores normal styling once the drop is ready', () => {
    // A lingering greyed colour would make a READY drop look unready — the same
    // lie as the original bug, in the opposite direction.
    const w = wireUp({ availableAt: NOW + 2500 })
    w.pickup.update(0.016)
    expect(w.promptEl?.dataset.cooling).toBe('1')

    w.setNow(NOW + 2500)
    w.pickup.update(0.016)
    expect(w.promptEl?.dataset.cooling).toBeUndefined()
    expect(w.promptEl?.style.color).toBe('')
  })
})

describe('the replicated unlock time survives onto the component', () => {
  // The other half of the fix, and the half that was actually missing. A gate in
  // `PickupSystem` is inert if the field never arrives: `PickupSystem` resolves
  // targets by proximity and never sees the wire payload, so the `interactable`
  // component is the only thing that can carry `availableAt` across.
  it('carries availableAt through the component factory', () => {
    const component = createInteractableComponent({
      interactionType: 'item', pickupable: true, highlightable: true,
      itemId: 'weapon_pistol', availableAt: NOW + 2500,
    })
    expect(component.availableAt).toBe(NOW + 2500)
  })

  it('omits availableAt entirely when the server sent none', () => {
    // ABSENT, not `undefined`. `cooldownRemainingMs` tests
    // `typeof … === 'number'`, and a key that exists with no value is a field that
    // reads like the server said something and did not.
    const component = createInteractableComponent({
      interactionType: 'item', pickupable: true, highlightable: true, itemId: 'gold_coin',
    })
    expect('availableAt' in component).toBe(false)
  })
})
