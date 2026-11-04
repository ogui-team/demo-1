import { afterEach, describe, expect, it } from 'vitest';
import { readCommerceCatalog, resolveDailyShop } from '../../server/src/persistence/CommerceCatalog';

const originalEnvironment = { ...process.env };

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnvironment)) delete process.env[key];
  }
  Object.assign(process.env, originalEnvironment);
});

describe('CommerceCatalog', () => {
  it('fails closed without products or provider credentials', () => {
    delete process.env.COMMERCE_PRODUCTS_JSON;
    delete process.env.STRIPE_SECRET_KEY;
    delete process.env.STRIPE_WEBHOOK_SECRET;
    delete process.env.PAYPAL_CLIENT_ID;
    delete process.env.PAYPAL_CLIENT_SECRET;
    delete process.env.PAYPAL_WEBHOOK_ID;

    const catalog = readCommerceCatalog();
    expect(catalog.products).toEqual([]);
    expect(catalog.stripeSecretKey).toBeNull();
    expect(catalog.paypalClientId).toBeNull();
  });

  it('validates product identity, pricing and uniqueness', () => {
    process.env.COMMERCE_PRODUCTS_JSON = JSON.stringify([
      {
        id: 'cape_blue',
        kind: 'cosmetic',
        name: 'Blue cape',
        description: 'A cosmetic cape',
        currency: 'EUR',
        amountMinor: 499,
        stripePriceId: 'price_capeblue',
      },
    ]);

    expect(readCommerceCatalog().products[0]).toMatchObject({
      id: 'cape_blue',
      amountMinor: 499,
      stripePriceId: 'price_capeblue',
    });

    process.env.COMMERCE_PRODUCTS_JSON = JSON.stringify([
      { id: 'cape_blue', kind: 'cosmetic', name: 'Blue', description: '', currency: 'EUR', amountMinor: 1 },
      { id: 'cape_blue', kind: 'cosmetic', name: 'Other', description: '', currency: 'EUR', amountMinor: 1 },
    ]);
    expect(() => readCommerceCatalog()).toThrow(/Duplicate product id/);

    process.env.COMMERCE_PRODUCTS_JSON = JSON.stringify([
      { id: 'gold', kind: 'currency', name: 'Gold', description: '', currency: 'EUR', amountMinor: 1 },
    ]);
    expect(() => readCommerceCatalog()).toThrow(/must be a cosmetic/);
  });

  it('uses a stable UTC-day rotation and changes the visible window each day', () => {
    const products = ['a', 'b', 'c', 'd'].map((id) => ({
      id,
      kind: 'cosmetic' as const,
      name: id,
      description: '',
      currency: 'EUR',
      amountMinor: 1,
    }));
    const dayOne = resolveDailyShop(products, new Date('2026-11-03T08:00:00Z'), 2);
    const sameDay = resolveDailyShop(products, new Date('2026-11-03T23:59:59Z'), 2);
    const nextDay = resolveDailyShop(products, new Date('2026-11-04T00:00:00Z'), 2);

    expect(dayOne.map(({ id }) => id)).toEqual(['a', 'b']);
    expect(sameDay).toEqual(dayOne);
    expect(nextDay.map(({ id }) => id)).toEqual(['b', 'c']);
  });
});
