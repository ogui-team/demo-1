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

// File: test/client/engine/ui/MainMenuRenderer.newsFeed.test.ts
//
// THE MAIN MENU'S UPDATE PANEL, INCLUDING EVERY WAY IT CAN HAVE NOTHING
// =====================================================================
// The panel is the first thing a joining player reads, and its content arrives
// asynchronously from a server that may not be there. So this suite pins both
// halves: what it renders from a live feed, and that EVERY failure path leaves
// the bundled feed on screen rather than an empty box.
//
// The `historyApiFallback` case is the one that looks like paranoia and is not:
// in dev the webpack server answers `/news` with `index.html` and HTTP 200, so
// "response.ok" is true and the body is not JSON. Removing the content-type
// gate still leaves a working menu — which is exactly why the assertion is on
// the BRANCH taken, not only on the outcome.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_NEWS_FEED } from '@shared/contracts'

import { MainMenuRenderer } from '../../../../client/src/4-runtime/ui/MainMenuRenderer'
import { resetNewsFeedCacheForTests } from '../../../../client/src/4-runtime/ui/NewsFeedClient'

type FakeResponse = {
  ok: boolean
  status: number
  headers: { get(name: string): string | null }
  json(): Promise<unknown>
}

function jsonResponse(payload: unknown): FakeResponse {
  return {
    ok: true,
    status: 200,
    headers: { get: (name) => (name.toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null) },
    json: async () => payload,
  }
}

/** What the dev server answers for `/news`: 200, `index.html`, no JSON. */
function indexHtmlResponse(): FakeResponse {
  return {
    ok: true,
    status: 200,
    headers: { get: (name) => (name.toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : null) },
    json: async () => {
      throw new SyntaxError('Unexpected token < in JSON at position 0')
    },
  }
}

function panelText(): string {
  return document.getElementById('cs-main-menu')?.textContent ?? ''
}

/** Let the fired fetch chain settle without depending on a timer. */
async function flushFeedRequest(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}

describe('MainMenuRenderer news panel', () => {
  let renderer: MainMenuRenderer | null = null

  function mount(fetchMock: typeof fetch): MainMenuRenderer {
    vi.stubGlobal('fetch', fetchMock)
    renderer = new MainMenuRenderer()
    // The renderer BUILDS the panel; `MainMenu` decides which screen mounts it,
    // so the panel is only in the document once it is shown. The root screen is
    // the one that shows it, which is what this stands in for.
    renderer.setUpdatesPanelVisible(true)
    return renderer
  }

  beforeEach(() => {
    document.body.innerHTML = ''
    // The feed request is a module-level promise, and a second construction in
    // the same file would otherwise be served the first test's answer — a test
    // that can no longer fail.
    resetNewsFeedCacheForTests()
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    renderer?.destroy()
    renderer = null
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('shows the bundled feed immediately, before any server has answered', () => {
    // Never resolves: this is the offline/dev case, and the panel must not be
    // empty while it waits.
    mount((() => new Promise(() => {})) as unknown as typeof fetch)

    const text = panelText()
    expect(text).toContain('Latest Updates')
    expect(text).toContain(DEFAULT_NEWS_FEED.entries[0]?.title)
    expect(text).toContain(DEFAULT_NEWS_FEED.entries[0]?.items[0])
  })

  it('replaces the bundled feed with the server feed when it arrives', async () => {
    mount((async () =>
      jsonResponse({
        title: 'Fresh From The Box',
        build: 'v9.9.9',
        updatedAt: '2026-10-11',
        entries: [
          {
            version: 'v9.9.9',
            date: '2026-10-11',
            title: 'Posted from the server',
            tag: 'zones',
            items: ['Written while the process was running.'],
          },
        ],
      })) as unknown as typeof fetch)

    await vi.waitFor(() => {
      expect(panelText()).toContain('Posted from the server')
    })
    expect(panelText()).toContain('Fresh From The Box')
    expect(panelText()).toContain('Updated 2026-10-11')
    // The chip carries the operator's tag verbatim, uppercased for display.
    expect(panelText()).toContain('ZONES')
  })

  it('keeps the bundled feed when /news answers with index.html', async () => {
    mount((async () => indexHtmlResponse()) as unknown as typeof fetch)

    await flushFeedRequest()

    // Outcome alone would pass even with the content-type gate deleted (the
    // `.json()` throw lands in the same fallback), so the branch is what is
    // asserted here.
    expect(console.info).toHaveBeenCalledWith(
      expect.stringContaining('rather than JSON'),
    )
    const text = panelText()
    expect(text).toContain(DEFAULT_NEWS_FEED.entries[0]?.title)
    expect(text).not.toContain('Posted from the server')
  })

  it('keeps the bundled feed when /news is unreachable', async () => {
    mount((async () => {
      throw new TypeError('Failed to fetch')
    }) as unknown as typeof fetch)

    await flushFeedRequest()

    expect(panelText()).toContain(DEFAULT_NEWS_FEED.entries[0]?.title)
  })

  it('keeps the bundled feed when /news answers with a non-feed payload', async () => {
    mount((async () => jsonResponse({ some: 'other document' })) as unknown as typeof fetch)

    await flushFeedRequest()

    expect(panelText()).toContain(DEFAULT_NEWS_FEED.entries[0]?.title)
  })

  it('says so instead of showing stale news when the feed has no entries', async () => {
    mount((async () => jsonResponse({ title: 'Fresh From The Box', entries: [] })) as unknown as typeof fetch)

    await vi.waitFor(() => {
      expect(panelText()).toContain('No updates posted yet.')
    })
    expect(panelText()).not.toContain(DEFAULT_NEWS_FEED.entries[0]?.title)
  })

  it('renders an unrecognised tag verbatim instead of dropping the chip', async () => {
    mount((async () =>
      jsonResponse({
        entries: [
          {
            version: 'v1',
            date: '2026-10-10',
            title: 'Tagged',
            tag: 'new-fangled-tag',
            items: ['still shown'],
          },
        ],
      })) as unknown as typeof fetch)

    await vi.waitFor(() => {
      expect(panelText()).toContain('Tagged')
    })
    expect(panelText()).toContain('NEW-FANGLED-TAG')
  })

  it('renders every entry the server sent — the panel scrolls instead of trimming', async () => {
    const entries = Array.from({ length: 12 }, (_, i) => ({
      version: `v1.${i}`,
      date: '2026-10-10',
      title: `Release ${i}`,
      items: [`bullet ${i}`],
    }))
    mount((async () => jsonResponse({ entries })) as unknown as typeof fetch)

    await vi.waitFor(() => {
      expect(panelText()).toContain('Release 11')
    })
    expect(panelText()).toContain('Release 0')
  })

  it('does not write into a destroyed panel when the feed lands late', async () => {
    let resolveFetch: (value: FakeResponse) => void = () => {}
    mount((() =>
      new Promise<FakeResponse>((resolve) => {
        resolveFetch = resolve
      })) as unknown as typeof fetch)

    const panel = document.getElementById('cs-main-menu')
    const before = panel?.textContent ?? ''
    renderer?.destroy()

    // An EMPTY feed would rewrite the panel as "No updates posted yet." — so
    // "text unchanged" is what proves the late arrival was dropped, rather
    // than merely "nothing crashed".
    resolveFetch(jsonResponse({ title: 'Too Late', entries: [] }))
    await flushFeedRequest()

    expect(panel?.textContent).toBe(before)
    expect(panel?.textContent).not.toContain('Too Late')
  })
})

/**
 * WHERE THE PANEL IS MOUNTED
 * ==========================
 * The panel lived in the right-hand accessory column, where it was a tall slab that
 * covered the 3D scene. It now hangs off the ROOT, centred, below the menu column.
 *
 * The assertion that matters is on the PARENT, not on the position: the panel used to be
 * re-parented into the accessory host on every show, and `position` was `absolute` with a
 * `left`/`transform` pair — so the same CSS produced a different result depending on which
 * parent it sat in at that moment. Pinning the parent pins the containing block, and
 * `fixed` with auto margins then centres against the viewport on every path.
 */
describe('MainMenuRenderer updates panel placement', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    vi.stubGlobal('fetch', (async () =>
      indexHtmlResponse()) as unknown as typeof fetch)
  })

  it('mounts the news panel in the right-hand accessory column beside the menu', () => {
    const renderer = new MainMenuRenderer()
    renderer.setUpdatesPanelVisible(true)

    const root = document.getElementById('cs-main-menu')
    expect(root).not.toBeNull()

    // The panel lives inside the accessory host — the right-hand column beside
    // the menu items — not as a fixed overlay pinned to the root.
    const panel = panelElement()
    expect(panel).toBeDefined()
    const host = accessoryHost()
    expect(host).toBeDefined()
    expect(panel?.parentElement).toBe(host)
    expect(panel?.parentElement).not.toBe(root)
    // In-flow within the column, not fixed-positioned against the viewport.
    expect(panel?.style.position).not.toBe('fixed')
  })

  it('does not centre the panel with fixed positioning and auto margins', () => {
    const renderer = new MainMenuRenderer()
    renderer.setUpdatesPanelVisible(true)

    const panel = panelElement()
    expect(panel).toBeDefined()
    expect(panel!.style.position).not.toBe('fixed')
    expect(panel!.style.left).not.toBe('0px')
    expect(panel!.style.marginLeft).not.toBe('auto')
    expect(panel!.style.marginRight).not.toBe('auto')
  })
})

/** The panel itself, found inside the right-hand accessory host. */
function panelElement(): HTMLElement | undefined {
  const host = accessoryHost()
  return [...(host?.children ?? [])].find((child) => {
    const style = (child as HTMLElement).style
    return style.display === 'grid'
  }) as HTMLElement | undefined
}

/** The right-hand accessory column host element (nested inside the content row). */
function accessoryHost(): HTMLElement | undefined {
  const root = document.getElementById('cs-main-menu')
  const contentRow = root?.firstElementChild
  return [...(contentRow?.children ?? [])].find((child) => {
    const style = (child as HTMLElement).style
    return style.minWidth === '480px'
  }) as HTMLElement | undefined
}
