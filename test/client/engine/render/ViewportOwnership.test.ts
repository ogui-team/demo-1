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
 * VIEWPORT OWNERSHIP — who is allowed to size the canvas.
 *
 * Background: a report of "the hit marker is off-centre unless the game is
 * fullscreen". Two plausible causes were chased. Both are provably false from the
 * source, and this file is what makes them stay false:
 *
 *  1. "The crosshair is a projected 3D point and the hit marker is DOM, so they
 *     use two different centres." No. There is exactly ONE crosshair and it is DOM:
 *     `HUDSystem._buildDOM()` → `#_hud_crosshair`, a child of a
 *     `position: fixed; inset: 0` root at `top: 50%; left: 50%`. The hit marker
 *     is a child of an identically-rooted `position: fixed; inset: 0` container at
 *     `top: 50%; left: 50%`. Same containing block, same percentages — they are
 *     the same point by construction and cannot disagree. Anything that reads them
 *     as two things is reading a projected-3D-crosshair design that does not exist.
 *
 *  2. "Camera shake displaces the aim point on a hit." No. `HitFeedback` triggers
 *     shake from exactly two places — `showDamageTaken` and `showDeathScreen` —
 *     and never from `showHitMarker` / `showKillConfirm`, which is what fires on a
 *     confirmed hit. And a `setPositionOffset` shake is a pure translation of the
 *     camera, so the optical axis still leaves through the same screen centre; the
 *     aim ray is read from `camera.position` anyway.
 *
 * What IS wrong, and what the "only when not fullscreen" phrasing is actually
 * about, is canvas sizing. Three owners were writing the same box and the two
 * `updateStyle = true` ones did not agree:
 *
 *   - `client/src/index.html` `#canvas { width: 100%; height: 100vh }` (CSS)
 *   - `VisualStyle._enablePixelation` → inline `100vw` / `100vh`
 *   - `Renderer.setSafeRendererSize` → three.js wrote inline PIXELS, because
 *     `setSize`'s `updateStyle` argument defaults to `true` and was not passed
 *
 * A pixel count only refreshes when that function runs, i.e. on a `resize` event —
 * and `fullscreenchange` / pinch-zoom / browser zoom are not reliably `resize`
 * events. `VisualStyle.onResize`, the only method that knew about the pixelated
 * branch, had no call site anywhere in the tree.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as THREE from 'three';

import { setSafeRendererSize } from '@engine/2-systems/render/Renderer';
import { VisualStyle } from '@engine/2-systems/gameplay/systems/rendering/VisualStyle';
import { HitFeedback } from '@engine/4-runtime/ui/HitFeedback';

interface SetSizeCall { w: number; h: number; updateStyle: boolean | undefined }

function makeRendererStub(canvas: HTMLCanvasElement): {
  renderer: THREE.WebGLRenderer;
  calls: SetSizeCall[];
} {
  const calls: SetSizeCall[] = [];
  const stub = {
    domElement: canvas,
    setSize(w: number, h: number, updateStyle?: boolean) {
      calls.push({ w, h, updateStyle });
    },
  };
  return { renderer: stub as unknown as THREE.WebGLRenderer, calls };
}

/** `HitFeedback` needs its private nodes; they are only reachable after mount(). */
function mountAndReadHitFeedback(): { container: HTMLElement; marker: HTMLElement } {
  const feedback = new HitFeedback({ enableLogging: false });
  feedback.mount();
  const container = document.getElementById('hit-feedback-root');
  if (!container) throw new Error('HitFeedback did not build its container');

  // Selected by its box, not by a fragile attribute selector: `querySelector`
  // for `rotate` returns the first TICK, whose `top` is `-8px`. The mark itself is
  // the only direct child that is 26px square and centred.
  const marker = [...container.children].find(
    (child): child is HTMLElement =>
      child instanceof HTMLElement &&
      child.style.width === '26px' &&
      child.style.height === '26px' &&
      child.style.top === '50%' &&
      child.style.left === '50%',
  );
  if (!marker) throw new Error('HitFeedback did not build its hit marker');
  return { container, marker };
}

/** A `ResizeObserver` stand-in that survives `new`. */
function stubResizeObserver(): { instances: number; observed: Element[]; disconnects: number } {
  const state = { instances: 0, observed: [] as Element[], disconnects: 0 };
  class Stub {
    constructor(_cb: ResizeObserverCallback) {
      state.instances += 1;
    }
    observe(el: Element) {
      state.observed.push(el);
    }
    unobserve() {}
    disconnect() {
      state.disconnects += 1;
    }
  }
  vi.stubGlobal('ResizeObserver', Stub);
  return state;
}

describe('ViewportOwnership', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  describe('the canvas box belongs to CSS, not to a renderer call', () => {
    it('Renderer.setSafeRendererSize sizes the backbuffer without writing the box', () => {
      const canvas = document.createElement('canvas');
      document.body.appendChild(canvas);
      const { renderer, calls } = makeRendererStub(canvas);

      setSafeRendererSize(renderer, 1920, 1080);

      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ w: 1920, h: 1080 });
      // The whole point. `undefined` means three.js falls back to `true`, which is
      // the second owner this test exists to remove.
      expect(calls[0].updateStyle).toBe(false);
    });

    it('VisualStyle.onResize does not write the box in the native branch', () => {
      const canvas = document.createElement('canvas');
      const { renderer, calls } = makeRendererStub(canvas);
      const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
      const style = new VisualStyle(new THREE.Scene(), camera, renderer, {
        pixelation: { enabled: false, width: 320, height: 240 },
      });

      style.onResize(1600, 900);

      expect(calls.at(-1)).toMatchObject({ w: 1600, h: 900, updateStyle: false });
    });

    it('VisualStyle._disablePixelation does not write the box either', () => {
      const canvas = document.createElement('canvas');
      const { renderer, calls } = makeRendererStub(canvas);
      const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
      const style = new VisualStyle(new THREE.Scene(), camera, renderer, {
        pixelation: { enabled: true, width: 320, height: 240 },
      });

      // Toggling off is where a pixel write would be written and then cleared in
      // the same call — winning and losing inside one function.
      style.applyConfig({ pixelation: { enabled: false, width: 320, height: 240 } });

      expect(calls.at(-1)?.updateStyle).toBe(false);
      expect(canvas.style.width).toBe('');
      expect(canvas.style.height).toBe('');
    });
  });

  describe('the pixelated canvas tracks the viewport on its own', () => {
    it('onResize re-asserts the viewport-unit box', () => {
      const canvas = document.createElement('canvas');
      const { renderer } = makeRendererStub(canvas);
      const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
      const style = new VisualStyle(new THREE.Scene(), camera, renderer, {
        pixelation: { enabled: true, width: 320, height: 240 },
      });

      // The box is cleared FIRST. Without this the case is vacuous: the
      // constructor already set `100vw`, so deleting the re-assert from
      // `onResize` left the assertion passing — caught by mutation, not by
      // reading. The property under test is that `onResize` RESTORES the box,
      // not that some earlier call happened to install it.
      canvas.style.width = '640px';
      canvas.style.height = '480px';
      canvas.style.imageRendering = 'auto';

      style.onResize(1600, 900);

      // Viewport units, not pixels — the property a pixel count cannot have.
      expect(canvas.style.width).toBe('100vw');
      expect(canvas.style.height).toBe('100vh');
      expect(canvas.style.imageRendering).toBe('pixelated');
    });

    it('onResize refreshes _nativeRes so a later disable lands on the CURRENT window', () => {
      const canvas = document.createElement('canvas');
      const { renderer, calls } = makeRendererStub(canvas);
      const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
      const style = new VisualStyle(new THREE.Scene(), camera, renderer, {
        pixelation: { enabled: true, width: 320, height: 240 },
      });

      // The bug: with onResize unwired, `_nativeRes` still holds the window from
      // CONSTRUCTION, so disabling pixelation after a resize restored the canvas
      // to a viewport the player had already left.
      style.onResize(2560, 1440);
      style.applyConfig({ pixelation: { enabled: false, width: 320, height: 240 } });

      expect(calls.at(-1)).toMatchObject({ w: 2560, h: 1440 });
      expect(camera.aspect).toBeCloseTo(2560 / 1440, 6);
    });

    it('the constructor observes its own canvas, so no caller wiring is required', () => {
      const ro = stubResizeObserver();
      try {
        const canvas = document.createElement('canvas');
        const { renderer } = makeRendererStub(canvas);
        const style = new VisualStyle(
          new THREE.Scene(),
          new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000),
          renderer,
          { pixelation: { enabled: false, width: 320, height: 240 } },
        );

        expect(ro.instances).toBe(1);
        expect(ro.observed).toContain(canvas);

        style.dispose();
        expect(ro.disconnects).toBe(1);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('dispose disconnects the observer', () => {
      const ro = stubResizeObserver();
      try {
        const { renderer } = makeRendererStub(document.createElement('canvas'));
        const style = new VisualStyle(
          new THREE.Scene(),
          new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000),
          renderer,
          { pixelation: { enabled: false, width: 320, height: 240 } },
        );

        expect(ro.disconnects).toBe(0);
        style.dispose();
        expect(ro.disconnects).toBe(1);
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  describe('the reticle and the hit marker cannot disagree', () => {
    it('the hit marker is centred in the same containing block as the HUD reticle', () => {
      const { container, marker } = mountAndReadHitFeedback();

      // Same root contract as `HUDSystem._buildDOM()`:
      //   position: fixed; inset: 0, then child at top/left 50% with a -50%/-50%
      //   translate. Asserted on the declarations, not on layout: happy-dom
      //   returns zeros for getBoundingClientRect, so a measurement-based
      //   assertion here would pass against any input at all.
      expect(container.style.position).toBe('fixed');
      expect(container.style.inset).toBe('0');
      expect(marker.style.top).toBe('50%');
      expect(marker.style.left).toBe('50%');
      expect(marker.style.transform).toBe('translate(-50%, -50%)');
    });

    it('the HUD reticle uses that identical contract', () => {
      const source = readFile('client/src/2-systems/gameplay/systems/HUDSystem.ts');
      const body = methodBody(source, '_buildDOM(): void');
      // Scope check. A region extraction that silently matched nothing would let
      // every assertion below pass on any input whatsoever. This one is not
      // arbitrary: `_buildDOM` is ~7kB in the source, and anchoring on the
      // declaration rather than the call site is what makes the number this.
      expect(body.length).toBeGreaterThan(2000);

      const crosshair = extractBetween(body, 'this.crosshairEl = this._el(', ');');
      expect(crosshair.length).toBeGreaterThan(0);
      expect(crosshair).toContain("position: 'absolute', top: '50%', left: '50%'");
      expect(crosshair).toContain("transform: 'translate(-50%, -50%)'");

      // And its root.
      const root = extractBetween(body, 'this.root = this._el(', ');');
      expect(root).toContain("position: 'fixed', inset: '0'");
    });
  });

  describe('a confirmed hit triggers no camera displacement', () => {
    it('_triggerShake is reached from damage-taken and death only', () => {
      const source = readFile('client/src/4-runtime/ui/HitFeedback.ts');
      const callSites = [...source.matchAll(/_triggerShake\s*\(/g)];
      // Two real call sites plus the declaration itself.
      expect(callSites).toHaveLength(3);

      const inHitMarker = methodBody(source, 'showHitMarker');
      expect(inHitMarker).not.toContain('_triggerShake');
      expect(inHitMarker).not.toContain('setPositionOffset');

      const inKillConfirm = methodBody(source, 'showKillConfirm');
      expect(inKillConfirm).not.toContain('_triggerShake');
      expect(inKillConfirm).not.toContain('setPositionOffset');

      // The two that legitimately shake, so the assertion above is not vacuous.
      expect(methodBody(source, 'showDamageTaken')).toContain('_triggerShake');
      expect(methodBody(source, 'showDeathScreen')).toContain('_triggerShake');
    });
  });
});

// ── Source-reading helpers ────────────────────────────────────────────────────
//
// Source scanning is only trustworthy when the region extraction is itself
// asserted — otherwise a pattern that stops matching yields an empty string and
// every check on it passes. Each helper below is covered by its own test in this
// file's "scope check" assertions above.

function readFile(relativePath: string): string {
  const { readFileSync } = require('node:fs') as typeof import('node:fs');
  const { resolve } = require('node:path') as typeof import('node:path');
  return readFileSync(resolve(process.cwd(), relativePath), 'utf8');
}

/**
 * Extract a method BODY, given just its name.
 *
 * The first attempt searched for the first `{` after the anchor, which on
 * `showDamageTaken(amount: number, options?: { direction?: DamageDirection })`
 * landed on the PARAMETER object literal and returned `{ direction?: ... }`. The
 * check on it failed, so it was visible — but a check that happens to be
 * satisfiable by a parameter type would not have been. So the parameter list is
 * skipped properly: find `(`, match to its `)`, and only then take the `{`.
 */
function methodBody(source: string, methodName: string): string {
  const nameStart = source.indexOf(methodName);
  if (nameStart < 0) return '';
  // Inclusive of the anchor, so an anchor that already contains `(...)` works:
  // `'_buildDOM(): void'` is required here rather than `'_buildDOM'`, because the
  // plain name first matches the CALL at `mount()` line 349, and the brace scan
  // then ran on into unrelated code. The scope check caught it; a weaker check
  // would have asserted against the wrong region.
  const parenStart = source.indexOf('(', nameStart);
  if (parenStart < 0) return '';
  let parenDepth = 0;
  let parenEnd = -1;
  for (let i = parenStart; i < source.length; i += 1) {
    if (source[i] === '(') parenDepth += 1;
    else if (source[i] === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) {
        parenEnd = i;
        break;
      }
    }
  }
  if (parenEnd < 0) return '';

  const braceStart = source.indexOf('{', parenEnd);
  if (braceStart < 0) return '';
  let depth = 0;
  for (let i = braceStart; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(braceStart, i + 1);
    }
  }
  return '';
}

function extractBetween(source: string, from: string, to: string): string {
  const start = source.indexOf(from);
  if (start < 0) return '';
  const end = source.indexOf(to, start);
  if (end < 0) return '';
  return source.slice(start, end);
}