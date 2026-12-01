#!/usr/bin/env node

/**
 * RUN-FLEET — a hundred one-hour agents, four at a time, one report.
 *
 * The curious-agent harness is one browser, one body, one epoch. This turns it
 * into a fleet: a `models × seeds` matrix where each run is a single one-hour
 * epoch (`--epochs=1 --epochMs=3600000`) against ONE shared sandbox engine
 * (built once, served once, HMR-free so injected agents survive), executed
 * through a bounded pool of headless Chromium instances.
 *
 * WHY A POOL, NOT 100 AT ONCE
 * ---------------------------
 * Each run is a full headless Chromium + SwiftShader software WebGL context —
 * CPU- and RAM-heavy. Launching 100 simultaneously thrashes a laptop to death.
 * `--concurrency` (default 4) bounds live browsers; the rest queue. 100×1h at
 * pool 4 is ~25h wall-clock; raise the pool on a server-class box.
 *
 * USAGE
 *   # default: 5 models × 4 seeds = 20 one-hour runs, pool of 4
 *   node experiments/curious-agent/run-fleet.mjs
 *
 *   # explicit matrix:
 *   node experiments/curious-agent/run-fleet.mjs \
 *     --models=ernie-5.5-flash,gpt-4o-mini,claude-3.5-haiku,llama-3.3-70b,qwen2.5-72b \
 *     --seeds=4 --concurrency=4 --epochMs=3600000
 *   # point at an already-running engine instead of building/serving one:
 *   node experiments/curious-agent/run-fleet.mjs --url=http://127.0.0.1:3000 --seeds=4
 *
 * The API key comes from env (CURIOUS_LLM_API_KEY / OPENAI_API_KEY) and is
 * injected per-run into localStorage by ignite.mjs — never in the URL or bundle.
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const webpackBin = path.join(repoRoot, 'node_modules', 'webpack', 'bin', 'webpack.js');
const igniteScript = path.join(here, 'ignite.mjs');
const serveScript = path.join(here, 'serve.mjs');
const reportScript = path.join(here, 'report-fleet.mjs');
const agentBundle = path.join(here, 'dist', 'agent.js');
const clientIndex = path.join(here, 'dist-client', 'index.html');

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit === undefined ? fallback : hit.slice(name.length + 3);
};
const hasFlag = (name) => args.includes(`--${name}`);

const DEFAULT_MODELS = [
  'ernie-5.5-flash',
  'gpt-4o-mini',
  'claude-3.5-haiku',
  'llama-3.3-70b',
  'qwen2.5-72b',
];

const models = (flag('models', DEFAULT_MODELS.join(',')))
  .split(',')
  .map((m) => m.trim())
  .filter((m) => m.length > 0);
const seeds = Number.parseInt(flag('seeds', '4'), 10);
const concurrency = Number.parseInt(flag('concurrency', '4'), 10);
const epochMs = Number.parseInt(flag('epochMs', '3600000'), 10);
const port = Number.parseInt(flag('port', '3200'), 10);
const outRoot = path.resolve(flag('out', path.join(repoRoot, '.artifacts', 'fleet')));
const externalUrl = flag('url', '');
const llmBase = flag('base', process.env.CURIOUS_LLM_BASE ?? '');
const skipBuild = hasFlag('skip-build');

const LINE = '='.repeat(78);
const log = (...p) => console.log(...p);

function buildAgent() {
  log(`\n[build] agent bundle → ${path.relative(process.cwd(), agentBundle)}`);
  const res = spawnSync(
    process.execPath,
    [webpackBin, '--config', path.join(here, 'webpack.config.cjs')],
    { cwd: here, stdio: 'inherit' },
  );
  if (res.status !== 0 || !fs.existsSync(agentBundle)) {
    throw new Error('agent bundle did not build');
  }
}

function buildClient() {
  log(`\n[build] sandbox client → ${path.relative(process.cwd(), path.join(here, 'dist-client'))}`);
  const res = spawnSync(
    process.execPath,
    [webpackBin, '--config', path.join(here, 'webpack.client.cjs'), '--mode', 'development'],
    { cwd: here, stdio: 'inherit' },
  );
  if (res.status !== 0 || !fs.existsSync(clientIndex)) {
    throw new Error('sandbox client did not build');
  }
}

async function waitForServer(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

function sanitize(id) {
  return id.replace(/[^a-z0-9._-]+/gi, '_');
}

/** Bounded-concurrency map. Returns results in input order. */
async function runPool(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

function runIgnite(run) {
  const runDir = path.join(outRoot, run.runId);
  fs.mkdirSync(runDir, { recursive: true });
  const logPath = path.join(runDir, 'run.log');

  const igniteArgs = [
    igniteScript,
    `--url=${run.baseUrl}`,
    '--epochs=1',
    `--epochMs=${epochMs}`,
    `--run-id=${run.runId}`,
    `--out=${runDir}`,
    `--seed=${run.seed}`,
    '--skip-build',
  ];
  if (run.model !== null) {
    igniteArgs.push('--director=llm', `--model=${run.model}`);
    if (llmBase) igniteArgs.push(`--base=${llmBase}`);
  }

  return new Promise((resolve) => {
    const out = fs.openSync(logPath, 'w');
    const child = spawn(process.execPath, igniteArgs, { cwd: here, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.pipe(out);
    child.stderr.pipe(out);
    child.on('close', (code) => {
      fs.closeSync(out);
      resolve({ ...run, code: code ?? 1, logPath, runDir });
    });
  });
}

async function main() {
  fs.mkdirSync(outRoot, { recursive: true });
  log(`\n${LINE}\nCURIOUS-AGENT FLEET\n${LINE}`);
  log(`models(${models.length}): ${models.join(', ')}`);
  log(`seeds: ${seeds}  →  ${models.length * seeds} runs`);
  log(`concurrency: ${concurrency}  epochMs: ${epochMs}  out: ${path.relative(process.cwd(), outRoot)}`);

  if (!skipBuild && !fs.existsSync(agentBundle)) buildAgent();
  if (!skipBuild && !fs.existsSync(clientIndex) && externalUrl === '') buildClient();

  let server = null;
  let baseUrl = externalUrl;
  if (externalUrl === '') {
    log(`\n[serve] static client on http://127.0.0.1:${port}/`);
    server = spawn(process.execPath, [serveScript, `--port=${port}`], { cwd: here, stdio: 'inherit' });
    baseUrl = `http://127.0.0.1:${port}`;
    const ready = await waitForServer(baseUrl, 30000);
    if (!ready) {
      server.kill();
      throw new Error(`sandbox server did not come up on ${baseUrl}`);
    }
  }

  const matrix = [];
  for (const model of models) {
    for (let seed = 1; seed <= seeds; seed += 1) {
      matrix.push({ runId: `${sanitize(model)}.${seed}`, model, seed, baseUrl });
    }
  }

  log(`\n[run] launching ${matrix.length} run(s), pool=${concurrency}…`);
  const started = Date.now();
  const results = await runPool(matrix, concurrency, async (run) => {
    const r = await runIgnite(run);
    const tag = r.code === 0 ? 'ok' : `FAIL(${r.code})`;
    log(`  [${tag}] ${r.runId}`);
    return r;
  });

  if (server) server.kill();

  const failed = results.filter((r) => r.code !== 0);
  log(`\n[done] ${results.length - failed.length}/${results.length} runs exited 0 in ${((Date.now() - started) / 60000).toFixed(1)} min`);

  log(`\n[report] aggregating → ${path.relative(process.cwd(), path.join(outRoot, 'report.md'))}`);
  const rep = spawnSync(process.execPath, [reportScript, `--fleet=${outRoot}`], { cwd: here, stdio: 'inherit' });
  if (rep.status !== 0) {
    log('WARN: report-fleet.mjs exited non-zero — per-run reports are still on disk.');
  }

  log(`\n${LINE}`);
  log(`FLEET COMPLETE — ${results.length} runs, ${failed.length} failed. See ${path.relative(process.cwd(), path.join(outRoot, 'report.md'))}`);
  log(LINE);
  process.exitCode = failed.length === 0 ? 0 : 1;
}

main().catch((e) => {
  console.error('run-fleet failed:', e);
  process.exit(2);
});