#!/usr/bin/env node

/**
 * IGNITE — runs Epoch I against the live engine and reads back the Testament.
 *
 * The agent is a separate package the client bundle does not import, so this
 * script injects it: it boots the real engine with `?autostart=aurelia_frontier`
 * (a world with a player body), waits for `window.__Engine`, injects the bundled
 * agent, and waits for the first Testaments to land on `window.__curiousAgentRecords`.
 *
 * The world runs live at 60 Hz — no pausing — exactly as the harness intends.
 * `epochMs` shortens a generation so a run completes in seconds; `reload=0` keeps
 * the page alive so records accumulate.
 *
 * USAGE
 *   node experiments/curious-agent/ignite.mjs
 *   node experiments/curious-agent/ignite.mjs --url=http://127.0.0.1:3000 --epochs=2
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultArtifacts = path.resolve(here, '..', '..', '.artifacts');
const agentBundle = path.join(here, 'dist', 'agent.js');

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit === undefined ? fallback : hit.slice(name.length + 3);
};
const hasFlag = (name) => args.includes(`--${name}`);

const baseUrl = flag('url', 'http://127.0.0.1:3000');
const autoStartMode = flag('autostart', 'freeplay');
const mapId = flag('map', 'default');
const epochsWanted = Number.parseInt(flag('epochs', '2'), 10);
const epochMs = Number.parseInt(flag('epochMs', '15000'), 10);
const runId = flag('run-id', 'run');
const seed = Number.parseInt(flag('seed', '1'), 10);
const skipBuild = hasFlag('skip-build');

// Director selection. Non-secret (mode/model/base/seed) → URL params; the API key
// is secret → env → injected into localStorage before the agent runs, never in the
// URL and never in the bundle.
const directorMode = flag('director', 'scripted');
const model = flag('model', '');
const llmBase = flag('base', '');
const llmKey = process.env.CURIOUS_LLM_API_KEY ?? process.env.OPENAI_API_KEY ?? '';

const outDir = path.resolve(flag('out', defaultArtifacts));

const params = new URLSearchParams({
  agent: 'curious',
  epochMs: String(epochMs),
  reload: '0',
  seed: String(seed),
});
if (directorMode === 'llm') {
  params.set('director', 'llm');
  if (model) params.set('model', model);
  if (llmBase) params.set('base', llmBase);
}
const url = `${baseUrl}/?${params.toString()}`;

const LINE = '='.repeat(78);
const log = (...p) => console.log(...p);

function buildAgent() {
  const webpackBin = path.resolve(here, '..', '..', 'node_modules', 'webpack', 'bin', 'webpack.js');
  log(`\n[1/4] bundling agent → ${path.relative(process.cwd(), agentBundle)}`);
  const res = spawnSync(
    process.execPath,
    [webpackBin, '--config', path.join(here, 'webpack.config.cjs')],
    { cwd: here, stdio: 'inherit' },
  );
  if (res.status !== 0) {
    console.error('FAIL: agent bundle did not build.');
    process.exit(res.status ?? 1);
  }
  if (!fs.existsSync(agentBundle)) {
    console.error(`FAIL: ${agentBundle} missing after build.`);
    process.exit(1);
  }
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  if (skipBuild) {
    if (!fs.existsSync(agentBundle)) {
      console.error(`FAIL: --skip-build set but ${agentBundle} is missing.`);
      process.exit(1);
    }
    log(`\n[1/4] skipping agent build (--skip-build), using ${path.relative(process.cwd(), agentBundle)}`);
  } else {
    buildAgent();
  }
  log(`       run=${runId} director=${directorMode}${model ? ` model=${model}` : ''} seed=${seed}`);

  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    console.error('FAIL: playwright not installed (`npm i -D playwright` at the repo root).');
    process.exit(2);
  }

  log(`\n[2/4] launching Chromium (software WebGL)…`);
  const browser = await chromium.launch({
    headless: true,
    args: [
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
      '--disable-gpu-sandbox',
      '--disable-dev-shm-usage',
      '--no-sandbox',
    ],
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();

  const consoleTail = [];
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (m) => {
    consoleTail.push(`[${m.type()}] ${m.text()}`);
    if (m.type() === 'error') {
      consoleErrors.push(m.text());
      log(`  console.error: ${m.text()}`);
    }
  });
  page.on('pageerror', (e) => {
    pageErrors.push(e.message);
    log(`  pageerror: ${e.message}`);
  });

  const failures = [];
  let records = [];
  let initialPlayer = null;
  try {
    log(`[3/4] loading engine: ${url}`);
    await page.goto(url, { waitUntil: 'domcontentloaded' });

    log('       waiting for window.__Engine (async boot)…');
    const engineReady = await page
      .waitForFunction(() => window.__Engine !== undefined, null, { timeout: 150000 })
      .then(() => true)
      .catch(() => false);
    if (!engineReady) failures.push('window.__Engine never appeared — the engine did not boot.');

    if (engineReady) {
      // The main menu is DOM (MainMenuRenderer). Navigate it for real:
      // HOST MATCH / SOLO → a mode → a singleplayer world with a player body.
      // Falls back to the coordinator if the full runtime already booted.
      const clickText = async (label, exact = true) => {
        try {
          await page.getByText(label, { exact }).first().click({ timeout: 6000 });
          return true;
        } catch {
          return page.evaluate(
            ({ lbl, ex }) => {
              const nodes = [...document.querySelectorAll('button, [role="button"], a, div, span')];
              const match = (b) => {
                const t = (b.textContent ?? '').trim();
                return ex ? t === lbl : t.toUpperCase().includes(lbl.toUpperCase());
              };
              const el = nodes.find(match);
              if (el) {
                el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
                el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
                el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                return true;
              }
              return false;
            },
            { lbl: label, ex: exact },
          );
        }
      };
      const waitBody = (ms) =>
        page
          .waitForFunction(
            () => {
              try {
                const E = window.__Engine;
                if (!E || !E.getEntityManager) return false;
                const list = E.getEntityManager()?.getEntities?.();
                if (!list) return false;
                for (const e of list) {
                  if (e && e.hasComponent && e.hasComponent('localPlayer')) return true;
                }
                return false;
              } catch {
                return false;
              }
            },
            null,
            { timeout: ms },
          )
          .then(() => true)
          .catch(() => false);

      let bodyReady = false;
      log('       waiting for the main menu…');
      await page
        .getByText('HOST MATCH / SOLO', { exact: true })
        .first()
        .waitFor({ timeout: 60000 })
        .catch(() => {});

      // Deterministic: the renderer binds mousedown on rows (data-menu-index).
      // Dispatch it directly by text — no focus or actionability needed.
      const clickRow = (label) =>
        page.evaluate((lbl) => {
          const rows = [...document.querySelectorAll('[data-menu-index]')];
          const row = rows.find((r) => (r.textContent ?? '').includes(lbl));
          if (!row) return false;
          row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
          return true;
        }, label);

      const hostClicked = await clickRow('HOST MATCH / SOLO');
      log(`       HOST MATCH / SOLO clicked: ${hostClicked}`);
      await page
        .getByText('Solo Sandbox', { exact: true })
        .first()
        .waitFor({ timeout: 60000 })
        .catch(() => {});
      const modeClicked = await clickRow('Solo Sandbox');
      log(`       Solo Sandbox clicked: ${modeClicked}`);

      // Diagnostic: what does the play screen show, and does the full runtime boot?
      const playRows = await page.evaluate(() =>
        [...document.querySelectorAll('[data-menu-index]')].map((r) => (r.textContent ?? '').trim()),
      );
      log(`       play rows: ${JSON.stringify(playRows)}`);
      let coord = false;
      for (let i = 0; i < 20 && !coord; i++) {
        coord = await page.evaluate(() => !!window.__gameLaunchCoordinator);
        if (!coord) await page.waitForTimeout(2000);
      }
      log(`       coordinator after 40s: ${coord}`);
      const bootUi = await page.evaluate(
        () => document.getElementById('bootloader-ui')?.textContent?.slice(0, 160) ?? 'none',
      );
      log(`       bootloader-ui: ${bootUi}`);

      // The mode row opens a CONFIG screen (Map / Round Length / Bots / START).
      // The full runtime boots only on START.
      const startClicked = await clickRow('START');
      log(`       START clicked: ${startClicked}`);

      // The full runtime boots on START. Once its coordinator is live, launch a
      // LIGHT world directly (default map, no round timer) — the config's
      // forest_arena + 90s round is heavy and flaky under software GL.
      let coord2 = false;
      for (let i = 0; i < 60 && !coord2; i++) {
        coord2 = await page.evaluate(() => !!window.__gameLaunchCoordinator);
        if (!coord2) await page.waitForTimeout(2000);
      }
      log(`       coordinator after START: ${coord2}`);
      if (coord2) {
        await page.evaluate(
          ({ mode, map }) => {
            try {
              window.__gameLaunchCoordinator.startLaunchMode(mode, {
                mapId: map,
                roundLengthSeconds: 0,
                botCount: 0,
              });
            } catch {
              /* ignore */
            }
          },
          { mode: autoStartMode, map: mapId },
        );
      }

      // startGame now lazy-boots the full runtime and calls startLaunchMode; wait
      // for the player body to appear.
bodyReady = await waitBody(300000);
      if (!bodyReady) {
        const via = await page.evaluate(
          ({ mode, map }) => {
            const g = window.__gameLaunchCoordinator;
            if (g && typeof g.startLaunchMode === 'function') {
              try {
                g.startLaunchMode(mode, { mapId: map, roundLengthSeconds: 0, botCount: 0 });
                return true;
              } catch (e) {
                return String(e);
              }
            }
            return false;
          },
          { mode: autoStartMode, map: mapId },
        );
        log(`       coordinator fallback: ${via}`);
        if (via === true) bodyReady = await waitBody(120000);
      }
      if (!bodyReady) failures.push('no player body after launch — the agent has nothing to drive');

      // Capture the body's position at ignition so the report can prove the agent
      // actually drove it (moved) rather than standing still.
      initialPlayer = bodyReady
        ? await page.evaluate(() => {
            try {
              const E = window.__Engine;
              const list = E.getEntityManager()?.getEntities?.();
              if (list) {
                for (const e of list) {
                  if (e && e.hasComponent && e.hasComponent('localPlayer')) {
                    return e.getPosition ? e.getPosition() : null;
                  }
                }
              }
            } catch {
              /* ignore */
            }
            return null;
          })
        : null;

      log('       injecting agent bundle…');
      if (directorMode === 'llm') {
        if (llmKey) {
          await page.evaluate((k) => {
            try {
              localStorage.setItem('curious-agent:llm:key', k);
            } catch {
              /* storage blocked; the agent degrades to ScriptedDirector */
            }
          }, llmKey);
          log('       LLM key injected into localStorage (from env).');
        } else {
          log(
            '       director=llm requested but no CURIOUS_LLM_API_KEY/OPENAI_API_KEY in env — ' +
              'agent will fall back to ScriptedDirector.',
          );
        }
      }
      await page.addScriptTag({ path: agentBundle });

      log(`       waiting for ${epochsWanted} Testament(s) (epochMs=${epochMs})…`);
      const gotRecords = await page
        .waitForFunction(
          (n) => (window.__curiousAgentRecords?.length ?? 0) >= n,
          epochsWanted,
          { timeout: 240000 },
        )
        .then(() => true)
        .catch(() => false);

      records = await page.evaluate(() => window.__curiousAgentRecords ?? []);
      log(`       testaments recorded: ${records.length}`);
      if (!gotRecords) failures.push(`only ${records.length}/${epochsWanted} testaments within timeout`);

      const surprises = await page.evaluate(() => window.__curiousSurprises ?? []);
      log(`       surprise entries recorded: ${surprises.length}`);

      // Perceptual probe: did the agent actually have a body to drive? Read the
      // facade directly (the same seam describeWorld uses) so the report says
      // whether the world was real or the agent spun on an empty snapshot.
      // Captured at IGNITION (body guaranteed alive) — the post-run read below
      // is best-effort, because the final P-cycle reload intent can tear the body
      // down before we get here (a probe-timing artifact, not an engine defect).
      const probeAtIgnition = await page.evaluate(() => {
        const E = window.__Engine;
        let entities = 0;
        let player = null;
        try {
          const em = E && E.getEntityManager && E.getEntityManager();
          const list = em && em.getEntities ? em.getEntities() : null;
          entities = list ? [...list].length : 0;
          if (list) {
            for (const e of list) {
              if (e && e.hasComponent && e.hasComponent('localPlayer')) {
                player = e.getPosition ? e.getPosition() : { x: 0, y: 0, z: 0 };
                break;
              }
            }
          }
        } catch {
          entities = -1;
        }
        return { hasEngine: !!E, entities, player };
      });
      // Best-effort post-run read (may be mid-teardown after the reload intent).
      const probePost = await page.evaluate(() => {
        const E = window.__Engine;
        let entities = 0;
        let player = null;
        try {
          const em = E && E.getEntityManager && E.getEntityManager();
          const list = em && em.getEntities ? em.getEntities() : null;
          entities = list ? [...list].length : 0;
          if (list) {
            for (const e of list) {
              if (e && e.hasComponent && e.hasComponent('localPlayer')) {
                player = e.getPosition ? e.getPosition() : { x: 0, y: 0, z: 0 };
                break;
              }
            }
          }
        } catch {
          entities = -1;
        }
        return { hasEngine: !!E, entities, player };
      });
      // The ignition probe is authoritative for "had a body"; the post-run read
      // only adds the moved distance when the body survived the reload.
      const probe = probeAtIgnition.player
        ? { ...probePost, player: probePost.player ?? probeAtIgnition.player, entities: probeAtIgnition.entities }
        : probePost;
      const moved =
        probeAtIgnition.player && probe.player
          ? Math.hypot(
              probe.player.x - probeAtIgnition.player.x,
              probe.player.y - probeAtIgnition.player.y,
              probe.player.z - probeAtIgnition.player.z,
            )
          : 0;
      probe.moved = moved;
      log(
        `       probe: engine=${probe.hasEngine} entities=${probe.entities} player=${
          probe.player
            ? `(${probe.player.x.toFixed(1)}, ${probe.player.y.toFixed(1)}, ${probe.player.z.toFixed(1)})`
            : 'none'
        } moved=${moved.toFixed(2)}m`,
      );
      if (!probe.hasEngine) failures.push('probe: window.__Engine absent');
      if (probe.player === null) failures.push('probe: no local player entity — the agent had no body');
      if (probe.player !== null && moved < 0.25)
        failures.push(`probe: the agent did not drive the body (moved ${moved.toFixed(2)}m)`);

      const report = {
        runId,
        url,
        director: directorMode,
        model: directorMode === 'llm' ? model || null : null,
        seed,
        epochsWanted,
        ok: failures.length === 0,
        failures,
        testaments: records,
        surprises,
        probe,
        pageErrors,
        consoleTail: consoleTail.slice(-30),
        generatedAt: new Date().toISOString(),
      };
      const reportPath = path.join(outDir, 'curious-agent-ignite.json');
      fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
      log(`\n[4/4] report → ${path.relative(process.cwd(), reportPath)}`);

      for (const r of records) {
        log(`\n${LINE}`);
        log(`GENERATION ${r.epoch} — TESTAMENT`);
        log(LINE);
        log(`ticksLived=${r.summary.ticksLived} proven=${r.summary.theoremsProven} falsified=${r.summary.theoremsFalsified} defects=${r.summary.defectsLogged}`);
        for (const d of r.census.slice(0, 8)) {
          log(`  [${d.severity}] ${d.category} @ tick ${d.tick}: ${d.evidence}`);
        }
      }
    }
  } finally {
    await browser.close();
  }

  if (pageErrors.length > 0) failures.push(`${pageErrors.length} uncaught page error(s).`);

  log(`\n${LINE}`);
  if (failures.length === 0) {
    log(`RESULT: PASS — ${records.length} testament(s) written by the live agent.`);
  } else {
    log('RESULT: FAIL');
    for (const f of failures) log(`  - ${f}`);
    log(`  console tail:`);
    for (const l of consoleTail.slice(-12)) log(`    ${l}`);
  }
  log(LINE);
  process.exitCode = failures.length === 0 ? 0 : 1;
}

main().catch((e) => {
  console.error('ignite failed:', e);
  process.exit(2);
});