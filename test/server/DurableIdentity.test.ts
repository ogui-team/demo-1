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

// File: test/server/DurableIdentity.test.ts
//
// THE RESTART THAT ERASED EVERYONE
// ================================
// `usr_…` ids were minted into a `Map` and went nowhere. On the next process start the map was
// empty, so the next sign-in for the same Google account took the `existing === undefined`
// branch and minted a NEW id. The player id IS the `usr_` id, the player id IS the inventory
// filename, and it is also the scoreboard row — so one restart silently moved every signed-in
// player to an empty save and left their real one on disk, orphaned.
//
// `created: true` was returned for a returning user, which is the correct answer to the
// question that was asked of an empty map. Nothing errored.
//
// These cases run a store, throw the instance away, and build a NEW one over the same file.
// That is the only honest way to test "survives a restart" — anything that inspects one
// instance proves only that a Map works.

import { describe, expect, it, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import { FileUserIdentityStore } from '../../server/src/auth/user-identity-store'
import { FileSessionStore } from '../../server/src/auth/session-store'
import { resolveRecordFile } from '../../server/src/auth/record-store'
import { FRONTIER_JOBS } from '../../client/src/2-systems/gameplay/systems/frontier/FrontierContracts'

function tempRecordFile(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'durable-identity-'))
  return path.join(dir, name)
}

describe('account identity survives a process restart', () => {
  it('returns the SAME usr_ id for the same provider account after the store is rebuilt', () => {
    // The bug, restated as an assertion. Before the file existed this returned a different id
    // every call, and the difference is a player's entire inventory.
    const file = tempRecordFile('user-identities.json')

    const first = new FileUserIdentityStore(file)
    const created = first.upsertFromOAuth({
      provider: 'google',
      providerUserId: 'google-user-42',
      email: 'user42@example.com',
    })
    expect(created.created).toBe(true)

    // The restart. A brand new instance over the same bytes, with no shared memory — which is
    // what `new InMemoryUserIdentityStore()` on boot actually is.
    const afterRestart = new FileUserIdentityStore(file)
    const found = afterRestart.upsertFromOAuth({
      provider: 'google',
      providerUserId: 'google-user-42',
      email: 'user42@example.com',
    })

    expect(found.created).toBe(false)
    expect(found.record.userId).toBe(created.record.userId)
  })

  it('reports created:false for a returning user, so the client can tell them apart', () => {
    // `created` is load-bearing: the client uses it to decide between "you have a character"
    // and "make one". A returning user told `created: true` would be walked through creation
    // again and their existing character replaced.
    const file = tempRecordFile('user-identities.json')
    new FileUserIdentityStore(file).upsertFromOAuth({
      provider: 'discord',
      providerUserId: 'discord-7',
      email: 'seven@example.com',
    })

    const restarted = new FileUserIdentityStore(file)
    const second = restarted.upsertFromOAuth({
      provider: 'discord',
      providerUserId: 'discord-7',
      email: 'seven@example.com',
    })
    expect(second.created).toBe(false)
  })

  it('keeps identities for DIFFERENT providers apart', () => {
    // The provider is part of the lookup key. One map instead of two would merge a Google
    // account and a Discord account that happen to share an id string into one player.
    const file = tempRecordFile('user-identities.json')
    const store = new FileUserIdentityStore(file)
    const google = store.upsertFromOAuth({ provider: 'google', providerUserId: 'shared', email: 'g@example.com' })
    const discord = store.upsertFromOAuth({ provider: 'discord', providerUserId: 'shared', email: 'd@example.com' })

    expect(discord.record.userId).not.toBe(google.record.userId)

    const afterRestart = new FileUserIdentityStore(file)
    expect(afterRestart.findByProviderIdentity('google', 'shared')?.userId).toBe(google.record.userId)
    expect(afterRestart.findByProviderIdentity('discord', 'shared')?.userId).toBe(discord.record.userId)
  })

  it('normalises the provider id on load, so a hand-edited file is still reachable', () => {
    // A file written by a build that trimmed, or edited with trailing spaces, would be indexed
    // under a key that a later lookup — which trims — can never find. That is an account that
    // exists on disk and cannot be signed into, and the only symptom is `created: true`.
    const file = tempRecordFile('user-identities.json')
    const original = new FileUserIdentityStore(file)
    const created = original.upsertFromOAuth({ provider: 'google', providerUserId: 'google-user-9', email: 'nine@example.com' })
    original.findById(created.record.userId)

    const raw = JSON.parse(fs.readFileSync(file, 'utf-8')) as Array<Record<string, unknown>>
    raw[0].providerUserId = '  google-user-9  '
    fs.writeFileSync(file, JSON.stringify(raw, null, 2), 'utf-8')

    const reloaded = new FileUserIdentityStore(file)
    expect(reloaded.findByProviderIdentity('google', 'google-user-9')).not.toBeNull()
    expect(reloaded.findByProviderIdentity('google', '  google-user-9  ')).not.toBeNull()
  })

  it('rejects an unreadable record instead of repairing it into a half-account', () => {
    // `delete` is in the interface and could plausibly be called on garbage. A store that
    // "repaired" this into `{permissions: ['admin']}` would be the worst outcome available.
    const file = tempRecordFile('user-identities.json')
    fs.writeFileSync(file, JSON.stringify([
      { userId: 'usr_ok', provider: 'google', providerUserId: 'a', email: 'a@example.com', permissions: ['play'], createdAt: 1, updatedAt: 1 },
      { userId: 'usr_bad', provider: 'totally-not-a-provider', providerUserId: 'b', email: 'b@example.com', permissions: ['admin'], createdAt: 1, updatedAt: 1 },
    ], null, 2), 'utf-8')

    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const store = new FileUserIdentityStore(file)
      expect(store.findById('usr_ok')).not.toBeNull()
      expect(store.findById('usr_bad')).toBeNull()
    } finally {
      error.mockRestore()
    }
  })

  it('reports a corrupt file rather than treating it as "no accounts exist"', () => {
    // The difference that matters: an unreadable file must be VISIBLE. A `catch { return [] }`
    // turns "the identity database is broken" into "everybody is new", which is the original
    // bug wearing a different hat.
    const file = tempRecordFile('user-identities.json')
    fs.writeFileSync(file, '[{"userId": "usr_trunc', 'utf-8')

    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const store = new FileUserIdentityStore(file)
      expect(store.findByProviderIdentity('google', 'anyone')).toBeNull()
      expect(error.mock.calls.some((call) => String(call[0]).includes('not valid JSON'))).toBe(true)
    } finally {
      error.mockRestore()
    }
  })

  it('treats a missing file as a first boot, not an error', () => {
    const file = tempRecordFile('never-written.json')
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const store = new FileUserIdentityStore(file)
      expect(store.findById('usr_nobody')).toBeNull()
      expect(error).not.toHaveBeenCalled()
    } finally {
      error.mockRestore()
    }
  })
})

describe('sessions survive a process restart', () => {
  it('keeps a session alive across the restart that used to end every session', () => {
    // The cookie is the RECOVERY PATH for an expired token, and the client has a 15-minute
    // token. When both stores were in-memory, a restart on a long-running server killed the
    // session AND the token had expired — leaving a signed-in player with no way back that
    // does not involve a whole OAuth round trip.
    const file = tempRecordFile('auth-sessions.json')

    const before = new FileSessionStore(file)
    const created = before.create({
      userId: 'usr_abc123',
      permissions: ['play'],
      provider: 'google',
      isGuest: false,
      ttlMs: 60 * 60 * 1000,
    })

    const afterRestart = new FileSessionStore(file)
    const found = afterRestart.get(created.sessionId)
    expect(found).not.toBeNull()
    expect(found?.userId).toBe('usr_abc123')
    expect(found?.permissions).toEqual(['play'])
  })

  it('does not restore an expired session', () => {
    // Restoring one and then refusing it on every lookup would turn the LOAD into a
    // clock-dependent WRITE, because `findById` deletes as a side effect. That is how a test
    // asserting "a save happened" ends up depending on what time it was.
    const file = tempRecordFile('auth-sessions.json')
    const now = Date.now()
    fs.writeFileSync(file, JSON.stringify([
      { sessionId: 'sess_dead', userId: 'usr_abc', permissions: ['play'], provider: 'google', isGuest: false, createdAt: now - 10_000, expiresAt: now - 5_000 },
      { sessionId: 'sess_live', userId: 'usr_abc', permissions: ['play'], provider: 'google', isGuest: false, createdAt: now, expiresAt: now + 60_000 },
    ], null, 2), 'utf-8')

    const store = new FileSessionStore(file)
    expect(store.get('sess_dead')).toBeNull()
    expect(store.get('sess_live')).not.toBeNull()
  })

  it('honours a delete across the restart, so logout is not undone by a deploy', () => {
    const file = tempRecordFile('auth-sessions.json')
    const before = new FileSessionStore(file)
    const created = before.create({ userId: 'usr_abc', permissions: ['play'], provider: 'google', isGuest: false, ttlMs: 60_000 })
    before.delete(created.sessionId)

    expect(new FileSessionStore(file).get(created.sessionId)).toBeNull()
  })
})

describe('record files are written atomically', () => {
  it('leaves the previous complete file in place when the write throws', () => {
    // `writeFileSync` truncates first, so a crash mid-write leaves a PREFIX of valid JSON —
    // which `JSON.parse` rejects, losing every record in the file. The temp-file-then-rename
    // is what makes a reader see the old complete file or the new one, never a prefix.
    //
    // The failure is induced with a real one rather than a mocked `fs`: a DIRECTORY occupying
    // the temp path makes `writeFileSync` throw `EISDIR` in exactly the window that matters —
    // after the write has been attempted, before the rename. `vi.spyOn(fs, …)` is not
    // available here at all (the `fs` namespace is frozen under ESM), and a mock would have
    // been testing the mock's own failure rather than the store's handling of one.
    const file = tempRecordFile('records.json')
    const identity = new FileUserIdentityStore(file)
    const created = identity.upsertFromOAuth({ provider: 'google', providerUserId: 'p1', email: 'p1@example.com' })
    expect(fs.existsSync(file)).toBe(true)

    fs.mkdirSync(`${file}.tmp`)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(() => identity.upsertFromOAuth({ provider: 'google', providerUserId: 'p2', email: 'p2@example.com' })).toThrow()
    } finally {
      error.mockRestore()
    }

    // The destination was never opened for writing, so the first account is still readable —
    // and the file is still parseable, which is the property that matters.
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as Array<Record<string, unknown>>
    expect(parsed).toHaveLength(1)
    expect(parsed[0].userId).toBe(created.record.userId)
  })

  it('leaves no temp file behind after a successful save', () => {
    // A stale `<file>.tmp` is harmless but confusing, and a test that counts files in the data
    // directory would trip over it. This also pins that the rename actually happens rather
    // than the store falling back to a direct write.
    const file = tempRecordFile('records.json')
    const identity = new FileUserIdentityStore(file)
    identity.upsertFromOAuth({ provider: 'google', providerUserId: 'p1', email: 'p1@example.com' })
    identity.upsertFromOAuth({ provider: 'google', providerUserId: 'p2', email: 'p2@example.com' })

    expect(fs.existsSync(`${file}.tmp`)).toBe(false)
    expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toHaveLength(2)
  })

  it('routes every record file through DataPaths, so a build cannot delete it', () => {
    // The `dist/` deletion took every inventory on every deploy, because the store built its
    // own `path.resolve(__dirname, …)`. A THIRD store that did the same would reintroduce it
    // with a different filename — and this one holds the identities the inventories are keyed
    // on, so losing it loses them too.
    const resolved = resolveRecordFile('user-identities.json')
    expect(resolved.split(path.sep)).not.toContain('dist')
    expect(resolved.endsWith('user-identities.json')).toBe(true)
  })
})

describe('shared unions cannot drift from the tables typed against them', () => {
  it('has a FRONTIER_JOBS entry for every shared job id', () => {
    // `FRONTIER_JOBS` stayed client-side and is typed `Record<FrontierJobId, …>`, while the
    // union moved to shared contracts so the server could validate a sheet. This is the check
    // that the two halves are still the same set — the compiler enforces it at the table, and
    // this pins it at runtime for the case where someone widens the union via a cast.
    const shared = ['neutral', 'hunter', 'thief'] as const
    for (const id of shared) {
      expect(FRONTIER_JOBS[id]).toBeDefined()
    }
    expect(Object.keys(FRONTIER_JOBS).sort()).toEqual([...shared].sort())
  })
})
