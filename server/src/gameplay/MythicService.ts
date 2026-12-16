/**
 * Mythic+ tiers 1..30 with rotating weekly affixes (E9).
 *
 * Deterministic scaling from the tier (no randomness in the formula), a weekly
 * affix rotation keyed by ISO week, and a leaderboard that sorts by clears then
 * tier then time. The affix names are the design set: blood_moon, volatile_corpses,
 * arcane_storm, bolstering.
 */

export type MythicTier = number; // 1..30
export type AffixId = 'blood_moon' | 'volatile_corpses' | 'arcane_storm' | 'bolstering';

export const MYTHIC_TIER_MIN = 1;
export const MYTHIC_TIER_MAX = 30;

export const AFFIXES: readonly AffixId[] = ['blood_moon', 'volatile_corpses', 'arcane_storm', 'bolstering'];

export interface AffixDef {
  readonly id: AffixId;
  readonly name: string;
  readonly description: string;
}

export const AFFIX_DEFS: Readonly<Record<AffixId, AffixDef>> = {
  blood_moon: { id: 'blood_moon', name: 'Blood Moon', description: 'Mobs enraged below 30% HP.' },
  volatile_corpses: { id: 'volatile_corpses', name: 'Volatile Corpses', description: 'Small exploding zones on death.' },
  arcane_storm: { id: 'arcane_storm', name: 'Arcane Storm', description: 'Periodic lightning telegraphs.' },
  bolstering: { id: 'bolstering', name: 'Bolstering', description: 'Allies gain temporary resilience near you.' },
};

export function isValidTier(tier: number): tier is MythicTier {
  return Number.isSafeInteger(tier) && tier >= MYTHIC_TIER_MIN && tier <= MYTHIC_TIER_MAX;
}

export function isValidAffix(value: unknown): value is AffixId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(AFFIX_DEFS, value);
}

export interface AffixRotation {
  readonly weekId: string;
  readonly affixes: readonly AffixId[];
}

/** Deterministic week id from a date (ISO year-week). No wall-clock in the formula. */
export function isoWeekId(date: Date): string {
  const target = new Date(date.valueOf());
  target.setUTCHours(0, 0, 0, 0);
  target.setUTCDate(target.getUTCDate() + 3 - ((target.getUTCDay() + 6) % 7));
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((target.valueOf() - yearStart.valueOf()) / 86400000 + 1) / 7);
  return `${target.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

/** Rotate the affix list deterministically from the week id (seeded by string hash). */
export function weeklyAffixes(date: Date, count: number): AffixRotation {
  const weekId = isoWeekId(date);
  const seed = hashString(weekId);
  const affixes: AffixId[] = [];
  const pool = [...AFFIXES];
  for (let i = 0; i < count && i < AFFIXES.length; i += 1) {
    if (pool.length === 0) break;
    const index = Math.abs(((seed + i * 7919) % AFFIXES.length)) % pool.length;
    affixes.push(pool.splice(index, 1)[0]!);
  }
  return { weekId, affixes };
}

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

/** Deterministic scaling: HP/damage scale per tier, capped for balance. */
export function mythicHpScale(tier: MythicTier): number {
  if (!isValidTier(tier)) return 1;
  return 1 + (tier - 1) * 0.15; // tier 30 -> 5.35x
}

export function mythicGoldRate(tier: MythicTier): number {
  if (!isValidTier(tier)) return 1;
  return 1 + (tier - 1) * 0.05;
}

export interface LeaderboardEntry {
  readonly playerId: string;
  readonly bestTier: number;
  readonly clears: number;
  readonly lastClearAt: number;
}

/** Sort by clears desc, bestTier desc, lastClearAt asc (older first for stable display). */
export function sortLeaderboard(entries: readonly LeaderboardEntry[]): LeaderboardEntry[] {
  return [...entries].sort((a, b) => {
    if (b.clears !== a.clears) return b.clears - a.clears;
    if (b.bestTier !== a.bestTier) return b.bestTier - a.bestTier;
    return a.lastClearAt - b.lastClearAt;
  });
}

export interface MythicRecord {
  readonly playerId: string;
  readonly bestTier: number;
  readonly clears: number;
  readonly lastClearAt: number;
}

export function recordRun(record: MythicRecord, playerId: string, tier: MythicTier, now: number): MythicRecord {
  if (!isValidTier(tier)) return record;
  return {
    playerId,
    bestTier: Math.max(record.bestTier, tier),
    clears: record.clears + 1,
    lastClearAt: now,
  };
}
