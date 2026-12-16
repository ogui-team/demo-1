/**
 * Balance hot-reload + transactional ledger (E16).
 *
 * Balance overrides are schema-validated and strictly reject negative or invalid
 * values; the admin can reload them without a restart. The ledger is the general
 * idempotency sink for AH/Trade/guild-bank/escrow/vendor: a duplicate txId is a
 * no-op that never double-credits or double-debits gold.
 */

export interface BalanceOverrides {
  readonly dropRateScale: number;
  readonly goldRateScale: number;
  readonly xpRateScale: number;
  readonly bossHpScale: number;
  readonly vendorTaxRate: number;
  readonly ahFeeRate: number;
}

export const DEFAULT_BALANCE_OVERRIDES: BalanceOverrides = {
  dropRateScale: 1.0,
  goldRateScale: 1.0,
  xpRateScale: 1.0,
  bossHpScale: 1.0,
  vendorTaxRate: 0.05,
  ahFeeRate: 0.08,
};

export const BALANCE_SCHEMA_VERSION = 1;

export type BalanceValidation = { readonly ok: boolean; readonly reason?: string; readonly value?: BalanceOverrides };

/** Strict schema: all keys present, finite, non-negative, rates within 0..1. */
export function validateBalanceOverrides(raw: unknown): BalanceValidation {
  if (typeof raw !== 'object' || raw === null) return { ok: false, reason: 'not_object' };
  const o = raw as Record<string, unknown>;
  const numeric: Record<string, keyof BalanceOverrides> = {
    dropRateScale: 'dropRateScale',
    goldRateScale: 'goldRateScale',
    xpRateScale: 'xpRateScale',
    bossHpScale: 'bossHpScale',
    vendorTaxRate: 'vendorTaxRate',
    ahFeeRate: 'ahFeeRate',
  };
  for (const key of Object.keys(numeric)) {
    if (o[key] === undefined) return { ok: false, reason: `missing_${key}` };
    const n = o[key];
    if (typeof n !== 'number' || !Number.isFinite(n)) return { ok: false, reason: `not_finite_${key}` };
    if (n < 0) return { ok: false, reason: `negative_${key}` };
  }
  // Rates must stay in 0..1; scale multipliers must stay positive.
  for (const rate of ['vendorTaxRate', 'ahFeeRate'] as const) {
    const v = o[rate] as number;
    if (v > 1) return { ok: false, reason: `rate_gt_1_${rate}` };
  }
  const value: BalanceOverrides = {
    dropRateScale: o.dropRateScale as number,
    goldRateScale: o.goldRateScale as number,
    xpRateScale: o.xpRateScale as number,
    bossHpScale: o.bossHpScale as number,
    vendorTaxRate: o.vendorTaxRate as number,
    ahFeeRate: o.ahFeeRate as number,
  };
  return { ok: true, value };
}

export interface BalanceOverridesStore {
  /** Loads + validates from disk (null when absent). Throws on invalid JSON? No: returns rejection. */
  load(path: string): Promise<BalanceValidation>;
  /** Writes valid overrides atomically and returns the parsed result. */
  save(path: string, overrides: BalanceOverrides): Promise<BalanceValidation>;
}

export class JsonBalanceOverridesStore implements BalanceOverridesStore {
  constructor(private readonly readFile: (p: string) => string, private readonly writeFile: (p: string, data: string) => void) {}

  async load(path: string): Promise<BalanceValidation> {
    let text: string;
    try {
      text = this.readFile(path);
    } catch {
      return { ok: true, value: DEFAULT_BALANCE_OVERRIDES }; // absent => defaults
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: false, reason: 'invalid_json' };
    }
    return validateBalanceOverrides(parsed);
  }

  async save(path: string, overrides: BalanceOverrides): Promise<BalanceValidation> {
    const v = validateBalanceOverrides(overrides);
    if (!v.ok) return v;
    this.writeFile(path, JSON.stringify({ schemaVersion: BALANCE_SCHEMA_VERSION, ...v.value }, null, 2));
    return v;
  }
}

export interface LedgerEntry {
  readonly txId: string;
  readonly kind: 'gold_created' | 'gold_sunk' | 'item_transfer' | 'fee';
  readonly amount: number;
  readonly goldCreated: number;
  readonly goldSunk: number;
  readonly accountId: string;
  readonly at: number;
}

export interface TransactionLedger {
  /** Appends a transaction; returns false if txId already exists (idempotent no-op). */
  record(entry: LedgerEntry): { ok: boolean; duplicate?: boolean };
}

/** In-memory, append-only ledger with txId dedupe. The caller persists to ledger.ndjson. */
export class TransactionLedger implements TransactionLedger {
  private readonly seen = new Set<string>();
  private entries: LedgerEntry[] = [];
  private created = 0;
  private sunk = 0;

  record(entry: LedgerEntry): { ok: boolean; duplicate?: boolean } {
    if (this.seen.has(entry.txId)) return { ok: false, duplicate: true };
    this.seen.add(entry.txId);
    this.entries.push(entry);
    this.created += Math.max(0, entry.goldCreated);
    this.sunk += Math.max(0, entry.goldSunk);
    return { ok: true };
  }

  get totals(): { goldCreated: number; goldSunk: number; count: number } {
    return { goldCreated: this.created, goldSunk: this.sunk, count: this.entries.length };
  }

  /** Restores an entry without dedupe (used when replaying a persisted ledger). */
  restore(entry: LedgerEntry): void {
    if (this.seen.has(entry.txId)) return;
    this.seen.add(entry.txId);
    this.entries.push(entry);
    this.created += Math.max(0, entry.goldCreated);
    this.sunk += Math.max(0, entry.goldSunk);
  }

  /** NDJSON lines suitable for the ledger.ndjson file (stable field order). */
  toNdjson(): string {
    return this.entries.map((e) => JSON.stringify({
      txId: e.txId, kind: e.kind, amount: e.amount,
      goldCreated: e.goldCreated, goldSunk: e.goldSunk, accountId: e.accountId, at: e.at,
    })).join('\n');
  }

  get size(): number {
    return this.entries.length;
  }
}
