// W1.6 — the zone ambience registration.
//
// THE BUG THIS LOCKS: `zone-audio.ts` profiles named eight ambient tracks
// (`ambient_meadow` … `ambient_keep`) and the Aurelia director crossfaded to
// them on region change, but `GameAudioManager.registerDefaults` registered
// NONE of them — `playMusic` returned at `if (!track) return` and every
// crossfade in the game was silent. The property that was false is asserted
// here: every track a profile names exists in the ambient table, and the
// table is built to be registered (quiet, looping, chiptune).

import { describe, expect, it } from 'vitest';
import { AMBIENT_ZONE_TRACKS } from '@engine/2-systems/gameplay/systems/audio/GameAudioManager';
import {
  DEFAULT_ZONE_AUDIO_PROFILE,
  ZONE_AUDIO_PROFILES,
  getAudioProfile,
} from '@shared/contracts';

describe('Ambient zone tracks (W1.6)', () => {
  it('registers a track for every zone profile, and no profile names a ghost', () => {
    const ids = new Set(AMBIENT_ZONE_TRACKS.map((track) => track.id));
    expect(ids.size).toBe(AMBIENT_ZONE_TRACKS.length); // no duplicates

    const profiles = [...ZONE_AUDIO_PROFILES, DEFAULT_ZONE_AUDIO_PROFILE];
    expect(profiles.length).toBeGreaterThanOrEqual(8);
    for (const profile of profiles) {
      expect(
        ids.has(profile.ambientTrack),
        `zone profile ${profile.zoneId} names "${profile.ambientTrack}" which no ambient track registers`,
      ).toBe(true);
      // The director resolves through getAudioProfile — the lookup must agree.
      expect(getAudioProfile(profile.zoneId).ambientTrack).toBe(profile.ambientTrack);
    }
  });

  it('builds every bed as a quiet, looping pad', () => {
    for (const track of AMBIENT_ZONE_TRACKS) {
      expect(track.loop).toBe(true);
      expect(track.chiptune).toBe(true);
      expect(track.volume ?? 1).toBeLessThanOrEqual(0.25);
      expect(track.toneSequence?.steps.length ?? 0).toBeGreaterThan(0);
    }
  });

  it('includes the hub square bed the beats layer over', () => {
    const citadel = AMBIENT_ZONE_TRACKS.find((track) => track.id === 'ambient_citadel');
    expect(citadel).toBeDefined();
    expect(getAudioProfile('region_crownspire_approach').ambientTrack).toBe('ambient_citadel');
  });
});