/**
 * Factions, reputation and the wanted/bounty loop (E6).
 *
 * Four factions with a reputation band each. `reputation` is the single
 * number (-3..3); the band is derived once here and both sides read the same
 * derivation. Arrest pays a bounty to the constable and shifts the target's
 * faction standing with the Shadow Veil (they profit from "criminals").
 */

export type FactionId = 'city_guard' | 'merchant_council' | 'pilgrim_circle' | 'shadow_veil';

export const FACTIONS: readonly FactionId[] = ['city_guard', 'merchant_council', 'pilgrim_circle', 'shadow_veil'];

export interface FactionDef {
  readonly id: FactionId;
  readonly name: string;
  readonly tag: string;
}

export const FACTION_DEFS: ReadonlyMap<FactionId, FactionDef> = new Map<FactionId, FactionDef>([
  ['city_guard', { id: 'city_guard', name: 'Büttel-Bund', tag: 'GUARD' }],
  ['merchant_council', { id: 'merchant_council', name: 'Händler-Konsortium', tag: 'MERCH' }],
  ['pilgrim_circle', { id: 'pilgrim_circle', name: 'Zirkel der Pilger', tag: 'PILGRIM' }],
  ['shadow_veil', { id: 'shadow_veil', name: 'Schattenbund', tag: 'SHADOW' }],
]);

export function isValidFaction(value: unknown): value is FactionId {
  return typeof value === 'string' && FACTION_DEFS.has(value as FactionId);
}

export function factionDef(factionId: FactionId): FactionDef {
  return FACTION_DEFS.get(factionId)!;
}

/** Reputation band: -3..3 mapped to the four tiers the brief names. */
export type RepRank = 'hated' | 'neutral' | 'friendly' | 'allied' | 'legend';

export function reputationRank(reputation: number): RepRank {
  if (reputation <= -2) return 'hated';
  if (reputation < 1) return 'neutral';
  if (reputation < 3) return 'friendly';
  if (reputation < 5) return 'allied';
  return 'legend';
}

export const MAX_FACTION_REPUTATION = 10;

/** The public standing — what the narrative and UI show. */
export const REPUTATION_PUBLIC_MIN = -MAX_FACTION_REPUTATION;

export interface FactionState {
  readonly factionId: FactionId;
  readonly reputation: number;
}

export const SEWER_ACCESS_FACTIONS: readonly FactionId[] = ['shadow_veil', 'pilgrim_circle'];

export function canEnterSewer(factionId: FactionId, reputation: number): boolean {
  if (factionId !== 'shadow_veil' && factionId !== 'pilgrim_circle') return false;
  return reputation >= 1;
}

/** Bounty paid to a constable on arrest; scales with the target's wanted level. */
export const ARREST_BOUNTY_BASE_GOLD = 100;
export const ARREST_BOUNTY_PER_WANTED_GOLD = 50;

export function arrestBounty(targetWantedLevel: number): number {
  const level = Math.max(0, Math.min(3, targetWantedLevel));
  return ARREST_BOUNTY_BASE_GOLD + ARREST_BOUNTY_PER_WANTED_GOLD * level;
}

/** Faction standing change when a constable arrests someone. */
export const BOUNTY_REPUTATION_DELTA: Record<FactionId, number> = {
  city_guard: 1,
  merchant_council: 0,
  pilgrim_circle: 0,
  shadow_veil: 1,
};

export function clampRep(value: number): number {
  return Math.max(-MAX_FACTION_REPUTATION, Math.min(MAX_FACTION_REPUTATION, value));
}

export function applyRepDelta(reputation: number, delta: number): number {
  return clampRep(reputation + delta);
}
