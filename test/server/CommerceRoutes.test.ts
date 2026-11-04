import express from 'express';
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { CommerceLedgerStore } from '../../server/src/persistence/CommerceLedgerStore';
import {
  createCommerceLedgerDatabase,
} from '../../server/src/persistence/CommercePersistence';
import {
  createCommerceRouter,
  createCommerceWebhookRouter,
} from '../../server/src/persistence/CommerceRoutes';

const originalEnvironment = { ...process.env };
let database: ReturnType<typeof createCommerceLedgerDatabase> | undefined;
let ledger: CommerceLedgerStore | undefined;
let server: Server | undefined;

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  }
  database?.close();
  database = undefined;
  ledger = undefined;
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnvironment)) delete process.env[key];
  }
  Object.assign(process.env, originalEnvironment);
});

async function startTestServer(): Promise<string> {
  const openedDatabase = createCommerceLedgerDatabase(':memory:');
  database = openedDatabase;
  ledger = new CommerceLedgerStore(openedDatabase);
  const app = express();
  app.use('/webhooks', createCommerceWebhookRouter(() => ledger!));
  app.use(express.json());
  app.use((req, _res, next) => {
    const auth = req.header('x-test-auth');
    if (auth === 'account') {
      req.authContext = {
        authState: 'authenticated',
        sessionId: 'session_test',
        gameApiJwt: 'test',
        identitySnapshot: {
          userId: 'usr_account_1',
          isGuest: false,
          permissions: ['play'],
          provider: 'google',
          sessionId: 'session_test',
        },
      };
    } else if (auth === 'guest') {
      req.authContext = {
        authState: 'guest',
        sessionId: null,
        gameApiJwt: 'test',
        identitySnapshot: {
          userId: 'guest_test',
          isGuest: true,
          permissions: ['play'],
          provider: 'guest',
          sessionId: null,
        },
      };
    }
    next();
  });
  app.use('/commerce', createCommerceRouter(() => ledger!));
  server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server!.once('error', reject);
    server!.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

function configureStripe(): void {
  process.env.COMMERCE_PRODUCTS_JSON = JSON.stringify([{
    id: 'cape_blue',
    kind: 'cosmetic',
    name: 'Blue cape',
    description: 'Cosmetic',
    currency: 'EUR',
    amountMinor: 499,
    stripePriceId: 'price_capeblue',
  }, {
    id: 'cape_other',
    kind: 'cosmetic',
    name: 'Other cape',
    description: 'Another cosmetic',
    currency: 'EUR',
    amountMinor: 699,
    stripePriceId: 'price_capeother',
  }]);
  process.env.STRIPE_SECRET_KEY = 'sk_test_not_used';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_secret';
  process.env.COMMERCE_RETURN_URL = 'https://game.example.test';
}

describe('CommerceRoutes', () => {
  it('uses the raw Stripe webhook payload before the global JSON parser', async () => {
    configureStripe();
    const baseUrl = await startTestServer();
    const event = {
      id: 'evt_http_capture',
      type: 'checkout.session.completed',
      created: 1_800_000_000,
      data: {
        object: {
          payment_status: 'paid',
          client_reference_id: 'usr_account_1',
          payment_intent: 'pi_http_1',
          amount_total: 499,
          currency: 'eur',
          metadata: { ownerUserId: 'usr_account_1', productId: 'cape_blue' },
        },
      },
    };
    const rawBody = JSON.stringify(event);
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac('sha256', 'whsec_test_secret')
      .update(`${timestamp}.${rawBody}`)
      .digest('hex');
    const response = await fetch(`${baseUrl}/webhooks/stripe`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': `t=${timestamp},v1=${signature}`,
      },
      body: rawBody,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ received: true, result: 'recorded' });
  });

  it('denies guest checkout and exposes the configured daily shop without payment secrets', async () => {
    configureStripe();
    const baseUrl = await startTestServer();
    const shopResponse = await fetch(`${baseUrl}/commerce/shop`);
    const shop = await shopResponse.json() as {
      products: Array<{ id: string; providers: string[] }>;
    };
    expect(shopResponse.status).toBe(200);
    expect(shop.products).toEqual(expect.arrayContaining([
      { id: 'cape_blue', name: 'Blue cape', description: 'Cosmetic', currency: 'EUR', amountMinor: 499, providers: ['stripe'] },
      { id: 'cape_other', name: 'Other cape', description: 'Another cosmetic', currency: 'EUR', amountMinor: 699, providers: ['stripe'] },
    ]));

    const checkoutResponse = await fetch(`${baseUrl}/commerce/checkout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-auth': 'guest' },
      body: JSON.stringify({ productId: 'cape_blue', provider: 'stripe' }),
    });
    expect(checkoutResponse.status).toBe(401);
  });

  it('lists owned cosmetics and permits equipping only active entitlements', async () => {
    configureStripe();
    const baseUrl = await startTestServer();
    ledger!.recordCapture({
      provider: 'stripe',
      eventId: 'evt_owned_cape',
      paymentId: 'pi_owned_cape',
      ownerUserId: 'usr_account_1',
      productId: 'cape_blue',
      amountMinor: 499,
      currency: 'EUR',
      occurredAt: 1_000,
    });

    const unauthorized = await fetch(`${baseUrl}/commerce/entitlements`);
    expect(unauthorized.status).toBe(401);

    const notOwned = await fetch(`${baseUrl}/commerce/equipped`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-test-auth': 'account' },
      body: JSON.stringify({ productId: 'cape_other' }),
    });
    expect(notOwned.status).toBe(403);

    const equip = await fetch(`${baseUrl}/commerce/equipped`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-test-auth': 'account' },
      body: JSON.stringify({ productId: 'cape_blue' }),
    });
    expect(equip.status).toBe(200);
    expect(await equip.json()).toEqual({ equippedProductId: 'cape_blue' });

    const entitlements = await fetch(`${baseUrl}/commerce/entitlements`, {
      headers: { 'x-test-auth': 'account' },
    });
    expect(entitlements.status).toBe(200);
    expect(await entitlements.json()).toEqual({
      productIds: ['cape_blue'],
      equippedProductId: 'cape_blue',
    });

    const guestEquip = await fetch(`${baseUrl}/commerce/equipped`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-test-auth': 'guest' },
      body: JSON.stringify({ productId: 'cape_blue' }),
    });
    expect(guestEquip.status).toBe(401);
  });
});
