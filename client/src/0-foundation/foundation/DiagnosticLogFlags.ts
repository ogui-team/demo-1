/**
 * Client-side diagnostic log gates. DEFAULT OFF — every one of them.
 *
 * The engine's per-frame and per-keypress diagnostic streams used to run
 * unconditionally, which is why a five-minute playtest produces an unreadable
 * console:
 *
 *   - `KernelMovementIntegration.tick` wrote `[DOD_STATUS] Ammo … Pos …` once
 *     per second for the life of the session, and the reconciliation pair
 *     (`RECONCILIATION_BEGIN` / `_END`) wrote two more per correction burst.
 *   - `InputRouter.handleKeyDown` wrote a line for every WASD keypress and a
 *     `console.warn` for every keystroke that arrived while a text field had
 *     focus.
 *
 * The pattern is the server's `SNAPSHOT_AUDIT`
 * (`server/src/session/DiagnosticsHelper.ts`), which exists because an
 * unconditional per-tick log once grew a **16 GB** log on a persistent
 * frontier that ticks forever and took the production box down with it. The
 * two rules that case produced are both honoured here: the switch is read
 * **once at module load** (the answer must not be able to differ between two
 * ticks, and `process.env` is a live handle), and it **defaults to off** so a
 * forgotten flag cannot cost anything.
 *
 * WHY A URL PARAMETER AS WELL AS THE ENV VAR
 * ------------------------------------------
 * webpack only folds `process.env.NODE_ENV` textually; an arbitrary
 * `process.env.X` stays a runtime read, and `typeof process` is false in a
 * browser bundle (`bootstrapClientRuntime.ts:497-503` documents the same trap
 * from the other side). So in the browser the env gate alone is unreachable,
 * and each switch therefore also accepts a URL query parameter — the house
 * pattern for client debug switches (`?debugBootstrapPrimitives=1`,
 * `runtimeEventHandlers.ts`; `?debug=hub`, `bootstrapClientRuntime.ts`).
 *
 * These gates are DIAGNOSTIC LOG STREAMS, not feature switches: a URL flag
 * that turns a log line on is not a capability the player gains, which is the
 * objection `bootstrapConsoleStack.ts` raises (correctly) about gating the
 * cheat-command set on one.
 *
 * Read once at module load, like the server switch. `vi.resetModules()` +
 * setting the env var or the URL before re-importing is the supported way to
 * observe the ON state in a test — see
 * `test/client/engine/runtime/KernelMovementIntegration.dodStatusFlag.test.ts`.
 */

import { getEngineLogger } from '../logging/EngineLogger';

/** `=1` / `=true`, mirroring the server's `SNAPSHOT_AUDIT` comparison exactly. */
function envFlagOn(name: 'DOD_STATUS_LOG' | 'INPUT_TRACE_LOG'): boolean {
  if (typeof process === 'undefined' || typeof process.env !== 'object' || process.env === null) {
    return false;
  }
  return process.env[name] === '1' || process.env[name] === 'true';
}

function urlFlagOn(param: 'dodstatus' | 'inputtrace'): boolean {
  if (typeof window === 'undefined' || typeof window.location?.search !== 'string') {
    return false;
  }
  return new URLSearchParams(window.location.search).get(param) === '1';
}

const DOD_STATUS_LOG_ON = envFlagOn('DOD_STATUS_LOG') || urlFlagOn('dodstatus');
const INPUT_TRACE_LOG_ON = envFlagOn('INPUT_TRACE_LOG') || urlFlagOn('inputtrace');

// The INPUT trace is emitted through the central EngineLogger at `debug`
// level, whose default gate is `warn`. Without this raise the flag would be
// a control that reads nothing: `isInputTraceLogEnabled()` would let the
// caller through and the gate would discard the line. Raising to `debug`
// here is the flag's documented meaning — "restores the stream" — the same
// level a `?loglevel=debug` session runs at.
if (INPUT_TRACE_LOG_ON) {
  getEngineLogger().setLevel('debug');
}

/**
 * The per-second kernel status line (`[DOD_STATUS] Ammo … Pos …`) and the
 * reconciliation lock pair. OFF by default.
 */
export function isDodStatusLogEnabled(): boolean {
  return DOD_STATUS_LOG_ON;
}

/**
 * The router's per-keydown trace and its "keyboard blocked" warning.
 * OFF by default.
 */
export function isInputTraceLogEnabled(): boolean {
  return INPUT_TRACE_LOG_ON;
}
