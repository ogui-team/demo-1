// Persistent dungeon leaderboards (G3-T2).
//
// One JSON record file under the server data root, written through the same
// record-store discipline as sessions/characters (atomic replace, validated
// decode, loud failures). Boards are bucketed by (dungeonId, partySize) and
// keep the ten fastest clears per bucket.

import { loadRecords, resolveRecordFile, saveRecords, type RecordFileCodec } from '../auth/record-store';
import type { DungeonRunRank, LeaderboardEntry } from '@shared/contracts';

export type { LeaderboardEntry };

const MAX_ENTRIES_PER_BOARD = 10;

function isValidEntry(value: unknown): value is LeaderboardEntry {
  if (!value || typeof value !== 'object') return false;
  const e = value as Record<string, unknown>;
  return typeof e.dungeonId === 'string' && e.dungeonId.length > 0
    && typeof e.clearTimeMs === 'number' && Number.isFinite(e.clearTimeMs) && e.clearTimeMs > 0
    && (e.rank === 'S' || e.rank === 'A' || e.rank === 'B' || e.rank === 'C')
    && typeof e.partySize === 'number' && e.partySize >= 1
    && typeof e.completedAtMs === 'number' && Number.isFinite(e.completedAtMs);
}

const codec: RecordFileCodec<LeaderboardEntry> = {
  onInvalid: () => {
    // Counted and reported by `loadRecords`.
  },
  parse: (raw) => (isValidEntry(raw) ? raw : null),
};

export class LeaderboardStore {
  private entries: LeaderboardEntry[] = [];
  private hydrated = false;

  constructor(private readonly file: string = resolveRecordFile('leaderboards.json')) {}

  private hydrate(): void {
    if (this.hydrated) return;
    this.hydrated = true;
    const loaded = loadRecords<LeaderboardEntry>(this.file, codec, 'leaderboards');
    this.entries = loaded.records;
  }

  private persist(): void {
    saveRecords(this.file, this.entries, 'leaderboards');
  }

  /** Previous best (ms) for this dungeon+party bucket, or null when unranked. */
  getBestMs(dungeonId: string, partySize: number): number | null {
    this.hydrate();
    let best: number | null = null;
    for (const e of this.entries) {
      if (e.dungeonId === dungeonId && e.partySize === partySize) {
        best = best === null ? e.clearTimeMs : Math.min(best, e.clearTimeMs);
      }
    }
    return best;
  }

  /**
   * Record a clear. Returns whether it set the bucket record and the
   * previous best it displaced (null when the board was empty).
   */
  recordClear(entry: LeaderboardEntry): { isServerRecord: boolean; previousBestMs: number | null } {
    this.hydrate();
    const previousBestMs = this.getBestMs(entry.dungeonId, entry.partySize);
    const isRecord = previousBestMs === null || entry.clearTimeMs < previousBestMs;

    const bucket = this.entries.filter(
      (e) => e.dungeonId === entry.dungeonId && e.partySize === entry.partySize,
    );
    const others = this.entries.filter(
      (e) => !(e.dungeonId === entry.dungeonId && e.partySize === entry.partySize),
    );
    const nextBucket = [...bucket, entry]
      .sort((a, b) => a.clearTimeMs - b.clearTimeMs)
      .slice(0, MAX_ENTRIES_PER_BOARD);
    this.entries = [...others, ...nextBucket];
    this.persist();
    return { isServerRecord: isRecord, previousBestMs };
  }
}

/** The server's one leaderboard store (lazy: no IO at import time). */
let sharedStore: LeaderboardStore | null = null;
export function getLeaderboardStore(): LeaderboardStore {
  sharedStore ??= new LeaderboardStore();
  return sharedStore;
}

/** Rank type re-export for call-site convenience. */
export type { DungeonRunRank };
