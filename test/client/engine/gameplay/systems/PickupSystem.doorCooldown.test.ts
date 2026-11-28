// @vitest-environment happy-dom
//
// Per-door cooldown: the DOOR cools down, not the player.
//
// The requirement: a player can open many different doors very quickly, but a
// single door cannot be re-toggled until its own cooldown elapses. The timestamp
// therefore lives on the door's own interactable state, and the gate is in
// PickupSystem (the interaction initiator) — never on the player.

import { describe, expect, it } from 'vitest'
import { PickupSystem } from '@engine/gameplay/systems/interaction/PickupSystem'

interface DoorHarness {
  system: PickupSystem
  setNow: (t: number) => void
  addDoor: (id: string, cooldownMs: number) => void
  target: (id: string | null) => void
  isOpen: (id: string) => boolean
}

function makeDoorHarness(): DoorHarness {
  let now = 1000
  let proximity: string | null = null
  const entities = new Map<string, { type: string; interactionType: string; pickupable: boolean; prompt: string; door: { open: boolean; cooldownMs: number; promptClosed: string; promptOpen: string } }>()

  const system = new PickupSystem({
    entityManager: {
      getEntity: (id: string) => {
        if (!entities.has(id)) return undefined
        return { getComponent: (name: string) => (name === 'interactable' ? { data: entities.get(id) } : undefined) }
      },
      destroyEntity: () => {},
    },
    interactionManager: {
      getProximityTarget: () => (proximity ? { entityId: proximity, interactable: entities.get(proximity) as never } : null),
    },
    now: () => now,
  } as never)
  system.enable()

  return {
    system,
    setNow: (t) => { now = t },
    addDoor: (id, cooldownMs) => entities.set(id, {
      type: 'interactable', interactionType: 'door', pickupable: false, highlightable: true, prompt: 'Open',
      door: { open: false, cooldownMs, promptClosed: 'Open', promptOpen: 'Close' },
    }),
    target: (id) => { proximity = id },
    isOpen: (id) => entities.get(id)?.door.open === true,
  }
}

const pressE = (system: PickupSystem) => system.handleKeyDown({ key: 'e' } as KeyboardEvent)

describe('PickupSystem — per-door cooldown', () => {
  it('gates the door, not the player: re-press ignored, a different door opens at once', () => {
    const h = makeDoorHarness()
    h.addDoor('doorA', 1000)
    h.addDoor('doorB', 1000)

    h.target('doorA')
    expect(pressE(h.system)).toBe(true)
    expect(h.isOpen('doorA')).toBe(true)

    // Immediate re-press on A is swallowed by A's cooldown (still open, not closed).
    pressE(h.system)
    expect(h.isOpen('doorA')).toBe(true)

    // The player opens B immediately — B's own clock is free.
    h.target('doorB')
    expect(pressE(h.system)).toBe(true)
    expect(h.isOpen('doorB')).toBe(true)

    // After A's cooldown elapses, A toggles again (this time closes).
    h.target('doorA')
    h.setNow(1000 + 1500)
    expect(pressE(h.system)).toBe(true)
    expect(h.isOpen('doorA')).toBe(false)
  })

  it('a door with no cooldown toggles freely', () => {
    const h = makeDoorHarness()
    h.addDoor('doorC', 0)
    h.target('doorC')
    expect(pressE(h.system)).toBe(true)
    expect(h.isOpen('doorC')).toBe(true)
    expect(pressE(h.system)).toBe(true)
    expect(h.isOpen('doorC')).toBe(false)
  })

  it('ignores auto-repeat keydown (holding E must not re-toggle)', () => {
    const h = makeDoorHarness()
    h.addDoor('doorD', 0)
    h.target('doorD')
    expect(pressE(h.system)).toBe(true) // opens
    const repeat = h.system.handleKeyDown({ key: 'e', repeat: true } as KeyboardEvent)
    expect(repeat).toBe(false)
    expect(h.isOpen('doorD')).toBe(true) // still open — the repeat was ignored
  })
})