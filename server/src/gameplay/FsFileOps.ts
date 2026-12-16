/**
 * Filesystem FileOps for BackupRestore/PersistentLedger (server).
 *
 * Synchronous, atomic-write where it matters (backup writes tmp then renames;
 * ledger appends a single line). Keeps the persistence layer injectable/tested.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { FileOps } from './BackupRestore';

export class FsFileOps implements FileOps {
  readText(p: string): string | null {
    try {
      return fs.readFileSync(p, 'utf8');
    } catch {
      return null;
    }
  }

  writeTextAtomic(p: string, text: string): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = `${p}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, p);
  }

  exists(p: string): boolean {
    return fs.existsSync(p);
  }

  listDir(prefix: string): readonly string[] {
    try {
      return fs.readdirSync(prefix).map((name) => path.join(prefix, name));
    } catch {
      return [];
    }
  }

  remove(p: string): void {
    try {
      fs.rmSync(p, { force: true });
    } catch {
      // ignore: a missing file is already removed
    }
  }

  appendText(p: string, text: string): void {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.appendFileSync(p, text);
  }
}
