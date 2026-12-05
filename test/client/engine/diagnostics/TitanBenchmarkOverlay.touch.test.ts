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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { TitanBenchmarkOverlay } from '@engine/4-runtime/diagnostics/debug/TitanBenchmarkOverlay'
import { gameBus } from '@engine/1-kernel/core/EventBus'

/**
 * The Titan benchmark harness, as touch knobs.
 *
 * The harness is driven from a tablet against a live session at least as
 * often as from a desk, and it used to be built for a mouse: hover-only
 * affordances, 13px checkboxes, and a panel that covered the viewport it was
 * measuring. These tests pin the three properties that make it usable by a
 * thumb and harmless to a boot:
 *
 *   1. NO KEYS — nothing in the overlay listens for a keyboard event. A
 *      stress run must be drivable entirely by touch, and a key handler here
 *      would also fight whatever the game itself has bound.
 *   2. EVERY CONTROL IS A TOUCH TARGET — ≥44px on its smaller axis.
 *   3. SMALL BY DEFAULT — collapsed to one FAB until asked to expand, and
 *      every control still does the real thing when pressed.
 */

vi.mock('@engine/1-kernel/core/BinaryTraceExporter', () => ({
  BinaryTraceExporter: {
    exportTrace: vi.fn(),
  },
}));

vi.mock('@engine/1-kernel/core/TraceWindowAPI', () => ({
  initializeTraceAPI: vi.fn(),
}));

const MIN_TAP_TARGET = 44

function createDummySystem() {
  return {
    spawnArmy: vi.fn(() => Array.from({ length: 0 }, (_, i) => i)),
    setIdleBobActive: vi.fn(),
  }
}

function createKernel() {
  return {
    getBiteBuffer: () => ({ byteLength: 2048 }),
    setDummyEnemySystem: vi.fn(),
  } as unknown as Parameters<TitanBenchmarkOverlay['setKernel']>[0]
}

/** Read a declared px length off an element, whichever way it was declared. */
function declaredPx(el: HTMLElement, property: 'minHeight' | 'minWidth'): number {
  const fromStyle = (el.style as unknown as Record<string, string>)[property]
  if (fromStyle) return Number.parseFloat(fromStyle)
  const match = el.style.cssText.match(new RegExp(`${property.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}:\\s*(\\d+)px`))
  return match ? Number.parseFloat(match[1]) : 0
}

describe('TitanBenchmarkOverlay — touch-only harness', () => {
  let overlay: TitanBenchmarkOverlay
  let dummySystem: ReturnType<typeof createDummySystem>

  beforeEach(() => {
    document.body.innerHTML = ''
    dummySystem = createDummySystem()
    overlay = new TitanBenchmarkOverlay()
    overlay.setDummyEnemySystem(dummySystem as never)
    overlay.setKernel(createKernel())
  })

  afterEach(() => {
    overlay.dispose()
    document.body.innerHTML = ''
  })

  it('registers NO keyboard listener — the harness is drivable without keys', () => {
    const windowListeners: Array<[string, unknown]> = []
    const documentListeners: Array<[string, unknown]> = []
    const windowSpy = vi.spyOn(window, 'addEventListener')
    const documentSpy = vi.spyOn(document, 'addEventListener')
    windowSpy.mockImplementation((type: string, listener: any, options?: any) => {
      windowListeners.push([type, listener])
      return EventTarget.prototype.addEventListener.call(window, type, listener, options)
    })
    documentSpy.mockImplementation((type: string, listener: any, options?: any) => {
      documentListeners.push([type, listener])
      return Document.prototype.addEventListener.call(document, type, listener, options)
    })

    const fresh = new TitanBenchmarkOverlay()

    expect(windowListeners.some(([type]) => type === 'keydown' || type === 'keyup')).toBe(false)
    expect(documentListeners.some(([type]) => type === 'keydown' || type === 'keyup')).toBe(false)

    fresh.dispose()
    windowSpy.mockRestore()
    documentSpy.mockRestore()
  })

  it('collapses to a single 44px FAB by default', () => {
    // A benchmark overlay that covers the viewport measures itself.
    expect(overlay.isExpanded()).toBe(false)
    const fab = document.querySelector<HTMLButtonElement>('#titan-benchmark-overlay > button')
    expect(fab).not.toBeNull()
    expect(fab!.textContent).toBe('BENCH')
    expect(declaredPx(fab!, 'minHeight')).toBeGreaterThanOrEqual(MIN_TAP_TARGET)
    expect(declaredPx(fab!, 'minWidth')).toBeGreaterThanOrEqual(MIN_TAP_TARGET)
    const body = document.querySelector<HTMLElement>('#titan-benchmark-body')
    expect(body!.style.display).toBe('none')
  })

  it('expands and collapses on the FAB, and every control is a touch target', () => {
    const fab = document.querySelector<HTMLButtonElement>('#titan-benchmark-overlay > button')!
    fab.click()
    expect(overlay.isExpanded()).toBe(true)
    expect(fab.textContent).toBe('BENCH ▾')

    const body = document.querySelector<HTMLElement>('#titan-benchmark-body')!
    expect(body.style.display).toBe('flex')
    const buttons = Array.from(body.querySelectorAll('button'))
    expect(buttons.length).toBeGreaterThanOrEqual(6)
    for (const button of buttons) {
      expect(declaredPx(button, 'minHeight')).toBeGreaterThanOrEqual(MIN_TAP_TARGET)
      expect(declaredPx(button, 'minWidth')).toBeGreaterThanOrEqual(MIN_TAP_TARGET)
      // Every control is a real button, so it gets the platform's touch
      // semantics (no double-tap zoom, no text drag) for free.
      expect(button.type).toBe('button')
    }

    fab.click()
    expect(overlay.isExpanded()).toBe(false)
    expect(body.style.display).toBe('none')
  })

  it('spawns the 100/500/1000 presets through the real dummy-system call', () => {
    const fab = document.querySelector<HTMLButtonElement>('#titan-benchmark-overlay > button')!
    fab.click()
    const body = document.querySelector<HTMLElement>('#titan-benchmark-body')!
    const buttons = Array.from(body.querySelectorAll('button'))
    const byLabel = (label: string) => buttons.find((button) => button.textContent === label)!

    for (const count of [100, 500, 1000]) {
      byLabel(`SPAWN ${count}`).click()
    }

    expect(dummySystem.spawnArmy).toHaveBeenCalledTimes(3)
    expect(dummySystem.spawnArmy).toHaveBeenNthCalledWith(1, 100, { x: 16, y: 1, z: 16 }, 2.0)
    expect(dummySystem.spawnArmy).toHaveBeenNthCalledWith(2, 500, { x: 16, y: 1, z: 16 }, 2.0)
    expect(dummySystem.spawnArmy).toHaveBeenNthCalledWith(3, 1000, { x: 16, y: 1, z: 16 }, 2.0)
    // The original overlay force-enabled idle-bob on spawn for maximum flux;
    // the rebuild keeps that, and reflects it on the button face.
    expect(dummySystem.setIdleBobActive).toHaveBeenCalledWith(true)
  })

  it('toggles idle-bob and post-processing through pressed-state buttons', () => {
    const fab = document.querySelector<HTMLButtonElement>('#titan-benchmark-overlay > button')!
    fab.click()
    const body = document.querySelector<HTMLElement>('#titan-benchmark-body')!
    const buttons = Array.from(body.querySelectorAll('button'))
    const bob = buttons.find((button) => button.textContent === 'IDLE BOB')!

    expect(bob.dataset['pressed']).toBe('false')
    bob.click()
    expect(dummySystem.setIdleBobActive).toHaveBeenCalledWith(true)
    expect(bob.dataset['pressed']).toBe('true')
    bob.click()
    expect(dummySystem.setIdleBobActive).toHaveBeenLastCalledWith(false)
    expect(bob.dataset['pressed']).toBe('false')
  })

  it('exports the BITE trace through the exporter with the kernel', async () => {
    const { BinaryTraceExporter } = await import('@engine/1-kernel/core/BinaryTraceExporter')
    const fab = document.querySelector<HTMLButtonElement>('#titan-benchmark-overlay > button')!
    fab.click()
    const body = document.querySelector<HTMLElement>('#titan-benchmark-body')!
    const exportButton = Array.from(body.querySelectorAll('button')).find((b) => b.textContent === 'EXPORT BITE')!
    exportButton.click()

    expect(BinaryTraceExporter.exportTrace).toHaveBeenCalledTimes(1)
    // And the status line reports the exported size from the real kernel.
    expect(body.textContent).toContain('Trace exported')
  })

  it('reports status through setStatus for console-driven runs', () => {
    overlay.setStatus('wave 2')
    const status = document.querySelector<HTMLElement>('#titan-status')
    expect(status!.textContent).toBe('wave 2')
  })

  it('surfaces kernel tick metrics from the live events', () => {
    (gameBus as any).emit('KERNEL_TICK_TIME', { ms: 2.5 })
    ;(gameBus as any).emit('BITE_FRAME_RECORDED', { frameIndex: 42 })
    ;(gameBus as any).emit('DUMMY_ARMY_SPAWNED', { count: 500 })

    expect(document.querySelector<HTMLElement>('#tick-time')!.textContent).toContain('2.50 ms')
    expect(document.querySelector<HTMLElement>('#bite-index')!.textContent).toContain('42 / 300')
    expect(document.querySelector<HTMLElement>('#entity-count')!.textContent).toContain('500')
  })

  it('disposes its DOM', () => {
    expect(document.getElementById('titan-benchmark-overlay')).not.toBeNull()
    overlay.dispose()
    expect(document.getElementById('titan-benchmark-overlay')).toBeNull()
  })
})
