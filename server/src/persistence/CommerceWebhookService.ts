import { createHmac, timingSafeEqual } from 'node:crypto';
import type { CommerceCatalog, CommerceProduct } from './CommerceCatalog';
import type { CommerceLedgerStore, LedgerWriteResult } from './CommerceLedgerStore';

type WebhookResult = LedgerWriteResult | 'ignored';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string | null {
  return typeof record[key] === 'string' && (record[key] as string).length > 0
    ? record[key] as string
    : null;
}

function objectField(record: Record<string, unknown>, key: string): Record<string, unknown> | null {
  return isRecord(record[key]) ? record[key] : null;
}

function nestedId(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) return value;
  return isRecord(value) ? stringField(value, 'id') : null;
}

function currencyFractionDigits(currency: string): number {
  try {
    const digits = new Intl.NumberFormat('en', { style: 'currency', currency })
      .resolvedOptions().maximumFractionDigits;
    if (typeof digits === 'number') return digits;
  } catch {
    throw new Error(`[CommerceWebhook] Unsupported currency code: ${currency}`);
  }
  throw new Error(`[CommerceWebhook] Could not resolve currency precision: ${currency}`);
}

function parseMajorAmount(value: unknown, currency: string): number {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)(?:\.(\d+))?$/.test(value)) {
    throw new Error('[CommerceWebhook] Provider amount is malformed');
  }
  const [whole = '', fractional = ''] = value.split('.');
  const digits = currencyFractionDigits(currency);
  if (fractional.length > digits) {
    throw new Error('[CommerceWebhook] Provider amount has excess currency precision');
  }
  const result = Number(whole) * (10 ** digits)
    + Number(fractional.padEnd(digits, '0') || '0');
  if (!Number.isSafeInteger(result) || result <= 0) {
    throw new Error('[CommerceWebhook] Provider amount is outside supported range');
  }
  return result;
}

function assertMatchesProduct(
  product: CommerceProduct | undefined,
  amountMinor: number,
  currency: string,
): CommerceProduct {
  if (!product || product.amountMinor !== amountMinor || product.currency !== currency.toUpperCase()) {
    throw new Error('[CommerceWebhook] Verified payment does not match the configured product');
  }
  return product;
}

export function verifyStripeSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!signatureHeader || !secret) return false;
  const fields = signatureHeader.split(',').map((field) => field.split('=', 2));
  const timestampField = fields.find(([key]) => key === 't')?.[1];
  if (!timestampField || !/^\d+$/.test(timestampField)) return false;
  const timestamp = Number(timestampField);
  if (!Number.isSafeInteger(timestamp) || Math.abs(nowSeconds - timestamp) > 300) return false;
  const signatures = fields
    .filter(([key, signature]) => key === 'v1' && typeof signature === 'string')
    .map(([, signature]) => Buffer.from(signature as string, 'hex'))
    .filter((signature) => signature.length === 32);
  if (signatures.length === 0) return false;

  const expected = createHmac('sha256', secret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest();
  return signatures.some((signature) => timingSafeEqual(signature, expected));
}

function parseEvent(rawBody: Buffer, typeKey: 'type' | 'event_type'): Record<string, unknown> {
  let event: unknown;
  try {
    event = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw new Error('[CommerceWebhook] Signed payload is not valid JSON');
  }
  if (!isRecord(event) || typeof event.id !== 'string' || typeof event[typeKey] !== 'string') {
    throw new Error('[CommerceWebhook] Signed event is missing its id or type');
  }
  return event;
}

function eventTimeMillis(event: Record<string, unknown>): number {
  if (typeof event.create_time === 'string') {
    const time = Date.parse(event.create_time);
    if (Number.isSafeInteger(time) && time >= 0) return time;
  }
  if (Number.isSafeInteger(event.created) && (event.created as number) >= 0) {
    return (event.created as number) * 1000;
  }
  throw new Error('[CommerceWebhook] Provider event has no valid creation timestamp');
}

export function processStripeWebhook(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  catalog: CommerceCatalog,
  ledger: CommerceLedgerStore,
): WebhookResult {
  if (!catalog.stripeWebhookSecret) throw new Error('[CommerceWebhook] Stripe webhooks are not configured');
  if (!verifyStripeSignature(rawBody, signatureHeader, catalog.stripeWebhookSecret)) {
    throw new Error('[CommerceWebhook] Stripe signature is invalid or expired');
  }
  const event = parseEvent(rawBody, 'type');
  const eventId = event.id as string;
  const type = event.type as string;
  const supportedTypes = new Set([
    'checkout.session.completed',
    'checkout.session.async_payment_succeeded',
    'charge.refunded',
    'charge.dispute.created',
  ]);
  if (!supportedTypes.has(type)) return 'ignored';
  const data = objectField(event, 'data');
  const payment = data ? objectField(data, 'object') : null;
  if (!payment) {
    throw new Error(`[CommerceWebhook] Stripe ${type} event has no resource`);
  }
  const occurredAt = eventTimeMillis(event);

  if (type === 'checkout.session.completed' || type === 'checkout.session.async_payment_succeeded') {
    if (payment.payment_status !== 'paid') return 'ignored';
    const metadata = objectField(payment, 'metadata');
    const ownerUserId = metadata ? stringField(metadata, 'ownerUserId') : null;
    const productId = metadata ? stringField(metadata, 'productId') : null;
    const paymentId = nestedId(payment.payment_intent);
    const clientReferenceId = stringField(payment, 'client_reference_id');
    const amountMinor = payment.amount_total;
    const currency = stringField(payment, 'currency');
    if (!ownerUserId || !productId || !paymentId || clientReferenceId !== ownerUserId
      || !Number.isSafeInteger(amountMinor) || !currency) {
      throw new Error('[CommerceWebhook] Stripe paid checkout is missing validated payment metadata');
    }
    assertMatchesProduct(
      catalog.products.find((product) => product.id === productId),
      amountMinor as number,
      currency,
    );
    return ledger.recordCapture({
      provider: 'stripe',
      eventId,
      paymentId,
      ownerUserId,
      productId,
      amountMinor: amountMinor as number,
      currency: currency.toUpperCase(),
      occurredAt,
    });
  }

  if (type === 'charge.refunded') {
    const paymentId = nestedId(payment.payment_intent);
    const currency = stringField(payment, 'currency');
    const refunds = objectField(payment, 'refunds');
    const refundList = refunds && Array.isArray(refunds.data) ? refunds.data : null;
    if (!paymentId || !currency || !refundList) {
      throw new Error('[CommerceWebhook] Stripe refund event is missing payment or refund details');
    }
    const succeededRefunds = refundList.filter((candidate): candidate is Record<string, unknown> => (
      isRecord(candidate) && candidate.status === 'succeeded'
    )).map((candidate) => {
      const refundId = stringField(candidate, 'id');
      const amountMinor = candidate.amount;
      if (!refundId || !Number.isSafeInteger(amountMinor)) {
        throw new Error('[CommerceWebhook] Stripe refund has invalid identity or amount');
      }
      return { refundId, amountMinor: amountMinor as number };
    });
    let recorded = false;
    for (const refund of succeededRefunds) {
      const result = ledger.recordRefund({
        provider: 'stripe',
        eventId: refund.refundId,
        paymentId,
        amountMinor: refund.amountMinor,
        currency: currency.toUpperCase(),
        occurredAt,
        fullRefund: false,
      });
      if (result === 'recorded') recorded = true;
    }
    return recorded ? 'recorded' : 'duplicate';
  }

  if (type === 'charge.dispute.created') {
    const paymentId = nestedId(payment.payment_intent);
    const amountMinor = payment.amount;
    const currency = stringField(payment, 'currency');
    if (!paymentId || !currency || !Number.isSafeInteger(amountMinor)) {
      throw new Error('[CommerceWebhook] Stripe dispute is missing payment or amount details');
    }
    return ledger.recordChargeback({
      provider: 'stripe',
      eventId,
      paymentId,
      amountMinor: amountMinor as number,
      currency: currency.toUpperCase(),
      occurredAt,
    });
  }

  return 'ignored';
}

export function processPayPalWebhook(
  rawBody: Buffer,
  catalog: CommerceCatalog,
  ledger: CommerceLedgerStore,
): WebhookResult {
  const event = parseEvent(rawBody, 'event_type');
  const eventId = event.id as string;
  const type = event.event_type as string;
  const supportedTypes = new Set([
    'PAYMENT.CAPTURE.COMPLETED',
    'PAYMENT.CAPTURE.REFUNDED',
    'PAYMENT.CAPTURE.REVERSED',
  ]);
  if (!supportedTypes.has(type)) return 'ignored';
  const resource = objectField(event, 'resource');
  if (!resource) throw new Error('[CommerceWebhook] PayPal event has no resource');
  const occurredAt = eventTimeMillis(event);

  if (type === 'PAYMENT.CAPTURE.COMPLETED') {
    const paymentId = stringField(resource, 'id');
    const customId = stringField(resource, 'custom_id');
    const amount = objectField(resource, 'amount');
    const currency = amount ? stringField(amount, 'currency_code') : null;
    const amountMinor = amount && currency
      ? parseMajorAmount(amount.value, currency)
      : null;
    const supplementaryData = objectField(resource, 'supplementary_data');
    const relatedIds = supplementaryData ? objectField(supplementaryData, 'related_ids') : null;
    const orderId = relatedIds ? stringField(relatedIds, 'order_id') : null;
    const order = orderId ? ledger.getCheckoutOrder('paypal', orderId) : null;
    if (!paymentId || !currency || amountMinor === null || !order) {
      throw new Error('[CommerceWebhook] PayPal capture is missing validated order metadata');
    }
    if (customId) {
      const separator = customId.lastIndexOf('|');
      if (separator <= 0
        || customId.slice(0, separator) !== order.ownerUserId
        || customId.slice(separator + 1) !== order.productId) {
        throw new Error('[CommerceWebhook] PayPal capture metadata conflicts with its registered order');
      }
    }
    assertMatchesProduct(
      catalog.products.find((product) => product.id === order.productId),
      amountMinor,
      currency,
    );
    if (order.amountMinor !== amountMinor || order.currency !== currency.toUpperCase()) {
      throw new Error('[CommerceWebhook] PayPal capture does not match its registered checkout order');
    }
    return ledger.recordCapture({
      provider: 'paypal',
      eventId,
      paymentId,
      ownerUserId: order.ownerUserId,
      productId: order.productId,
      amountMinor,
      currency: currency.toUpperCase(),
      occurredAt,
    });
  }

  if (type === 'PAYMENT.CAPTURE.REFUNDED') {
    const paymentId = objectField(resource, 'supplementary_data');
    const relatedIds = paymentId ? objectField(paymentId, 'related_ids') : null;
    const captureId = relatedIds ? stringField(relatedIds, 'capture_id') : null;
    const refundId = stringField(resource, 'id');
    const amount = objectField(resource, 'amount');
    const currency = amount ? stringField(amount, 'currency_code') : null;
    const amountMinor = amount && currency ? parseMajorAmount(amount.value, currency) : null;
    if (!captureId || !refundId || !currency || amountMinor === null) {
      throw new Error('[CommerceWebhook] PayPal refund is missing capture or amount details');
    }
    return ledger.recordRefund({
      provider: 'paypal',
      eventId: refundId,
      paymentId: captureId,
      amountMinor,
      currency: currency.toUpperCase(),
      occurredAt,
      fullRefund: false,
    });
  }

  if (type === 'PAYMENT.CAPTURE.REVERSED') {
    const paymentId = stringField(resource, 'id');
    const amount = objectField(resource, 'amount');
    const currency = amount ? stringField(amount, 'currency_code') : null;
    const amountMinor = amount && currency ? parseMajorAmount(amount.value, currency) : null;
    if (!paymentId || !currency || amountMinor === null) {
      throw new Error('[CommerceWebhook] PayPal reversal is missing capture or amount details');
    }
    return ledger.recordChargeback({
      provider: 'paypal',
      eventId,
      paymentId,
      amountMinor,
      currency: currency.toUpperCase(),
      occurredAt,
    });
  }

  return 'ignored';
}
