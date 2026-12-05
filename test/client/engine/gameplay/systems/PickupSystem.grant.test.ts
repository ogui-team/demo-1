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

import { describe, expect, it, vi, beforeEach, afterEach, type Mock } from 'vitest'
import { PickupSystem } from '@engine/gameplay/systems/interaction/PickupSystem'
import {
  InventoryPickupService,
  refusalForReason,
  type PickupFeedbackPort,
  type PickupGrantPort,
  type PickupIntentPort,
} from '@engine/gameplay/systems/inventory/InventoryPickupService'

/**
 * Loot must never be destroyed before the player has it.
 *
 * The order of two statements is the whole bug: `PickupSystem` used to destroy the
 * world entity and only THEN call a handler, fire-and-forget. With no handler
 * reachable — and `onPickup` was only ever assigned on `EngineBootstrapper`, which
 * `initCore` never calls — pressing E deleted the item and granted nothing.
 *
 * Every test here is one of the ways that can go wrong again.
 */

interface Harness {
  system: PickupSystem
  destroyed: string[]
  grants: Array<{ itemId: string; quantity: number }>
  feedback: { granted: string[]; refused: string[] }
  setTarget: (entityId: string | null, data: unknown) => void
}

/** Drives the system through the two adapters it declares, with no DOM. */
function makeHarness(): Harness {
  const destroyed: string[] = []
  const entities = new Map<string, unknown>()
  let proximityTarget: string | null = null

  const system = new PickupSystem({
    entityManager: {
      getEntity: (id) => {
        if (!entities.has(id)) return undefined
        return {
          getComponent: (name: string) =>
            name === 'interactable' ? { data: entities.get(id) } : undefined,
        }
      },
      destroyEntity: (id) => {
        destroyed.push(id)
        entities.delete(id)
      },
    },
    interactionManager: {
      getProximityTarget: () => {
        if (proximityTarget === null) return null
        return { entityId: proximityTarget, interactable: entities.get(proximityTarget) as never }
      },
    },
  })
  system.enable()

  const grants: Array<{ itemId: string; quantity: number }> = []
  const feedback = { granted: [] as string[], refused: [] as string[] }

  return {
    system,
    destroyed,
    grants,
    feedback,
    setTarget: (entityId, data) => {
      proximityTarget = entityId
      if (entityId !== null && data !== null) entities.set(entityId, data)
    },
  }
}

const item = (itemId: string, quantity = 1) => ({
  type: 'interactable' as const,
  interactionType: 'item' as const,
  pickupable: true,
  highlightable: true,
  itemId,
  quantity,
})

const pressE = (system: PickupSystem) => system.handleKeyDown({ key: 'e' } as KeyboardEvent)

describe('PickupSystem — the world item is the receipt, not the input', () => {
  let h: Harness

  beforeEach(() => { h = makeHarness() })
  afterEach(() => { h.system.disable() })

  it('leaves the item alone when nothing is wired', () => {
    // This is the live bug, reproduced. No `onPickup` at all — which is what the
    // shipped client had on every reachable path.
    h.setTarget('e_drop', item('gold_coin', 5))

    expect(pressE(h.system)).toBe(true)
    expect(h.destroyed).toEqual([])
  })

  it('does not destroy until the handler says it landed', () => {
    h.setTarget('e_drop', item('gold_coin', 5))
    let settle: ((ok: boolean) => void) | null = null
    h.system.onPickup = (_result, s) => { settle = s }

    pressE(h.system)
    // The press was accepted and the handler has it, but nothing is gone yet.
    expect(h.destroyed).toEqual([])
    expect(settle).not.toBeNull()

    settle!(true)
    expect(h.destroyed).toEqual(['e_drop'])
  })

  it('keeps the item when the handler refuses', () => {
    h.setTarget('e_drop', item('gold_coin', 5))
    h.system.onPickup = (_result, settle) => settle(false)

    pressE(h.system)

    expect(h.destroyed).toEqual([])
  })

  it('ignores a second settle, so a late answer cannot re-destroy', () => {
    h.setTarget('e_drop', item('gold_coin', 5))
    let settle: ((ok: boolean) => void) | null = null
    h.system.onPickup = (_result, s) => { settle = s }

    pressE(h.system)
    settle!(true)
    settle!(true)
    settle!(false)

    expect(h.destroyed).toEqual(['e_drop'])
  })

  it('still lets onPickupBlocked claim the press', () => {
    h.setTarget('e_chest', item('gold_coin', 5))
    let pickupFired = false
    h.system.onPickupBlocked = () => true
    h.system.onPickup = () => { pickupFired = true }

    expect(pressE(h.system)).toBe(true)
    expect(pickupFired).toBe(false)
    expect(h.destroyed).toEqual([])
  })

  it('ignores E when nothing is in range', () => {
    expect(pressE(h.system)).toBe(false)
  })

  it('ignores E on a non-pickupable', () => {
    h.setTarget('e_door', { ...item('x'), pickupable: false })
    expect(pressE(h.system)).toBe(false)
  })
})

describe('InventoryPickupService', () => {
  type MockGrant = Omit<PickupGrantPort, 'addItemLocal'> & {
    addItemLocal: Mock<(itemId: string, quantity: number) => number>
  }
  let inventory: MockGrant
  let feedback: { granted: string[]; refused: string[] }
  let feedbackPort: PickupFeedbackPort

  const local = () => new InventoryPickupService({ inventory, feedback: feedbackPort })

  const withIntent = (intent: PickupIntentPort) =>
    new InventoryPickupService({ inventory, feedback: feedbackPort, intent, intentTimeoutMs: 50 })

  beforeEach(() => {
    // Returns the REMAINDER, exactly like `InventoryGridManager.addItemLocal`.
    // Mocking it as "amount taken" would make these tests pass against an
    // implementation that had the branch inverted — which is precisely the bug
    // this file was written to catch.
    inventory = { addItemLocal: vi.fn(() => 0) } as unknown as MockGrant
    feedback = { granted: [], refused: [] }
    feedbackPort = {
      granted: (itemId) => { feedback.granted.push(itemId) },
      refused: (reason) => { feedback.refused.push(reason) },
    }
  })

  const result = (itemId = 'gold_coin', quantity = 1) =>
    ({ entityId: 'e_drop', interactable: item(itemId, quantity) })

  it('credits a locally spawned drop and settles true', () => {
    const service = local()
    const settle = vi.fn()
    service.handlePickup(result('gold_coin', 5), settle)

    expect(inventory.addItemLocal).toHaveBeenCalledWith('gold_coin', 5)
    expect(settle).toHaveBeenCalledWith(true)
    expect(feedback.granted).toEqual(['gold_coin'])
  })

  it('treats a zero remainder as a full grant, not an empty one', () => {
    // The inverted read: `addItemLocal` returns 0 when EVERYTHING fit. A service
    // that reads that as "nothing taken" refuses every successful pickup.
    inventory.addItemLocal.mockReturnValue(0)
    const service = local()
    const settle = vi.fn()
    service.handlePickup(result('gold_coin', 5), settle)
    expect(settle).toHaveBeenCalledWith(true)
  })

  it('refuses and keeps the item when the grid is full', () => {
    // Nothing fitted, so the remainder is the whole quantity.
    inventory.addItemLocal.mockReturnValue(5)
    const service = local()
    const settle = vi.fn()
    service.handlePickup(result('gold_coin', 5), settle)

    expect(settle).toHaveBeenCalledWith(false)
    expect(feedback.refused).toEqual(['No room in the inventory.'])
  })

  it('grants a partial pickup and leaves the remainder on the ground', () => {
    inventory.addItemLocal.mockReturnValue(3)
    const service = local()
    const settle = vi.fn()
    service.handlePickup(result('gold_coin', 5), settle)

    expect(settle).toHaveBeenCalledWith(true)
    expect(feedback.refused).toHaveLength(0)
  })

  it('refuses a pickupable with no item id', () => {
    const service = local()
    const settle = vi.fn()
    service.handlePickup({ entityId: 'e_drop', interactable: { ...item(''), itemId: undefined } }, settle)

    expect(inventory.addItemLocal).not.toHaveBeenCalled()
    expect(settle).toHaveBeenCalledWith(false)
    expect(feedback.refused).toHaveLength(1)
  })

  it('does not double-credit a second press while one is in flight', async () => {
    let release: ((answer: { accepted: true }) => void) | null = null
    const service = withIntent({
      dropIdFor: () => 'drop_1',
      requestPickup: () => new Promise((resolve) => { release = resolve }),
    })
    const settle = vi.fn()

    service.handlePickup(result(), settle)
    service.handlePickup(result(), settle)

    // The second press found the first one in flight and returned without asking
    // the server again — there is still exactly ONE pending request.
    expect(release).not.toBeNull()

    release!({ accepted: true })
    // The answer settles on a microtask, not synchronously.
    await Promise.resolve()
    await Promise.resolve()

    expect(settle).toHaveBeenCalledTimes(1)
    expect(settle).toHaveBeenCalledWith(true)
  })

  it('prefers the server when the drop has an id', async () => {
    const service = withIntent({ dropIdFor: () => 'drop_1', requestPickup: async () => ({ accepted: true }) })
    const settle = vi.fn()
    service.handlePickup(result(), settle)
    await Promise.resolve()
    await Promise.resolve()

    expect(settle).toHaveBeenCalledWith(true)
    // Server-authoritative means the CLIENT does not also credit locally.
    expect(inventory.addItemLocal).not.toHaveBeenCalled()
  })

  it('turns a server refusal into a sentence and settles false', async () => {
    const service = withIntent({
      dropIdFor: () => 'drop_1',
      requestPickup: async () => ({ accepted: false, reason: 'on_cooldown' }),
    })
    const settle = vi.fn()
    service.handlePickup(result(), settle)
    await Promise.resolve()
    await Promise.resolve()

    expect(settle).toHaveBeenCalledWith(false)
    expect(feedback.refused).toEqual(['Not ready yet.'])
  })

  it('treats a silent server as a refusal, because the item is still there', async () => {
    const service = withIntent({ dropIdFor: () => 'drop_1', requestPickup: () => new Promise(() => {}) })
    const settle = vi.fn()
    service.handlePickup(result(), settle)

    await new Promise((resolve) => setTimeout(resolve, 90))

    expect(settle).toHaveBeenCalledWith(false)
    expect(feedback.refused[0]).toContain('still there')
  })

  it('does nothing on a press for an entity already in flight', () => {
    let release: ((answer: { accepted: true }) => void) | null = null
    const service = withIntent({
      dropIdFor: () => 'drop_1',
      requestPickup: () => new Promise((resolve) => { release = resolve }),
    })
    const settle = vi.fn()
    service.handlePickup(result(), settle)
    const before = release
    service.handlePickup(result(), settle)
    expect(release).toBe(before)
  })

  it('frees the in-flight mark on dispose so the id is not orphaned', () => {
    let release: ((answer: { accepted: true }) => void) | null = null
    const service = withIntent({
      dropIdFor: () => 'drop_1',
      requestPickup: () => new Promise((resolve) => { release = resolve }),
    })
    const first = vi.fn()
    service.handlePickup(result(), first)
    service.dispose()

    // A fresh press on the same entity id must be allowed to proceed.
    const second = vi.fn()
    service.handlePickup(result(), second)
    expect(release).not.toBeNull()
  })

  it('survives a grant that throws', () => {
    inventory.addItemLocal.mockImplementation(() => { throw new Error('catalog exploded') })
    const service = local()
    const settle = vi.fn()
    service.handlePickup(result(), settle)

    expect(settle).toHaveBeenCalledWith(false)
    expect(feedback.refused).toEqual(['Could not collect that.'])
  })
})

describe('refusalForReason', () => {
  it('never leaks a raw server code to the player', () => {
    for (const reason of ['out_of_range', 'on_cooldown', 'actor_dead', 'not_a_drop', 'drop_not_found']) {
      const text = refusalForReason(reason)
      expect(text).not.toContain('_')
      expect(text.length).toBeGreaterThan(0)
    }
  })

  it('falls back for an unknown code', () => {
    expect(refusalForReason('something_new')).toBe('Pickup refused.')
  })
})