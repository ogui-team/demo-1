/**
 * PvP risk zone + duels (E7).
 *
 * `ashen_crater` and the contested convoy pass are opt-in risk zones: entering
 * starts a grace timer, then friendly fire is enabled for non-party/non-guild
 * targets. Outside a risk zone, players cannot damage each other at all
 * (friendly-fire block). Duels are consensual: a challenge grants a ground flag
 * and the loser drops to 1 HP (no death, no item loss).
 */

export type PvPZoneId = 'ashen_crater' | 'convoy_pass';

export interface PvPZoneDef {
  readonly id: PvPZoneId;
  readonly name: string;
  readonly radiusM: number;
  /** Grace window on entry before PvP turns on. */
  readonly graceMs: number;
}

export const PVP_ZONES: ReadonlyMap<PvPZoneId, PvPZoneDef> = new Map<PvPZoneId, PvPZoneDef>([
  ['ashen_crater', { id: 'ashen_crater', name: 'Aschekrater', radiusM: 300, graceMs: 5000 }],
  ['convoy_pass', { id: 'convoy_pass', name: 'Konvoi-Schlucht', radiusM: 120, graceMs: 3000 }],
]);

export function isValidPvpZone(value: unknown): value is PvPZoneId {
  return typeof value === 'string' && PVP_ZONES.has(value as PvPZoneId);
}

export function pvpZoneDef(id: PvPZoneId): PvPZoneDef {
  return PVP_ZONES.get(id)!;
}

export interface PvpZoneState {
  readonly zoneId: PvPZoneId;
  /** When the current grace window ends (server clock). */
  readonly graceEndsAtMs: number;
}

export function enterPvpZone(zoneId: PvPZoneId, nowMs: number): PvpZoneState {
  const def = pvpZoneDef(zoneId);
  return { zoneId, graceEndsAtMs: nowMs + def.graceMs };
}

export function pvpZoneActive(state: PvpZoneState | undefined, nowMs: number): boolean {
  if (!state) return false;
  return nowMs >= state.graceEndsAtMs;
}

export interface DuelOffer {
  readonly fromPlayerId: string;
  readonly toPlayerId: string;
  readonly challengeId: string;
  readonly accepted: boolean;
}

export const DUEL_LOSER_HP = 1;
export const DUEL_NO_ITEM_LOSS = true;

export function duelLoserHp(currentHp: number): number {
  void currentHp;
  return DUEL_LOSER_HP;
}

/** Friendly fire is allowed only inside an active risk zone and only outside party/guild. */
export function canDamagePlayer(opts: {
  pvpZoneActive: boolean;
  sameParty: boolean;
  sameGuild: boolean;
}): boolean {
  if (!opts.pvpZoneActive) return false;
  if (opts.sameParty) return false;
  if (opts.sameGuild) return false;
  return true;
}
