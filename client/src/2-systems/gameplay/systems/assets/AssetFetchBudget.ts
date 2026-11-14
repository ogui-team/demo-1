/**
 * AssetFetchBudget — the network budget every asset fetch goes through.
 *
 * WHY A BUDGET AND NOT A LOADER
 * -----------------------------
 * A loader answers "how do I turn bytes into a texture". A budget answers "how
 * many bytes am I allowed to have in flight, for how long, and how many times
 * may I ask again". Those are different questions, and the second one was
 * nobody's job before this module: `AssetLoader` had one `GLTFLoader` and one
 * `TextureLoader`, each of which would open as many requests as it was asked
 * to, none of which had a timeout, and none of which could be cancelled.
 *
 * THE FOUR RULES
 * --------------
 *  1. AT MOST `maxConcurrentFetches` REQUESTS IN FLIGHT. Not "about six" —
 *     a hard cap, because a level that preloads 400 props would otherwise
 *     open 400 sockets, and the browser's own connection limit would then
 *     decide the concurrency, silently and per-origin.
 *  2. EVERY REQUEST HAS A TIMEOUT, ENFORCED WITH AN `AbortController`. A
 *     fetch that hangs forever holds a concurrency slot forever, and a budget
 *     whose slots can be held forever is a budget that eventually serves
 *     nobody.
 *  3. RETRIES ARE BOUNDED AND ONLY FOR CAUSES THAT CAN RESOLVE THEMSELVES.
 *     A timeout, a dropped connection, a 503 and a 429 can all clear; a 404
 *     cannot. Retrying a 404 three times is three times the latency for the
 *     same answer.
 *  4. BYTES ARE COUNTED WHERE THEY ARE SPENT. Network bytes and cache-served
 *     bytes are different numbers and both matter: the first is bandwidth,
 *     the second is what the cache is worth.
 *
 * THE CACHE IS CONTENT-ADDRESSED, AND THE CACHE-BUST IS THE HASH
 * --------------------------------------------------------------
 * The cache key is the hash of the CONTENT, not the URL, so identical bytes
 * are stored once. That leaves one question the URL cannot answer on its own:
 * "has the file at this URL changed?" — and the answer has to come from
 * somewhere other than the URL, because the URL is exactly what did not
 * change. The answer is the hash of what was last fetched from it, which
 * `AssetCacheManifest` stores. So the request URL carries the PREVIOUS hash
 * as its cache-bust (`?v=<hash>`), and a server that honours it answers 304
 * when the bytes are the same. The literal `?v=1` this replaces never changed
 * and so never invalidated anything.
 *
 * Everything here is deliberately free of Three.js: a budget that imported the
 * renderer could not be tested without a GPU.
 */

import { contentHash, type AssetCache, type AssetCacheManifest } from './AssetCache';

/** Hard cap on simultaneous in-flight asset requests. */
export const DEFAULT_MAX_CONCURRENT_FETCHES = 6;

/** Per-request wall-clock budget. A request that outlives it is aborted. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

/** EXTRA attempts after the first one. `2` means up to three tries total. */
export const DEFAULT_MAX_RETRIES = 2;

/** Base delay for the exponential backoff between retries. */
export const DEFAULT_RETRY_BASE_DELAY_MS = 250;

/**
 * The status codes worth asking again.
 *
 * 408 Request Timeout and 429 Too Many Requests are the server telling us to
 * come back. 5xx is the server failing in a way that is usually transient.
 * Everything else — and that includes every 4xx that is not 408 or 429 — is
 * the server telling us the answer, and asking again changes nothing.
 */
export function isRetryableStatus(status: number): boolean {
  if (status === 408 || status === 429) return true;
  return status >= 500 && status <= 599;
}

/** Raised when a request exceeds its time budget and is aborted. */
export class AssetFetchTimeoutError extends Error {
  readonly url: string;
  readonly timeoutMs: number;

  constructor(url: string, timeoutMs: number) {
    super(`[AssetFetchBudget] Request for '${url}' exceeded ${timeoutMs}ms and was aborted.`);
    this.name = 'AssetFetchTimeoutError';
    this.url = url;
    this.timeoutMs = timeoutMs;
  }
}

/** Raised when a request fails in a way that is not worth retrying. */
export class AssetFetchError extends Error {
  readonly url: string;
  readonly status: number | null;
  readonly retryable: boolean;

  constructor(url: string, message: string, status: number | null, retryable: boolean) {
    super(`[AssetFetchBudget] ${message}`);
    this.name = 'AssetFetchError';
    this.url = url;
    this.status = status;
    this.retryable = retryable;
  }
}

export interface AssetFetchBudgetOptions {
  readonly maxConcurrentFetches?: number;
  readonly requestTimeoutMs?: number;
  readonly maxRetries?: number;
  readonly retryBaseDelayMs?: number;
  /** Content-addressed store. Optional: without one every fetch is a network fetch. */
  readonly cache?: (AssetCache & Partial<AssetCacheManifest>) | null;
  /** Injected for tests. Defaults to the platform timers. */
  readonly setTimeoutFn?: (handler: () => void, ms: number) => unknown;
  readonly clearTimeoutFn?: (handle: unknown) => void;
  /** Injected for tests. Defaults to the global `fetch`. */
  readonly fetchFn?: typeof fetch;
}

export interface AssetFetchResult {
  readonly url: string;
  readonly bytes: ArrayBuffer;
  /** True when the bytes came from the cache rather than the network. */
  readonly fromCache: boolean;
  /** The content hash the bytes are stored under. */
  readonly contentHash: string;
  /** How many network attempts it took, including the successful one. */
  readonly attempts: number;
}

/** The options a single fetch accepts, beyond the budget's own defaults. */
export interface AssetFetchOptions {
  /** Per-request timeout override, in milliseconds. */
  readonly timeoutMs?: number;
  /** Extra attempts after the first one. */
  readonly maxRetries?: number;
  /** Hash of the bytes last fetched from this URL, used as the cache-bust. */
  readonly knownContentHash?: string | null;
  /** Passed through to `fetch` (credentials, mode, headers). */
  readonly requestInit?: RequestInit;
  /**
   * Response guard, run after the `ok` check and before the body is read.
   *
   * Returns a rejection reason, or null to accept. This exists for the
   * `historyApiFallback` trap: a dev server answers every unmatched path with
   * `index.html`, HTTP 200, `content-type: text/html` — a response that IS ok
   * and is NOT the file. Without a guard the budget happily hands HTML bytes
   * to a parser, which reports a corrupt asset instead of a missing one.
   * The returned reason must be non-retryable: a missing file does not
   * become present by asking again.
   */
  readonly rejectResponse?: (response: Response) => string | null;
  /**
   * Skip the content-addressed store for this response.
   *
   * For PARTIAL reads: a byte range fetched with `Range: bytes=x-y` is not
   * the file at the URL, and writing the span under its content hash (a)
   * pollutes the store with fragments and (b) collides in the URL→hash
   * manifest, which assumes one URL answers with one body. Range callers
   * set this and own their span assembly.
   */
  readonly skipCache?: boolean;
}

interface QueueEntry {
  readonly url: string;
  readonly resolve: (result: AssetFetchResult) => void;
  readonly reject: (error: unknown) => void;
  readonly requestInit: RequestInit | undefined;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly attempt: number;
  readonly rejectResponse?: (response: Response) => string | null;
  readonly skipCache?: boolean;
}

/**
 * The budget. One instance per client; it owns the concurrency slots.
 */
export class AssetFetchBudget {
  private readonly maxConcurrentFetches: number;
  private readonly requestTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly cache: (AssetCache & Partial<AssetCacheManifest>) | null;
  private readonly setTimeoutFn: (handler: () => void, ms: number) => unknown;
  private readonly clearTimeoutFn: (handle: unknown) => void;
  private readonly fetchFn: typeof fetch;

  private readonly queue: QueueEntry[] = [];
  private inFlight = 0;

  private networkBytesTotal = 0;
  private cacheBytesTotal = 0;
  private requestCountTotal = 0;
  private retryCountTotal = 0;
  private failureCountTotal = 0;
  private peakConcurrencyTotal = 0;
  private timeoutCountTotal = 0;

  constructor(options: AssetFetchBudgetOptions = {}) {
    this.maxConcurrentFetches = Math.max(1, options.maxConcurrentFetches ?? DEFAULT_MAX_CONCURRENT_FETCHES);
    this.requestTimeoutMs = Math.max(1, options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
    this.maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_MAX_RETRIES);
    this.retryBaseDelayMs = Math.max(0, options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS);
    this.cache = options.cache ?? null;
    this.setTimeoutFn = options.setTimeoutFn ?? ((handler, ms) => setTimeout(handler, ms));
    this.clearTimeoutFn = options.clearTimeoutFn ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  }

  /** Requests currently holding a concurrency slot. */
  get inFlightCount(): number {
    return this.inFlight;
  }

  /** The highest concurrency this budget has ever reached. */
  get peakConcurrency(): number {
    return this.peakConcurrencyTotal;
  }

  /** Bytes that came off the network. */
  get networkBytes(): number {
    return this.networkBytesTotal;
  }

  /** Bytes that came out of the cache. */
  get cacheBytes(): number {
    return this.cacheBytesTotal;
  }

  /**
   * The content-addressed store this budget writes into.
   *
   * Exposed so the ONE owner of the manifest is reachable from the loader
   * without a second reference to the store. Two references to one store is
   * two owners of one mapping, and the second owner is where the drift starts.
   */
  get store(): (AssetCache & Partial<AssetCacheManifest>) | null {
    return this.cache;
  }

  /** Total requests started, retries included. */
  get requestCount(): number {
    return this.requestCountTotal;
  }

  /** How many of those were retries. */
  get retryCount(): number {
    return this.retryCountTotal;
  }

  /** How many ended in a failure the caller saw. */
  get failureCount(): number {
    return this.failureCountTotal;
  }

  /** How many requests were aborted by the per-request timeout. */
  get timeoutCount(): number {
    return this.timeoutCountTotal;
  }

  getDiagnostics(): Record<string, unknown> {
    return {
      maxConcurrentFetches: this.maxConcurrentFetches,
      requestTimeoutMs: this.requestTimeoutMs,
      maxRetries: this.maxRetries,
      inFlight: this.inFlight,
      queued: this.queue.length,
      peakConcurrency: this.peakConcurrencyTotal,
      networkBytes: this.networkBytesTotal,
      cacheBytes: this.cacheBytesTotal,
      requestCount: this.requestCountTotal,
      retryCount: this.retryCountTotal,
      failureCount: this.failureCountTotal,
      timeoutCount: this.timeoutCountTotal,
      hasCache: this.cache !== null,
    };
  }

  /**
   * Fetch a URL's bytes, inside the budget.
   *
   * The cache is consulted by CONTENT, which means the caller has to know the
   * hash of the bytes it wants before it has them — which is circular for a
   * cold cache. So the cache is used the way a content-addressed cache
   * actually works in practice: the MANIFEST maps URL to the hash last seen
   * for it, the request carries that hash as its cache-bust, and the response
   * is hashed and stored. The manifest is owned by the caller (the
   * `ResourceManager` or the loader), and this class only deals in bytes.
   */
  async fetchBytes(url: string, options: AssetFetchOptions = {}): Promise<AssetFetchResult> {
    const timeoutMs = options.timeoutMs ?? this.requestTimeoutMs;
    const maxRetries = options.maxRetries ?? this.maxRetries;
    const requestUrl = withCacheBust(url, options.knownContentHash ?? null);

    return await this.enqueue({
      url: requestUrl,
      requestInit: options.requestInit,
      timeoutMs,
      maxRetries,
      attempt: 1,
      rejectResponse: options.rejectResponse,
      skipCache: options.skipCache,
    });
  }

  /**
   * Store bytes in the cache under their content hash and return the hash.
   *
   * The cache key is the CONTENT, so the same bytes fetched from two URLs are
   * stored once. This is the function that makes "content-addressed" true
   * rather than aspirational.
   */
  async storeContent(bytes: ArrayBuffer): Promise<string> {
    const hash = contentHash(bytes);
    if (this.cache) {
      await this.cache.put(hash, bytes);
    }
    return hash;
  }

  /**
   * Read cached bytes by content hash.
   *
   * `bytesServedFromCache` is incremented here, and only here — a cache hit
   * that did not go through this method did not save a download.
   */
  async readContent(hash: string): Promise<ArrayBuffer | null> {
    if (!this.cache) return null;
    const bytes = await this.cache.get(hash);
    if (!bytes) return null;
    this.cacheBytesTotal += bytes.byteLength;
    return bytes;
  }

  private enqueue(entry: Omit<QueueEntry, 'resolve' | 'reject'>): Promise<AssetFetchResult> {
    return new Promise<AssetFetchResult>((resolve, reject) => {
      this.queue.push({ ...entry, resolve, reject });
      this.pump();
    });
  }

  private pump(): void {
    while (this.inFlight < this.maxConcurrentFetches && this.queue.length > 0) {
      const entry = this.queue.shift();
      if (!entry) break;
      this.inFlight += 1;
      this.requestCountTotal += 1;
      if (this.inFlight > this.peakConcurrencyTotal) this.peakConcurrencyTotal = this.inFlight;

      void this.run(entry).finally(() => {
        this.inFlight -= 1;
        this.pump();
      });
    }
  }

  private async run(entry: QueueEntry): Promise<void> {
    try {
      const bytes = await this.attemptFetch(entry);
      const hash = contentHash(bytes);
      if (this.cache && !entry.skipCache) {
        await this.cache.put(hash, bytes);
      }
      this.networkBytesTotal += bytes.byteLength;
      entry.resolve({
        url: entry.url,
        bytes,
        fromCache: false,
        contentHash: hash,
        attempts: entry.attempt,
      });
    } catch (error) {
      const retryable = isRetryableError(error);
      if (retryable && entry.attempt <= entry.maxRetries) {
        this.retryCountTotal += 1;
        const delay = this.retryBaseDelayMs * Math.pow(2, entry.attempt - 1);
        await this.sleep(delay);
        this.queue.push({ ...entry, attempt: entry.attempt + 1 });
        return;
      }
      this.failureCountTotal += 1;
      entry.reject(error);
    }
  }

  private async attemptFetch(entry: QueueEntry): Promise<ArrayBuffer> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = this.setTimeoutFn(() => {
      timedOut = true;
      controller.abort();
    }, entry.timeoutMs);

    try {
      const response = await this.fetchFn(entry.url, {
        ...(entry.requestInit ?? {}),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new AssetFetchError(
          entry.url,
          `Request for '${entry.url}' failed with HTTP ${response.status}.`,
          response.status,
          isRetryableStatus(response.status),
        );
      }

      // The caller's response guard runs BEFORE the body is read: the
      // historyApiFallback trap is a 200 response that is not the file, and
      // the only way to tell is a header. A guarded rejection is never
      // retried — a missing file does not become present by asking again.
      if (entry.rejectResponse) {
        const reason = entry.rejectResponse(response);
        if (reason !== null) {
          throw new AssetFetchError(
            entry.url,
            `Request for '${entry.url}' was rejected by its response guard: ${reason}`,
            response.status,
            false,
          );
        }
      }

      return await response.arrayBuffer();
    } catch (error) {
      if (timedOut) {
        this.timeoutCountTotal += 1;
        throw new AssetFetchTimeoutError(entry.url, entry.timeoutMs);
      }
      if (error instanceof AssetFetchError) throw error;
      // An abort that was not ours (the caller cancelled) is not a failure of
      // the request; it is a cancellation, and it is not retryable.
      if (isAbortError(error)) {
        throw new AssetFetchError(entry.url, `Request for '${entry.url}' was aborted.`, null, false);
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new AssetFetchError(entry.url, `Request for '${entry.url}' failed: ${message}`, null, true);
    } finally {
      this.clearTimeoutFn(timer);
    }
  }

  private sleep(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.setTimeoutFn(() => resolve(), ms);
    });
  }
}

/** Whether an error is worth another attempt. */
export function isRetryableError(error: unknown): boolean {
  if (error instanceof AssetFetchTimeoutError) return true;
  if (error instanceof AssetFetchError) return error.retryable;
  if (isAbortError(error)) return false;
  return true;
}

function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { name?: string }).name === 'AbortError';
}

/**
 * Add the content-hash cache-bust to a URL.
 *
 * The bust is the hash of the bytes last fetched from that URL. It is
 * meaningful only when it CHANGES, which is why the literal `?v=1` this
 * replaces was useless: it never changed, so it never invalidated anything.
 * A URL that already carries a query gets `&v=`.
 */
export function withCacheBust(url: string, contentHashOrNull: string | null): string {
  if (!contentHashOrNull) return url;
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}v=${contentHashOrNull}`;
}
