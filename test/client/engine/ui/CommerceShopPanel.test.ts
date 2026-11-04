// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommerceShopPanel } from '../../../../client/src/4-runtime/ui/CommerceShopPanel';

describe('CommerceShopPanel', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    window.history.replaceState(null, '', '/');
  });

  it('loads owned cosmetics and applies the server-confirmed equip selection', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/commerce/shop')) {
        return Response.json({
          date: '2026-01-01',
          products: [{
            id: 'cape_ember',
            name: 'Ember Cape',
            description: 'A cosmetic cape.',
            currency: 'USD',
            amountMinor: 500,
            providers: [],
          }],
        });
      }
      if (url.endsWith('/api/commerce/entitlements')) {
        return Response.json({ productIds: ['cape_ember'], equippedProductId: null });
      }
      if (url.endsWith('/api/commerce/equipped') && init?.method === 'PUT') {
        return Response.json({ equippedProductId: 'cape_ember' });
      }
      throw new Error(`Unexpected commerce request: ${url}`);
    });
    const onEquip = vi.fn();
    const panel = new CommerceShopPanel({
      httpBaseUrl: 'https://game.example',
      fetchImpl: fetchImpl as typeof fetch,
      navigate: vi.fn(),
      onEquip,
    });

    panel.open();
    const equipButton = () => document.querySelector<HTMLButtonElement>('#commerce-shop-products button');
    await vi.waitFor(() => expect(equipButton()?.textContent).toBe('EQUIP CAPE'));
    equipButton()?.click();

    await vi.waitFor(() => expect(onEquip).toHaveBeenCalledWith('cape_ember'));
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    panel.destroy();
  });
});
