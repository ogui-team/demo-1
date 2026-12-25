import { getWeaponDefinition } from '@shared/contracts';

export interface WeaponFireSoundResult {
  key: string;
  toneHz?: number;
  durationMs?: number;
  waveform?: OscillatorType;
  volume?: number;
}

interface FamilyDefault extends WeaponFireSoundResult {
  pattern: RegExp;
}

// Ordered most-specific first. Each entry is a family default used when the
// WeaponDefinition carries no `fireSoundKey`. The tone parameters are the
// synth fallback that `GameAudioManager` plays when the sample buffer for
// `key` is absent (combat-sounds.ts is an empty stub until `audio:import`).
const FAMILY_DEFAULTS: readonly FamilyDefault[] = [
  { pattern: /(^|[^a-z])(smg|machinepistol|nailgun|repeater)([^a-z]|$)/i, key: 'smg_dry_fire', toneHz: 900, durationMs: 80, waveform: 'sawtooth', volume: 0.8 },
  { pattern: /(shotgun|scattergun|autoshotgun)/i, key: 'shotgun_cock', toneHz: 800, durationMs: 120, waveform: 'sawtooth', volume: 0.85 },
  { pattern: /(pistol|revolver)/i, key: 'pistol_cock', toneHz: 1200, durationMs: 100, waveform: 'sawtooth', volume: 0.9 },
  { pattern: /(rifle|carbine|marksman|burst)/i, key: 'rifle_slide', toneHz: 1100, durationMs: 110, waveform: 'sawtooth', volume: 0.85 },
  { pattern: /(bow|crossbow)/i, key: 'arrow_release', toneHz: 520, durationMs: 150, waveform: 'triangle', volume: 0.75 },
  { pattern: /(staff|caster|lantern)/i, key: 'staff_cast', toneHz: 520, durationMs: 180, waveform: 'triangle', volume: 0.7 },
  { pattern: /(macuahuitl|sword|dagger|club|cudgel|axe|scythe|glaive|hammer|karambit|knife|halberd|blade)/i, key: 'melee_hit', toneHz: 70, durationMs: 140, waveform: 'sine', volume: 0.8 },
];

const DEFAULT_FAMILY: WeaponFireSoundResult = {
  key: 'melee_hit',
  toneHz: 70,
  durationMs: 140,
  waveform: 'sine',
  volume: 0.8,
};

/**
 * Resolves a weaponId to its fire sound parameters.
 *
 * Pure function — no side effects, fully testable with vitest.
 *
 * Contract:
 * 1. Look up the WeaponDefinition from the static WEAPON_PRESETS registry.
 * 2. If the definition carries a `fireSoundKey`, use it and leave the tone
 *    fallback params unset (the imported sample is expected to exist).
 * 3. Otherwise classify by weaponId keyword against FAMILY_DEFAULTS and return
 *    its key plus synth-fallback tone parameters.
 * 4. The caller (`GameAudioManager`) plays `key` via `playAt`; if that returns
 *    null (sample missing), it calls `playToneAt` with the tone params.
 */
export function getWeaponFireSoundKey(weaponId: string): WeaponFireSoundResult {
  const def = getWeaponDefinition(weaponId);

  if (def && def.fireSoundKey) {
    return { key: def.fireSoundKey, volume: 0.8 };
  }

  for (const family of FAMILY_DEFAULTS) {
    if (family.pattern.test(weaponId)) {
      const { pattern: _pattern, ...rest } = family;
      return rest;
    }
  }

  return { ...DEFAULT_FAMILY };
}
