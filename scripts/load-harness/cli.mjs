/**
 * THE HARNESS, AS A LIBRARY
 * =========================
 *
 * The argument parsing and the run live here so that BOTH entry points — the direct
 * one (`scripts/load-harness/index.mjs`) and the legacy one
 * (`scripts/stress-test.mjs`, which `client/package.json` still points at) — drive
 * the same code with the same defaults. Two parsers would be two owners of the
 * defaults, and the defaults are the numbers the report quotes.
 *
 * The report printer is here too, for the same reason: one owner of "what the report
 * looks like".
 */

import { parseArgs } from 'node:util';

import { runLoad } from './run.mjs';
import { applyOverrides, listScenarioNames, resolveScenario, SCENARIOS } from './scenarios.mjs';
import { DEFAULT_HARNESS_PORT, REPO_ROOT } from './spawn-server.mjs';

const LINE = '='.repeat(78);

/**
 * Parse the harness's arguments.
 *
 * @param {string[]} argv The process arguments, WITHOUT the node binary and the script.
 * @returns {{values: object, error: string|null}}
 */
export function parseHarnessArgs(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: {
        scenario: { type: 'string', default: 'quick' },
        clients: { type: 'string' },
        seconds: { type: 'string' },
        'input-hz': { type: 'string' },
        map: { type: 'string' },
        port: { type: 'string', default: String(DEFAULT_HARNESS_PORT) },
        url: { type: 'string' },
        'http-url': { type: 'string' },
        spawn: { type: 'boolean', default: false },
        'server-pid': { type: 'string' },
        label: { type: 'string', default: 'unlabeled' },
        json: { type: 'string' },
        quiet: { type: 'boolean', default: false },
        list: { type: 'boolean', default: false },
      },
      allowPositionals: false,
    });
  } catch (error) {
    return { values: null, error: error.message };
  }
  return { values: parsed.values, error: null };
}

/**
 * Build the run options from parsed arguments.
 *
 * @param {object} values
 * @returns {{options: object, error: string|null}}
 */
export function buildRunOptions(values) {
  const scenarioName = String(values.scenario ?? 'quick');
  const baseScenario = resolveScenario(scenarioName);
  if (!baseScenario) {
    return {
      error: `unknown scenario "${scenarioName}". Known: ${listScenarioNames().join(', ')}. Use --list for what each one does.`,
      options: null,
    };
  }

  const port = Number(values.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    return { error: `--port must be a TCP port, got "${values.port}"`, options: null };
  }

  let scenario;
  try {
    scenario = applyOverrides(baseScenario, {
      clients: values.clients === undefined ? undefined : Number(values.clients),
      seconds: values.seconds === undefined ? undefined : Number(values.seconds),
      inputHz: values['input-hz'] === undefined ? undefined : Number(values['input-hz']),
      map: values.map,
    });
  } catch (error) {
    return { error: error.message, options: null };
  }

  const serverPid = values['server-pid'] === undefined ? null : Number(values['server-pid']);
  if (serverPid !== null && (!Number.isInteger(serverPid) || serverPid <= 0)) {
    return { error: `--server-pid must be a process id, got "${values['server-pid']}"`, options: null };
  }

  const runId = `${Date.now().toString(36)}${process.pid.toString(36)}`;
  return {
    error: null,
    options: {
      scenario,
      wsUrl: values.url ?? `ws://127.0.0.1:${port}`,
      httpUrl: values['http-url'] ?? `http://127.0.0.1:${port}`,
      port,
      serverPid,
      spawn: values.spawn === true,
      repoRoot: REPO_ROOT,
      label: String(values.label ?? 'unlabeled'),
      runId,
      concurrency: 8,
      processSampleMs: 2_000,
      command: `node scripts/load-harness/index.mjs ${process.argv.slice(2).join(' ')}`.trim(),
      jsonPath: values.json ?? null,
      quiet: values.quiet === true,
    },
  };
}

/**
 * Run the harness with the given options and print the report.
 *
 * @param {object} options
 * @returns {Promise<{report: object, exitCode: number}>}
 */
export async function executeHarness(options) {
  const report = await runLoad(options);
  if (options.jsonPath) {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(options.jsonPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }
  if (!options.quiet) printReport(report);
  return { report, exitCode: report.verdict.ok ? 0 : 1 };
}

/**
 * The list of scenarios, for `--list`.
 *
 * @returns {string}
 */
export function scenarioInventory() {
  let text = '\nLOAD HARNESS SCENARIOS\n\n';
  for (const name of listScenarioNames()) {
    const scenario = SCENARIOS[name];
    text += `  ${name}\n`;
    text += `    ${scenario.description}\n`;
    text += `    default scale: ${scenario.clients} clients, ${scenario.seconds}s, map ${scenario.map}, ${scenario.inputHz} Hz input\n`;
    if (scenario.requestedNpcCount !== null) {
      text += `    asks for ${scenario.requestedNpcCount} NPCs; the server's pack pool caps that, and the report says what was reached\n`;
    }
  }
  text += '\nOverrides: --clients --seconds --input-hz --map --port --url --http-url --spawn --server-pid --label --json\n\n';
  return text;
}

/**
 * Print the report for a human.
 *
 * @param {object} report
 */
export function printReport(report) {
  const scenario = report.scenario;
  const machine = report.machine;
  console.log('\n' + LINE);
  console.log('LOAD HARNESS REPORT');
  console.log(LINE);
  console.log(`scenario        ${scenario.name}  (${scenario.requestedClients} clients requested, ${scenario.startedClients} started)`);
  console.log(`map / mode      ${scenario.map} / ${scenario.mode}${scenario.persistent ? '  (persistent world)' : ''}`);
  console.log(`window          ${scenario.windowSeconds}s at ${scenario.inputHz} Hz input`);
  console.log(`server          ${report.server.url}${report.server.pid ? `  pid ${report.server.pid}` : ''}`);
  console.log(`machine         ${machine.cpuModel} x ${machine.cpuCores} cores, ${(machine.totalRamBytes / 1024 ** 3).toFixed(1)} GiB RAM, ${machine.os} ${machine.osRelease}`);
  console.log(`label           ${report.label}`);
  console.log(`command         ${report.command}`);

  console.log('\n' + LINE);
  console.log('THE LOAD');
  console.log(LINE);
  const aggregate = report.bandwidth.aggregate;
  if (aggregate) {
    console.log(`clients started     ${aggregate.clientsStarted} of ${aggregate.clientsReporting}`);
    console.log(`distinct accounts   ${aggregate.distinctAccounts}   (the server-side identity: inventory, scoreboard, quests)`);
    console.log(`distinct session ids ${aggregate.distinctSessionPlayers}   (the id the running session keys the player by)`);
    console.log(`received            ${formatBytes(aggregate.bytesReceived)}  (${formatRate(aggregate.bytesReceivedPerSecond)} aggregate, ${formatRate(aggregate.bytesReceivedPerClientPerSecond)} per client)`);
    console.log(`sent                ${formatBytes(aggregate.bytesSent)}  (${formatRate(aggregate.bytesSentPerSecond)})`);
  } else {
    console.log('no measurement window was opened');
  }

  console.log('\n' + LINE);
  console.log('TICK');
  console.log(LINE);
  const period = report.tick.observedPeriodMs;
  console.log(`observed period     p50 ${fmt(period.p50)} ms  p95 ${fmt(period.p95)} ms  max ${fmt(period.max)} ms   (from the wire)`);
  console.log(`observed rate       ${fmt(report.tick.observedRateHz)} Hz`);
  const duration = report.tick.serverDurationMs;
  console.log(`server duration     p50 ${fmt(duration.p50)} ms  p95 ${fmt(duration.p95)} ms  max ${fmt(duration.max)} ms   (${duration.shape})`);
  if (duration.note) console.log(`                    ${duration.note}`);

  console.log('\n' + LINE);
  console.log('SNAPSHOT BYTES (per frame, as received)');
  console.log(LINE);
  const world = report.snapshotBytes.worldDeltaAndFullSync;
  const pack = report.snapshotBytes.frontierPack;
  console.log(`world delta         p50 ${fmt(world.p50)}  p95 ${fmt(world.p95)}  max ${fmt(world.max)}  (${world.count} frames)`);
  console.log(`frontier pack       p50 ${fmt(pack.p50)}  p95 ${fmt(pack.p95)}  max ${fmt(pack.max)}  (${pack.count} frames)`);

  console.log('\n' + LINE);
  console.log('PROCESS');
  console.log(LINE);
  printProcess('server ', report.server.process);
  printProcess('harness', report.harness.process);
  if (report.machineLoad) {
    const busy = report.machineLoad.busyPercent;
    console.log(`${'machine'.padEnd(8)} busy min ${fmt(busy.min)}%  p50 ${fmt(busy.p50)}%  max ${fmt(busy.max)}%   (the whole box, for context)`);
  }

  if (scenario.requestedNpcCount !== null) {
    console.log('\n' + LINE);
    console.log('NPC TARGET');
    console.log(LINE);
    console.log(`requested           ${scenario.requestedNpcCount}`);
    console.log(`observed            ${fmt(scenario.observedPackActors)}`);
    console.log(`server ceiling      ${fmt(scenario.packActorCeiling)}`);
    console.log(`reached             ${scenario.npcTargetReached === true ? 'yes' : 'NO'}`);
    if (scenario.npcNote) console.log(`                    ${scenario.npcNote}`);
  }

  console.log('\n' + LINE);
  console.log('VERDICT');
  console.log(LINE);
  if (report.verdict.ok) {
    console.log('ok - the load ran and what is printed above was observed.');
  } else {
    console.log('FAILED - the numbers above do NOT describe a completed load:');
    for (const failure of report.verdict.failures) console.log(`  - ${failure}`);
  }
  console.log(LINE + '\n');
}

function printProcess(label, process) {
  if (!process) {
    console.log(`${label.padEnd(8)} not measured`);
    return;
  }
  if (process.reason) {
    console.log(`${label.padEnd(8)} not measured - ${process.reason}`);
    return;
  }
  console.log(`${label.padEnd(8)} cpu min ${fmt(process.cpuPercent.min)}%  p50 ${fmt(process.cpuPercent.p50)}%  max ${fmt(process.cpuPercent.max)}%   rss peak ${formatBytes(process.rssBytes.max)}`);
}

/**
 * @param {number|null|undefined} value
 * @returns {string}
 */
export function fmt(value) {
  return value === null || value === undefined ? 'n/a' : String(value);
}

/**
 * @param {number|null|undefined} value
 * @returns {string}
 */
export function formatBytes(value) {
  if (value === null || value === undefined) return 'n/a';
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KiB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MiB`;
  return `${(value / 1024 ** 3).toFixed(2)} GiB`;
}

/**
 * @param {number|null|undefined} value
 * @returns {string}
 */
export function formatRate(value) {
  if (value === null || value === undefined) return 'n/a';
  if (value < 1024) return `${value.toFixed(1)} B/s`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KiB/s`;
  return `${(value / 1024 ** 2).toFixed(2)} MiB/s`;
}
