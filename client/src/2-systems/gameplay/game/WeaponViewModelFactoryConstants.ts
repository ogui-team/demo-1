/**
 * WeaponViewModelFactoryConstants.ts
 * ╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝
 *
 * Module-level constants formerly defined inline in WeaponViewModelFactory.ts.
 * No behaviour changes — every value is identical.
 */

import type { EmissiveTier } from './WeaponViewModelFactoryTypes';

/** The corruption tint. Overrides the tier colour; see FrontierAlchemySystem. */
export const CORRUPTION_EMISSIVE_COLOR = 0xff2d2d;

/**
 * Emissive tiers for the silkroad accent treatment.
 *
 * Boundaries are the ones the design brief names (violet from +7, gold from
 * +10, turquoise at +12) rather than the alchemy system's own five bands, so a
 * weapon reads the same whether you look at the mesh or at the light.
 */
export const WEAPON_EMISSIVE_TIERS: readonly EmissiveTier[] = [
  { from: 7, color: 0xb46bff, intensity: 1.5 },
  { from: 10, color: 0xffb03a, intensity: 2.3 },
  { from: 12, color: 0x9ffff0, intensity: 3.4 },
];

/** The tool the physics engine is not part of, and the melee keys. */
export const PHYSGUN_KEY = 'physgun_tool';

/**
 * The weapon key whose FEEL a class falls back to.
 *
 * Chosen as the entry that most defines the class, because a new weapon in a
 * class should inherit the pose of its most characteristic member until someone
 * tunes it — not the neutral default, which is a pistol's feel.
 */
export const SILHOUETTE_REPRESENTATIVE: readonly string[] = [
  'pistol',              // SIDEARM
  'shotgun',             // SHOTGUN
  'rifle',               // LONG_GUN
  'grenadeLauncher',     // LAUNCHER
  'poisonBlowgun',       // BLOWGUN
  'macuahuitl',          // BLADE
  'spiritSwarmStaff',    // STAFF
  PHYSGUN_KEY,           // PHYSGUN
  'smg',                 // SMG
  'quetzalBow',          // BOW
];
