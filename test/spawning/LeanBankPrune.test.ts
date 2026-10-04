/**
 * Two hot-path lookups that were O(n) where an index already existed.
 *
 * Both of these are "the fast version already existed, on a different call site"
 * bugs, which is the kind that survives review indefinitely because each site in
 * isolation looks reasonable.
 */

import { describe, expect, it } from 'vitest'
import { LeanBank } from '../../client/src/2-systems/gameplay/systems/feel/LeanBank'

describe('LeanBank.pruneMissing', () => {
  function bankWith(keys: string[]): LeanBank {
    const bank = new LeanBank()
    // `update` is the only thing that creates a tracked entry, so seeding a bank
    // means driving it rather than reaching into its state.
    for (const key of keys) bank.update(key, 0, 1 / 60)
    return bank
  }

  it('drops exactly the keys the caller did not see', () => {
    const bank = bankWith(['a', 'b', 'c', 'd'])
    const removed = bank.pruneMissing(new Set(['a', 'c']))
    expect(removed).toBe(2)
    expect(bank.trackedCount).toBe(2)
    expect([...bank.keys()].sort()).toEqual(['a', 'c'])
  })

  it('removes nothing when everything is still present', () => {
    // The common case, and the one the old array-copy allocated an N-element
    // array for every single frame to discover.
    const bank = bankWith(['a', 'b', 'c'])
    expect(bank.pruneMissing(new Set(['a', 'b', 'c']))).toBe(0)
    expect(bank.trackedCount).toBe(3)
  })

  it('drops everything when nothing is present', () => {
    const bank = bankWith(['a', 'b'])
    expect(bank.pruneMissing(new Set<string>())).toBe(2)
    expect(bank.trackedCount).toBe(0)
  })

  it('is a no-op on an empty bank', () => {
    const bank = new LeanBank()
    expect(bank.pruneMissing(new Set(['a']))).toBe(0)
  })

  it('deletes entries while walking the map, which is the whole point', () => {
    // The reason the old implementation copied the keys first. Deleting the
    // CURRENT entry during `Map` iteration is well-defined: the iterator simply
    // will not yield it again, which is what "forget it" wants. The copy was
    // paying for an N-element array every frame to avoid a mutation that is
    // actually legal.
    const keys = Array.from({ length: 50 }, (_, index) => `entity-${index}`)
    const bank = bankWith(keys)
    // See only the even-indexed half, so every odd entry must be deleted as the
    // walk reaches it — the worst case for iteration-order assumptions.
    const seen = new Set(keys.filter((_, index) => index % 2 === 0))
    const removed = bank.pruneMissing(seen)
    expect(removed).toBe(25)
    expect(bank.trackedCount).toBe(25)
    expect([...bank.keys()].every((key) => seen.has(key))).toBe(true)
  })

  it('handles repeated pruning without accumulating anything', () => {
    const bank = bankWith(['a', 'b', 'c'])
    for (let frame = 0; frame < 100; frame += 1) {
      bank.pruneMissing(new Set(['a']))
    }
    expect(bank.trackedCount).toBe(1)
  })

  it('accepts anything with has(), not only a Set', () => {
    // The parameter is structural on purpose so a caller can pass its own
    // membership view without building a Set to satisfy the signature.
    const bank = bankWith(['a', 'b'])
    const onlyA = { has: (key: string) => key === 'a' }
    expect(bank.pruneMissing(onlyA)).toBe(1)
    expect(bank.trackedCount).toBe(1)
  })
})

describe('Map deletion during iteration', () => {
  // The spec guarantee `pruneMissing` relies on, asserted directly so the
  // optimisation cannot be undone by someone deciding the copy was load-bearing.
  it('deleting the current entry does not skip the next one', () => {
    const map = new Map<string, number>()
    for (let index = 0; index < 6; index += 1) map.set(`k${index}`, index)

    const visited: string[] = []
    for (const [key] of map) {
      visited.push(key)
      if (Number(key.slice(1)) % 2 === 0) map.delete(key)
    }

    expect(visited).toEqual(['k0', 'k1', 'k2', 'k3', 'k4', 'k5'])
    expect([...map.keys()]).toEqual(['k1', 'k3', 'k5'])
  })
})