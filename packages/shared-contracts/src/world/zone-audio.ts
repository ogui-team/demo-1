/**
 * Zone audio — the ambient audio profile for each world region.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * One table of "what does this region sound like", shared so the client's
 * audio mixer and any future server-side audio validation agree on the same
 * track, volume, and fade for a given zone. A per-zone profile the server
 * cannot read is a profile the client chooses, which is the same
 * authority-inversion shape that put the zone table and the NPC table in
 * shared-contracts.
 *
 * Zero engine imports. Pure types + one authored table + one lookup helper.
 */

export interface ZoneAudioProfile {
  /** The region id this profile belongs to. Matches WORLD_REGIONS ids. */
  readonly zoneId: string;
  /** Asset key for the ambient track (registered in the audio manifest). */
  readonly ambientTrack: string;
  /** Playback volume, 0.0 .. 1.0. */
  readonly volume: number;
  /** Whether the track loops. */
  readonly loop: boolean;
  /** Cross-fade duration in seconds when entering or leaving the zone. */
  readonly fadeSec: number;
}

/**
 * The authored zone audio profiles.
 *
 * Eight regions, eight profiles — one per region. Missing regions fall back
 * to the default profile via `getAudioProfile` (see below).
 */
export const ZONE_AUDIO_PROFILES: readonly ZoneAudioProfile[] = [
  {
    zoneId: 'region_sunwell_meadow',
    ambientTrack: 'ambient_meadow',
    volume: 0.6,
    loop: true,
    fadeSec: 3,
  },
  {
    zoneId: 'region_willowmere_orchard',
    ambientTrack: 'ambient_town',
    volume: 0.65,
    loop: true,
    fadeSec: 3,
  },
  {
    zoneId: 'region_greenford_fields',
    ambientTrack: 'ambient_road',
    volume: 0.6,
    loop: true,
    fadeSec: 3,
  },
  {
    zoneId: 'region_crownspire_approach',
    ambientTrack: 'ambient_citadel',
    volume: 0.7,
    loop: true,
    fadeSec: 4,
  },
  {
    zoneId: 'region_verdant_hollow',
    ambientTrack: 'ambient_deepwood',
    volume: 0.65,
    loop: true,
    fadeSec: 4,
  },
  {
    zoneId: 'region_ash_wastes',
    ambientTrack: 'ambient_wastes',
    volume: 0.7,
    loop: true,
    fadeSec: 5,
  },
  {
    zoneId: 'region_grey_harbour',
    ambientTrack: 'ambient_coast',
    volume: 0.65,
    loop: true,
    fadeSec: 4,
  },
  {
    zoneId: 'region_high_kirk',
    ambientTrack: 'ambient_keep',
    volume: 0.75,
    loop: true,
    fadeSec: 5,
  },
];

/** Default profile for any region without an authored entry. */
export const DEFAULT_ZONE_AUDIO_PROFILE: ZoneAudioProfile = {
  zoneId: 'default',
  ambientTrack: 'ambient_default',
  volume: 0.5,
  loop: true,
  fadeSec: 3,
};

const PROFILES_BY_ZONE: ReadonlyMap<string, ZoneAudioProfile> = new Map(
  ZONE_AUDIO_PROFILES.map((profile) => [profile.zoneId, profile]),
);

/**
 * Look up the audio profile for a region.
 *
 * Returns the default profile when the region has no authored entry — a
 * region without a profile is silent, not broken, so callers always get a
 * usable value.
 */
export function getAudioProfile(zoneId: string): ZoneAudioProfile {
  return PROFILES_BY_ZONE.get(zoneId) ?? DEFAULT_ZONE_AUDIO_PROFILE;
}

/** True when a zone has an authored (non-default) audio profile. */
export function hasAudioProfile(zoneId: string): boolean {
  return PROFILES_BY_ZONE.has(zoneId);
}
