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

// File: test/server/NewsFeedStore.test.ts
//
// `GET /news` READS A FILE AN OPERATOR EDITS, AND NEVER THROWS OVER IT
// ===================================================================
// The whole point of the endpoint is that a release note can be posted on the
// box while the server keeps running. So the two properties worth pinning are:
// the file it serves IS the file on disk (re-read per call — no restart, no
// cache), and a broken edit degrades to the bundled default instead of taking
// the route down.

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import { DEFAULT_NEWS_FEED } from '@shared/contracts'

import {
  loadNewsFeed,
  newsFeedFilePath,
} from '../../server/src/news/NewsFeedStore'
import {
  resetServerDataDirCacheForTests,
  resolveServerDataDir,
} from '../../server/src/system/DataPaths'

let dataDir: string
let previousDataDir: string | undefined

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-news-'))
  previousDataDir = process.env.GAME_DATA_DIR
  process.env.GAME_DATA_DIR = dataDir
  resetServerDataDirCacheForTests()
})

afterEach(() => {
  if (previousDataDir === undefined) delete process.env.GAME_DATA_DIR
  else process.env.GAME_DATA_DIR = previousDataDir
  resetServerDataDirCacheForTests()
  fs.rmSync(dataDir, { recursive: true, force: true })
})

afterAll(() => {
  // Belt and braces: a leaked override would send EVERY later suite's writes
  // into a temp directory that no longer exists.
  delete process.env.GAME_DATA_DIR
  resetServerDataDirCacheForTests()
})

describe('loadNewsFeed', () => {
  it('serves the bundled feed AND seeds an editable file on first request', () => {
    const served = loadNewsFeed()

    expect(served).toEqual(DEFAULT_NEWS_FEED)
    expect(fs.existsSync(newsFeedFilePath())).toBe(true)
    // The seed has to be a real, editable document — the operator's first
    // contact with this feature is opening the file, not reading a schema.
    const seeded = JSON.parse(fs.readFileSync(newsFeedFilePath(), 'utf8')) as unknown
    expect(seeded).toEqual(DEFAULT_NEWS_FEED)
    expect(resolveServerDataDir()).toBe(dataDir)
  })

  it('serves the file as edited — no restart, no rebuild', () => {
    loadNewsFeed() // seeds

    fs.writeFileSync(
      newsFeedFilePath(),
      JSON.stringify({
        title: 'Fresh From The Box',
        build: 'v9.9.9',
        entries: [
          {
            version: 'v9.9.9',
            date: '2026-10-11',
            title: 'Posted from the server',
            tag: 'zones',
            items: ['Written while the process was running.'],
          },
        ],
      }),
      'utf8',
    )

    const served = loadNewsFeed()
    expect(served.title).toBe('Fresh From The Box')
    expect(served.entries).toHaveLength(1)
    expect(served.entries[0]?.items[0]).toContain('Written while the process was running')
  })

  it('serves the bundled default when the file is not valid JSON', () => {
    loadNewsFeed()
    fs.writeFileSync(newsFeedFilePath(), '{ "entries": [ oops', 'utf8')

    expect(loadNewsFeed()).toEqual(DEFAULT_NEWS_FEED)
  })

  it('serves the bundled default when the file is not a feed at all', () => {
    loadNewsFeed()
    fs.writeFileSync(newsFeedFilePath(), JSON.stringify({ some: 'other document' }), 'utf8')

    expect(loadNewsFeed()).toEqual(DEFAULT_NEWS_FEED)
  })

  it('serves only the valid entries when the file is half malformed', () => {
    loadNewsFeed()
    fs.writeFileSync(
      newsFeedFilePath(),
      JSON.stringify({
        title: 'Half Broken',
        entries: [
          { version: 'v1', date: '2026-10-10', title: 'Good', items: ['kept'] },
          { version: 'v1', title: 'No date', items: ['dropped'] },
        ],
      }),
      'utf8',
    )

    const served = loadNewsFeed()
    expect(served.title).toBe('Half Broken')
    expect(served.entries).toHaveLength(1)
    expect(served.entries[0]?.title).toBe('Good')
  })

  it('recovers from a bad edit once the operator fixes the file', () => {
    // The degradation must not be sticky. A store that cached "broken" would
    // keep serving the default after the fix, which is the same bug class as a
    // stale spawn answer one world-build late.
    loadNewsFeed()
    fs.writeFileSync(newsFeedFilePath(), 'not json', 'utf8')
    expect(loadNewsFeed()).toEqual(DEFAULT_NEWS_FEED)

    fs.writeFileSync(
      newsFeedFilePath(),
      JSON.stringify({ title: 'Fixed', entries: [{ version: 'v1', date: '2026-10-10', title: 'Back', items: ['ok'] }] }),
      'utf8',
    )
    expect(loadNewsFeed().title).toBe('Fixed')
  })
})
