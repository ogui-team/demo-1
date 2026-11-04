/**
 * Logger - Global verbose logging utility
 * 
 * Browser API:
 *   ENGINE_VERBOSE(true/false)  - Toggle verbose mode
 *   window.ENGINE_LOGGER        - Direct access to logger
 */

export const Logger = {
  verbose: false, // Kannst du im Browser auf true setzen
  log(system: string, message: string, data?: any) {
    if (!this.verbose) return;
    console.log(
      `%c[${system}] %c${message}`,
      "color: #00ff00; font-weight: bold",
      "color: #fff",
      data || ""
    );
  },

  warn(system: string, message: string, data?: any) {
    if (!this.verbose) return;
    console.warn(
      `%c[${system}] %c${message}`,
      "color: #ffaa00; font-weight: bold",
      "color: #fff",
      data || ""
    );
  },

  error(system: string, message: string, data?: any) {
    console.error(
      `%c[${system}] %c${message}`,
      "color: #ff4444; font-weight: bold",
      "color: #fff",
      data || ""
    );
  },

  lifecycle(phase: string, data?: any) {
    console.log(
      `%cLIFECYCLE: %c${phase}`,
      "color: #0099ff; font-weight: bold; font-size: 12px",
      "color: #00ff00; font-size: 12px",
      data ? `(${JSON.stringify(data)})` : ""
    );
  },
};

/**
 * Log-throttling wrapper for console.warn.
 *
 * Collapses identical string messages within a 1-second window into a single
 * line with a repetition count, e.g. `[GltfModelCache] Missing shoulder pivots (x104)`.
 * Non-string arguments fall through to the raw console.warn unchanged.
 */
const warnThrottleWindowMs = 1000;
const warnHistory = new Map<string, { count: number; lastTime: number; timer: number | null }>();

export function throttledWarn(message: string, ...optionalParams: any[]): void {
  const now = Date.now();
  const entry = warnHistory.get(message);

  if (entry) {
    if (now - entry.lastTime < warnThrottleWindowMs) {
      entry.count += 1;
      if (entry.timer === null) {
        entry.timer = window.setTimeout(() => {
          const e = warnHistory.get(message);
          if (e) {
            if (e.count > 1) {
              console.warn(`${message} (x${e.count})`);
            } else {
              console.warn(message);
            }
            e.timer = null;
            e.lastTime = now;
            e.count = 1;
          }
        }, warnThrottleWindowMs - (now - entry.lastTime));
      }
      return;
    }
    // Window expired: flush the previous count and start fresh.
    if (entry.timer !== null) {
      window.clearTimeout(entry.timer);
    }
    if (entry.count > 1) {
      console.warn(`${message} (x${entry.count})`);
    } else {
      console.warn(message);
    }
  }

  warnHistory.set(message, { count: 1, lastTime: now, timer: null });
  console.warn(message, ...optionalParams);
}

// Global verfügbar machen
(window as any).ENGINE_VERBOSE = (val: boolean) => {
  Logger.verbose = val;
  console.log(`[Logger] Verbose mode: ${val}`);
};

(window as any).ENGINE_LOGGER = Logger;
