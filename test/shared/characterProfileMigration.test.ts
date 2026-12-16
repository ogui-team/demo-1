import {
  characterProfileFromPersistedSheet,
  type PersistedCharacterSheetV2,
} from '../../packages/shared-contracts/src/gameplay/frontier-archetypes'

// E1: the ONE conversion from the persisted client sheet (v2) to the
// canonical profile (v3). A pre-pillar save must load with the default
// race/vocation, not lose the character over a cosmetic field.

const baseSheet: PersistedCharacterSheetV2 = {
  name: 'Kaelen',
  archetypeId: 'vanguard',
  allocation: { strength: 8, dexterity: 4, vitality: 7, energy: 3 },
  hardcore: false,
  jobId: 'neutral',
  gender: 'neutral',
  createdAtMs: 123,
  sessionId: 'session-1',
}

describe('characterProfileFromPersistedSheet', () => {
  it('migrates a pre-pillar sheet to the default race and vocation', () => {
    const profile = characterProfileFromPersistedSheet(baseSheet)
    expect(profile.version).toBe(3)
    expect(profile.classId).toBe('vanguard')
    expect(profile.raceId).toBe('human_male')
    expect(profile.vocationId).toBe('vagabond')
    expect(profile.name).toBe('Kaelen')
    expect(profile.allocation).toEqual(baseSheet.allocation)
    expect(profile.appearance).toBeDefined()
  })

  it('preserves explicit pillars and sanitizes garbage to the defaults', () => {
    const explicit = characterProfileFromPersistedSheet({ ...baseSheet, raceId: 'undead', vocationId: 'constable' })
    expect(explicit.raceId).toBe('undead')
    expect(explicit.vocationId).toBe('constable')

    const garbage = characterProfileFromPersistedSheet({
      ...baseSheet,
      raceId: 'dragon' as never,
      vocationId: 'king' as never,
    })
    expect(garbage.raceId).toBe('human_male')
    expect(garbage.vocationId).toBe('vagabond')
  })
})
