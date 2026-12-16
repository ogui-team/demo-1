/**
 * Deterministic economy simulator (E16).
 *
 * Pure functions over seeded RNG so the sim is reproducible. The CLI
 * (`scripts/sim-economy.mjs`) and tests run the same numbers. Reports gold/hour,
 * rarity mix and an inflation warning when gold creation per hour exceeds the
 * configured sink ceiling (Anhang F).
 */

export const DROP_WEIGHTS = { common: 0.58, magic: 0.27, rare: 0.11, set: 0.03, unique: 0.01 } as const;
export type Rarity = keyof typeof DROP_WEIGHTS;

export const RARITY_GOLD: Record<Rarity, number> = {
  common: 8, magic: 45, rare: 180, set: 900, unique: 3200,
};

export const ECONOMY_SINKS_PER_HOUR = {
  respecCostGold: 150,
  guildCreateGold: 1000,
  plotRentWeeklyGold: 500,
  rerollAffixBaseGold: 120,
};

export const DEFAULT_SINK_CEILING_GOLD_PER_HOUR =
  ECONOMY_SINKS_PER_HOUR.respecCostGold
  + ECONOMY_SINKS_PER_HOUR.guildCreateGold
  + ECONOMY_SINKS_PER_HOUR.rerollAffixBaseGold
  + Math.round((ECONOMY_SINKS_PER_HOUR.plotRentWeeklyGold * 7) / 24);

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SimConfig {
  readonly kills: number;
  readonly runs: number;
  readonly dropRateScale?: number;
  readonly goldRateScale?: number;
  readonly seed?: number;
  readonly sinkCeilingPerHour?: number;
}

export interface SimResult {
  readonly goldCreated: number;
  readonly goldSunk: number;
  readonly goldPerHour: number;
  readonly killsPerHour: number;
  readonly rarityCounts: Record<Rarity, number>;
  readonly withinSinkCeiling: boolean;
  readonly durationMs: number;
}

const RARITY_ORDER: Rarity[] = ['common', 'magic', 'rare', 'set', 'unique'];

function pickRarity(rand: () => number): Rarity {
  const roll = rand();
  let acc = 0;
  for (const r of RARITY_ORDER) {
    acc += DROP_WEIGHTS[r];
    if (roll <= acc) return r;
  }
  return 'common';
}

/**
 * Runs the deterministic economy sim: `kills` mob kills plus `runs` quest/dungeon
 * runs, using the shared drop weights and gold values. Pure and seeded.
 */
export function runEconomySim(cfg: SimConfig): SimResult {
  const t0 = performance.now();
  const rand = mulberry32(cfg.seed ?? 1337);
  const dropScale = cfg.dropRateScale ?? 1.0;
  const goldScale = cfg.goldRateScale ?? 1.0;
  const rarityCounts: Record<Rarity, number> = { common: 0, magic: 0, rare: 0, set: 0, unique: 0 };

  // Kills: each kill drops one item with the weighted rarity; gold value = RARITY_GOLD[r].
  for (let i = 0; i < cfg.kills; i += 1) {
    const r = pickRarity(rand);
    rarityCounts[r] += 1;
  }
  const goldFromKills = RARITY_ORDER.reduce((sum, r) => sum + rarityCounts[r] * RARITY_GOLD[r], 0) * goldScale;

  // Runs: a fixed pool per run (a dungeon run yields a set piece + some gold).
  const runsGold = cfg.runs * 120 * goldScale;

  const goldCreated = (goldFromKills + runsGold) * dropScale;
  const goldSunk = 0; // the simulator is a creation probe; sinks are modeled separately
  const minutes = 60; // one hour of play
  const goldPerHour = goldCreated * (3600 / (minutes * 60));
  const killsPerHour = (cfg.kills + cfg.runs * 3) * (3600 / (minutes * 60));

  const ceiling = cfg.sinkCeilingPerHour ?? DEFAULT_SINK_CEILING_GOLD_PER_HOUR;
  const withinSinkCeiling = goldPerHour <= ceiling;

  return {
    goldCreated,
    goldSunk,
    goldPerHour,
    killsPerHour,
    rarityCounts,
    withinSinkCeiling,
    durationMs: performance.now() - t0,
  };
}
