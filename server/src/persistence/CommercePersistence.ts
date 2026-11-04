import * as path from 'node:path';
import Database = require('better-sqlite3');
import { resolveServerDataPath } from '../system/DataPaths';
import { CommerceLedgerStore } from './CommerceLedgerStore';

let database: Database.Database | null = null;
let store: CommerceLedgerStore | null = null;
let activePath: string | null = null;

export function createCommerceLedgerDatabase(databasePath: string): Database.Database {
  return new Database(databasePath);
}

export function openCommerceLedgerStore(databasePath?: string): CommerceLedgerStore {
  const resolvedPath = databasePath ?? path.join(resolveServerDataPath('commerce'), 'commerce.sqlite');
  if (store) {
    if (activePath !== resolvedPath) {
      throw new Error('[CommercePersistence] The ledger is already open at a different path');
    }
    return store;
  }

  const openedDatabase = createCommerceLedgerDatabase(resolvedPath);
  try {
    const openedStore = new CommerceLedgerStore(openedDatabase);
    database = openedDatabase;
    store = openedStore;
    activePath = resolvedPath;
    return openedStore;
  } catch (error) {
    openedDatabase.close();
    throw error;
  }
}

export function closeCommerceLedgerStore(): void {
  if (!database) return;
  database.close();
  database = null;
  store = null;
  activePath = null;
}
