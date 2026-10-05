// File: server/src/auth/record-store.ts
//
// ONE WRITER FOR EVERY JSON RECORD FILE THIS SERVER OWNS
// ======================================================
// `InventoryManager` writes `<data>/inventories/<playerId>_inventory.json`. This file is
// for everything else that has to survive a restart: user identities, sessions, characters.
//
// WHY IT IS HERE AND NOT IN EACH STORE
// ------------------------------------
// Three stores now persist. Each one grew its own `fs.writeFileSync` + `try/catch`, and the
// first version of each store used `JSON.parse(readFileSync())` with no validation at all —
// so a hand-edited or half-written file became a `Map` of whatever was in it, and the very
// first `.get()` returned an object with missing fields that no type checker had ever seen.
// One writer, one validation call site, one atomic replace.
//
// WHY ATOMIC, AND WHY IT MATTERS MORE THAN IT LOOKS
// ---------------------------------------------------
// `writeFileSync` truncates first. A process killed between the truncate and the last write
// leaves a file that is a PREFIX of valid JSON, which `JSON.parse` rejects — so the next
// boot loses every record in it. The write is therefore: temp file in the same directory,
// then `renameSync`, which is atomic within a filesystem. A reader either sees the old
// complete file or the new complete file, never a prefix.
//
// The temp file is written in the SAME directory rather than the OS temp dir because
// `renameSync` is only atomic within one filesystem, and a cross-device rename is a copy.
//
// WHY READ FAILURES ARE LOGGED, NOT SWALLOWED
// -------------------------------------------
// A corrupt file means somebody's account is about to be re-minted under a new id, and their
// inventory — keyed on that id — becomes unreachable. That is the same silent class of
// damage as the `dist/` deletion this package already guards against, arrived at from the
// other direction. It cannot be prevented here (the file could be truncated by anything) but
// it can be MADE VISIBLE, which is the part that was missing: a `catch { return null }` turns
// "the identity database is broken" into "that account does not exist", and the difference
// is the whole investigation.
//
// NO NEW DEPENDENCY
// -----------------
// The handoff noted that `server/package.json` has only `express` and `ws`. That is not a gap
// to fill with a database — `InventoryManager` already established JSON files under
// `resolveServerDataPath` as this codebase's persistence mechanism, and adding a second one
// for a different table would be the duplicate-mapping-ownership bug in a different costume.
// Same mechanism, same directory discipline, same `dist/` guard, no new failure surface.

import * as fs from 'fs';
import * as path from 'path';
import { resolveServerDataPath } from '../system/DataPaths';

/**
 * Absolute path to a JSON record file under the server data root.
 *
 * Routed through `resolveServerDataPath`, never `path.resolve(__dirname, …)`. That function
 * creates the directory AND throws when the result lands inside a build output — which is the
 * check that stopped `npm run build` from eating player inventories. A third store that built
 * its own path would be the same regression with a new filename.
 */
export function resolveRecordFile(...segments: string[]): string {
  return path.join(resolveServerDataPath(...segments.slice(0, -1)), segments[segments.length - 1]);
}

export interface RecordFileCodec<T> {
  /** What to do with a parsed-but-unusable record. */
  onInvalid: (reason: string, raw: unknown) => void;
  /**
   * Coerce one raw entry to a record, or null to reject it.
   *
   * MUST reject rather than repair. This is the boundary where a hand-edited file stops being
   * trusted, and a store that fills in defaults here would silently rewrite a player's account
   * the next time it saved.
   */
  parse: (raw: unknown) => T | null;
}

export interface LoadedRecords<T> {
  records: T[];
  /** Entries that existed on disk and were rejected. Never silently zero. */
  rejected: number;
}

/**
 * Read a JSON array file, validating every entry.
 *
 * A missing file is an empty list — that is a first boot, not an error. A file that exists
 * but will not parse is an ERROR, reported, and treated as empty; continuing with the records
 * we could read is better than refusing to serve anybody, and the log line is what makes the
 * difference diagnosable rather than a mystery.
 */
export function loadRecords<T>(file: string, codec: RecordFileCodec<T>, label: string): LoadedRecords<T> {
  let raw: string;
  try {
    if (!fs.existsSync(file)) {
      return { records: [], rejected: 0 };
    }
    raw = fs.readFileSync(file, 'utf-8');
  } catch (error) {
    console.error(`[${label}] Could not read ${file}: ${(error as Error).message}. Starting empty — records in this file are NOT recoverable.`);
    return { records: [], rejected: 0 };
  }

  // An empty file is what an interrupted pre-atomic write leaves behind, and it is also what a
  // `touch`ed file looks like. Neither is a parse failure worth a scary log line.
  if (raw.trim().length === 0) {
    return { records: [], rejected: 0 };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    console.error(`[${label}] ${file} is not valid JSON: ${(error as Error).message}. Starting empty — records in this file are NOT recoverable.`);
    return { records: [], rejected: 0 };
  }

  if (!Array.isArray(parsed)) {
    console.error(`[${label}] ${file} is not an array of records. Starting empty.`);
    return { records: [], rejected: 0 };
  }

  const records: T[] = [];
  let rejected = 0;
  for (const entry of parsed) {
    const record = codec.parse(entry);
    if (record === null) {
      rejected += 1;
      codec.onInvalid('rejected an unreadable record', entry);
      continue;
    }
    records.push(record);
  }

  if (rejected > 0) {
    console.error(`[${label}] ${rejected} of ${parsed.length} records in ${file} were unreadable and will be LOST on the next save.`);
  }
  return { records, rejected };
}

/**
 * Write a file through a temp file and an atomic rename.
 *
 * EXTRACTED so there is exactly ONE atomic writer in this server. `FrontierWorldPersistence`
 * needs the same guarantee for a single snapshot object rather than an array of records, and a
 * second hand-rolled temp-file dance would be the duplicate-ownership bug in a different costume
 * — the failure being invisible until a crash truncated somebody's world.
 *
 * THROWS on failure. Every caller logs and continues: a store that swallowed a write error would
 * keep serving from memory and report success, and the in-memory copy and the disk copy would
 * diverge with nothing saying so.
 */
export function writeFileAtomic(file: string, contents: string, label: string): void {
  const directory = path.dirname(file);
  if (!fs.existsSync(directory)) {
    fs.mkdirSync(directory, { recursive: true });
  }

  const temporary = `${file}.tmp`;
  try {
    fs.writeFileSync(temporary, contents, 'utf-8');
    fs.renameSync(temporary, file);
  } catch (error) {
    // The temp file is the only thing that can be half-written, so it is the only thing worth
    // removing. The real file was never opened for writing.
    try {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    } catch {
      // Nothing to do: the real file is untouched and a stale `.tmp` is harmless.
    }
    console.error(`[${label}] Save error for ${file}: ${(error as Error).message}`);
    throw error;
  }
}

/**
 * Write records atomically.
 *
 * THROWS on failure. Every caller is a `save()` inside a `try/catch` that logs, because a store
 * that swallowed a write error would keep serving from memory and report success — the
 * in-memory copy and the disk copy would diverge with nothing saying so.
 */
export function saveRecords<T>(file: string, records: readonly T[], label: string): void {
  writeFileAtomic(file, JSON.stringify(records, null, 2), label);
}
