/**
 * FpsOverlay — a FRAPS-style global frame-rate readout.
 *
 * A fixed, click-through panel in the top-right corner that mirrors the loop's
 * windowed FPS (see `GameLoop.getFps`). It is a DIAGNOSTIC: it reads one number
 * and writes one text node four times a second, never touches game state, and
 * never receives pointer input.
 *
 * WHY A BODY-LEVEL OVERLAY
 * ------------------------
 * The engine's other FPS readouts are per-surface: the editor topbar, the debug
 * menu, the diagnostics hub, the minigame F3 overlay, the Verdant benchmark.
 * None of them is visible in every mode. This one is appended to `document.body`
 * so it survives scene swaps, mode transitions and menu↔game handoffs.
 *
 * The layer is `OGUI.zDialog + 100` — above the menu's modal token, like a
 * screen overlay should be — and `pointer-events: none` so it can never eat a
 * click. `?fps=0` disables it; the default is on.
 */

import { OGUI } from '@engine/2-systems/render/ui/OGUITheme';
import { getFps } from '@engine/4-runtime/runtime/foundation/GameLoop';

const OVERLAY_ID = 'ogui-fps-overlay';
const REFRESH_MS = 250;

let activeTeardown: (() => void) | null = null;

/**
 * Install the overlay once. Returns a teardown that removes the node and the
 * timer; calling it twice is safe. In a page with no DOM this is a no-op.
 */
export function installFpsOverlay(): () => void {
  if (typeof document === 'undefined') return () => {};
  if (activeTeardown) {
    // Idempotent while the node is live; if something removed it out from under
    // us, fall through and rebuild rather than hand back a dead teardown.
    if (document.getElementById(OVERLAY_ID)) return activeTeardown;
    activeTeardown = null;
  }

  const params = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
  if (params.get('fps') === '0') return () => {};

  const el = document.createElement('div');
  el.id = OVERLAY_ID;
  el.style.cssText = [
    'position:fixed',
    'top:8px',
    'right:8px',
    `z-index:${OGUI.zDialog + 100}`,
    'pointer-events:none',
    'font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace',
    'color:#39ff14',
    'background:rgba(0,0,0,0.35)',
    'padding:2px 6px',
    'border-radius:3px',
    'text-shadow:0 1px 2px rgba(0,0,0,0.9)',
    'white-space:nowrap',
  ].join(';');
  // Hidden until the loop reports a frame; a stopped loop must not show "0 FPS".
  el.style.display = 'none';
  document.body.appendChild(el);

  const refresh = (): void => {
    const fps = getFps();
    if (fps > 0) {
      el.style.display = '';
      el.textContent = `${Math.round(fps)} FPS`;
    } else {
      el.style.display = 'none';
    }
  };
  refresh();
  const timer = window.setInterval(refresh, REFRESH_MS);

  const dispose = (): void => {
    window.clearInterval(timer);
    el.remove();
    if (activeTeardown === dispose) activeTeardown = null;
  };
  activeTeardown = dispose;

  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', dispose, { once: true });
  }
  return dispose;
}