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
 * DEBUG-001: the bottom dev menu (the F1/F2/F3 hotkey strip) must not exist in
 * a production build.
 *
 * `UICompositionCoordinator`'s constructor rendered the strip unconditionally:
 * `F1 Menu · F2 Control Tower · F3 Debug · P Editor / Play`, pinned to the
 * bottom of the viewport for every player in every build. Those four keys are
 * three developer surfaces and one play-mode toggle — the strip is
 * documentation of the debug toolchain, so it belongs to developers.
 *
 * The gate is `process.env.NODE_ENV !== 'production'`, deliberately NOT a
 * runtime flag: webpack's `mode` replaces that expression textually, so in a
 * production bundle the branch folds to `false` and `renderHotkeyHint()` is
 * dead-code-eliminated. A runtime switch would be the opposite of the point —
 * anything a player can flip is chrome a player will see.
 *
 * These cases construct the real coordinator, so the call site is what is under
 * test and not just the predicate. Mutation-checked: removing the `if` at the
 * `renderHotkeyHint()` call site fails the production case.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { UICompositionCoordinator } from '../../../../client/src/4-runtime/ui/UICompositionCoordinator';

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;

function buildCoordinator(): UICompositionCoordinator {
  // Minimal config: everything the constructor touches before the gated call is
  // `mainMenu.builtInMaps`; the rest is lazy closures that never run here.
  return new UICompositionCoordinator({
    mainMenu: { builtInMaps: [] },
    keyboard: { isInGame: () => false },
  } as unknown as ConstructorParameters<typeof UICompositionCoordinator>[0]);
}

describe('UICompositionCoordinator — the dev hotkey strip is a dev-build surface', () => {
  afterEach(() => {
    process.env.NODE_ENV = ORIGINAL_NODE_ENV;
    document.body.replaceChildren();
  });

  it('renders the strip on a development build', () => {
    process.env.NODE_ENV = 'development';

    const coordinator = buildCoordinator();

    expect(document.getElementById('engine-hotkey-hint')).not.toBeNull();
    expect(document.getElementById('engine-hotkey-hint')?.textContent).toContain('F3');
    coordinator.destroy();
    expect(document.getElementById('engine-hotkey-hint')).toBeNull();
  });

  it('renders nothing on a production build', () => {
    process.env.NODE_ENV = 'production';

    const coordinator = buildCoordinator();

    expect(document.getElementById('engine-hotkey-hint')).toBeNull();
    coordinator.destroy();
  });

  it('treats any non-production NODE_ENV as a dev build', () => {
    process.env.NODE_ENV = 'test';

    const coordinator = buildCoordinator();

    expect(document.getElementById('engine-hotkey-hint')).not.toBeNull();
    coordinator.destroy();
  });
});
