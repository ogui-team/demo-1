/**
 * AnalyticsGateway — the transport that carries analytics OFF the client.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The analytics subsystem was fully built and permanently switched off:
 * `AnalyticsService._enabled` was `false` and nothing ever called `enable()`,
 * so all six production `track()` calls were no-ops. The consent UX was
 * already real (`bootloader.ts` renders a labelled opt-in checkbox). A
 * fully-built subsystem switched off is indistinguishable from a working
 * feature — the same shape as the dead settings fields in AGENT_DOCTRINE §1.
 *
 * So the switch is flipped, behind the consent:
 *
 *   `AnalyticsConsent`   decides whether telemetry is permitted at all.
 *   `AnalyticsService`   decides what is RECORDED (2-systems, unchanged).
 *   `AnalyticsOutboundPolicy` decides what is SENT (identifiers never are).
 *   `AnalyticsGateway`   (this file) decides HOW it leaves, and reports when
 *                        it fails.
 *
 * A FAILURE IS VISIBLE
 * --------------------
 * The service's own `_flush()` posted its batch and threw the outcome away:
 * the `fetch` sat inside a try/catch that swallowed everything, and the
 * response status was never read — so a 404, a 500 and a success all looked
 * identical. That is the swallowed-failure shape: the run looks green and
 * the telemetry is simply gone.
 *
 * Here a non-2xx is a FAILURE: it is counted, it is logged as an error, the
 * response status is recorded, and the batch is KEPT so the next flush
 * retries it. The health block is readable at runtime, so "telemetry is
 * broken" is a fact the engine can report rather than a silence.
 *
 * The 200-is-not-enough rule
 * -------------------------
 * `historyApiFallback: true` on the dev server answers ANY unknown path with
 * `index.html` and HTTP 200, so a POST to a route that does not exist comes
 * back as a successful HTML page. A success is therefore only a success when
 * the response is JSON. The same check catches the production 404, which
 * arrives as `text/html`.
 *
 * THE TIMER
 * ---------
 * The flush runs on an interval, not on the frame loop: telemetry must not
 * cost a frame, and a 30 s cadence does not need a per-frame tick. The
 * interval is owned here and cleared on stop — a gateway that is stopped
 * must not keep a timer alive.
 */

import { AnalyticsService } from '@engine/2-systems/gameplay/systems/AnalyticsService';

import {
  applyPersistedAnalyticsConsent,
  getAnalyticsConsent,
  subscribeAnalyticsConsent,
  type AnalyticsConsentState,
} from './AnalyticsConsent';
import {
  buildAnalyticsOutboundBatch,
  type AnalyticsInboundEvent,
  type AnalyticsOutboundPayload,
} from './AnalyticsOutboundPolicy';

/** Where the analytics batches go. */
export const ANALYTICS_OUTBOUND_ENDPOINT = '/api/diagnostics/analytics';

/** The default cadence. Telemetry is not a frame-loop concern. */
export const ANALYTICS_DEFAULT_FLUSH_INTERVAL_MS = 30_000;

/**
 * The player id the local analytics session runs under.
 *
 * The real player id identifies a person, and this module's whole job is
 * that it does not leave. The session is a LOCAL session, so the id it
 * carries is a constant — the outbound payload has no player id at all.
 */
export const ANALYTICS_LOCAL_PLAYER_ID = 'local';

export type AnalyticsFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface AnalyticsGatewayConfig {
  endpoint?: string;
  flushIntervalMs?: number;
  fetchImpl?: AnalyticsFetch;
  playerId?: string;
}

export type AnalyticsFlushSkipReason = 'not-started' | 'no-consent' | 'no-events';

export interface AnalyticsFlushResult {
  attempted: boolean;
  sent: boolean;
  status: number | null;
  error: string | null;
  eventCount: number;
  skipped: AnalyticsFlushSkipReason | null;
}

export interface AnalyticsOutboundHealth {
  /** Is the gateway running (timer armed, consent observed)? */
  started: boolean;
  consent: AnalyticsConsentState;
  /** Flush attempts that produced a batch. */
  flushes: number;
  /** Batches the server accepted. */
  sentBatches: number;
  /** Batches the server did not accept. */
  failedBatches: number;
  /** Events that left the client. */
  sentEvents: number;
  /** Events discarded because the consent was not in force. */
  droppedEvents: number;
  /** The last HTTP status seen, or null if nothing was sent. */
  lastStatus: number | null;
  /** The last failure, as a message. */
  lastError: string | null;
  /** When the last batch was accepted. */
  lastSentAt: number | null;
  /** Which keys the redaction dropped, and how often. */
  droppedKeys: Record<string, number>;
}

function nowMs(): number {
  if (typeof Engine !== 'undefined' && Engine && typeof Engine.time?.now === 'function') {
    return Engine.time.now();
  }
  return Date.now();
}

function setIntervalSafe(handler: () => void, ms: number): ReturnType<typeof setInterval> {
  if (typeof Engine !== 'undefined' && Engine && typeof Engine.timer?.setInterval === 'function') {
    return Engine.timer.setInterval(handler, ms);
  }
  return setInterval(handler, ms);
}

function clearIntervalSafe(handle: ReturnType<typeof setInterval>): void {
  if (typeof Engine !== 'undefined' && Engine && typeof Engine.timer?.clearInterval === 'function') {
    Engine.timer.clearInterval(handle);
    return;
  }
  clearInterval(handle);
}

export class AnalyticsGateway {
  private endpoint: string = ANALYTICS_OUTBOUND_ENDPOINT;
  private flushIntervalMs: number = ANALYTICS_DEFAULT_FLUSH_INTERVAL_MS;
  private fetchImpl: AnalyticsFetch = (input, init) => fetch(input, init);
  private playerId: string = ANALYTICS_LOCAL_PLAYER_ID;

  private started = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private unsubscribe: (() => void) | null = null;
  private sessionStarted = false;
  private inFlight = false;

  /** How many of the service's events have already been sent. */
  private sentCount = 0;
  /** The service session the cursor belongs to. */
  private cursorSessionId = '';

  private readonly health: AnalyticsOutboundHealth = {
    started: false,
    consent: 'denied',
    flushes: 0,
    sentBatches: 0,
    failedBatches: 0,
    sentEvents: 0,
    droppedEvents: 0,
    lastStatus: null,
    lastError: null,
    lastSentAt: null,
    droppedKeys: {},
  };

  /**
   * Start the gateway.
   *
   * Idempotent: a second call while running only updates the configuration.
   * The persisted consent is adopted here, so the service is ON exactly when
   * the player said it could be.
   */
  start(config: AnalyticsGatewayConfig = {}): void {
    if (config.endpoint !== undefined) this.endpoint = config.endpoint;
    if (config.flushIntervalMs !== undefined) {
      this.flushIntervalMs = Math.max(1, config.flushIntervalMs);
    }
    if (config.fetchImpl !== undefined) this.fetchImpl = config.fetchImpl;
    if (config.playerId !== undefined) this.playerId = config.playerId;

    if (this.started) {
      this.health.started = true;
      this.syncConsent(getAnalyticsConsent());
      return;
    }

    this.started = true;
    this.health.started = true;

    // The boot path: adopt the stored answer, which also applies it to the
    // service (enable/disable) — so the six production `track()` calls record
    // exactly when the player allowed it.
    applyPersistedAnalyticsConsent();

    this.unsubscribe = subscribeAnalyticsConsent((state) => this.syncConsent(state));
    this.syncConsent(getAnalyticsConsent());
  }

  /** Stop the gateway and release everything it owns. */
  stop(): void {
    if (this.timer !== null) {
      clearIntervalSafe(this.timer);
      this.timer = null;
    }
    if (this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
    this.started = false;
    this.health.started = false;
    this.inFlight = false;
  }

  /** The health block. Observable at runtime, and asserted by the tests. */
  getHealth(): AnalyticsOutboundHealth {
    return { ...this.health, droppedKeys: { ...this.health.droppedKeys } };
  }

  /**
   * Send whatever has been recorded since the last successful flush.
   *
   * Resolves with what happened. A failure is NOT thrown: a broken telemetry
   * endpoint must not take the game down — but it IS counted, logged and
   * recorded, so it cannot pass unnoticed.
   */
  async flushNow(): Promise<AnalyticsFlushResult> {
    if (!this.started) {
      return { attempted: false, sent: false, status: null, error: null, eventCount: 0, skipped: 'not-started' };
    }

    if (getAnalyticsConsent() !== 'granted') {
      return { attempted: false, sent: false, status: null, error: null, eventCount: 0, skipped: 'no-consent' };
    }

    if (this.inFlight) {
      return { attempted: false, sent: false, status: null, error: null, eventCount: 0, skipped: 'no-events' };
    }

    const { events, total } = this.collectPendingEvents();
    if (events.length === 0) {
      return { attempted: false, sent: false, status: null, error: null, eventCount: 0, skipped: 'no-events' };
    }

    const batch = buildAnalyticsOutboundBatch(
      'granted',
      AnalyticsService.getSessionId(),
      events,
      nowMs(),
    );

    if (!batch) {
      // The policy refused: the consent was revoked between the check above
      // and here. Nothing leaves.
      this.health.droppedEvents += events.length;
      return { attempted: false, sent: false, status: null, error: null, eventCount: events.length, skipped: 'no-consent' };
    }

    this.health.flushes += 1;
    this.inFlight = true;

    try {
      const response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(batch.payload),
        keepalive: true,
      });

      const status = typeof response.status === 'number' ? response.status : 0;
      this.health.lastStatus = status;

      if (!response.ok) {
        throw new Error(`HTTP ${status}`);
      }

      const contentType = readContentType(response);
      if (contentType !== null && !contentType.includes('json')) {
        throw new Error(`HTTP ${status} with a non-JSON body (${contentType})`);
      }

      // Accepted. The cursor moves only now, so a failed batch is retried.
      this.sentCount = total;
      this.health.sentBatches += 1;
      this.health.sentEvents += events.length;
      this.health.lastError = null;
      this.health.lastSentAt = nowMs();
      this.mergeDroppedKeys(batch.redaction.droppedKeys);

      return { attempted: true, sent: true, status, error: null, eventCount: events.length, skipped: null };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.health.failedBatches += 1;
      this.health.lastError = message;
      // Loud. A silent failure is a telemetry endpoint that does not exist.
      console.error(`[AnalyticsGateway] Analytics flush failed (${this.endpoint}):`, message);
      return {
        attempted: true,
        sent: false,
        status: this.health.lastStatus,
        error: message,
        eventCount: events.length,
        skipped: null,
      };
    } finally {
      this.inFlight = false;
    }
  }

  /**
   * React to a consent change.
   *
   * Granting starts the session and the timer; revoking stops the timer and
   * DISCARDS the backlog, so an event recorded under a consent that has since
   * been withdrawn cannot be smuggled out by a later opt-in.
   */
  private syncConsent(state: AnalyticsConsentState): void {
    this.health.consent = state;

    if (state === 'granted') {
      this.ensureSession();
      this.ensureTimer();
      return;
    }

    this.stopTimer();
    this.discardBacklog();
  }

  private ensureSession(): void {
    if (this.sessionStarted) {
      return;
    }
    try {
      AnalyticsService.startSession(this.playerId);
      this.sessionStarted = true;
      this.cursorSessionId = AnalyticsService.getSessionId();
      this.sentCount = 0;
    } catch (error) {
      // The session needs the engine clock. Without it there is no session,
      // and a gateway with no session has nothing honest to send.
      console.error('[AnalyticsGateway] Could not start the analytics session:', error);
    }
  }

  private ensureTimer(): void {
    if (this.timer !== null) {
      return;
    }
    this.timer = setIntervalSafe(() => {
      void this.flushNow();
    }, this.flushIntervalMs);
  }

  private stopTimer(): void {
    if (this.timer === null) {
      return;
    }
    clearIntervalSafe(this.timer);
    this.timer = null;
  }

  /** Drop everything recorded so far without sending it. */
  private discardBacklog(): void {
    const { total } = this.collectPendingEvents();
    if (total > this.sentCount) {
      this.health.droppedEvents += total - this.sentCount;
    }
    this.sentCount = total;
  }

  /**
   * The events recorded since the last successful flush.
   *
   * The service owns the log; the cursor belongs here. A new session resets
   * the cursor, because the service clears its log when a session starts.
   */
  private collectPendingEvents(): { events: AnalyticsInboundEvent[]; total: number } {
    const sessionId = AnalyticsService.getSessionId();
    if (sessionId !== this.cursorSessionId) {
      this.cursorSessionId = sessionId;
      this.sentCount = 0;
    }

    const all = AnalyticsService.generateReport().events;
    const total = all.length;
    if (total <= this.sentCount) {
      return { events: [], total };
    }

    return { events: all.slice(this.sentCount) as AnalyticsInboundEvent[], total };
  }

  private mergeDroppedKeys(dropped: Record<string, number>): void {
    for (const [key, count] of Object.entries(dropped)) {
      this.health.droppedKeys[key] = (this.health.droppedKeys[key] ?? 0) + count;
    }
  }
}

function readContentType(response: Response): string | null {
  const headers = response.headers;
  if (!headers || typeof headers.get !== 'function') {
    return null;
  }
  return headers.get('content-type');
}

/** The process-wide gateway. */
export const analyticsGateway = new AnalyticsGateway();

export function startAnalyticsGateway(config: AnalyticsGatewayConfig = {}): void {
  analyticsGateway.start(config);
}

export function stopAnalyticsGateway(): void {
  analyticsGateway.stop();
}

export function flushAnalyticsNow(): Promise<AnalyticsFlushResult> {
  return analyticsGateway.flushNow();
}

export function getAnalyticsOutboundHealth(): AnalyticsOutboundHealth {
  return analyticsGateway.getHealth();
}

export type { AnalyticsOutboundPayload };
