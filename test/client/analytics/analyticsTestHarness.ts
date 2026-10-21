/**
 * Shared harness for the client analytics tests.
 *
 * TWO THINGS IT EXISTS FOR
 * -------------------------
 *
 * 1. A `localStorage` in a `node` test environment.
 *
 *    The suite default is `node` and the `happy-dom` marker is applied only
 *    to the files that empirically need a DOM. The analytics consent needs a
 *    storage, not a DOM, so the harness installs a four-method memory
 *    storage instead of paying a browser per file. It also lets a test make
 *    the storage THROW, which is the case that matters: a restricted browser
 *    must read as DENIED, not as an error.
 *
 * 2. Fresh module instances.
 *
 *    The consent state and the analytics service are module-level singletons
 *    (they have to be — there is one consent and one event log per client).
 *    A test that imports them statically shares them with every other test in
 *    the file, so the harness resets the module registry and re-imports them
 *    dynamically. `vi.resetModules()` only affects DYNAMIC imports, which is
 *    exactly why these modules are loaded through the harness and not at the
 *    top of a test file.
 */

import { vi } from 'vitest';

export class MemoryStorage {
  private readonly entries = new Map<string, string>();

  /** When set, every call throws — the "restricted browser" case. */
  public throwOnAccess = false;

  get length(): number {
    return this.entries.size;
  }

  key(index: number): string | null {
    const keys = [...this.entries.keys()];
    return index >= 0 && index < keys.length ? keys[index] : null;
  }

  getItem(key: string): string | null {
    if (this.throwOnAccess) {
      throw new Error('storage access denied');
    }
    return this.entries.has(key) ? (this.entries.get(key) as string) : null;
  }

  setItem(key: string, value: string): void {
    if (this.throwOnAccess) {
      throw new Error('storage access denied');
    }
    this.entries.set(key, String(value));
  }

  removeItem(key: string): void {
    if (this.throwOnAccess) {
      throw new Error('storage access denied');
    }
    this.entries.delete(key);
  }

  clear(): void {
    if (this.throwOnAccess) {
      throw new Error('storage access denied');
    }
    this.entries.clear();
  }
}

/** Install a fresh memory storage as `globalThis.localStorage`. */
export function installMemoryStorage(): MemoryStorage {
  const storage = new MemoryStorage();
  (globalThis as unknown as { localStorage: MemoryStorage }).localStorage = storage;
  return storage;
}

/** A JSON response, the way the analytics endpoint is expected to answer. */
export function jsonResponse(status = 200, body: unknown = { accepted: true }): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** A response that is NOT JSON — the dev server's `index.html` fallback. */
export function htmlResponse(status = 200): Response {
  return new Response('<!doctype html><html><body>TITAN</body></html>', {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

export interface AnalyticsModules {
  consent: typeof import('@engine/4-runtime/analytics/AnalyticsConsent');
  policy: typeof import('@engine/4-runtime/analytics/AnalyticsOutboundPolicy');
  gateway: typeof import('@engine/4-runtime/analytics/AnalyticsGateway');
  service: typeof import('@engine/2-systems/gameplay/systems/AnalyticsService');
}

/**
 * Load a FRESH set of the analytics modules.
 *
 * The service and the consent are singletons on purpose, so every test gets
 * its own by resetting the module registry first.
 */
export async function loadAnalyticsModules(): Promise<AnalyticsModules> {
  vi.resetModules();
  const consent = await import('@engine/4-runtime/analytics/AnalyticsConsent');
  const policy = await import('@engine/4-runtime/analytics/AnalyticsOutboundPolicy');
  const gateway = await import('@engine/4-runtime/analytics/AnalyticsGateway');
  const service = await import('@engine/2-systems/gameplay/systems/AnalyticsService');
  return { consent, policy, gateway, service };
}
