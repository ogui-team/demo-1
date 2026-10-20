// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

/**
 * THE CROSSHAIR HAS EXACTLY ONE WRITER.
 *
 * WHAT HAPPENED
 * -------------
 * Two layers both wrote `display` on the same DOM node, and the symptom arrived
 * twice, from two different bugs:
 *
 *   1. `HUDSystem._applyMode` decided the reticle's fate by reading
 *      `crosshairEl.style.display` back and treating `'none'` as "an external
 *      caller hid this". It was the only writer it knew about (the
 *      `setCrosshairVisible` its comment named had been lost in the UI refactor),
 *      and the default `playerMode` is `'hidden'` whenever a state manager
 *      exists — so `_buildDOM` wrote `'none'` on every boot. The latch closed
 *      before gameplay started and the crosshair never came back. That half is
 *      fixed in `HUDSystem`, in `crosshairSuppressedExternally`.
 *
 *   2. The latch existed at all because of the SECOND writer, and this file is
 *      about that one. `HitFeedback.setCrosshairVisible` reached into the HUD's
 *      DOM by id and wrote `display` on the node the HUD owns.
 *
 *      `HitFeedback` is constructed LAZILY, on the first connected shot, and
 *      `RuntimeOverlayCoordinator` seeded its visibility field with `false`.
 *      So the construction path itself hid the HUD's crosshair: fire at
 *      something, land the shot, lose your aim point. No error, no log — the
 *      reticle simply stopped existing for the rest of the session.
 *
 * WHY A SOURCE TEST AND NOT A BEHAVIOUR TEST
 * -----------------------------------------
 * Bug 2 is invisible to a HUDSystem behaviour test: by the time it fires the HUD
 * is behaving exactly as instructed, because something outside it reached in and
 * gave an order. The ownership rule only exists in the code that must not break
 * it, so the contract is asserted against that code.
 *
 * WHY COMMENTS ARE STRIPPED FIRST
 * -------------------------------
 * Both files document the reach-through in prose, naming the id they must not
 * touch. Asserting on raw text therefore fails against the very comments that
 * explain the fix — a test that punishes documentation gets the documentation
 * deleted. Only CODE is asserted on here. The companion behaviour tests live in
 * `test/gameplay/HUDSystem.test.ts`.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

/**
 * Strips block and line comments so an assertion is about CODE.
 *
 * Strings are left alone deliberately: none of these files puts the HUD's element
 * id in a string literal, and if one ever did, that literal would be a reach-
 * through too and should fail the test.
 */
const codeOf = (relative: string): string =>
  read(relative)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[^\n\S]*\/\/[^\n]*$/gm, '');

// Three levels, not two: this file sits at `test/client/runtime/`, so `../..`
// resolves to `test/` and every path below silently became
// `test/client/src/...`. The existing source-reading test at `test/gameplay/`
// gets away with two because it is one level shallower — which is exactly why
// the depth has to be counted for THIS file rather than copied from that one.
const HIT_FEEDBACK = '../../../client/src/4-runtime/ui/HitFeedback.ts';
const OVERLAY_COORDINATOR =
  '../../../client/src/4-runtime/runtime/coordinators/RuntimeOverlayCoordinator.ts';

describe('The crosshair element has exactly one writer', () => {
  it('HitFeedback never reaches into the HUD crosshair', () => {
    const code = codeOf(HIT_FEEDBACK);

    // The reach-through itself: reaching another owner's DOM by id is what let a
    // lazily-constructed hit-feedback layer hide the HUD's reticle.
    expect(code).not.toContain('_hud_crosshair');

    // And the query shapes, so the ban survives the id being spelled into a
    // variable or a selector being assembled from pieces.
    expect(code).not.toMatch(/getElementById\(\s*['"`]_hud_/);
    expect(code).not.toMatch(/querySelector\([^)]*crosshair/i);
  });

  it('the overlay coordinator does not seed a crosshair visibility flag', () => {
    const source = read(OVERLAY_COORDINATOR);

    // `hitFeedbackCrosshairVisible` existed to be re-applied to a freshly
    // constructed HitFeedback. Initialised to `false`, it is what made the first
    // hit marker hide the reticle. With the reach-through gone there is nothing
    // left for it to carry.
    expect(source).not.toContain('hitFeedbackCrosshairVisible');
  });

  it('the bridge routes a crosshair decision to the HUD API', () => {
    const code = codeOf(OVERLAY_COORDINATOR);

    // Without this, a caller that genuinely wants the reticle hidden would
    // silently do nothing — the other failure mode of deleting the reach-through.
    expect(code).toMatch(
      /setCrosshairVisible:\s*\(visible:\s*boolean\)[\s\S]{0,400}gameHUD\.setCrosshairVisible\(visible\)/,
    );
  });

  it('does not re-apply a crosshair flag when HitFeedback is constructed', () => {
    const code = codeOf(OVERLAY_COORDINATOR);
    // The BODY of the lazy factory, not the first call site — the bridge's own
    // `setCrosshairVisible` entry is legitimate and sits after the first call.
    const start = code.indexOf('private ensureHitFeedback()');
    expect(start).toBeGreaterThan(-1);
    const nextMethod = code.indexOf('private ', start + 1);
    const body = code.slice(start, nextMethod === -1 ? undefined : nextMethod);

    // This is the path that actually fired: it is what made landing a shot hide
    // the reticle. It must carry no crosshair instruction at all.
    expect(body).not.toContain('setCrosshairVisible');
    // Sanity: the body was actually located, so an empty slice cannot pass this.
    expect(body).toContain('new HitFeedback');
  });
});