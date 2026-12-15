/**
 * Phase 1 (3-pillar character): race/vocation defaults, migration of
 * pre-pillar sheets, the race→gender silhouette mapping, RP chat ranges,
 * emote wire codes and the wanted tiers.
 *
 * The load-bearing assertions are the MIGRATION ones: a sheet stored before
 * `raceId`/`vocationId` existed (no fields at all — the old POST body) must
 * load with `human_male`/`vagabond`, never be rejected and never become an
 * unrecognised string. Deleting the sanitizer defaults (returning the raw
 * value, or null) fails those cases.
 */
import { describe, expect, it } from 'vitest'
import {
  EMOTE_IDS,
  EMOTE_WIRE_CODES,
  FRONTIER_ARCHETYPES,
  RP_CHAT_RANGES_M,
  isEmoteId,
  raceGenderFor,
  sanitizeRaceId,
  sanitizeVocationId,
  wantedLevelForInfamy,
  WANTED_INFAMY_THRESHOLD,
} from '@shared/contracts'
import { InMemoryCharacterStore } from '../../server/src/auth/character-store'

function sheet(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'Kaelen',
    archetypeId: 'vanguard',
    allocation: { ...FRONTIER_ARCHETYPES.vanguard.baseAllocation },
    hardcore: false,
    jobId: 'neutral',
    gender: 'masculine',
    ...overrides,
  }
}

describe('race/vocation sanitizers (migration defaults)', () => {
  it('absent, garbage and wrong-typed values become the defaults', () => {
    expect(sanitizeRaceId(undefined)).toBe('human_male')
    expect(sanitizeRaceId(null)).toBe('human_male')
    expect(sanitizeRaceId('elf')).toBe('human_male')
    expect(sanitizeRaceId(42)).toBe('human_male')
    expect(sanitizeVocationId(undefined)).toBe('vagabond')
    expect(sanitizeVocationId('pirate')).toBe('vagabond')
  })

  it('valid values pass through unchanged', () => {
    expect(sanitizeRaceId('automaton')).toBe('automaton')
    expect(sanitizeRaceId('undead')).toBe('undead')
    expect(sanitizeVocationId('constable')).toBe('constable')
    expect(sanitizeVocationId('beggar')).toBe('beggar')
  })
})

describe('raceGenderFor — the one race→silhouette mapping', () => {
  it('maps every race onto an existing avatar branch', () => {
    expect(raceGenderFor('human_male')).toBe('masculine')
    expect(raceGenderFor('human_female')).toBe('feminine')
    expect(raceGenderFor('automaton')).toBe('neutral')
    expect(raceGenderFor('undead')).toBe('undead')
  })
})

describe('server character record (canonical)', () => {
  it('a pre-pillar sheet (no raceId/vocationId) is created with defaults', () => {
    const store = new InMemoryCharacterStore()
    const { character, created } = store.createOrFetch('usr_abc', sheet())
    expect(created).toBe(true)
    expect(character.raceId).toBe('human_male')
    expect(character.vocationId).toBe('vagabond')
  })

  it('explicit race/vocation are stored, and a changed pillar counts as a changed sheet', () => {
    const store = new InMemoryCharacterStore()
    const first = store.createOrFetch('usr_abc', sheet({ raceId: 'undead', vocationId: 'constable' }))
    expect(first.character.raceId).toBe('undead')
    expect(first.character.vocationId).toBe('constable')

    // Same sheet re-posted: deduped (no second character minted).
    const again = store.createOrFetch('usr_abc', sheet({ raceId: 'undead', vocationId: 'constable' }))
    expect(again.created).toBe(false)
    expect(again.character.characterId).toBe(first.character.characterId)

    // Changing only the vocation on the still-unplayed character updates in place.
    const changed = store.createOrFetch('usr_abc', sheet({
      characterId: first.character.characterId,
      raceId: 'undead',
      vocationId: 'beggar',
    }))
    expect(changed.updated).toBe(true)
    expect(changed.character.vocationId).toBe('beggar')
    expect(changed.character.raceId).toBe('undead')
  })

  it('garbage pillar values on the wire degrade to defaults instead of rejecting the sheet', () => {
    const store = new InMemoryCharacterStore()
    const { character } = store.createOrFetch('usr_abc', sheet({ raceId: 'dragon', vocationId: 7 }))
    expect(character.raceId).toBe('human_male')
    expect(character.vocationId).toBe('vagabond')
  })
})

describe('RP chat ranges', () => {
  it('pins whisper/say/shout distances and non-distance channels', () => {
    expect(RP_CHAT_RANGES_M.whisper).toBe(4)
    expect(RP_CHAT_RANGES_M.say).toBe(25)
    expect(RP_CHAT_RANGES_M.shout).toBe(60)
    expect(RP_CHAT_RANGES_M.party).toBe(Number.POSITIVE_INFINITY)
    expect(RP_CHAT_RANGES_M.raid).toBe(Number.POSITIVE_INFINITY)
    expect(RP_CHAT_RANGES_M.ooc).toBe(Number.POSITIVE_INFINITY)
  })
})

describe('emote wire codes', () => {
  it('every emote has a distinct single-byte code', () => {
    const codes = EMOTE_IDS.map((id) => EMOTE_WIRE_CODES[id])
    expect(new Set(codes).size).toBe(EMOTE_IDS.length)
    for (const code of codes) {
      expect(code).toBeGreaterThanOrEqual(0)
      expect(code).toBeLessThanOrEqual(255)
    }
    expect(EMOTE_WIRE_CODES.none).toBe(0)
    expect(isEmoteId('beg')).toBe(true)
    expect(isEmoteId('dance')).toBe(false)
  })
})

describe('wanted tiers', () => {
  it('clear below the threshold, escalating above it', () => {
    expect(wantedLevelForInfamy(0)).toBe(0)
    expect(wantedLevelForInfamy(WANTED_INFAMY_THRESHOLD - 1)).toBe(0)
    expect(wantedLevelForInfamy(WANTED_INFAMY_THRESHOLD)).toBe(1)
    expect(wantedLevelForInfamy(WANTED_INFAMY_THRESHOLD * 2)).toBe(2)
    expect(wantedLevelForInfamy(WANTED_INFAMY_THRESHOLD * 3)).toBe(3)
    expect(wantedLevelForInfamy(Number.NaN)).toBe(0)
  })
})
