/**
 * One-time import: legacy `characters.json` -> SQLite `character_sheets`.
 *
 * WHY THIS IS A FUNCTION AND NOT A BOOT STEP
 * ------------------------------------------
 * The import must never run implicitly on every boot: a server that silently
 * re-imported would resurrect deleted characters and race its own writes. It is
 * an explicit, idempotent operation with a caller that decides when.
 *
 * Idempotent by `characterId`: a sheet already in SQLite is skipped unless
 * `force` is set. `force` is the explicit "the file is the truth" override, and
 * it is the only way an existing sheet is replaced.
 */

import { FileCharacterStore, SqliteCharacterStore } from './character-store';

export interface CharacterImportResult {
  /** Sheets written to SQLite. */
  imported: number;
  /** Sheets already present and left alone. */
  skipped: number;
  /** Sheets read from the file. */
  total: number;
}

export interface CharacterImportOptions {
  fileStore?: FileCharacterStore;
  sqliteStore?: SqliteCharacterStore;
  /** Replace sheets that already exist in SQLite. */
  force?: boolean;
}

export function importFileCharacterStore(options: CharacterImportOptions = {}): CharacterImportResult {
  const fileStore = options.fileStore ?? new FileCharacterStore();
  const sqliteStore = options.sqliteStore ?? new SqliteCharacterStore();

  fileStore.hydrate();
  sqliteStore.hydrate();

  const existing = new Set(sqliteStore.all().map((record) => record.characterId));
  let imported = 0;
  let skipped = 0;

  for (const record of fileStore.all()) {
    if (!options.force && existing.has(record.characterId)) {
      skipped += 1;
      continue;
    }
    sqliteStore.importRecord(record);
    existing.add(record.characterId);
    imported += 1;
  }

  const result: CharacterImportResult = { imported, skipped, total: imported + skipped };
  console.log(
    `[CharacterStore] Import complete: ${result.imported} imported, ${result.skipped} already present (${result.total} file record(s)).`,
  );
  return result;
}