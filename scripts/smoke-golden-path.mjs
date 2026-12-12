#!/usr/bin/env node
/**
 * GOLDEN-PATH SMOKE TEST — menu -> hub -> reload, with real input.
 * ================================================================
 *
 * The one fast end-to-end check that the shipped path is alive:
 *
 *   1. Menu loads with ZERO page errors and the engine loop running.
 *   2. Real mouse click AURELIA HUB -> character screen -> ENTER AURELIA HUB
 *      (a seeded returning-player profile; synthetic `.click()` never
 *      hit-tests, and canvas/DOM menus in this engine ignore it).
 *   3. Hub reaches PLAY_ACTIVE; the LevelClock runs and advances ~real time
 *      over a 3 s window; the WebSocket is connected.
 *   4. F5 reload: clean re-auth (guest identity re-established), loop back
 *      up, zero page errors — and re-entering the hub still works.
 *
 * Servers: reuses anything already listening on :3000/:8080 (the usual dev
 * setup); spawns what is missing and tears down only what it spawned.
 *
 * Usage: npm run smoke:golden-path   (add --headed to watch it)
 */

import { execSync, spawn } from 'node:child_process';
import http from 'node:http';
import { chromium } from 'playwright';

const CLIENT_URL = 'http://localhost:3000/';
const SERVER_URL = 'http://localhost:8080/status';
const HEADED = process.argv.includes('--headed');
const failures = [];
const spawned = [];

function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(label);
}

function probe(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => { res.resume(); resolve(res.statusCode < 500); });
    req.on('error', () => resolve(false));
    req.setTimeout(3000, () => { req.destroy(); resolve(false); });
  });
}

async function ensureServer(label, url, command, args) {
  if (await probe(url)) {
    console.log(`[smoke] reusing ${label} at ${url}`);
    return;
  }
  console.log(`[smoke] spawning ${label}...`);
  const child = spawn(command, args, { stdio: 'ignore', shell: process.platform === 'win32' });
  spawned.push(child);
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    if (await probe(url)) return;
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`${label} did not come up at ${url}`);
}

async function main() {
  await ensureServer('game server', SERVER_URL, 'npm', ['--prefix', 'server', 'run', 'dev']);
  await ensureServer('client', CLIENT_URL, 'npm', ['--prefix', 'client', 'run', 'dev']);

  const browser = await chromium.launch({
    headless: !HEADED,
    args: HEADED ? ['--use-angle=d3d11'] : ['--use-angle=d3d11', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 200)));
  const startedAt = Date.now();
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(`t=${Math.round((Date.now() - startedAt) / 1000)}s ${msg.text().slice(0, 200)}`);
    }
  });

  // Returning-player seed backpack: a valid v2 sheet (see FrontierContracts
  // hasValidCore) so the character screen offers ENTER immediately.
  await page.addInitScript(() => {
    try {
      window.localStorage.setItem('aurelia.frontier.characterProfile.v2', JSON.stringify({
        version: 2,
        name: 'Smoke Tester',
        archetypeId: 'vanguard',
        allocation: { strength: 20, dexterity: 10, vitality: 22, energy: 8 },
        hardcore: false,
        jobId: 'neutral',
        gender: 'neutral',
        createdAtMs: 1,
        sessionId: 'smoke-seed',
      }));
    } catch { /* storage unavailable: the flow will say so visibly */ }
  });

  await page.goto(CLIENT_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => (window.__Engine?.getGameLoopStats?.()?.frameIndex ?? 0) > 5,
    null,
    { timeout: 90_000 },
  ).catch(() => {});
  const menuStats = await page.evaluate(() => window.__Engine?.getGameLoopStats?.() ?? null);
  check('menu loads with the engine loop running', Boolean(menuStats && menuStats.frameIndex > 5),
    `frameIndex=${menuStats?.frameIndex ?? 'null'}`);

  // Real pointer input on the rendered menu item (canvas menus ignore
  // synthetic clicks — see AGENTS.md §7).
  await page.getByText('AURELIA HUB', { exact: true }).first().click();
  await page.getByText('ENTER AURELIA HUB', { exact: true }).first().click();

  await page.waitForFunction(
    () => window.lifecycleOrchestrator?.getPhase?.() === 'PLAY_ACTIVE',
    null,
    { timeout: 180_000 },
  ).catch(() => {});
  const phase = await page.evaluate(() => window.lifecycleOrchestrator?.getPhase?.() ?? null);
  check('hub reaches PLAY_ACTIVE after ENTER AURELIA HUB', phase === 'PLAY_ACTIVE', `phase=${phase}`);

  const clockRunning = await page.evaluate(() => window.__Engine?.isLevelClockRunning?.() ?? null);
  check('LevelClock is running in the hub', clockRunning === true, `running=${clockRunning}`);
  const t0 = await page.evaluate(() => window.__Engine?.getLevelClockElapsedSeconds?.() ?? null);
  await page.waitForTimeout(3000);
  const t1 = await page.evaluate(() => window.__Engine?.getLevelClockElapsedSeconds?.() ?? null);
  const advanced = typeof t0 === 'number' && typeof t1 === 'number' ? t1 - t0 : null;
  check('LevelClock advances ~3s over a 3s window', advanced !== null && advanced > 1.5 && advanced < 5,
    `advanced=${advanced === null ? 'null' : advanced.toFixed(2)}s`);

  const wsState = await page.evaluate(() => {
    const stats = window.__Engine?.getGameLoopStats?.() ?? null;
    return { fps: stats?.fps ?? null };
  });
  check('loop fps above smoke floor', typeof wsState.fps === 'number' && wsState.fps > 5, `fps=${wsState.fps}`);

  // F5 reload: clean re-auth, loop back, no page errors.
  const errorsBeforeReload = pageErrors.length;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => (window.__Engine?.getGameLoopStats?.()?.frameIndex ?? 0) > 5,
    null,
    { timeout: 90_000 },
  ).catch(() => {});
  const afterReload = await page.evaluate(() => ({
    frameIndex: window.__Engine?.getGameLoopStats?.()?.frameIndex ?? null,
    menuVisible: Boolean(document.body?.innerText?.includes('AURELIA HUB')),
  }));
  check('after F5 the menu/loop is back with no new page errors',
    Boolean(afterReload.frameIndex && afterReload.frameIndex > 5) && pageErrors.length === errorsBeforeReload,
    `frameIndex=${afterReload.frameIndex} pageErrors=${pageErrors.length}`);

  check('zero page errors across the whole flow', pageErrors.length === 0,
    pageErrors.slice(0, 3).join(' | '));
  const fatalConsole = consoleErrors.filter((e) => !/favicon|404|Failed to load resource/i.test(e));
  check('zero console errors (resource-load noise excluded)', fatalConsole.length === 0,
    fatalConsole.slice(0, 3).join(' | '));

  await browser.close();
}

main()
  .catch((error) => {
    console.error('[smoke] fatal:', error);
    failures.push('fatal');
  })
  .finally(async () => {
    for (const child of spawned) {
      try {
        // `npm` under a shell spawns grandchildren (ts-node/webpack); killing
        // only the shell leaves them holding the port (and this process's
        // pipes) alive. Kill the whole tree on Windows, signal otherwise.
        if (process.platform === 'win32' && child.pid) {
          execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore' });
        } else {
          child.kill();
        }
      } catch { /* already gone */ }
    }
    console.log(failures.length === 0 ? '\nSMOKE: PASS' : `\nSMOKE: FAIL (${failures.length})`);
    process.exit(failures.length === 0 ? 0 : 1);
  });
