#!/usr/bin/env node
/**
 * Gameplay triangle census — the path the scale audit actually complains about.
 *
 * WHY THIS EXISTS ALONGSIDE scripts/flythrough-triangle-census.mjs
 * ----------------------------------------------------------------
 * The fly-through is a deliberate stress stage that bypasses the streaming
 * terrain path, so its numbers cannot answer "why is the game slow". This walks
 * the LIVE gameplay scene instead, through the same census
 * (`client/src/2-systems/render/SceneTriangleCensus.ts`), reached via the
 * headless diagnostics hub (`?debug=hub-api` → `window.__diagnosticsHub.sceneCensus()`).
 *
 * The hub is the right surface for this: it is the project's existing CI/Playwright
 * data API, it is gated behind a query parameter so a normal player never pays
 * for it, and it reads the scene through the Engine facade rather than reaching
 * into a subsystem.
 *
 * SESSION ENTRY
 * -------------
 * Not through the menu. The menu is canvas-rendered and ignores synthetic clicks,
 * so `window.__multiplayerRuntime.hostLobby(...)` is called directly — the same
 * public path the UI itself uses, exactly as `scripts/multiplayer-scorecard.mjs`
 * does. A SOLO session needs no server; multiplayer needs a websocket server on
 * --ws (default ws://localhost:8080).
 *
 * USAGE
 *   node scripts/gameplay-triangle-census.mjs                       # solo session
 *   node scripts/gameplay-triangle-census.mjs --horde               # + a horde
 *   node scripts/gameplay-triangle-census.mjs --mp --map=frontier   # multiplayer
 *   node scripts/gameplay-triangle-census.mjs --settle=15000
 *
 * A SOLO session is the default because it needs no server and no second client;
 * a second browser joining the same room would change what is being measured.
 */

import { chromium } from 'playwright';
import process from 'node:process';

const args = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const hit = args.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  return hit.includes('=') ? hit.split('=')[1] : true;
};
const multiplayer = flag('mp', false) !== false;
const horde = flag('horde', false) !== false;
const map = flag('map', multiplayer ? 'frontier' : null);
const settleMs = Number(flag('settle', 12000));
const target = process.env.KILO_CLIENT_URL ?? 'http://localhost:3000';
const wsUrl = process.env.KILO_WS_URL ?? 'ws://localhost:8080';

const CENSUS = `(() => {
  const hub = window.__diagnosticsHub;
  if (!hub) return { available: false, reason: 'the diagnostics hub is not mounted — load with ?debug=hub-api' };
  const reading = hub.sceneCensus();
  if (!reading.available) return reading;
  const s = reading.census;
  return { available: true, objects: s.objects, visibleTriangles: s.visibleTriangles,
    shadowTriangles: s.shadowTriangles, totalTriangles: s.totalTriangles,
    unculledCount: s.unculledCount, byType: s.byType,
    top: s.top.map(e => ({ name: e.name, type: e.type, tris: e.triangles,
      perInstance: e.trisPerInstance, instances: e.instances, shadow: e.castShadow,
      unculled: !e.frustumCulled })) };
})()`;

const STATE = `(() => {
  const mp = window.__multiplayerRuntime;
  return {
    hub: Boolean(window.__diagnosticsHub),
    mp: Boolean(mp),
    connected: mp?.mpClient?.connected ?? null,
    inGame: mp?.inGame ?? null,
    players: mp?.playerCount ?? null,
    sceneTris: null,
  };
})()`;

const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (err) => console.error('[pageerror]', String(err).slice(0, 200)));

try {
  const url = `${target}?debug=hub-api${multiplayer ? `&mode=mp&map=${encodeURIComponent(String(map))}` : ''}`;
  console.log(`# url            ${url}`);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });

  // The hub mounts from the same bootstrap as everything else. If the boot is
  // broken — a concurrent agent's half-written file will do it — say so instead
  // of throwing a bare timeout, because "the hub never appeared" and "the page
  // failed to boot" are different problems with different owners.
  try {
    await page.waitForFunction(() => Boolean(window.__diagnosticsHub), null, { timeout: 60000 });
    console.log('# hub            mounted');
  } catch {
    const boot = await page.evaluate(() => ({
      text: document.body ? document.body.innerText.replace(/\s+/g, ' ').slice(0, 300) : '',
      hasFlythrough: typeof window.__flythroughProbe,
    }));
    console.error('# hub            NOT mounted');
    console.error(`# boot text      ${boot.text}`);
    console.error('# this looks like a failed client boot, not a missing hub');
    await browser.close();
    process.exitCode = 1;
    throw new Error('hub never mounted');
  }

  // Enter a session through the public runtime API, not the canvas menu.
  await page.evaluate((cfg) => { window.__multiplayerRuntime.hostLobby(cfg); }, {
    playerName: 'census',
    roomName: 'census-room',
    map: map ?? 'frontier',
    mode: multiplayer ? 'frontier' : 'solo',
    killLimit: 10,
    roundDurationSec: 300,
    maxPlayers: 4,
    wsUrl,
  });
  console.log('# hostLobby      issued');

  try {
    await page.waitForFunction(() => window.__multiplayerRuntime?.mpClient?.connected === true, null, { timeout: 30000 });
    console.log('# connected      yes');
  } catch {
    // Not fatal: a solo session may never set mpClient.connected. The census is
    // still valid as long as a scene exists, and the reason is printed below.
    console.log('# connected      no (solo sessions do not report mpClient.connected)');
  }

  await page.waitForTimeout(settleMs);

  if (horde && typeof (await page.evaluate(() => typeof window.__debugStartHorde)) === 'string') {
    await page.evaluate(() => window.__debugStartHorde());
    console.log('# horde          spawned');
    await page.waitForTimeout(Math.max(4000, Math.floor(settleMs / 2)));
  }

  // The session connecting is not the world being in the scene. Polling until
  // the graph has real content is the whole difference between a measurement and
  // a number about an empty world — the fly-through script learned that one.
  const deadline = Date.now() + Math.max(settleMs, 30000);
  let census = await page.evaluate(CENSUS);
  let polls = 0;
  while (census.available && census.objects < 20 && Date.now() < deadline) {
    await page.waitForTimeout(2000);
    polls += 1;
    census = await page.evaluate(CENSUS);
    if (census.available) {
      console.log(`#   waiting for the world: ${census.objects} objects, ${census.visibleTriangles} tris`);
    }
  }
  console.log(`# world          ${census.available ? `${census.objects} objects after ${polls} poll(s)` : 'unavailable'}`);

  console.log('# state          ', JSON.stringify(await page.evaluate(STATE)));

  if (!census.available) {
    console.error(`# census unavailable: ${census.reason}`);
    process.exitCode = 1;
  } else {
    console.log(`# LOADED tris    ${census.visibleTriangles} visible / ${census.totalTriangles} total in ${census.objects} objects`);
    console.log(`# shadow tris    ${census.shadowTriangles}`);
    console.log(`# unculled       ${census.unculledCount} objects submitted whole every frame`);
    console.table(census.top);
    const total = census.visibleTriangles || 1;
    console.log('# share of frame:');
    for (const entry of census.top) {
      const share = (entry.tris / total) * 100;
      if (share < 1) continue;
      console.log(`#   ${share.toFixed(1).padStart(5)}%  ${entry.name}  ${entry.tris} tris = ${entry.perInstance} × ${entry.instances}`);
    }
  }
} finally {
  await browser.close();
}