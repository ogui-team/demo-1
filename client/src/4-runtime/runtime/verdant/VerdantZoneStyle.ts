// File: client/src/4-runtime/runtime/verdant/VerdantZoneStyle.ts
//
// ZONE-KEYED FOLIAGE & ATMOSPHERE
// -------------------------------
// One resolver: a biome id → the foliage density, palette, firefly rate, and
// sky/hemisphere for that part of the hub. The castle (citadel) is sparse and
// formal, the mountains (mountain) get rock and no grass, the deep forest
// (deepwood) is dense, the lake shore (marsh/shore) gets reeds.
//
// WHY THE UNKNOWN IS OBSERVABLE
// -----------------------------
// A catch-all `return DEFAULT` for an unrecognised biome is a black hole (AGENTS
// §3): a typo or a new biome would silently render as meadow and nobody would
// know. The residual profile has `known: false` so a caller can log/see it.

export interface VerdantZoneProfile {
  /** The biome this profile was resolved for (the input, echoed). */
  readonly biome: string;
  /** False for an unrecognised biome — observable, not a silent default. */
  readonly known: boolean;
  /** Multiplier on `QualityTierProfile.foliageDensityMultiplier` (0 = no grass). */
  readonly density: number;
  /** Palette (hex). */
  readonly grass: number;
  readonly litter: number;
  /** 0..1 — firefly population scale. */
  readonly fireflyRate: number;
  /** Sky + hemisphere (hex) and intensity. */
  readonly skyTop: number;
  readonly skyHorizon: number;
  readonly hemiSky: number;
  readonly hemiGround: number;
  readonly hemiIntensity: number;
}

const meadow: Omit<VerdantZoneProfile, 'biome' | 'known'> = {
  density: 1.0,
  grass: 0x4a7a3a,
  litter: 0x6b5a2a,
  fireflyRate: 1.0,
  skyTop: 0x7fb0e0,
  skyHorizon: 0xcfe0e8,
  hemiSky: 0xbfd8ff,
  hemiGround: 0x3a2f1a,
  hemiIntensity: 0.9,
};

const PROFILES: Record<string, Omit<VerdantZoneProfile, 'biome' | 'known'>> = {
  lowland: meadow,
  downs: { ...meadow, density: 0.9, grass: 0x5a7a3a },
  coast: { ...meadow, density: 0.5, grass: 0x6a7a4a, fireflyRate: 0.4 },
  road: { ...meadow, density: 0.6 },
  // The castle: sparse, formal, no fireflies.
  citadel: { ...meadow, density: 0.15, grass: 0x3a5a2a, litter: 0x5a4a2a, fireflyRate: 0.0, hemiIntensity: 1.0 },
  // The mountains: rock and no grass.
  mountain: { ...meadow, density: 0.0, grass: 0x6a6a5a, litter: 0x5a5a4a, fireflyRate: 0.0, skyTop: 0x8aa0c0, hemiIntensity: 1.1 },
  // The deep forest: dense, dark, fireflies.
  deepwood: { ...meadow, density: 1.4, grass: 0x3a6a2a, litter: 0x4a3a1a, fireflyRate: 1.6, skyTop: 0x5a8a6a, skyHorizon: 0x9ab0a0, hemiIntensity: 0.7 },
  marsh: { ...meadow, density: 0.7, grass: 0x4a6a3a, fireflyRate: 1.2 },
  shore: { ...meadow, density: 0.5, grass: 0x5a6a4a, fireflyRate: 0.5 },
};

/**
 * Resolve a biome id to its foliage/atmosphere profile.
 *
 * An unrecognised biome returns the meadow profile with `known: false` — the
 * caller can see it, so a new biome is never silently filed as meadow.
 */
export function resolveZoneStyle(biome: string | null | undefined): VerdantZoneProfile {
  const key = (biome ?? '').trim();
  const profile = PROFILES[key];
  if (profile) return { ...profile, biome: key, known: true };
  return { ...meadow, biome: key || '(none)', known: false };
}