import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BALANCE_OVERRIDES,
  TransactionLedger,
  validateBalanceOverrides,
} from '../../server/src/gameplay/BalanceAndLedger';
import { runEconomySim } from '../../server/src/gameplay/EconomySim';

describe('validateBalanceOverrides', () => {
  it('accepts the defaults and rejects negative/invalid values', () => {
    expect(validateBalanceOverrides(DEFAULT_BALANCE_OVERRIDES).ok).toBe(true);
    expect(validateBalanceOverrides({ ...DEFAULT_BALANCE_OVERRIDES, goldRateScale: -1 }).reason).toBe('negative_goldRateScale');
    expect(validateBalanceOverrides({ ...DEFAULT_BALANCE_OVERRIDES, ahFeeRate: 1.5 }).reason).toBe('rate_gt_1_ahFeeRate');
    expect(validateBalanceOverrides({ ...DEFAULT_BALANCE_OVERRIDES, dropRateScale: NaN }).reason).toBe('not_finite_dropRateScale');
    expect(validateBalanceOverrides({ ...DEFAULT_BALANCE_OVERRIDES, bossHpScale: undefined }).reason).toBe('missing_bossHpScale');
    expect(validateBalanceOverrides(null).ok).toBe(false);
  });
});

describe('TransactionLedger', () => {
  it('blocks duplicate txIds and never double-counts gold', () => {
    const ledger = new TransactionLedger();
    const entry = { txId: 'tx1', kind: 'gold_created' as const, amount: 100, goldCreated: 100, goldSunk: 0, accountId: 'p1', at: 1 };
    expect(ledger.record(entry).ok).toBe(true);
    const dup = ledger.record(entry);
    expect(dup.ok).toBe(false);
    expect(dup.duplicate).toBe(true);
    expect(ledger.totals.goldCreated).toBe(100); // not 200
    expect(ledger.size).toBe(1);
  });

  it('counts gold_sunk separately and is append-only', () => {
    const ledger = new TransactionLedger();
    ledger.record({ txId: 'a', kind: 'gold_created', amount: 50, goldCreated: 50, goldSunk: 0, accountId: 'p1', at: 1 });
    ledger.record({ txId: 'b', kind: 'gold_sunk', amount: 20, goldCreated: 0, goldSunk: 20, accountId: 'p1', at: 2 });
    expect(ledger.totals).toEqual({ goldCreated: 50, goldSunk: 20, count: 2 });
  });
});

describe('EconomySim', () => {
  it('is deterministic under a fixed seed', () => {
    const a = runEconomySim({ kills: 1000, runs: 50, seed: 42 });
    const b = runEconomySim({ kills: 1000, runs: 50, seed: 42 });
    expect(a.goldCreated).toBe(b.goldCreated);
    expect(a.rarityCounts).toEqual(b.rarityCounts);
  });

  it('runs a full 10k kill / 500 run scenario within budget and reports rarity', () => {
    const r = runEconomySim({ kills: 10000, runs: 500, seed: 7 });
    expect(r.goldCreated).toBeGreaterThan(0);
    expect(r.rarityCounts.common).toBeGreaterThan(r.rarityCounts.unique);
    expect(r.durationMs).toBeLessThan(3000);
    expect(r.killsPerHour).toBeGreaterThan(0);
  });

  it('scales gold with goldRateScale', () => {
    const base = runEconomySim({ kills: 1000, runs: 50, seed: 3 });
    const double = runEconomySim({ kills: 1000, runs: 50, seed: 3, goldRateScale: 2 });
    expect(double.goldCreated).toBeCloseTo(base.goldCreated * 2, 6);
  });
});
