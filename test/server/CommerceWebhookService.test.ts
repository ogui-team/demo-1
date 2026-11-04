import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { CommerceLedgerStore } from '../../server/src/persistence/CommerceLedgerStore';
import { createCommerceLedgerDatabase } from '../../server/src/persistence/CommercePersistence';
import type { CommerceCatalog } from '../../server/src/persistence/CommerceCatalog';
import {
  processPayPalWebhook,
  processStripeWebhook,
  verifyStripeSignature,
} from '../../server/src/persistence/CommerceWebhookService';

const originalEnvironment = { ...process.env };
let database: ReturnType<typeof createCommerceLedgerDatabase> | undefined;

afterEach(() => {
  database?.close();
  database = undefined;
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnvironment)) delete process.env[key];
  }
  Object.assign(process.env, originalEnvironment);
});

function createLedger(): CommerceLedgerStore {
  database = createCommerceLedgerDatabase(':memory:');
  return new CommerceLedgerStore(database);
}

function catalog(): CommerceCatalog {
  return {
    products: [{
      id: 'cape_blue',
      kind: 'cosmetic',
      name: 'Blue Cape',
      description: 'Cosmetic',
      currency: 'EUR',
      amountMinor: 499,
      stripePriceId: 'price_capeblue',
    }],
    stripeSecretKey: 'sk_test_not_used',
    stripeWebhookSecret: 'whsec_test_secret',
    paypalClientId: null,
    paypalClientSecret: null,
    paypalWebhookId: null,
    paypalApiBase: 'https://api-m.sandbox.paypal.com',
    rotationSize: 1,
  };
}

function signedStripeEvent(payload: Record<string, unknown>, timestamp = Math.floor(Date.now() / 1000)) {
  const rawBody = Buffer.from(JSON.stringify(payload));
  const signature = createHmac('sha256', 'whsec_test_secret')
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest('hex');
  return { rawBody, signature: `t=${timestamp},v1=${signature}` };
}

describe('CommerceWebhookService', () => {
  it('checks Stripe HMAC and timestamp freshness before accepting an event', () => {
    const { rawBody, signature } = signedStripeEvent({ id: 'evt_test', type: 'noop' });
    expect(verifyStripeSignature(rawBody, signature, 'whsec_test_secret')).toBe(true);
    expect(verifyStripeSignature(rawBody, signature, 'wrong_secret')).toBe(false);
    expect(verifyStripeSignature(rawBody, signature, 'whsec_test_secret', 0)).toBe(false);
  });

  it('grants only a configured, correctly priced Stripe capture and processes refunds idempotently', () => {
    const ledger = createLedger();
    const configured = catalog();
    const capture = signedStripeEvent({
      id: 'evt_capture',
      type: 'checkout.session.completed',
      created: 1_800_000_000,
      data: {
        object: {
          payment_status: 'paid',
          client_reference_id: 'usr_account_1',
          payment_intent: 'pi_capture_1',
          amount_total: 499,
          currency: 'eur',
          metadata: { ownerUserId: 'usr_account_1', productId: 'cape_blue' },
        },
      },
    });

    expect(processStripeWebhook(capture.rawBody, capture.signature, configured, ledger)).toBe('recorded');
    expect(processStripeWebhook(capture.rawBody, capture.signature, configured, ledger)).toBe('duplicate');
    expect(ledger.hasCosmetic('usr_account_1', 'cape_blue')).toBe(true);

    const refund = signedStripeEvent({
      id: 'evt_refund',
      type: 'charge.refunded',
      created: 1_800_000_100,
      data: {
        object: {
          payment_intent: 'pi_capture_1',
          currency: 'eur',
          refunds: {
            data: [{ id: 're_refund_1', status: 'succeeded', amount: 499 }],
          },
        },
      },
    });
    expect(processStripeWebhook(refund.rawBody, refund.signature, configured, ledger)).toBe('recorded');
    expect(processStripeWebhook(refund.rawBody, refund.signature, configured, ledger)).toBe('duplicate');
    expect(ledger.hasCosmetic('usr_account_1', 'cape_blue')).toBe(false);
  });

  it('refuses a correctly signed Stripe payment whose amount differs from the server catalog', () => {
    const ledger = createLedger();
    const signed = signedStripeEvent({
      id: 'evt_wrong_amount',
      type: 'checkout.session.completed',
      created: 1_800_000_000,
      data: {
        object: {
          payment_status: 'paid',
          client_reference_id: 'usr_account_1',
          payment_intent: 'pi_wrong_amount',
          amount_total: 1,
          currency: 'eur',
          metadata: { ownerUserId: 'usr_account_1', productId: 'cape_blue' },
        },
      },
    });

    expect(() => processStripeWebhook(signed.rawBody, signed.signature, catalog(), ledger))
      .toThrow(/does not match the configured product/);
    expect(ledger.hasCosmetic('usr_account_1', 'cape_blue')).toBe(false);
  });

  it('records a PayPal capture using provider-signed order metadata and exact currency minor units', () => {
    const ledger = createLedger();
    ledger.registerCheckoutOrder({
      provider: 'paypal',
      orderId: 'ORDER-1',
      ownerUserId: 'usr_account_1',
      productId: 'cape_blue',
      amountMinor: 499,
      currency: 'EUR',
      createdAt: 1_800_000_000_000,
    });
    const event = Buffer.from(JSON.stringify({
      id: 'WH-2',
      event_type: 'PAYMENT.CAPTURE.COMPLETED',
      create_time: '2026-11-03T12:00:00Z',
      resource: {
        id: 'CAP-1',
        custom_id: 'usr_account_1|cape_blue',
        amount: { currency_code: 'EUR', value: '4.99' },
        supplementary_data: { related_ids: { order_id: 'ORDER-1' } },
      },
    }));

    expect(processPayPalWebhook(event, catalog(), ledger)).toBe('recorded');
    expect(ledger.hasCosmetic('usr_account_1', 'cape_blue')).toBe(true);
  });
});
