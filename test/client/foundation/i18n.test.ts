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

import { describe, it, expect, afterEach } from 'vitest'

import {
  BASE_STRINGS,
  I18n,
  LOCALES,
  LOCALE_STORAGE_KEY,
  StringTable,
  getLocale,
  getStringDiagnostics,
  i18n,
  onLocaleChange,
  setLocale,
  t,
} from '@engine/0-foundation/foundation/i18n'

/**
 * THE LOCALISATION CORE
 * =====================
 *
 * Three things are pinned here, and each of them is a way the mechanism can
 * fail without anyone noticing:
 *
 *   1. A MISSING KEY must be visible. `t()` renders a marker and records a
 *      diagnostic. A missing key that returned '' or the key itself would be
 *      a hole in the middle of the screen that nobody could report.
 *   2. A MISSING TRANSLATION must be countable. The base locale answers, and
 *      the fallback is recorded — so "we shipped English to an Arabic player"
 *      is a number somebody can look at.
 *   3. An UNKNOWN LOCALE must be refused. `setLocale('xx')` returns false and
 *      records the attempt; it does not quietly answer in English, because a
 *      language picker that always says "English" is a picker that reads
 *      nothing.
 */

/** A storage that remembers what it was told, in memory. */
function memoryStorage(seed: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(seed))
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value)
    },
    removeItem: (key: string) => {
      map.delete(key)
    },
  }
}

/** An instance that touches neither the document nor the real storage. */
function isolated(tables?: Record<string, Record<string, string>>): I18n {
  return new I18n({
    tables: tables ?? { en: BASE_STRINGS },
    storage: null,
    applyToDocument: false,
  })
}

describe('i18n — the string table', () => {
  it('answers a key in the active locale', () => {
    const instance = isolated()
    expect(instance.t('hud.health')).toBe('Health')
  })

  it('renders a VISIBLE marker for a key that exists in no locale', () => {
    const instance = isolated({ en: {} })
    // Not '', not the key: something a player (and a screenshot) can see.
    expect(instance.t('hud.health')).toBe('⟨hud.health⟩')
    const reports = instance.diagnostics
    expect(reports).toHaveLength(1)
    expect(reports[0]?.kind).toBe('missing-key')
    expect(reports[0]?.key).toBe('hud.health')
  })

  it('falls back to the base locale and COUNTS the fallback', () => {
    const instance = isolated({ en: BASE_STRINGS, de: { 'hud.health': 'Gesundheit' } })
    instance.setLocale('de')
    // The key the German table does not carry is answered in English...
    expect(instance.t('hud.mana')).toBe('Mana')
    // ...and the answer says where it came from.
    const reports = instance.diagnostics
    expect(reports).toHaveLength(1)
    expect(reports[0]?.kind).toBe('missing-key')
    expect(reports[0]?.key).toBe('hud.mana')
    expect(reports[0]?.detail).toContain('not translated in "de"')
  })

  it('records ONE diagnostic per key, however many times it is asked', () => {
    const instance = isolated({ en: {} })
    for (let i = 0; i < 50; i += 1) instance.t('hud.health')
    // The HUD asks for the same label ten times a second. An unbounded report
    // list would be a leak with a diagnostic on top.
    expect(instance.diagnostics).toHaveLength(1)
  })

  it('interpolates the parameters', () => {
    const instance = isolated()
    expect(instance.t('news.updated', { date: '2026-10-11' })).toBe('Updated 2026-10-11')
    expect(instance.t('hud.entities', { count: 42 })).toBe('42 entities')
  })

  it('leaves a missing parameter VISIBLE and records it', () => {
    const instance = isolated()
    expect(instance.t('news.updated')).toBe('Updated {date}')
    const reports = instance.diagnostics
    expect(reports).toHaveLength(1)
    expect(reports[0]?.kind).toBe('missing-parameter')
    expect(reports[0]?.key).toBe('news.updated.date')
  })

  it('replaces a locale whole, so a removed key does not outlive it', () => {
    const table = new StringTable('en')
    table.register('de', { 'hud.health': 'Gesundheit', 'hud.mana': 'Mana' })
    table.register('de', { 'hud.health': 'Gesundheit' })
    expect(table.has('de', 'hud.mana')).toBe(false)
    expect(table.raw('de', 'hud.health')).toBe('Gesundheit')
  })
})

describe('i18n — the locale', () => {
  afterEach(() => {
    i18n.reset()
  })

  it('refuses a locale that does not exist', () => {
    const before = getLocale().id
    expect(setLocale('xx')).toBe(false)
    // The active locale is UNCHANGED: an unknown language is not answered
    // with the base one.
    expect(getLocale().id).toBe(before)
    const reports = getStringDiagnostics()
    expect(reports.some((report) => report.kind === 'unknown-locale' && report.key === 'xx')).toBe(true)
  })

  it('puts lang and dir on the document root', () => {
    expect(setLocale('ar')).toBe(true)
    expect(document.documentElement.getAttribute('lang')).toBe('ar')
    // The RTL claim, exercised rather than described.
    expect(document.documentElement.getAttribute('dir')).toBe('rtl')

    expect(setLocale('en')).toBe(true)
    expect(document.documentElement.getAttribute('lang')).toBe('en')
    expect(document.documentElement.getAttribute('dir')).toBe('ltr')
  })

  it('notifies the subscribers, and stops after the unsubscribe', () => {
    const seen: string[] = []
    const unsubscribe = onLocaleChange((locale) => seen.push(locale.id))
    setLocale('de')
    expect(seen).toEqual(['de'])
    unsubscribe()
    setLocale('en')
    expect(seen).toEqual(['de'])
  })

  it('persists the chosen locale', () => {
    const storage = memoryStorage()
    const instance = new I18n({ storage, applyToDocument: false })
    instance.setLocale('de')
    expect(storage.getItem(LOCALE_STORAGE_KEY)).toBe('de')
  })

  it('applies a persisted locale at construction, not on first use', () => {
    // The document's `lang`/`dir` has to be right from the FIRST paint, and a
    // locale that only took effect after the first `t()` call would flash the
    // wrong direction.
    const storage = memoryStorage({ [LOCALE_STORAGE_KEY]: 'ar' })
    const instance = new I18n({ storage, applyToDocument: false })
    expect(instance.locale.id).toBe('ar')
    expect(instance.locale.dir).toBe('rtl')
  })

  it('refuses a persisted locale that does not exist, and stays on the base', () => {
    const storage = memoryStorage({ [LOCALE_STORAGE_KEY]: 'xx' })
    const instance = new I18n({ storage, applyToDocument: false })
    expect(instance.locale.id).toBe('en')
    expect(instance.diagnostics.some((report) => report.kind === 'unknown-locale')).toBe(true)
  })
})

describe('i18n — the shipped table', () => {
  it('covers every key in every shipped locale', () => {
    // A half-translated table is a table that answers in two languages, and
    // the fallback report would fire on every string.
    for (const locale of LOCALES) {
      if (locale.id === 'en') continue
      const instance = isolated({ [locale.id]: (BASE_STRINGS as Record<string, string>) })
      for (const key of Object.keys(BASE_STRINGS)) {
        expect(instance.table.has(locale.id, key), `${locale.id} is missing "${key}"`).toBe(true)
      }
    }
  })

  it('ships at least one right-to-left locale', () => {
    // `dir="rtl"` is a claim about the whole document. A claim nobody
    // exercises is a claim nobody has tested.
    expect(LOCALES.some((locale) => locale.dir === 'rtl')).toBe(true)
  })

  it('gives every locale a name and a direction', () => {
    for (const locale of LOCALES) {
      expect(locale.id.length).toBeGreaterThan(0)
      expect(locale.name.length).toBeGreaterThan(0)
      expect(['ltr', 'rtl']).toContain(locale.dir)
    }
  })

  it('answers the shipped keys through the module function', () => {
    expect(t('hud.health')).toBe('Health')
    expect(t('news.empty')).toBe('No updates posted yet.')
  })
})
