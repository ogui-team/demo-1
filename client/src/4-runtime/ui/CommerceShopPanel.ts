import { OGUI } from '@engine/2-systems/render/ui/OGUITheme';

interface ShopProduct {
  id: string;
  name: string;
  description: string;
  currency: string;
  amountMinor: number;
  providers: string[];
}

interface ShopResponse {
  date: string;
  products: ShopProduct[];
}

interface EntitlementsResponse {
  productIds: string[];
  equippedProductId: string | null;
}

interface CommerceShopPanelOptions {
  httpBaseUrl: string;
  onEquip: (productId: string | null) => void;
  fetchImpl?: typeof fetch;
  navigate?: (url: string) => void;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class CommerceShopPanel {
  private readonly fetchImpl: typeof fetch;
  private readonly navigate: (url: string) => void;
  private root: HTMLElement | null = null;
  private status: HTMLElement | null = null;
  private products: ShopProduct[] = [];
  private ownedProductIds = new Set<string>();
  private equippedProductId: string | null = null;
  private signedIn = false;
  private requestGeneration = 0;
  private readonly keyHandler: (event: KeyboardEvent) => void;

  constructor(private readonly options: CommerceShopPanelOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch.bind(globalThis);
    this.navigate = options.navigate ?? ((url) => window.location.assign(url));
    this.keyHandler = (event) => {
      if (!this.root?.isConnected) return;
      event.stopPropagation();
      if (event.key === 'Escape') {
        event.preventDefault();
        this.close();
      }
    };
  }

  open(): void {
    if (!this.root) this.createRoot();
    if (!this.root?.isConnected) document.body.appendChild(this.root!);
    document.addEventListener('keydown', this.keyHandler);
    void this.processReturnAndRefresh();
  }

  close(): void {
    this.requestGeneration += 1;
    document.removeEventListener('keydown', this.keyHandler);
    this.root?.remove();
  }

  destroy(): void {
    this.close();
    this.root = null;
    this.status = null;
    this.products = [];
    this.ownedProductIds.clear();
  }

  private createRoot(): void {
    const root = document.createElement('section');
    root.id = 'commerce-shop-panel';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'Cosmetic shop');
    Object.assign(root.style, {
      position: 'fixed',
      inset: '0',
      zIndex: String(OGUI.zDialog),
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '24px',
      background: 'rgba(0, 0, 0, 0.82)',
      color: '#f1e8d0',
      fontFamily: 'monospace',
    });

    const frame = document.createElement('div');
    Object.assign(frame.style, {
      width: 'min(760px, 100%)',
      maxHeight: 'min(82vh, 760px)',
      overflow: 'auto',
      padding: '24px',
      border: '1px solid #b68b4c',
      background: '#171512',
      boxShadow: '0 12px 48px rgba(0,0,0,.7)',
    });

    const header = document.createElement('header');
    Object.assign(header.style, { display: 'flex', justifyContent: 'space-between', gap: '16px' });
    const title = document.createElement('h2');
    title.textContent = 'COSMETIC SHOP';
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = 'CLOSE [ESC]';
    close.addEventListener('click', () => this.close());
    header.append(title, close);

    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    this.status = status;

    const products = document.createElement('div');
    products.id = 'commerce-shop-products';
    products.setAttribute('aria-live', 'polite');

    frame.append(header, status, products);
    root.appendChild(frame);
    this.root = root;
    this.renderProducts();
  }

  private async processReturnAndRefresh(): Promise<void> {
    const generation = ++this.requestGeneration;
    const params = new URLSearchParams(window.location.search);
    const paypalOrderId = params.get('token');
    const result = params.get('shop_result');

    if (paypalOrderId) {
      this.setStatus('Verifying PayPal payment with the server…');
      try {
        const capture = await this.requestJson<{ state: 'completed' | 'pending' }>(
          '/checkout/paypal/capture',
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ orderId: paypalOrderId }),
          },
        );
        if (generation !== this.requestGeneration) return;
        this.setStatus(capture.state === 'completed'
          ? 'Payment confirmed. Refreshing your owned cosmetics…'
          : 'PayPal is still processing the payment. Your cosmetic appears after confirmation.');
        this.clearReturnParameters();
      } catch (error) {
        if (generation !== this.requestGeneration) return;
        this.setStatus(`PayPal capture failed: ${errorText(error)}`);
      }
    } else if (result === 'success') {
      this.setStatus('Checkout returned. The server is checking the provider confirmation…');
      this.clearReturnParameters();
    } else if (result === 'cancelled') {
      this.setStatus('Checkout was cancelled.');
      this.clearReturnParameters();
    } else {
      this.setStatus('Loading today’s cosmetics…');
    }

    await this.refresh(generation, !!paypalOrderId || !!result);
  }

  private clearReturnParameters(): void {
    const cleanUrl = `${window.location.pathname}${window.location.hash}`;
    window.history.replaceState(null, '', cleanUrl);
  }

  private async refresh(generation = this.requestGeneration, preserveReturnStatus = false): Promise<void> {
    try {
      const shop = await this.requestJson<ShopResponse>('/shop');
      if (generation !== this.requestGeneration) return;
      this.products = shop.products;

      const response = await this.fetchImpl(`${this.options.httpBaseUrl}/api/commerce/entitlements`, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      });
      if (response.status === 401) {
        this.signedIn = false;
        this.ownedProductIds.clear();
        this.equippedProductId = null;
        this.setStatus('Sign in with PLAY ONLINE to buy or equip cosmetics.');
      } else {
        const entitlements = await this.readJson<EntitlementsResponse>(response);
        if (generation !== this.requestGeneration) return;
        this.signedIn = true;
        this.ownedProductIds = new Set(entitlements.productIds);
        this.equippedProductId = entitlements.equippedProductId;
        if (!preserveReturnStatus) this.setStatus(`Daily rotation: ${shop.date}`);
      }
      this.renderProducts();
    } catch (error) {
      if (generation !== this.requestGeneration) return;
      this.setStatus(`Shop unavailable: ${errorText(error)}`);
      this.renderProducts();
    }
  }

  private async requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await this.fetchImpl(`${this.options.httpBaseUrl}/api/commerce${path}`, {
      ...init,
      credentials: 'include',
      cache: 'no-store',
    });
    return this.readJson<T>(response);
  }

  private async readJson<T>(response: Response): Promise<T> {
    if (!response.headers.get('content-type')?.includes('application/json')) {
      throw new Error('The server did not return JSON for the commerce request.');
    }
    const body = await response.json() as T | { error?: string };
    if (!response.ok) {
      const code = typeof body === 'object' && body !== null && 'error' in body
        ? String(body.error)
        : `HTTP ${response.status}`;
      throw new Error(code);
    }
    return body as T;
  }

  private renderProducts(): void {
    const list = this.root?.querySelector<HTMLElement>('#commerce-shop-products');
    if (!list) return;
    list.replaceChildren();

    if (this.products.length === 0) {
      const empty = document.createElement('p');
      empty.textContent = 'No cosmetics are currently available.';
      list.appendChild(empty);
      return;
    }

    for (const product of this.products) {
      const card = document.createElement('article');
      Object.assign(card.style, {
        padding: '16px 0',
        borderTop: '1px solid #55442c',
      });
      const name = document.createElement('h3');
      name.textContent = product.name;
      const description = document.createElement('p');
      description.textContent = product.description;
      const price = document.createElement('p');
      price.textContent = new Intl.NumberFormat(undefined, {
        style: 'currency',
        currency: product.currency,
      }).format(product.amountMinor / 10 ** currencyFractionDigits(product.currency));
      card.append(name, description, price);

      if (this.ownedProductIds.has(product.id)) {
        const equip = document.createElement('button');
        equip.type = 'button';
        const isEquipped = this.equippedProductId === product.id;
        equip.textContent = isEquipped ? 'EQUIPPED' : 'EQUIP CAPE';
        equip.disabled = isEquipped;
        equip.addEventListener('click', () => void this.equip(product.id));
        card.appendChild(equip);
      } else {
        for (const provider of product.providers) {
          const checkout = document.createElement('button');
          checkout.type = 'button';
          checkout.textContent = `BUY WITH ${provider.toUpperCase()}`;
          checkout.disabled = !this.signedIn;
          checkout.addEventListener('click', () => void this.startCheckout(product.id, provider));
          card.appendChild(checkout);
        }
      }
      list.appendChild(card);
    }

    if (this.signedIn && this.equippedProductId) {
      const unequip = document.createElement('button');
      unequip.type = 'button';
      unequip.textContent = 'UNEQUIP COSMETIC';
      unequip.addEventListener('click', () => void this.equip(null));
      list.appendChild(unequip);
    }
  }

  private async startCheckout(productId: string, provider: string): Promise<void> {
    this.setStatus('Creating checkout with the server…');
    try {
      const checkout = await this.requestJson<{ checkoutUrl: string }>('/checkout', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ productId, provider }),
      });
      const url = new URL(checkout.checkoutUrl);
      if (url.protocol !== 'https:') throw new Error('The payment provider returned an insecure checkout URL.');
      this.navigate(url.toString());
    } catch (error) {
      this.setStatus(`Checkout failed: ${errorText(error)}`);
    }
  }

  private async equip(productId: string | null): Promise<void> {
    this.setStatus('Saving cosmetic selection…');
    try {
      const result = await this.requestJson<{ equippedProductId: string | null }>('/equipped', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ productId }),
      });
      this.equippedProductId = result.equippedProductId;
      this.options.onEquip(result.equippedProductId);
      this.setStatus(result.equippedProductId ? 'Cosmetic equipped.' : 'Cosmetic unequipped.');
      this.renderProducts();
    } catch (error) {
      this.setStatus(`Could not equip cosmetic: ${errorText(error)}`);
    }
  }

  private setStatus(message: string): void {
    if (this.status) this.status.textContent = message;
  }
}

function currencyFractionDigits(currency: string): number {
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency,
  }).resolvedOptions().maximumFractionDigits ?? 2;
}
