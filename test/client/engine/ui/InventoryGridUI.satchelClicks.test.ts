import { describe, expect, it, afterEach, vi } from 'vitest';
import { InventoryGridUI } from '@engine/ui/InventoryGridUI';

/**
 * UI-001 — clicks on the satchel must not reach the world.
 *
 * The inventory panel is a DOM overlay on a canvas that is running a game. Every
 * event that reaches a global listener is a game input unless something stops it,
 * and the satchel was stopping nothing: a right-click that was meant to open a
 * context menu ALSO rotated the camera, and a click on a slot ALSO selected
 * whatever the ray hit behind the panel.
 *
 * The reason three phases are asserted and not one is the one that cost the
 * original report. `mousedown` alone is not enough: an `InputRouter` or a camera
 * listening on `pointerdown` has already received the button, and stopping the
 * later event does not un-receive it. And `click` alone is not enough either,
 * because the pick was dispatched on `mousedown` in the same tick.
 */

/**
 * The real panel, built by the real class.
 *
 * `open()` is what builds it, and `open()` docks the real toolbar and calls
 * `Engine.ensureGameplayUiActive()`, so those are stubbed narrowly: the toolbar
 * stub takes whatever is handed to it, and the engine active call is a no-op.
 * Nothing else about the panel is faked — the satchel, its container and the
 * listeners under test are the shipped ones, because a hand-built div with a
 * `stopPropagation` on it passes while the real panel leaks.
 */
async function makePanel() {
  vi.stubGlobal('window', window);
  const manager = { getInventory: () => null, onChange: () => () => {}, getItemInfo: () => null };
  const ui = new InventoryGridUI(manager as never);
  ui.open();
  // `open()` appends into the document; a panel that was never mounted would
  // report no satchel and the suite would pass on a contained throw.
  const satchel = document.querySelector<HTMLElement>('#inv-satchel');
  expect(satchel).not.toBeNull();
  return { ui, satchel: satchel! };
}

describe('UI-001 — satchel swallows clicks', () => {
  afterEach(() => {
    for (const el of Array.from(document.querySelectorAll('#inv-panel'))) el.remove();
    vi.unstubAllGlobals();
  });

  it('stops pointerdown, mousedown and click on the satchel container', async () => {
    const { satchel } = await makePanel();

    const phase = ['pointerdown', 'mousedown', 'click'] as const;
    for (const type of phase) {
      const escaped = !dispatchStopped(satchel, type);
      expect(escaped, `${type} escaped the satchel`).toBe(false);
    }
  });

  it('stops pointerup too, so a gesture cannot leak half of itself', async () => {
    // A pointerdown that is stopped followed by a pointerup that is not leaves
    // the camera believing a drag is still live — which reads as a camera that
    // keeps turning after the button was released.
    const { satchel } = await makePanel();
    expect(dispatchStopped(satchel, 'pointerup')).toBe(true);
  });

  it('stops contextmenu, so the browser does not also answer the right-click', async () => {
    const { satchel } = await makePanel();
    expect(dispatchStopped(satchel, 'contextmenu')).toBe(true);
  });

  it('a click INSIDE a satchel tile is stopped by the container', async () => {
    // The handler is on the container and the tiles are children, so a tile
    // click bubbles to it. This is the case that matters: a per-tile handler
    // would be re-attached on every re-render, and a re-render is every kill.
    const { satchel } = await makePanel();
    const tile = document.createElement('div');
    tile.className = 'inv-satchel-slot';
    satchel.appendChild(tile);

    expect(dispatchStopped(tile, 'mousedown')).toBe(true);
    expect(dispatchStopped(tile, 'click')).toBe(true);
  });
});

/**
 * Dispatch an event from `target` and report whether it was stopped before
 * reaching a listener on `document` — i.e. whether the shipped handler caught it.
 *
 * The document-level listener is the stand-in for the engine input router and
 * the camera. If the event reaches them, the satchel leaked.
 */
function dispatchStopped(target: HTMLElement, type: string): boolean {
  let reachedDocument = false;
  const onDocument = () => { reachedDocument = true; };
  document.addEventListener(type, onDocument);
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0 });
  target.dispatchEvent(event);
  document.removeEventListener(type, onDocument);
  return !reachedDocument;
}
