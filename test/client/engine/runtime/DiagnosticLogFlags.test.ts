// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

/**
 * The client diagnostic-log gates must be SILENT by default.
 *
 * The two streams behind them (`[DOD_STATUS]` once per second, and the
 * router's per-keydown trace) used to run unconditionally, which is what made
 * a five-minute playtest console unreadable. The model is the server's
 * `SNAPSHOT_AUDIT` gate (`test/server/DiagnosticsAuditFlag.test.ts`), whose
 * unconditional predecessor grew a 16 GB log and took a production box down:
 * read once at module load, default off, `=1`/`=true` restores the stream for
 * a debug session.
 *
 * Because the flag is read at module load, every case resets the module
 * registry and imports fresh — the same discipline the server test documents.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as DiagnosticLogFlagsType from '@engine/0-foundation/foundation/DiagnosticLogFlags';

const ORIGINAL_DOD = process.env.DOD_STATUS_LOG;
const ORIGINAL_TRACE = process.env.INPUT_TRACE_LOG;

async function loadFlags(): Promise<typeof DiagnosticLogFlagsType> {
  vi.resetModules();
  return import('@engine/0-foundation/foundation/DiagnosticLogFlags');
}

describe('DiagnosticLogFlags — client log streams are off by default', () => {
  beforeEach(() => {
    delete process.env.DOD_STATUS_LOG;
    delete process.env.INPUT_TRACE_LOG;
    window.history.replaceState(null, '', '/?');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (ORIGINAL_DOD === undefined) delete process.env.DOD_STATUS_LOG;
    else process.env.DOD_STATUS_LOG = ORIGINAL_DOD;
    if (ORIGINAL_TRACE === undefined) delete process.env.INPUT_TRACE_LOG;
    else process.env.INPUT_TRACE_LOG = ORIGINAL_TRACE;
    window.history.replaceState(null, '', '/?');
  });

  it('keeps both streams silent with no flag set at all', async () => {
    const flags = await loadFlags();

    expect(flags.isDodStatusLogEnabled()).toBe(false);
    expect(flags.isInputTraceLogEnabled()).toBe(false);
  });

  it('opens only the DOD_STATUS stream for DOD_STATUS_LOG=1', async () => {
    process.env.DOD_STATUS_LOG = '1';
    const flags = await loadFlags();

    expect(flags.isDodStatusLogEnabled()).toBe(true);
    expect(flags.isInputTraceLogEnabled()).toBe(false);
  });

  it('accepts =true as well as =1, matching the server SNAPSHOT_AUDIT comparison', async () => {
    process.env.INPUT_TRACE_LOG = 'true';
    const flags = await loadFlags();

    expect(flags.isInputTraceLogEnabled()).toBe(true);
    expect(flags.isDodStatusLogEnabled()).toBe(false);
  });

  it('ignores unrelated values rather than treating any string as on', async () => {
    process.env.DOD_STATUS_LOG = 'yes';
    process.env.INPUT_TRACE_LOG = '0';
    const flags = await loadFlags();

    expect(flags.isDodStatusLogEnabled()).toBe(false);
    expect(flags.isInputTraceLogEnabled()).toBe(false);
  });

  it('opens the stream from the URL parameter when no process.env exists', async () => {
    // webpack textually replaces `process.env.NODE_ENV` and nothing else, so an
    // arbitrary env key is undefined in the browser bundle — the URL parameter
    // is the only reachable escape hatch there. Stubbing `process` to undefined
    // reproduces the browser shape inside the test runner.
    vi.stubGlobal('process', undefined);
    window.history.replaceState(null, '', '/?dodstatus=1&inputtrace=1');

    const flags = await loadFlags();

    expect(flags.isDodStatusLogEnabled()).toBe(true);
    expect(flags.isInputTraceLogEnabled()).toBe(true);
  });

  it('ignores a URL parameter that is not exactly 1', async () => {
    vi.stubGlobal('process', undefined);
    window.history.replaceState(null, '', '/?dodstatus=true');

    const flags = await loadFlags();

    expect(flags.isDodStatusLogEnabled()).toBe(false);
  });
});
