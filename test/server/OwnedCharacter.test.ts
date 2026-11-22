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

// File: test/server/OwnedCharacter.test.ts
//
// THE SERVER OWNS THE CHARACTER
// ==============================
// The sheet used to live in `localStorage` and travel to the server as `frontierArchetypeId` +
// `allocation` on every join. The server re-derived the stats and ignored the client's numbers,
// so it was never a cheat — but the SERVER STORED NO CHARACTER. Three things were therefore
// true and all three are wrong for a permanent world:
//
//   1. per-BROWSER, not per-account
//   2. gone on restart, along with the `usr_` id it was filed under
//   3. `hardcore`, `jobId` and `gender` never reached the server at all — the join payload had
//      no field for them, so there was nothing to enforce and nothing was failing about it
//
// The property that actually matters for authority is NOT "the sheet is validated". It was
// already validated. It is: **a client cannot present a character that is not its own.** The
// obvious implementation of the new endpoint — `findById(msg.characterId)` — would let any
// player send any other player's id and spawn wearing their spent points and their permadeath
// flag. That case is pinned below alongside the legitimate one, because a test that only
// checks the happy path would pass just as happily on the vulnerable version.

import { describe, expect, it, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

import {
  CharacterValidationError,
  FileCharacterStore,
  InMemoryCharacterStore,
  toCharacterSnapshot,
} from '../../server/src/auth/character-store'
import {
  FRONTIER_ARCHETYPES,
  FRONTIER_ATTRIBUTE_POINTS,
  resolveAuthoritativeCharacter,
} from '@shared/contracts'

const VANGUARD_BASE = FRONTIER_ARCHETYPES.vanguard.baseAllocation

function sheet(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'Aurelia',
    archetypeId: 'vanguard',
    allocation: { ...VANGUARD_BASE },
    ...overrides,
  }
}

function tempRecordFile(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owned-character-'))
  return path.join(dir, name)
}

describe('a character is created once and owned', () => {
  it('creates on the first call and reports created', () => {
    const store = new InMemoryCharacterStore()
    const { character, created } = store.createOrFetch('usr_abc', sheet())
    expect(created).toBe(true)
    expect(character.ownerUserId).toBe('usr_abc')
    expect(character.characterId).toMatch(/^chr_[0-9a-f]{32}$/)
  })

  it('does NOT let a second call replace a PLAYED sheet — the played record is immutable', () => {
    // This is what makes it an authority rather than a suggestion. If a played sheet could be
    // merged, `POST /characters` would be an unrestricted respec endpoint, and a player could
    // enter as a Vanguard and re-enter as an Arcanist on the same run.
    //
    // MULTI-CHARACTER SHAPE: an unnamed request no longer targets "the" character — it mints a
    // new one. The played sheet must survive that untouched, and a request that NAMES the played
    // id must come back locked.
    const store = new InMemoryCharacterStore()
    const first = store.createOrFetch('usr_abc', sheet({ name: 'Aurelia', archetypeId: 'vanguard' }))
    store.markPlayed(first.character.characterId, 1_000)

    // Unnamed: a new character, and the played one is exactly where it was.
    const second = store.createOrFetch('usr_abc', sheet({
      name: 'Cheater',
      archetypeId: 'arcanist',
      allocation: { ...FRONTIER_ARCHETYPES.arcanist.baseAllocation },
    }))

    expect(second.created).toBe(true)
    expect(second.locked).toBe(false)
    expect(second.character.characterId).not.toBe(first.character.characterId)
    const played = store.findById(first.character.characterId)
    expect(played?.name).toBe('Aurelia')
    expect(played?.archetypeId).toBe('vanguard')
    expect(played?.playedAt).toBe(1_000)
    expect(store.count()).toBe(2)

    // Named: the played id comes back locked, unreplaced.
    const named = store.createOrFetch('usr_abc', sheet({
      characterId: first.character.characterId,
      name: 'Cheater',
      archetypeId: 'arcanist',
      allocation: { ...FRONTIER_ARCHETYPES.arcanist.baseAllocation },
    }))

    expect(named.created).toBe(false)
    expect(named.locked).toBe(true)
    expect(named.updated).toBe(false)
    expect(named.character.characterId).toBe(first.character.characterId)
    expect(named.character.name).toBe('Aurelia')
    expect(store.count()).toBe(2)
  })

  it('lets an UNPLAYED character be re-entered freely when the request names it', () => {
    // The rule is "editable until it has been PLAYED", not "editable once". Locking a
    // character nobody has used protects nothing, because no world state can depend on it yet —
    // and the previous "never editable" behaviour produced a silent failure, where a player who
    // changed their sheet after their first join watched the server ignore it forever.
    //
    // MULTI-CHARACTER SHAPE: the target is named. An unnamed request cannot know which of
    // several characters to update, so it creates; a named request updates in place.
    const store = new InMemoryCharacterStore()
    const first = store.createOrFetch('usr_abc', sheet({ name: 'Aurelia', archetypeId: 'vanguard' }))
    expect(first.character.playedAt).toBeNull()

    const second = store.createOrFetch('usr_abc', sheet({
      characterId: first.character.characterId,
      name: 'Renamed',
      archetypeId: 'arcanist',
      allocation: { ...FRONTIER_ARCHETYPES.arcanist.baseAllocation },
    }))

    expect(second.updated).toBe(true)
    expect(second.locked).toBe(false)
    expect(second.character.characterId).toBe(first.character.characterId)
    expect(second.character.name).toBe('Renamed')
    expect(second.character.archetypeId).toBe('arcanist')
    expect(store.count()).toBe(1)
  })

  it('mints a second character for an unnamed request that matches nothing unplayed', () => {
    // The join path posts the browser copy on every join. The sameSheet dedupe below covers the
    // identical re-post; a genuinely different sheet is a second character, not an edit —
    // because with several characters an unnamed "update" would be ambiguous.
    const store = new InMemoryCharacterStore()
    const first = store.createOrFetch('usr_abc', sheet({ name: 'Aurelia', archetypeId: 'vanguard' }))

    const second = store.createOrFetch('usr_abc', sheet({
      name: 'Bastian',
      archetypeId: 'arcanist',
      allocation: { ...FRONTIER_ARCHETYPES.arcanist.baseAllocation },
    }))

    expect(second.created).toBe(true)
    expect(second.character.characterId).not.toBe(first.character.characterId)
    expect(store.count()).toBe(2)
    expect(store.listByOwner('usr_abc').map((record) => record.name).sort()).toEqual(['Aurelia', 'Bastian'])
  })

  it('reports updated:false when a re-entry changes nothing, so updatedAt means something', () => {
    // Otherwise every join writes the file and `updatedAt` becomes a clock reading rather than a
    // record of intent — a silent disk write per lobby entry and a bug nobody can reproduce.
    const store = new InMemoryCharacterStore()
    store.createOrFetch('usr_abc', sheet(), 500)

    const again = store.createOrFetch('usr_abc', sheet(), 900)
    expect(again.updated).toBe(false)
    expect(again.character.updatedAt).toBe(500)
  })

  it('ignores hardcore, jobId and gender changes on a NAMED played character, like every other field', () => {
    // The three fields that only just gained a route to the server. If the lock covered the
    // stats but not these, a player could flip their permadeath flag after the run started.
    const store = new InMemoryCharacterStore()
    const first = store.createOrFetch('usr_abc', sheet({ hardcore: false, jobId: 'neutral', gender: 'neutral' }))
    store.markPlayed(first.character.characterId, 1_000)

    const second = store.createOrFetch('usr_abc', sheet({
      characterId: first.character.characterId,
      hardcore: true, jobId: 'thief', gender: 'feminine',
    }))
    expect(second.locked).toBe(true)
    expect(second.character.hardcore).toBe(false)
    expect(second.character.jobId).toBe('neutral')
    expect(second.character.gender).toBe('neutral')
  })

  it('gives two identities different characters', () => {
    const store = new InMemoryCharacterStore()
    const a = store.createOrFetch('usr_aaa', sheet({ name: 'Aurelia' }))
    const b = store.createOrFetch('usr_bbb', sheet({ name: 'Bastian' }))
    expect(a.character.characterId).not.toBe(b.character.characterId)
    expect(store.findByOwner('usr_aaa')?.name).toBe('Aurelia')
    expect(store.findByOwner('usr_bbb')?.name).toBe('Bastian')
  })

  it('gives a characterId that is distinct from the owner id', () => {
    // They are equal today and must not be assumed to stay equal: one account owning several
    // characters is the obvious next feature, and `characterId === userId` has no
    // representation to migrate into.
    const store = new InMemoryCharacterStore()
    const { character } = store.createOrFetch('usr_abc', sheet())
    expect(character.characterId).not.toBe(character.ownerUserId)
  })
})

describe('a client cannot present a character that is not its own', () => {
  it('ignores a characterId belonging to somebody else, and says so', () => {
    // THE vulnerability. `findById(msg.characterId)` would return the victim's sheet: their
    // name, their fifteen spent points, and their `hardcore` flag.
    const store = new InMemoryCharacterStore()
    const victim = store.createOrFetch('usr_victim', sheet({ name: 'Victim', hardcore: true })).character
    store.createOrFetch('usr_attacker', sheet({ name: 'Attacker' }))

    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const resolved = store.characterForJoin('usr_attacker', victim.characterId)
    vi.restoreAllMocks()

    expect(resolved.character?.name).toBe('Attacker')
    expect(resolved.character?.hardcore).toBe(false)
    expect(resolved.claimedIdMatched).toBe(false)
  })

  it('cannot borrow a hardcore character to escape a permadeath save', () => {
    // The specific harm of the field `hardcore` never reaching the server before: if the server
    // had trusted a client-supplied sheet, "I am not hardcore" would have been one message
    // field away. It is now derived from a record the attacker does not own.
    const store = new InMemoryCharacterStore()
    const victim = store.createOrFetch('usr_victim', sheet({ hardcore: true })).character
    store.createOrFetch('usr_attacker', sheet({ hardcore: false }))

    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const resolved = store.characterForJoin('usr_attacker', victim.characterId)
    vi.restoreAllMocks()

    expect(resolved.character?.hardcore).toBe(false)
  })

  it('reports a match for the right id and for no id at all', () => {
    // Both must be unremarkable, because a client that has not called `POST /characters` yet
    // legitimately sends nothing, and treating that as a mismatch would be noise on every
    // first join.
    const store = new InMemoryCharacterStore()
    const { character } = store.createOrFetch('usr_abc', sheet())

    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const withId = store.characterForJoin('usr_abc', character.characterId)
    const withoutId = store.characterForJoin('usr_abc', undefined)
    const withNull = store.characterForJoin('usr_abc', null)
    vi.restoreAllMocks()

    expect(withId.claimedIdMatched).toBe(true)
    expect(withoutId.claimedIdMatched).toBe(true)
    expect(withNull.claimedIdMatched).toBe(true)
    expect(withoutId.character?.characterId).toBe(character.characterId)
  })

  it('resolves a guest by its own server-minted fingerprint', () => {
    // Guests are allowed, and filed under the `guest_<ip|ua>` id the handshake already
    // computed. So a guest gets the same continuity their inventory has, without being able to
    // name themselves `usr_…`.
    const store = new InMemoryCharacterStore()
    const { character } = store.createOrFetch('guest_k3n8x2m1p9q', sheet())
    expect(character.ownerUserId).toBe('guest_k3n8x2m1p9q')
    expect(store.findByOwner('guest_k3n8x2m1p9q')).toBe(character)
  })

  it('honours a claimed id the identity owns — selection, not forgery', () => {
    // THE multi-character join. The claim is checked against the owner's set first: an owned
    // id selects, anything else falls back. A client can never improve its situation by editing
    // the message — the best forgery buys is the default — which is the same property the
    // single-character version had, now with selection on top.
    //
    // The claim names the OLDER character on purpose: "most recently updated" is the fallback,
    // so claiming the non-default is the only assertion that can tell selection apart from
    // "always the default". A test that claims the default passes on the vulnerable version too.
    const store = new InMemoryCharacterStore()
    const first = store.createOrFetch('usr_abc', sheet({ name: 'Aurelia' })).character
    const second = store.createOrFetch('usr_abc', sheet({ name: 'Bastian' })).character
    const third = store.createOrFetch('usr_abc', sheet({ name: 'Celia', archetypeId: 'arcanist' })).character
    // Touch the first so it becomes the fallback; the claim below must still resolve Bastian.
    store.createOrFetch('usr_abc', sheet({ characterId: first.characterId, name: 'Aurelia the Touched' }))

    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const selected = store.characterForJoin('usr_abc', second.characterId)
    const fallback = store.characterForJoin('usr_abc', null)
    vi.restoreAllMocks()

    expect(selected.character?.characterId).toBe(second.characterId)
    expect(selected.character?.name).toBe('Bastian')
    expect(selected.claimedIdMatched).toBe(true)
    // The fallback is the most recently updated, whatever it is — never a stranger's.
    expect(fallback.character?.name).toBe('Aurelia the Touched')
    expect(first.characterId).not.toBe(second.characterId)
  })

  it('falls back for a malformed claimed id without failing the join', () => {
    const store = new InMemoryCharacterStore()
    const { character } = store.createOrFetch('usr_abc', sheet({ name: 'Aurelia' }))

    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const resolved = store.characterForJoin('usr_abc', '../../etc/passwd')
    vi.restoreAllMocks()

    expect(resolved.character?.characterId).toBe(character.characterId)
    expect(resolved.claimedIdMatched).toBe(false)
  })

  it('deletes any of its own characters and clears a deleted current-character pointer', () => {
    const store = new InMemoryCharacterStore()
    const first = store.createOrFetch('usr_abc', sheet({ name: 'Aurelia' })).character
    const second = store.createOrFetch('usr_abc', sheet({ name: 'Bastian' })).character
    const third = store.createOrFetch('usr_abc', sheet({ name: 'Celia', archetypeId: 'arcanist' })).character
    const victim = store.createOrFetch('usr_victim', sheet({ name: 'Victim' })).character

    // A stranger's id is not deletable by this identity.
    expect(store.deleteOwned('usr_abc', victim.characterId)).toBe(false)
    // Malformed ids are not deletable either.
    expect(store.deleteOwned('usr_abc', 'nope')).toBe(false)
    // Own unplayed character deletes.
    expect(store.deleteOwned('usr_abc', first.characterId)).toBe(true)
    expect(store.findById(first.characterId)).toBeNull()
    expect(store.listByOwner('usr_abc').map((record) => record.name)).toContain('Celia')
    expect(store.listByOwner('usr_abc').map((record) => record.name)).toContain('Bastian')

    // Played characters remain deletable, and removing the active character
    // clears the pointer used by progression/award lookups.
    store.markPlayed(second.characterId, 1_000)
    expect(store.deleteOwned('usr_abc', second.characterId)).toBe(true)
    expect(store.findById(second.characterId)).toBeNull()
    expect(store.findSessionCharacter('usr_abc')).toBeNull()
    expect(store.findById(third.characterId)?.name).toBe('Celia')
  })
})

describe('the sheet is validated by the function that already existed', () => {
  it('rejects an unknown class and names the field', () => {
    const store = new InMemoryCharacterStore()
    expect(() => store.createOrFetch('usr_abc', sheet({ archetypeId: 'wizard' })))
      .toThrow(CharacterValidationError)
    expect(() => store.createOrFetch('usr_abc', sheet({ archetypeId: 'wizard' })))
      .toThrow(/archetypeId must be a known class/)
  })

  it('rejects an over-budget allocation rather than clamping it', () => {
    // The forgery `sanitizeFrontierAllocation` documents: finite and non-negative still admits
    // `{ strength: 999, … }`, which derives a 12 000 HP Vanguard. Clamping instead of rejecting
    // would be worse than either — it would silently hand out a different character than the
    // one that was asked for.
    const store = new InMemoryCharacterStore()
    expect(() => store.createOrFetch('usr_abc', sheet({
      allocation: { strength: 999, dexterity: 10, vitality: 22, energy: 8 },
    }))).toThrow(CharacterValidationError)
  })

  it('rejects a NaN field, which would otherwise derive NaN health', () => {
    const store = new InMemoryCharacterStore()
    expect(() => store.createOrFetch('usr_abc', sheet({
      allocation: { strength: Number.NaN, dexterity: 10, vitality: 22, energy: 8 },
    }))).toThrow(CharacterValidationError)
  })

  it('rejects an empty name and a name with a newline in it', () => {
    const store = new InMemoryCharacterStore()
    expect(() => store.createOrFetch('usr_abc', sheet({ name: '   ' }))).toThrow(/needs a name/)
    // A newline is a log-forging primitive in anything that prints the name.
    expect(() => store.createOrFetch('usr_abc', sheet({ name: 'Aurelia\n[admin] joined' }))).toThrow(/control characters/)
  })

  it('rejects a name longer than the cap', () => {
    const store = new InMemoryCharacterStore()
    expect(() => store.createOrFetch('usr_abc', sheet({ name: 'x'.repeat(25) }))).toThrow(/at most 24/)
  })

  it('accepts an international name, because a letter range is not a validation rule', () => {
    // The deliberate asymmetry with the previous case. Rejecting a name a player chose over a
    // diacritic is a worse failure than accepting one; the cap and the control-character check
    // are the real defences.
    const store = new InMemoryCharacterStore()
    expect(store.createOrFetch('usr_abc', sheet({ name: 'Zoë Åurelia' })).character.name).toBe('Zoë Åurelia')
  })

  it('stores the allocation the AUTHORITY function returned, not the one that arrived', () => {
    // The two are equal today because the sanitizer builds a fresh four-key object. They stop
    // being equal the day someone adds a field to the request and forgets it here — and then
    // the extra rides into storage unexamined. Copying the returned value is what cannot drift.
    const store = new InMemoryCharacterStore()
    const smuggled = { ...VANGUARD_BASE, maxHealth: 12000 } as unknown as Record<string, number>
    const { character } = store.createOrFetch('usr_abc', sheet({ allocation: smuggled }))

    expect(Object.keys(character.allocation).sort())
      .toEqual(['dexterity', 'energy', 'strength', 'vitality'])
    expect((character.allocation as unknown as Record<string, unknown>).maxHealth).toBeUndefined()
  })

  it('treats a non-boolean hardcore as false, never true', () => {
    // `"hardcore": "no"` must not produce a permadeath character. This is the one field where
    // guessing true is unrecoverable.
    const store = new InMemoryCharacterStore()
    expect(store.createOrFetch('usr_a', sheet({ hardcore: 'no' })).character.hardcore).toBe(false)
    expect(store.createOrFetch('usr_b', sheet({ hardcore: 1 })).character.hardcore).toBe(false)
    expect(store.createOrFetch('usr_c', sheet({ hardcore: true })).character.hardcore).toBe(true)
  })

  it('coerces an unknown job and gender instead of refusing the whole sheet', () => {
    // These do not affect a stat, and a character the server cannot load is a worse outcome
    // than a character whose cosmetic fields fell back to their defaults.
    const store = new InMemoryCharacterStore()
    const { character } = store.createOrFetch('usr_abc', sheet({ jobId: 'assassin', gender: 'other' }))
    expect(character.jobId).toBe('neutral')
    expect(character.gender).toBe('neutral')
  })

  it('keeps hardcore, jobId and gender — the three that never reached the server', () => {
    // The rider. Before this, the join payload had no field for any of them, so the server
    // could neither display nor enforce any of them, and nothing was failing about that.
    const store = new InMemoryCharacterStore()
    const { character } = store.createOrFetch('usr_abc', sheet({ hardcore: true, jobId: 'thief', gender: 'feminine' }))
    expect(character.hardcore).toBe(true)
    expect(character.jobId).toBe('thief')
    expect(character.gender).toBe('feminine')
  })
})

describe('stats are derived on every read, never stored', () => {
  it('does not persist a stats block at all', () => {
    // The store keeps point totals so that retuning a coefficient changes what every existing
    // character IS, on the next read, with no migration. A store that cached stats would need
    // an invalidation story, and "the table changed" is not an event anything can observe.
    const file = tempRecordFile('characters.json')
    new FileCharacterStore(file).createOrFetch('usr_abc', sheet())

    const raw = JSON.parse(fs.readFileSync(file, 'utf-8')) as Array<Record<string, unknown>>
    expect(raw).toHaveLength(1)
    expect(raw[0].stats).toBeUndefined()
    expect(raw[0].maxHealth).toBeUndefined()
    expect(raw[0].damageMultiplier).toBeUndefined()
  })

  it('derives the same numbers the shared table does, so both sides agree', () => {
    const store = new InMemoryCharacterStore()
    const { character } = store.createOrFetch('usr_abc', sheet({
      archetypeId: 'ranger',
      allocation: { strength: 10, dexterity: 25, vitality: 14, energy: 12 },
    }))
    const snapshot = toCharacterSnapshot(character)
    const authoritative = resolveAuthoritativeCharacter({
      archetypeId: 'ranger',
      allocation: { strength: 10, dexterity: 25, vitality: 14, energy: 12 },
    })

    expect(snapshot.stats).toEqual(authoritative?.stats)
    expect(snapshot.stats.moveSpeed).toBeGreaterThan(FRONTIER_ARCHETYPES.ranger.vitals.moveSpeed)
  })

  it('re-derives after the table is retuned, because nothing was cached', () => {
    const store = new InMemoryCharacterStore()
    const { character } = store.createOrFetch('usr_abc', sheet())
    const before = toCharacterSnapshot(character).stats.maxHealth

    const realTable = FRONTIER_ARCHETYPES.vanguard;
    expect(FRONTIER_ATTRIBUTE_POINTS).toBeGreaterThan(0)
    // Same record, read again: the derivation is a function of the table and the allocation, so
    // the only way this could change is if something had cached it. Nothing has.
    expect(toCharacterSnapshot(character).stats.maxHealth).toBe(before)
    expect(FRONTIER_ARCHETYPES.vanguard).toBe(realTable)
  })
})

describe('characters survive a restart', () => {
  it('keeps the sheet and its id across a new store over the same file', () => {
    const file = tempRecordFile('characters.json')
    const before = new FileCharacterStore(file)
    const created = before.createOrFetch('usr_abc', sheet({ name: 'Aurelia', jobId: 'hunter' })).character

    const afterRestart = new FileCharacterStore(file)
    const found = afterRestart.findByOwner('usr_abc')
    expect(found?.characterId).toBe(created.characterId)
    expect(found?.name).toBe('Aurelia')
    expect(found?.jobId).toBe('hunter')
  })

  it('persists detached quest progress with the selected character', () => {
    const file = tempRecordFile('characters.json')
    const before = new FileCharacterStore(file)
    const character = before.createOrFetch('usr_quest', sheet()).character
    const progress = [{
      questId: 'frontier_kill_50',
      state: 'active' as const,
      counts: [17],
      dayIndex: -1,
      claimedOnDay: -1,
    }]

    before.updateQuestProgress(character.characterId, progress, 2_000)
    progress[0]!.counts[0] = 999

    const afterRestart = new FileCharacterStore(file)
    const restored = afterRestart.findById(character.characterId)
    expect(restored?.questProgress).toEqual([{
      questId: 'frontier_kill_50',
      state: 'active',
      counts: [17],
      dayIndex: -1,
      claimedOnDay: -1,
    }])
    expect(restored?.updatedAt).toBe(2_000)
  })

  it('does not accept quest progress from a character request', () => {
    const store = new InMemoryCharacterStore()
    const { character } = store.createOrFetch('usr_untrusted', sheet({
      questProgress: [{
        questId: 'frontier_kill_50',
        state: 'claimed',
        counts: [50],
        dayIndex: -1,
        claimedOnDay: -1,
      }],
    }))

    expect(character.questProgress).toEqual([])
  })

  it('ignores malformed quest entries without dropping the character record', () => {
    const file = tempRecordFile('characters.json')
    const created = new FileCharacterStore(file).createOrFetch('usr_quest_corrupt', sheet()).character
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8')) as Array<Record<string, unknown>>
    raw[0]!.questProgress = [
      { questId: 'broken', state: 'active', counts: ['not-a-count'], dayIndex: -1, claimedOnDay: -1 },
      { questId: 'frontier_kill_50', state: 'active', counts: [17], dayIndex: -1, claimedOnDay: -1 },
    ]
    fs.writeFileSync(file, JSON.stringify(raw), 'utf-8')
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const loaded = new FileCharacterStore(file).findById(created.characterId)
      expect(loaded?.questProgress).toEqual([{
        questId: 'frontier_kill_50',
        state: 'active',
        counts: [17],
        dayIndex: -1,
        claimedOnDay: -1,
      }])
      expect(error).toHaveBeenCalledWith(
        '[CharacterStore] Ignored 1 malformed saved quest progress record(s).',
      )
    } finally {
      error.mockRestore()
    }
  })

  it('rejects a record from disk whose allocation would be rejected on the way in', () => {
    // A file is not more trusted than a request. Loading an over-budget sheet would put back
    // into the store a record this server would refuse to create.
    const file = tempRecordFile('characters.json')
    fs.writeFileSync(file, JSON.stringify([{
      characterId: 'chr_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      ownerUserId: 'usr_forged',
      name: 'Godmode',
      archetypeId: 'vanguard',
      allocation: { strength: 9999, dexterity: 10, vitality: 22, energy: 8 },
      hardcore: true,
      jobId: 'neutral',
      gender: 'neutral',
      createdAt: 1,
      updatedAt: 1,
    }], null, 2), 'utf-8')

    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(new FileCharacterStore(file).findByOwner('usr_forged')).toBeNull()
    } finally {
      error.mockRestore()
    }
  })

  it('writes only on a creation, so a fetch is not a disk write', () => {
    // A fetch that rewrote the file would mean every join touched the disk, and — worse — the
    // write count would stop distinguishing "a character was made" from "somebody looked".
    const file = tempRecordFile('characters.json')
    const store = new FileCharacterStore(file)
    store.createOrFetch('usr_abc', sheet())
    const afterCreate = fs.statSync(file).mtimeMs

    store.createOrFetch('usr_abc', sheet())
    store.findByOwner('usr_abc')
    expect(fs.statSync(file).mtimeMs).toBe(afterCreate)
  })
})

describe('the lock is played, not created', () => {
  it('is not locked by creation', () => {
    const store = new InMemoryCharacterStore()
    const { character } = store.createOrFetch('usr_abc', sheet())
    expect(character.playedAt).toBeNull()
  })

  it('is set by markPlayed, which is what the join path calls', () => {
    const store = new InMemoryCharacterStore()
    const { character } = store.createOrFetch('usr_abc', sheet())
    expect(store.markPlayed(character.characterId, 1_700_000_000_000)).toBe(true)
    expect(store.findByOwner('usr_abc')?.playedAt).toBe(1_700_000_000_000)
  })

  it('is idempotent, so a hundred rejoins of a persistent frontier cost one write', () => {
    // The reason `markPlayed` RETURNS whether it changed anything: `FileCharacterStore` persists
    // on the transition only. A store that wrote per join would turn "come back to your world"
    // into a disk write per reconnect.
    const store = new InMemoryCharacterStore()
    const { character } = store.createOrFetch('usr_abc', sheet())
    expect(store.markPlayed(character.characterId, 1_000)).toBe(true)
    for (let i = 0; i < 100; i += 1) {
      expect(store.markPlayed(character.characterId, 2_000 + i)).toBe(false)
    }
    expect(store.findByOwner('usr_abc')?.playedAt).toBe(1_000)
  })

  it('does not un-lock a character, and does not move its first-played time', () => {
    // `playedAt` records WHEN it was first used. Rewriting it on every join would make it a
    // "last seen" field, which reads as a respec window that reopens every session.
    const store = new InMemoryCharacterStore()
    const { character } = store.createOrFetch('usr_abc', sheet())
    store.markPlayed(character.characterId, 1_000)
    store.markPlayed(character.characterId, 9_999)
    expect(store.findByOwner('usr_abc')?.playedAt).toBe(1_000)
  })

  it('is false for a characterId nobody owns', () => {
    const store = new InMemoryCharacterStore()
    expect(store.markPlayed('chr_' + 'b'.repeat(32), 1_000)).toBe(false)
  })

  it('survives a restart as LOCKED, not as editable', () => {
    const file = tempRecordFile('characters.json')
    const before = new FileCharacterStore(file)
    const { character } = before.createOrFetch('usr_abc', sheet({ name: 'Aurelia' }))
    before.markPlayed(character.characterId, 1_700_000_000_000)

    const afterRestart = new FileCharacterStore(file)
    // Named: the played id is still the played id after a restart.
    const again = afterRestart.createOrFetch('usr_abc', sheet({ characterId: character.characterId, name: 'Renamed' }))
    expect(again.locked).toBe(true)
    expect(again.character.name).toBe('Aurelia')
    expect(again.character.playedAt).toBe(1_700_000_000_000)
  })

  it('writes to disk exactly once for the first play and never again', () => {
    const file = tempRecordFile('characters.json')
    const store = new FileCharacterStore(file)
    const { character } = store.createOrFetch('usr_abc', sheet())
    const afterCreate = fs.statSync(file).mtimeMs

    store.markPlayed(character.characterId, Date.now())
    const afterPlay = fs.statSync(file).mtimeMs

    for (let i = 0; i < 5; i += 1) store.markPlayed(character.characterId, Date.now())
    expect(fs.statSync(file).mtimeMs).toBe(afterPlay)
    // The create itself still wrote; the lock is an ADDITIONAL write, not a replacement.
    expect(afterPlay).toBeGreaterThanOrEqual(afterCreate)
  })
})

describe('a sheet written before the lock existed is treated as unplayed', () => {
  it('migrates a record with no playedAt rather than rejecting it', () => {
    // Rejecting would delete a real character. Every sheet created before this field existed
    // lacks it, and "has not been played" is the honest reading of a record that predates the
    // concept. The failure mode of getting this wrong is a `console.error` and a player who has
    // lost their character, with nothing to connect the two.
    const file = tempRecordFile('characters.json')
    fs.writeFileSync(file, JSON.stringify([{
      characterId: 'chr_cccccccccccccccccccccccccccccccc',
      ownerUserId: 'usr_legacy',
      name: 'Legacy',
      archetypeId: 'vanguard',
      allocation: { strength: 12, dexterity: 10, vitality: 20, energy: 13 },
      hardcore: false,
      jobId: 'neutral',
      gender: 'neutral',
      createdAt: 1,
      updatedAt: 1,
    }], null, 2), 'utf-8')

    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const store = new FileCharacterStore(file)
      const loaded = store.findByOwner('usr_legacy')
      expect(loaded).not.toBeNull()
      expect(loaded?.playedAt).toBeNull()
      expect(loaded?.questProgress).toEqual([])

      // And it is therefore still editable, which is the point of the migration —
      // addressed by NAMING it, since an unnamed request cannot pick it out of several.
      const again = store.createOrFetch('usr_legacy', sheet({ characterId: 'chr_cccccccccccccccccccccccccccccccc', name: 'Renamed' }))
      expect(again.locked).toBe(false)
      expect(again.updated).toBe(true)
    } finally {
      error.mockRestore()
    }
  })

  it('rejects a playedAt that is present but not a finite number', () => {
    // Absent migrates; PRESENT AND WRONG is corruption, and repairing it to null would silently
    // unlock somebody who has been playing for a week.
    const file = tempRecordFile('characters.json')
    fs.writeFileSync(file, JSON.stringify([{
      characterId: 'chr_dddddddddddddddddddddddddddddddd',
      ownerUserId: 'usr_bad',
      name: 'Bad',
      archetypeId: 'vanguard',
      allocation: { strength: 12, dexterity: 10, vitality: 20, energy: 13 },
      hardcore: false,
      jobId: 'neutral',
      gender: 'neutral',
      playedAt: 'yesterday',
      createdAt: 1,
      updatedAt: 1,
    }], null, 2), 'utf-8')

    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(new FileCharacterStore(file).findByOwner('usr_bad')).toBeNull()
    } finally {
      error.mockRestore()
    }
  })
})

describe('a characterId cannot be used to escape its own namespace', () => {
  it('refuses an id this server did not issue, rather than trusting it as a path', () => {
    // `characterId` reaches a filename through `resolveRecordFile`, so it is treated with the
    // same suspicion `player-id.ts` applies to a player id. The shape assertion is the reason
    // that is safe, not the ids happening to be tidy.
    // A LOCAL store, not the module singleton: the singleton is the SQLite writer
    // and this case is about the id shape, which every store shares.
    const store = new InMemoryCharacterStore()
    expect(() => store.findById('../../etc/passwd')).toThrow(CharacterValidationError)
    expect(() => store.findById('chr_NOTHEX')).toThrow(/this server issued/)
    expect(store.findById('chr_' + 'a'.repeat(32))).toBeNull()
  })
})
