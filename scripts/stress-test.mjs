#!/usr/bin/env node

/**
 * STRESS TEST RUNNER — HONEST ABOUT WHAT IT IS
 * =============================================
 *
 * WHAT THIS USED TO BE
 * --------------------
 * This script slept for two seconds and printed a fabricated result with a 95%
 * pass rate:
 *
 *     await new Promise((r) => setTimeout(r, duration));
 *     const result = generateMockTestResult(key, Math.random() > 0.05);
 *     …  "✓ GATE 0A PASS" …
 *
 * No browser was launched. No frame was measured. `Math.random()` decided the
 * outcome, and the output claimed to be evidence about the engine's stability.
 *
 * WHY IT MATTERED MORE THAN LOOKING DUMB
 * --------------------------------------
 * A missing test is a gap. A test that reports success without testing anything is a
 * FALSE SIGNAL, and a false signal is worse than a gap: it is read as "this has been
 * covered". It was printed under "TIER 0A", phrased as a gate, and wired to
 * npm scripts, so it looked like the strongest evidence in the repository.
 *
 * WHAT THIS IS NOW
 * ----------------
 * A THIN FRONT DOOR over the real load harness in `scripts/load-harness/`.
 *
 * `client/package.json` advertises three commands that point here:
 *
 *     test:stress:5knpc        -> node ../scripts/stress-test.mjs --test 5knpc
 *     test:stress:multiplayer  -> node ../scripts/stress-test.mjs --test multiplayer
 *     test:stress:quick        -> node ../scripts/stress-test.mjs --quick
 *
 * They used to be three names for one fabricated result. They are now three REAL load
 * profiles, and this file maps the legacy flags onto them:
 *
 *     --test 5knpc        the frontier at its mob ceiling, with players moving
 *     --test multiplayer  N players in one persistent frontier
 *     --quick             a short smoke run
 *     --test modes        the inventory of what is actually runnable (this file)
 *
 * The harness opens real WebSocket clients against a real server and reports what it
 * observed: CPU, RSS, the server's tick cadence, snapshot bytes and bandwidth. It is
 * the "then measure" half of the capacity work — the numbers that go into
 * `server/src/system/RoomCapacity.ts`'s docblock, which still says "Nothing here is
 * measured yet".
 *
 * WHAT IT STILL CANNOT DO
 * -----------------------
 * It does not launch a browser, so it cannot measure frame time, GPU time or draw
 * calls. Those exist only inside a page with a live WebGL context. For those, use the
 * camera fly-through's own instruments:
 *
 *     npm --prefix client run dev:client
 *     F9            start the fly-through
 *     Shift+B       geometry benchmark ladder  (draw calls, triangles, GPU ms)
 *     Shift+P       post-processing ladder   (per-effect marginal cost)
 *
 * EXIT CODES
 *   0  the load ran and the verdict is ok
 *   1  the load did not happen, or the verdict failed
 *   2  the arguments were wrong
 *
 * USAGE
 *   node scripts/stress-test.mjs
 *   node scripts/stress-test.mjs --test multiplayer --clients 16 --seconds 30
 *   node scripts/stress-test.mjs --quick --spawn
 *   node scripts/stress-test.mjs --test modes
 *
 * WHERE IT POINTS
 *   Without `--spawn` the harness ATTACHES to a server that is already running, on
 *   port 8099 by default. 8099 and not 8080: the wave's lead runs the game server in
 *   the main tree on 8080, and a load harness that connects to — or kills — somebody
 *   else's server is a neighbour nobody wants. `--port` moves it, and `--spawn` makes
 *   the harness start its own server on that port and shut it down afterwards.
 */

import { buildRunOptions, executeHarness, parseHarnessArgs, scenarioInventory } from './load-harness/cli.mjs';
import { mapLegacyArgs } from './load-harness/legacy.mjs';

const LINE = '='.repeat(78);

const argv = process.argv.slice(2);

/**
 * The entry point, in a function.
 *
 * WHY NOT AT THE TOP LEVEL
 * ------------------------
 * A top-level `process.exit(0)` after a `console.log` is a TRUNCATION BUG on
 * Windows: stdout is a pipe, the write is asynchronous, and the forced exit throws
 * the pending write away. The inventory printed in full and the process still came
 * back with exit code -1 — a successful run that reported itself as a failure, which
 * is the exact defect this file existed to remove.
 *
 * So the exit code is SET and the process ends on its own, and the branches live in
 * a function so that "set the code and stop" is expressible.
 *
 * @returns {Promise<void>}
 */
async function main() {
  const mapped = mapLegacyArgs(argv);
  if (mapped.error) {
    console.error(`stress-test: ${mapped.error}`);
    process.exitCode = 2;
    return;
  }

  if (mapped.inventoryOnly) {
    console.log('\n' + LINE);
    console.log('STRESS TEST RUNNER');
    console.log(LINE);
    console.log(scenarioInventory());
    console.log(LINE);
    console.log('WHAT IS ACTUALLY RUNNABLE FROM A TERMINAL');
    console.log(LINE);
    console.log(`
  load harness          node scripts/stress-test.mjs --test multiplayer --clients 16 --seconds 30
  load harness (spawn)  node scripts/stress-test.mjs --quick --spawn
  type gate             npm run type-check
  unit suite            npm test
  flight recorder       npm --prefix client run validate:flight
  streaming validation  npm --prefix client run validate:streaming
  scale validation      npm --prefix client run validate:scale
  server type gate      npm --prefix server run type-check

The load harness measures the SERVER: CPU, RSS, tick cadence, snapshot bytes and
bandwidth. It cannot measure the CLIENT's frame time, GPU time or draw calls — those
need a page with a live WebGL context, and the fly-through's own instruments (F9,
Shift+B, Shift+P) are the way to get them.
`);
    console.log(LINE + '\n');
    process.exitCode = 0;
    return;
  }

  const { values, error } = parseHarnessArgs(mapped.harnessArgs);
  if (error) {
    console.error(`stress-test: ${error}`);
    process.exitCode = 2;
    return;
  }

  const built = buildRunOptions(values);
  if (built.error) {
    console.error(`stress-test: ${built.error}`);
    process.exitCode = 2;
    return;
  }

  // The report quotes the command line that produced it, and the command line a human
  // runs is the LEGACY one — so the report names the command as it was typed here.
  built.options.command = `node scripts/stress-test.mjs ${argv.join(' ')}`.trim();

  const { exitCode } = await executeHarness(built.options);

  // SET, not forced — see the note in `scripts/load-harness/index.mjs`. A forced exit
  // on Windows tears the process down while libuv is closing the sockets the run just
  // opened, and the teardown asserts, which turns a successful measurement into a
  // non-zero exit code.
  process.exitCode = exitCode;
}

await main();
