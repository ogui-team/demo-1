/**
 * ItemPickupCommands — the loot rules, and the ordering that protects them.
 *
 * The case that matters most is the last one: a failed credit must NOT consume
 * the drop. Get that backwards and a server-side inventory error silently eats
 * every player's loot, which is the worst failure mode in this file.
 */

import { describe, expect, it, vi } from 'vitest'
import {
  buildLootChestParts,
  buildLootChestRenderData,
  LOOT_CHEST_BOUNDS,
  LOOT_CHEST_COLOR,
} from '@shared/contracts'
import {
  buildDropWorldObject,
  InMemoryDropPickupStore,
  PICKUP_RANGE_METERS,
  resolveItemPickup,
  type ItemPickupStore,
} from '../../server/src/gameplay/ItemPickupCommands'

const COOLDOWN_MS = 2500

function makeStore(): ItemPickupStore & { store: InMemoryDropPickupStore } {
  const store = new InMemoryDropPickupStore()
  return Object.assign(store, { store })
}

function setup(options: {
  creditSucceeds?: boolean
  playerPosition?: { x: number; y: number; z: number }
  dropPosition?: { x: number; y: number; z: number }
  dead?: boolean
  now?: number
  cooldownMs?: number
} = {}) {
  const now = options.now ?? 10_000
  const dropPosition = options.dropPosition ?? { x: 0, y: 0, z: 0 }
  const store = makeStore()
  store.registerDrop('drop_1', 'gold_small', 5, now, options.cooldownMs ?? COOLDOWN_MS)

  const creditItem = vi.fn(() => options.creditSucceeds ?? true)

  return {
    store,
    creditItem,
    now,
    options: {
      store,
      actor: {
        id: 'player_1',
        position: options.playerPosition ?? { x: 1, y: 0, z: 0 },
        dead: options.dead ?? false,
      },
      request: { playerId: 'player_1', dropId: 'drop_1', now },
      isDrop: (id: string) => store.getDrop(id) !== undefined,
      getDropPosition: () => dropPosition,
      distanceBetween: (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) =>
        Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z),
      creditItem,
    },
  }
}

describe('resolveItemPickup acceptance', () => {
  it('accepts an in-range pickup after the cooldown', () => {
    const { options, now } = setup()
    const result = resolveItemPickup({
      ...options,
      request: { ...options.request, now: now + COOLDOWN_MS },
    })

    expect(result.accepted).toBe(true)
    if (result.accepted) {
      expect(result.itemId).toBe('gold_small')
      expect(result.quantity).toBe(5)
    }
  })

  it('consumes the drop', () => {
    const { options, now, store } = setup()
    resolveItemPickup({ ...options, request: { ...options.request, now: now + COOLDOWN_MS } })
    expect(store.getDrop('drop_1')?.consumedBy).toBe('player_1')
  })
})

describe('resolveItemPickup refusals', () => {
  it('refuses during the cooldown and says when it ends', () => {
    const { options, now } = setup()
    const result = resolveItemPickup({
      ...options,
      request: { ...options.request, now: now + 100 },
    })

    expect(result.accepted).toBe(false)
    if (!result.accepted) {
      expect(result.reason).toBe('on_cooldown')
      // "When", not just "no" — the client greys out its prompt to match.
      expect(result.availableAt).toBe(now + COOLDOWN_MS)
    }
  })

  it('refuses a second player from the same drop', () => {
    const { options, now, store } = setup()
    resolveItemPickup({ ...options, request: { ...options.request, now: now + COOLDOWN_MS } })

    const second = resolveItemPickup({
      ...options,
      actor: { id: 'player_2', position: { x: 1, y: 0, z: 0 }, dead: false },
      request: { playerId: 'player_2', dropId: 'drop_1', now: now + COOLDOWN_MS },
    })

    expect(second.accepted).toBe(false)
    // Never 'on_cooldown' for an already-looted corpse: telling a player to
    // wait for an item that is already gone is worse than useless. Reported as
    // its own `already_taken` reason now that credit failures split out too.
    if (!second.accepted) expect(second.reason).toBe('already_taken')
    expect(store.getDrop('drop_1')?.consumedBy).toBe('player_1')
  })

  it('refuses beyond pickup range', () => {
    const { options, now } = setup({ playerPosition: { x: 100, y: 0, z: 0 } })
    const result = resolveItemPickup({
      ...options,
      request: { ...options.request, now: now + COOLDOWN_MS },
    })

    expect(result.accepted).toBe(false)
    if (!result.accepted) expect(result.reason).toBe('out_of_range')
  })

  it('refuses a dead player', () => {
    const { options, now } = setup({ dead: true })
    const result = resolveItemPickup({
      ...options,
      request: { ...options.request, now: now + COOLDOWN_MS },
    })

    expect(result.accepted).toBe(false)
    if (!result.accepted) expect(result.reason).toBe('actor_dead')
  })

  it('refuses a drop that is not a drop', () => {
    const { options, now } = setup()
    const result = resolveItemPickup({
      ...options,
      isDrop: () => false,
      request: { ...options.request, now: now + COOLDOWN_MS },
    })

    expect(result.accepted).toBe(false)
    // Distinct from out_of_range, so the debug message is useful: pointing at
    // a crate should say "that is not loot", not "too far away".
    if (!result.accepted) expect(result.reason).toBe('not_a_drop')
  })

  it('refuses an unknown drop id', () => {
    const { options, now } = setup()
    const result = resolveItemPickup({
      ...options,
      request: { playerId: 'player_1', dropId: 'drop_missing', now: now + COOLDOWN_MS },
    })

    expect(result.accepted).toBe(false)
    if (!result.accepted) expect(result.reason).toBe('not_a_drop')
  })

  it('does NOT consume the drop when the credit fails', () => {
    // The failure mode this whole ordering exists to prevent. A server-side
    // inventory error must not silently eat the player's loot.
    const { options, now, store, creditItem } = setup({ creditSucceeds: false })
    const result = resolveItemPickup({
      ...options,
      request: { ...options.request, now: now + COOLDOWN_MS },
    })

    expect(result.accepted).toBe(false)
    expect(creditItem).toHaveBeenCalled()
    // The item is still on the ground and still pickable later.
    expect(store.getDrop('drop_1')?.consumedBy).toBeNull()
  })
})

describe('buildDropWorldObject', () => {
  it('carries the item and quantity in metadata', () => {
    const drop = buildDropWorldObject('drop_1', 'gold_small', 5, { x: 1, y: 2, z: 3 }, 12_500)

    expect(drop.id).toBe('drop_1')
    expect(drop.entityType).toBe('pickup')
    expect(drop.metadata).toMatchObject({
      kind: 'loot_drop',
      itemId: 'gold_small',
      quantity: 5,
      availableAt: 12_500,
    })
  })

  it('renders as the shared composite chest, not a placeholder box', () => {
    // THE regression this locks: the server emitted a plain 0.35 m gold box
    // while the client's singleplayer chest had been a four-part composite for
    // months — one mapping, two copies, each side's fix invisible to the
    // other. The deep-equal against the SHARED builder is the single-source
    // assertion: this payload must be exactly what both ends agreed on, so a
    // revert to an inline box (or to any other shape) fails here.
    const drop = buildDropWorldObject('drop_1', 'gold_small', 1, { x: 0, y: 0, z: 0 }, 0)

    expect(drop.renderData.meshType).toBe('composite')
    expect(drop.renderData.color).toBe(LOOT_CHEST_COLOR)
    expect(drop.renderData.geometry).toMatchObject({
      width: LOOT_CHEST_BOUNDS.width,
      height: LOOT_CHEST_BOUNDS.height,
      depth: LOOT_CHEST_BOUNDS.depth,
    })
    expect(drop.renderData.geometry.compositeParts).toEqual(buildLootChestParts())

    // And the payload is the shared builder's payload byte for byte — not a
    // reconstruction of it that could drift while looking identical here.
    expect(drop.renderData).toEqual(buildLootChestRenderData())
  })
})

describe('pickup range', () => {
  it('is a short radius, not a leash', () => {
    // A generous pickup range is how a player vacuums a room without walking
    // into it.
    expect(PICKUP_RANGE_METERS).toBeLessThanOrEqual(4)
  })
})
