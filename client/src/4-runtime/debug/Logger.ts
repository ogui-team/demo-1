/**
 * Logger - Global verbose logging utility
 *
 * DELEGATE, NOT AN OWNER (2026-11-14).
 *
 * The console sink has ONE owner now: `EngineLogger`
 * (`0-foundation/logging/EngineLogger.ts`). This file keeps its historical
 * API — `Logger`, `throttledWarn`, `window.ENGINE_VERBOSE`,
 * `window.ENGINE_LOGGER` — so existing call sites keep working, but every
 * line it produces flows through the central logger, which owns the level
 * gate (`?loglevel=` / `window.ENGINE_LOG_LEVEL`), the dedup window and the
 * crash-dump ring buffer.
 *
 * The `verbose` flag remains the legacy switch for debug-level chatter; it
 * maps onto the central logger's `debug` level. `error` was never gated and
 * still is not.
 *
 * Browser API:
 *   ENGINE_VERBOSE(true/false)  - Toggle verbose mode
 *   window.ENGINE_LOGGER        - Direct access to the legacy facade
 *   window.ENGINE_LOG_LEVEL(l)  - Direct access to the central level gate
 */

import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

export const Logger = {
  verbose: false,
  log(system: string, message: string, data?: any) {
    if (!this.verbose) return;
    getEngineLogger().logDeduped('debug', system, message, data);
  },

  warn(system: string, message: string, data?: any) {
    if (!this.verbose) return;
    getEngineLogger().logDeduped('warn', system, message, data);
  },

  error(system: string, message: string, data?: any) {
    getEngineLogger().error(system, message, data);
  },

  lifecycle(phase: string, data?: any) {
    getEngineLogger().log('info', 'Lifecycle', phase, data);
  },
};

/**
 * Log-throttling wrapper (dedup contract preserved).
 *
 * Collapses identical string messages within a 1-second window into a single
 * line with a repetition count, e.g. `[GltfModelCache] Missing shoulder pivots (x104)`.
 * Non-string arguments fall through unchanged in shape — they become the
 * logger's optional data payload.
 *
 * Delegates to the central logger's dedup window; the implementation lives
 * there so warn/debug/info share ONE collapse mechanism instead of two.
 */
export function throttledWarn(message: string, ...optionalParams: any[]): void {
  getEngineLogger().warn('Core', message, optionalParams.length > 0 ? optionalParams : undefined);
}

// Global verfügbar machen
(window as any).ENGINE_VERBOSE = (val: boolean) => {
  Logger.verbose = val;
  getEngineLogger().log('info', 'Logger', `Verbose mode: ${val}`);
};

(window as any).ENGINE_LOGGER = Logger;

(window as any).ENGINE_LOG_LEVEL = (level: string) => {
  getEngineLogger().setLevel(level as Parameters<ReturnType<typeof getEngineLogger>['setLevel']>[0]);
};
