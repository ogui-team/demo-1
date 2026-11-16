import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  COMMERCE_LEDGER_SCHEMA_VERSION,
  CommerceLedgerStore,
  migrateCommerceLedger,
} from '../../server/src/persistence/CommerceLedgerStore';
import { createCommerceLedgerDatabase } from '../../server/src/persistence/CommercePersistence';

describe('CommerceLedgerStore', () => {
  let database: ReturnType<typeof createCommerceLedgerDatabase> | undefined;
  let temporaryDirectory: string | undefined;

  afterEach(() => {
    database?.close();
    database = undefined;
    if (temporaryDirectory) {
      fs.rmSync(temporaryDirectory, { recursive: true, force: true });
      temporaryDirectory = undefined;
    }
  });

  function createStore(): CommerceLedgerStore {
    database = createCommerceLedgerDatabase(':memory:');
    return new CommerceLedgerStore(database);
  }

  function createFileBackedStore(): CommerceLedgerStore {
    temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'commerce-ledger-'));
    database = createCommerceLedgerDatabase(path.join(temporaryDirectory, 'commerce.sqlite'));
    return new CommerceLedgerStore(database);
  }

  function capture(store: CommerceLedgerStore) {
    return store.recordCapture({
      provider: 'stripe',
      eventId: 'evt_capture_1',
      paymentId: 'pi_1',
      ownerUserId: 'usr_1',
      productId: 'cosmetic_blue',
      amountMinor: 499,
      currency: 'EUR',
      occurredAt: 1_000,
    });
  }

  it('migrates schema idempotently and enables WAL for file-backed databases', () => {
    createFileBackedStore();
    migrateCommerceLedger(database!);
    migrateCommerceLedger(database!);

    expect(database!.prepare('SELECT version FROM schema_migrations ORDER BY version').all())
      .toEqual([{ version: 1 }, { version: 2 }, { version: 3 }]);
    expect(database!.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(database!.prepare('SELECT name FROM sqlite_master WHERE type = ? AND name = ?')
      .get('table', 'financial_ledger_entries')).toBeDefined();
  });

  // REGRESSION (npm run dev died on every start after the first): migration 3 shipped
  // while the guard above still read `> 2`. A fresh database therefore applied 1-3 and
  // committed version 3, and the NEXT boot rejected the database the previous boot had
  // just written. The reopen is the case that fails when the ceiling is a hand-kept
  // number instead of the maximum of the migration list.
  it('reopens a database already migrated to the newest version', () => {
    temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'commerce-ledger-'));
    const databasePath = path.join(temporaryDirectory, 'commerce.sqlite');

    database = createCommerceLedgerDatabase(databasePath);
    new CommerceLedgerStore(database);
    database.close();

    database = createCommerceLedgerDatabase(databasePath);
    expect(() => new CommerceLedgerStore(database!)).not.toThrow();
    expect(database.prepare('SELECT MAX(version) AS version FROM schema_migrations').get())
      .toEqual({ version: COMMERCE_LEDGER_SCHEMA_VERSION });
    expect(database.prepare('SELECT name FROM sqlite_master WHERE type = ? AND name = ?')
      .get('table', 'commerce_reconciliation_drift')).toBeDefined();
  });

  it('refuses to open a database created by a newer schema version', () => {
    database = createCommerceLedgerDatabase(':memory:');
    database.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
      INSERT INTO schema_migrations (version, applied_at) VALUES (${COMMERCE_LEDGER_SCHEMA_VERSION + 1}, 1);
    `);

    expect(() => migrateCommerceLedger(database!))
      .toThrow(/newer than this server supports/);
  });

  it('records a captured payment once and grants the cosmetic entitlement atomically', () => {
    const store = createStore();

    expect(capture(store)).toBe('recorded');
    expect(capture(store)).toBe('duplicate');
    expect(store.hasCosmetic('usr_1', 'cosmetic_blue')).toBe(true);
    expect(database!.prepare('SELECT COUNT(*) AS count FROM financial_ledger_entries')
      .get()).toEqual({ count: 1 });
  });

  it('lists owned cosmetics and persists only an owned equipped product', () => {
    const store = createStore();
    capture(store);

    expect(store.listOwnedCosmetics('usr_1')).toEqual(['cosmetic_blue']);
    expect(store.listOwnedCosmetics('usr_other')).toEqual([]);
    expect(store.getEquippedCosmetic('usr_1')).toBeNull();
    expect(store.setEquippedCosmetic('usr_1', 'cosmetic_other')).toBe(false);
    expect(store.setEquippedCosmetic('usr_1', 'cosmetic_blue')).toBe(true);
    expect(store.getEquippedCosmetic('usr_1')).toBe('cosmetic_blue');
    expect(store.setEquippedCosmetic('usr_1', null)).toBe(true);
    expect(store.getEquippedCosmetic('usr_1')).toBeNull();
  });

  it('stops returning an equipped cosmetic after its entitlement is revoked', () => {
    const store = createStore();
    capture(store);
    expect(store.setEquippedCosmetic('usr_1', 'cosmetic_blue')).toBe(true);
    expect(store.recordRefund({
      provider: 'stripe',
      eventId: 'evt_refund_equipped',
      paymentId: 'pi_1',
      amountMinor: 499,
      currency: 'EUR',
      occurredAt: 2_000,
      fullRefund: true,
    })).toBe('recorded');
    expect(store.getEquippedCosmetic('usr_1')).toBeNull();
  });

  it('binds provider orders to the account, product and server price before approval', () => {
    const store = createStore();
    const order = {
      provider: 'paypal' as const,
      orderId: 'ORDER-1',
      ownerUserId: 'usr_1',
      productId: 'cosmetic_blue',
      amountMinor: 499,
      currency: 'EUR',
      createdAt: 1_000,
    };

    expect(store.registerCheckoutOrder(order)).toBe('recorded');
    expect(store.registerCheckoutOrder(order)).toBe('duplicate');
    expect(store.getCheckoutOrder('paypal', 'ORDER-1')).toEqual(order);
    expect(() => store.registerCheckoutOrder({
      ...order,
      ownerUserId: 'usr_other',
    })).toThrow(/different details/);
  });

  it('treats a separately delivered capture for the same payment as idempotent and rejects mismatched details', () => {
    const store = createStore();
    capture(store);

    expect(store.recordCapture({
      provider: 'stripe',
      eventId: 'evt_capture_delivered_via_second_path',
      paymentId: 'pi_1',
      ownerUserId: 'usr_1',
      productId: 'cosmetic_blue',
      amountMinor: 499,
      currency: 'EUR',
      occurredAt: 1_100,
    })).toBe('duplicate');
    expect(() => store.recordCapture({
      provider: 'stripe',
      eventId: 'evt_capture_conflicting',
      paymentId: 'pi_1',
      ownerUserId: 'usr_other',
      productId: 'cosmetic_blue',
      amountMinor: 499,
      currency: 'EUR',
      occurredAt: 1_200,
    })).toThrow(/different payment details/);
    expect(database!.prepare('SELECT COUNT(*) AS count FROM financial_ledger_entries')
      .get()).toEqual({ count: 1 });
  });

  it('keeps an append-only ledger and revokes an entitlement on a full refund', () => {
    const store = createStore();
    capture(store);

    const refund = {
      provider: 'stripe' as const,
      eventId: 'evt_refund_1',
      paymentId: 'pi_1',
      amountMinor: 499,
      currency: 'EUR',
      occurredAt: 2_000,
      fullRefund: true,
    };
    expect(store.recordRefund(refund)).toBe('recorded');
    expect(store.recordRefund(refund)).toBe('duplicate');
    expect(store.hasCosmetic('usr_1', 'cosmetic_blue')).toBe(false);
    expect(database!.prepare('SELECT entry_kind FROM financial_ledger_entries ORDER BY entry_id')
      .all()).toEqual([{ entry_kind: 'capture' }, { entry_kind: 'refund' }]);
    expect(() => database!.prepare('UPDATE financial_ledger_entries SET amount_minor = 1').run())
      .toThrow(/append-only/);
    expect(() => database!.prepare('DELETE FROM financial_ledger_entries').run())
      .toThrow(/append-only/);
  });

  it('keeps the entitlement for a partial refund', () => {
    const store = createStore();
    capture(store);

    expect(store.recordRefund({
      provider: 'stripe',
      eventId: 'evt_refund_partial',
      paymentId: 'pi_1',
      amountMinor: 100,
      currency: 'EUR',
      occurredAt: 2_000,
      fullRefund: false,
    })).toBe('recorded');
    expect(store.hasCosmetic('usr_1', 'cosmetic_blue')).toBe(true);
  });

  it('limits cumulative refunds and chargebacks to the captured amount and keeps retries idempotent', () => {
    const store = createStore();
    capture(store);

    const refund = {
      provider: 'stripe' as const,
      eventId: 'evt_refund_partial',
      paymentId: 'pi_1',
      amountMinor: 300,
      currency: 'EUR',
      occurredAt: 2_000,
      fullRefund: false,
    };
    expect(store.recordRefund(refund)).toBe('recorded');
    expect(store.recordRefund(refund)).toBe('duplicate');
    expect(() => store.recordChargeback({
      provider: 'stripe',
      eventId: 'evt_dispute_excess',
      paymentId: 'pi_1',
      amountMinor: 200,
      currency: 'EUR',
      occurredAt: 3_000,
    })).toThrow(/does not match the captured payment/);
    expect(store.recordChargeback({
      provider: 'stripe',
      eventId: 'evt_dispute_remaining',
      paymentId: 'pi_1',
      amountMinor: 199,
      currency: 'EUR',
      occurredAt: 3_000,
    })).toBe('recorded');
  });

  it('rejects a full-refund marker that does not refund the remaining balance', () => {
    const store = createStore();
    capture(store);

    expect(() => store.recordRefund({
      provider: 'stripe',
      eventId: 'evt_refund_mislabeled',
      paymentId: 'pi_1',
      amountMinor: 100,
      currency: 'EUR',
      occurredAt: 2_000,
      fullRefund: true,
    })).toThrow(/full refund must reverse/);
    expect(database!.prepare('SELECT COUNT(*) AS count FROM payment_events').get())
      .toEqual({ count: 1 });
  });

  it('revokes an entitlement when accumulated partial refunds fully reverse the capture', () => {
    const store = createStore();
    capture(store);

    expect(store.recordRefund({
      provider: 'stripe',
      eventId: 'evt_refund_first_half',
      paymentId: 'pi_1',
      amountMinor: 200,
      currency: 'EUR',
      occurredAt: 2_000,
      fullRefund: false,
    })).toBe('recorded');
    expect(store.recordRefund({
      provider: 'stripe',
      eventId: 'evt_refund_remaining',
      paymentId: 'pi_1',
      amountMinor: 299,
      currency: 'EUR',
      occurredAt: 3_000,
      fullRefund: false,
    })).toBe('recorded');
    expect(store.hasCosmetic('usr_1', 'cosmetic_blue')).toBe(false);
  });

  it('revokes the entitlement and records a chargeback once', () => {
    const store = createStore();
    capture(store);
    const chargeback = {
      provider: 'stripe' as const,
      eventId: 'evt_dispute_1',
      paymentId: 'pi_1',
      amountMinor: 499,
      currency: 'EUR',
      occurredAt: 3_000,
    };

    expect(store.recordChargeback(chargeback)).toBe('recorded');
    expect(store.recordChargeback(chargeback)).toBe('duplicate');
    expect(store.hasCosmetic('usr_1', 'cosmetic_blue')).toBe(false);
  });

  it('rejects invalid money and an unmatched refund without writing partial records', () => {
    const store = createStore();

    expect(() => store.recordCapture({
      provider: 'stripe',
      eventId: 'evt_bad',
      paymentId: 'pi_bad',
      ownerUserId: 'usr_1',
      productId: 'cosmetic_blue',
      amountMinor: 0,
      currency: 'EUR',
      occurredAt: 1_000,
    })).toThrow(/positive safe integer/);

    expect(() => store.recordRefund({
      provider: 'stripe',
      eventId: 'evt_bad_time',
      paymentId: 'pi_unknown',
      amountMinor: 100,
      currency: 'EUR',
      occurredAt: -1,
      fullRefund: false,
    })).toThrow(/occurredAt/);

    expect(() => store.recordRefund({
      provider: 'stripe',
      eventId: 'evt_unknown_refund',
      paymentId: 'pi_unknown',
      amountMinor: 100,
      currency: 'EUR',
      occurredAt: 2_000,
      fullRefund: false,
    })).toThrow(/before its captured payment/);
    expect(database!.prepare('SELECT COUNT(*) AS count FROM payment_events').get())
      .toEqual({ count: 0 });
  });
});
