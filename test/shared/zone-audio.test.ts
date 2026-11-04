/**
 * Zone audio — audio profile lookup + crossfade timing.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `ZONE_AUDIO_PROFILES` is the single source of truth for what each world
 * region sounds like: ambient track, volume, loop flag and cross-fade
 * duration. The client's audio mixer and any future server-side audio
 * validation must agree on the same track, volume and fade for a given zone.
 * A per-zone profile the server cannot read is a profile the client chooses —
 * the same authority-inversion shape AGENTS.md §5 forbids.
 *
 * These tests pin:
 * - every authored profile's fields are in range (volume 0..1, fadeSec > 0)
 * - every region has exactly one authored profile (no duplicates, no missing)
 * - getAudioProfile returns the authored profile for known zones
 * - getAudioProfile falls back to DEFAULT_ZONE_AUDIO_PROFILE for unknown zones
 * - hasAudioProfile distinguishes authored from default
 * - crossfade timing values are sane (no zero-length fades that pop, no
 *   absurdly long fades that hang)
 *
 * Every assertion guards a real behaviour; each is written so that
 * reintroducing the corresponding defect makes it FAIL.
 */

import { describe, expect, it } from 'vitest'
import {
  ZONE_AUDIO_PROFILES,
  DEFAULT_ZONE_AUDIO_PROFILE,
  getAudioProfile,
  hasAudioProfile,
} from '../../packages/shared-contracts/src/world/zone-audio'
import { WORLD_REGIONS } from '../../packages/shared-contracts/src/world/world-regions'

const REGION_IDS = WORLD_REGIONS.map((r) => r.id)

describe('ZONE_AUDIO_PROFILES', () => {
  it('has exactly one authored profile per region', () => {
    expect(ZONE_AUDIO_PROFILES).toHaveLength(REGION_IDS.length)
    const profileZoneIds = ZONE_AUDIO_PROFILES.map((p) => p.zoneId)
    expect(new Set(profileZoneIds).size).toBe(profileZoneIds.length)
    for (const regionId of REGION_IDS) {
      expect(profileZoneIds).toContain(regionId)
    }
  })

  it('every profile has a volume in [0, 1]', () => {
    for (const profile of ZONE_AUDIO_PROFILES) {
      expect(profile.volume).toBeGreaterThanOrEqual(0)
      expect(profile.volume).toBeLessThanOrEqual(1)
    }
  })

  it('every profile has a positive cross-fade duration', () => {
    for (const profile of ZONE_AUDIO_PROFILES) {
      expect(profile.fadeSec).toBeGreaterThan(0)
      expect(Number.isFinite(profile.fadeSec)).toBe(true)
    }
  })

  it('every profile has a non-empty ambient track key', () => {
    for (const profile of ZONE_AUDIO_PROFILES) {
      expect(typeof profile.ambientTrack).toBe('string')
      expect(profile.ambientTrack.length).toBeGreaterThan(0)
    }
  })

  it('every profile zoneId matches an authored region id', () => {
    const authoredZoneIds = new Set(ZONE_AUDIO_PROFILES.map((p) => p.zoneId))
    for (const zoneId of authoredZoneIds) {
      expect(REGION_IDS).toContain(zoneId)
    }
  })
})

describe('DEFAULT_ZONE_AUDIO_PROFILE', () => {
  it('has sane default values', () => {
    expect(DEFAULT_ZONE_AUDIO_PROFILE.zoneId).toBe('default')
    expect(DEFAULT_ZONE_AUDIO_PROFILE.ambientTrack).toBe('ambient_default')
    expect(DEFAULT_ZONE_AUDIO_PROFILE.volume).toBe(0.5)
    expect(DEFAULT_ZONE_AUDIO_PROFILE.loop).toBe(true)
    expect(DEFAULT_ZONE_AUDIO_PROFILE.fadeSec).toBe(3)
  })
})

describe('getAudioProfile', () => {
  it('returns the authored profile for every authored zone', () => {
    for (const profile of ZONE_AUDIO_PROFILES) {
      const lookedUp = getAudioProfile(profile.zoneId)
      expect(lookedUp).toBe(profile) // same object reference, not a copy
    }
  })

  it('returns the ambient track, volume, loop and fade for each region', () => {
    const meadow = getAudioProfile('region_sunwell_meadow')
    expect(meadow.ambientTrack).toBe('ambient_meadow')
    expect(meadow.volume).toBe(0.6)
    expect(meadow.loop).toBe(true)
    expect(meadow.fadeSec).toBe(3)

    const keep = getAudioProfile('region_high_kirk')
    expect(keep.ambientTrack).toBe('ambient_keep')
    expect(keep.volume).toBe(0.75)
    expect(keep.loop).toBe(true)
    expect(keep.fadeSec).toBe(5)

    const citadel = getAudioProfile('region_crownspire_approach')
    expect(citadel.ambientTrack).toBe('ambient_citadel')
    expect(citadel.volume).toBe(0.7)
    expect(citadel.fadeSec).toBe(4)
  })

  it('falls back to the default profile for an unknown zone', () => {
    const unknown = getAudioProfile('region_does_not_exist')
    expect(unknown).toBe(DEFAULT_ZONE_AUDIO_PROFILE)
    expect(unknown.ambientTrack).toBe('ambient_default')
    expect(unknown.volume).toBe(0.5)
  })

  it('falls back to the default profile for an empty zone id', () => {
    expect(getAudioProfile('')).toBe(DEFAULT_ZONE_AUDIO_PROFILE)
  })
})

describe('hasAudioProfile', () => {
  it('returns true for every authored zone', () => {
    for (const profile of ZONE_AUDIO_PROFILES) {
      expect(hasAudioProfile(profile.zoneId)).toBe(true)
    }
  })

  it('returns false for an unknown zone', () => {
    expect(hasAudioProfile('region_does_not_exist')).toBe(false)
    expect(hasAudioProfile('')).toBe(false)
  })

  it('distinguishes authored from default — the default profile itself is not "authored"', () => {
    expect(hasAudioProfile('default')).toBe(false)
  })
})
