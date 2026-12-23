/**
 * Tome viewmodel routing guard.
 *
 * WHAT IS PROTECTED
 * ----------------
 * An equipped tome must draw as a caster (a staff/tome), never as the SIDEARM
 * default — which is a handgun. `resolveWeaponSilhouetteClass` short-circuits
 * any key starting with `tome_` to STAFF before the switch, and `dispatchBuilder`
 * short-circuits the same prefix to `buildTome`. The `default` arm is SIDEARM,
 * so removing either short-circuit silently draws every tome as a pistol while
 * it is in the player's hands, with no error and no warning.
 *
 * The data layer (presets exist, profiles exist, three distinct colours each)
 * is pinned by WeaponVisualProfiles / WeaponResolution. This pins the ROUTING:
 * that a tome actually reaches the caster family instead of falling through to
 * the pistol default.
 */
import { describe, expect, it } from 'vitest';
import { WEAPON_PRESETS } from '../../packages/shared-contracts/src/gameplay/weapons';
import {
  resolveWeaponSilhouetteClass,
  WeaponSilhouetteClass,
} from '../../client/src/2-systems/gameplay/game/WeaponViewModelFactory';

const TOMES = Object.keys(WEAPON_PRESETS).filter((key) => key.startsWith('tome_'));

describe('tome viewmodel routing', () => {
  it('has tome presets to route', () => {
    expect(TOMES.length).toBeGreaterThan(30);
  });

  it('routes every tome to the caster silhouette, never the pistol default', () => {
    // If the `tome_` short-circuit is removed, every tome falls to `default`
    // (SIDEARM, a handgun) and this fails. That is the regression.
    const wrong = TOMES
      .filter((key) => resolveWeaponSilhouetteClass(key) !== WeaponSilhouetteClass.STAFF)
      .map((key) => `${key} -> ${resolveWeaponSilhouetteClass(key)}`);
    expect(wrong).toEqual([]);
  });

  it('routes the incinerator gauntlet as a launcher, not a sidearm', () => {
    // A weapon, not a tome: it must not inherit the tome short-circuit, and it
    // is a cone caster that borrows launcher feel rather than a handgun recoil.
    expect(resolveWeaponSilhouetteClass('incinerator_gauntlet')).toBe(
      WeaponSilhouetteClass.LAUNCHER,
    );
    expect(resolveWeaponSilhouetteClass('incinerator_gauntlet')).not.toBe(
      WeaponSilhouetteClass.SIDEARM,
    );
  });

  it('does not route any tome to the SIDEARM default', () => {
    // Explicit negative: the pistol shape is the exact thing this guard exists
    // to keep off tomes.
    const pistolSidearm = TOMES
      .filter((key) => resolveWeaponSilhouetteClass(key) === WeaponSilhouetteClass.SIDEARM)
      .map((key) => key);
    expect(pistolSidearm).toEqual([]);
  });
});