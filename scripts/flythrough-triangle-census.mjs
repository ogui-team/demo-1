#!/usr/bin/env node
/**
 * Fly-through triangle census — WHO pays for the frame, in triangles.
 *
 * WHY A SCRIPT AND NOT A CLAIM
 * -----------------------------
 * The overlay prints one number: "tris 1.26M (all passes)". A total cannot
 * settle what to work on next, because 1.26M is equally consistent with a
 * hundred streamed terrain sectors and with one enormous unsplit mesh — and
 * those have opposite fixes (cull it, or shrink it). This prints the per-object
 * breakdown behind the total.
 *
 * It reuses the access path `scripts/browser-harness.mjs` already proved: load
 * `?fly=<km>`, wait for the probe, press F9. Nothing here is allowed to mutate
 * the demo beyond starting the fly-through, because a measurement that can
 * change what it measures will eventually be used to make a number look good.
 *
 * The census itself lives in `client/src/2-systems/render/SceneTriangleCensus.ts`
 * and is reached through `window.__flythroughProbe.census()`. This file only
 * drives the browser and prints.
 *
 * USAGE
 *   node scripts/flythrough-triangle-census.mjs                 # 24 km showcase
 *   node scripts/flythrough-triangle-census.mjs 8               # 8 km field
 *   node scripts/flythrough-triangle-census.mjs 24 --settle=40000
 *   node scripts/flythrough-triangle-census.mjs 24 --stage=streamed
 *
 * NOTES ON READING IT
 *   - `tris` is LOADED triangles (whole mesh). The overlay's number is DRAWN
 *     triangles (after frustum culling). Loaded ≫ drawn means the cost is
 *     submission, not shading — a different fix again.
 *   - `perInstance × instances` is the line that shows whether instancing is
 *     earning its keep or just moving the multiplication.
 *   - `unculled: true` means the object opts out of frustum culling and is
 *     submitted whole every frame. For an InstancedMesh that is often
 *     deliberate (one bounding sphere spanning the world cannot be culled
 *     usefully) and the real fix is spatial partitioning, not flipping a flag.
 */

import { chromium } from 'playwright';
import process from 'node:process';

const args = process.argv.slice(2);
const fieldKm = args.find((a) => /^\d+(\.\d+)?$/.test(a)) ?? '24';
const settleMs = Number((args.find((a) => a.startsWith('--settle=')) ?? '--settle=20000').split('=')[1]);
const stage = (args.find((a) => a.startsWith('--stage=')) ?? '--stage=showcase').split('=')[1];
const target = process.env.KILO_CLIENT_URL ?? 'http://localhost:3000';
/** showcase → streamed → world, cycled with W. */
const stagePresses = stage === 'streamed' ? 1 : stage === 'world' ? 2 : 0;

const READ = `(() => { const r = window.__flythroughProbe.read(); return {
  stage: r.stage, shot: r.shotIndex + '/' + r.shotCount, fps: r.observedFps,
  cpuMs: r.cpuMs, drawCalls: r.drawCalls, triangles: r.triangles,
  gpuSupported: r.gpuSupported, gpuReason: r.gpuReason, verdict: r.verdict,
  terrainNote: r.terrainTriangleNote } })()`;

const CENSUS = `(() => { const c = window.__flythroughProbe.census();
  if (!c.available) return { available: false, reason: c.reason };
  const s = c.census;
  return { available: true, objects: s.objects, visibleTriangles: s.visibleTriangles,
    shadowTriangles: s.shadowTriangles, totalTriangles: s.totalTriangles,
    unculledCount: s.unculledCount, byType: s.byType,
    top: s.top.map(e => ({ name: e.name, type: e.type, tris: e.triangles,
      perInstance: e.trisPerInstance, instances: e.instances, shadow: e.castShadow,
      unculled: !e.frustumCulled })) } })()`;

const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (err) => console.error('[pageerror]', String(err).slice(0, 200)));

try {
  const url = `${target}?fly=${encodeURIComponent(fieldKm)}`;
  console.log(`# url            ${url}`);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });

  await page.waitForFunction(() => window.__flythroughProbe !== undefined, null, { timeout: 60000 });
  // A context-less page swallows the first keypress.
  await page.mouse.move(640, 360);
  await page.waitForTimeout(500);
  await page.keyboard.press('F9');
  await page.waitForFunction(() => window.__flythroughProbe?.isActive?.() === true, null, { timeout: 30000 });

  for (let i = 0; i < stagePresses; i += 1) {
    await page.keyboard.press('w');
    await page.waitForTimeout(1500);
  }

  // Let the landscape stream in. A census of an empty world is a lie.
  await page.waitForTimeout(settleMs);

  // A hot rebuild from a concurrent agent can reload the page mid-run, which
  // unpublishes the probe. Re-establish instead of reporting a reload as a
  // failure.
  if (!(await page.evaluate(() => !!window.__flythroughProbe).catch(() => false))) {
    console.error('# probe vanished mid-run (page reload) — re-establishing');
    await page.waitForFunction(() => window.__flythroughProbe !== undefined, null, { timeout: 60000 });
    await page.mouse.move(640, 360);
    await page.keyboard.press('F9');
    await page.waitForTimeout(settleMs);
  }

  const read = await page.evaluate(READ);
  const census = await page.evaluate(CENSUS);

  console.log(`# stage          ${read.stage}`);
  console.log(`# fps            ${read.fps} (cpu ${read.cpuMs?.toFixed?.(2)} ms)`);
  console.log(`# gpu            ${read.gpuSupported ? `${read.gpuMs ?? 'n/a'}` : `unavailable — ${read.gpuReason}`}`);
  console.log(`# verdict        ${read.verdict}`);
  console.log(`# terrain note   ${read.terrainNote}`);
  console.log(`# DRAWN tris     ${read.triangles} in ${read.drawCalls} draw calls  (after culling)`);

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
