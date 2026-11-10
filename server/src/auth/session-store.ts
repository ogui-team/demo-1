import { randomUUID } from 'node:crypto';
import type { SessionRepository } from './repositories/SessionRepository';
import { loadRecords, resolveRecordFile, saveRecords, type RecordFileCodec } from './record-store';
import type { IdentitySnapshot } from './types';

export interface SessionRecord {
  sessionId: string;
  userId: string;
  permissions: string[];
  provider: IdentitySnapshot['provider'];
  isGuest: boolean;
  createdAt: number;
  expiresAt: number;
}

export class InMemorySessionStore implements SessionRepository {
  protected readonly sessions = new Map<string, SessionRecord>();
  /**
   * Session ids that have already been used to rotate a token.
   *
   * Refresh-token reuse detection: once a session has been presented to mint a
   * new access token, it is consumed. Presenting it again — whether by the
   * legitimate client after rotation, or by an attacker who captured the cookie
   * — is rejected. This is what stops a stolen session cookie from being
   * replayed indefinitely to keep minting tokens.
   */
  protected readonly consumedSessionIds = new Set<string>();

  create(input: {
    userId: string;
    permissions: string[];
    provider: IdentitySnapshot['provider'];
    isGuest: boolean;
    ttlMs: number;
  }): SessionRecord {
    const now = Date.now();
    const sessionId = `sess_${randomUUID().replace(/-/g, '')}`;
    const record: SessionRecord = {
      sessionId,
      userId: input.userId,
      permissions: [...input.permissions],
      provider: input.provider,
      isGuest: input.isGuest,
      createdAt: now,
      expiresAt: now + Math.max(60_000, input.ttlMs),
    };
    this.sessions.set(sessionId, record);
    return record;
  }

  findById(sessionId: string): SessionRecord | null {
    const record = this.sessions.get(sessionId);
    if (!record) {
      return null;
    }
    if (record.expiresAt <= Date.now()) {
      this.sessions.delete(sessionId);
      return null;
    }
    return record;
  }

  get(sessionId: string): SessionRecord | null {
    return this.findById(sessionId);
  }

  save(entity: SessionRecord): SessionRecord {
    this.sessions.set(entity.sessionId, entity);
    return entity;
  }

  delete(sessionId: string): void {
    this.sessions.delete(sessionId);
    this.consumedSessionIds.delete(sessionId);
  }

  isConsumed(sessionId: string): boolean {
    return this.consumedSessionIds.has(sessionId);
  }

  consume(sessionId: string): void {
    this.consumedSessionIds.add(sessionId);
  }

  refresh(sessionId: string, ttlMs: number): SessionRecord | null {
    const record = this.get(sessionId);
    if (!record) {
      return null;
    }
    if (this.consumedSessionIds.has(sessionId)) {
      return null;
    }
    this.consumedSessionIds.add(sessionId);
    const updated: SessionRecord = {
      ...record,
      expiresAt: Date.now() + Math.max(60_000, ttlMs),
    };
    return this.save(updated);
  }

  /** Every session, for persistence. */
  protected allRecords(): SessionRecord[] {
    return [...this.sessions.values()];
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// THE SESSION THAT WAS ONLY GOOD UNTIL THE NEXT DEPLOY
// ─────────────────────────────────────────────────────────────────────────────
//
// This store held sessions in a `Map` with a 7-day TTL and no disk behind it. The TTL said
// "seven days"; the real lifetime was "until the process restarted".
//
// That matters more than it looks, because the session cookie is the RECOVERY PATH for an
// expired token. The client keeps its JWT in `localStorage` and re-sends it on every
// WebSocket handshake; the cookie is a 7-day credential that `resolveAuthFromRequest`
// prefers. When the JWT runs out — and with `GAME_API_JWT_TTL_SECONDS` defaulting to 900,
// that is fifteen minutes — the cookie is the only thing that can get the player back in.
//
// So the two stores failing together is the shape that hurts: a restart on a long-running
// server killed every session, and a player whose token had also expired had nothing left.
// They were not a guest, so the guest fallback did not apply, and `AUTH_INVALID` closed the
// socket. Recovery was a full OAuth round trip that many browsers will not even have a session
// cookie for any more.
//
// Persisted the same way as the identities, for the same reasons, and through the same
// `DataPaths` guard.
//
// WHAT IS DELIBERATELY NOT PERSISTED
// ----------------------------------
// Nothing is filtered on write. An expired session is a few hundred bytes and `findById`
// already refuses to return one, so pruning at save time would trade a real correctness
// property — "the file contains every session this process knows about" — for disk space the
// process will reclaim on its own. It is pruned on the next `save`, which happens on the next
// refresh, create or delete.

const SESSION_FILE = 'auth-sessions.json';

const sessionCodec: RecordFileCodec<SessionRecord> = {
  onInvalid: () => {
    // Counted and reported by `loadRecords`.
  },
  parse: (raw): SessionRecord | null => {
    if (typeof raw !== 'object' || raw === null) return null;
    const value = raw as Record<string, unknown>;
    if (typeof value.sessionId !== 'string' || value.sessionId.length === 0) return null;
    if (typeof value.userId !== 'string' || value.userId.length === 0) return null;
    if (!Array.isArray(value.permissions) || value.permissions.some((p) => typeof p !== 'string')) return null;
    if (value.provider !== 'guest' && value.provider !== 'google' && value.provider !== 'discord') return null;
    if (typeof value.isGuest !== 'boolean') return null;
    const createdAt = value.createdAt;
    const expiresAt = value.expiresAt;
    if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return null;
    if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return null;
    return {
      sessionId: value.sessionId,
      userId: value.userId,
      permissions: value.permissions.filter((p): p is string => typeof p === 'string'),
      provider: value.provider,
      isGuest: value.isGuest,
      createdAt,
      expiresAt,
    };
  },
};

/** A session store whose lifetime is its TTL rather than the process uptime. */
export class FileSessionStore extends InMemorySessionStore {
  private hydrated = false;

  constructor(private readonly file: string = resolveRecordFile(SESSION_FILE)) {
    super();
  }

  private ensureHydrated(): void {
    if (this.hydrated) return;
    this.hydrated = true;

    const { records } = loadRecords(this.file, sessionCodec, 'SessionStore');
    const now = Date.now();
    let live = 0;
    for (const record of records) {
      // Expired sessions are dropped HERE rather than loaded and then refused on every
      // lookup. The difference is that an expired record in the map would be silently deleted
      // by `findById` and the file rewritten without it, which turns a clock-dependent load
      // into a clock-dependent WRITE — and a test asserting "a save happened" would depend on
      // what time it was.
      if (record.expiresAt <= now) continue;
      super.save(record);
      live += 1;
    }
    if (live > 0) {
      console.log(`[SessionStore] Restored ${live} live session(s) from ${this.file}`);
    }
  }

  private persist(): void {
    saveRecords(this.file, this.allRecords(), 'SessionStore');
  }

  override create(input: {
    userId: string;
    permissions: string[];
    provider: IdentitySnapshot['provider'];
    isGuest: boolean;
    ttlMs: number;
  }): SessionRecord {
    this.ensureHydrated();
    const record = super.create(input);
    this.persist();
    return record;
  }

  override get(sessionId: string): SessionRecord | null {
    this.ensureHydrated();
    return super.get(sessionId);
  }

  override findById(sessionId: string): SessionRecord | null {
    this.ensureHydrated();
    return super.findById(sessionId);
  }

  override save(entity: SessionRecord): SessionRecord {
    this.ensureHydrated();
    const saved = super.save(entity);
    this.persist();
    return saved;
  }

  override delete(sessionId: string): void {
    this.ensureHydrated();
    super.delete(sessionId);
    this.persist();
  }

  override refresh(sessionId: string, ttlMs: number): SessionRecord | null {
    this.ensureHydrated();
    const refreshed = super.refresh(sessionId, ttlMs);
    // A failed refresh means the session was unknown or already expired, and `findById` has
    // just deleted it from the map. That is a change worth writing down, otherwise the file
    // keeps offering a session this process has decided does not exist.
    this.persist();
    return refreshed;
  }

  resetHydrationForTests(): void {
    this.hydrated = false;
  }
}

export const sessionStore = new FileSessionStore();
