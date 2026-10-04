import { randomUUID } from 'node:crypto';
import type { UserIdentityRepository } from './repositories/UserIdentityRepository';
import { loadRecords, resolveRecordFile, saveRecords, type RecordFileCodec } from './record-store';
import type { AuthProvider } from './types';

export interface UserIdentityRecord {
  userId: string;
  provider: Exclude<AuthProvider, 'guest'>;
  providerUserId: string;
  email: string;
  displayName?: string;
  permissions: string[];
  createdAt: number;
  updatedAt: number;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function normalizeProviderUserId(value: string): string {
  return value.trim();
}

function buildProviderKey(provider: Exclude<AuthProvider, 'guest'>, providerUserId: string): string {
  return `${provider}:${providerUserId}`;
}

export class InMemoryUserIdentityStore implements UserIdentityRepository {
  protected readonly byProvider = new Map<string, UserIdentityRecord>();
  protected readonly byUserId = new Map<string, UserIdentityRecord[]>();

  findById(userId: string): UserIdentityRecord | null {
    return (this.byUserId.get(userId) ?? [])[0] ?? null;
  }

  save(entity: UserIdentityRecord): UserIdentityRecord {
    const key = buildProviderKey(entity.provider, normalizeProviderUserId(entity.providerUserId));
    this.byProvider.set(key, entity);

    const bucket = this.byUserId.get(entity.userId) ?? [];
    const index = bucket.findIndex((entry) => entry.provider === entity.provider && entry.providerUserId === entity.providerUserId);
    if (index >= 0) {
      bucket[index] = entity;
    } else {
      bucket.push(entity);
    }
    this.byUserId.set(entity.userId, bucket);
    return entity;
  }

  delete(userId: string): void {
    const bucket = this.byUserId.get(userId) ?? [];
    for (const record of bucket) {
      const key = buildProviderKey(record.provider, normalizeProviderUserId(record.providerUserId));
      this.byProvider.delete(key);
    }
    this.byUserId.delete(userId);
  }

  findByProviderIdentity(provider: Exclude<AuthProvider, 'guest'>, providerUserId: string): UserIdentityRecord | null {
    const key = buildProviderKey(provider, normalizeProviderUserId(providerUserId));
    return this.byProvider.get(key) ?? null;
  }

  upsertFromOAuth(input: {
    provider: Exclude<AuthProvider, 'guest'>;
    providerUserId: string;
    email: string;
    displayName?: string;
  }): { record: UserIdentityRecord; created: boolean } {
    const providerUserId = normalizeProviderUserId(input.providerUserId);
    const email = normalizeEmail(input.email);
    const key = buildProviderKey(input.provider, providerUserId);
    const now = Date.now();

    const existing = this.byProvider.get(key);
    if (existing) {
      const updated: UserIdentityRecord = {
        ...existing,
        email,
        displayName: input.displayName?.trim() || existing.displayName,
        updatedAt: now,
      };
      this.save(updated);
      return { record: updated, created: false };
    }

    const userIdPrefix = process.env.AUTH_USER_ID_PREFIX ?? 'usr';
    const userId = `${userIdPrefix}_${randomUUID().replace(/-/g, '').slice(0, 18)}`;
    // Only ever 'play' on self sign-up. Admin is a deployment grant made in
    // ADMIN_API_TOKEN, not something a provider can assert, so a compromised
    // or misconfigured OAuth identity can never widen its own permissions.
    const permissions = ['play'];

    const createdRecord: UserIdentityRecord = {
      userId,
      provider: input.provider,
      providerUserId,
      email,
      displayName: input.displayName?.trim() || undefined,
      permissions,
      createdAt: now,
      updatedAt: now,
    };

    this.save(createdRecord);
    return { record: createdRecord, created: true };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// THE RESTART THAT ERASED EVERYONE
// ─────────────────────────────────────────────────────────────────────────────
//
// `usr_…` ids were minted by `upsertFromOAuth` into a `Map` and went nowhere. On the next
// process start the map was empty, so the next sign-in for the same Google account took the
// `existing === undefined` branch and minted a NEW `usr_…`.
//
// The player id IS the `usr_` id (`resolvePlayerIdForConnection` returns it), the player id
// IS the inventory filename (`InventoryManager.inventoryPath`), and it is also the scoreboard
// row. So a single server restart silently did this:
//
//   1. player signs in as google-user-42          → usr_AAA…, inventory usr_AAA….json
//   2. deploy / crash / restart
//   3. player signs in as the same google-user-42 → usr_BBB…, inventory usr_BBB….json
//   4. every item is gone, and usr_AAA….json is still on disk, orphaned
//
// Nothing errored. `created: true` was returned for a returning user, which is the correct
// answer to the question that was asked of an empty map. The build succeeded, the server
// started, and everyone came back to a new character with an empty bag.
//
// This is the SAME failure class as the `dist/` deletion, from the other end: the data was
// written correctly, somewhere the server then forgot. `DataPaths` fixed "written somewhere
// that gets deleted"; this fixes "written correctly and not read back".
//
// THE FIX IS A FILE, AND IT MUST NOT BE `__dirname`
// -------------------------------------------------
// `resolveRecordFile` routes through `DataPaths`, which resolves the same path in the source
// and compiled layouts and throws if the result is inside `dist/` — the same guard the
// inventory path has. A `path.resolve(__dirname, '../../data/identities.json')` here would
// reintroduce the inventory-deleting bug with a different filename, and it would do it in the
// one file whose loss is invisible.

const IDENTITY_FILE = 'user-identities.json';

const identityCodec: RecordFileCodec<UserIdentityRecord> = {
  onInvalid: () => {
    // Counted and reported by `loadRecords`; nothing to add per record.
  },
  parse: (raw): UserIdentityRecord | null => {
    if (typeof raw !== 'object' || raw === null) return null;
    const value = raw as Record<string, unknown>;
    if (typeof value.userId !== 'string' || value.userId.length === 0) return null;
    if (value.provider !== 'google' && value.provider !== 'discord') return null;
    if (typeof value.providerUserId !== 'string' || value.providerUserId.length === 0) return null;
    if (typeof value.email !== 'string') return null;
    if (!Array.isArray(value.permissions) || value.permissions.some((p) => typeof p !== 'string')) return null;

    const createdAt = value.createdAt;
    const updatedAt = value.updatedAt;
    if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return null;
    if (typeof updatedAt !== 'number' || !Number.isFinite(updatedAt)) return null;

    return {
      userId: value.userId,
      provider: value.provider,
      // Normalised on the way IN, not only on the way out. A file written by a build that
      // trimmed, or hand-edited with trailing spaces, would otherwise be indexed under a key
      // that a later lookup — which trims — can never find. That is an account that exists on
      // disk and cannot be signed into.
      providerUserId: normalizeProviderUserId(value.providerUserId),
      email: normalizeEmail(value.email),
      displayName: typeof value.displayName === 'string' && value.displayName.length > 0
        ? value.displayName
        : undefined,
      permissions: value.permissions.filter((p): p is string => typeof p === 'string'),
      createdAt,
      updatedAt,
    };
  },
};

/**
 * The store the server actually runs.
 *
 * LAZY HYDRATION, DELIBERATELY. The file is read on the first lookup, not in the constructor,
 * for the reason `DataPaths` gives: probing the filesystem as an import side effect makes a
 * module unimportable under any test that mocks `fs`, and makes "importing this throws" a
 * thing that can happen. A first boot has no file and must not care.
 */
export class FileUserIdentityStore extends InMemoryUserIdentityStore {
  private hydrated = false;

  constructor(private readonly file: string = resolveRecordFile(IDENTITY_FILE)) {
    super();
  }

  private ensureHydrated(): void {
    if (this.hydrated) return;
    this.hydrated = true;

    const { records } = loadRecords(this.file, identityCodec, 'UserIdentityStore');
    for (const record of records) {
      // Through `save`, not direct map writes, so the provider index and the userId index are
      // built by the same code that maintains them at runtime. A hand-built index is a second
      // source of truth for "which provider maps to which user", which is the exact shape of
      // bug this file is fixing.
      super.save(record);
    }
    if (records.length > 0) {
      console.log(`[UserIdentityStore] Restored ${records.length} account(s) from ${this.file}`);
    }
  }

  private persist(): void {
    const all: UserIdentityRecord[] = [];
    for (const bucket of this.byUserId.values()) {
      for (const record of bucket) all.push(record);
    }
    saveRecords(this.file, all, 'UserIdentityStore');
  }

  override findById(userId: string): UserIdentityRecord | null {
    this.ensureHydrated();
    return super.findById(userId);
  }

  override findByProviderIdentity(provider: Exclude<AuthProvider, 'guest'>, providerUserId: string): UserIdentityRecord | null {
    this.ensureHydrated();
    return super.findByProviderIdentity(provider, providerUserId);
  }

  override save(entity: UserIdentityRecord): UserIdentityRecord {
    this.ensureHydrated();
    const saved = super.save(entity);
    this.persist();
    return saved;
  }

  override delete(userId: string): void {
    this.ensureHydrated();
    super.delete(userId);
    this.persist();
  }

  override upsertFromOAuth(input: {
    provider: Exclude<AuthProvider, 'guest'>;
    providerUserId: string;
    email: string;
    displayName?: string;
  }): { record: UserIdentityRecord; created: boolean } {
    this.ensureHydrated();
    return super.upsertFromOAuth(input);
  }

  /** Test seam: forget the hydration flag so a second file can be loaded. */
  resetHydrationForTests(): void {
    this.hydrated = false;
  }
}

// SQL alignment note:
// `user_identities` maps one row per (provider, providerUserId). The two indexes the
// in-memory store keeps — byProvider and byUserId — are exactly that table's two access
// paths, so replacing this file with a SQL implementation means replacing `byProvider`/
// `byUserId` and the hydration/persist pair, and nothing above them.
export const userIdentityStore = new FileUserIdentityStore();
