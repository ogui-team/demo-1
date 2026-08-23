/**
 * TelemetryService - Handles analytics/telemetry collection and flushing
 * Extracted from bootstrapClientRuntime.ts for modularity
 */

interface TelemetryEvent {
  timestamp: number;
  eventType: string;
  payload: Record<string, string | number | boolean | null>;
}

const TELEMETRY_BATCH_SIZE = 15;
const TELEMETRY_ENDPOINT = '/api/diagnostics/telemetry';

export class TelemetryService {
  private queue: TelemetryEvent[] = [];
  private visibilityListener: (() => void) | null = null;
  private unloadListener: (() => void) | null = null;

  constructor() {
    this.installLifecycleHooks();
  }

  public track(eventType: string, payload: Record<string, string | number | boolean | null> = {}): void {
    this.queue.push({ timestamp: performance.now(), eventType, payload });
    if (this.queue.length >= TELEMETRY_BATCH_SIZE) {
      void this.flush();
    }
  }

  public async flush(): Promise<void> {
    if (this.queue.length === 0) {
      return;
    }

    const payload = JSON.stringify({ events: this.queue.slice() });
    this.queue = [];

    try {
      await fetch(TELEMETRY_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        keepalive: true,
      });
    } catch (error) {
      console.warn('[TelemetryService] Flush failed:', error);
    }
  }

  private installLifecycleHooks(): void {
    if (typeof document !== 'undefined') {
      this.visibilityListener = () => {
        if (document.visibilityState !== 'visible') {
          void this.flush();
        }
      };
      document.addEventListener('visibilitychange', this.visibilityListener);
    }

    if (typeof window !== 'undefined') {
      this.unloadListener = () => {
        if (this.queue.length === 0) {
          return;
        }

        const payload = JSON.stringify({ events: this.queue.slice() });
        this.queue = [];

        if (navigator.sendBeacon) {
          try {
            const blob = new Blob([payload], { type: 'application/json' });
            navigator.sendBeacon(TELEMETRY_ENDPOINT, blob);
          } catch {
            void fetch(TELEMETRY_ENDPOINT, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: payload,
              keepalive: true,
            }).catch(() => undefined);
          }
          return;
        }

        void fetch(TELEMETRY_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
          keepalive: true,
        }).catch(() => undefined);
      };
      window.addEventListener('beforeunload', this.unloadListener);
    }
  }

  public dispose(): void {
    if (this.visibilityListener && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityListener);
      this.visibilityListener = null;
    }

    if (this.unloadListener && typeof window !== 'undefined') {
      window.removeEventListener('beforeunload', this.unloadListener);
      this.unloadListener = null;
    }
  }
}

export function initializeDiagnosticsFeature(): TelemetryService {
  const telemetryService = new TelemetryService();
  telemetryService.track('diagnostics_feature_initialized', { enabled: true });
  return telemetryService;
}