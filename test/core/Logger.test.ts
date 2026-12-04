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

import { Logger } from '../../client/src/4-runtime/debug/Logger'
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger'

// Logger is a thin delegate now (2026-11-14): every line flows through
// EngineLogger, which owns the level gate, the dedup window and the ring
// buffer. `log` is debug-gated and reaches `console.debug`, `lifecycle` is
// info-gated and reaches `console.info` — neither touches `console.log`. Both
// are gated by the engine level, so the level is opened for these tests.
// Assertions read the ring (flushed first) rather than a raw console spy; the
// spies stay only to keep the test output quiet.
function ringLines(): string[] {
  getEngineLogger().flushDedup()
  return getEngineLogger().getRecentLogs(250)
}

describe('Logger', () => {
  let debugSpy: ReturnType<typeof vi.spyOn>
  let warnSpy: ReturnType<typeof vi.spyOn>
  let errorSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    getEngineLogger().resetForTest()
    getEngineLogger().setLevel('trace')
    debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => undefined)
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    Logger.verbose = false
  })

  afterEach(() => {
    vi.restoreAllMocks()
    Logger.verbose = false
    getEngineLogger().setLevel('warn')
  })

  it('does not output log or warn when verbose mode is disabled', () => {
    Logger.log('TEST', 'hello')
    Logger.warn('TEST', 'warning')
    Logger.error('TEST', 'failure')

    // `log` is verbose-gated (and debug-level), `warn` is verbose-gated; both
    // stay silent. An error was never gated and still is not.
    expect(debugSpy).not.toHaveBeenCalled()
    expect(warnSpy).not.toHaveBeenCalled()
    expect(errorSpy).toHaveBeenCalled()
  })

  it('writes formatted messages when verbose mode is enabled', () => {
    Logger.verbose = true

    Logger.log('SYSTEM', 'hello', { value: 1 })
    Logger.warn('SYSTEM', 'warning', { code: 'X' })
    Logger.error('SYSTEM', 'failure', { reason: 'bad' })
    Logger.lifecycle('BOOT')

    // The format is the central logger's: `LEVEL [system] message`. Every line
    // lands in the ring; the lifecycle helper routes through `Lifecycle` at
    // info level.
    const lines = ringLines()
    expect(lines.some((l) => l.includes('[SYSTEM] hello'))).toBe(true)
    expect(lines.some((l) => l.includes('[Lifecycle] BOOT'))).toBe(true)
    expect(lines.some((l) => l.includes('[SYSTEM] warning'))).toBe(true)
    expect(lines.some((l) => l.includes('[SYSTEM] failure'))).toBe(true)
  })

  it('exposes global browser accessors through window', () => {
    expect((window as any).ENGINE_LOGGER).toBe(Logger)
    expect(Logger.verbose).toBe(false)

    ;(window as any).ENGINE_VERBOSE(true)
    expect(Logger.verbose).toBe(true)
    expect(ringLines().some((l) => l.includes('[Logger] Verbose mode: true'))).toBe(true)
  })
})