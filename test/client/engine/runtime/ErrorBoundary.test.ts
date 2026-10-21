// @vitest-environment happy-dom
//
// The boundary touches the DOM (it shows a panel) and the engine's simulation
// clock (it pauses the simulation), so it needs a browser environment even
// though the suite default is `node`.

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

import {
  ErrorBoundary,
  getErrorBoundary,
  setErrorBoundary,
  toError,
  type ErrorPanelContext,
} from '../../../../client/src/4-runtime/runtime/foundation/ErrorBoundary'
import { getEngineTimeScale, setEngineTimeScale } from '../../../../client/src/4-runtime/runtime/foundation/GameLoop'

interface RecordedHost {
  boundary: ErrorBoundary
  calls: string[]
  reported: Error[]
  panels: ErrorPanelContext[]
  hideCount: number
  retryCount: number
  menuCount: number
}

function createHost(overrides: {
  savedResult?: boolean
  failRetry?: boolean
  useRealPause?: boolean
  failSave?: boolean
} = {}): RecordedHost {
  const calls: string[] = []
  const reported: Error[] = []
  const panels: ErrorPanelContext[] = []

  // ONE object, mutated in place: a spread copy would freeze the counters at
  // zero and every "the action ran" assertion would pass vacuously.
  const host: RecordedHost = {
    calls,
    reported,
    panels,
    hideCount: 0,
    retryCount: 0,
    menuCount: 0,
    boundary: undefined as unknown as ErrorBoundary,
  }

  host.boundary = new ErrorBoundary({
    showPanel: (context) => {
      calls.push('showPanel')
      panels.push(context)
      return {
        hide: () => {
          host.hideCount += 1
        },
      }
    },
    reportCrash: (error) => {
      calls.push('reportCrash')
      reported.push(error)
    },
    onRetry: async () => {
      calls.push('onRetry')
      host.retryCount += 1
      if (overrides.failRetry) {
        throw new Error('retry exploded')
      }
    },
    onReturnToMenu: async () => {
      calls.push('onReturnToMenu')
      host.menuCount += 1
    },
    // The pause is the REAL one unless the test asks for the engine's
    // clock: the order assertion is about the sequence, and a fake pause
    // would let a broken default slip past.
    ...(overrides.useRealPause
      ? {}
      : {
          pauseSimulation: () => {
            calls.push('pause')
          },
          resumeSimulation: () => {
            calls.push('resume')
          },
        }),
    saveState: () => {
      calls.push('save')
      if (overrides.failSave) {
        throw new Error('no save store')
      }
      return overrides.savedResult ?? true
    },
  })

  return host
}

describe('ErrorBoundary', () => {
  beforeEach(() => {
    setEngineTimeScale(1)
    setErrorBoundary(null)
  })

  afterEach(() => {
    setEngineTimeScale(1)
    setErrorBoundary(null)
  })

  describe('the recovery sequence', () => {
    it('pauses the simulation, saves the state and shows the panel — in that order', () => {
      const host = createHost()

      host.boundary.react(new Error('boom'))

      // The order is the contract: a paused simulation cannot keep writing
      // state, and the state cannot be saved after the panel claims it was.
      // The report is not part of the recovery order — it is deliberately
      // FIRST, so a crash is reported even if the panel cannot be built.
      const recoveryCalls = host.calls.filter((call) => call !== 'reportCrash')
      expect(recoveryCalls).toEqual(['pause', 'save', 'showPanel'])
      expect(host.calls[0]).toBe('reportCrash')
    })

    it('pauses the REAL simulation clock when no pause hook is supplied', () => {
      const host = createHost({ useRealPause: true })
      setEngineTimeScale(1)

      host.boundary.react(new Error('boom'))

      expect(getEngineTimeScale()).toBe(0)
      expect(host.boundary.isPaused()).toBe(true)
    })

    it('restores the scale that was in force, not a hard-coded 1', async () => {
      const host = createHost({ useRealPause: true })
      setEngineTimeScale(0.25)

      host.boundary.react(new Error('boom'))
      expect(getEngineTimeScale()).toBe(0)

      await host.panels[0].retry()

      // The scale the player was running at before the crash comes back, not
      // a hard-coded 1 — the admin panel's slow-motion is a real setting.
      expect(getEngineTimeScale()).toBe(0.25)
    })

    it('hands the panel the error and whether the state was saved', () => {
      const host = createHost({ savedResult: false })

      host.boundary.react(new Error('the disk is on fire'))

      expect(host.panels).toHaveLength(1)
      expect(host.panels[0].error.message).toBe('the disk is on fire')
      expect(host.panels[0].stateSaved).toBe(false)
    })

    it('reports a failed save as "not saved" instead of throwing', () => {
      const host = createHost({ failSave: true })

      const error = host.boundary.react(new Error('boom'))

      expect(error.message).toBe('boom')
      expect(host.panels[0].stateSaved).toBe(false)
    })
  })

  describe('the re-throw', () => {
    it('re-throws the original error, so the global handler still fires', () => {
      const host = createHost()
      const original = new Error('the sim exploded')

      expect(() => host.boundary.handle(original)).toThrow(original)
    })

    it('re-throws the SAME error object, so the report can be de-duplicated', () => {
      const host = createHost()
      const original = new Error('the sim exploded')

      let caught: unknown = null
      try {
        host.boundary.handle(original)
      } catch (error) {
        caught = error
      }

      expect(caught).toBe(original)
    })

    it('reports the crash exactly once, even when the global handler sees it again', () => {
      const host = createHost()
      const original = new Error('the sim exploded')

      host.boundary.react(original)
      // The global handler receives the same object after the re-throw.
      host.boundary.react(original)

      expect(host.reported).toHaveLength(1)
      expect(host.reported[0]).toBe(original)
    })

    it('does not stack a second panel for a second crash', () => {
      const host = createHost()

      host.boundary.react(new Error('first'))
      host.boundary.react(new Error('second'))

      expect(host.panels).toHaveLength(1)
    })

    it('reports a SECOND, different crash even while a panel is up', () => {
      const host = createHost()
      const first = new Error('first')
      const second = new Error('second')

      host.boundary.react(first)
      host.boundary.react(second)

      expect(host.reported.map((error) => error.message)).toEqual(['first', 'second'])
    })
  })

  describe('the recovery actions', () => {
    it('runs the host retry and then ends the episode', async () => {
      const host = createHost()
      host.boundary.react(new Error('boom'))

      await host.panels[0].retry()

      expect(host.retryCount).toBe(1)
      expect(host.hideCount).toBe(1)
      expect(host.boundary.isEpisodeActive()).toBe(false)
      expect(getEngineTimeScale()).toBe(1)
    })

    it('runs the host return-to-menu and then ends the episode', async () => {
      const host = createHost()
      host.boundary.react(new Error('boom'))

      await host.panels[0].returnToMenu()

      expect(host.menuCount).toBe(1)
      expect(host.hideCount).toBe(1)
      expect(host.boundary.isEpisodeActive()).toBe(false)
      expect(getEngineTimeScale()).toBe(1)
    })

    it('keeps the panel up and the simulation frozen when the retry FAILS', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      const host = createHost({ failRetry: true, useRealPause: true })
      host.boundary.react(new Error('boom'))

      await expect(host.panels[0].retry()).rejects.toThrow('retry exploded')

      // A failed recovery must not look like a successful one: the panel is
      // still there and the simulation is still frozen, so the player can try
      // again instead of watching a broken client keep running.
      expect(host.hideCount).toBe(0)
      expect(host.boundary.isEpisodeActive()).toBe(true)
      expect(getEngineTimeScale()).toBe(0)
      errorSpy.mockRestore()
    })

    it('lets a NEW crash open a new panel after the episode ended', async () => {
      const host = createHost()
      host.boundary.react(new Error('first'))
      await host.panels[0].retry()

      host.boundary.react(new Error('second'))

      expect(host.panels).toHaveLength(2)
      expect(host.panels[1].error.message).toBe('second')
    })
  })

  describe('the installation seam', () => {
    it('exposes the installed boundary and can clear it', () => {
      const host = createHost()
      setErrorBoundary(host.boundary)
      expect(getErrorBoundary()).toBe(host.boundary)

      setErrorBoundary(null)
      expect(getErrorBoundary()).toBeNull()
    })
  })

  describe('toError', () => {
    it('keeps an Error as it is', () => {
      const original = new Error('boom')
      expect(toError(original)).toBe(original)
    })

    it('wraps a thrown string', () => {
      const wrapped = toError('a string was thrown')
      expect(wrapped).toBeInstanceOf(Error)
      expect(wrapped.message).toBe('a string was thrown')
    })

    it('wraps a thrown non-error object', () => {
      const wrapped = toError({ code: 42 })
      expect(wrapped).toBeInstanceOf(Error)
      expect(wrapped.message).toBe('[object Object]')
    })
  })
})

describe('ErrorBoundary — the panel factory failing', () => {
  it('does not let a broken panel replace the crash', () => {
    const reported: Error[] = []
    const boundary = new ErrorBoundary({
      showPanel: () => {
        throw new Error('the panel could not be built')
      },
      reportCrash: (error) => {
        reported.push(error)
      },
    })

    const original = new Error('the real crash')
    let caught: unknown = null
    try {
      boundary.handle(original)
    } catch (error) {
      caught = error
    }

    expect(caught).toBe(original)
    expect(reported).toHaveLength(1)
    expect(reported[0]).toBe(original)
  })
})

describe('ErrorBoundary — the reporter failing', () => {
  it('still shows the panel when the report cannot be sent', () => {
    const panels: ErrorPanelContext[] = []
    const boundary = new ErrorBoundary({
      showPanel: (context) => {
        panels.push(context)
        return undefined
      },
      reportCrash: () => {
        throw new Error('the endpoint is unreachable')
      },
    })

    const error = boundary.react(new Error('boom'))

    expect(error.message).toBe('boom')
    expect(panels).toHaveLength(1)
  })
})

describe('ErrorBoundary — no save store', () => {
  it('reports the state as not saved rather than claiming otherwise', () => {
    const panels: ErrorPanelContext[] = []
    const boundary = new ErrorBoundary({
      showPanel: (context) => {
        panels.push(context)
        return undefined
      },
      reportCrash: () => undefined,
    })

    boundary.react(new Error('boom'))

    expect(panels[0].stateSaved).toBe(false)
  })
})

describe('ErrorBoundary — the console noise', () => {
  it('does not warn on the happy path', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const host = createHost()

    host.boundary.react(new Error('boom'))

    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    warn.mockRestore()
    error.mockRestore()
  })
})
