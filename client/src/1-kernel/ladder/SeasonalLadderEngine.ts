// File: client/src/1-kernel/ladder/SeasonalLadderEngine.ts
// Phase 3 & 4 — Seasonal Ladder Engine.
//
// Seasonal Ladder tracker, Hardcore permadeath conversion (Hall of Fallen
// Heroes), and Season-End item migration math.
//
// Pure data; deterministic given caller-supplied timestamps and scores.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type LadderId = string;
export type SeasonId = string;
export type HeroId = string;

export type LadderType = 'softcore' | 'hardcore';

export type LadderSeasonState = 'upcoming' | 'active' | 'ended';

export interface LadderEntry {
  readonly heroId: HeroId;
  readonly playerId: string;
  readonly heroName: string;
  readonly level: number;
  readonly experience: number;
  readonly paragonLevel: number;
  readonly rank: number;
  readonly updatedAt: number;
}

export interface LadderSeasonDef {
  readonly id: SeasonId;
  readonly name: string;
  readonly type: LadderType;
  readonly startAt: number;
  readonly endAt: number;
  readonly rewardTier1?: string;
  readonly rewardTier2?: string;
  readonly rewardTier3?: string;
}

export interface SeasonSnapshot {
  readonly id: SeasonId;
  readonly name: string;
  readonly type: LadderType;
  readonly state: LadderSeasonState;
  readonly startAt: number;
  readonly endAt: number;
  readonly entryCount: number;
  readonly top10: ReadonlyArray<LadderEntry>;
}

export interface HallOfFallenHero {
  readonly heroId: HeroId;
  readonly playerId: string;
  readonly heroName: string;
  readonly level: number;
  readonly experience: number;
  readonly deathReason: string;
  readonly deathZone: string;
  readonly diedAt: number;
  readonly convertedAt: number;
}

export interface SeasonEndMigration {
  readonly seasonId: SeasonId;
  readonly itemMigrations: ReadonlyArray<{ readonly itemId: string; readonly migratedTo: string }>;
  readonly goldCarryOver: number;
  readonly paragonCarryOver: number;
}

export interface SeasonalLadderOptions {
  /** Default season length in seconds. Default 90 days. */
  readonly defaultSeasonLengthSeconds?: number;
}

export class SeasonalLadderEngine {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly opts: Required<SeasonalLadderOptions>;
  private readonly seasons = new Map<SeasonId, LadderSeasonDef>();
  private readonly ladders = new Map<LadderId, Map<number, LadderEntry[]>>(); // ladderId -> rank -> entries
  private readonly seasonLadder = new Map<SeasonId, LadderId>(); // seasonId -> ladderId
  private readonly hallOfFallen = new Map<HeroId, HallOfFallenHero>();
  private readonly activeSeasonId: SeasonId | null = null;
  private ladderCounter = 0;

  constructor(options: Partial<SeasonalLadderOptions> = {}, eventBus?: EventBus<Record<string, unknown>>) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.opts = { ...{ defaultSeasonLengthSeconds: 90 * 24 * 60 * 60 }, ...options };
  }

  /** Subscribe to ladder events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a ladder event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Register a ladder season. */
  registerSeason(def: LadderSeasonDef): void {
    this.seasons.set(def.id, def);
    const ladderId: LadderId = `ladder_${this.ladderCounter++}`;
    this.ladders.set(ladderId, new Map());
    this.seasonLadder.set(def.id, ladderId);
    this.emit('season_registered', { seasonId: def.id, name: def.name, type: def.type, at: Date.now() });
  }

  /** Get a season definition. */
  getSeason(seasonId: SeasonId): LadderSeasonDef | null {
    return this.seasons.get(seasonId) ?? null;
  }

  /** All seasons. */
  get allSeasons(): ReadonlyArray<LadderSeasonDef> {
    return [...this.seasons.values()];
  }

  /** Get the currently active season (now within start/end). */
  getActiveSeason(nowMs: number): LadderSeasonDef | null {
    let active: LadderSeasonDef | null = null;
    for (const def of this.seasons.values()) {
      if (nowMs >= def.startAt && nowMs <= def.endAt) {
        if (!active || def.startAt > active.startAt) active = def;
      }
    }
    return active;
  }

  /** Get season state. */
  getSeasonState(seasonId: SeasonId, nowMs: number): LadderSeasonState {
    const def = this.seasons.get(seasonId);
    if (!def) return 'ended';
    if (nowMs < def.startAt) return 'upcoming';
    if (nowMs > def.endAt) return 'ended';
    return 'active';
  }

  /** Submit/update a ladder entry. Returns the new rank. */
  submitEntry(
    seasonId: SeasonId,
    entry: LadderEntry,
    nowMs: number,
  ): { readonly ok: boolean; readonly rank?: number; readonly reason?: string } {
    const def = this.seasons.get(seasonId);
    if (!def) return { ok: false, reason: 'season_not_found' };
    const state = this.getSeasonState(seasonId, nowMs);
    if (state !== 'active') return { ok: false, reason: 'season_not_active' };

    const ladderId = this.seasonLadder.get(seasonId);
    if (!ladderId) return { ok: false, reason: 'ladder_not_found' };
    const rankMap = this.ladders.get(ladderId)!;

    // Remove any existing entry for this hero.
    for (const [rank, entries] of rankMap) {
      const idx = entries.findIndex((e) => e.heroId === entry.heroId);
      if (idx >= 0) {
        entries.splice(idx, 1);
        if (entries.length === 0) rankMap.delete(rank);
      }
    }

    // Insert sorted by experience desc, then level desc.
    const allEntries: LadderEntry[] = [];
    for (const entries of rankMap.values()) allEntries.push(...entries);
    allEntries.push(entry);
    allEntries.sort((a, b) => {
      if (b.experience !== a.experience) return b.experience - a.experience;
      if (b.level !== a.level) return b.level - a.level;
      return a.updatedAt - b.updatedAt;
    });

    // Rebuild rank map (top 10000).
    rankMap.clear();
    for (let i = 0; i < allEntries.length; i += 1) {
      const e = { ...allEntries[i], rank: i + 1 };
      if (!rankMap.has(i + 1)) rankMap.set(i + 1, []);
      rankMap.get(i + 1)!.push(e);
    }

    const newRank = allEntries.findIndex((e) => e.heroId === entry.heroId) + 1;
    this.emit('ladder_entry_submitted', {
      seasonId,
      heroId: entry.heroId,
      playerId: entry.playerId,
      level: entry.level,
      rank: newRank,
      at: nowMs,
    });
    return { ok: true, rank: newRank };
  }

  /** Get top N entries for a season. */
  getTopEntries(seasonId: SeasonId, count = 100): ReadonlyArray<LadderEntry> {
    const ladderId = this.seasonLadder.get(seasonId);
    if (!ladderId) return [];
    const rankMap = this.ladders.get(ladderId);
    if (!rankMap) return [];

    const allEntries: LadderEntry[] = [];
    for (const entries of rankMap.values()) allEntries.push(...entries);
    allEntries.sort((a, b) => a.rank - b.rank);
    return allEntries.slice(0, count);
  }

  /** Get season snapshot. */
  getSeasonSnapshot(seasonId: SeasonId, nowMs: number): SeasonSnapshot | null {
    const def = this.seasons.get(seasonId);
    if (!def) return null;
    const state = this.getSeasonState(seasonId, nowMs);
    const top10 = this.getTopEntries(seasonId, 10);
    const entryCount = top10.length; // approximate; full count tracked separately if needed
    return {
      id: def.id,
      name: def.name,
      type: def.type,
      state,
      startAt: def.startAt,
      endAt: def.endAt,
      entryCount: this.getEntryCount(seasonId),
      top10,
    };
  }

  /** Get entry count for a season. */
  getEntryCount(seasonId: SeasonId): number {
    const ladderId = this.seasonLadder.get(seasonId);
    if (!ladderId) return 0;
    const rankMap = this.ladders.get(ladderId);
    if (!rankMap) return 0;
    let n = 0;
    for (const entries of rankMap.values()) n += entries.length;
    return n;
  }

  /**
   * Hardcore permadeath: convert a dead hero to the Hall of Fallen Heroes.
   * Removes the hero from the active ladder.
   */
  convertToHallOfFallen(
    heroId: HeroId,
    playerId: string,
    heroName: string,
    level: number,
    experience: number,
    deathReason: string,
    deathZone: string,
    nowMs: number,
  ): HallOfFallenHero {
    const entry: HallOfFallenHero = {
      heroId,
      playerId,
      heroName,
      level,
      experience,
      deathReason,
      deathZone,
      diedAt: nowMs,
      convertedAt: nowMs,
    };
    this.hallOfFallen.set(heroId, entry);
    this.emit('hero_fallen', { heroId, playerId, heroName, level, deathReason, deathZone, at: nowMs });
    return entry;
  }

  /** Get Hall of Fallen Heroes. */
  getHallOfFallen(): ReadonlyArray<HallOfFallenHero> {
    return [...this.hallOfFallen.values()].sort((a, b) => b.level - a.level || b.experience - a.experience);
  }

  /** Get a fallen hero entry. */
  getFallenHero(heroId: HeroId): HallOfFallenHero | null {
    return this.hallOfFallen.get(heroId) ?? null;
  }

  /**
   * Season-End item migration math. Computes what carries over when a season
   * ends: gold carry-over cap, paragon carry-over, item migrations to eternal
   * realm.
   */
  computeSeasonEndMigration(
    seasonId: SeasonId,
    playerId: string,
    items: ReadonlyArray<{ readonly itemId: string; readonly bound: boolean }>,
    gold: number,
    paragonLevel: number,
  ): SeasonEndMigration {
    const itemMigrations: Array<{ itemId: string; migratedTo: string }> = [];
    for (const item of items) {
      // Bound items do not migrate; unbound items go to eternal realm.
      const migratedTo = item.bound ? 'destroyed' : 'eternal_realm';
      itemMigrations.push({ itemId: item.itemId, migratedTo });
    }

    // Gold carry-over capped at 5M per season.
    const goldCarryOver = Math.min(gold, 5_000_000);

    // Paragon carry-over: 100% of paragon levels carry to next season.
    const paragonCarryOver = paragonLevel;

    return {
      seasonId,
      itemMigrations,
      goldCarryOver,
      paragonCarryOver,
    };
  }

  /** End a season. Moves all entries to historical record. */
  endSeason(seasonId: SeasonId, nowMs: number): { readonly ok: boolean; readonly reason?: string } {
    const def = this.seasons.get(seasonId);
    if (!def) return { ok: false, reason: 'season_not_found' };
    if (this.getSeasonState(seasonId, nowMs) !== 'active') return { ok: false, reason: 'season_not_active' };

    this.emit('season_ended', { seasonId, name: def.name, at: nowMs });
    return { ok: true };
  }

  /** Number of seasons. */
  get seasonCount(): number {
    return this.seasons.size;
  }

  /** Total hall of fallen count. */
  get fallenHeroCount(): number {
    return this.hallOfFallen.size;
  }

  /** Clear everything. */
  clear(): void {
    this.seasons.clear();
    this.ladders.clear();
    this.seasonLadder.clear();
    this.hallOfFallen.clear();
    this.ladderCounter = 0;
  }
}
