import { request as httpsRequest } from 'node:https';
import { createHash, randomUUID } from 'node:crypto';
import type { CommerceProduct } from './CommerceCatalog';
import type { CommerceCatalog } from './CommerceCatalog';

interface ProviderResponse {
  id?: string;
  url?: string;
  access_token?: string;
  expires_in?: number;
}

export interface PayPalCapturedOrder {
  state: 'completed' | 'pending';
  paymentId: string;
  productId: string;
  amountMinor: number;
  currency: string;
}

function requestJson<T>(
  hostname: string,
  requestPath: string,
  method: 'GET' | 'POST',
  headers: Record<string, string>,
  body?: string,
  bodyContentType = 'application/x-www-form-urlencoded',
): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = httpsRequest({
      hostname,
      path: requestPath,
      method,
      headers: {
        Accept: 'application/json',
        ...headers,
        ...(body ? {
          'Content-Type': bodyContentType,
          'Content-Length': Buffer.byteLength(body),
        } : {}),
      },
      timeout: 10_000,
    }, (response) => {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      response.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length;
        if (totalBytes > 1_048_576) {
          response.destroy(new Error('Payment provider response exceeded 1 MiB'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        const statusCode = response.statusCode ?? 0;
        if (statusCode < 200 || statusCode >= 300) {
          reject(new Error(`Payment provider returned HTTP ${statusCode}`));
          return;
        }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as T);
        } catch {
          reject(new Error('Payment provider returned invalid JSON'));
        }
      });
    });
    request.on('timeout', () => request.destroy(new Error('Payment provider request timed out')));
    request.on('error', reject);
    if (body) request.write(body);
    request.end();
  });
}

export function resolveCommerceReturnUrls(): { success: string; cancel: string } {
  const raw = process.env.COMMERCE_RETURN_URL?.trim();
  if (!raw) throw new Error('[Commerce] COMMERCE_RETURN_URL is not configured');
  let base: URL;
  try {
    base = new URL(raw);
  } catch {
    throw new Error('[Commerce] COMMERCE_RETURN_URL must be an absolute HTTPS URL');
  }
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(base.hostname))) {
    throw new Error('[Commerce] COMMERCE_RETURN_URL must use HTTPS outside localhost');
  }
  if (base.username || base.password || base.search || base.hash) {
    throw new Error('[Commerce] COMMERCE_RETURN_URL cannot contain credentials, query, or fragment');
  }
  const originPath = `${base.origin}${base.pathname.replace(/\/$/, '')}`;
  return {
    success: `${originPath}/?shop_result=success`,
    cancel: `${originPath}/?shop_result=cancelled`,
  };
}

function currencyFractionDigits(currency: string): number {
  try {
    const digits = new Intl.NumberFormat('en', { style: 'currency', currency })
      .resolvedOptions().maximumFractionDigits;
    if (typeof digits === 'number') return digits;
  } catch {
    throw new Error(`[Commerce] Unsupported currency code: ${currency}`);
  }
  throw new Error(`[Commerce] Could not resolve currency precision: ${currency}`);
}

function formatMinorAmount(amountMinor: number, currency: string): string {
  const fractionDigits = currencyFractionDigits(currency);
  const divisor = 10 ** fractionDigits;
  const major = Math.floor(amountMinor / divisor);
  const fraction = amountMinor % divisor;
  return fractionDigits === 0
    ? String(major)
    : `${major}.${String(fraction).padStart(fractionDigits, '0')}`;
}

export async function createStripeCheckout(
  catalog: CommerceCatalog,
  product: CommerceProduct,
  ownerUserId: string,
): Promise<{ checkoutUrl: string }> {
  if (!catalog.stripeSecretKey || !product.stripePriceId) {
    throw new Error('[Commerce] Stripe checkout is not configured for this product');
  }
  const stripePrice = await requestJson<{
    active?: boolean;
    currency?: string;
    unit_amount?: number | null;
    type?: string;
  }>(
    'api.stripe.com',
    `/v1/prices/${encodeURIComponent(product.stripePriceId)}`,
    'GET',
    { Authorization: `Bearer ${catalog.stripeSecretKey}` },
  );
  if (stripePrice.active !== true
    || stripePrice.type !== 'one_time'
    || stripePrice.unit_amount !== product.amountMinor
    || stripePrice.currency?.toUpperCase() !== product.currency) {
    throw new Error(`[Commerce] Stripe price configuration does not match product ${product.id}`);
  }
  const urls = resolveCommerceReturnUrls();
  const fields = new URLSearchParams({
    mode: 'payment',
    success_url: urls.success,
    cancel_url: urls.cancel,
    client_reference_id: ownerUserId,
    'line_items[0][price]': product.stripePriceId,
    'line_items[0][quantity]': '1',
    'metadata[ownerUserId]': ownerUserId,
    'metadata[productId]': product.id,
    'payment_intent_data[metadata][ownerUserId]': ownerUserId,
    'payment_intent_data[metadata][productId]': product.id,
  }).toString();
  const response = await requestJson<ProviderResponse>(
    'api.stripe.com',
    '/v1/checkout/sessions',
    'POST',
    {
      Authorization: `Bearer ${catalog.stripeSecretKey}`,
      'Idempotency-Key': randomUUID(),
    },
    fields,
  );
  if (typeof response.url !== 'string' || typeof response.id !== 'string') {
    throw new Error('[Commerce] Stripe did not return a checkout session');
  }
  const checkoutUrl = new URL(response.url);
  if (checkoutUrl.protocol !== 'https:' || checkoutUrl.hostname !== 'checkout.stripe.com') {
    throw new Error('[Commerce] Stripe returned an unexpected checkout URL');
  }
  return { checkoutUrl: checkoutUrl.toString() };
}

let paypalToken: { value: string; expiresAt: number; apiBase: string } | null = null;

async function getPayPalAccessToken(catalog: CommerceCatalog): Promise<string> {
  if (!catalog.paypalClientId || !catalog.paypalClientSecret) {
    throw new Error('[Commerce] PayPal checkout is not configured');
  }
  if (paypalToken && paypalToken.apiBase === catalog.paypalApiBase && paypalToken.expiresAt > Date.now() + 30_000) {
    return paypalToken.value;
  }
  const credentials = Buffer.from(`${catalog.paypalClientId}:${catalog.paypalClientSecret}`).toString('base64');
  const response = await requestJson<ProviderResponse>(
    new URL(catalog.paypalApiBase).hostname,
    '/v1/oauth2/token',
    'POST',
    {
      Authorization: `Basic ${credentials}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    'grant_type=client_credentials',
  );
  if (!response.access_token) throw new Error('[Commerce] PayPal did not issue an access token');
  paypalToken = {
    value: response.access_token,
    apiBase: catalog.paypalApiBase,
    expiresAt: Date.now() + Math.max(0, (response.expires_in ?? 300) - 30) * 1000,
  };
  return paypalToken.value;
}

export async function createPayPalCheckout(
  catalog: CommerceCatalog,
  product: CommerceProduct,
  ownerUserId: string,
): Promise<{ checkoutUrl: string; orderId: string }> {
  const token = await getPayPalAccessToken(catalog);
  const urls = resolveCommerceReturnUrls();
  const currencyAmount = formatMinorAmount(product.amountMinor, product.currency);
  const customId = `${ownerUserId}|${product.id}`;
  if (customId.length > 127) {
    throw new Error('[Commerce] Account/product metadata exceeds PayPal custom_id limits');
  }
  const payload = JSON.stringify({
    intent: 'CAPTURE',
    purchase_units: [{
      custom_id: customId,
      description: product.name,
      amount: {
        currency_code: product.currency,
        value: currencyAmount,
      },
    }],
    application_context: {
      return_url: urls.success,
      cancel_url: urls.cancel,
      user_action: 'PAY_NOW',
    },
  });
  const url = new URL(`${catalog.paypalApiBase}/v2/checkout/orders`);
  const response = await requestJson<ProviderResponse>(
    url.hostname,
    url.pathname,
    'POST',
    {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'PayPal-Request-Id': randomUUID(),
    },
    payload,
    'application/json',
  );
  if (typeof response.id !== 'string') {
    throw new Error('[Commerce] PayPal did not return an order');
  }
  const links = (response as ProviderResponse & {
    links?: Array<{ rel?: string; href?: string }>;
  }).links;
  const approval = links?.find((link) => link.rel === 'approve')?.href;
  if (!approval) throw new Error('[Commerce] PayPal order has no approval link');
  const approvalUrl = new URL(approval);
  if (approvalUrl.protocol !== 'https:' || !approvalUrl.hostname.endsWith('.paypal.com')) {
    throw new Error('[Commerce] PayPal returned an unexpected approval URL');
  }
  return { checkoutUrl: approvalUrl.toString(), orderId: response.id };
}

export async function capturePayPalOrder(
  catalog: CommerceCatalog,
  orderId: string,
  ownerUserId: string,
): Promise<PayPalCapturedOrder> {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(orderId)) {
    throw new Error('[Commerce] Invalid PayPal order id');
  }
  const token = await getPayPalAccessToken(catalog);
  const hostname = new URL(catalog.paypalApiBase).hostname;
  const orderPath = `/v2/checkout/orders/${encodeURIComponent(orderId)}`;
  const order = await requestJson<ProviderResponse & {
    status?: string;
    purchase_units?: Array<{
      custom_id?: string;
      payments?: {
        captures?: Array<{
          id?: string;
          status?: string;
          amount?: { currency_code?: string; value?: string };
        }>;
      };
    }>;
  }>(hostname, orderPath, 'GET', { Authorization: `Bearer ${token}` });
  const unit = order.purchase_units?.[0];
  const customId = unit?.custom_id;
  const separator = customId?.lastIndexOf('|') ?? -1;
  if (separator <= 0 || customId?.slice(0, separator) !== ownerUserId) {
    throw new Error('[Commerce] PayPal order does not belong to this account');
  }
  const productId = customId.slice(separator + 1);
  const product = catalog.products.find((candidate) => candidate.id === productId);
  if (!product) throw new Error('[Commerce] PayPal order references an unknown product');

  let captures = unit?.payments?.captures ?? [];
  if (order.status === 'APPROVED') {
    const capturedOrder = await requestJson<typeof order>(
      hostname,
      `${orderPath}/capture`,
      'POST',
      {
        Authorization: `Bearer ${token}`,
        'PayPal-Request-Id': `capture-${createHash('sha256').update(orderId).digest('hex').slice(0, 30)}`,
      },
      '{}',
      'application/json',
    );
    captures = capturedOrder.purchase_units?.[0]?.payments?.captures ?? [];
  }

  const completed = captures.find((capture) => capture.status === 'COMPLETED');
  if (!completed?.id || !completed.amount?.currency_code || !completed.amount.value) {
    const pending = captures.find((capture) => capture.status === 'PENDING');
    if (pending?.id && pending.amount?.currency_code && pending.amount.value) {
      return {
        state: 'pending',
        paymentId: pending.id,
        productId,
        amountMinor: parseProviderAmount(pending.amount.value, pending.amount.currency_code),
        currency: pending.amount.currency_code.toUpperCase(),
      };
    }
    throw new Error('[Commerce] PayPal order is not approved for capture');
  }

  const currency = completed.amount.currency_code.toUpperCase();
  const amountMinor = parseProviderAmount(completed.amount.value, currency);
  if (amountMinor !== product.amountMinor || currency !== product.currency) {
    throw new Error('[Commerce] Captured PayPal amount differs from the configured product');
  }
  return {
    state: 'completed',
    paymentId: completed.id,
    productId,
    amountMinor,
    currency,
  };
}

function parseProviderAmount(value: string, currency: string): number {
  if (!/^(0|[1-9]\d*)(?:\.(\d+))?$/.test(value)) {
    throw new Error('[Commerce] PayPal returned a malformed amount');
  }
  const [whole = '', fractional = ''] = value.split('.');
  const digits = currencyFractionDigits(currency);
  if (fractional.length > digits) {
    throw new Error('[Commerce] PayPal amount has excess currency precision');
  }
  const amount = Number(whole) * (10 ** digits)
    + Number(fractional.padEnd(digits, '0') || '0');
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error('[Commerce] PayPal amount is outside supported range');
  }
  return amount;
}

export async function verifyPayPalWebhook(
  catalog: CommerceCatalog,
  headers: {
    'paypal-transmission-id'?: string;
    'paypal-transmission-time'?: string;
    'paypal-transmission-sig'?: string;
    'paypal-cert-url'?: string;
    'paypal-auth-algo'?: string;
  },
  event: unknown,
): Promise<boolean> {
  if (!catalog.paypalWebhookId) return false;
  const transmissionId = headers['paypal-transmission-id'];
  const transmissionTime = headers['paypal-transmission-time'];
  const transmissionSignature = headers['paypal-transmission-sig'];
  const certUrl = headers['paypal-cert-url'];
  const authAlgorithm = headers['paypal-auth-algo'];
  if (!transmissionId || !transmissionTime || !transmissionSignature || !certUrl || !authAlgorithm) {
    return false;
  }
  let certificateUrl: URL;
  try {
    certificateUrl = new URL(certUrl);
  } catch {
    return false;
  }
  if (certificateUrl.protocol !== 'https:' || !certificateUrl.hostname.endsWith('.paypal.com')) {
    return false;
  }
  const token = await getPayPalAccessToken(catalog);
  const url = new URL(`${catalog.paypalApiBase}/v1/notifications/verify-webhook-signature`);
  const response = await requestJson<{ verification_status?: string }>(
    url.hostname,
    url.pathname,
    'POST',
    { Authorization: `Bearer ${token}` },
    JSON.stringify({
      auth_algo: authAlgorithm,
      cert_url: certUrl,
      transmission_id: transmissionId,
      transmission_sig: transmissionSignature,
      transmission_time: transmissionTime,
      webhook_id: catalog.paypalWebhookId,
      webhook_event: event,
    }),
    'application/json',
  );
  return response.verification_status === 'SUCCESS';
}
