import { getWeaponRule } from './WeaponRules';

/**
 * One weapon's ammo, stashed while a DIFFERENT weapon is active.
 *
 * The runtime state's flat fields always describe the ACTIVE weapon (the
 * snapshot reads them directly); this record is what makes switching away and
 * back lossless instead of leaking one weapon's magazine into the next:
 * `weapon_equip` used to relabel `equippedWeaponId` over the shared numbers,
 * so the Frontier Shortsword inherited the pistol's 12/96 and the HUD — which
 * only special-cases `-1` — rendered it as a gun.
 */
export interface WeaponAmmoRecord {
  currentAmmo: number;
  reserveAmmo: number;
  isReloading: boolean;
  reloadEndsAt: number;
  lastShotAt: number;
}

export interface WeaponRuntimeState {
  equippedWeaponId: string;
  lastShotAt: number;
  reloadEndsAt: number;
  currentAmmo: number;
  reserveAmmo: number;
  isReloading: boolean;
  /**
   * Records for weapons that are NOT the active one. Absent until the first
   * switch; the active weapon lives in the flat fields above, not in here.
   */
  ammoByWeapon?: Map<string, WeaponAmmoRecord>;
}

/**
 * Make `weaponId` the active weapon, preserving both directions of the swap:
 * the outgoing weapon's flat numbers are stashed under its id, and the
 * incoming weapon's stashed numbers (or, on first ever use, its rule
 * defaults — `-1/-1` for melee) are loaded into the flat fields.
 *
 * No-op when the weapon is already active, so calling it at the top of every
 * command is safe: gates then always read the REQUESTED weapon's ammo even if
 * the server's `equippedWeaponId` is stale (an equip/shoot race), where the
 * old code's single shared block answered with whatever weapon happened to be
 * labelled.
 */
export function activateWeaponState(
  weaponState: WeaponRuntimeState,
  weaponId: string,
): WeaponRuntimeState {
  const resolvedWeaponId = weaponId || weaponState.equippedWeaponId || 'pistol';
  if (weaponState.equippedWeaponId === resolvedWeaponId) return weaponState;

  const records = weaponState.ammoByWeapon ?? new Map<string, WeaponAmmoRecord>();
  records.set(weaponState.equippedWeaponId, {
    currentAmmo: weaponState.currentAmmo,
    reserveAmmo: weaponState.reserveAmmo,
    isReloading: weaponState.isReloading,
    reloadEndsAt: weaponState.reloadEndsAt,
    lastShotAt: weaponState.lastShotAt,
  });
  weaponState.ammoByWeapon = records;

  const record = records.get(resolvedWeaponId);
  if (record) {
    weaponState.currentAmmo = record.currentAmmo;
    weaponState.reserveAmmo = record.reserveAmmo;
    weaponState.isReloading = record.isReloading;
    weaponState.reloadEndsAt = record.reloadEndsAt;
    weaponState.lastShotAt = record.lastShotAt;
  } else {
    const rule = getWeaponRule(resolvedWeaponId);
    weaponState.currentAmmo = rule.magazineSize;
    weaponState.reserveAmmo = rule.reserveAmmo;
    weaponState.isReloading = false;
    weaponState.reloadEndsAt = 0;
    weaponState.lastShotAt = 0;
  }
  weaponState.equippedWeaponId = resolvedWeaponId;
  return weaponState;
}

export function ensureWeaponState(
  weaponStates: Map<string, WeaponRuntimeState>,
  playerId: string,
  weaponId: string,
): WeaponRuntimeState {
  const existing = weaponStates.get(playerId);
  if (existing) {
    return existing;
  }

  const resolvedWeaponId = weaponId || 'pistol';
  const rule = getWeaponRule(resolvedWeaponId);
  const created: WeaponRuntimeState = {
    equippedWeaponId: resolvedWeaponId,
    lastShotAt: 0,
    reloadEndsAt: 0,
    currentAmmo: rule.magazineSize,
    reserveAmmo: rule.reserveAmmo,
    isReloading: false,
  };
  weaponStates.set(playerId, created);
  return created;
}

export function resetWeaponState(
  weaponStates: Map<string, WeaponRuntimeState>,
  playerId: string,
  weaponId: string,
): void {
  const weaponState = ensureWeaponState(weaponStates, playerId, weaponId);
  const rule = getWeaponRule(weaponId);
  weaponState.equippedWeaponId = weaponId;
  weaponState.currentAmmo = rule.magazineSize;
  weaponState.reserveAmmo = rule.reserveAmmo;
  weaponState.isReloading = false;
  weaponState.reloadEndsAt = 0;
  weaponState.lastShotAt = 0;
  // A respawn is a fresh life: the mags stashed for the OTHER weapons die
  // with the old one, or a player could die mid-fight and come back with the
  // exact reserves they were killed holding.
  weaponState.ammoByWeapon = undefined;
}

export function updateWeaponRuntime(
  weaponStates: Map<string, WeaponRuntimeState>,
  now: number,
): string[] {
  const updatedPlayerIds: string[] = [];
  for (const [playerId, weaponState] of weaponStates) {
    if (!weaponState.isReloading || weaponState.reloadEndsAt > now) continue;
    const rule = getWeaponRule(weaponState.equippedWeaponId);
    const neededAmmo = Math.max(0, rule.magazineSize - weaponState.currentAmmo);
    const refill = Math.min(neededAmmo, weaponState.reserveAmmo);
    weaponState.currentAmmo += refill;
    weaponState.reserveAmmo -= refill;
    weaponState.isReloading = false;
    weaponState.reloadEndsAt = 0;
    updatedPlayerIds.push(playerId);
  }
  return updatedPlayerIds;
}