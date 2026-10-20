#!/usr/bin/env node
/**
 * THE LOAD HARNESS — COMMAND LINE
 * ================================
 *
 * A headless driver that opens N WebSocket clients against a real game server and
 * reports what was observed: CPU, RSS, the server's tick cadence, the bytes on the
 * wire, and the bandwidth.
 *
 * WHAT IT DOES NOT DO
 * -------------------
 * It does not launch a browser, so it cannot measure frame time, GPU time or draw
 * calls — those exist only inside a page with a live WebGL context. It measures the
 * SERVER. Everything it prints is labelled with where it came from, and a number it
 * did not observe is printed as `null` with a reason, never as a zero.
 *
 * USAGE
 *   node scripts/load-harness/index.mjs --scenario multiplayer --clients 16 --seconds 30
 *   node scripts/load-harness/index.mjs --scenario quick --spawn
 *   node scripts/load-harness/index.mjs --list
 *
 * EXIT CODES
 *   0  the load ran and the verdict is ok
 *   1  the load did not happen, or the verdict failed — the report says why
 *   2  the arguments were wrong
 */

import { buildRunOptions, executeHarness, parseHarnessArgs, scenarioInventory } from './cli.mjs';

const { values, error } = parseHarnessArgs(process.argv.slice(2));
if (error) {
  console.error(`load-harness: ${error}`);
  process.exit(2);
}

if (values.list) {
  console.log(scenarioInventory());
  process.exit(0);
}

const built = buildRunOptions(values);
if (built.error) {
  console.error(`load-harness: ${built.error}`);
  process.exit(2);
}

const { exitCode } = await executeHarness(built.options);

// The exit code is SET, not forced.
//
// `process.exit()` on Windows tears the process down while libuv is still closing the
// sockets the run just opened, and the teardown asserts
// (`Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)`, `src\win\async.c`).
// The run had already printed its verdict at that point, so the crash turned a
// SUCCESSFUL measurement into a non-zero exit — the process's last word about a
// measurement that was fine.
//
// Letting the event loop drain instead gives the sockets time to close on their own
// and lets the exit code mean what it says.
process.exitCode = exitCode;
