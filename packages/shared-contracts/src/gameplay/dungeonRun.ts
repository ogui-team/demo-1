/**
 * DUNGEON RUNS — seeded variation, risk modifiers, and clear ranks.
 *
 * One vocabulary shared by server and client: what a run's modifier is,
 * which spawn candidates a seed activates, and how a clear time ranks.
 * The selection is a pure function of (candidates, seed) so two runs with
 * the same seed activate the same subset on any machine.
 */

/** Run modifier. NORMAL is the standard entry; the other two are risk modes. */
export type DungeonRunModifier = 'NORMAL' | 'CURSED_STORM' | 'ELITE_SURGE';

/** Gold/loot multiplier for risk runs (server-validated at grant time). */
export const RISK_MODE_GOLD_MULTIPLIER = 1.75;

/** Modifier for a run: risk entries pick by seed parity, normal entries never. */
export function dungeonRunModifierFor(riskMode: boolean, runSeed: number): DungeonRunModifier {
  if (!riskMode) return 'NORMAL';
  return (runSeed >>> 0) % 2 === 0 ? 'CURSED_STORM' : 'ELITE_SURGE';
}

/** Marker tags a dungeon pack spawn can carry (EditorDocument / pack data). */
export const SPAWN_CANDIDATE_TAGS = [
  'spawn_candidate_mob',
  'spawn_candidate_elite',
  'spawn_candidate_chest',
  'spawn_candidate_shrine',
] as const;

export type SpawnCandidateTag = (typeof SPAWN_CANDIDATE_TAGS)[number];

/** Small fast seeded PRNG (mulberry32) — deterministic across machines. */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministically select a subset of candidate indices for a run.
 * Partial Fisher–Yates over an index array with the run seed: same seed,
 * same subset, every machine. `keepFraction` of candidates survive
 * (minimum 1 when candidates exist).
 */
export function selectSeededSpawnSubset(
  candidateCount: number,
  runSeed: number,
  keepFraction: number,
): number[] {
  if (candidateCount <= 0) return [];
  const keep = Math.max(1, Math.min(candidateCount, Math.ceil(candidateCount * keepFraction)));
  const indices = Array.from({ length: candidateCount }, (_, i) => i);
  const rng = createSeededRng(runSeed);
  for (let i = 0; i < keep; i++) {
    const j = i + Math.floor(rng() * (candidateCount - i));
    const tmp = indices[i]!;
    indices[i] = indices[j]!;
    indices[j] = tmp;
  }
  return indices.slice(0, keep).sort((a, b) => a - b);
}

/** Clear-time ranks. S is the aspirational band, C the finish-anyway band. */
export type DungeonRunRank = 'S' | 'A' | 'B' | 'C';

/** Par clear times (ms) per dungeon; unknown dungeons use the default. */
export const DUNGEON_PAR_CLEAR_MS: Readonly<Record<string, number>> = {
  sunwell_catacombs: 480_000,
  windmill_crypt: 420_000,
  forest_arena: 300_000,
};

export const DEFAULT_DUNGEON_PAR_CLEAR_MS = 600_000;

export function dungeonParClearMs(dungeonId: string): number {
  return DUNGEON_PAR_CLEAR_MS[dungeonId] ?? DEFAULT_DUNGEON_PAR_CLEAR_MS;
}

/** One persisted leaderboard row (server data store). */
export interface LeaderboardEntry {
  dungeonId: string;
  clearTimeMs: number;
  rank: DungeonRunRank;
  partySize: number;
  modifier: DungeonRunModifier;
  completedAtMs: number;
}

export function rankForClearTime(clearTimeMs: number, dungeonId: string): DungeonRunRank {
  const par = dungeonParClearMs(dungeonId);
  if (clearTimeMs <= par * 0.5) return 'S';
  if (clearTimeMs <= par * 0.8) return 'A';
  if (clearTimeMs <= par) return 'B';
  return 'C';
}
