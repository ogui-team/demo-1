import { EventBus } from '../../client/src/0-foundation/foundation/EventBus'

type SampleEvents = {
  foo: { value: number }
  bar: string
}

describe('EventBus', () => {
  it('subscribes and emits events', () => {
    const bus = new EventBus<SampleEvents>()
    const result: Array<{ event: string; payload: unknown }> = []

    bus.on('foo', (payload) => {
      result.push({ event: 'foo', payload })
    })

    bus.emit('foo', { value: 42 })
    expect(result).toEqual([{ event: 'foo', payload: { value: 42 } }])
    expect(bus.listenerCount('foo')).toBe(1)
  })

  it('unsubscribes correctly', () => {
    const bus = new EventBus<SampleEvents>()
    const cb = vi.fn()
    const unsub = bus.on('bar', cb)

    expect(bus.listenerCount('bar')).toBe(1)
    unsub()
    expect(bus.listenerCount('bar')).toBe(0)
    bus.emit('bar', 'hello')
    expect(cb).not.toHaveBeenCalled()
  })

  it('supports once subscriptions', () => {
    const bus = new EventBus<SampleEvents>()
    const cb = vi.fn()
    bus.once('bar', cb)

    bus.emit('bar', 'first')
    bus.emit('bar', 'second')
    expect(cb).toHaveBeenCalledTimes(1)
    expect(bus.listenerCount('bar')).toBe(0)
  })

  it('clears listeners by event and globally', () => {
    const bus = new EventBus<SampleEvents>()
    bus.on('foo', () => {})
    bus.on('bar', () => {})
    expect(bus.listenerCount('foo')).toBe(1)
    expect(bus.listenerCount('bar')).toBe(1)

    bus.clear('foo')
    expect(bus.listenerCount('foo')).toBe(0)
    expect(bus.listenerCount('bar')).toBe(1)

    bus.clear()
    expect(bus.listenerCount('bar')).toBe(0)
  })
})

/**
 * REENTRANCY — the contract the tombstone storage exists to preserve.
 *
 * The previous implementation snapshotted with `[...bucket]` on every emit so
 * that a listener could unsubscribe itself mid-dispatch. Removing the snapshot
 * is only safe if that behaviour survives, so each case below is a case the old
 * `[...bucket]` implementation also had to satisfy. If one of these fails, the
 * optimisation has changed observable behaviour and the tombstone scheme is
 * wrong.
 */
describe('EventBus mid-dispatch mutation', () => {
  it('does not skip the listener after a self-removing one', () => {
    // THE regression test for swap-remove. Moving the last element into the
    // vacated slot would put `third` where `second` was already visited, so
    // `second` would never run.
    const bus = new EventBus<SampleEvents>()
    const seen: string[] = []

    bus.once('bar', () => seen.push('once'))
    bus.on('bar', () => seen.push('second'))
    bus.on('bar', () => seen.push('third'))

    bus.emit('bar', 'x')

    expect(seen).toEqual(['once', 'second', 'third'])
  })

  it('skips a later listener that an earlier one unsubscribes', () => {
    const bus = new EventBus<SampleEvents>()
    const seen: string[] = []

    let unsubscribeC: () => void = () => {}
    bus.on('bar', () => {
      seen.push('A')
      unsubscribeC()
    })
    unsubscribeC = bus.on('bar', () => seen.push('C'))
    bus.on('bar', () => seen.push('B'))

    bus.emit('bar', 'x')

    // C was removed before it was reached, so it must not run. B, which was
    // never touched, must still run — and must not be shifted into C's slot.
    expect(seen).toEqual(['A', 'B'])
  })

  it('preserves insertion order when an earlier listener is removed', () => {
    const bus = new EventBus<SampleEvents>()
    const seen: string[] = []

    const unsubscribeA = bus.on('bar', () => seen.push('A'))
    bus.on('bar', () => seen.push('B'))
    bus.on('bar', () => seen.push('C'))

    unsubscribeA()
    bus.emit('bar', 'x')

    expect(seen).toEqual(['B', 'C'])
  })

  it('does not call a listener added during dispatch on that same dispatch', () => {
    // The old `Set` iteration also skipped a listener added mid-iteration, so
    // this is preserved behaviour rather than a new guarantee.
    const bus = new EventBus<SampleEvents>()
    const seen: string[] = []
    let added = false

    bus.on('bar', () => {
      seen.push('first')
      if (!added) {
        added = true
        bus.on('bar', () => seen.push('late'))
      }
    })

    bus.emit('bar', 'x')
    expect(seen).toEqual(['first'])

    bus.emit('bar', 'y')
    expect(seen).toEqual(['first', 'first', 'late'])
  })

  it('treats repeated unsubscribe of the same listener as idempotent', () => {
    const bus = new EventBus<SampleEvents>()
    const first = vi.fn()
    const unsubFirst = bus.on('bar', first)
    const second = vi.fn()
    bus.on('bar', second)

    unsubFirst()
    unsubFirst()
    unsubFirst()

    // A double decrement would make the bucket size 0 while a live listener
    // remains, and the dispatch loop would then never reach it.
    expect(bus.listenerCount('bar')).toBe(1)

    bus.emit('bar', 'x')
    expect(first).not.toHaveBeenCalled()
    // The survivor must still be reachable after three removals and a sweep.
    expect(second).toHaveBeenCalledTimes(1)
    expect(bus.listenerCount('bar')).toBe(1)
  })
})

/**
 * The tombstone holes are reclaimed at dispatch entry, so a burst of
 * unsubscribe/emit cycles must not let the backing array grow without bound.
 */
describe('EventBus tombstone compaction', () => {
  it('reclaims removed slots at the next dispatch', () => {
    const bus = new EventBus<SampleEvents>()
    const unsubscribes: Array<() => void> = []

    for (let i = 0; i < 1000; i++) {
      unsubscribes.push(bus.on('bar', () => {}))
    }
    for (const unsub of unsubscribes) unsub()

    expect(bus.listenerCount('bar')).toBe(0)

    // Re-subscribing and dispatching must both still work after the hole sweep.
    const cb = vi.fn()
    bus.on('bar', cb)
    bus.emit('bar', 'x')

    expect(cb).toHaveBeenCalledTimes(1)
    expect(bus.listenerCount('bar')).toBe(1)
  })

  it('keeps dispatching correctly across repeated sweep cycles', () => {
    const bus = new EventBus<SampleEvents>()
    const received: string[] = []

    for (let cycle = 0; cycle < 5; cycle++) {
      const unsub = bus.on('bar', () => received.push(`cycle${cycle}`))
      bus.emit('bar', 'x')
      unsub()
    }

    expect(received).toEqual(['cycle0', 'cycle1', 'cycle2', 'cycle3', 'cycle4'])
    expect(bus.listenerCount('bar')).toBe(0)
  })
})

