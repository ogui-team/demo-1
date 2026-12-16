/**
 * E16: persistent transactional ledger (server).
 *
 * `TransactionLedger` (in-memory, txId-idempotent) is mirrored to `ledger.ndjson`
 * so a restart cannot double-apply a transaction: on load the txIds are replayed
 * into the dedupe set, and each record appends one NDJSON line (append-only).
 * A crash may leave a partial trailing line, which is skipped on load rather than
 * corrupting the set.
 */

import { TransactionLedger, type LedgerEntry } from './BalanceAndLedger';

export interface LedgerFileDeps {
  readonly readText: (path: string) => string | null;
  readonly appendText: (path: string, line: string) => void;
}

export class PersistentLedger {
  private readonly ledger = new TransactionLedger();
  private readonly knownTxIds = new Set<string>();

  constructor(
    private readonly path: string,
    private readonly deps: LedgerFileDeps,
  ) {
    this.replay();
  }

  private replay(): void {
    const text = this.deps.readText(this.path);
    if (!text) return;
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const entry = JSON.parse(trimmed) as LedgerEntry;
        if (entry && typeof entry.txId === 'string') {
          this.knownTxIds.add(entry.txId);
          this.ledger.restore(entry);
        }
      } catch {
        // Partial trailing line from a crash: skip it, never corrupt the set.
      }
    }
  }

  /**
   * Appends a transaction. Returns false if the txId was already applied (in
   * this process or in a previous one, per the replayed set) — so redelivery
   * after a restart is a no-op.
   */
  record(entry: LedgerEntry): { ok: boolean; duplicate?: boolean } {
    if (this.knownTxIds.has(entry.txId)) return { ok: false, duplicate: true };
    const result = this.ledger.record(entry);
    if (!result.ok) return result; // in-memory dedupe (shouldn't hit after replay)
    this.knownTxIds.add(entry.txId);
    this.deps.appendText(this.path, JSON.stringify({
      txId: entry.txId, kind: entry.kind, amount: entry.amount,
      goldCreated: entry.goldCreated, goldSunk: entry.goldSunk,
      accountId: entry.accountId, at: entry.at,
    }) + '\n');
    return { ok: true };
  }

  get totals() {
    return this.ledger.totals;
  }

  /** Flush barrier: appends are synchronous, but this exists for a clean shutdown hook. */
  flush(): void {
    // appendText is synchronous in the file-backed implementation; the barrier is
    // a no-op seam so a future buffering sink can be flushed here.
  }
}
