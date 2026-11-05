/**
 * 2-systems/minigames/MinigameHighScoreStore.ts
 *
 * Persisted high scores for the 52 minigames, keyed by game id.
 *
 * One JSON object under a single localStorage key, shaped as
 * `{ [gameId]: score }`. Every write rewrites the whole object — scores are
 * small (a few dozen games, integers), so this is cheap and keeps a single
 * source of truth rather than one key per game.
 *
 * Layer: 2-systems. Reads/writes window.localStorage directly — the harness
 * already touches window for input binding, so this adds no new surface.
 * Nothing in 3-network or 4-runtime is imported, so both the harness and the
 * menu UI can import it without layering violations.
 */

const STORAGE_KEY = 'minigame_highscores_v1';

/** One toplist row. */
export interface MinigameHighScoreRow {
  readonly id: string;
  readonly score: number;
}

/**
 * High-score store for minigames. Safe to construct multiple instances — they
 * all read/write the same storage key, and reads always hit disk.
 */
export class MinigameHighScoreStore {
  private readonly storage: Storage | null;

  constructor(storage: Storage | null = typeof window !== 'undefined' ? window.localStorage : null) {
    this.storage = storage;
  }

  /** Best score ever recorded for `gameId`, or 0 when none exists. */
  getHighScore(gameId: string): number {
    const raw = this._read();
    const score = raw[gameId];
    return typeof score === 'number' && Number.isFinite(score) ? score : 0;
  }

  /**
   * Record a score for `gameId`. Returns `true` when it beats the previous
   * best (a new high score), `false` otherwise. Scores at or below the
   * existing best are ignored.
   */
  setHighScore(gameId: string, score: number): boolean {
    if (!Number.isFinite(score) || score < 0) return false;
    const raw = this._read();
    const current = raw[gameId];
    if (typeof current === 'number' && score <= current) return false;
    const next = { ...raw, [gameId]: score };
    this._write(next);
    return true;
  }

  /** Every game that has a recorded high score, best first. */
  getToplist(): MinigameHighScoreRow[] {
    const raw = this._read();
    return Object.entries(raw)
      .filter(([, score]) => typeof score === 'number' && Number.isFinite(score))
      .map(([id, score]) => ({ id, score: score as number }))
      .sort((a, b) => b.score - a.score);
  }

  /** Clear every recorded high score. Mostly for tests. */
  clear(): void {
    if (!this.storage) return;
    this.storage.removeItem(STORAGE_KEY);
  }

  // ---- internals ----

  private _read(): Record<string, number> {
    if (!this.storage) return {};
    try {
      const raw = this.storage.getItem(STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, number>;
      }
    } catch {
      // Corrupt storage — treat as empty rather than failing the session.
    }
    return {};
  }

  private _write(value: Record<string, number>): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(STORAGE_KEY, JSON.stringify(value));
    } catch {
      // Quota exceeded or private mode — silently drop the write.
    }
  }
}
