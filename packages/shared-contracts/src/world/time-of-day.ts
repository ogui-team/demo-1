/**
 * Time of day — lighting lookups for an hour of the day.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * One function that turns an hour (0-23) into an ambient light profile, so
 * the client's lighting system and any server-side time validation agree on
 * what "3 PM" looks like. A lighting table the server cannot read is a table
 * the client can time of day differently — the same authority-inversion
 * shape that put the other world tables in shared-contracts.
 *
 * Zero engine imports. Pure types + one lookup helper.
 */

export type Hour = number; // 0 .. 23

/** One hour's lighting profile. Colours are CSS hex strings (#RRGGBB). */
export interface TimeOfDayLighting {
  readonly hour: Hour;
  readonly ambientColor: string;
  readonly skyColor: string;
  readonly fogColor: string;
  /** Light intensity, 0.0 .. 1.0. 1.0 = full daylight. */
  readonly intensity: number;
}

/** The authoritative time-of-day lighting table, one entry per hour. */
export const TIME_OF_DAY_LIGHTING: readonly TimeOfDayLighting[] = (() => {
  const entries: TimeOfDayLighting[] = [];
  for (let hour = 0; hour < 24; hour += 1) {
    entries.push(lightingForHour(hour));
  }
  return entries;
})();

const LIGHTING_BY_HOUR: ReadonlyMap<Hour, TimeOfDayLighting> = new Map(
  TIME_OF_DAY_LIGHTING.map((entry) => [entry.hour, entry]),
);

/**
 * Build the lighting profile for a single hour.
 *
 * A smooth curve: night at hours 0-5 and 21-23, dawn at 6-7, full day at
 * 8-18, dusk at 19-20. Values are authored once here so the client and any
 * future server time validation share one curve.
 */
function lightingForHour(hour: Hour): TimeOfDayLighting {
  // Clamp into the valid range so callers cannot break the table.
  const h = Math.min(23, Math.max(0, hour));

  if (h >= 21 || h <= 5) {
    // Night: deep blues, low intensity.
    return {
      hour: h,
      ambientColor: '#0b0f1a',
      skyColor: '#02040a',
      fogColor: '#050812',
      intensity: 0.15,
    };
  }
  if (h >= 6 && h <= 7) {
    // Dawn: soft warm glow, rising intensity.
    const t = (h - 6) / 2; // 0 .. 1 across 6..7
    return {
      hour: h,
      ambientColor: blend('#0b0f1a', '#ffd4a0', t),
      skyColor: blend('#02040a', '#ffb366', t),
      fogColor: blend('#050812', '#ffe0b3', t),
      intensity: 0.15 + 0.85 * t,
    };
  }
  if (h >= 8 && h <= 18) {
    // Day: bright, neutral.
    return {
      hour: h,
      ambientColor: '#ffffff',
      skyColor: '#87ceeb',
      fogColor: '#b3d9ff',
      intensity: 1.0,
    };
  }
  // h is 19 or 20 — dusk.
  const t = (h - 19) / 2; // 0 .. 1 across 19..20
  return {
    hour: h,
    ambientColor: blend('#ffffff', '#0b0f1a', t),
    skyColor: blend('#87ceeb', '#02040a', t),
    fogColor: blend('#b3d9ff', '#050812', t),
    intensity: 1.0 - 0.85 * t,
  };
}

/** Blend two CSS hex colours by factor t (0..1). Returns a hex colour. */
function blend(a: string, b: string, t: number): string {
  const c = (color: string) => {
    const hex = color.replace('#', '');
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
    };
  };
  const ca = c(a);
  const cb = c(b);
  const r = Math.round(ca.r + (cb.r - ca.r) * t);
  const g = Math.round(ca.g + (cb.g - ca.g) * t);
  const bb = Math.round(ca.b + (cb.b - ca.b) * t);
  const toHex = (v: number) => v.toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(bb)}`;
}

/**
 * Get the lighting profile for an hour of the day.
 *
 * Hours outside 0..23 are clamped to the nearest valid hour, so callers
 * always get a usable profile. Midnight (0) and noon (12) are the anchors.
 */
export function getTimeOfDayLighting(hour: Hour): TimeOfDayLighting {
  return LIGHTING_BY_HOUR.get(Math.min(23, Math.max(0, hour))) ?? TIME_OF_DAY_LIGHTING[0];
}

/** All 24 hourly lighting profiles, in hour order. */
export function getAllTimeOfDayLighting(): readonly TimeOfDayLighting[] {
  return TIME_OF_DAY_LIGHTING;
}

/** The hour that represents full daylight (noon). */
export const DAYLIGHT_HOUR: Hour = 12;

/** The hour that represents full night (midnight). */
export const MIDNIGHT_HOUR: Hour = 0;
