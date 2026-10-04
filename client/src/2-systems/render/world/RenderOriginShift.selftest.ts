// File: client/src/2-systems/render/world/RenderOriginShift.selftest.ts
// Milestone 1 — the floating origin's own regression test.
//
// WHY THIS FILE IS THE MOST IMPORTANT THING BUILT TONIGHT
// -------------------------------------------------------
// The floating origin has been complete and type-checked since 2026-09-28 and
// has never been observed running. Every symptom it could cause — geometry
// disintegrating at distance, the camera drifting, gameplay reading a shifted
// position — is silent, and `npm test` does not reach it.
//
// It is also the one component where a bug is catastrophic rather than ugly.
// `beginRenderFrame` MUTATES the camera's position. If `endRenderFrame` fails
// to restore it, the camera is left at `world - origin` and every gameplay
// system that reads the camera is now reading render space as if it were world
// space. Nothing crashes. Everything is subtly wrong forever after.
//
// The test below exists to make that failure loud. `begin`/`end` exact restore
// is the FIRST case, not an afterthought.
//
// WHY A CONSOLE HOOK AND NOT A SPEC
// ---------------------------------
// The project's `npm test` does not run browser-layer specs. A spec nobody can
// execute is worse than no spec, because it looks like coverage. This is
// exported as a plain function and reachable from the console, so it can be
// turned into a real spec in ten minutes by whoever wires the runner.
//
// Returns a result object and NEVER throws: a failing assertion must not take
// the page down during a smoke test.

import { RenderOriginShift, type RenderSpaceTarget } from './RenderOriginShift';
import { SECTOR_SIZE_METRES } from '@engine/1-kernel/core/world/precision/SectorCoordinate';

export interface OriginSelfTestCase {
  readonly name: string;
  readonly passed: boolean;
  readonly detail: string;
}

export interface OriginSelfTestResult {
  readonly passed: boolean;
  readonly cases: OriginSelfTestCase[];
  readonly summary: string;
}

function check(name: string, condition: boolean, detail = ''): OriginSelfTestCase {
  return { name, passed: condition, detail };
}

/**
 * Minimal camera stand-in. `updateMatrixWorld` is recorded rather than ignored
 * so a test can assert the rebase actually refreshed the world matrix — three.js
 * caches it, and a shifted camera with a stale matrix renders from the OLD
 * position, which looks exactly like "the rebase did nothing".
 */
function makeCamera(x: number, y: number, z: number): RenderSpaceTarget & { updates: number } {
  return {
    position: { x, y, z },
    updates: 0,
    updateMatrixWorld(): void {
      this.updates += 1;
    },
  };
}

export function formatOriginSelfTest(result: OriginSelfTestResult): string {
  const failed = result.cases.filter((entry) => !entry.passed);
  if (failed.length === 0) return `OK ${result.summary}`;
  const lines = failed.map((entry) => `  FAIL ${entry.name} — ${entry.detail}`);
  return `FAILED ${result.summary}\n${lines.join('\n')}`;
}

export function runRenderOriginShiftSelfTest(): OriginSelfTestResult {
  const cases: OriginSelfTestCase[] = [];

  /* ── 1. THE case: begin/end must restore the camera exactly ──────────── */

  {
    const shift = new RenderOriginShift({ initialX: 0, initialY: 0, initialZ: 0, hysteresisMetres: 0 });
    const camera = makeCamera(1234.5, 67.25, -890.125);
    const before = { x: camera.position.x, y: camera.position.y, z: camera.position.z };
    shift.beginRenderFrame(camera);
    const insideWindow = {
      x: camera.position.x,
      y: camera.position.y,
      z: camera.position.z,
    };
    shift.endRenderFrame(camera);
    cases.push(
      check(
        'origin: identity origin leaves the camera untouched inside the window',
        insideWindow.x === before.x && insideWindow.y === before.y && insideWindow.z === before.z,
        'with no rebase the shift must be a true no-op, or the default build changes behaviour',
      ),
    );
    cases.push(
      check(
        'origin: camera is restored EXACTLY after end (identity)',
        camera.position.x === before.x &&
          camera.position.y === before.y &&
          camera.position.z === before.z,
        `got (${String(camera.position.x)}, ${String(camera.position.y)}, ${String(camera.position.z)})`,
      ),
    );
  }

  {
    // The real case: a non-identity origin, which is what happens after a
    // rebase. This is the one that would corrupt the camera for the rest of
    // the session if the restore were wrong.
    const shift = new RenderOriginShift({
      initialX: 500000,
      initialY: 12.5,
      initialZ: -500000,
      hysteresisMetres: 0,
    });
    const camera = makeCamera(500123.5, 40.75, -499877.25);
    const before = { x: camera.position.x, y: camera.position.y, z: camera.position.z };
    shift.beginRenderFrame(camera);
    const shiftedOk =
      camera.position.x === before.x - 500000 &&
      camera.position.z === before.z + 500000 &&
      camera.position.y === before.y - 12.5;
    cases.push(
      check(
        'origin: begin subtracts the origin from the camera',
        shiftedOk,
        `expected (${String(before.x - 500000)}, …) got (${String(camera.position.x)}, ${String(camera.position.y)}, ${String(camera.position.z)})`,
      ),
    );
    cases.push(
      check('origin: begin refreshes the world matrix', camera.updates >= 1, `updates=${String(camera.updates)}`),
    );
    shift.endRenderFrame(camera);
    cases.push(
      check(
        'origin: camera is restored EXACTLY after end (rebased)',
        camera.position.x === before.x &&
          camera.position.y === before.y &&
          camera.position.z === before.z,
        `got (${String(camera.position.x)}, ${String(camera.position.y)}, ${String(camera.position.z)}) wanted (${String(before.x)}, ${String(before.y)}, ${String(before.z)})`,
      ),
    );
    cases.push(
      check(
        'origin: end refreshes the world matrix too',
        camera.updates >= 2,
        `a restored position with a stale matrix renders from the shifted one`,
      ),
    );
    cases.push(check('origin: the window closes', shift.isRenderFrameOpen === false, ''));
  }

  /* ── 2. the reentrancy guard ──────────────────────────────────────────── */

  {
    const shift = new RenderOriginShift({ initialX: 0, initialY: 0, initialZ: 0, hysteresisMetres: 0 });
    const camera = makeCamera(1, 2, 3);
    shift.beginRenderFrame(camera);
    let threw = false;
    try {
      shift.beginRenderFrame(camera);
    } catch {
      threw = true;
    }
    cases.push(
      check(
        'origin: a second begin without end throws',
        threw,
        'silent re-entry would double-subtract the camera and then restore only once',
      ),
    );
    shift.endRenderFrame(camera);
    cases.push(check('origin: camera recovered after the guard fired', camera.position.x === 1, ''));
  }

  /* ── 3. the hysteresis band ──────────────────────────────────────────── */

  {
    const shift = new RenderOriginShift({ initialX: 0, initialY: 0, initialZ: 0, hysteresisMetres: 256 });
    cases.push(check('origin: band is readable', shift.bandMetres === 256, String(shift.bandMetres)));

    // Inside the band: no rebase. The player walking 200 m must NOT move the
    // origin, or the origin would be rewritten every few frames.
    let camera = makeCamera(0, 0, 0);
    shift.beginRenderFrame(camera);
    shift.endRenderFrame(camera);
    camera = makeCamera(200, 0, 0);
    shift.beginRenderFrame(camera);
    shift.endRenderFrame(camera);
    cases.push(
      check('origin: inside the band does NOT rebase', shift.getOriginX() === 0, `origin moved to ${String(shift.getOriginX())}`),
    );
    cases.push(check('origin: no rebase counted yet', shift.rebaseCount === 0, String(shift.rebaseCount)));

    // Outside the band: rebase, and the camera must still be restored.
    // `before` is captured from the camera that is about to be shifted — NOT
    // from the previous one. Capturing the 200 m camera's position here and
    // then comparing it against the 300 m camera would assert `300 === 200` and
    // report a perfectly working rebase as broken.
    camera = makeCamera(300, 0, 0);
    const before = { x: camera.position.x, y: camera.position.y, z: camera.position.z };
    shift.beginRenderFrame(camera);
    const insideRebased = camera.position.x;
    shift.endRenderFrame(camera);
    cases.push(
      check('origin: outside the band rebases onto the camera', shift.getOriginX() === 300, `origin is ${String(shift.getOriginX())}`),
    );
    cases.push(check('origin: rebase counted', shift.rebaseCount === 1, String(shift.rebaseCount)));
    cases.push(
      check('origin: render-space coordinate is small after a rebase', insideRebased === 0, String(insideRebased)),
    );
    cases.push(
      check(
        'origin: camera still restored after an automatic rebase',
        camera.position.x === before.x && camera.position.y === before.y && camera.position.z === before.z,
        `got ${String(camera.position.x)} wanted ${String(before.x)}`,
      ),
    );

    // 3D, not horizontal: a camera climbing must also trip the band. A
    // horizontal-only test would let a mountain range lift the player out of
    // the band while the XZ offset still read zero.
    const shift3d = new RenderOriginShift({ initialX: 0, initialY: 0, initialZ: 0, hysteresisMetres: 10 });
    const climber = makeCamera(0, 500, 0);
    shift3d.beginRenderFrame(climber);
    shift3d.endRenderFrame(climber);
    cases.push(
      check(
        'origin: the band is 3D — a pure Y climb trips it',
        shift3d.getOriginY() === 500,
        `originY is ${String(shift3d.getOriginY())}`,
      ),
    );
  }

  /* ── 4. translations round trip ───────────────────────────────────────── */

  {
    const shift = new RenderOriginShift({ initialX: 1000, initialY: 50, initialZ: -2000, hysteresisMetres: 0 });
    const world = { x: 1234.5, y: -67.25, z: 890.125 };
    // The scratch forms return a SHARED object — `worldToRenderScratch` and
    // `renderToWorldScratch` both write `this.scratch` and hand back the same
    // reference. Capturing it without copying means the second call overwrites
    // the first result, and every later assertion reads doubly-converted
    // numbers. The scratchpad API is documented as "read the fields before the
    // next call"; this test has to honour that contract, so each read is
    // copied out immediately.
    const scratch = shift.worldToRenderScratch(world.x, world.y, world.z);
    const rendered = { x: scratch.x, y: scratch.y, z: scratch.z };
    cases.push(
      check(
        'translate: world→render subtracts the origin',
        rendered.x === world.x - 1000 && rendered.y === world.y - 50 && rendered.z === world.z + 2000,
        JSON.stringify(rendered),
      ),
    );
    const backScratch = shift.renderToWorldScratch(rendered.x, rendered.y, rendered.z);
    const back = { x: backScratch.x, y: backScratch.y, z: backScratch.z };
    cases.push(
      check(
        'translate: render→world round trips exactly',
        back.x === world.x && back.y === world.y && back.z === world.z,
        `got (${String(back.x)}, ${String(back.y)}, ${String(back.z)})`,
      ),
    );
    // The SoA form must agree with the scratchpad form. They are the same
    // arithmetic written twice; if they ever disagree, one path is wrong.
    const into = new Float64Array(3);
    shift.renderToWorldInto(rendered.x, rendered.y, rendered.z, into, 0);
    cases.push(
      check(
        'translate: the SoA form agrees with the scratchpad form',
        into[0] === world.x && into[1] === world.y && into[2] === world.z,
        `[${String(into[0])}, ${String(into[1])}, ${String(into[2])}]`,
      ),
    );
  }

  /* ── 5. sector reporting and snapshot ─────────────────────────────────── */

  {
    const shift = new RenderOriginShift({
      initialX: SECTOR_SIZE_METRES * 2,
      initialY: 0,
      initialZ: -SECTOR_SIZE_METRES,
      hysteresisMetres: 0,
    });
    const sector = shift.getOriginSector();
    cases.push(
      check(
        'sector: the origin reports its sector',
        sector.sx === 2 && sector.sz === -1,
        `got (${String(sector.sx)}, ${String(sector.sy)}, ${String(sector.sz)})`,
      ),
    );

    const snap = shift.snapshot();
    shift.rebaseTo(0, 0, 0);
    cases.push(check('snapshot: captures the origin', shift.getOriginX() === 0, ''));
    shift.restore(snap);
    cases.push(
      check('snapshot: restores the origin and the revision', shift.getOriginX() === SECTOR_SIZE_METRES * 2, String(shift.getOriginX())),
    );

    const distSq = shift.distanceSquaredFrom(SECTOR_SIZE_METRES * 2 + 3, 0, -SECTOR_SIZE_METRES);
    cases.push(check('diagnostics: distanceSquaredFrom is correct', distSq === 9, String(distSq)));
  }

  /* ── 6. readback guard and disposal ───────────────────────────────────── */

  {
    const shift = new RenderOriginShift({ initialX: 0, initialY: 0, initialZ: 0, hysteresisMetres: 0 });
    let guardThrew = false;
    try {
      shift.assertOutsideRenderFrame('selftest');
    } catch {
      guardThrew = true;
    }
    cases.push(check('guard: passes when no window is open', guardThrew === false, ''));

    const camera = makeCamera(5, 5, 5);
    shift.beginRenderFrame(camera);
    let blocked = false;
    try {
      shift.assertOutsideRenderFrame('selftest');
    } catch {
      blocked = true;
    }
    shift.endRenderFrame(camera);
    cases.push(
      check(
        'guard: BLOCKS a world readback inside the render window',
        blocked,
        'this is what stops gameplay reading a render-space position as world space',
      ),
    );

    shift.dispose();
    cases.push(check('dispose: is idempotent', (shift.dispose(), shift.isDisposed === true), ''));
    let useThrew = false;
    try {
      shift.rebaseTo(1, 1, 1);
    } catch {
      useThrew = true;
    }
    cases.push(check('dispose: refuses use afterwards', useThrew, 'a disposed shifter must not accept work'));
  }

  const failed = cases.filter((entry) => !entry.passed);
  const result: OriginSelfTestResult = {
    passed: failed.length === 0,
    cases,
    summary: `${cases.length - failed.length}/${cases.length} floating origin cases passed`,
  };
  return result;
}
