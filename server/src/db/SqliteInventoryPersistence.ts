/**
 * SQLite persistence for live inventory snapshots.
 *
 * The manager (`InventoryManager`) is the only writer; this class is the sink.
 * Keeping the JSON opaque here is deliberate: the grid schema is owned by
 * `GridInventory`, and a SQL translation would be a second parser of it.
 *
 * Lazy: the database is opened on the first load/save, not at import, so a test
 * that imports the module does not inherit a live file handle.
 */

import { getAccountDatabase } from './accountDatabase';
import type { SQLiteAccountDatabase } from './SQLiteAccountDatabase';
import type { InventoryPersistencePort } from '../system/InventoryManager';

export class SqliteInventoryPersistence implements InventoryPersistencePort {
  /**
   * @param database Injectable for tests; production uses the process singleton.
   */
  constructor(private database: SQLiteAccountDatabase | null = null) {}

  private get db(): SQLiteAccountDatabase {
    this.database ??= getAccountDatabase();
    return this.database;
  }

  load(playerId: string): string | null {
    return this.db.loadInventorySnapshot(playerId)?.gridJson ?? null;
  }

  save(playerId: string, json: string): void {
    this.db.saveInventorySnapshot({
      inventoryId: playerId,
      gridJson: json,
      gridVersion: 1,
      updatedAt: Date.now(),
    });
  }
}