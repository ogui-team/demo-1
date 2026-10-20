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

import { EventListenerRegistry } from '../../client/src/1-kernel/core/EventListenerRegistry'
import { EventBus } from '../../client/src/1-kernel/core/EventBus'

describe('EventListenerRegistry', () => {
  let registry: EventListenerRegistry
  let element: HTMLElement
  let bus: EventBus<{ ping: { payload: string } }>

  beforeEach(() => {
    registry = new EventListenerRegistry()
    element = document.createElement('div')
    document.body.appendChild(element)
    bus = new EventBus()
  })

  it('tracks DOM listeners and removes them on dispose', () => {
    const listener = vi.fn()
    registry.addEventListener(element, 'click', listener)
    element.click()
    expect(listener).toHaveBeenCalledOnce()

    registry.dispose()
    element.click()
    expect(listener).toHaveBeenCalledOnce()
    expect(registry.getListenerCount()).toBe(0)
    expect(registry.getListenerBreakdown()).toEqual({ addEventListener: 0, eventBus: 0 })
  })

  it('tracks event bus subscriptions and disposes them', () => {
    const callback = vi.fn()
    registry.on(bus, 'ping', callback)
    bus.emit('ping', { payload: 'hi' })
    expect(callback).toHaveBeenCalledOnce()

    registry.dispose()
    bus.emit('ping', { payload: 'hi again' })
    expect(callback).toHaveBeenCalledOnce()
  })

  it('ignores adds after disposal', () => {
    registry.dispose()
    const listener = vi.fn()
    registry.addEventListener(element, 'click', listener)
    element.click()
    expect(listener).not.toHaveBeenCalled()
    expect(registry.getListenerCount()).toBe(0)
  })
})

