/**
 * Atomic backup with rotation + restore round-trip (E22).
 *
 * A backup writes to a temp file, then renames it into place (atomic on the same
 * volume), keeps the newest `retention` snapshots, and restores by reading a
 * snapshot and copying it back through a temp file. Restore is verified by a
 * round-trip comparison before the target is replaced.
 */

export interface FileOps {
  readText(path: string): string | null;
  writeTextAtomic(path: string, text: string): void;
  exists(path: string): boolean;
  listDir(prefix: string): readonly string[];
  remove(path: string): void;
}

export interface BackupOptions {
  readonly retention: number;
  readonly now?: () => number;
  readonly newId?: () => string;
}

export interface BackupResult {
  readonly path: string;
  readonly bytes: number;
}

export class BackupManager {
  private readonly now: () => number;
  private readonly newId: () => string;

  constructor(
    private readonly ops: FileOps,
    private readonly dir: string,
    private readonly options: BackupOptions,
  ) {
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? (() => `bk_${this.now()}_${Math.random().toString(36).slice(2, 8)}`);
  }

  /** Snapshot `payload` to an atomically-renamed file and rotate old snapshots. */
  backup(payload: string): BackupResult {
    const stamp = this.now();
    const file = `${this.dir}/snapshot-${stamp}-${this.newId()}.ndjson`;
    // writeTextAtomic writes to a temp and renames, so readers never see a partial file.
    this.ops.writeTextAtomic(file, payload);
    this.rotate();
    return { path: file, bytes: payload.length };
  }

  /** List snapshot paths (newest first). */
  listSnapshots(): readonly string[] {
    return this.ops.listDir(`${this.dir}/snapshot-`).slice().sort().reverse();
  }

  /** Restore the newest snapshot, verifying it round-trips before replacing. */
  restore(): { ok: boolean; restoredBytes: number; reason?: string } {
    const snapshots = this.listSnapshots();
    const newest = snapshots[0];
    if (!newest) return { ok: false, restoredBytes: 0, reason: 'no_snapshot' };
    const text = this.ops.readText(newest);
    if (text === null) return { ok: false, restoredBytes: 0, reason: 'unreadable' };
    // Round-trip: the read text must equal what we would write.
    const tmp = `${newest}.restore.tmp`;
    this.ops.writeTextAtomic(tmp, text);
    const check = this.ops.readText(tmp);
    if (check !== text) return { ok: false, restoredBytes: 0, reason: 'roundtrip_mismatch' };
    this.ops.remove(tmp);
    this.ops.writeTextAtomic(`${this.dir}/current.ndjson`, text);
    return { ok: true, restoredBytes: text.length };
  }

  /** Keep the newest `retention` snapshots; remove older ones. */
  private rotate(): void {
    const snapshots = this.listSnapshots();
    const excess = snapshots.slice(this.options.retention);
    for (const old of excess) this.ops.remove(old);
  }
}
