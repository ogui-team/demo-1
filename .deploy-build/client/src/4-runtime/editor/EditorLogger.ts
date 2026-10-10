import { getCorridorLogger, type IEngineLogger } from '@engine/1-kernel/core/public-api';

/**
 * Editor diagnostics logger (v0.3.1 detox pattern).
 *
 * Wraps the kernel's injectable IEngineLogger (silent by default). Editor
 * systems route diagnostics through this module instead of calling console
 * directly, so production editor sessions run without console spam while
 * tests and bootstrap can wire a real implementation via setCorridorLogger.
 *
 * The debug/info/warn surface is additionally gated behind an editor debug
 * flag so even a wired logger stays quiet unless explicitly enabled.
 */

let editorDebugEnabled = false;

/** Enable verbose editor diagnostics (dev sessions / debug toggles). */
export function setEditorDebugLogging(enabled: boolean): void {
  editorDebugEnabled = enabled;
}

function logger(): IEngineLogger {
  return getCorridorLogger();
}

/** Diagnostic detail — only when editor debug logging is enabled. */
export function editorLog(message: string, ...details: unknown[]): void {
  if (editorDebugEnabled) {
    logger().debug(details.length > 0 ? `${message} ${details.map(String).join(' ')}` : message);
  }
}

/** Informational editor events — only when editor debug logging is enabled. */
export function editorInfo(message: string, ...details: unknown[]): void {
  if (editorDebugEnabled) {
    logger().info(details.length > 0 ? `${message} ${details.map(String).join(' ')}` : message);
  }
}

/** Editor warnings — gated like the rest, but always forwarded to tests. */
export function editorWarn(message: string, ...details: unknown[]): void {
  if (editorDebugEnabled) {
    logger().warn(details.length > 0 ? `${message} ${details.map(String).join(' ')}` : message);
  }
}

/**
 * Editor errors are NOT gated: real failures must stay visible even in
 * production, matching the corridor's own error semantics.
 */
export function editorError(message: string, error?: unknown): void {
  logger().error(message, error);
}
