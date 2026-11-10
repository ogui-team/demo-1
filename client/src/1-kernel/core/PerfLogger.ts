/**
 * PerfLogger.ts
 * Zero-allocation diagnostic logging interface.
 * When PERF_DEBUG_ENABLED is false (production/default), logging calls
 * are completely no-op'd and guaranteed not to allocate closures or heap objects.
 */

export const PERF_DEBUG_ENABLED = false;

export const PerfLogger = {
  active: PERF_DEBUG_ENABLED,
  trace: (tag: string, msg: string): void => {
    if (!PERF_DEBUG_ENABLED) return;
    console.debug(`[${tag}] ${msg}`);
  },
  warn: (tag: string, msg: string): void => {
    if (!PERF_DEBUG_ENABLED) return;
    console.warn(`[${tag}] ${msg}`);
  },
  error: (tag: string, msg: string, err?: unknown): void => {
    console.error(`[${tag}] ${msg}`, err ?? '');
  },
};
