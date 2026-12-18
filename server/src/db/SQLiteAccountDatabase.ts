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
import {
  type GuildDef,
  type MemberDef,
  type VaultItem,
} from '@shared/contracts';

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

export interface GuildRow {
  readonly id: string;
  readonly name: string;
  readonly tag: string;
  readonly createdBy: string;
  readonly createdAt: number;
  readonly level: number;
  readonly xp: number;
  readonly maxMembers: number;
  readonly bannerColor: string;
}

export interface GuildMemberRow {
  readonly characterId: string;
  readonly characterName: string;
  readonly rank: string;
  readonly joinedAt: number;
  readonly contributedXp: number;
  readonly contributedGold: number;
}

export interface GuildInviteRow {
  readonly id: string;
  readonly guildId: string;
  readonly inviterId: string;
  readonly targetCharacterId: string;
  readonly expiresAt: number;
}

export interface GuildVaultRow {
  readonly slot: number;
  readonly itemId: string;
  readonly itemName: string;
  readonly quantity: number;
  readonly depositedBy: string;
  readonly depositedAt: number;
}

export interface GuildAuditRow {
  readonly action: string;
  readonly actorId: string;
  readonly detail: string;
  readonly at: number;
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
    if ((current.version ?? 0) > 10) {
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

    if ((current.version ?? 0) < 8) {
      // Guilds (E5): membership, vault and audit ledger. Membership is keyed
      // by character id (one guild per character); vault slots are per guild.
      database.exec(`
        CREATE TABLE IF NOT EXISTS guilds (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          tag TEXT NOT NULL UNIQUE,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          level INTEGER NOT NULL DEFAULT 1,
          xp INTEGER NOT NULL DEFAULT 0,
          max_members INTEGER NOT NULL DEFAULT 50,
          banner_color TEXT NOT NULL DEFAULT '#ffffff'
        );
        CREATE TABLE IF NOT EXISTS guild_members (
          guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
          character_id TEXT NOT NULL,
          character_name TEXT NOT NULL,
          rank TEXT NOT NULL DEFAULT 'initiate',
          joined_at INTEGER NOT NULL,
          contributed_xp INTEGER NOT NULL DEFAULT 0,
          contributed_gold INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (guild_id, character_id)
        );
        CREATE TABLE IF NOT EXISTS guild_invites (
          id TEXT PRIMARY KEY,
          guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
          inviter_id TEXT NOT NULL,
          target_character_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS guild_vault (
          guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
          slot INTEGER NOT NULL,
          item_id TEXT NOT NULL,
          item_name TEXT NOT NULL,
          quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
          deposited_by TEXT NOT NULL,
          deposited_at INTEGER NOT NULL,
          PRIMARY KEY (guild_id, slot)
        );
        CREATE TABLE IF NOT EXISTS guild_audit (
          id TEXT PRIMARY KEY,
          guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
          actor_id TEXT NOT NULL,
          action TEXT NOT NULL,
          target_id TEXT,
          detail TEXT NOT NULL,
          at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_guild_members_character ON guild_members(character_id);
        CREATE INDEX IF NOT EXISTS idx_guild_vault_guild ON guild_vault(guild_id);
        CREATE INDEX IF NOT EXISTS idx_guild_audit_guild ON guild_audit(guild_id, at);
      `);
      database.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(8, Date.now());
    }

    if ((current.version ?? 0) < 9) {
      // E6: per-character faction state (one faction slot per character).
      database.exec(`
        CREATE TABLE IF NOT EXISTS faction_state (
          character_id TEXT PRIMARY KEY,
          faction_id TEXT NOT NULL,
          reputation INTEGER NOT NULL
        );
      `);
      database.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(9, Date.now());
    }

    if ((current.version ?? 0) < 10) {
      // E25: durable one-time easter-egg claims (survive restarts; was in-memory).
      database.exec(`
        CREATE TABLE IF NOT EXISTS easter_eggs_claimed (
          account_id TEXT NOT NULL,
          egg_id TEXT NOT NULL,
          claimed_at INTEGER NOT NULL,
          PRIMARY KEY (account_id, egg_id)
        );
      `);
      database.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(10, Date.now());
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
  // ─── Guild statements (E5) ─────────────────────────────────────────────
  private readonly insertGuildStmt: Database.Statement;
  private readonly findGuildStmt: Database.Statement;
  private readonly findGuildByNameStmt: Database.Statement;
  private readonly findGuildByTagStmt: Database.Statement;
  private readonly upsertGuildStmt: Database.Statement;
  private readonly upsertGuildMemberStmt: Database.Statement;
  private readonly deleteGuildMemberStmt: Database.Statement;
  private readonly findMembersByGuildStmt: Database.Statement;
  private readonly findMemberGuildStmt: Database.Statement;
  private readonly createGuildInviteStmt: Database.Statement;
  private readonly findGuildInviteStmt: Database.Statement;
  private readonly deleteGuildInviteStmt: Database.Statement;
  private readonly deleteExpiredInvitesStmt: Database.Statement;
  private readonly upsertGuildVaultSlotStmt: Database.Statement;
  private readonly clearGuildVaultSlotStmt: Database.Statement;
  private readonly findVaultByGuildStmt: Database.Statement;
  private readonly insertGuildAuditStmt: Database.Statement;
  private readonly findAuditByGuildStmt: Database.Statement;
  private readonly findFactionByCharacterStmt: Database.Statement;
  private readonly upsertFactionStateStmt: Database.Statement;
  /** Monotonic audit-id sequence (no unseeded randomness in persistence). */
  private guildAuditSeq = 0;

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

      // ─── Guild statements (E5) ─────────────────────────────────────────
      this.insertGuildStmt = this.database.prepare(`
        INSERT INTO guilds (id, name, tag, created_by, created_at, level, xp, max_members, banner_color)
        VALUES (@id, @name, @tag, @createdBy, @createdAt, @level, @xp, @maxMembers, @bannerColor)
      `);
      this.findGuildStmt = this.database.prepare(`
        SELECT id, name, tag, created_by AS createdBy, created_at AS createdAt, level, xp, max_members AS maxMembers, banner_color AS bannerColor FROM guilds WHERE id = ?
      `);
      this.findGuildByNameStmt = this.database.prepare(`SELECT id FROM guilds WHERE name = ?`);
      this.findGuildByTagStmt = this.database.prepare(`SELECT id FROM guilds WHERE tag = ?`);
      this.upsertGuildStmt = this.database.prepare(`
        INSERT INTO guilds (id, name, tag, created_by, created_at, level, xp, max_members, banner_color)
        VALUES (@id, @name, @tag, @createdBy, @createdAt, @level, @xp, @maxMembers, @bannerColor)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name, tag=excluded.tag, level=excluded.level, xp=excluded.xp, max_members=excluded.max_members, banner_color=excluded.banner_color
      `);
      this.upsertGuildMemberStmt = this.database.prepare(`
        INSERT INTO guild_members (guild_id, character_id, character_name, rank, joined_at, contributed_xp, contributed_gold)
        VALUES (@guildId, @characterId, @characterName, @rank, @joinedAt, @contributedXp, @contributedGold)
        ON CONFLICT(guild_id, character_id) DO UPDATE SET character_name=excluded.character_name, rank=excluded.rank, joined_at=excluded.joined_at, contributed_xp=excluded.contributed_xp, contributed_gold=excluded.contributed_gold
      `);
      this.deleteGuildMemberStmt = this.database.prepare(`
        DELETE FROM guild_members WHERE guild_id = @guildId AND character_id = @characterId
      `);
      this.findMembersByGuildStmt = this.database.prepare(`
        SELECT character_id AS characterId, character_name AS characterName, rank, joined_at AS joinedAt, contributed_xp AS contributedXp, contributed_gold AS contributedGold FROM guild_members WHERE guild_id = ?
      `);
      this.findMemberGuildStmt = this.database.prepare(`
        SELECT guild_id AS guildId, rank, character_name AS name FROM guild_members WHERE character_id = ?
      `);
      this.createGuildInviteStmt = this.database.prepare(`
        INSERT INTO guild_invites (id, guild_id, inviter_id, target_character_id, created_at, expires_at)
        VALUES (@id, @guildId, @inviterId, @targetCharacterId, @createdAt, @expiresAt)
      `);
      this.findGuildInviteStmt = this.database.prepare(`
        SELECT id, guild_id AS guildId, inviter_id AS inviterId, target_character_id AS targetCharacterId, expires_at AS expiresAt FROM guild_invites WHERE id = ?
      `);
      this.deleteGuildInviteStmt = this.database.prepare(`DELETE FROM guild_invites WHERE id = ?`);
      this.deleteExpiredInvitesStmt = this.database.prepare(`DELETE FROM guild_invites WHERE expires_at < ?`);
      this.upsertGuildVaultSlotStmt = this.database.prepare(`
        INSERT INTO guild_vault (guild_id, slot, item_id, item_name, quantity, deposited_by, deposited_at)
        VALUES (@guildId, @slot, @itemId, @itemName, @quantity, @depositedBy, @depositedAt)
        ON CONFLICT(guild_id, slot) DO UPDATE SET item_id=excluded.item_id, item_name=excluded.item_name, quantity=excluded.quantity, deposited_by=excluded.deposited_by, deposited_at=excluded.deposited_at
      `);
      this.clearGuildVaultSlotStmt = this.database.prepare(`
        DELETE FROM guild_vault WHERE guild_id = @guildId AND slot = @slot
      `);
      this.findVaultByGuildStmt = this.database.prepare(`
        SELECT slot, item_id AS itemId, item_name AS itemName, quantity, deposited_by AS depositedBy, deposited_at AS depositedAt FROM guild_vault WHERE guild_id = ? ORDER BY slot
      `);
      this.insertGuildAuditStmt = this.database.prepare(`
        INSERT INTO guild_audit (id, guild_id, actor_id, action, target_id, detail, at)
        VALUES (@id, @guildId, @actorId, @action, @targetId, @detail, @at)
      `);
      this.findAuditByGuildStmt = this.database.prepare(`
        SELECT action, actor_id AS actorId, detail, at FROM guild_audit WHERE guild_id = ? ORDER BY at DESC
      `);
      this.findFactionByCharacterStmt = this.database.prepare(`
        SELECT faction_id AS factionId, reputation FROM faction_state WHERE character_id = ?
      `);
      this.upsertFactionStateStmt = this.database.prepare(`
        INSERT INTO faction_state (character_id, faction_id, reputation)
        VALUES (@characterId, @factionId, @reputation)
        ON CONFLICT(character_id) DO UPDATE SET faction_id=excluded.faction_id, reputation=excluded.reputation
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

  // ─── Guild operations (E5) ──────────────────────────────────────────────

  createGuild(guild: GuildRow): DatabaseWriteResult {
    assertText(guild.id, 'id');
    assertText(guild.name, 'name');
    assertText(guild.tag, 'tag');
    const result = this.insertGuildStmt.run({
      id: guild.id, name: guild.name, tag: guild.tag, createdBy: guild.createdBy,
      createdAt: guild.createdAt, level: guild.level, xp: guild.xp,
      maxMembers: guild.maxMembers, bannerColor: guild.bannerColor,
    });
    return result.changes > 0 ? 'recorded' : 'duplicate';
  }

  findGuild(guildId: string): GuildRow | null {
    assertText(guildId, 'guildId');
    const row = this.findGuildStmt.get(guildId) as GuildRow | undefined;
    return row ?? null;
  }

  findGuildByName(name: string): string | null {
    assertText(name, 'name');
    const row = this.findGuildByNameStmt.get(name) as { id: string } | undefined;
    return row?.id ?? null;
  }

  findGuildByTag(tag: string): string | null {
    assertText(tag, 'tag');
    const row = this.findGuildByTagStmt.get(tag) as { id: string } | undefined;
    return row?.id ?? null;
  }

  upsertGuild(guild: GuildRow): boolean {
    assertText(guild.id, 'id');
    const result = this.upsertGuildStmt.run({
      id: guild.id, name: guild.name, tag: guild.tag, createdBy: guild.createdBy,
      createdAt: guild.createdAt, level: guild.level, xp: guild.xp,
      maxMembers: guild.maxMembers, bannerColor: guild.bannerColor,
    });
    return result.changes > 0;
  }

  upsertGuildMember(guildId: string, member: GuildMemberRow & { characterId: string }): boolean {
    assertText(guildId, 'guildId');
    assertText(member.characterId, 'characterId');
    const result = this.upsertGuildMemberStmt.run({
      guildId, characterId: member.characterId, characterName: member.characterName,
      rank: member.rank, joinedAt: member.joinedAt,
      contributedXp: member.contributedXp, contributedGold: member.contributedGold,
    });
    return result.changes > 0;
  }

  deleteGuildMember(guildId: string, characterId: string): boolean {
    assertText(guildId, 'guildId');
    assertText(characterId, 'characterId');
    const result = this.deleteGuildMemberStmt.run({ guildId, characterId });
    return result.changes > 0;
  }

  findMembersByGuild(guildId: string): GuildMemberRow[] {
    assertText(guildId, 'guildId');
    const rows = this.findMembersByGuildStmt.all(guildId) as GuildMemberRow[];
    return rows;
  }

  findMemberGuild(characterId: string): { guildId: string; rank: string; name: string } | null {
    assertText(characterId, 'characterId');
    const row = this.findMemberGuildStmt.get(characterId) as { guildId: string; rank: string; name: string } | undefined;
    return row ?? null;
  }

  createGuildInvite(invite: GuildInviteRow): string {
    assertText(invite.id, 'id');
    assertText(invite.guildId, 'guildId');
    assertText(invite.inviterId, 'inviterId');
    assertText(invite.targetCharacterId, 'targetCharacterId');
    this.createGuildInviteStmt.run({
      id: invite.id, guildId: invite.guildId, inviterId: invite.inviterId,
      targetCharacterId: invite.targetCharacterId, createdAt: Date.now(),
      expiresAt: invite.expiresAt,
    });
    return invite.id;
  }

  findGuildInvite(inviteId: string): GuildInviteRow | null {
    assertText(inviteId, 'id');
    const row = this.findGuildInviteStmt.get(inviteId) as GuildInviteRow | undefined;
    return row ?? null;
  }

  deleteGuildInvite(inviteId: string): boolean {
    assertText(inviteId, 'id');
    const result = this.deleteGuildInviteStmt.run({ id: inviteId });
    return result.changes > 0;
  }

  deleteExpiredInvites(before: number): void {
    assertTimestamp(before);
    this.deleteExpiredInvitesStmt.run(before);
  }

  upsertGuildVaultSlot(guildId: string, slot: number, item: GuildVaultRow | null): boolean {
    assertText(guildId, 'guildId');
    if (item) {
      const result = this.upsertGuildVaultSlotStmt.run({
        guildId, slot, itemId: item.itemId, itemName: item.itemName, quantity: item.quantity,
        depositedBy: item.depositedBy, depositedAt: item.depositedAt,
      });
      return result.changes > 0;
    }
    const result = this.clearGuildVaultSlotStmt.run({ guildId, slot });
    return result.changes > 0;
  }

  findVaultByGuild(guildId: string): GuildVaultRow[] {
    assertText(guildId, 'guildId');
    const rows = this.findVaultByGuildStmt.all(guildId) as GuildVaultRow[];
    return rows;
  }

  insertGuildAudit(entry: {
    guildId: string; actorId: string; action: string; targetId: string | null; detail: string; at: number;
  }): string {
    assertText(entry.guildId, 'guildId');
    assertText(entry.actorId, 'actorId');
    assertText(entry.action, 'action');
    assertText(entry.detail, 'detail');
    const id = `ga_${Date.now().toString(36)}_${(this.guildAuditSeq += 1)}`;
    this.insertGuildAuditStmt.run({
      id, guildId: entry.guildId, actorId: entry.actorId, action: entry.action,
      targetId: entry.targetId, detail: entry.detail, at: entry.at,
    });
    return id;
  }

  findAuditByGuild(guildId: string): GuildAuditRow[] {
    assertText(guildId, 'guildId');
    const rows = this.findAuditByGuildStmt.all(guildId) as GuildAuditRow[];
    return rows;
  }

  // ─── Faction state (E6) ────────────────────────────────────────────────

  findFactionByCharacter(characterId: string): { factionId: string; reputation: number } | null {
    assertText(characterId, 'characterId');
    const row = this.findFactionByCharacterStmt.get(characterId) as { factionId: string; reputation: number } | undefined;
    return row ?? null;
  }

  upsertFactionState(characterId: string, factionId: string, reputation: number): boolean {
    assertText(characterId, 'characterId');
    assertText(factionId, 'factionId');
    if (!Number.isSafeInteger(reputation)) return false;
    const result = this.upsertFactionStateStmt.run({ characterId, factionId, reputation });
    return result.changes > 0;
  }

  // ─── E25: durable one-time easter-egg claims (survive restarts) ────────────
  /** Atomically claims an egg for an account. True only for the first claim. */
  claimEgg(accountId: string, eggId: string, now: number = Date.now()): boolean {
    assertText(accountId, 'accountId');
    assertText(eggId, 'eggId');
    const info = this.database
      .prepare('INSERT OR IGNORE INTO easter_eggs_claimed (account_id, egg_id, claimed_at) VALUES (?, ?, ?)')
      .run(accountId, eggId, now);
    return info.changes > 0;
  }

  hasClaimedEgg(accountId: string, eggId: string): boolean {
    assertText(accountId, 'accountId');
    assertText(eggId, 'eggId');
    const row = this.database
      .prepare('SELECT 1 FROM easter_eggs_claimed WHERE account_id = ? AND egg_id = ?')
      .get(accountId, eggId);
    return row !== undefined;
  }

  /** Releases a claim (only on a failed reward, so a retry is possible). */
  releaseEggClaim(accountId: string, eggId: string): void {
    assertText(accountId, 'accountId');
    assertText(eggId, 'eggId');
    this.database
      .prepare('DELETE FROM easter_eggs_claimed WHERE account_id = ? AND egg_id = ?')
      .run(accountId, eggId);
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
