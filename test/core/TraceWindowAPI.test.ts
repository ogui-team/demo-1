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

import { initializeTraceAPI } from '../../client/src/1-kernel/core/TraceWindowAPI'

describe('TraceWindowAPI', () => {
  it('initializes global trace API and exposes export/dump functions', () => {
    const kernel = { getBiteBuffer: () => new ArrayBuffer(1024 * 10) } as any

    initializeTraceAPI(kernel)

    expect(window.__kernelInstance).toBe(kernel)
    expect(window.TraceParser).toBeDefined()
    expect(typeof window.exportTrace).toBe('function')
    expect(typeof window.dumpTraceHex).toBe('function')

    const spyLog = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    window.dumpTraceHex()
    expect(spyLog).toHaveBeenCalled()
    spyLog.mockRestore()
  })

  it('exportTrace logs an error when kernel is missing', () => {
    delete (window as any).__kernelInstance
    const spyError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    initializeTraceAPI({ getBiteBuffer: () => null } as any)
    window.exportTrace()
    expect(spyError).toHaveBeenCalledWith('[BinaryTraceExporter] No BITE buffer available')
    spyError.mockRestore()
  })
})
