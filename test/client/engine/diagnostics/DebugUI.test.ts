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

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DebugUI } from '../../../../client/src/4-runtime/diagnostics/debug/DebugUI'
import { ParameterRegistry } from '../../../../client/src/4-runtime/diagnostics/debug/ParameterBinding'

vi.mock('@engine/core/public-api', () => ({
  listSystems: vi.fn(() => []),
  getSystemDebugProperties: vi.fn(),
  getSystemDebugValue: vi.fn(),
  getSystemStateSnapshot: vi.fn(),
  setSystemDebugValue: vi.fn(),
}))

describe('DebugUI', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('creates an overlay and toggles visibility', () => {
    const registry = new ParameterRegistry()
    const ui = new DebugUI(registry)

    expect(document.getElementById('debug-dashboard-overlay')).toBeTruthy()
    expect(ui.isVisible()).toBe(false)

    ui.show()
    expect(ui.isVisible()).toBe(true)
    expect(document.getElementById('debug-dashboard-overlay')?.style.display).toBe('flex')

    ui.hide()
    expect(ui.isVisible()).toBe(false)
    expect(document.getElementById('debug-dashboard-overlay')?.style.display).toBe('none')
  })

  it('refreshes only when visible', () => {
    const registry = new ParameterRegistry()
    const ui = new DebugUI(registry)
    const renderSpy = vi.spyOn(ui as any, 'render')

    ui.refresh()
    expect(renderSpy).not.toHaveBeenCalled()

    ui.show()
    ui.refresh()
    expect(renderSpy).toHaveBeenCalled()
  })

  it('destroys the overlay and stops refresh timer', () => {
    const registry = new ParameterRegistry()
    const ui = new DebugUI(registry)

    ui.show()
    ui.destroy()

    expect(document.getElementById('debug-dashboard-overlay')).toBeNull()
  })
})
