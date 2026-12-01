// @vitest-environment happy-dom
//
// The global FPS readout is a body-level, click-through diagnostic. These cases
// pin the three things that make it safe: it mirrors the loop's number, it
// hides when the loop is stopped (never a bogus "0 FPS"), and its teardown
// removes both the node and the timer.

import { afterEach, describe, expect, it, vi } from 'vitest'

const { getFpsMock } = vi.hoisted(() => ({ getFpsMock: vi.fn() }))
vi.mock('@engine/4-runtime/runtime/foundation/GameLoop', () => ({ getFps: getFpsMock }))

import { installFpsOverlay } from '../../../../client/src/4-runtime/diagnostics/debug/FpsOverlay'

const OVERLAY_ID = 'ogui-fps-overlay'

afterEach(() => {
  vi.useRealTimers()
  document.getElementById(OVERLAY_ID)?.remove()
})

describe('FpsOverlay', () => {
  it('shows the windowed fps top-right and never eats a click', () => {
    vi.useFakeTimers()
    getFpsMock.mockReturnValue(120)

    const dispose = installFpsOverlay()
    const node = document.getElementById(OVERLAY_ID)

    expect(node).not.toBeNull()
    expect(node?.textContent).toBe('120 FPS')
    expect(node?.style.position).toBe('fixed')
    expect(node?.style.pointerEvents).toBe('none')
    dispose()
  })

  it('hides when the loop reports no frames', () => {
    vi.useFakeTimers()
    getFpsMock.mockReturnValue(0)

    const dispose = installFpsOverlay()
    const node = document.getElementById(OVERLAY_ID)

    expect(node?.style.display).toBe('none')
    dispose()
  })

  it('refreshes on the interval and removes node and timer on teardown', () => {
    vi.useFakeTimers()
    getFpsMock.mockReturnValue(60)

    const dispose = installFpsOverlay()
    const node = document.getElementById(OVERLAY_ID)
    expect(node?.textContent).toBe('60 FPS')

    getFpsMock.mockReturnValue(144)
    vi.advanceTimersByTime(250)
    expect(node?.textContent).toBe('144 FPS')

    dispose()
    expect(document.getElementById(OVERLAY_ID)).toBeNull()
    // A further tick must not throw on a removed node.
    expect(() => vi.advanceTimersByTime(250)).not.toThrow()
  })
})