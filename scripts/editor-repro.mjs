/**
 * scripts/editor-repro.mjs — E5-T2 live golden-path repro (the sprint's
 * `.editor-repro.mjs`, tracked here under scripts/ with the other harnesses).
 *
 * Boots the real client (freeplay autostart), then loops 10x:
 *   P (editor) -> snapshot authored transforms -> P (play) -> move 0.5s ->
 *   P (editor) -> snapshot again.
 * Pass criteria per cycle:
 *   - editor entity transforms identical to the first editor snapshot;
 *   - zero runtime player entities leak into the editor;
 *   - zero fatal page errors.
 *
 * Usage: node scripts/editor-repro.mjs [--url http://localhost:3000/?autostart=freeplay] [--cycles 10]
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';

const args = process.argv.slice(2);
const urlIndex = args.indexOf('--url');
const cyclesIndex = args.indexOf('--cycles');
const URL_TARGET = urlIndex >= 0 ? args[urlIndex + 1] : 'http://localhost:3000/?autostart=freeplay';
const CYCLES = cyclesIndex >= 0 ? Number(args[cyclesIndex + 1]) : 10;

const SNAPSHOT_PROBE = () => {
  const Engine = window.__Engine ?? null;
  const safe = (fn) => {
    try { return fn(); } catch { return null; }
  };
  const entities = safe(() => Engine?.getEntityManager?.()?.getEntities?.() ?? []) ?? [];
  const authored = {};
  let leakedPlayers = 0;
  for (const entity of entities) {
    const isPlayer = /player/i.test(entity.type ?? '')
      || Boolean(entity.getComponent?.('localPlayer'))
      || Boolean(entity.getComponent?.('remotePlayer'));
    if (isPlayer) leakedPlayers += 1;
    const pos = safe(() => entity.getPosition?.()) ?? entity.transform?.position ?? null;
    if (pos) authored[entity.id] = [pos.x, pos.y, pos.z].map((v) => Math.round(v * 1000) / 1000);
  }
  return {
    runtimeMode: safe(() => Engine?.getEngineController?.()?.getRuntimeMode?.() ?? null),
    appState: safe(() => Engine?.getEngineController?.()?.state ?? null),
    entityCount: entities.length,
    leakedPlayers,
    authored,
    geometries: safe(() => Engine?.getRenderer?.()?.info?.memory?.geometries ?? null),
  };
};

const ENVIRONMENTAL = [
  /user gesture is required to request Pointer Lock/i,
  /favicon/i,
  /AUTOMATION DETECTED/i,
];

async function main() {
  const browser = await chromium.launch({
    args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const pageErrors = [];
  page.on('pageerror', (error) => {
    if (!ENVIRONMENTAL.some((p) => p.test(String(error)))) pageErrors.push(String(error));
  });

  const report = { url: URL_TARGET, cycles: [], pageErrors };
  try {
    await page.goto(URL_TARGET, { waitUntil: 'load', timeout: 120000 });
    await page.waitForTimeout(10000);

    let baseline = null;
    for (let cycle = 1; cycle <= CYCLES; cycle += 1) {
      // -> editor
      await page.keyboard.press('p');
      await page.waitForTimeout(2500);
      const editorSnap = await page.evaluate(SNAPSHOT_PROBE);

      // -> play, move briefly
      await page.keyboard.press('p');
      await page.waitForTimeout(2000);
      await page.keyboard.down('w');
      await page.waitForTimeout(500);
      await page.keyboard.up('w');

      // -> editor again
      await page.keyboard.press('p');
      await page.waitForTimeout(2500);
      const backSnap = await page.evaluate(SNAPSHOT_PROBE);

      if (!baseline) baseline = editorSnap.authored;
      const identical = JSON.stringify(backSnap.authored) === JSON.stringify(baseline)
        && JSON.stringify(editorSnap.authored) === JSON.stringify(baseline);
      report.cycles.push({
        cycle,
        editorMode: editorSnap.runtimeMode,
        backMode: backSnap.runtimeMode,
        entityCount: backSnap.entityCount,
        leakedPlayers: backSnap.leakedPlayers,
        geometries: backSnap.geometries,
        transformsIdentical: identical,
      });
      console.log(
        `cycle ${cycle}: mode=${backSnap.runtimeMode} entities=${backSnap.entityCount} `
        + `leakedPlayers=${backSnap.leakedPlayers} identical=${identical} geometries=${backSnap.geometries}`,
      );
    }
  } finally {
    report.pageErrors = pageErrors;
    mkdirSync('tmp', { recursive: true });
    writeFileSync('tmp/editor-repro.json', JSON.stringify(report, null, 2));
    await browser.close();
  }

  const failed = report.cycles.filter(
    (c) => !c.transformsIdentical || c.leakedPlayers > 0 || c.backMode !== 'editor',
  );
  console.log(`\n${CYCLES} cycles, failed=${failed.length}, fatalPageErrors=${pageErrors.length}`);
  if (pageErrors.length > 0) console.log('page errors:', pageErrors.slice(0, 5));
  process.exit(failed.length === 0 && pageErrors.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error('editor-repro crashed:', error);
  process.exit(2);
});
