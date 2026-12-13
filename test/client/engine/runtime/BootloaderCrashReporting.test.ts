// @vitest-environment happy-dom
//
// The crash path is DOM + fetch + localStorage, so it needs a browser
// environment.
//
// WHAT THIS FILE PROVES
// ---------------------
// 1. The client's global error handler actually SENDS the crash dump.
// 2. A NON-2xx from `/api/diagnostics/crash` is a FAILURE, and the dump is
//    persisted instead of being dropped on the floor.
//
// (2) is the one that used to be broken. `fetch` RESOLVES for a 500, and the
// old code only caught a REJECTED promise, so the one failure that actually
// loses the report — a server that is up and refusing the dump — fell
// through the gap with no warning and no localStorage copy.
//
// 3. The crash panel REACHES THE DOM. A factory that returns an object is not
//    a panel a player can see.

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

// The bootloader's crash host saves the session through the engine's save
// store. The store is replaced here so the save can be OBSERVED: a host that
// never calls it and a host that calls it and gets a refusal look identical
// from the outside unless the call itself is watched.
const { saveMapMock } = vi.hoisted(() => ({ saveMapMock: vi.fn(() => true) }))

vi.mock('../../../../client/src/4-runtime/runtime/foundation/Engine', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, saveMap: saveMapMock }
})

// The menu entry IS the production bootloader (webpack entry
// `bootloader.menu.ts`); the former `bootloader.ts` duplicate was deleted in
// the 2026-12-12 consolidation and its crash semantics ported here.
import { bootloader } from '../../../../client/src/bootloader.menu'
import { getErrorBoundary } from '../../../../client/src/4-runtime/runtime/foundation/ErrorBoundary'
import { getEngineTimeScale, setEngineTimeScale } from '../../../../client/src/4-runtime/runtime/foundation/GameLoop'
import { ERROR_PANEL_ID } from '../../../../client/src/4-runtime/ui/ErrorPanel'

const CRASH_DUMP_KEY = 'engine_emergency_crash_dump'

type FetchMock = ReturnType<typeof vi.fn>

let fetchMock: FetchMock
let originalFetch: unknown

/** Let the promise chain of the crash reporter settle. */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

function installFetch(impl: (url: string, init?: RequestInit) => unknown): FetchMock {
  const mock = vi.fn(impl)
  ;(globalThis as unknown as { fetch: unknown }).fetch = mock
  return mock
}

/**
 * Raise a global error the way the browser does.
 *
 * Built by hand rather than with `ErrorEvent` so the test does not depend on
 * the DOM implementation having one: the handler reads `event.error` and
 * `event.message`, and both are set here.
 */
function dispatchGlobalError(error: Error): void {
  const event = new Event('error') as Event & { error?: unknown; message?: string }
  event.error = error
  event.message = error.message
  window.dispatchEvent(event)
}

/**
 * The crash dumps that are still waiting to be delivered.
 *
 * The store holds a LIST of payloads, so a second crash that cannot be
 * delivered does not overwrite the first one.
 */
function pendingDumps(): Array<Record<string, unknown>> {
  const raw = localStorage.getItem(CRASH_DUMP_KEY)
  if (!raw) {
    return []
  }
  const parsed: unknown = JSON.parse(raw)
  const list: string[] = Array.isArray(parsed) ? parsed : [raw]
  return list.map((entry) => JSON.parse(entry) as Record<string, unknown>)
}

describe('the client crash reporter', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    localStorage.clear()
    setEngineTimeScale(1)
    originalFetch = (globalThis as unknown as { fetch: unknown }).fetch
    fetchMock = installFetch(() => Promise.resolve({ ok: true, status: 200 }))
    // A fresh crash episode for every case.
    getErrorBoundary()?.reset()
  })

  afterEach(() => {
    getErrorBoundary()?.reset()
    ;(globalThis as unknown as { fetch: unknown }).fetch = originalFetch
    document.body.innerHTML = ''
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('sends the crash dump to the diagnostics endpoint when the client crashes', async () => {
    const crash = new Error('the sim exploded')
    dispatchGlobalError(crash)

    await flush()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/diagnostics/crash')
    expect(init.method).toBe('POST')
    const body = JSON.parse(String(init.body))
    expect(body.message).toBe('the sim exploded')
  })

  it('PERSISTS the crash dump when the endpoint answers with a non-2xx', async () => {
    // THE REGRESSION: a 500 is a RESOLVED fetch. The old code only caught a
    // rejected promise, so this case produced no warning, no localStorage
    // copy, and the report was simply gone.
    fetchMock = installFetch(() => Promise.resolve({ ok: false, status: 500 }))

    const crash = new Error('the sim exploded')
    dispatchGlobalError(crash)

    await flush()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const dumps = pendingDumps()
    expect(dumps).toHaveLength(1)
    expect(dumps[0].message).toBe('the sim exploded')
  })

  it('PERSISTS the crash dump on a 404 as well as on a 500', async () => {
    fetchMock = installFetch(() => Promise.resolve({ ok: false, status: 404 }))

    const crash = new Error('the endpoint moved')
    dispatchGlobalError(crash)

    await flush()

    expect(pendingDumps()).toHaveLength(1)
    expect(pendingDumps()[0].message).toBe('the endpoint moved')
  })

  it('PERSISTS the crash dump when the request never reaches the server', async () => {
    fetchMock = installFetch(() => Promise.reject(new Error('offline')))

    const crash = new Error('the sim exploded')
    dispatchGlobalError(crash)

    await flush()

    const dumps = pendingDumps()
    expect(dumps).toHaveLength(1)
    expect(dumps[0].message).toBe('the sim exploded')
  })

  it('leaves no dump behind when the endpoint accepts it', async () => {
    fetchMock = installFetch(() => Promise.resolve({ ok: true, status: 202 }))

    const crash = new Error('the sim exploded')
    dispatchGlobalError(crash)

    await flush()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(CRASH_DUMP_KEY)).toBeNull()
  })

  it('keeps a cached dump that could not be delivered', async () => {
    localStorage.setItem(CRASH_DUMP_KEY, JSON.stringify({ message: 'the earlier crash' }))
    fetchMock = installFetch(() => Promise.resolve({ ok: false, status: 503 }))

    // The boot path delivers the cached dump.
    await bootloader().catch(() => undefined)
    await flush()

    // The dump is STILL THERE: a failed delivery must not throw the report
    // away, and the dump is removed from the cache only once it has actually
    // been delivered.
    const messages = pendingDumps().map((dump) => dump.message)
    expect(messages).toContain('the earlier crash')
  })

  it('keeps the EARLIER dump when a LATER crash also cannot be delivered', async () => {
    // The store holds a LIST. A single-slot store would let the second crash
    // overwrite the first report, which is the report this subsystem exists
    // to deliver.
    fetchMock = installFetch(() => Promise.resolve({ ok: false, status: 503 }))

    const first = new Error('the first crash')
    dispatchGlobalError(first)
    await flush()

    getErrorBoundary()?.reset()
    const second = new Error('the second crash')
    dispatchGlobalError(second)
    await flush()

    const messages = pendingDumps().map((dump) => dump.message)
    expect(messages).toContain('the first crash')
    expect(messages).toContain('the second crash')
  })

  it('clears the cached dump once it has been delivered', async () => {
    localStorage.setItem(CRASH_DUMP_KEY, JSON.stringify({ message: 'the earlier crash' }))
    fetchMock = installFetch(() => Promise.resolve({ ok: true, status: 200 }))

    await bootloader().catch(() => undefined)
    await flush()

    expect(localStorage.getItem(CRASH_DUMP_KEY)).toBeNull()
  })
})

describe('the crash panel', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    localStorage.clear()
    setEngineTimeScale(1)
    originalFetch = (globalThis as unknown as { fetch: unknown }).fetch
    fetchMock = installFetch(() => Promise.resolve({ ok: true, status: 200 }))
    getErrorBoundary()?.reset()
  })

  afterEach(() => {
    getErrorBoundary()?.reset()
    ;(globalThis as unknown as { fetch: unknown }).fetch = originalFetch
    document.body.innerHTML = ''
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('REACHES THE DOM when the client crashes', async () => {
    expect(document.getElementById(ERROR_PANEL_ID)).toBeNull()

    const crash = new Error('the sim exploded')
    dispatchGlobalError(crash)

    await flush()

    // The panel is not "a factory returned an object" — it is IN the
    // document, with its title and both recovery buttons.
    const panel = document.getElementById(ERROR_PANEL_ID)
    expect(panel).not.toBeNull()
    expect(document.body.contains(panel!)).toBe(true)
    expect(panel!.textContent).toContain('Something went wrong')

    const labels = Array.from(panel!.querySelectorAll('button')).map((button) => button.textContent)
    expect(labels).toEqual(['Retry', 'Return to menu'])
  })

  it('pauses the simulation when the client crashes', async () => {
    const crash = new Error('the sim exploded')
    dispatchGlobalError(crash)

    await flush()

    expect(getEngineTimeScale()).toBe(0)
  })

  it('SAVES the session when the client crashes', async () => {
    saveMapMock.mockClear()

    const crash = new Error('the sim exploded')
    dispatchGlobalError(crash)

    await flush()

    // The save is a real call into the engine's save store, not a promise the
    // panel makes to the player.
    expect(saveMapMock).toHaveBeenCalledTimes(1)
    expect(saveMapMock).toHaveBeenCalledWith('crash-autosave')
  })

  it('tells the player whether the progress was saved', async () => {
    saveMapMock.mockClear()
    saveMapMock.mockReturnValueOnce(true)

    const crash = new Error('the sim exploded')
    dispatchGlobalError(crash)

    await flush()

    const panel = document.getElementById(ERROR_PANEL_ID)
    expect(panel!.textContent).toContain('Your progress was saved')
  })

  it('does not claim the progress was saved when the save failed', async () => {
    saveMapMock.mockClear()
    saveMapMock.mockReturnValueOnce(false)

    const crash = new Error('the sim exploded')
    dispatchGlobalError(crash)

    await flush()

    const panel = document.getElementById(ERROR_PANEL_ID)
    expect(panel!.textContent).toContain('Your progress could not be saved')
  })

  it('does not stack a second panel when the same crash surfaces twice', async () => {
    const crash = new Error('the sim exploded')
    dispatchGlobalError(crash)
    dispatchGlobalError(crash)

    await flush()

    expect(document.querySelectorAll(`#${ERROR_PANEL_ID}`)).toHaveLength(1)
  })

  it('ignores a RESOURCE error, which is not a crash in the client', async () => {
    // A failed image or a blocked script reaches a window handler with no
    // `error` and no `message`. Treating it as a crash would freeze the
    // simulation over a missing sprite.
    window.dispatchEvent(new Event('error'))

    await flush()

    expect(document.getElementById(ERROR_PANEL_ID)).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(getEngineTimeScale()).toBe(1)
  })
})

describe('the boot failure path', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    localStorage.clear()
    setEngineTimeScale(1)
    originalFetch = (globalThis as unknown as { fetch: unknown }).fetch
    fetchMock = installFetch(() => Promise.resolve({ ok: true, status: 200 }))
    getErrorBoundary()?.reset()
  })

  afterEach(() => {
    getErrorBoundary()?.reset()
    ;(globalThis as unknown as { fetch: unknown }).fetch = originalFetch
    document.body.innerHTML = ''
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('RE-THROWS the boot failure instead of swallowing it', async () => {
    // There is no #canvas in the document, so the boot fails at the first
    // phase — a real failure through the real code path.
    await expect(bootloader()).rejects.toThrow('Canvas element not found in DOM')
  })

  it('shows the boot-failure modal with a retry button', async () => {
    await bootloader().catch(() => undefined)

    const bootUi = document.getElementById('bootloader-ui')
    expect(bootUi).not.toBeNull()
    expect(bootUi!.textContent).toContain('Boot failed')
    expect(bootUi!.textContent).toContain('Canvas element not found in DOM')

    const labels = Array.from(bootUi!.querySelectorAll('button')).map((button) => button.textContent)
    expect(labels).toContain('Retry boot')
  })

  it('reports the boot failure even though the error was re-thrown', async () => {
    await bootloader().catch(() => undefined)
    await flush()

    // The crash report does not depend on the global handler catching the
    // re-thrown error: the boundary reports BEFORE it re-throws, so a caller
    // that handles the rejection (the retry button does) cannot lose the
    // report.
    expect(fetchMock).toHaveBeenCalled()
    const [url] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/diagnostics/crash')
  })

  it('PERSISTS the boot-failure dump when the endpoint answers with a non-2xx', async () => {
    fetchMock = installFetch(() => Promise.resolve({ ok: false, status: 500 }))

    await bootloader().catch(() => undefined)
    await flush()

    const dumps = pendingDumps()
    expect(dumps).toHaveLength(1)
    expect(String(dumps[0].message)).toContain('Canvas element not found')
  })

  it('keeps the analytics consent control in the boot screen', async () => {
    // The consent UX shares the boot screen with the failure modal, and the
    // modal REPLACES the screen's content — so the control is captured at the
    // moment the boot screen is attached, which is the only moment it exists.
    //
    // A test that asserted "the control is there, or it is not" would pass on
    // a boot screen with no control at all, so the control is captured and
    // then EXERCISED: toggling it must write the opt-in.
    const consentControls: HTMLInputElement[] = [];
    const body = document.body as unknown as { appendChild: (node: Node) => Node };
    const originalAppend = body.appendChild.bind(document.body);
    body.appendChild = (node: Node) => {
      if (node instanceof HTMLElement) {
        const checkbox = node.querySelector('#bootloader-analytics-optin')
        if (checkbox instanceof HTMLInputElement) {
          consentControls.push(checkbox)
        }
      }
      return originalAppend(node)
    }

    try {
      await bootloader().catch(() => undefined)

      expect(consentControls).toHaveLength(1)
      const consent = consentControls[0]
      expect(consent.type).toBe('checkbox')

      consent.checked = true
      consent.dispatchEvent(new Event('change'))
      expect(localStorage.getItem('engine_analytics_optin')).toBe('true')
    } finally {
      body.appendChild = originalAppend
    }
  })
})
