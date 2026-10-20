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

import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { HUDSystem } from '@engine/2-systems/gameplay/systems/HUDSystem';

/**
 * M4 — HUD satchel bar.
 *
 * The HUD shows backpack fill level as a progress bar plus count, injected
 * through `setSatchel()`. When no adapter is present, nothing renders.
 * The bar updates on the per-frame tick (gated at 0.1s sync interval).
 */

function makeSatchel(fillFraction: number, itemCount: number, capacity: number) {
  return {
    getFillFraction: () => fillFraction,
    getItemCount: () => itemCount,
    getCapacity: () => capacity,
  };
}

function mountHud(): HUDSystem {
  const hud = new HUDSystem({ playerMode: 'play' });
  hud.mount();
  hud.show();
  return hud;
}

// The HUD sync block fires every 0.1s. Call update enough times to cross it.
function tick(hud: HUDSystem, times = 7): void {
  for (let i = 0; i < times; i += 1) hud.update(0.016);
}

describe('M4 — HUD satchel bar', () => {
  let hud: HUDSystem;

  beforeEach(() => {
    document.body.innerHTML = '';
    hud = mountHud();
  });

  afterEach(() => {
    hud.unmount();
    document.body.innerHTML = '';
  });

  const satchelBar = () => document.getElementById('_hud_satchel_bar');
  const satchelFill = () => document.getElementById('_hud_satchel_fill');
  const satchelText = () => document.getElementById('_hud_satchel_text');

  it('hides satchel bar when no adapter is set', () => {
    tick(hud);
    const bar = satchelBar();
    expect(bar).not.toBeNull(); // element exists in DOM
    expect(bar!.style.display).toBe('none');
  });

  it('shows fill bar and count when adapter is set', () => {
    hud.setSatchel(makeSatchel(0.6, 12, 20));
    tick(hud);

    const bar = satchelBar();
    expect(bar).not.toBeNull();
    expect(bar!.style.display).not.toBe('none');

    const fill = satchelFill();
    expect(fill).not.toBeNull();
    expect(fill!.style.width).toBe('60%');

    const text = satchelText();
    expect(text).not.toBeNull();
    expect(text!.textContent).toBe('12 / 20');
  });

  it('hides when capacity is 0', () => {
    hud.setSatchel(makeSatchel(0, 0, 0));
    tick(hud);

    const bar = satchelBar();
    expect(bar).not.toBeNull();
    expect(bar!.style.display).toBe('none');
  });

  it('clamps fraction to 0..1', () => {
    hud.setSatchel(makeSatchel(1.5, 25, 20));
    tick(hud);

    const fill = satchelFill();
    expect(fill!.style.width).toBe('100%');
  });

  it('updates reactively on each tick', () => {
    hud.setSatchel(makeSatchel(0.3, 6, 20));
    tick(hud);
    expect(satchelFill()!.style.width).toBe('30%');
    expect(satchelText()!.textContent).toBe('6 / 20');

    // Simulate a new adapter with different values
    hud.setSatchel(makeSatchel(0.9, 18, 20));
    tick(hud);
    expect(satchelFill()!.style.width).toBe('90%');
    expect(satchelText()!.textContent).toBe('18 / 20');
  });
});
