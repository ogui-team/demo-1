// File: test/shared/newsFeed.test.ts
//
// THE NEWS FEED CONTRACT
// ======================
// `parseNewsFeed` is the only thing standing between an operator hand-editing
// JSON on a server box and the main menu every joining player reads. It is
// allowed to be lenient about a single bad entry and strict about the overall
// shape — and it is NOT allowed to drop anything silently, which is what the
// `droppedEntries` count is for.

import { describe, expect, it } from 'vitest'

import {
  DEFAULT_NEWS_FEED,
  NEWS_MAX_ENTRIES,
  parseNewsFeed,
  type NewsFeed,
} from '../../packages/shared-contracts/src/news/news-feed'
import { AURELIA_SPAWN_ZONES } from '../../packages/shared-contracts/src/world/aurelia-zones'
import { WEAPON_PRESETS } from '../../packages/shared-contracts/src/gameplay/weapons'

function entry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 'v9.9.9',
    date: '2026-10-10',
    title: 'A headline',
    items: ['Something happened.'],
    ...overrides,
  }
}

function feed(entries: unknown[]): Record<string, unknown> {
  return { title: 'Latest Updates', entries }
}

describe('parseNewsFeed', () => {
  it('accepts a well-formed feed and trims its strings', () => {
    const { feed: parsed, droppedEntries } = parseNewsFeed({
      title: '  Patch Notes  ',
      build: ' v9 ',
      updatedAt: ' 2026-10-10 ',
      entries: [entry({ title: '  Headline  ', items: ['  bullet  ', ''] })],
    })

    expect(droppedEntries).toBe(0)
    expect(parsed).not.toBeNull()
    expect(parsed?.title).toBe('Patch Notes')
    expect(parsed?.build).toBe('v9')
    expect(parsed?.updatedAt).toBe('2026-10-10')
    expect(parsed?.entries[0]).toEqual({
      version: 'v9.9.9',
      date: '2026-10-10',
      title: 'Headline',
      items: ['bullet'],
    })
  })

  it('is not a feed when the payload has no entries array', () => {
    for (const payload of [null, undefined, 'news', 42, [], {}, { entries: 'nope' }, { entries: { length: 1 } }]) {
      expect(parseNewsFeed(payload).feed).toBeNull()
    }
  })

  it('treats an EMPTY entries array as a real answer, not as a broken one', () => {
    // The operator clearing the file has to be able to take the news down.
    // Returning `null` here would send every client back to the bundled
    // default and put removed updates back on screen for everyone.
    const { feed: parsed, droppedEntries } = parseNewsFeed(feed([]))
    expect(droppedEntries).toBe(0)
    expect(parsed?.entries).toEqual([])
  })

  it('keeps a tag it does not recognise, verbatim', () => {
    // `tag` is free-form on purpose. A parser that validated it against a list
    // would make a typo disappear from the panel entirely.
    const { feed: parsed } = parseNewsFeed(feed([entry({ tag: '  new-fangled-tag  ' })]))
    expect(parsed?.entries[0]?.tag).toBe('new-fangled-tag')
  })

  it('drops a malformed entry and COUNTS it', () => {
    const { feed: parsed, droppedEntries } = parseNewsFeed(
      feed([
        entry(),
        entry({ title: '' }),
        entry({ date: 20261010 }),
        entry({ items: 'one-liner' }),
        entry({ items: ['   '] }),
        // No headline at all — spelled out rather than built from `entry()`,
        // which fills in every field and would make this one valid.
        { version: 'v1', date: '2026-10-10', items: ['body without a title'] },
        { not: 'an entry at all' },
        'a string among entries',
      ]),
    )

    expect(parsed?.entries).toHaveLength(1)
    expect(droppedEntries).toBe(7)
  })

  it('caps a runaway feed and counts what it trimmed', () => {
    const many = Array.from({ length: NEWS_MAX_ENTRIES + 5 }, (_, i) =>
      entry({ title: `Entry ${i}` }),
    )
    const { feed: parsed, droppedEntries } = parseNewsFeed(feed(many))

    expect(parsed?.entries).toHaveLength(NEWS_MAX_ENTRIES)
    expect(parsed?.entries[0]?.title).toBe('Entry 0')
    expect(droppedEntries).toBe(5)
  })
})

describe('DEFAULT_NEWS_FEED', () => {
  it('parses clean — it is what the server seeds and what the client falls back to', () => {
    const { feed: parsed, droppedEntries } = parseNewsFeed(DEFAULT_NEWS_FEED)
    expect(droppedEntries).toBe(0)
    expect(parsed).not.toBeNull()
    expect(parsed?.entries.length).toBeGreaterThan(0)
    for (const item of parsed?.entries ?? []) {
      expect(item.items.length).toBeGreaterThan(0)
    }
  })

  it('claims a district count that the zone table actually has', () => {
    // The bullet says "23 districts". If a zone is added and the bullet is
    // not, players read a stale number with nothing anywhere complaining —
    // a docblock that lies, in bullet form.
    //
    // 23, not 27: the four Verdant Deep districts were removed on 2026-10-10
    // as unreachable content (see the removal note in the zone table).
    const zones = DEFAULT_NEWS_FEED.entries.find((entry) => entry.tag === 'zones')
    const claim = zones?.items[0] ?? ''
    expect(AURELIA_SPAWN_ZONES.length).toBe(23)
    expect(claim).toContain(`${AURELIA_SPAWN_ZONES.length} districts`)
  })

  it('names weapons that exist in the preset table', () => {
    const named = Object.values(WEAPON_PRESETS).map((definition) => definition.name)
    const weapons = DEFAULT_NEWS_FEED.entries.find((entry) => entry.tag === 'weapons')
    const claim = weapons?.items[0] ?? ''
    for (const weapon of ['Longbranch Repeater', 'Ember Jet', 'Ritual Glaive', 'Bonewright Nailgun', 'Serrated Karambit']) {
      expect(named, `WEAPON_PRESETS should contain "${weapon}"`).toContain(weapon)
      expect(claim, `the weapons bullet should mention "${weapon}"`).toContain(weapon)
    }
  })

  it('is newest-first, so the newest release is what a joining player sees', () => {
    const dates = (DEFAULT_NEWS_FEED as NewsFeed).entries.map((e) => e.date)
    const sorted = [...dates].sort().reverse()
    expect(dates).toEqual(sorted)
  })
})
