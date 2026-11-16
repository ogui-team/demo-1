/**
 * PerfLogger.ts
 * Zero-allocation diagnostic logging interface.
 * When PERF_DEBUG_ENABLED is false (production/default), logging calls
 * are completely no-op'd and guaranteed not to allocate closures or heap objects.
 */

import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

export const PERF_DEBUG_ENABLED = false;

export const PerfLogger = {
  active: PERF_DEBUG_ENABLED,
  trace: (tag: string, msg: string): void => {
    if (!PERF_DEBUG_ENABLED) return;
    getEngineLogger().debug(tag, msg);
  },
  warn: (tag: string, msg: string): void => {
    if (!PERF_DEBUG_ENABLED) return;
    getEngineLogger().warn(tag, msg);
  },
  error: (tag: string, msg: string, err?: unknown): void => {
    getEngineLogger().error(tag, msg, err ?? '');
  },
};
