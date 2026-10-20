/**
 * Client analytics — the outbound telemetry path.
 *
 * Four modules, four jobs, one owner each:
 *
 *   `AnalyticsConsent`       whether telemetry is permitted at all.
 *   `AnalyticsService`       what is RECORDED (2-systems; the event log).
 *   `AnalyticsOutboundPolicy` what is SENT (identifiers never are).
 *   `AnalyticsGateway`       HOW it leaves, and what happened when it failed.
 *
 * The consent is the single switch: the bootloader's opt-in checkbox writes
 * it, `AnalyticsConsent` reads it, and the gateway refuses to send without
 * it. Before this existed the checkbox wrote a value nothing read, and the
 * service was switched off at the source — a fully-built subsystem that was
 * indistinguishable from a working feature.
 */

export {
  ANALYTICS_CONSENT_STORAGE_KEY,
  applyPersistedAnalyticsConsent,
  getAnalyticsConsent,
  hasAnalyticsConsent,
  persistAnalyticsConsent,
  readPersistedAnalyticsConsent,
  setAnalyticsConsent,
  subscribeAnalyticsConsent,
} from './AnalyticsConsent';
export type { AnalyticsConsentListener, AnalyticsConsentState } from './AnalyticsConsent';

export {
  ANALYTICS_OUTBOUND_SCHEMA_VERSION,
  buildAnalyticsOutboundBatch,
  isDeniedAnalyticsDataKey,
  redactAnalyticsData,
} from './AnalyticsOutboundPolicy';
export type {
  AnalyticsInboundEvent,
  AnalyticsOutboundBatch,
  AnalyticsOutboundEvent,
  AnalyticsOutboundPayload,
  AnalyticsRedactionReport,
} from './AnalyticsOutboundPolicy';

export {
  ANALYTICS_DEFAULT_FLUSH_INTERVAL_MS,
  ANALYTICS_LOCAL_PLAYER_ID,
  ANALYTICS_OUTBOUND_ENDPOINT,
  AnalyticsGateway,
  analyticsGateway,
  flushAnalyticsNow,
  getAnalyticsOutboundHealth,
  startAnalyticsGateway,
  stopAnalyticsGateway,
} from './AnalyticsGateway';
export type {
  AnalyticsFetch,
  AnalyticsFlushResult,
  AnalyticsFlushSkipReason,
  AnalyticsGatewayConfig,
  AnalyticsOutboundHealth,
} from './AnalyticsGateway';
