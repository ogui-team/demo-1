// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - the set of files
// that fails under `--environment node` - not a scan for the word "document":
// a file can reach the DOM through a helper, and a scan for the word would
// get that wrong in both directions.

// File: test/client/engine/ui/LocalisationSlice.test.ts
//
// THE FIRST LOCALISATION SLICE — MAIN MENU, HUD, AND THE LINT THAT KEEPS THEM
// ========================================================================
//
// Three things are pinned here, and each of them is a way this feature can
// be GREEN while being DEAD:
//
//   1. THE LINT HAS TO MATCH. A source-scanning rule whose region extraction
//      silently matches nothing reports nothing and passes on any input
//      whatsoever — including the bug it exists to catch. Seven of the wave's
//      failures were exactly that. So the scan's own counts are asserted
//      BEFORE its verdict is believed.
//
//   2. EVERY KEY MUST HAVE A READER. A string table with entries nothing
//      renders is a table that lies. The table is compared against the
//      `t('…')` calls in the panels that are supposed to render it, in both
//      directions: no key without a reader, and no reader without a key.
//
//   3. A LANGUAGE CHANGE MUST RE-RENDER. A panel that is BUILT in a language
//      and never re-built says "Health" to an Arabic player. The switch is
//      not the table — the switch is the panels answering it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  collectUnlocalisedUiStrings,
  SCOPED_UI_FILES,
} from '@engine/4-runtime/ui/i18n/i18nLiteralRule.mjs'
import { BASE_STRINGS, i18n, setLocale } from '@engine/0-foundation/foundation/i18n'
import { HUDSystem } from '@engine/2-systems/gameplay/systems/HUDSystem'
import { MainMenuRenderer } from '@engine/4-runtime/ui/MainMenuRenderer'
import { StateManager } from '@engine/4-runtime/runtime/foundation/state/StateManager'

const HERE = path.dirname(fileURLToPath(import.meta.url))
/** `test/client/engine/ui` → the repository root. */
const REPO_ROOT = path.resolve(HERE, '..', '..', '..', '..')

/** The scoped panels, read from disk exactly as the script would read them. */
function scopedEntries(): Array<{ file: string; content: string }> {
  return SCOPED_UI_FILES.map((file) => ({
    file,
    content: fs.readFileSync(path.join(REPO_ROOT, file), 'utf-8'),
  }))
}

/** Every `t('…')` key a scoped panel reads. */
function keysReadByPanels(): string[] {
  const source = scopedEntries()
    .map((entry) => entry.content)
    .join('\n')
  const keys: string[] = []
  for (const match of source.matchAll(/\bt\s*\(\s*'([A-Za-z][\w.]*)'/g)) {
    keys.push(match[1]!)
  }
  return keys
}

describe('the localisation slice — the lint', () => {
  it('finds no untranslated literal in the scoped panels', () => {
    const result = collectUnlocalisedUiStrings(scopedEntries())
    expect(
      result.violations.map((violation) => `${violation.file}:${violation.line} ${violation.text}`),
    ).toEqual([])
  })

  it('PROVES it matched, before believing its verdict', () => {
    // A rule that read an empty region and reported nothing would pass the
    // assertion above on ANY input — including the untranslated strings it
    // exists to catch. So the scan's own counts are asserted here, and they
    // have to be non-zero.
    const result = collectUnlocalisedUiStrings(scopedEntries())
    expect(result.scanned.files).toBe(SCOPED_UI_FILES.length)
    expect(result.scanned.sinks).toBeGreaterThan(0)
    expect(result.scanned.literals).toBeGreaterThan(0)
  })

  it('reports a hardcoded literal — the rule can fail', () => {
    const result = collectUnlocalisedUiStrings([
      { file: 'synthetic.ts', content: "el.textContent = 'Health';\n" },
    ])
    expect(result.violations).toHaveLength(1)
    expect(result.violations[0]?.text).toBe('Health')
    expect(result.violations[0]?.sink).toBe('textContent')
  })

  it('reports a hardcoded literal inside a template', () => {
    const result = collectUnlocalisedUiStrings([
      { file: 'synthetic.ts', content: 'el.textContent = `Updated ${feed.date}`;\n' },
    ])
    expect(result.violations).toHaveLength(1)
    expect(result.violations[0]?.text).toContain('Updated')
  })

  it('leaves translated text, numbers, separators and data alone', () => {
    const content = [
      "el.textContent = t('hud.health');",
      "el.textContent = '100';",
      'el.textContent = `${a} · ${b}`;',
      'el.textContent = item.label;',
      "el.textContent = '';",
    ].join('\n')
    const result = collectUnlocalisedUiStrings([{ file: 'synthetic.ts', content }])
    expect(result.violations).toEqual([])
    // The scan still SAW the sinks — five of them — so the clean verdict is
    // a clean verdict and not a scan that matched nothing.
    expect(result.scanned.sinks).toBe(5)
  })
})

describe('the localisation slice — the table and its readers', () => {
  it('gives every key in the table a reader in a panel', () => {
    const read = new Set(keysReadByPanels())
    // The scan matched: a reader-extraction that found nothing would make
    // the assertion below pass on any table whatsoever.
    expect(read.size).toBeGreaterThan(0)
    const dead = Object.keys(BASE_STRINGS).filter((key) => !read.has(key))
    expect(dead, 'these table entries are read by nothing').toEqual([])
  })

  it('gives every key a panel reads an entry in the table', () => {
    const unknown = keysReadByPanels().filter((key) => !(key in BASE_STRINGS))
    expect(unknown, 'these panels read a key the table does not have').toEqual([])
  })
})

describe('the localisation slice — the wiring', () => {
  let hud: HUDSystem | null = null
  let renderer: MainMenuRenderer | null = null

  beforeEach(() => {
    document.body.innerHTML = ''
    // The feed fetch is a network call in production; the panel falls back to
    // the bundled feed, which is the path the assertion below needs.
    vi.stubGlobal('fetch', async () => {
      throw new Error('offline in the test')
    })
  })

  afterEach(() => {
    renderer?.destroy()
    hud?.unmount()
    renderer = null
    hud = null
    i18n.reset()
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('re-labels the HUD when the language changes', () => {
    hud = new HUDSystem({ stateManager: new StateManager() })
    hud.mount()
    const label = document.getElementById('_hud_health_label')
    expect(label?.textContent, 'the HUD must expose its health caption').toBe('Health')

    setLocale('de')
    // The caption follows the language — the HUD is not merely BUILT in a
    // language and left there.
    expect(label?.textContent).toBe('Gesundheit')
  })

  it('re-renders the menu chrome when the language changes', () => {
    renderer = new MainMenuRenderer()
    const closeBtn = document.querySelector<HTMLButtonElement>('#cs-main-menu button')
    expect(closeBtn, 'the menu must have a close button').not.toBeNull()
    expect(closeBtn?.title).toBe('Close menu (ESC)')

    setLocale('de')
    expect(closeBtn?.title).toBe('Menü schließen (ESC)')
  })

  it('keeps the menu selection across a language change', () => {
    renderer = new MainMenuRenderer()
    renderer.render({
      title: 'NEXUS',
      items: [
        { label: 'One', selected: false },
        { label: 'Two', selected: false },
      ],
    })
    renderer.updateSelection(1)
    setLocale('de')
    // A re-render that drops the selection is a menu that jumps back to the
    // top row every time the player changes language.
    const rows = document.querySelectorAll('#cs-main-menu [data-menu-index]')
    const selected = Array.from(rows).find((row) =>
      (row as HTMLElement).style.background.includes('56, 120, 240'),
    )
    expect(selected?.getAttribute('data-menu-index')).toBe('1')
  })

  it('mirrors the HUD panels when the language runs right to left', () => {
    hud = new HUDSystem({ stateManager: new StateManager() })
    hud.mount()
    const health = document.querySelector<HTMLElement>('[data-hud="health"]')
    expect(health).not.toBeNull()
    // Left-to-right: the health panel is on the left.
    expect(health?.style.left).not.toBe('')

    setLocale('ar')
    expect(document.documentElement.getAttribute('dir')).toBe('rtl')
    // Right-to-left: the health panel is on the RIGHT, because a layout that
    // mirrors one side has to mirror the other.
    expect(health?.style.right).not.toBe('')
    expect(health?.style.left).toBe('')
  })
})
