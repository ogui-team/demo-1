import { describe, expect, it } from 'vitest';
import { PersistentLedger } from '../../server/src/gameplay/LedgerFile';
import type { LedgerEntry } from '../../server/src/gameplay/BalanceAndLedger';

function memFs() {
  const files = new Map<string, string>();
  return {
    files,
    readText: (p: string) => files.get(p) ?? null,
    appendText: (p: string, line: string) => { files.set(p, (files.get(p) ?? '') + line); },
  };
}

const entry = (txId: string, goldCreated = 100): LedgerEntry => ({
  txId, kind: 'gold_created', amount: goldCreated, goldCreated, goldSunk: 0, accountId: 'p1', at: 1,
});

describe('PersistentLedger (E16)', () => {
  it('appends to ledger.ndjson and dedupes within the process', () => {
    const fs = memFs();
    const ledger = new PersistentLedger('/data/ledger.ndjson', fs);
    expect(ledger.record(entry('tx1')).ok).toBe(true);
    const dup = ledger.record(entry('tx1'));
    expect(dup.duplicate).toBe(true);
    expect(ledger.totals.goldCreated).toBe(100); // not 200
    expect(fs.files.get('/data/ledger.ndjson')!.trim().split('\n').length).toBe(1);
  });

  it('replays txIds from disk so redelivery after a restart is a no-op', () => {
    const fs = memFs();
    // A previous process already wrote tx1.
    fs.files.set('/data/ledger.ndjson', JSON.stringify(entry('tx1')) + '\n');
    const ledger = new PersistentLedger('/data/ledger.ndjson', fs);
    const redelivery = ledger.record(entry('tx1'));
    expect(redelivery.duplicate).toBe(true);
    expect(ledger.totals.count).toBe(1);
    // A new tx still applies.
    expect(ledger.record(entry('tx2', 50)).ok).toBe(true);
    expect(ledger.totals.goldCreated).toBe(150);
  });

  it('skips a partial trailing line from a crash', () => {
    const fs = memFs();
    const partial = '{"txId":"tx2"'; // truncated: no closing brace/quote pair
    fs.files.set('/data/ledger.ndjson', JSON.stringify(entry('tx1')) + '\n' + partial);
    const ledger = new PersistentLedger('/data/ledger.ndjson', fs);
    expect(ledger.record(entry('tx3', 7)).ok).toBe(true);
    expect(ledger.totals.count).toBe(2); // tx1 + tx3, partial skipped
  });
});
