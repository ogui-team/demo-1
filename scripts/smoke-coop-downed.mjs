// Golden-path co-op smoke (G4-T2): two hub sessions, B melees A down,
// A shows the DOWNED overlay + beacon, B holds E and A stands back up.
// Browser-level counterpart to test/server/CoopDownedRevive.test.ts
// (which proves the same loop deterministically over raw sockets).
// Usage: npm run smoke:coop-downed
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const contracts = createRequire(import.meta.url)('../packages/shared-contracts/dist/index.js');
mkdirSync('tmp/coop-shots', { recursive: true });
const failures = [];
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(label);
};
const wrapAngle = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };

async function enterHub(browser, name) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log(`[${name} pageerror]`, String(e).slice(0, 140)));
  await page.addInitScript((playerName) => {
    try {
      window.localStorage.setItem('aurelia.frontier.characterProfile.v2', JSON.stringify({
        version: 2, name: playerName, archetypeId: 'vanguard',
        allocation: { strength: 20, dexterity: 10, vitality: 22, energy: 8 },
        hardcore: false, jobId: 'neutral', gender: 'neutral', createdAtMs: 1, sessionId: 'coop-' + playerName,
      }));
    } catch { /* ignore */ }
  }, name);
  await page.goto('http://localhost:3000/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (window.__Engine?.getGameLoopStats?.()?.frameIndex ?? 0) > 5, null, { timeout: 90000 }).catch(() => {});
  await page.getByText('AURELIA HUB', { exact: true }).first().click();
  await page.getByText('ENTER AURELIA HUB', { exact: true }).first().click();
  await page.waitForFunction(() => window.lifecycleOrchestrator?.getPhase?.() === 'PLAY_ACTIVE', null, { timeout: 180000 }).catch(() => {});
  await page.waitForTimeout(2500);
  return { context, page };
}

async function readState(page) {
  return page.evaluate(() => {
    const Engine = window.__Engine;
    const camera = Engine?.getEngineCamera?.();
    const entities = Engine?.getEntityManager?.()?.getEntities?.() ?? [];
    let local = null;
    const remotes = [];
    for (const e of entities) {
      const p = e.getPosition?.();
      if (!p) continue;
      if (e.hasComponent?.('localPlayer')) local = { x: p.x, y: p.y, z: p.z };
      else {
        const rep = e.getComponent?.('replicated')?.data;
        if (rep) remotes.push({ x: p.x, y: p.y, z: p.z, dead: rep.dead ?? null, name: rep.name ?? null });
      }
    }
    const bodyText = document.body?.innerText ?? '';
    const healthMatch = bodyText.match(/HEALTH\s+(\d+)\s*\/\s*(\d+)/);
    return {
      yaw: camera?.rotation?.y ?? null,
      local,
      remotes,
      downedOverlay: bodyText.includes('DOWNED') && bodyText.includes('Hold to Respawn'),
      health: healthMatch ? { cur: Number(healthMatch[1]), max: Number(healthMatch[2]) } : null,
      movementLocked: Engine?.getPlayController?.()?.isMovementInputLocked?.() ?? null,
    };
  });
}

// Drag-look steering (no pointer lock needed): mouse-down + move rotates.
const dragState = new WeakMap();
async function dragArm(page) {
  let st = dragState.get(page);
  if (!st) { st = { x: 640, dragging: false }; dragState.set(page, st); }
  if (!st.dragging) {
    await page.mouse.move(st.x, 360);
    await page.mouse.down();
    await page.mouse.move(st.x + 2, 360, { steps: 2 }); // first move arms dragLookActive
    st.dragging = true;
  }
  return st;
}
async function dragRelease(page) {
  const st = dragState.get(page);
  if (st?.dragging) { await page.mouse.up().catch(() => {}); st.dragging = false; }
}
async function dragTurnBy(page, radTurn) {
  const st = await dragArm(page);
  // px per rad calibrated on first use (stored on st).
  if (!st.radPerPx) {
    const before = (await readState(page)).yaw;
    await page.mouse.move(st.x + 120, 360, { steps: 6 });
    st.x += 120;
    await page.waitForTimeout(200);
    const after = (await readState(page)).yaw;
    const dyaw = wrapAngle(after - before);
    st.radPerPx = Math.abs(dyaw) / 120 || 0.002;
    st.sign = dyaw >= 0 ? 1 : -1;
    console.log(`[drag-calib] dyaw=${dyaw.toFixed(3)} radPerPx=${st.radPerPx.toFixed(5)} sign=${st.sign}`);
    // The calibration move itself turned us; caller re-reads yaw next loop.
    return;
  }
  let px = (radTurn * st.sign) / st.radPerPx;
  // Keep the virtual cursor inside the viewport: recentre by releasing and
  // re-arming when a correction would push it out of [150, 1130].
  if (st.x + px < 150 || st.x + px > 1130) {
    await dragRelease(page);
    st.x = 640;
    await dragArm(page);
  }
  await page.mouse.move(st.x + px, 360, { steps: 4 });
  st.x += px;
}

async function steerTo(page, target, { stopDist = 2, timeoutMs = 120_000, label = 'steer' } = {}) {
  await page.bringToFront().catch(() => {});
  await page.keyboard.down('w');
  const deadline = Date.now() + timeoutMs;
  let lastPos = null;
  let stuckChecks = 0;
  try {
    while (Date.now() < deadline) {
      const st = await readState(page);
      if (!st.local) break;
      const dx = target.x - st.local.x;
      const dz = target.z - st.local.z;
      const dist = Math.hypot(dx, dz);
      if (dist <= stopDist) return true;
      const desiredYaw = Math.atan2(-dx, -dz);
      const err = wrapAngle(desiredYaw - st.yaw);
      if (Math.abs(err) > 0.05) await dragTurnBy(page, err);
      if (lastPos && Math.hypot(st.local.x - lastPos.x, st.local.z - lastPos.z) < 0.15) {
        stuckChecks += 1;
        if (stuckChecks >= 8) {
          // Back off, then turn hard — turning in place against a wall the
          // capsule is wedged on does not free it; reversing out does.
          await page.keyboard.up('w').catch(() => {});
          await page.keyboard.down('s');
          await page.waitForTimeout(700);
          await page.keyboard.up('s').catch(() => {});
          await dragTurnBy(page, 1.1);
          await page.keyboard.down('w');
          stuckChecks = 0;
          console.log(`[${label}] watchdog escape at ${st.local.x.toFixed(1)},${st.local.z.toFixed(1)} dist=${dist.toFixed(1)}`);
        }
      } else stuckChecks = 0;
      if (!steerTo._lastLog || Date.now() - steerTo._lastLog > 5000) {
        steerTo._lastLog = Date.now();
        console.log(`[steer ${label}] pos=${st.local.x.toFixed(1)},${st.local.z.toFixed(1)} yaw=${st.yaw?.toFixed(2)} dist=${dist.toFixed(1)}`);
      }
      lastPos = st.local;
      await page.waitForTimeout(300);
    }
    const st = await readState(page);
    return st.local ? Math.hypot(target.x - st.local.x, target.z - st.local.z) <= stopDist * 1.8 : false;
  } finally {
    await page.keyboard.up('w').catch(() => {});
    await dragRelease(page);
  }
}

async function faceToward(page, target) {
  for (let i = 0; i < 10; i++) {
    const st = await readState(page);
    if (!st.local) return;
    const dx = target.x - st.local.x;
    const dz = target.z - st.local.z;
    const desiredYaw = Math.atan2(-dx, -dz);
    const err = wrapAngle(desiredYaw - st.yaw);
    if (Math.abs(err) <= 0.06) return;
    await dragTurnBy(page, err);
    await page.waitForTimeout(180);
  }
}

const browser = await chromium.launch({ headless: false, args: ['--use-angle=d3d11'] });
try {
  console.log('[coop] entering hub x2...');
  const a = await enterHub(browser, 'Tester A');
  const b = await enterHub(browser, 'Tester B');
  const a0 = await readState(a.page);
  const b0 = await readState(b.page);
  check('both players in hub', Boolean(a0.local && b0.local), `A=${JSON.stringify(a0.local)} B=${JSON.stringify(b0.local)}`);

  // B closes to melee range of A, faces A, and beats A down with the macuahuitl.
  console.log('[coop] B closing on A...');
  let bNear = false;
  const followDeadline = Date.now() + 180_000;
  while (Date.now() < followDeadline && !bNear) {
    const aNow = await readState(a.page);
    if (!aNow.local) break;
    bNear = await steerTo(b.page, aNow.local, { stopDist: 1.8, timeoutMs: 25_000, label: 'B->A' });
  }
  check('B in melee range of A', bNear);

  console.log('[coop] B attacking A until downed...');
  const downDeadline = Date.now() + 240_000;
  let downed = false;
  while (Date.now() < downDeadline && !downed) {
    const aNow = await readState(a.page);
    // Re-approach if A was knocked back / B drifted.
    const bNow = await readState(b.page);
    if (aNow.local && bNow.local) {
      const d = Math.hypot(bNow.local.x - aNow.local.x, bNow.local.z - aNow.local.z);
      if (d > 2.6) await steerTo(b.page, aNow.local, { stopDist: 1.8, timeoutMs: 12_000, label: 'B re-approach' });
      await faceToward(b.page, aNow.local);
    }
    await b.page.mouse.down();
    await b.page.waitForTimeout(650);
    await b.page.mouse.up();
    downed = aNow.downedOverlay;
  }
  check('A is DOWNED (overlay showing)', downed);
  await a.page.screenshot({ path: 'tmp/coop-shots/02-a-downed.png' });
  await b.page.screenshot({ path: 'tmp/coop-shots/03-b-sees-beacon.png' });

  // B re-approaches to a clean 2m (melee knockback may have pushed A out
  // of prompt range), faces A, then holds E with distance corrections.
  {
    const aNow = await readState(a.page);
    if (aNow.local) await steerTo(b.page, aNow.local, { stopDist: 2.0, timeoutMs: 20_000, label: 'B pre-revive' });
  }
  await faceToward(b.page, (await readState(a.page)).local ?? { x: 0, y: 0, z: 0 });
  const promptVisible = await b.page.evaluate(() => (document.body?.innerText ?? '').includes('Hold to Revive'));
  console.log('[coop] B sees revive prompt:', promptVisible);
  console.log('[coop] B holding E to revive...');
  await b.page.keyboard.down('e');
  const reviveDeadline = Date.now() + 40_000;
  let revived = false;
  let lastLog = 0;
  while (Date.now() < reviveDeadline) {
    const stA = await readState(a.page);
    if (!stA.downedOverlay && stA.health && stA.health.cur > 0) { revived = true; break; }
    const stB = await readState(b.page);
    if (Date.now() - lastLog > 3000) {
      lastLog = Date.now();
      const d = stA.local && stB.local ? Math.hypot(stB.local.x - stA.local.x, stB.local.z - stA.local.z) : -1;
      const bText = await b.page.evaluate(() => (document.body?.innerText ?? '').includes('Hold to Revive'));
      console.log(`[coop] revive tick: dist=${d.toFixed(2)} prompt=${bText} aHealth=${stA.health?.cur}`);
    }
    await b.page.waitForTimeout(400);
  }
  await b.page.keyboard.up('e').catch(() => {});
  check('B revived A (overlay cleared, HP restored)', revived);
  await a.page.screenshot({ path: 'tmp/coop-shots/04-a-revived.png' });

} catch (error) {
  console.error('[coop] fatal:', error);
  failures.push('fatal');
} finally {
  await browser.close().catch(() => {});
  console.log(failures.length === 0 ? '\nCOOP DOWNED/REVIVE: PASS' : '\nCOOP DOWNED/REVIVE: FAIL (' + failures.join('; ') + ')');
  process.exit(failures.length === 0 ? 0 : 1);
}
