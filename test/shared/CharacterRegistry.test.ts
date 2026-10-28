import { describe, expect, it } from 'vitest'
import {
  CHARACTER_CLASS_IDS,
  CHARACTER_CLASSES,
  type CharacterAppearance,
  createDefaultCharacterProfile,
  type CharacterProfile,
  deriveFrontierStats,
  getRemainingAttributePoints,
  sanitizeFrontierArchetypeId,
} from '@shared/contracts'

describe('CharacterClassRegistry', () => {
  it('exposes all four Frontier gameplay ids', () => {
    expect(CHARACTER_CLASS_IDS).toEqual([
      'vanguard',
      'ranger',
      'arcanist',
      'graveborn',
    ])
  })

  it('resolves every class to a definition with a default appearance', () => {
    for (const id of CHARACTER_CLASS_IDS) {
      const definition = CHARACTER_CLASSES[id]
      expect(definition).toBeDefined()
      expect(definition.id).toBe(id)
      expect(definition.label.length).toBeGreaterThan(0)
      expect(definition.derivation).toBeDefined()
      expect(definition.vitals).toBeDefined()
      expect(definition.appearance).toBeDefined()
    }
  })

  it('derives stats from the shared table for each class', () => {
    const allocation = { strength: 10, dexterity: 10, vitality: 10, energy: 10 }
    for (const id of CHARACTER_CLASS_IDS) {
      const definition = CHARACTER_CLASSES[id]
      const stats = deriveFrontierStats(definition, allocation)
      expect(stats.maxHealth).toBeGreaterThan(0)
      expect(stats.maxMana).toBeGreaterThan(0)
      expect(getRemainingAttributePoints(allocation)).toBe(0)
    }
  })

  it('sanitizes a class id and rejects unknown ids', () => {
    expect(sanitizeFrontierArchetypeId('vanguard')).toBe('vanguard')
    expect(sanitizeFrontierArchetypeId('Vanguard')).toBe('vanguard')
    expect(sanitizeFrontierArchetypeId('wizard')).toBeNull()
    expect(sanitizeFrontierArchetypeId(null)).toBeNull()
  })
})

describe('CharacterProfileV3', () => {
  it('creates a fresh v3 profile keyed by class id', () => {
    const profile = createDefaultCharacterProfile('graveborn', true, 1000, 'session-1')
    expect(profile.version).toBe(3)
    expect(profile.classId).toBe('graveborn')
    expect(profile.hardcore).toBe(true)
    expect(profile.createdAtMs).toBe(1000)
    expect(profile.sessionId).toBe('session-1')
    expect(profile.name).toBe('Graveborn')
    expect(profile.jobId).toBe('neutral')
    expect(profile.gender).toBe('neutral')
  })

  it('round-trips appearance through the default', () => {
    const profile = createDefaultCharacterProfile('ranger', false, 0, 's')
    expect(profile.appearance.boneColor).toBeDefined()
    expect(typeof profile.appearance.boneColor).toBe('number')
    expect(profile.appearance.modelVariant).toBe('scout')
  })

  it('uses the class default appearance', () => {
    const vanguard = createDefaultCharacterProfile('vanguard', false, 0, 's')
    const ranger = createDefaultCharacterProfile('ranger', false, 0, 's')
    expect(vanguard.appearance).not.toEqual(ranger.appearance)
    expect(vanguard.appearance.textureStyle).toBe('flat')
    expect(ranger.appearance.textureStyle).toBe('stripes')
  })
})
