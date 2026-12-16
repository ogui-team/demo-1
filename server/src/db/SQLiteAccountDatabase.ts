// File: server/src/db/SQLiteAccountDatabase.ts
// Phase 4 & 5 — Authoritative Server Netcode Relay & SQLite Persistence Engine.
//
// SQLite database manager for account authentication, character progression,
// inventory grid binary blobs, and marketplace listings.
//
// Built on better-sqlite3 (synchronous SQLite) with WAL mode, prepared
// statements, and schema migrations following the same pattern as
// CommerceLedgerStore. All writes are wrapped in transactions; all reads use
// prepared statements for performance and SQL-injection safety.
//
// Design rules:
//  - Single writer, many readers: SQLite's WAL mode allows concurrent reads
//    while a write is in progress.
//  - Prepared statements only: no string concatenation into SQL.
//  - Schema migrations are versioned and additive; never destructive.
//  - Binary blobs (inventory grids) are stored as BLOBs and versioned.
//  - No DOM, no Web Audio, no Web UI — pure server-side persistence.

import Database from 'better-sqlite3';
import * as path from 'node:path';
import { resolveServerDataPath } from '../system/DataPaths';

export type AccountId = string;
export type CharacterId = string;
export type MarketplaceListingId = string;

export interface AccountRow {
  readonly accountId: AccountId;
  readonly username: string;
  readonly email: string | null;
  readonly passwordHash: string;
  readonly createdAt: number;
  readonly lastLoginAt: number | null;
  readonly isBanned: boolean;
  readonly banReason: string | null;
}

export interface CharacterRow {
  readonly characterId: CharacterId;
  readonly accountId: AccountId;
  readonly name: string;
  readonly archetypeId: string;
  readonly level: number;
  readonly experience: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly isActive: boolean;
}

export interface InventoryBlobRow {
  readonly characterId: CharacterId;
  readonly gridData: Buffer; // serialized inventory grid
  readonly gridVersion: number;
  readonly updatedAt: number;
}

/**
 * One server-owned character sheet, stored as the codec's JSON.
 *
 * The sheet is versioned by `characterCodec`, so a new field is a codec change
 * rather than a schema migration. Keeping it as JSON is deliberate: the sheet is
 * the authoritative record and the columns would be a second, partial copy of
 * it that every future field has to be added to twice.
 */
export interface CharacterSheetRow {
  readonly characterId: CharacterId;
  readonly ownerAccountId: AccountId;
  readonly sheetJson: string;
  readonly updatedAt: number;
}

/** A live inventory snapshot, keyed by the session's inventory id. */
export interface InventorySnapshotRow {
  readonly inventoryId: string;
  readonly gridJson: string;
  readonly gridVersion: number;
  readonly updatedAt: number;
}

export interface MarketplaceListingRow {
  readonly listingId: MarketplaceListingId;
  readonly sellerAccountId: AccountId;
  readonly sellerCharacterId: CharacterId | null;
  readonly itemId: string;
  readonly itemType: string;
  readonly priceMinor: number;
  readonly currency: string;
  readonly quantity: number;
  readonly status: 'active' | 'sold' | 'cancelled' | 'expired';
  readonly createdAt: number;
  readonly expiresAt: number;
  /** JSON per-instance metadata (tomeState/weaponAppearance), null when none. */
  readonly itemMetadata: string | null;
}

export type DatabaseWriteResult = 'recorded' | 'duplicate' | 'error';

function assertText(value: string, field: string): void {
  if (!value || !value.trim()) {
    throw new Error(`[SQLiteAccountDatabase] ${field} must not be empty`);
  }
}

function assertPositiveInteger(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`[SQLiteAccountDatabase] ${field} must be a positive safe integer`);
  }
}

function assertTimestamp(occurredAt: number): void {
  if (!Number.isSafeInteger(occurredAt) || occurredAt < 0) {
    throw new Error(`[SQLiteAccountDatabase] occurredAt must be a non-negative safe integer`);
  }
}

/**
 * Run schema migrations for the account database.
 * Mirrors the pattern in CommerceLedgerStore.migrateCommerceLedger.
 */
function migrateAccountDatabase(database: Database.Database): void {
  database.pragma('journal_mode = WAL');
  database.pragma('foreign_keys = ON');
  database.pragma('busy_timeout = 5000');

  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );
  `);

  const migration = database.transaction(() => {
    const current = database
      .prepare('SELECT MAX(version) AS version FROM schema_migrations')
      .get() as { version: number | null };
    if ((current.version ?? 0) > 7) {
      throw new Error(
        `[SQLiteAccountDatabase] Database schema version ${current.version} is newer than this server supports`,
      );
    }

    if ((current.version ?? 0) < 1) {
      database.exec(`
        CREATE TABLE accounts (
          account_id TEXT PRIMARY KEY,
          username TEXT NOT NULL UNIQUE,
          email TEXT UNIQUE,
          password_hash TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          last_login_at INTEGER,
          is_banned INTEGER NOT NULL DEFAULT 0,
          ban_reason TEXT
        );

        CREATE TABLE characters (
          character_id TEXT PRIMARY KEY,
          account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          archetype_id TEXT NOT NULL,
          level INTEGER NOT NULL DEFAULT 1,
          experience INTEGER NOT NULL DEFAULT 0,
          x REAL NOT NULL DEFAULT 0,
          y REAL NOT NULL DEFAULT 0,
          z REAL NOT NULL DEFAULT 0,
          yaw REAL NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          is_active INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE inventory_blobs (
          character_id TEXT PRIMARY KEY REFERENCES characters(character_id) ON DELETE CASCADE,
          grid_data BLOB NOT NULL,
          grid_version INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE marketplace_listings (
          listing_id TEXT PRIMARY KEY,
          seller_account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
          seller_character_id TEXT REFERENCES characters(character_id) ON DELETE SET NULL,
          item_id TEXT NOT NULL,
          item_type TEXT NOT NULL,
          price_minor INTEGER NOT NULL CHECK (price_minor >= 0),
          currency TEXT NOT NULL CHECK (length(currency) = 3),
          quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
          status TEXT NOT NULL CHECK (status IN ('active', 'sold', 'cancelled', 'expired')),
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        );
      `);
      database.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(1, Date.now());
    }

    if ((current.version ?? 0) < 2) {
      database.exec(`
        CREATE INDEX idx_characters_account_id ON characters(account_id);
        CREATE INDEX idx_characters_is_active ON characters(is_active);
        CREATE INDEX idx_inventory_blobs_character_id ON inventory_blobs(character_id);
        CREATE INDEX idx_marketplace_listings_seller ON marketplace_listings(seller_account_id);
        CREATE INDEX idx_marketplace_listings_status ON marketplace_listings(status);
        CREATE INDEX idx_marketplace_listings_item_type ON marketplace_listings(item_type);
      `);
      database.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(2, Date.now());
    }

    if ((current.version ?? 0) < 3) {
      database.exec(`
        CREATE INDEX idx_marketplace_listings_status_expiry ON marketplace_listings(status, expires_at);
        CREATE INDEX idx_accounts_username ON accounts(username);
      `);
      database.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(3, Date.now());
    }

    if ((current.version ?? 0) < 4) {
      // The SERVER-OWNED character sheet.
      //
      // The `characters` table above is account metadata (name, level, position)
      // for listings and joins. The sheet is the authoritative progression
      // record: allocation, skills, quest progress, play lock. It is stored as
      // JSON beside the id rather than as columns because the sheet is versioned
      // by `characterCodec` and adding a field must not be a schema migration —
      // the codec already migrates old records on read.
      database.exec(`
        CREATE TABLE IF NOT EXISTS character_sheets (
          character_id TEXT PRIMARY KEY,
          owner_account_id TEXT NOT NULL,
          sheet_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_character_sheets_owner ON character_sheets(owner_account_id);
      `);
      database.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(4, Date.now());
    }

    if ((current.version ?? 0) < 5) {
      // Live inventory snapshots, keyed by the SAME inventory id the session
      // uses (`inventorySessionGuard`), not by character id. The existing
      // `inventory_blobs` table is character-bound and FK-constrained; the live
      // manager's id is session-scoped, so it gets its own table rather than a
      // nullable FK that would silently accept orphan rows.
      database.exec(`
        CREATE TABLE IF NOT EXISTS inventory_snapshots (
          inventory_id TEXT PRIMARY KEY,
          grid_json TEXT NOT NULL,
          grid_version INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL
        );
      `);
      database.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(5, Date.now());
    }

    if ((current.version ?? 0) < 6) {
      // Small key/value table for one-time maintenance markers (e.g. the
      // file -> SQLite character import). A marker is how the import stays
      // idempotent without resurrecting characters the player deleted later.
      database.exec(`
        CREATE TABLE IF NOT EXISTS meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
      `);
      database.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(6, Date.now());
    }

    if ((current.version ?? 0) < 7) {
      // Per-instance listing metadata (E3): tomeState / weaponAppearance ride
      // through a sale instead of evaporating at the stack boundary. Stored
      // as JSON text beside the row — the same posture as character_sheets:
      // metadata shape evolves without a schema migration per field.
      database.exec(`
        ALTER TABLE marketplace_listings ADD COLUMN item_metadata TEXT;
      `);
      database.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(7, Date.now());
    }
  });
  migration.immediate();
}

export class SQLiteAccountDatabase {
  private readonly database: Database.Database;

  // Prepared statements — created once in the constructor, reused for every call.
  // Named with a "Stmt" suffix to avoid colliding with public method names.
  private readonly insertAccountStmt: Database.Statement;
  private readonly findAccountByUsernameStmt: Database.Statement;
  private readonly findAccountByIdStmt: Database.Statement;
  private readonly updateAccountLastLoginStmt: Database.Statement;
  private readonly banAccountStmt: Database.Statement;
  private readonly unbanAccountStmt: Database.Statement;

  private readonly insertCharacterStmt: Database.Statement;
  private readonly findCharacterByIdStmt: Database.Statement;
  private readonly findCharactersByAccountStmt: Database.Statement;
  private readonly updateCharacterStmt: Database.Statement;
  private readonly deactivateCharacterStmt: Database.Statement;

  private readonly upsertInventoryBlobStmt: Database.Statement;
  private readonly loadInventoryBlobStmt: Database.Statement;

  private readonly upsertCharacterSheetStmt: Database.Statement;
  private readonly findCharacterSheetStmt: Database.Statement;
  private readonly findCharacterSheetsByOwnerStmt: Database.Statement;
  private readonly findAllCharacterSheetsStmt: Database.Statement;
  private readonly deleteCharacterSheetStmt: Database.Statement;

  private readonly upsertInventorySnapshotStmt: Database.Statement;
  private readonly findInventorySnapshotStmt: Database.Statement;
  private readonly deleteInventorySnapshotStmt: Database.Statement;

  private readonly getMetaStmt: Database.Statement;
  private readonly setMetaStmt: Database.Statement;

  private readonly insertMarketplaceListingStmt: Database.Statement;
  private readonly findMarketplaceListingByIdStmt: Database.Statement;
  private readonly findActiveListingsStmt: Database.Statement;
  private readonly findListingsBySellerStmt: Database.Statement;
  private readonly updateListingStatusStmt: Database.Statement;
  private readonly markListingSoldIfActiveStmt: Database.Statement;
  private readonly markListingCancelledIfActiveStmt: Database.Statement;

  constructor(databasePath?: string) {
    const resolvedPath = databasePath ?? path.join(resolveServerDataPath('accounts'), 'accounts.sqlite');
    this.database = new Database(resolvedPath);

    try {
      migrateAccountDatabase(this.database);

      // ─── Account statements ─────────────────────────────────────────────
      this.insertAccountStmt = this.database.prepare(`
        INSERT INTO accounts
          (account_id, username, email, password_hash, created_at, last_login_at, is_banned, ban_reason)
        VALUES (@accountId, @username, @email, @passwordHash, @createdAt, @lastLoginAt, @isBanned, @banReason)
      `);
      this.findAccountByUsernameStmt = this.database.prepare(
        'SELECT account_id AS accountId, username, email, password_hash AS passwordHash, created_at AS createdAt, last_login_at AS lastLoginAt, is_banned AS isBanned, ban_reason AS banReason FROM accounts WHERE username = ?',
      );
      this.findAccountByIdStmt = this.database.prepare(
        'SELECT account_id AS accountId, username, email, password_hash AS passwordHash, created_at AS createdAt, last_login_at AS lastLoginAt, is_banned AS isBanned, ban_reason AS banReason FROM accounts WHERE account_id = ?',
      );
      this.updateAccountLastLoginStmt = this.database.prepare(`
        UPDATE accounts SET last_login_at = @lastLoginAt WHERE account_id = @accountId
      `);
      this.banAccountStmt = this.database.prepare(`
        UPDATE accounts SET is_banned = 1, ban_reason = @banReason WHERE account_id = @accountId
      `);
      this.unbanAccountStmt = this.database.prepare(`
        UPDATE accounts SET is_banned = 0, ban_reason = NULL WHERE account_id = @accountId
      `);

      // ─── Character statements ───────────────────────────────────────────
      this.insertCharacterStmt = this.database.prepare(`
        INSERT INTO characters
          (character_id, account_id, name, archetype_id, level, experience, x, y, z, yaw, created_at, updated_at, is_active)
        VALUES (@characterId, @accountId, @name, @archetypeId, @level, @experience, @x, @y, @z, @yaw, @createdAt, @updatedAt, @isActive)
      `);
      this.findCharacterByIdStmt = this.database.prepare(
        `SELECT character_id AS characterId, account_id AS accountId, name, archetype_id AS archetypeId, level, experience, x, y, z, yaw, created_at AS createdAt, updated_at AS updatedAt, is_active AS isActive FROM characters WHERE character_id = ?`,
      );
      this.findCharactersByAccountStmt = this.database.prepare(`
        SELECT character_id AS characterId, account_id AS accountId, name, archetype_id AS archetypeId, level, experience, x, y, z, yaw, created_at AS createdAt, updated_at AS updatedAt, is_active AS isActive FROM characters WHERE account_id = ? AND is_active = 1 ORDER BY updated_at DESC
      `);
      this.updateCharacterStmt = this.database.prepare(`
        UPDATE characters
        SET name = @name, archetype_id = @archetypeId, level = @level, experience = @experience,
            x = @x, y = @y, z = @z, yaw = @yaw, updated_at = @updatedAt
        WHERE character_id = @characterId
      `);
      this.deactivateCharacterStmt = this.database.prepare(`
        UPDATE characters SET is_active = 0 WHERE character_id = @characterId
      `);

      // ─── Inventory blob statements ──────────────────────────────────────
      this.upsertInventoryBlobStmt = this.database.prepare(`
        INSERT INTO inventory_blobs (character_id, grid_data, grid_version, updated_at)
        VALUES (@characterId, @gridData, @gridVersion, @updatedAt)
        ON CONFLICT(character_id) DO UPDATE SET
          grid_data = excluded.grid_data,
          grid_version = excluded.grid_version,
          updated_at = excluded.updated_at
      `);
      this.loadInventoryBlobStmt = this.database.prepare(
        `SELECT character_id AS characterId, grid_data AS gridData, grid_version AS gridVersion, updated_at AS updatedAt FROM inventory_blobs WHERE character_id = ?`,
      );

      // ─── Character sheet statements ─────────────────────────────────────
      this.upsertCharacterSheetStmt = this.database.prepare(`
        INSERT INTO character_sheets (character_id, owner_account_id, sheet_json, updated_at)
        VALUES (@characterId, @ownerAccountId, @sheetJson, @updatedAt)
        ON CONFLICT(character_id) DO UPDATE SET
          owner_account_id = excluded.owner_account_id,
          sheet_json = excluded.sheet_json,
          updated_at = excluded.updated_at
      `);
      this.findCharacterSheetStmt = this.database.prepare(
        `SELECT character_id AS characterId, owner_account_id AS ownerAccountId, sheet_json AS sheetJson, updated_at AS updatedAt FROM character_sheets WHERE character_id = ?`,
      );
      this.findCharacterSheetsByOwnerStmt = this.database.prepare(
        `SELECT character_id AS characterId, owner_account_id AS ownerAccountId, sheet_json AS sheetJson, updated_at AS updatedAt FROM character_sheets WHERE owner_account_id = ? ORDER BY updated_at DESC`,
      );
      this.findAllCharacterSheetsStmt = this.database.prepare(
        `SELECT character_id AS characterId, owner_account_id AS ownerAccountId, sheet_json AS sheetJson, updated_at AS updatedAt FROM character_sheets ORDER BY updated_at DESC`,
      );
      this.deleteCharacterSheetStmt = this.database.prepare(
        `DELETE FROM character_sheets WHERE character_id = ? AND owner_account_id = ?`,
      );

      // ─── Inventory snapshot statements ──────────────────────────────────
      this.upsertInventorySnapshotStmt = this.database.prepare(`
        INSERT INTO inventory_snapshots (inventory_id, grid_json, grid_version, updated_at)
        VALUES (@inventoryId, @gridJson, @gridVersion, @updatedAt)
        ON CONFLICT(inventory_id) DO UPDATE SET
          grid_json = excluded.grid_json,
          grid_version = excluded.grid_version,
          updated_at = excluded.updated_at
      `);
      this.findInventorySnapshotStmt = this.database.prepare(
        `SELECT inventory_id AS inventoryId, grid_json AS gridJson, grid_version AS gridVersion, updated_at AS updatedAt FROM inventory_snapshots WHERE inventory_id = ?`,
      );
      this.deleteInventorySnapshotStmt = this.database.prepare(
        `DELETE FROM inventory_snapshots WHERE inventory_id = ?`,
      );

      // ─── Meta statements ────────────────────────────────────────────────
      this.getMetaStmt = this.database.prepare(`SELECT value FROM meta WHERE key = ?`);
      this.setMetaStmt = this.database.prepare(`
        INSERT INTO meta (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
      `);

      // ─── Marketplace listing statements ─────────────────────────────────
      this.insertMarketplaceListingStmt = this.database.prepare(`
        INSERT INTO marketplace_listings
          (listing_id, seller_account_id, seller_character_id, item_id, item_type,
           price_minor, currency, quantity, status, created_at, expires_at, item_metadata)
        VALUES (@listingId, @sellerAccountId, @sellerCharacterId, @itemId, @itemType,
                @priceMinor, @currency, @quantity, @status, @createdAt, @expiresAt, @itemMetadata)
      `);
      this.findMarketplaceListingByIdStmt = this.database.prepare(`
        SELECT listing_id AS listingId, seller_account_id AS sellerAccountId, seller_character_id AS sellerCharacterId, item_id AS itemId, item_type AS itemType, price_minor AS priceMinor, currency, quantity, status, created_at AS createdAt, expires_at AS expiresAt, item_metadata AS itemMetadata FROM marketplace_listings WHERE listing_id = ?
      `);
      this.findActiveListingsStmt = this.database.prepare(`
        SELECT listing_id AS listingId, seller_account_id AS sellerAccountId, seller_character_id AS sellerCharacterId, item_id AS itemId, item_type AS itemType, price_minor AS priceMinor, currency, quantity, status, created_at AS createdAt, expires_at AS expiresAt, item_metadata AS itemMetadata FROM marketplace_listings
        WHERE status = 'active' AND expires_at > ?
        ORDER BY created_at DESC
        LIMIT ? OFFSET ?
      `);
      this.findListingsBySellerStmt = this.database.prepare(`
        SELECT listing_id AS listingId, seller_account_id AS sellerAccountId, seller_character_id AS sellerCharacterId, item_id AS itemId, item_type AS itemType, price_minor AS priceMinor, currency, quantity, status, created_at AS createdAt, expires_at AS expiresAt, item_metadata AS itemMetadata FROM marketplace_listings
        WHERE seller_account_id = ?
        ORDER BY created_at DESC
      `);
      this.updateListingStatusStmt = this.database.prepare(`
        UPDATE marketplace_listings SET status = @status WHERE listing_id = @listingId
      `);
      // The double-buy lock (E3): only an ACTIVE row can transition to sold,
      // in one statement. Two buyers racing the same listing cannot both win —
      // the second UPDATE matches zero rows.
      this.markListingSoldIfActiveStmt = this.database.prepare(`
        UPDATE marketplace_listings SET status = 'sold' WHERE listing_id = @listingId AND status = 'active'
      `);
      this.markListingCancelledIfActiveStmt = this.database.prepare(`
        UPDATE marketplace_listings SET status = 'cancelled' WHERE listing_id = @listingId AND status = 'active'
      `);
    } catch (error) {
      this.database.close();
      throw error;
    }
  }

  /** The underlying better-sqlite3 database handle (exposed for advanced use). */
  get db(): Database.Database {
    return this.database;
  }

  // ─── Account operations ─────────────────────────────────────────────────

  createAccount(account: {
    accountId: AccountId;
    username: string;
    email: string | null;
    passwordHash: string;
  }): DatabaseWriteResult {
    assertText(account.accountId, 'accountId');
    assertText(account.username, 'username');
    assertText(account.passwordHash, 'passwordHash');

    const result = this.database.transaction(() => {
      const existing = this.findAccountByUsernameStmt.get(account.username);
      if (existing) return 'duplicate' as const;

      this.insertAccountStmt.run({
        accountId: account.accountId,
        username: account.username,
        email: account.email,
        passwordHash: account.passwordHash,
        createdAt: Date.now(),
        lastLoginAt: null,
        isBanned: 0,
        banReason: null,
      });
      return 'recorded' as const;
    });
    return result.immediate();
  }

  authenticateAccount(username: string, passwordHash: string): AccountRow | null {
    assertText(username, 'username');
    assertText(passwordHash, 'passwordHash');

    const row = this.findAccountByUsernameStmt.get(username) as AccountRow | undefined;
    if (!row) return null;
    if (row.passwordHash !== passwordHash) return null;
    if (row.isBanned) return null;

    return row;
  }

  updateLastLogin(accountId: AccountId): void {
    assertText(accountId, 'accountId');
    this.updateAccountLastLoginStmt.run({ accountId, lastLoginAt: Date.now() });
  }

  getAccountById(accountId: AccountId): AccountRow | null {
    assertText(accountId, 'accountId');
    const row = this.findAccountByIdStmt.get(accountId) as AccountRow | undefined;
    return row ?? null;
  }

  // ─── Character operations ───────────────────────────────────────────────

  createCharacter(character: {
    characterId: CharacterId;
    accountId: AccountId;
    name: string;
    archetypeId: string;
    x?: number;
    y?: number;
    z?: number;
    yaw?: number;
  }): DatabaseWriteResult {
    assertText(character.characterId, 'characterId');
    assertText(character.accountId, 'accountId');
    assertText(character.name, 'name');
    assertText(character.archetypeId, 'archetypeId');

    const result = this.database.transaction(() => {
      const existing = this.findCharacterByIdStmt.get(character.characterId);
      if (existing) return 'duplicate' as const;

      this.insertCharacterStmt.run({
        characterId: character.characterId,
        accountId: character.accountId,
        name: character.name,
        archetypeId: character.archetypeId,
        level: 1,
        experience: 0,
        x: character.x ?? 0,
        y: character.y ?? 1,
        z: character.z ?? 0,
        yaw: character.yaw ?? 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        isActive: 1,
      });
      return 'recorded' as const;
    });
    return result.immediate();
  }

  getCharacterById(characterId: CharacterId): CharacterRow | null {
    assertText(characterId, 'characterId');
    const row = this.findCharacterByIdStmt.get(characterId) as CharacterRow | undefined;
    return row ?? null;
  }

  getCharactersByAccount(accountId: AccountId): CharacterRow[] {
    assertText(accountId, 'accountId');
    const rows = this.findCharactersByAccountStmt.all(accountId) as CharacterRow[];
    return rows;
  }

  updateCharacter(character: {
    characterId: CharacterId;
    name?: string;
    archetypeId?: string;
    level?: number;
    experience?: number;
    x?: number;
    y?: number;
    z?: number;
    yaw?: number;
  }): DatabaseWriteResult {
    assertText(character.characterId, 'characterId');

    const result = this.database.transaction(() => {
      const existing = this.findCharacterByIdStmt.get(character.characterId) as CharacterRow | undefined;
      if (!existing) return 'duplicate' as const;

      this.updateCharacterStmt.run({
        characterId: character.characterId,
        name: character.name ?? existing.name,
        archetypeId: character.archetypeId ?? existing.archetypeId,
        level: character.level ?? existing.level,
        experience: character.experience ?? existing.experience,
        x: character.x ?? existing.x,
        y: character.y ?? existing.y,
        z: character.z ?? existing.z,
        yaw: character.yaw ?? existing.yaw,
        updatedAt: Date.now(),
      });
      return 'recorded' as const;
    });
    return result.immediate();
  }

  deactivateCharacter(characterId: CharacterId): boolean {
    assertText(characterId, 'characterId');
    const result = this.deactivateCharacterStmt.run({ characterId });
    return result.changes > 0;
  }

  // ─── Inventory blob operations ─────────────────────────────────────────

  saveInventoryBlob(characterId: CharacterId, gridData: Buffer, gridVersion: number): void {
    assertText(characterId, 'characterId');
    if (!Buffer.isBuffer(gridData)) {
      throw new Error('[SQLiteAccountDatabase] gridData must be a Buffer');
    }
    assertPositiveInteger(gridVersion, 'gridVersion');

    this.database.transaction(() => {
      this.upsertInventoryBlobStmt.run({
        characterId,
        gridData,
        gridVersion,
        updatedAt: Date.now(),
      });
    }).immediate();
  }

  loadInventoryBlob(characterId: CharacterId): InventoryBlobRow | null {
    assertText(characterId, 'characterId');

    const row = this.loadInventoryBlobStmt.get(characterId) as {
      characterId: string;
      gridData: Buffer;
      gridVersion: number;
      updatedAt: number;
    } | undefined;
    if (!row) return null;

    return {
      characterId: row.characterId,
      gridData: row.gridData,
      gridVersion: row.gridVersion,
      updatedAt: row.updatedAt,
    };
  }

  // ─── Character sheet operations ─────────────────────────────────────

  saveCharacterSheet(sheet: {
    characterId: CharacterId;
    ownerAccountId: AccountId;
    sheetJson: string;
    updatedAt: number;
  }): void {
    assertText(sheet.characterId, 'characterId');
    assertText(sheet.ownerAccountId, 'ownerAccountId');
    assertText(sheet.sheetJson, 'sheetJson');
    this.upsertCharacterSheetStmt.run({
      characterId: sheet.characterId,
      ownerAccountId: sheet.ownerAccountId,
      sheetJson: sheet.sheetJson,
      updatedAt: sheet.updatedAt,
    });
  }

  getCharacterSheet(characterId: CharacterId): CharacterSheetRow | null {
    assertText(characterId, 'characterId');
    const row = this.findCharacterSheetStmt.get(characterId) as CharacterSheetRow | undefined;
    return row ?? null;
  }

  getCharacterSheetsByOwner(ownerAccountId: AccountId): CharacterSheetRow[] {
    assertText(ownerAccountId, 'ownerAccountId');
    return this.findCharacterSheetsByOwnerStmt.all(ownerAccountId) as CharacterSheetRow[];
  }

  getAllCharacterSheets(): CharacterSheetRow[] {
    return this.findAllCharacterSheetsStmt.all() as CharacterSheetRow[];
  }

  // ─── Inventory snapshot operations ──────────────────────────────────

  saveInventorySnapshot(snapshot: {
    inventoryId: string;
    gridJson: string;
    gridVersion: number;
    updatedAt: number;
  }): void {
    assertText(snapshot.inventoryId, 'inventoryId');
    assertText(snapshot.gridJson, 'gridJson');
    this.upsertInventorySnapshotStmt.run({
      inventoryId: snapshot.inventoryId,
      gridJson: snapshot.gridJson,
      gridVersion: snapshot.gridVersion,
      updatedAt: snapshot.updatedAt,
    });
  }

  loadInventorySnapshot(inventoryId: string): InventorySnapshotRow | null {
    assertText(inventoryId, 'inventoryId');
    return this.findInventorySnapshotStmt.get(inventoryId) as InventorySnapshotRow | undefined ?? null;
  }

  deleteInventorySnapshot(inventoryId: string): boolean {
    assertText(inventoryId, 'inventoryId');
    return this.deleteInventorySnapshotStmt.run(inventoryId).changes > 0;
  }

  // ─── Meta operations ────────────────────────────────────────────────

  getMeta(key: string): string | null {
    assertText(key, 'key');
    const row = this.getMetaStmt.get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    assertText(key, 'key');
    assertText(value, 'value');
    this.setMetaStmt.run(key, value);
  }

  deleteCharacterSheet(characterId: CharacterId, ownerAccountId: AccountId): boolean {
    assertText(characterId, 'characterId');
    assertText(ownerAccountId, 'ownerAccountId');
    const result = this.deleteCharacterSheetStmt.run(characterId, ownerAccountId);
    return result.changes > 0;
  }

  // ─── Marketplace listing operations ─────────────────────────────────────

  createMarketplaceListing(listing: {
    listingId: MarketplaceListingId;
    sellerAccountId: AccountId;
    sellerCharacterId: CharacterId | null;
    itemId: string;
    itemType: string;
    priceMinor: number;
    currency: string;
    quantity: number;
    expiresAt: number;
    /** JSON per-instance metadata; null/omitted = plain stack item. */
    itemMetadata?: string | null;
  }): DatabaseWriteResult {
    assertText(listing.listingId, 'listingId');
    assertText(listing.sellerAccountId, 'sellerAccountId');
    assertText(listing.itemId, 'itemId');
    assertText(listing.itemType, 'itemType');
    assertPositiveInteger(listing.priceMinor, 'priceMinor');
    assertText(listing.currency, 'currency');
    assertPositiveInteger(listing.quantity, 'quantity');
    assertTimestamp(listing.expiresAt);

    const result = this.database.transaction(() => {
      const existing = this.findMarketplaceListingByIdStmt.get(listing.listingId);
      if (existing) return 'duplicate' as const;

      this.insertMarketplaceListingStmt.run({
        listingId: listing.listingId,
        sellerAccountId: listing.sellerAccountId,
        sellerCharacterId: listing.sellerCharacterId,
        itemId: listing.itemId,
        itemType: listing.itemType,
        priceMinor: listing.priceMinor,
        currency: listing.currency,
        quantity: listing.quantity,
        status: 'active',
        createdAt: Date.now(),
        expiresAt: listing.expiresAt,
        itemMetadata: listing.itemMetadata ?? null,
      });
      return 'recorded' as const;
    });
    return result.immediate();
  }

  getMarketplaceListingById(listingId: MarketplaceListingId): MarketplaceListingRow | null {
    assertText(listingId, 'listingId');
    const row = this.findMarketplaceListingByIdStmt.get(listingId) as MarketplaceListingRow | undefined;
    return row ?? null;
  }

  getActiveMarketplaceListings(limit: number = 50, offset: number = 0): MarketplaceListingRow[] {
    assertPositiveInteger(limit, 'limit');
    const now = Date.now();
    const rows = this.findActiveListingsStmt.all(now, limit, offset) as MarketplaceListingRow[];
    return rows;
  }

  getListingsBySeller(sellerAccountId: AccountId): MarketplaceListingRow[] {
    assertText(sellerAccountId, 'sellerAccountId');
    const rows = this.findListingsBySellerStmt.all(sellerAccountId) as MarketplaceListingRow[];
    return rows;
  }

  updateListingStatus(listingId: MarketplaceListingId, status: 'active' | 'sold' | 'cancelled' | 'expired'): boolean {
    assertText(listingId, 'listingId');
    const result = this.updateListingStatusStmt.run({ listingId, status });
    return result.changes > 0;
  }

  /**
   * Atomically sell an ACTIVE listing. Returns false when the row was already
   * sold/cancelled/expired — the second buyer loses here, before any gold moves.
   */
  markListingSoldIfActive(listingId: MarketplaceListingId): boolean {
    assertText(listingId, 'listingId');
    const result = this.markListingSoldIfActiveStmt.run({ listingId });
    return result.changes > 0;
  }

  /** Atomically cancel an ACTIVE listing (same one-winner rule as the sale). */
  markListingCancelledIfActive(listingId: MarketplaceListingId): boolean {
    assertText(listingId, 'listingId');
    const result = this.markListingCancelledIfActiveStmt.run({ listingId });
    return result.changes > 0;
  }

  /** Ban an account. */
  banAccount(accountId: AccountId, reason: string): boolean {
    assertText(accountId, 'accountId');
    assertText(reason, 'banReason');
    const result = this.banAccountStmt.run({ accountId, banReason: reason });
    return result.changes > 0;
  }

  /** Close the database connection. */
  close(): void {
    this.database.close();
  }
}

export const sqliteAccountDatabase = new SQLiteAccountDatabase();
