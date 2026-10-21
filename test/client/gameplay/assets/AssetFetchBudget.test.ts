/**
 * The load budget — the four rules, each one asserted.
 *
 * A budget that is not measured is a comment. Every assertion here is on a
 * NUMBER the budget reports, and every one of them can fail: the concurrency
 * cap, the timeout, the retry bound, and the byte accounting.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  AssetFetchBudget,
  AssetFetchError,
  AssetFetchTimeoutError,
  DEFAULT_MAX_CONCURRENT_FETCHES,
  DEFAULT_MAX_RETRIES,
  isRetryableStatus,
  withCacheBust,
} from '@engine/gameplay/systems/assets/AssetFetchBudget';
import { MemoryAssetCache, contentHash } from '@engine/gameplay/systems/assets/AssetCache';

function okResponse(bytes: number): any {
  return {
    ok: true,
    status: 200,
    arrayBuffer: async () => new ArrayBuffer(bytes),
  };
}

function errorResponse(status: number): any {
  return {
    ok: false,
    status,
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}

describe('AssetFetchBudget — the concurrency cap', () => {
  it('defaults to six concurrent requests', () => {
    expect(DEFAULT_MAX_CONCURRENT_FETCHES).toBe(6);
    const budget = new AssetFetchBudget({ fetchFn: async () => okResponse(1) });
    expect(budget.getDiagnostics().maxConcurrentFetches).toBe(6);
  });

  it('never opens more than six requests at once', async () => {
    let inFlight = 0;
    let observedPeak = 0;
    const fetchFn = vi.fn(async () => {
      inFlight += 1;
      if (inFlight > observedPeak) observedPeak = inFlight;
      await new Promise((resolve) => setTimeout(resolve, 4));
      inFlight -= 1;
      return okResponse(8);
    });

    const budget = new AssetFetchBudget({ fetchFn, retryBaseDelayMs: 0 });
    await Promise.all(
      Array.from({ length: 24 }, (_unused, index) => budget.fetchBytes(`/asset-${index}`)),
    );

    // The cap is the point of the test, and it is asserted on BOTH the number
    // the fake observed and the number the budget reports: a budget that
    // under-reports its own concurrency is as wrong as one that exceeds it.
    expect(observedPeak).toBeLessThanOrEqual(DEFAULT_MAX_CONCURRENT_FETCHES);
    expect(budget.peakConcurrency).toBeLessThanOrEqual(DEFAULT_MAX_CONCURRENT_FETCHES);
    // And the cap must actually be REACHED, or the test would pass against a
    // budget that served every request one at a time.
    expect(observedPeak).toBeGreaterThan(1);
    expect(budget.peakConcurrency).toBeGreaterThan(1);
  });

  it('drains the queue: every queued request eventually runs', async () => {
    const fetchFn = vi.fn(async () => okResponse(4));
    const budget = new AssetFetchBudget({ fetchFn, retryBaseDelayMs: 0 });
    const results = await Promise.all(
      Array.from({ length: 15 }, (_unused, index) => budget.fetchBytes(`/queued-${index}`)),
    );
    expect(results.length).toBe(15);
    expect(fetchFn).toHaveBeenCalledTimes(15);
    expect(budget.inFlightCount).toBe(0);
    expect(budget.getDiagnostics().queued).toBe(0);
  });
});

describe('AssetFetchBudget — the per-request timeout', () => {
  /**
   * Settle the fetch, but FAIL FAST if it never settles.
   *
   * A planted defect that stops the budget from ever rejecting would
   * otherwise be discovered by the harness's 30-second timeout, which reports
   * "test timed out" and not WHICH property broke. Racing a deadline turns
   * that into an assertion about the budget: it settled, and it settled with
   * a timeout error.
   */
  async function settleWithin<T>(promise: Promise<T>, windowMs: number): Promise<T | Error | 'still-pending'> {
    const timeout = new Promise<'still-pending'>((resolve) => setTimeout(() => resolve('still-pending'), windowMs));
    return await Promise.race<T | Error | 'still-pending'>([
      promise.then(
        (value) => value,
        // The rejection is carried as a VALUE, not thrown, so the caller can
        // assert on the settled outcome (`toBeInstanceOf(AssetFetchTimeout
        // Error)`) rather than on a rejected promise. A non-Error rejection
        // is wrapped, so the outcome's type says what it is.
        (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
      ),
      timeout,
    ]);
  }

  it('aborts a request that outlives its time budget', async () => {
    let aborted = false;
    const fetchFn = vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
        const error = new Error('The operation was aborted.');
        error.name = 'AbortError';
        reject(error);
      });
    }));

    const budget = new AssetFetchBudget({
      fetchFn: fetchFn as unknown as typeof fetch,
      requestTimeoutMs: 20,
      maxRetries: 0,
    });

    const outcome = await settleWithin(budget.fetchBytes('/hangs-forever'), 2000);
    expect(outcome).not.toBe('still-pending');
    expect(outcome).toBeInstanceOf(AssetFetchTimeoutError);
    // The AbortController really fired — a timeout that only rejects the
    // promise would leave the request running and the slot held.
    expect(aborted).toBe(true);
    expect(budget.timeoutCount).toBe(1);
    expect(budget.inFlightCount).toBe(0);
  });

  it('releases the concurrency slot after a timeout', async () => {
    const budget = new AssetFetchBudget({
      fetchFn: ((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      })) as unknown as typeof fetch,
      requestTimeoutMs: 15,
      maxRetries: 0,
    });

    const outcome = await settleWithin(budget.fetchBytes('/hangs'), 2000);
    expect(outcome).not.toBe('still-pending');
    expect(outcome).toBeInstanceOf(AssetFetchTimeoutError);
    expect(budget.inFlightCount).toBe(0);
    expect(budget.getDiagnostics().queued).toBe(0);
  });
});

describe('AssetFetchBudget — the bounded retry', () => {
  it('retries a transient failure and succeeds', async () => {
    let attempts = 0;
    const fetchFn = vi.fn(async () => {
      attempts += 1;
      if (attempts < 3) return errorResponse(503);
      return okResponse(16);
    });

    const budget = new AssetFetchBudget({ fetchFn, maxRetries: 2, retryBaseDelayMs: 0 });
    const result = await budget.fetchBytes('/flaky');

    expect(attempts).toBe(3);
    expect(result.attempts).toBe(3);
    expect(budget.retryCount).toBe(2);
    expect(result.bytes.byteLength).toBe(16);
  });

  it('stops retrying at the bound', async () => {
    let attempts = 0;
    const fetchFn = vi.fn(async () => {
      attempts += 1;
      return errorResponse(503);
    });

    const budget = new AssetFetchBudget({ fetchFn, maxRetries: 2, retryBaseDelayMs: 0 });
    await expect(budget.fetchBytes('/always-broken')).rejects.toBeInstanceOf(AssetFetchError);

    // ONE attempt plus TWO retries. Not "at least", not "more than": a bound
    // that is not exactly counted is not a bound.
    expect(attempts).toBe(DEFAULT_MAX_RETRIES + 1);
    expect(budget.failureCount).toBe(1);
  });

  it('does NOT retry a 404 — the server gave the answer', async () => {
    let attempts = 0;
    const fetchFn = vi.fn(async () => {
      attempts += 1;
      return errorResponse(404);
    });

    const budget = new AssetFetchBudget({ fetchFn, maxRetries: 5, retryBaseDelayMs: 0 });
    await expect(budget.fetchBytes('/missing')).rejects.toBeInstanceOf(AssetFetchError);

    expect(attempts).toBe(1);
    expect(budget.retryCount).toBe(0);
  });

  it('classifies the retryable status codes', () => {
    expect(isRetryableStatus(408)).toBe(true);
    expect(isRetryableStatus(429)).toBe(true);
    expect(isRetryableStatus(500)).toBe(true);
    expect(isRetryableStatus(503)).toBe(true);
    expect(isRetryableStatus(404)).toBe(false);
    expect(isRetryableStatus(400)).toBe(false);
    expect(isRetryableStatus(200)).toBe(false);
  });
});

describe('AssetFetchBudget — bytes and the content-addressed cache', () => {
  it('counts the bytes that came off the network', async () => {
    const budget = new AssetFetchBudget({
      fetchFn: async () => okResponse(1024),
      retryBaseDelayMs: 0,
    });
    await budget.fetchBytes('/one');
    await budget.fetchBytes('/two');
    expect(budget.networkBytes).toBe(2048);
    expect(budget.getDiagnostics().networkBytes).toBe(2048);
  });

  it('stores the bytes under their CONTENT hash, so one file is stored once', async () => {
    const cache = new MemoryAssetCache();
    const budget = new AssetFetchBudget({ cache, fetchFn: async () => okResponse(64), retryBaseDelayMs: 0 });

    const first = await budget.fetchBytes('/model.glb');
    const second = await budget.fetchBytes('/the-same-model.glb');

    expect(first.contentHash).toBe(second.contentHash);
    expect(first.contentHash).toBe(contentHash(first.bytes));
    // ONE key, because the key is the content.
    expect(await cache.keys()).toEqual([first.contentHash]);
  });

  it('reads cached bytes back and counts them as cache bytes', async () => {
    const cache = new MemoryAssetCache();
    const budget = new AssetFetchBudget({ cache, fetchFn: async () => okResponse(32), retryBaseDelayMs: 0 });

    const result = await budget.fetchBytes('/cached');
    const read = await budget.readContent(result.contentHash);

    expect(read).not.toBeNull();
    expect(read!.byteLength).toBe(32);
    expect(budget.cacheBytes).toBe(32);
    expect(budget.networkBytes).toBe(32);
  });
});

describe('AssetFetchBudget — the cache-bust is derived from the content', () => {
  it('sends the known content hash as the cache-bust', async () => {
    const seen: string[] = [];
    const budget = new AssetFetchBudget({
      fetchFn: (async (url: string) => {
        seen.push(url);
        return okResponse(8);
      }) as unknown as typeof fetch,
      retryBaseDelayMs: 0,
    });

    await budget.fetchBytes('/models/tree.glb', { knownContentHash: 'abc123' });
    expect(seen[0]).toBe('/models/tree.glb?v=abc123');
  });

  it('appends to a URL that already has a query', () => {
    expect(withCacheBust('/a.glb?x=1', 'deadbeef')).toBe('/a.glb?x=1&v=deadbeef');
    expect(withCacheBust('/a.glb', null)).toBe('/a.glb');
  });

  it('changes the cache-bust when the content changes — the literal ?v=1 could not', () => {
    const before = withCacheBust('/models/tree.glb', contentHash(new Uint8Array([1, 2, 3])));
    const after = withCacheBust('/models/tree.glb', contentHash(new Uint8Array([1, 2, 4])));
    expect(before).not.toBe(after);
    expect(before).not.toBe('/models/tree.glb?v=1');
  });
});
