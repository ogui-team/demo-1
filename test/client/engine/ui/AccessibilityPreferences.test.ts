// @vitest-environment happy-dom
//
// THE ACCESSIBILITY PREFERENCES
// ============================
//
// These tests are about ONE question: does a preference the player sets
// actually change what the engine does?
//
// The precedent is the five dead settings fields (`graphicsQuality`,
// `frameRateLimit`, `motionBlur`, `bloom`, `vSync`): they were written to
// localStorage and read by NOTHING, and a switch that changes nothing reads
// exactly like a working preference. Every test here therefore asserts the
// EFFECT, not the stored value.
//
// The colour-vision test is the interesting one. It does not check that the
// palette CHANGED — it checks that the new colours are still SEPARABLE when
// the deficiency is simulated, and that the DEFAULT palette is NOT separable
// under the same simulation. A test that only checked "the colour changed"
// would pass for a palette that made the three health states
// indistinguishable.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import { resolve } from 'node:path';

import {
  DEFAULT_ACCESSIBILITY_STATE,
  getAccessibilityState,
  invalidateAccessibilityCache,
  isCaptionsEnabled,
  isReducedMotion,
  onAccessibilityChange,
  resetAccessibilityState,
  setCaptionsEnabled,
  setColorVisionMode,
  setMotionPreference,
  setUiScale,
  systemPrefersReducedMotion,
} from '@engine/2-systems/render/ui/AccessibilityPreferences';
import {
  COLOR_VISION_PALETTES,
  HUD_CROSSHAIR_ID,
  OGUI,
  UI_SCALE_MAX,
  UI_SCALE_MIN,
  hudScaleRoot,
} from '@engine/2-systems/render/ui/OGUITheme';

// ─── Colour-vision simulation ────────────────────────────────────────────────

/**
 * The Viénot / Brettel / Mollon (1999) dichromat simulation matrices,
 * applied to LINEAR RGB.
 *
 * These are the standard published approximations of what a dichromat sees.
 * They are used HERE, in the test, on purpose: the palette is a claim about
 * what a dichromat can still tell apart, and a claim about perception
 * deserves a measurement rather than an opinion.
 */
const CVD_MATRICES: Record<string, number[][]> = {
  deuteranopia: [
    [0.625, 0.375, 0.0],
    [0.700, 0.300, 0.0],
    [0.000, 0.300, 0.7],
  ],
  protanopia: [
    [0.567, 0.433, 0.0],
    [0.558, 0.442, 0.0],
    [0.000, 0.242, 0.758],
  ],
  tritanopia: [
    [0.950, 0.050, 0.0],
    [0.000, 0.433, 0.567],
    [0.000, 0.475, 0.525],
  ],
};

function hexToRgb(hex: string): [number, number, number] {
  const value = hex.replace('#', '');
  const full = value.length === 3 ? value.split('').map((c) => c + c).join('') : value;
  return [
    parseInt(full.slice(0, 2), 16) / 255,
    parseInt(full.slice(2, 4), 16) / 255,
    parseInt(full.slice(4, 6), 16) / 255,
  ];
}

function srgbToLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
}

function linearToSrgb(channel: number): number {
  return channel <= 0.0031308 ? channel * 12.92 : 1.055 * Math.pow(channel, 1 / 2.4) - 0.055;
}

/** What a dichromat sees, as linear RGB. */
function simulate(hex: string, deficiency: string): [number, number, number] {
  const matrix = CVD_MATRICES[deficiency];
  if (!matrix) throw new Error(`no simulation for ${deficiency}`);
  const linear = hexToRgb(hex).map(srgbToLinear) as [number, number, number];
  const out = matrix.map((row) =>
    row[0] * linear[0] + row[1] * linear[1] + row[2] * linear[2],
  ) as [number, number, number];
  return [
    Math.min(1, Math.max(0, linearToSrgb(out[0]))),
    Math.min(1, Math.max(0, linearToSrgb(out[1]))),
    Math.min(1, Math.max(0, linearToSrgb(out[2]))),
  ];
}

/** CIE L*a*b* (D65). */
function toLab(rgb: [number, number, number]): [number, number, number] {
  const r = srgbToLinear(rgb[0]);
  const g = srgbToLinear(rgb[1]);
  const b = srgbToLinear(rgb[2]);
  const x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** CIE76 colour difference — the standard "can a person tell these apart?". */
function deltaE(a: string, b: string, deficiency: string): number {
  const labA = toLab(simulate(a, deficiency));
  const labB = toLab(simulate(b, deficiency));
  return Math.sqrt(
    Math.pow(labA[0] - labB[0], 2) +
    Math.pow(labA[1] - labB[1], 2) +
    Math.pow(labA[2] - labB[2], 2),
  );
}

/**
 * The smallest colour difference that still reads as "a different colour".
 *
 * 20 is the conservative end of the conventional scale: below ~10 two
 * colours are indistinguishable in practice, and 20 is comfortably above it.
 */
const SEPARABLE_DELTA_E = 20;

// ─── Fixtures ────────────────────────────────────────────────────────────────

/** A stand-in for the HUD root: a fixed full-viewport div holding a crosshair. */
function mountFakeHudRoot(): HTMLElement {
  const root = document.createElement('div');
  root.style.position = 'fixed';
  const crosshair = document.createElement('div');
  crosshair.id = HUD_CROSSHAIR_ID;
  root.appendChild(crosshair);
  document.body.appendChild(root);
  return root;
}

describe('AccessibilityPreferences — the state and its readers', () => {
  beforeEach(() => {
    window.localStorage.clear();
    invalidateAccessibilityCache();
    document.documentElement.removeAttribute('data-ogui-reduced-motion');
    document.documentElement.style.removeProperty('--ogui-ui-scale');
  });

  afterEach(() => {
    window.localStorage.clear();
    invalidateAccessibilityCache();
    document.body.innerHTML = '';
  });

  it('starts at the factory values', () => {
    const state = getAccessibilityState();
    expect(state.motion).toBe(DEFAULT_ACCESSIBILITY_STATE.motion);
    expect(state.colorVision).toBe(DEFAULT_ACCESSIBILITY_STATE.colorVision);
    expect(state.uiScale).toBe(1);
    expect(state.captions).toBe(true);
  });

  it('persists a change and reads it back after the cache is dropped', () => {
    setUiScale(1.25);
    setCaptionsEnabled(false);
    expect(getAccessibilityState().uiScale).toBe(1.25);

    // A fresh page load: the cache is gone and the blob is the only source.
    invalidateAccessibilityCache();
    const reloaded = getAccessibilityState();
    expect(reloaded.uiScale).toBe(1.25);
    expect(reloaded.captions).toBe(false);
  });

  it('clamps the UI scale into the supported range', () => {
    setUiScale(99);
    expect(getAccessibilityState().uiScale).toBe(UI_SCALE_MAX);
    setUiScale(0.01);
    expect(getAccessibilityState().uiScale).toBe(UI_SCALE_MIN);
    setUiScale(Number.NaN);
    expect(getAccessibilityState().uiScale).toBe(1);
  });

  it('ignores a corrupt stored blob instead of crashing', () => {
    window.localStorage.setItem('nexus-accessibility-v1', '{not json');
    invalidateAccessibilityCache();
    expect(getAccessibilityState().uiScale).toBe(1);
  });

  it('drops unknown keys from the stored blob instead of adopting them', () => {
    window.localStorage.setItem(
      'nexus-accessibility-v1',
      JSON.stringify({ uiScale: 1.25, aFieldThisEngineDeleted: 'yes' }),
    );
    invalidateAccessibilityCache();
    const state = getAccessibilityState() as unknown as Record<string, unknown>;
    expect(state.uiScale).toBe(1.25);
    expect(state.aFieldThisEngineDeleted).toBeUndefined();
  });

  it('notifies subscribers on a change and stops after the unsubscribe', () => {
    let calls = 0;
    const unsubscribe = onAccessibilityChange(() => { calls += 1; });
    setUiScale(1.1);
    expect(calls).toBe(1);
    unsubscribe();
    setUiScale(1.2);
    expect(calls).toBe(1);
  });

  it('does not notify when the value did not actually change', () => {
    setUiScale(1.1);
    let calls = 0;
    const unsubscribe = onAccessibilityChange(() => { calls += 1; });
    setUiScale(1.1);
    expect(calls).toBe(0);
    unsubscribe();
  });
});

describe('AccessibilityPreferences — the motion preference', () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    window.localStorage.clear();
    invalidateAccessibilityCache();
    document.documentElement.removeAttribute('data-ogui-reduced-motion');
  });

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    window.localStorage.clear();
    invalidateAccessibilityCache();
  });

  /** Make the OS claim what the test needs it to claim. */
  function stubOsPreference(reduce: boolean): void {
    window.matchMedia = ((query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? reduce : false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    invalidateAccessibilityCache();
  }

  it('follows the operating system when the preference is System', () => {
    stubOsPreference(true);
    expect(systemPrefersReducedMotion()).toBe(true);
    expect(isReducedMotion()).toBe(true);

    invalidateAccessibilityCache();
    stubOsPreference(false);
    expect(systemPrefersReducedMotion()).toBe(false);
    expect(isReducedMotion()).toBe(false);
  });

  it('lets the player force reduced motion on a system that does not ask for it', () => {
    stubOsPreference(false);
    setMotionPreference('Reduced');
    expect(isReducedMotion()).toBe(true);
  });

  it('lets the player force full motion on a system that does ask for reduced motion', () => {
    stubOsPreference(true);
    setMotionPreference('Full');
    expect(isReducedMotion()).toBe(false);
  });

  it('puts the effective answer on the document so the stylesheet can read it', () => {
    stubOsPreference(false);
    setMotionPreference('Reduced');
    expect(document.documentElement.getAttribute('data-ogui-reduced-motion')).toBe('true');
    setMotionPreference('Full');
    expect(document.documentElement.getAttribute('data-ogui-reduced-motion')).toBeNull();
  });
});

describe('AccessibilityPreferences — the UI scale', () => {
  beforeEach(() => {
    window.localStorage.clear();
    invalidateAccessibilityCache();
    document.documentElement.style.removeProperty('--ogui-ui-scale');
    document.body.innerHTML = '';
  });

  afterEach(() => {
    window.localStorage.clear();
    invalidateAccessibilityCache();
    document.body.innerHTML = '';
  });

  it('writes the scale onto the document as ONE custom property', () => {
    setUiScale(1.25);
    expect(document.documentElement.style.getPropertyValue('--ogui-ui-scale')).toBe('1.25');
  });

  it('scales the HUD root, and only the HUD root', () => {
    const hudRoot = mountFakeHudRoot();
    const other = document.createElement('div');
    document.body.appendChild(other);

    setUiScale(1.5);

    expect(hudScaleRoot()).toBe(hudRoot);
    expect(hudRoot.style.zoom).toBe('1.5');
    expect(other.style.zoom).toBe('');
  });

  it('finds the HUD root by content, so a rebuilt HUD is found too', () => {
    const first = mountFakeHudRoot();
    setUiScale(1.25);
    expect(first.style.zoom).toBe('1.25');

    // The HUD rebuilds its whole DOM on a viewport change: the old root is
    // detached and a NEW one takes its place. A reference taken at mount
    // time would be pointing at a detached subtree, and the scale would
    // silently disappear on the first window resize.
    first.remove();
    const second = mountFakeHudRoot();
    expect(hudScaleRoot()).toBe(second);
  });

  it('does not scale an element that merely happens to hold the crosshair id', () => {
    const impostor = document.createElement('div');
    impostor.style.position = 'static';
    const crosshair = document.createElement('div');
    crosshair.id = HUD_CROSSHAIR_ID;
    impostor.appendChild(crosshair);
    document.body.appendChild(impostor);
    expect(hudScaleRoot()).toBeNull();
  });

  it('the HUD still calls its crosshair the id the UI scale looks for', () => {
    // The UI scale finds the HUD root by CONTENT, and the content is an id
    // that lives in another worker's file. If that id is renamed, the whole
    // UI scale silently stops working — no error, no warning, and the
    // stylesheet rule simply stops matching.
    //
    // This is a source-scanning guard, so it has to PROVE it matched: the
    // file has to exist, has to be non-empty, and has to actually contain the
    // id. A scan that silently matched nothing would pass on any input
    // whatsoever, including the bug.
    const hudSourcePath = resolve(
      process.cwd(),
      'client/src/2-systems/gameplay/systems/HUDSystem.ts',
    );
    expect(fs.existsSync(hudSourcePath)).toBe(true);
    const source = fs.readFileSync(hudSourcePath, 'utf8');
    expect(source.length).toBeGreaterThan(1000);
    expect(source).toContain(`'${HUD_CROSSHAIR_ID}'`);
  });
});

describe('AccessibilityPreferences — the colour-vision palette', () => {
  const originalHealth = {
    hpFull: OGUI.hpFull,
    hpMid: OGUI.hpMid,
    hpLow: OGUI.hpLow,
  };

  beforeEach(() => {
    window.localStorage.clear();
    invalidateAccessibilityCache();
  });

  afterEach(() => {
    setColorVisionMode('Default');
    window.localStorage.clear();
    invalidateAccessibilityCache();
  });

  it('remaps the EXISTING colour tokens rather than adding a second palette', () => {
    setColorVisionMode('Deuteranopia');
    expect(OGUI.hpFull).toBe(COLOR_VISION_PALETTES.Deuteranopia.hpFull);
    expect(OGUI.hpFull).not.toBe(originalHealth.hpFull);
    // The same token object every panel reads: there is no second map.
    expect(OGUI.hpMid).toBe(COLOR_VISION_PALETTES.Deuteranopia.hpMid);
  });

  it('puts the original colours back when the palette is set to Default', () => {
    setColorVisionMode('Deuteranopia');
    setColorVisionMode('Default');
    expect(OGUI.hpFull).toBe(originalHealth.hpFull);
    expect(OGUI.hpMid).toBe(originalHealth.hpMid);
    expect(OGUI.hpLow).toBe(originalHealth.hpLow);
  });

  it('keeps the three health states SEPARABLE under the deficiency it targets', () => {
    const cases: Array<{ mode: 'Deuteranopia' | 'Protanopia' | 'Tritanopia'; deficiency: string }> = [
      { mode: 'Deuteranopia', deficiency: 'deuteranopia' },
      { mode: 'Protanopia', deficiency: 'protanopia' },
      { mode: 'Tritanopia', deficiency: 'tritanopia' },
    ];

    for (const { mode, deficiency } of cases) {
      setColorVisionMode(mode);
      const full = OGUI.hpFull;
      const mid = OGUI.hpMid;
      const low = OGUI.hpLow;

      const fullMid = deltaE(full, mid, deficiency);
      const midLow = deltaE(mid, low, deficiency);
      const fullLow = deltaE(full, low, deficiency);

      expect(fullMid, `${mode}: full vs mid`).toBeGreaterThanOrEqual(SEPARABLE_DELTA_E);
      expect(midLow, `${mode}: mid vs low`).toBeGreaterThanOrEqual(SEPARABLE_DELTA_E);
      expect(fullLow, `${mode}: full vs low`).toBeGreaterThanOrEqual(SEPARABLE_DELTA_E);
    }
  });

  it('the DEFAULT palette collapses the mid and low states under deuteranopia', () => {
    // The control case, and the reason this setting exists. The default
    // palette's green is much LIGHTER than its red, so "full" against "empty"
    // survives; but the amber that means "hurt" and the red that means "empty"
    // are the same yellow-brown to a deuteranope — 10 ΔE apart, which is
    // below the threshold at which two colours read as different colours.
    //
    // If the default palette passed this check, the measurement above would
    // be measuring a palette that was already fine, and the test would prove
    // nothing.
    setColorVisionMode('Default');
    const midVsLow = deltaE(OGUI.hpMid, OGUI.hpLow, 'deuteranopia');
    expect(midVsLow).toBeLessThan(SEPARABLE_DELTA_E);
  });

  it('the DEFAULT palette collapses the mid and low states under protanopia too', () => {
    setColorVisionMode('Default');
    const midVsLow = deltaE(OGUI.hpMid, OGUI.hpLow, 'protanopia');
    expect(midVsLow).toBeLessThan(SEPARABLE_DELTA_E);
  });

  it('the remapped palette really does separate that same pair', () => {
    setColorVisionMode('Deuteranopia');
    const midVsLow = deltaE(OGUI.hpMid, OGUI.hpLow, 'deuteranopia');
    expect(midVsLow).toBeGreaterThanOrEqual(SEPARABLE_DELTA_E);
  });
});
