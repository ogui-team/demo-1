/**
 * The weapon profile table must be COMPLETE â€” and the reason it needs a test is
 * the reason it was broken for months.
 *
 * WHAT WENT WRONG, AND WHY NOBODY NOTICED
 * ---------------------------------------
 * `WeaponPresentationSystem.getWeaponVisualProfile` has a three-step fallback:
 * own entry, then silhouette-class representative, then a neutral default. It can
 * never fail to return a profile. That is a genuinely good property for a runtime
 * path and it is exactly why 18 of 30 weapons had no profile of their own: a
 * war scythe inherited the macuahuitl's recoil axes AND its three material
 * colours, and nothing anywhere said so.
 *
 * So the assertion cannot be "does every weapon look right" â€” that needs a human
 * with a mouse. It is "does every weapon have an entry", which is a property of
 * the data and belongs in CI.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WEAPON_PRESETS } from '../../packages/shared-contracts/src/gameplay/weapons';

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

/**
 * Every weapon id the presentation system must have an opinion about.
 *
 * A LITERAL list, not derived from the presets, and that is the whole point. The
 * derived version â€” "every preset key" â€” would pass automatically and would catch
 * nothing at all, because the failure mode is not a missing preset, it is a
 * preset the table forgot. A literal is a claim about what this game ships, and it
 * has to be updated by a person deciding that a new weapon deserves a new feel.
 */
const WEAPON_KEYS: readonly string[] = [
  // Generation 1.
  'pistol', 'shotgun', 'smg', 'rifle', 'burstRifle', 'grenadeLauncher',
  'debug_fireball', 'flareGun', 'macuahuitl', 'shortsword', 'longsword',
  // The starter blades. Both ship in the registry and both have carried a
  // profile in WeaponPresentationSystem.ts since the melee pass; they were
  // simply absent from this literal, so the table looked two entries fuller
  // than this file believed and the count check failed.
  'dagger', 'club',
  'spiritSwarmStaff', 'poisonBlowgun',
  // Loot expansion.
  'revolver', 'machinePistol', 'repeater', 'marksmanRifle', 'scatterGun',
  'autoShotgun', 'nailgun', 'arcProjector', 'flamethrower', 'plasmaCarbine',
  'warScythe', 'glaive', 'stoneHammer', 'karambit', 'boneCudgel',
  // ── The Combat Knife (LOC-001) ────────────────────────────────────────
  // Added with the preset it is now a real weapon rather than an alias for
  // the macuahuitl. A literal is a claim about what this game ships, and the
  // knife ships.
  'knife',
  'spiritLantern', 'boneCaster',
  // Downs arsenal. Twelve classes built around the tropical dark-fantasy bundle's
  // weapon models. Damage is scaled by reach on purpose: the halberd out-ranges
  // the dagger by more than two metres and pays for it in cadence, or every
  // comparison between the two is settled before it starts.
  'shortswordDawn', 'bastardSword', 'runicAxe', 'halberdEclipse', 'warHammer',
  'jadeDagger', 'cenoteScythe', 'sunDiscGlaive', 'jungleCrossbow', 'quetzalBow',
  'fireStaff', 'soulLanternMace',
  // ── Archery (M3) ─────────────────────────────────────────────────────────
  // Specialist bow variants and the rogue's sidearm. Each needs a visual
  // profile in WeaponPresentationSystem.ts — the test below checks for it.
  'longbow', 'recurveBow', 'duelingPistol',
  'crownsword',
  'wayfarer_reis',
  'titan_breaker',
  'warden_stave',
  'merchant_dagger',
  // ── Tomes + the incinerator gauntlet ────────────────────────────────────
  // 41 tome presets and the incinerator gauntlet were added to the registry
  // after this literal was last extended. Each needs its own profile here (the
  // count check enforces the roster matches), so they are listed explicitly.
  'tome_ring_bolt', 'tome_spiral_bolt', 'tome_fang', 'tome_chain_bolt', 'tome_void_pulse', 'tome_mirror_shard', 'tome_acid_spit', 'tome_chaos_bolt', 'tome_void_spike', 'tome_sun_burst', 'tome_arcane_advanced', 'tome_arcane_burst', 'tome_nova_burst', 'tome_crystal_shard', 'tome_flame_burst', 'tome_frost_burst', 'tome_thunder_burst', 'tome_shadow_burst', 'tome_blood_burst', 'tome_poison_burst', 'tome_light_burst', 'tome_earth_burst', 'tome_wind_burst', 'tome_water_burst', 'tome_ice_burst', 'tome_storm_burst', 'tome_fire_burst', 'tome_void_burst', 'tome_star_burst', 'tome_rune_burst', 'tome_spirit_burst', 'tome_nature_burst', 'tome_chaos_burst', 'tome_nebula_burst',   'tome_cosmic_burst', 'tome_plasma_burst', 'tome_quantum_burst', 'tome_time_burst', 'tome_hyper_burst', 'tome_neon_burst', 'tome_prism_burst', 'tome_amber_burst', 'tome_obsidian_burst', 'tome_celestial_burst', 'tome_lava_burst', 'tome_eclipse_burst', 'tome_mystic_burst', 'tome_radiant_burst', 'tome_veil_burst', 'tome_novae_burst', 'tome_twilight_burst', 'tome_dawn_burst', 'tome_gale_burst', 'tome_glitch_burst', 'tome_voidrift_burst', 'tome_apex_burst', 'tome_poison', 'tome_holy', 'tome_frost_nova',
  'tome_shadow_clone', 'tome_earth_shatter', 'tome_nature_bloom', 'tome_storm',
  'tome_poison_seed', 'tome_root_grasp', 'tome_snowstorm', 'tome_spirit_walk',
  'tome_curse_of_one', 'tome_ice_lance', 'tome_void_rift', 'tome_arcane_volley',
  'tome_laser_bolt', 'tome_ice_golem', 'tome_fire_imp', 'tome_arcane_archer',
  'tome_berserker', 'tome_blood_mage', 'tome_crash_zoom', 'tome_cursed_bait',
  'tome_cursed_coconut', 'tome_distress_rocket', 'tome_druid', 'tome_ego_banner',
  'tome_fireball', 'tome_hallucinogenic_spore', 'tome_herd_rodeo',
  'tome_illusionist', 'tome_it_follows', 'tome_mirrored_dimension',
  'tome_necromancer', 'tome_paladin', 'tome_ragdoll_slip', 'tome_soul_tether',
  'tome_storm_loop', 'tome_technomancer', 'tome_voodoo_radio',
  'incinerator_gauntlet',
];

describe('WeaponVisualProfile table', () => {
  const source = read('../../client/src/2-systems/gameplay/game/WeaponPresentationSystem.ts');

  it('covers every weapon this game ships', () => {
    const listed = new Set(WEAPON_KEYS);
    const missing = WEAPON_KEYS.filter((key) => !source.includes(`${key}:`));
    // Reported per key rather than as a count, because "3 weapons have no
    // profile" is not actionable and "arcProjector has no profile" is.
    expect({ missing }).toEqual({ missing: [] });
  });

  it('lists no key that the registry does not ship', () => {
    // The other direction. A profile for a deleted weapon is never noticed by
    // playing, because nothing can equip it any more.
    const unknown = WEAPON_KEYS.filter((key) => WEAPON_PRESETS[key] === undefined);
    expect(unknown).toEqual([]);
  });

  it('has the same count as the registry', () => {
    // A blunt backstop for the case where someone adds a preset and forgets both
    // the profile and this file. The two per-key checks above give better
    // messages; this one fails first on the common case.
    expect(WEAPON_KEYS.length).toBe(Object.keys(WEAPON_PRESETS).length);
  });

  it('gives each weapon three DISTINCT material colours', () => {
    // Not "three colours" â€” three DIFFERENT ones. A profile whose body, grip and
    // accent are all one hex is not a material scheme, it is a shape with a
    // colour, and it reads as an untextured placeholder at a glance.
    const blocks = source.split(/\n    [\w]+: \{/g);
    const flat = blocks.filter((b) => WEAPON_KEYS.some((key) => b.trimStart().startsWith(key)));
    const collapsed = flat.filter((b) => {
      const colors = [...b.matchAll(/(?:body|grip|accent)Color:\s*0x[0-9a-fA-F]+/g)].map((m) => m[0]);
      return new Set(colors).size < 3;
    });
    expect(collapsed.map((b) => b.trimStart().slice(0, 24))).toEqual([]);
  });
});

describe('The projectile colour table', () => {
  const source = read('../../client/src/2-systems/gameplay/systems/combat/WeaponSystem.ts');

  it('does not name a weapon the registry does not ship', () => {
    // Every `case '...':` inside `resolveProjectileColor`. A stale case is dead
    // code that looks like coverage.
    const fn = source.slice(source.indexOf('private resolveProjectileColor'));
    const cases = [...fn.matchAll(/case '([a-zA-Z]+)':/g)].map((m) => m[1] as string);
    const unknown = cases.filter((key) => WEAPON_PRESETS[key] === undefined);
    expect(unknown).toEqual([]);
  });

  it('gives the two energy weapons different colours', () => {
    // The regression this function exists to prevent: an arc projector and
    // anything else sharing one colour in the air.
    const fn = source.slice(source.indexOf('private resolveProjectileColor'));
    const colors = [...fn.matchAll(/case '([a-zA-Z]+)':\s*return (0x[0-9a-fA-F]+)/g)];
    const arc = colors.find((c) => c[1] === 'arcProjector')?.[2];
    const plasma = colors.find((c) => c[1] === 'plasmaCarbine')?.[2];
    expect(arc).toBeDefined();
    expect(plasma).toBeDefined();
    expect(arc).not.toBe(plasma);
  });
});

describe('Melee weapon impact VFX', () => {
  const source = read('../../client/src/2-systems/gameplay/game/WeaponPresentationSystem.ts');

  /**
   * Every melee weapon (damageType: 'melee' in WEAPON_PRESETS) must carry its
   * own explicit `flashPreset` and `impactPreset`. Inheriting `bulletImpactSpark`
   * from `DEFAULT_WEAPON_VISUAL` makes a blade look like a gun on hit — the
   * shortsword had no impact VFX at all because it fell through to the default.
   */
  it('gives every melee weapon an explicit impact preset', () => {
    const meleeKeys = Object.entries(WEAPON_PRESETS)
      .filter(([, def]) => def.damageType === 'melee')
      .map(([key]) => key);

    const missing: string[] = [];
    const inherited: string[] = [];

    for (const key of meleeKeys) {
      const entryStart = source.indexOf(`${key}: {`);
      if (entryStart === -1) {
        missing.push(key);
        continue;
      }
      // Read from the entry start to its closing `},`
      const rest = source.slice(entryStart);
      const close = rest.indexOf('\n    },');
      const entry = rest.slice(0, close === -1 ? rest.length : close);

      if (!entry.includes('impactPreset:')) {
        inherited.push(key);
      }
    }

    expect({ missing, inherited }).toEqual({ missing: [], inherited: [] });
  });

  it('uses bladeImpact for blades and bluntImpact for blunt weapons', () => {
    // Blade-type melee weapons: cutting/slicing weapons. Blunt: clubs, hammers,
    // maces, staves — anything that crushes rather than cuts.
    const blades = [
      'macuahuitl', 'shortsword', 'longsword', 'dagger', 'knife', 'warScythe',
      'glaive', 'karambit', 'shortswordDawn', 'bastardSword', 'jadeDagger',
      'cenoteScythe', 'sunDiscGlaive', 'crownsword', 'merchant_dagger',
    ];
    const blunt = [
      'club', 'boneCudgel', 'stoneHammer', 'runicAxe', 'halberdEclipse',
      'warHammer', 'soulLanternMace', 'titan_breaker', 'warden_stave',
    ];

    const wrong: string[] = [];

    for (const key of blades) {
      const entryStart = source.indexOf(`${key}: {`);
      const rest = source.slice(entryStart);
      const close = rest.indexOf('\n    },');
      const entry = rest.slice(0, close === -1 ? rest.length : close);
      const impactMatch = entry.match(/impactPreset:\s*'([^']+)'/);
      if (!impactMatch || impactMatch[1] !== 'bladeImpact') {
        wrong.push(`${key}: expected bladeImpact, got ${impactMatch?.[1] ?? 'none'}`);
      }
    }

    for (const key of blunt) {
      const entryStart = source.indexOf(`${key}: {`);
      const rest = source.slice(entryStart);
      const close = rest.indexOf('\n    },');
      const entry = rest.slice(0, close === -1 ? rest.length : close);
      const impactMatch = entry.match(/impactPreset:\s*'([^']+)'/);
      if (!impactMatch || impactMatch[1] !== 'bluntImpact') {
        wrong.push(`${key}: expected bluntImpact, got ${impactMatch?.[1] ?? 'none'}`);
      }
    }

    expect(wrong).toEqual([]);
  });
});
