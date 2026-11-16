import Database = require('better-sqlite3');

export type PaymentProvider = 'stripe' | 'paypal';

export interface CapturedPayment {
  provider: PaymentProvider;
  eventId: string;
  paymentId: string;
  ownerUserId: string;
  productId: string;
  amountMinor: number;
  currency: string;
  occurredAt: number;
}

export interface RefundedPayment {
  provider: PaymentProvider;
  eventId: string;
  paymentId: string;
  amountMinor: number;
  currency: string;
  occurredAt: number;
  fullRefund: boolean;
}

export interface ChargebackPayment {
  provider: PaymentProvider;
  eventId: string;
  paymentId: string;
  amountMinor: number;
  currency: string;
  occurredAt: number;
}

export interface CheckoutOrder {
  provider: PaymentProvider;
  orderId: string;
  ownerUserId: string;
  productId: string;
  amountMinor: number;
  currency: string;
  createdAt: number;
}

export type LedgerWriteResult = 'recorded' | 'duplicate';

function assertText(value: string, field: string): void {
  if (!value.trim()) throw new Error(`[CommerceLedger] ${field} must not be empty`);
}

function assertMoney(amountMinor: number, currency: string): void {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new Error('[CommerceLedger] amountMinor must be a positive safe integer');
  }
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new Error('[CommerceLedger] currency must be an uppercase ISO 4217 code');
  }
}

function assertTimestamp(occurredAt: number): void {
  if (!Number.isSafeInteger(occurredAt) || occurredAt < 0) {
    throw new Error('[CommerceLedger] occurredAt must be a non-negative safe integer');
  }
}

/**
 * One schema step, carrying its own version number.
 *
 * THE VERSION LIVES HERE AND NOWHERE ELSE. It used to live in two places — the
 * `if (current < N)` branch AND a hand-kept ceiling in the guard — and they drifted:
 * migration 3 added `commerce_reconciliation_drift`, the ceiling still read `> 2`,
 * so the first boot on a fresh database applied 1–3 and the SECOND boot rejected its
 * own database ("Database schema version 3 is newer than this server supports") and
 * `npm run dev` died before the process ever listened. The migration was correct;
 * a second owner of the same fact disagreed with it.
 *
 * The supported ceiling is now derived from this list, so adding a step cannot leave
 * the guard behind: `COMMERCE_LEDGER_SCHEMA_VERSION` is the maximum entry below.
 */
interface LedgerMigration {
  readonly version: number;
  readonly apply: (database: Database.Database) => void;
}

const LEDGER_MIGRATIONS: readonly LedgerMigration[] = [
  {
    version: 1,
    apply: (database) => database.exec(`
      CREATE TABLE payment_events (
        provider TEXT NOT NULL CHECK (provider IN ('stripe', 'paypal')),
        event_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        occurred_at INTEGER NOT NULL,
        received_at INTEGER NOT NULL,
        PRIMARY KEY (provider, event_id)
      );

      CREATE TABLE financial_ledger_entries (
        entry_id INTEGER PRIMARY KEY,
        provider TEXT NOT NULL CHECK (provider IN ('stripe', 'paypal')),
        provider_event_id TEXT NOT NULL,
        provider_payment_id TEXT NOT NULL,
        owner_user_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        entry_kind TEXT NOT NULL CHECK (entry_kind IN ('capture', 'refund', 'chargeback')),
        amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
        currency TEXT NOT NULL CHECK (length(currency) = 3),
        reverses_entry_id INTEGER REFERENCES financial_ledger_entries(entry_id),
        created_at INTEGER NOT NULL,
        UNIQUE (provider, provider_event_id, entry_kind)
      );

      CREATE INDEX financial_ledger_payment_idx
        ON financial_ledger_entries (provider, provider_payment_id);

      CREATE UNIQUE INDEX financial_ledger_capture_payment_unique
        ON financial_ledger_entries (provider, provider_payment_id)
        WHERE entry_kind = 'capture';

      CREATE TRIGGER financial_ledger_entries_no_update
        BEFORE UPDATE ON financial_ledger_entries
        BEGIN
          SELECT RAISE(ABORT, 'financial ledger entries are append-only');
        END;

      CREATE TRIGGER financial_ledger_entries_no_delete
        BEFORE DELETE ON financial_ledger_entries
        BEGIN
          SELECT RAISE(ABORT, 'financial ledger entries are append-only');
        END;

      CREATE TABLE cosmetic_entitlements (
        owner_user_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        provider TEXT NOT NULL CHECK (provider IN ('stripe', 'paypal')),
        provider_payment_id TEXT NOT NULL,
        granted_at INTEGER NOT NULL,
        revoked_at INTEGER,
        PRIMARY KEY (provider, provider_payment_id, product_id)
      );

      CREATE INDEX cosmetic_entitlement_owner_idx
        ON cosmetic_entitlements (owner_user_id, product_id, revoked_at);

      CREATE TABLE commerce_checkout_orders (
        provider TEXT NOT NULL CHECK (provider IN ('stripe', 'paypal')),
        order_id TEXT NOT NULL,
        owner_user_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
        currency TEXT NOT NULL CHECK (length(currency) = 3),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (provider, order_id)
      );
    `),
  },
  {
    version: 2,
    apply: (database) => database.exec(`
      CREATE TABLE cosmetic_loadouts (
        owner_user_id TEXT PRIMARY KEY,
        product_id TEXT,
        updated_at INTEGER NOT NULL,
        version INTEGER NOT NULL DEFAULT 1
      );
    `),
  },
  {
    version: 3,
    apply: (database) => database.exec(`
      CREATE TABLE commerce_reconciliation_drift (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_user_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        ledger_state TEXT NOT NULL CHECK (ledger_state IN ('owned', 'revoked', 'missing_capture')),
        entitlement_state TEXT NOT NULL CHECK (entitlement_state IN ('owned', 'revoked', 'none')),
        detected_at INTEGER NOT NULL
      );
    `),
  },
];

/** Ascending version order, so a new step can be appended without caring where it sorts. */
const ORDERED_LEDGER_MIGRATIONS: readonly LedgerMigration[] = [...LEDGER_MIGRATIONS]
  .sort((left, right) => left.version - right.version);

/** The newest schema this build can read — derived from the migrations, never restated. */
export const COMMERCE_LEDGER_SCHEMA_VERSION: number = ORDERED_LEDGER_MIGRATIONS.reduce(
  (highest, migration) => Math.max(highest, migration.version),
  0,
);

export function migrateCommerceLedger(database: Database.Database): void {
  database.pragma('journal_mode = WAL');
  database.pragma('foreign_keys = ON');
  database.pragma('busy_timeout = 5000');
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );
  `);

  const recordApplied = database.prepare(
    'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)',
  );

  const migration = database.transaction(() => {
    const current = database
      .prepare('SELECT MAX(version) AS version FROM schema_migrations')
      .get() as { version: number | null };
    const currentVersion = current.version ?? 0;

    if (currentVersion > COMMERCE_LEDGER_SCHEMA_VERSION) {
      throw new Error(
        `[CommerceLedger] Database schema version ${currentVersion} is newer than this server supports `
        + `(supported: ${COMMERCE_LEDGER_SCHEMA_VERSION})`,
      );
    }

    for (const step of ORDERED_LEDGER_MIGRATIONS) {
      if (step.version <= currentVersion) continue;
      step.apply(database);
      recordApplied.run(step.version, Date.now());
    }
  });
  migration.immediate();
}

export class CommerceLedgerStore {
  private readonly insertEvent: Database.Statement;
  private readonly capturePayment: Database.Statement;
  private readonly refundPayment: Database.Statement;
  private readonly chargebackPayment: Database.Statement;
  private readonly grantEntitlement: Database.Statement;
  private readonly revokeEntitlement: Database.Statement;
  private readonly captureForPayment: Database.Statement;
  private readonly eventExists: Database.Statement;
  private readonly reversalsForPayment: Database.Statement;

  constructor(private readonly database: Database.Database) {
    migrateCommerceLedger(database);
    this.eventExists = database.prepare(
      'SELECT 1 FROM payment_events WHERE provider = ? AND event_id = ?',
    );
    this.reversalsForPayment = database.prepare(`
      SELECT COALESCE(SUM(amount_minor), 0) AS amountMinor
      FROM financial_ledger_entries
      WHERE provider = ? AND provider_payment_id = ?
        AND entry_kind IN ('refund', 'chargeback')
    `);
    this.insertEvent = database.prepare(`
      INSERT OR IGNORE INTO payment_events
        (provider, event_id, event_type, occurred_at, received_at)
      VALUES (@provider, @eventId, @eventType, @occurredAt, @receivedAt)
    `);
    this.capturePayment = database.prepare(`
      INSERT INTO financial_ledger_entries
        (provider, provider_event_id, provider_payment_id, owner_user_id, product_id,
         entry_kind, amount_minor, currency, created_at)
      VALUES (@provider, @eventId, @paymentId, @ownerUserId, @productId,
              'capture', @amountMinor, @currency, @occurredAt)
    `);
    this.refundPayment = database.prepare(`
      INSERT INTO financial_ledger_entries
        (provider, provider_event_id, provider_payment_id, owner_user_id, product_id,
         entry_kind, amount_minor, currency, reverses_entry_id, created_at)
      VALUES (@provider, @eventId, @paymentId, @ownerUserId, @productId,
              'refund', @amountMinor, @currency, @captureEntryId, @occurredAt)
    `);
    this.chargebackPayment = database.prepare(`
      INSERT INTO financial_ledger_entries
        (provider, provider_event_id, provider_payment_id, owner_user_id, product_id,
         entry_kind, amount_minor, currency, reverses_entry_id, created_at)
      VALUES (@provider, @eventId, @paymentId, @ownerUserId, @productId,
              'chargeback', @amountMinor, @currency, @captureEntryId, @occurredAt)
    `);
    this.grantEntitlement = database.prepare(`
      INSERT OR IGNORE INTO cosmetic_entitlements
        (owner_user_id, product_id, provider, provider_payment_id, granted_at)
      VALUES (@ownerUserId, @productId, @provider, @paymentId, @occurredAt)
    `);
    this.revokeEntitlement = database.prepare(`
      UPDATE cosmetic_entitlements
      SET revoked_at = @occurredAt
      WHERE provider = @provider AND provider_payment_id = @paymentId
        AND product_id = @productId AND revoked_at IS NULL
    `);
    this.captureForPayment = database.prepare(`
      SELECT entry_id AS entryId, owner_user_id AS ownerUserId,
             product_id AS productId, amount_minor AS amountMinor, currency
      FROM financial_ledger_entries
      WHERE provider = ? AND provider_payment_id = ? AND entry_kind = 'capture'
      ORDER BY entry_id LIMIT 1
    `);
  }

  recordCapture(payment: CapturedPayment): LedgerWriteResult {
    assertText(payment.eventId, 'eventId');
    assertText(payment.paymentId, 'paymentId');
    assertText(payment.ownerUserId, 'ownerUserId');
    assertText(payment.productId, 'productId');
    assertMoney(payment.amountMinor, payment.currency);
    assertTimestamp(payment.occurredAt);

    const record = this.database.transaction(() => {
      if (this.eventExists.get(payment.provider, payment.eventId)) return 'duplicate' as const;
      const existingCapture = this.getCapture(payment.provider, payment.paymentId);
      if (existingCapture) {
        if (existingCapture.ownerUserId !== payment.ownerUserId
          || existingCapture.productId !== payment.productId
          || existingCapture.amountMinor !== payment.amountMinor
          || existingCapture.currency !== payment.currency) {
          throw new Error('[CommerceLedger] Payment id is already captured with different payment details');
        }
        this.insertEvent.run({
          provider: payment.provider,
          eventId: payment.eventId,
          eventType: 'capture',
          occurredAt: payment.occurredAt,
          receivedAt: Date.now(),
        });
        return 'duplicate' as const;
      }

      const event = this.insertEvent.run({
        provider: payment.provider,
        eventId: payment.eventId,
        eventType: 'capture',
        occurredAt: payment.occurredAt,
        receivedAt: Date.now(),
      });
      if (event.changes === 0) return 'duplicate' as const;

      this.capturePayment.run(payment);
      this.grantEntitlement.run(payment);
      return 'recorded' as const;
    });
    return record.immediate();
  }

  recordRefund(payment: RefundedPayment): LedgerWriteResult {
    assertText(payment.eventId, 'eventId');
    assertText(payment.paymentId, 'paymentId');
    assertMoney(payment.amountMinor, payment.currency);
    assertTimestamp(payment.occurredAt);

    const record = this.database.transaction(() => {
      if (this.eventExists.get(payment.provider, payment.eventId)) return 'duplicate' as const;
      const capture = this.getCapture(payment.provider, payment.paymentId);
      if (!capture) {
        throw new Error(`[CommerceLedger] Cannot record refund before its captured payment (${payment.paymentId})`);
      }
      const reversedAmount = this.getReversedAmount(payment.provider, payment.paymentId);
      const totalReversed = reversedAmount + payment.amountMinor;
      if (capture.currency !== payment.currency || totalReversed > capture.amountMinor) {
        throw new Error('[CommerceLedger] Refund amount or currency does not match the captured payment');
      }
      if (payment.fullRefund && totalReversed !== capture.amountMinor) {
        throw new Error('[CommerceLedger] A full refund must reverse the remaining captured amount');
      }

      const event = this.insertEvent.run({
        provider: payment.provider,
        eventId: payment.eventId,
        eventType: 'refund',
        occurredAt: payment.occurredAt,
        receivedAt: Date.now(),
      });
      if (event.changes === 0) return 'duplicate' as const;

      this.refundPayment.run({
        ...payment,
        ownerUserId: capture.ownerUserId,
        productId: capture.productId,
        captureEntryId: capture.entryId,
      });
      if (totalReversed === capture.amountMinor) {
        this.revokeEntitlement.run({
          provider: payment.provider,
          paymentId: payment.paymentId,
          productId: capture.productId,
          occurredAt: payment.occurredAt,
        });
      }
      return 'recorded' as const;
    });
    return record.immediate();
  }

  recordChargeback(payment: ChargebackPayment): LedgerWriteResult {
    assertText(payment.eventId, 'eventId');
    assertText(payment.paymentId, 'paymentId');
    assertMoney(payment.amountMinor, payment.currency);
    assertTimestamp(payment.occurredAt);

    const record = this.database.transaction(() => {
      if (this.eventExists.get(payment.provider, payment.eventId)) return 'duplicate' as const;
      const capture = this.getCapture(payment.provider, payment.paymentId);
      if (!capture) {
        throw new Error(`[CommerceLedger] Cannot record chargeback before its captured payment (${payment.paymentId})`);
      }
      const reversedAmount = this.getReversedAmount(payment.provider, payment.paymentId);
      if (capture.currency !== payment.currency
        || reversedAmount + payment.amountMinor > capture.amountMinor) {
        throw new Error('[CommerceLedger] Chargeback amount or currency does not match the captured payment');
      }

      const event = this.insertEvent.run({
        provider: payment.provider,
        eventId: payment.eventId,
        eventType: 'chargeback',
        occurredAt: payment.occurredAt,
        receivedAt: Date.now(),
      });
      if (event.changes === 0) return 'duplicate' as const;

      this.chargebackPayment.run({
        ...payment,
        ownerUserId: capture.ownerUserId,
        productId: capture.productId,
        captureEntryId: capture.entryId,
      });
      this.revokeEntitlement.run({
        provider: payment.provider,
        paymentId: payment.paymentId,
        productId: capture.productId,
        occurredAt: payment.occurredAt,
      });
      return 'recorded' as const;
    });
    return record.immediate();
  }

  hasCosmetic(ownerUserId: string, productId: string): boolean {
    const row = this.database.prepare(`
      SELECT 1
      FROM cosmetic_entitlements
      WHERE owner_user_id = ? AND product_id = ? AND revoked_at IS NULL
      LIMIT 1
    `).get(ownerUserId, productId);
    return row !== undefined;
  }

  listOwnedCosmetics(ownerUserId: string): string[] {
    const rows = this.database.prepare(`
      SELECT DISTINCT product_id AS productId
      FROM cosmetic_entitlements
      WHERE owner_user_id = ? AND revoked_at IS NULL
      ORDER BY product_id
    `).all(ownerUserId) as Array<{ productId: string }>;
    return rows.map((row) => row.productId);
  }

  getEquippedCosmetic(ownerUserId: string): string | null {
    const row = this.database.prepare(`
      SELECT loadout.product_id AS productId
      FROM cosmetic_loadouts AS loadout
      INNER JOIN cosmetic_entitlements AS entitlement
        ON entitlement.owner_user_id = loadout.owner_user_id
        AND entitlement.product_id = loadout.product_id
        AND entitlement.revoked_at IS NULL
      WHERE loadout.owner_user_id = ?
      LIMIT 1
    `).get(ownerUserId) as { productId: string } | undefined;
    return row?.productId ?? null;
  }

  setEquippedCosmetic(ownerUserId: string, productId: string | null): boolean {
    assertText(ownerUserId, 'ownerUserId');
    if (productId !== null) assertText(productId, 'productId');

    const update = this.database.transaction(() => {
      if (productId !== null && !this.hasCosmetic(ownerUserId, productId)) return false;
      this.database.prepare(`
        INSERT INTO cosmetic_loadouts (owner_user_id, product_id, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(owner_user_id) DO UPDATE SET
          product_id = excluded.product_id,
          updated_at = excluded.updated_at
      `).run(ownerUserId, productId, Date.now());
      return true;
    });
    return update.immediate();
  }

  registerCheckoutOrder(order: CheckoutOrder): LedgerWriteResult {
    assertText(order.orderId, 'orderId');
    assertText(order.ownerUserId, 'ownerUserId');
    assertText(order.productId, 'productId');
    assertMoney(order.amountMinor, order.currency);
    assertTimestamp(order.createdAt);
    const insert = this.database.prepare(`
      INSERT OR IGNORE INTO commerce_checkout_orders
        (provider, order_id, owner_user_id, product_id, amount_minor, currency, created_at)
      VALUES (@provider, @orderId, @ownerUserId, @productId, @amountMinor, @currency, @createdAt)
    `);
    const existing = this.database.prepare(`
      SELECT owner_user_id AS ownerUserId, product_id AS productId,
             amount_minor AS amountMinor, currency
      FROM commerce_checkout_orders
      WHERE provider = ? AND order_id = ?
    `);
    const record = this.database.transaction(() => {
      const result = insert.run(order);
      if (result.changes > 0) return 'recorded' as const;
      const row = existing.get(order.provider, order.orderId) as {
        ownerUserId: string;
        productId: string;
        amountMinor: number;
        currency: string;
      } | undefined;
      if (!row || row.ownerUserId !== order.ownerUserId
        || row.productId !== order.productId
        || row.amountMinor !== order.amountMinor
        || row.currency !== order.currency) {
        throw new Error('[CommerceLedger] Checkout order id is already registered with different details');
      }
      return 'duplicate' as const;
    });
    return record.immediate();
  }

  getCheckoutOrder(provider: PaymentProvider, orderId: string): CheckoutOrder | null {
    const row = this.database.prepare(`
      SELECT provider, order_id AS orderId, owner_user_id AS ownerUserId,
             product_id AS productId, amount_minor AS amountMinor, currency,
             created_at AS createdAt
      FROM commerce_checkout_orders
      WHERE provider = ? AND order_id = ?
    `).get(provider, orderId) as CheckoutOrder | undefined;
    return row ?? null;
  }

  /**
   * Detect drift between ledger captures and cosmetic entitlements.
   *
   * Every capture should grant an entitlement (unless reversed by refund or
   * chargeback), and every entitlement should trace to a capture. Any mismatch
   * is recorded in `commerce_reconciliation_drift` so an operator can repair
   * it. Returns the number of drift rows detected.
   */
  reconcile(): number {
    const drift = this.database.transaction((): number => {
      let count = 0;

      // Every capture should have an entitlement unless fully reversed.
      const captures = this.database.prepare(`
        SELECT DISTINCT owner_user_id AS ownerUserId, product_id AS productId,
               provider, provider_payment_id AS paymentId
        FROM financial_ledger_entries
        WHERE entry_kind = 'capture'
      `).all() as Array<{ ownerUserId: string; productId: string; provider: PaymentProvider; paymentId: string }>;

      for (const capture of captures) {
        const reversed = this.getReversedAmount(capture.provider, capture.paymentId);
        const captureRow = this.getCapture(capture.provider, capture.paymentId);
        const amount = captureRow?.amountMinor ?? 0;

        const entitlement = this.database.prepare(`
          SELECT 1 FROM cosmetic_entitlements
          WHERE owner_user_id = ? AND product_id = ? AND provider = ?
            AND provider_payment_id = ? AND revoked_at IS NULL
          LIMIT 1
        `).get(capture.ownerUserId, capture.productId, capture.provider, capture.paymentId);

        if (reversed >= amount) continue; // fully reversed, entitlement may be revoked
        if (!entitlement) {
          this.database.prepare(`
            INSERT INTO commerce_reconciliation_drift
              (owner_user_id, product_id, ledger_state, entitlement_state, detected_at)
            VALUES (?, ?, 'owned', 'none', ?)
          `).run(capture.ownerUserId, capture.productId, Date.now());
          count += 1;
        }
      }

      // Every entitlement should trace to a capture.
      const entitlements = this.database.prepare(`
        SELECT owner_user_id AS ownerUserId, product_id AS productId,
               provider, provider_payment_id AS paymentId
        FROM cosmetic_entitlements
        WHERE revoked_at IS NULL
      `).all() as Array<{ ownerUserId: string; productId: string; provider: PaymentProvider; paymentId: string }>;

      for (const entitlement of entitlements) {
        const capture = this.getCapture(entitlement.provider, entitlement.paymentId);
        if (!capture) {
          this.database.prepare(`
            INSERT INTO commerce_reconciliation_drift
              (owner_user_id, product_id, ledger_state, entitlement_state, detected_at)
            VALUES (?, ?, 'missing_capture', 'owned', ?)
          `).run(entitlement.ownerUserId, entitlement.productId, Date.now());
          count += 1;
        }
      }

      return count;
    });
    return drift.immediate();
  }

  /**
   * Optimistic-locked equip: only succeeds if the loadout's stored `version`
   * matches `expectedVersion`. Prevents lost updates when two clients race to
   * equip different cosmetics on the same slot.
   */
  setEquippedCosmeticVersioned(
    ownerUserId: string,
    productId: string | null,
    expectedVersion: number,
  ): { ok: boolean; version: number } {
    assertText(ownerUserId, 'ownerUserId');
    if (productId !== null) assertText(productId, 'productId');

    const result = this.database.transaction((): { ok: boolean; version: number } => {
      if (productId !== null && !this.hasCosmetic(ownerUserId, productId)) {
        return { ok: false, version: 0 };
      }

      const row = this.database.prepare(`
        SELECT version FROM cosmetic_loadouts WHERE owner_user_id = ?
      `).get(ownerUserId) as { version: number } | undefined;
      const currentVersion = row?.version ?? 0;

      if (currentVersion !== expectedVersion) {
        return { ok: false, version: currentVersion };
      }
      const nextVersion = currentVersion + 1;
      this.database.prepare(`
        INSERT INTO cosmetic_loadouts (owner_user_id, product_id, updated_at, version)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(owner_user_id) DO UPDATE SET
          product_id = excluded.product_id,
          updated_at = excluded.updated_at,
          version = excluded.version
      `).run(ownerUserId, productId, Date.now(), nextVersion);
      return { ok: true, version: nextVersion };
    });
    return result.immediate();
  }

  private getCapture(provider: PaymentProvider, paymentId: string): {
    entryId: number;
    ownerUserId: string;
    productId: string;
    amountMinor: number;
    currency: string;
  } | null {
    return (this.captureForPayment.get(provider, paymentId) as {
      entryId: number;
      ownerUserId: string;
      productId: string;
      amountMinor: number;
      currency: string;
    } | undefined) ?? null;
  }

  private getReversedAmount(provider: PaymentProvider, paymentId: string): number {
    const row = this.reversalsForPayment.get(provider, paymentId) as { amountMinor: number };
    return row.amountMinor;
  }
}
