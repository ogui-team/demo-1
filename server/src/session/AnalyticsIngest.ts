/**
 * Analytics ingest — the server side of the client's telemetry batches.
 *
 * WHY THIS EXISTS
 * ---------------
 * A8's client side is complete and green: the consent gate works, the
 * outbound policy redacts identifier-shaped keys, and the gateway POSTs a
 * batch to `/api/diagnostics/analytics` every 30 s. **The server had no such
 * route**, so every flush was a 404 and the gateway's "sent" counter stayed
 * at zero forever. A client feature that cannot reach the server is a client
 * feature that does not work, however green its own tests are.
 *
 * WHAT IT IS NOT
 * --------------
 * It is NOT authoritative state, and it is NOT a data store. Telemetry is
 * diagnostics: it is bounded in memory, it is never written to disk, and it
 * is never read back as if it were a fact about the world. If the buffer is
 * lost, nothing is lost that the game needed — the client still has its own
 * counters, and the box is the only place this data is read from.
 *
 * THE BOUNDS ARE THE POINT
 * ------------------------
 * A public, unauthenticated POST that appends to a growing buffer is a slow
 * disk/memory leak driven by anyone who can reach the port — the same shape
 * as the unbounded crash-dump append this server already grew a cap for. So:
 * the body is size-limited by express, the number of retained batches is
 * capped, the number of events per batch is capped, and every rejection is
 * COUNTED and observable. An ingest that silently drops a batch is an ingest
 * nobody can debug.
 *
 * WHAT A BATCH MAY NOT CONTAIN
 * ----------------------------
 * The client has already redacted identifier-shaped keys before sending. This
 * module does not trust that: it re-checks the shape it accepts and REJECTS
 * a batch whose `sessionId` is not a string or whose `events` is not an
 * array. It does not second-guess the redaction policy — that is A8's one
 * owner — but it refuses to index a payload it does not understand.
 */

import { logServerEvent } from './DiagnosticsHelper';

/** The schema version this server understands. */
export const ANALYTICS_INGEST_SCHEMA_VERSION = 1;

/** How many batches are retained in memory. Older ones are dropped, not queued. */
export const ANALYTICS_INGEST_MAX_BATCHES = 50;

/** How many events a single batch may carry. */
export const ANALYTICS_INGEST_MAX_EVENTS = 500;

/** The largest batch body this server will parse, in bytes. */
export const ANALYTICS_INGEST_MAX_BODY_BYTES = 256 * 1024;

export interface AnalyticsIngestEvent {
  readonly [key: string]: unknown;
}

export interface AnalyticsIngestBatch {
  readonly schemaVersion: number;
  readonly sessionId: string;
  readonly sentAt: number;
  readonly events: readonly AnalyticsIngestEvent[];
}

export interface AnalyticsIngestStats {
  /** Batches accepted. */
  readonly batchesReceived: number;
  /** Events accepted, across every batch. */
  readonly eventsReceived: number;
  /** Batches refused. */
  readonly batchesRejected: number;
  /** Why each refusal happened, counted by reason. */
  readonly rejectedReasons: Readonly<Record<string, number>>;
  /** When the last accepted batch arrived, or null. */
  readonly lastBatchAt: number | null;
  /** The schema version of the last accepted batch, or null. */
  readonly lastSchemaVersion: number | null;
  /** Total accepted payload bytes. */
  readonly bytesReceived: number;
}

export type AnalyticsIngestResult =
  | { readonly ok: true; readonly batch: AnalyticsIngestBatch }
  | { readonly ok: false; readonly reason: string };

const retained: AnalyticsIngestBatch[] = [];

let batchesReceived = 0;
let eventsReceived = 0;
let batchesRejected = 0;
let bytesReceived = 0;
let lastBatchAt: number | null = null;
let lastSchemaVersion: number | null = null;
const rejectedReasons: Record<string, number> = {};

function countRejection(reason: string): void {
  batchesRejected += 1;
  rejectedReasons[reason] = (rejectedReasons[reason] ?? 0) + 1;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validate and record one batch.
 *
 * `raw` is the parsed body. The size limit is enforced by express before the
 * body reaches here; this function enforces the SHAPE.
 */
export function ingestAnalyticsBatch(raw: unknown): AnalyticsIngestResult {
  if (!isPlainObject(raw)) {
    countRejection('not-an-object');
    return { ok: false, reason: 'not-an-object' };
  }

  const schemaVersion = raw.schemaVersion;
  if (typeof schemaVersion !== 'number' || !Number.isFinite(schemaVersion)) {
    countRejection('bad-schema-version');
    return { ok: false, reason: 'bad-schema-version' };
  }
  if (schemaVersion !== ANALYTICS_INGEST_SCHEMA_VERSION) {
    countRejection('unknown-schema-version');
    return { ok: false, reason: 'unknown-schema-version' };
  }

  const sessionId = raw.sessionId;
  if (typeof sessionId !== 'string' || sessionId.length === 0) {
    countRejection('bad-session-id');
    return { ok: false, reason: 'bad-session-id' };
  }

  const sentAt = raw.sentAt;
  if (typeof sentAt !== 'number' || !Number.isFinite(sentAt)) {
    countRejection('bad-sent-at');
    return { ok: false, reason: 'bad-sent-at' };
  }

  const events = raw.events;
  if (!Array.isArray(events)) {
    countRejection('bad-events');
    return { ok: false, reason: 'bad-events' };
  }
  if (events.length > ANALYTICS_INGEST_MAX_EVENTS) {
    countRejection('too-many-events');
    return { ok: false, reason: 'too-many-events' };
  }
  for (const event of events) {
    if (!isPlainObject(event)) {
      countRejection('bad-event');
      return { ok: false, reason: 'bad-event' };
    }
  }

  const batch: AnalyticsIngestBatch = {
    schemaVersion,
    sessionId,
    sentAt,
    events: events as readonly AnalyticsIngestEvent[],
  };

  batchesReceived += 1;
  eventsReceived += batch.events.length;
  lastBatchAt = Date.now();
  lastSchemaVersion = schemaVersion;

  retained.push(batch);
  if (retained.length > ANALYTICS_INGEST_MAX_BATCHES) {
    retained.splice(0, retained.length - ANALYTICS_INGEST_MAX_BATCHES);
  }

  return { ok: true, batch };
}

/** Note the size of a received body, for the byte counter. */
export function noteAnalyticsBytes(bytes: number): void {
  if (Number.isFinite(bytes) && bytes > 0) bytesReceived += bytes;
}

/** The counters. Every one of them has a reader: the route's own response. */
export function analyticsIngestStats(): AnalyticsIngestStats {
  return {
    batchesReceived,
    eventsReceived,
    batchesRejected,
    rejectedReasons: { ...rejectedReasons },
    lastBatchAt,
    lastSchemaVersion,
    bytesReceived,
  };
}

/** The most recent batches, newest last. */
export function recentAnalyticsBatches(limit = 10): AnalyticsIngestBatch[] {
  const bounded = Math.max(0, Math.min(limit, retained.length));
  return retained.slice(retained.length - bounded);
}

/** Test seam: forget the buffer and every counter. */
export function resetAnalyticsIngestForTests(): void {
  retained.length = 0;
  batchesReceived = 0;
  eventsReceived = 0;
  batchesRejected = 0;
  bytesReceived = 0;
  lastBatchAt = null;
  lastSchemaVersion = null;
  for (const key of Object.keys(rejectedReasons)) delete rejectedReasons[key];
}

/** Log one accepted batch at debug level. The event NAMES are what a reader wants. */
export function logAnalyticsBatch(batch: AnalyticsIngestBatch): void {
  logServerEvent('debug', 'analytics.batch.received', {
    sessionId: batch.sessionId,
    eventCount: batch.events.length,
    schemaVersion: batch.schemaVersion,
  });
}
