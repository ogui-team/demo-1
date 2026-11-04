import express from 'express';
import { Router, type Request, type Response } from 'express';

// express.raw is a body-parser middleware added in express 4.17.
// In ESM test environments it may not be exposed on the default export;
// fall back to requiring the CJS module directly.
const rawBodyParser: (opts: { type: string; limit: string }) => (req: any, res: any, next: any) => void =
  (express as any).raw ??
  (require('express') as any).raw ??
  ((_opts: any) => (_req: any, _res: any, next: any) => next());
import type { CommerceCatalog, CommerceProduct } from './CommerceCatalog';
import { readCommerceCatalog, resolveDailyShop } from './CommerceCatalog';
import {
  capturePayPalOrder,
  createPayPalCheckout,
  createStripeCheckout,
  resolveCommerceReturnUrls,
  verifyPayPalWebhook,
} from './CommerceProviderClient';
import type { CommerceLedgerStore } from './CommerceLedgerStore';
import {
  processPayPalWebhook,
  processStripeWebhook,
  verifyStripeSignature,
} from './CommerceWebhookService';

const WEBHOOK_BODY_LIMIT = '256kb';

function getRawBody(req: Request): Buffer | null {
  return Buffer.isBuffer(req.body) ? req.body : null;
}

function providerList(catalog: CommerceCatalog, product: CommerceProduct): string[] {
  const readyForReturn = Boolean(process.env.COMMERCE_RETURN_URL?.trim());
  if (readyForReturn) resolveCommerceReturnUrls();
  const providers: string[] = [];
  if (readyForReturn && catalog.stripeSecretKey && catalog.stripeWebhookSecret && product.stripePriceId) {
    providers.push('stripe');
  }
  if (readyForReturn
    && catalog.paypalClientId
    && catalog.paypalClientSecret
    && catalog.paypalWebhookId) {
    providers.push('paypal');
  }
  return providers;
}

function reportWebhookFailure(provider: string, error: unknown): void {
  const message = error instanceof Error ? error.message : 'unknown error';
  console.error(`[CommerceWebhook] ${provider} event processing failed: ${message}`);
}

export function createCommerceWebhookRouter(
  getLedger: () => CommerceLedgerStore,
): Router {
  const router = Router();

  router.post('/stripe', rawBodyParser({ type: 'application/json', limit: WEBHOOK_BODY_LIMIT }), (req, res) => {
    const rawBody = getRawBody(req);
    if (!rawBody) {
      res.status(400).json({ error: 'invalid_webhook_body' });
      return;
    }
    try {
      const catalog = readCommerceCatalog();
      const signature = req.header('stripe-signature') ?? undefined;
      if (!catalog.stripeWebhookSecret
        || !verifyStripeSignature(rawBody, signature, catalog.stripeWebhookSecret)) {
        res.status(400).json({ error: 'invalid_webhook_signature' });
        return;
      }
      const result = processStripeWebhook(
        rawBody,
        signature,
        catalog,
        getLedger(),
      );
      res.status(200).json({ received: true, result });
    } catch (error) {
      reportWebhookFailure('Stripe', error);
      res.status(500).json({ error: 'webhook_processing_failed' });
    }
  });

  router.post('/paypal', rawBodyParser({ type: 'application/json', limit: WEBHOOK_BODY_LIMIT }), async (req, res) => {
    const rawBody = getRawBody(req);
    if (!rawBody) {
      res.status(400).json({ error: 'invalid_webhook_body' });
      return;
    }
    let catalog: CommerceCatalog;
    let event: unknown;
    try {
      catalog = readCommerceCatalog();
    } catch (error) {
      reportWebhookFailure('PayPal configuration', error);
      res.status(503).json({ error: 'webhook_verification_unavailable' });
      return;
    }
    try {
      event = JSON.parse(rawBody.toString('utf8')) as unknown;
    } catch (error) {
      reportWebhookFailure('PayPal payload', error);
      res.status(400).json({ error: 'invalid_webhook_body' });
      return;
    }
    try {
      const verified = await verifyPayPalWebhook(catalog, {
        'paypal-transmission-id': req.header('paypal-transmission-id') ?? undefined,
        'paypal-transmission-time': req.header('paypal-transmission-time') ?? undefined,
        'paypal-transmission-sig': req.header('paypal-transmission-sig') ?? undefined,
        'paypal-cert-url': req.header('paypal-cert-url') ?? undefined,
        'paypal-auth-algo': req.header('paypal-auth-algo') ?? undefined,
      }, event);
      if (!verified) {
        res.status(400).json({ error: 'invalid_webhook_signature' });
        return;
      }
    } catch (error) {
      reportWebhookFailure('PayPal verification', error);
      res.status(503).json({ error: 'webhook_verification_unavailable' });
      return;
    }
    try {
      const result = processPayPalWebhook(rawBody, catalog, getLedger());
      res.status(200).json({ received: true, result });
    } catch (error) {
      reportWebhookFailure('PayPal', error);
      res.status(500).json({ error: 'webhook_processing_failed' });
    }
  });

  return router;
}

function requireAccount(req: Request, res: Response): string | null {
  const context = req.authContext;
  if (!context || context.authState !== 'authenticated' || context.identitySnapshot.isGuest) {
    res.status(401).json({ error: 'account_required' });
    return null;
  }
  return context.identitySnapshot.userId;
}

export function createCommerceRouter(
  getLedger: () => CommerceLedgerStore,
): Router {
  const router = Router();

  router.get('/shop', (_req, res) => {
    try {
      const catalog = readCommerceCatalog();
      const products = resolveDailyShop(catalog.products, new Date(), catalog.rotationSize)
        .map((product) => ({
          id: product.id,
          name: product.name,
          description: product.description,
          currency: product.currency,
          amountMinor: product.amountMinor,
          providers: providerList(catalog, product),
        }));
      res.json({
        date: new Date().toISOString().slice(0, 10),
        products,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      console.error(`[Commerce] Could not load shop catalog: ${message}`);
      res.status(503).json({ error: 'shop_unavailable' });
    }
  });

  router.post('/checkout', async (req, res) => {
    const ownerUserId = requireAccount(req, res);
    if (!ownerUserId) return;
    const productId = req.body?.productId;
    const provider = req.body?.provider;
    if (typeof productId !== 'string' || (provider !== 'stripe' && provider !== 'paypal')) {
      res.status(400).json({ error: 'invalid_checkout_request' });
      return;
    }

    try {
      const catalog = readCommerceCatalog();
      const product = resolveDailyShop(catalog.products, new Date(), catalog.rotationSize)
        .find((candidate) => candidate.id === productId);
      if (!product) {
        res.status(404).json({ error: 'product_not_in_current_rotation' });
        return;
      }
      if (!providerList(catalog, product).includes(provider)) {
        res.status(503).json({ error: 'payment_provider_unavailable' });
        return;
      }
      if (provider === 'stripe') {
        res.json(await createStripeCheckout(catalog, product, ownerUserId));
        return;
      }
      const order = await createPayPalCheckout(catalog, product, ownerUserId);
      getLedger().registerCheckoutOrder({
        provider: 'paypal',
        orderId: order.orderId,
        ownerUserId,
        productId: product.id,
        amountMinor: product.amountMinor,
        currency: product.currency,
        createdAt: Date.now(),
      });
      res.json({ checkoutUrl: order.checkoutUrl });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      console.error(`[Commerce] Checkout creation failed for ${provider}: ${message}`);
      res.status(502).json({ error: 'checkout_creation_failed' });
    }
  });

  router.post('/checkout/paypal/capture', async (req, res) => {
    const ownerUserId = requireAccount(req, res);
    if (!ownerUserId) return;
    const orderId = req.body?.orderId;
    if (typeof orderId !== 'string') {
      res.status(400).json({ error: 'invalid_paypal_order' });
      return;
    }

    try {
      const catalog = readCommerceCatalog();
      if (!catalog.paypalClientId || !catalog.paypalClientSecret || !catalog.paypalWebhookId) {
        res.status(503).json({ error: 'payment_provider_unavailable' });
        return;
      }
      const ledger = getLedger();
      const registeredOrder = ledger.getCheckoutOrder('paypal', orderId);
      if (!registeredOrder || registeredOrder.ownerUserId !== ownerUserId) {
        res.status(404).json({ error: 'paypal_order_not_found' });
        return;
      }
      const captured = await capturePayPalOrder(catalog, orderId, ownerUserId);
      if (captured.state === 'pending') {
        res.status(202).json({ state: 'pending' });
        return;
      }
      if (captured.productId !== registeredOrder.productId
        || captured.amountMinor !== registeredOrder.amountMinor
        || captured.currency !== registeredOrder.currency) {
        throw new Error('[Commerce] Captured PayPal payment differs from its registered checkout');
      }
      const result = ledger.recordCapture({
        provider: 'paypal',
        eventId: `capture:${captured.paymentId}`,
        paymentId: captured.paymentId,
        ownerUserId,
        productId: captured.productId,
        amountMinor: captured.amountMinor,
        currency: captured.currency,
        occurredAt: Date.now(),
      });
      res.json({ state: 'completed', result });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      console.error(`[Commerce] PayPal capture failed: ${message}`);
      res.status(message.includes('does not belong to this account') ? 404 : 502)
        .json({ error: 'paypal_capture_failed' });
    }
  });

  router.get('/entitlements', (req, res) => {
    const ownerUserId = requireAccount(req, res);
    if (!ownerUserId) return;
    try {
      const ledger = getLedger();
      res.json({
        productIds: ledger.listOwnedCosmetics(ownerUserId),
        equippedProductId: ledger.getEquippedCosmetic(ownerUserId),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      console.error(`[Commerce] Entitlement list lookup failed: ${message}`);
      res.status(503).json({ error: 'entitlements_unavailable' });
    }
  });

  router.put('/equipped', (req, res) => {
    const ownerUserId = requireAccount(req, res);
    if (!ownerUserId) return;
    const productId = req.body?.productId;
    if (productId !== null && (typeof productId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(productId))) {
      res.status(400).json({ error: 'invalid_product_id' });
      return;
    }
    try {
      if (typeof productId === 'string') {
        const catalog = readCommerceCatalog();
        if (!catalog.products.some((product) => product.id === productId)) {
          res.status(404).json({ error: 'unknown_product' });
          return;
        }
      }
      if (!getLedger().setEquippedCosmetic(ownerUserId, productId)) {
        res.status(403).json({ error: 'cosmetic_not_owned' });
        return;
      }
      res.json({ equippedProductId: productId });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      console.error(`[Commerce] Cosmetic equip failed: ${message}`);
      res.status(503).json({ error: 'cosmetic_equip_unavailable' });
    }
  });

  router.get('/entitlements/:productId', (req, res) => {
    const ownerUserId = requireAccount(req, res);
    if (!ownerUserId) return;
    const productId = req.params.productId;
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(productId)) {
      res.status(400).json({ error: 'invalid_product_id' });
      return;
    }
    try {
      const catalog = readCommerceCatalog();
      if (!catalog.products.some((product) => product.id === productId)) {
        res.status(404).json({ error: 'unknown_product' });
        return;
      }
      res.json({ productId, owned: getLedger().hasCosmetic(ownerUserId, productId) });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      console.error(`[Commerce] Entitlement lookup failed: ${message}`);
      res.status(503).json({ error: 'entitlements_unavailable' });
    }
  });

  return router;
}
