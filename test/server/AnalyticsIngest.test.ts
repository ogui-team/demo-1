/**
 * The analytics ingest — the server side of the client's telemetry batches.
 *
 * A8's client is complete and green, and it POSTs to
 * `/api/diagnostics/analytics`. **The route did not exist**, so every flush
 * was a 404 and the gateway's "sent" counter stayed at zero forever. These
 * tests exist so the route cannot quietly disappear again, and so the BOUNDS
 * cannot be loosened without someone deciding to.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  ANALYTICS_INGEST_MAX_BATCHES,
  ANALYTICS_INGEST_MAX_EVENTS,
  ANALYTICS_INGEST_SCHEMA_VERSION,
  analyticsIngestStats,
  ingestAnalyticsBatch,
  noteAnalyticsBytes,
  recentAnalyticsBatches,
  resetAnalyticsIngestForTests,
} from '../../server/src/session/AnalyticsIngest';

function validBatch(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: ANALYTICS_INGEST_SCHEMA_VERSION,
    sessionId: 'local-session',
    sentAt: 1_700_000_000_000,
    events: [{ kind: 'boot', durationMs: 12 }],
    ...overrides,
  };
}

describe('the analytics ingest', () => {
  beforeEach(() => {
    resetAnalyticsIngestForTests();
  });

  it('accepts a well-formed batch and COUNTS it', () => {
    const result = ingestAnalyticsBatch(validBatch());
    expect(result.ok).toBe(true);
    const stats = analyticsIngestStats();
    expect(stats.batchesReceived).toBe(1);
    expect(stats.eventsReceived).toBe(1);
    expect(stats.lastSchemaVersion).toBe(ANALYTICS_INGEST_SCHEMA_VERSION);
    expect(stats.lastBatchAt).not.toBeNull();
  });

  it('rejects a body that is not an object', () => {
    for (const bad of [null, 'nope', 42, [1, 2, 3]]) {
      const result = ingestAnalyticsBatch(bad);
      expect(result.ok).toBe(false);
    }
    const stats = analyticsIngestStats();
    expect(stats.batchesReceived).toBe(0);
    expect(stats.batchesRejected).toBe(4);
    expect(stats.rejectedReasons['not-an-object']).toBe(4);
  });

  it('rejects a schema version it does not understand', () => {
    const result = ingestAnalyticsBatch(validBatch({ schemaVersion: 99 }));
    expect(result.ok).toBe(false);
    expect(analyticsIngestStats().rejectedReasons['unknown-schema-version']).toBe(1);
  });

  it('rejects a batch whose session id is not a string', () => {
    const result = ingestAnalyticsBatch(validBatch({ sessionId: 17 }));
    expect(result.ok).toBe(false);
    expect(analyticsIngestStats().rejectedReasons['bad-session-id']).toBe(1);
  });

  it('rejects a batch whose events are not an array', () => {
    const result = ingestAnalyticsBatch(validBatch({ events: { kind: 'boot' } }));
    expect(result.ok).toBe(false);
    expect(analyticsIngestStats().rejectedReasons['bad-events']).toBe(1);
  });

  it('rejects an event that is not an object', () => {
    const result = ingestAnalyticsBatch(validBatch({ events: ['not-an-object'] }));
    expect(result.ok).toBe(false);
    expect(analyticsIngestStats().rejectedReasons['bad-event']).toBe(1);
  });

  it('BOUNDS the events per batch', () => {
    const events = Array.from({ length: ANALYTICS_INGEST_MAX_EVENTS + 1 }, (_, i) => ({ i }));
    const result = ingestAnalyticsBatch(validBatch({ events }));
    expect(result.ok).toBe(false);
    expect(analyticsIngestStats().rejectedReasons['too-many-events']).toBe(1);
    expect(analyticsIngestStats().batchesReceived).toBe(0);
  });

  it('BOUNDS the retained buffer — a public POST is not a memory leak', () => {
    for (let i = 0; i < ANALYTICS_INGEST_MAX_BATCHES + 10; i += 1) {
      expect(ingestAnalyticsBatch(validBatch({ sessionId: `s-${i}` })).ok).toBe(true);
    }
    expect(recentAnalyticsBatches(1000).length).toBe(ANALYTICS_INGEST_MAX_BATCHES);
    // The retained ones are the NEWEST ones.
    const retained = recentAnalyticsBatches(1);
    expect(retained[0]?.sessionId).toBe(`s-${ANALYTICS_INGEST_MAX_BATCHES + 9}`);
  });

  it('counts the bytes it was told about', () => {
    noteAnalyticsBytes(1234);
    expect(analyticsIngestStats().bytesReceived).toBe(1234);
    // A nonsense length is not counted — it is not bytes.
    noteAnalyticsBytes(Number.NaN);
    noteAnalyticsBytes(-5);
    expect(analyticsIngestStats().bytesReceived).toBe(1234);
  });

  it('refuses a batch it has already counted as rejected when the shape is wrong in two ways', () => {
    // A batch that is BOTH the wrong schema AND the wrong shape is counted
    // ONCE, under the first reason that failed — a rejection is not a
    // rejection per fault, or the counters would drift apart.
    const result = ingestAnalyticsBatch(validBatch({ schemaVersion: 99, sessionId: null }));
    expect(result.ok).toBe(false);
    const stats = analyticsIngestStats();
    expect(stats.batchesRejected).toBe(1);
    expect(stats.batchesReceived).toBe(0);
  });
});
