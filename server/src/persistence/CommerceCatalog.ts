export interface CommerceProduct {
  id: string;
  kind: 'cosmetic';
  name: string;
  description: string;
  currency: string;
  amountMinor: number;
  stripePriceId?: string;
}

export interface CommerceCatalog {
  products: CommerceProduct[];
  stripeSecretKey: string | null;
  stripeWebhookSecret: string | null;
  paypalClientId: string | null;
  paypalClientSecret: string | null;
  paypalWebhookId: string | null;
  paypalApiBase: 'https://api-m.paypal.com' | 'https://api-m.sandbox.paypal.com';
  rotationSize: number;
}

function readSecret(name: string): string | null {
  const value = process.env[name]?.trim();
  return value ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseProducts(raw: string | undefined): CommerceProduct[] {
  if (!raw?.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`[CommerceCatalog] COMMERCE_PRODUCTS_JSON is invalid JSON: ${(error as Error).message}`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error('[CommerceCatalog] COMMERCE_PRODUCTS_JSON must be an array');
  }

  const ids = new Set<string>();
  return parsed.map((entry, index) => {
    if (!isRecord(entry)) {
      throw new Error(`[CommerceCatalog] Product at index ${index} must be an object`);
    }
    const { id, kind, name, description, currency, amountMinor, stripePriceId } = entry;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)) {
      throw new Error(`[CommerceCatalog] Product at index ${index} has an invalid id`);
    }
    if (ids.has(id)) throw new Error(`[CommerceCatalog] Duplicate product id: ${id}`);
    ids.add(id);
    if (kind !== 'cosmetic') {
      throw new Error(`[CommerceCatalog] Product ${id} must be a cosmetic`);
    }
    if (typeof name !== 'string' || !name.trim() || name.length > 120) {
      throw new Error(`[CommerceCatalog] Product ${id} has an invalid name`);
    }
    if (typeof description !== 'string' || description.length > 500) {
      throw new Error(`[CommerceCatalog] Product ${id} has an invalid description`);
    }
    if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) {
      throw new Error(`[CommerceCatalog] Product ${id} needs an uppercase ISO currency`);
    }
    currencyFractionDigits(currency);
    if (!Number.isSafeInteger(amountMinor) || (amountMinor as number) < 1) {
      throw new Error(`[CommerceCatalog] Product ${id} needs a positive integer amountMinor`);
    }
    if (stripePriceId !== undefined
      && (typeof stripePriceId !== 'string' || !/^price_[A-Za-z0-9_]+$/.test(stripePriceId))) {
      throw new Error(`[CommerceCatalog] Product ${id} has an invalid Stripe price id`);
    }
    return {
      id,
      kind,
      name: name.trim(),
      description: description.trim(),
      currency,
      amountMinor: amountMinor as number,
      ...(typeof stripePriceId === 'string' ? { stripePriceId } : {}),
    };
  });
}

function currencyFractionDigits(currency: string): number {
  try {
    const digits = new Intl.NumberFormat('en', { style: 'currency', currency })
      .resolvedOptions().maximumFractionDigits;
    if (typeof digits === 'number') return digits;
  } catch {
    throw new Error(`[CommerceCatalog] Product currency is not supported: ${currency}`);
  }
  throw new Error(`[CommerceCatalog] Could not resolve currency precision: ${currency}`);
}

export function readCommerceCatalog(): CommerceCatalog {
  const apiEnvironment = process.env.PAYPAL_ENVIRONMENT?.trim() ?? 'sandbox';
  if (apiEnvironment !== 'sandbox' && apiEnvironment !== 'live') {
    throw new Error('[CommerceCatalog] PAYPAL_ENVIRONMENT must be "sandbox" or "live"');
  }
  const rotationSizeValue = process.env.COMMERCE_ROTATION_SIZE;
  const rotationSize = rotationSizeValue === undefined ? 3 : Number(rotationSizeValue);
  if (!Number.isSafeInteger(rotationSize) || rotationSize < 1 || rotationSize > 100) {
    throw new Error('[CommerceCatalog] COMMERCE_ROTATION_SIZE must be an integer from 1 to 100');
  }

  return {
    products: parseProducts(process.env.COMMERCE_PRODUCTS_JSON),
    stripeSecretKey: readSecret('STRIPE_SECRET_KEY'),
    stripeWebhookSecret: readSecret('STRIPE_WEBHOOK_SECRET'),
    paypalClientId: readSecret('PAYPAL_CLIENT_ID'),
    paypalClientSecret: readSecret('PAYPAL_CLIENT_SECRET'),
    paypalWebhookId: readSecret('PAYPAL_WEBHOOK_ID'),
    paypalApiBase: apiEnvironment === 'live'
      ? 'https://api-m.paypal.com'
      : 'https://api-m.sandbox.paypal.com',
    rotationSize,
  };
}

export function resolveDailyShop(
  products: CommerceProduct[],
  utcDate: Date,
  rotationSize: number,
): CommerceProduct[] {
  if (products.length === 0) return [];
  const day = Math.floor(Date.UTC(
    utcDate.getUTCFullYear(),
    utcDate.getUTCMonth(),
    utcDate.getUTCDate(),
  ) / 86_400_000);
  const count = Math.min(rotationSize, products.length);
  const start = ((day % products.length) + products.length) % products.length;
  return Array.from({ length: count }, (_unused, offset) => products[(start + offset) % products.length]);
}
