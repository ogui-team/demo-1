/**
 * `EntityManager.findActiveByComponent` must return exactly what
 * `getEntities().find(e => e.hasComponent(name))` returns — not merely "an
 * entity with that component".
 *
 * The substitution is only safe if the two agree on WHICH entity, and "which" is
 * the part that is easy to get wrong: `getEntities()` is
 * `Array.from(this.activeEntities.values())`, so it walks the `Map` in insertion
 * order, and `.find` returns the first match. Any implementation that iterates a
 * different collection, or starts from the end, returns a different entity and
 * the caller silently plays against the wrong player.
 */

import { describe, expect, it } from 'vitest'
import { EntityManager } from '../../client/src/1-kernel/core/EntityManager'
import { Entity } from '../../client/src/1-kernel/core/Entity'
import type { Component } from '../../client/src/1-kernel/core/Entity'

/**
 * `Entity.addComponent` keys its map by `component.name`, and `hasComponent`
 * looks that map up — not `component.type`. Getting this wrong makes the whole
 * suite pass vacuously: both the fast form and the allocating form return null,
 * they agree with each other, and every assertion is satisfied by nothing.
 */
function localPlayerComponent(): Component {
  return { name: 'localPlayer', data: {} }
}

function managerWith(count: number, localPlayerAt: number | null): {
  manager: EntityManager
  entities: Entity[]
} {
  const manager = new EntityManager()
  const entities: Entity[] = []
  for (let index = 0; index < count; index += 1) {
    const entity = manager.createEntity(`type-${index}`)
    if (index === localPlayerAt) {
      entity.addComponent(localPlayerComponent())
    }
    entities.push(entity)
  }
  return { manager, entities }
}

describe('EntityManager.findActiveByComponent', () => {
  it('agrees with the allocating form it replaces', () => {
    let nonNullCases = 0
    for (const count of [0, 1, 2, 7, 64, 500]) {
      for (const playerAt of [null, 0, Math.floor(count / 2), count - 1]) {
        if (playerAt !== null && playerAt >= count) continue
        const { manager, entities } = managerWith(count, playerAt)
        const expected =
          manager.getEntities().find((entity: Entity) => entity.hasComponent('localPlayer')) ?? null
        const actual = manager.findActiveByComponent('localPlayer')
        expect(actual, `count=${count} playerAt=${playerAt}`).toBe(expected)
        if (expected) {
          nonNullCases += 1
          expect(actual).toBe(entities[playerAt as number])
        }
      }
    }
    // Without this the whole table passes vacuously if `hasComponent` ever stops
    // matching the component shape — both forms return null and agree perfectly.
    expect(nonNullCases).toBeGreaterThan(10)
  })

  it('returns null when no entity carries the component', () => {
    const { manager } = managerWith(20, null)
    expect(manager.findActiveByComponent('localPlayer')).toBeNull()
  })

  it('returns the FIRST match, matching Map insertion order', () => {
    // Two entities with the component: order decides, and insertion order is what
    // the old `Array.from(...).find(...)` used. Picking the last one would look
    // correct in every single-player test.
    const manager = new EntityManager()
    const first = manager.createEntity('a')
    const second = manager.createEntity('b')
    first.addComponent(localPlayerComponent())
    second.addComponent(localPlayerComponent())

    expect(manager.findActiveByComponent('localPlayer')).toBe(first)
    expect(manager.getEntities().find((e: Entity) => e.hasComponent('localPlayer'))).toBe(first)
  })

  it('stops at the first match rather than walking the whole map', () => {
    // The reason the method exists. A version that always scanned the whole map
    // would still answer correctly whenever the player is last — so this asserts
    // the WORK, by counting `hasComponent` calls, not the answer.
    const countReads = (playerAt: number): number => {
      const { manager } = managerWith(400, playerAt)
      let reads = 0
      const original = Entity.prototype.hasComponent
      Entity.prototype.hasComponent = function patched(this: Entity, name: string): boolean {
        reads += 1
        return original.call(this, name)
      }
      try {
        manager.findActiveByComponent('localPlayer')
      } finally {
        Entity.prototype.hasComponent = original
      }
      return reads
    }

    // Player first: one probe, then stop.
    expect(countReads(0)).toBe(1)
    // Player last: the full 400, which is the worst case and still correct.
    expect(countReads(399)).toBe(400)
  })

/**
 * Proves the allocating path is NOT taken, by making it observable.
 *
 * This started life as a `heapUsed` comparison against the old form. That was
 * flaky — it passed in isolation and failed under full-suite load, because
 * differential heap measurements in a shared runner are dominated by whatever
 * else is allocating. Same trap as `KernelHotPathAllocations`, which measures
 * against a clock-only control for exactly this reason.
 *
 * Spying on `getEntities` is strictly better: it is deterministic, it fails for
 * the right reason, and it asserts the thing actually being claimed — that the
 * array-materialising path is never entered — rather than a proxy for it.
 */
it('never calls getEntities, so no array is materialised', () => {
  const { manager } = managerWith(300, 150)
  let getEntitiesCalls = 0
  const original = manager.getEntities.bind(manager)
  manager.getEntities = () => {
    getEntitiesCalls += 1
    return original()
  }
  try {
    for (let i = 0; i < 200; i += 1) {
      expect(manager.findActiveByComponent('localPlayer')).not.toBeNull()
    }
  } finally {
    manager.getEntities = original
  }
  // 200 lookups, zero array materialisations. The old form would be 200.
  expect(getEntitiesCalls).toBe(0)
})

  it('sees entities added after construction', () => {
    const manager = new EntityManager()
    expect(manager.findActiveByComponent('localPlayer')).toBeNull()
    const late = manager.createEntity('late')
    late.addComponent(localPlayerComponent())
    expect(manager.findActiveByComponent('localPlayer')).toBe(late)
  })
})