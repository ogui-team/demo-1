/**
 * The process-wide SQLite account database.
 *
 * WHY A SINGLETON HERE AND NOT A GLOBAL
 * ------------------------------------
 * `better-sqlite3` opens a file handle; two `SQLiteAccountDatabase` instances
 * pointed at the same file would be two writers with two caches, which is the
 * dual-writer bug this module exists to prevent. The singleton is the one
 * handle; tests get `resetAccountDatabaseForTests` so they never inherit a
 * previous suite's file.
 */

import * as path from 'node:path';
import { resolveServerDataPath } from '../system/DataPaths';
import { SQLiteAccountDatabase } from './SQLiteAccountDatabase';

let instance: SQLiteAccountDatabase | null = null;

export function getAccountDatabase(): SQLiteAccountDatabase {
  if (!instance) {
    const file = path.join(resolveServerDataPath('accounts'), 'accounts.sqlite');
    instance = new SQLiteAccountDatabase(file);
  }
  return instance;
}

/** Test-only: close the handle so the next call reopens it. */
export function resetAccountDatabaseForTests(): void {
  instance?.close();
  instance = null;
}