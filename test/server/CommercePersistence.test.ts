import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  closeCommerceLedgerStore,
  openCommerceLedgerStore,
} from '../../server/src/persistence/CommercePersistence';

describe('CommercePersistence', () => {
  let temporaryDirectory: string | undefined;

  afterEach(() => {
    closeCommerceLedgerStore();
    if (temporaryDirectory) {
      fs.rmSync(temporaryDirectory, { recursive: true, force: true });
      temporaryDirectory = undefined;
    }
  });

  it('opens one persistent ledger per path and releases it on close', () => {
    temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'commerce-persistence-'));
    const databasePath = path.join(temporaryDirectory, 'commerce.sqlite');

    const first = openCommerceLedgerStore(databasePath);
    expect(openCommerceLedgerStore(databasePath)).toBe(first);
    first.recordCapture({
      provider: 'stripe',
      eventId: 'evt_persistent_capture',
      paymentId: 'pi_persistent',
      ownerUserId: 'usr_persistent',
      productId: 'cosmetic_persistent',
      amountMinor: 125,
      currency: 'EUR',
      occurredAt: 1_000,
    });
    expect(() => openCommerceLedgerStore(`${databasePath}.other`))
      .toThrow(/already open at a different path/);
    closeCommerceLedgerStore();

    expect(fs.existsSync(databasePath)).toBe(true);
    const reopened = openCommerceLedgerStore(databasePath);
    expect(reopened).not.toBe(first);
    expect(reopened.hasCosmetic('usr_persistent', 'cosmetic_persistent')).toBe(true);
    expect(reopened.hasCosmetic('usr_missing', 'cosmetic_missing')).toBe(false);
  });
});
