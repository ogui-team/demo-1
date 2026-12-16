/**
 * Weapon soul / kill chronicle (E12).
 *
 * A weapon instance carries a typed, backwards-compatible optional history.
 * Server kills increment it on the equipped main-hand weapon; it survives
 * trade and the auction house. `awakenedTier` is a deterministic milestone
 * (100/500 kills). Tooltip formatting is pure.
 */

export interface WeaponHistory {
  readonly forgedBy?: string;
  readonly originZone?: string;
  readonly kills: number;
  readonly bossKills: number;
  readonly notableKill?: string; // last/highest boss name + tier
  readonly awakenedTier?: 0 | 1 | 2; // milestones at 100 / 500 kills
}

export const WEAPON_AWAKEN_MILESTONES = [100, 500] as const;

export function awakenedTierFor(kills: number): 0 | 1 | 2 {
  if (kills >= WEAPON_AWAKEN_MILESTONES[1]!) return 2;
  if (kills >= WEAPON_AWAKEN_MILESTONES[0]!) return 1;
  return 0;
}

export interface WeaponKillInput {
  readonly kills?: number;
  readonly bossKills?: number;
  readonly notableKill?: string;
}

/**
 * Increment the history on a kill. Boss kills advance bossKills and the
 * notableKill; awakenedTier is recomputed deterministically.
 */
export function registerKill(
  history: WeaponHistory,
  input: WeaponKillInput,
): WeaponHistory {
  const kills = (history.kills ?? 0) + (input.kills ?? 0);
  const bossKills = (history.bossKills ?? 0) + (input.bossKills ?? 0);
  const notableKill = input.notableKill ?? history.notableKill;
  return {
    ...history,
    kills,
    bossKills,
    notableKill,
    awakenedTier: awakenedTierFor(kills),
  };
}

/** A fresh, blank history for a new weapon (migrates old weapons that lack it). */
export function emptyWeaponHistory(): WeaponHistory {
  return { kills: 0, bossKills: 0, awakenedTier: 0 };
}

export function formatWeaponTooltip(history: WeaponHistory): string {
  const parts: string[] = [];
  if (history.forgedBy) parts.push(`Geschmiedet von ${history.forgedBy}`);
  if (history.originZone) parts.push(`Gefunden in ${history.originZone}`);
  parts.push(`${history.kills} Kills`);
  if (history.bossKills > 0) parts.push(`${history.bossKills} Bosses`);
  if (history.awakenedTier && history.awakenedTier >= 1) parts.push('erwacht');
  if (history.notableKill) parts.push(`nächstlicher Boss: ${history.notableKill}`);
  return parts.join(' • ');
}
