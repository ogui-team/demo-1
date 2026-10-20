// @vitest-environment happy-dom
//
// THE ACCESSIBILITY TAB
// =====================
//
// Every control on this tab is a promise the engine keeps. The five dead
// settings fields (`graphicsQuality`, `frameRateLimit`, `motionBlur`,
// `bloom`, `vSync`) were written to localStorage and read by NOTHING, and a
// switch that changes nothing reads exactly like a working preference.
//
// So each row here is asserted TWICE: the control changes the stored value,
// AND the stored value changes what the engine DOES. The second half is the
// half that catches a dead control.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import { SettingsPanel } from '@engine/4-runtime/ui/SettingsPanel';
import { OGUI } from '@engine/2-systems/render/ui/OGUITheme';
import {
  getAccessibilityState,
  invalidateAccessibilityCache,
  isCaptionsEnabled,
  isReducedMotion,
  setColorVisionMode,
} from '@engine/2-systems/render/ui/AccessibilityPreferences';

/** The control row whose label reads exactly `label`. */
function findRow(root: HTMLElement, label: string): HTMLElement {
  const candidates = Array.from(root.querySelectorAll<HTMLElement>('div'));
  for (const row of candidates) {
    const wrapper = row.firstElementChild as HTMLElement | null;
    if (!wrapper) continue;
    const labelEl = wrapper.firstElementChild as HTMLElement | null;
    if (labelEl && labelEl.textContent === label) return row;
  }
  throw new Error(`no control row labelled "${label}"`);
}

function openAccessibilityTab(panel: SettingsPanel): void {
  const tab = Array.from(panel.element.querySelectorAll('button'))
    .find((button) => button.textContent === 'Accessibility');
  if (!tab) throw new Error('no Accessibility tab');
  tab.click();
}

describe('SettingsPanel — the accessibility tab', () => {
  let panel: SettingsPanel;

  beforeEach(() => {
    window.localStorage.clear();
    invalidateAccessibilityCache();
    panel = new SettingsPanel();
    document.body.appendChild(panel.element);
    openAccessibilityTab(panel);
  });

  afterEach(() => {
    panel.destroy();
    panel.element.remove();
    window.localStorage.clear();
    invalidateAccessibilityCache();
  });

  it('offers the four accessibility controls', () => {
    const text = panel.element.textContent ?? '';
    expect(text).toContain('Reduced motion');
    expect(text).toContain('Colour palette');
    expect(text).toContain('UI scale');
    expect(text).toContain('Speech captions');
  });

  it('REDUCED MOTION: the cycle changes what the engine does, not just what is stored', () => {
    const button = findRow(panel.element, 'Reduced motion').querySelector('button');
    if (!button) throw new Error('no motion button');

    expect(isReducedMotion()).toBe(false);

    // System → Reduced.
    button.click();
    expect(getAccessibilityState().motion).toBe('Reduced');
    expect(isReducedMotion()).toBe(true);
    // The stylesheet reads the same answer, through the document attribute.
    expect(document.documentElement.getAttribute('data-ogui-reduced-motion')).toBe('true');

    // Reduced → Full.
    button.click();
    expect(getAccessibilityState().motion).toBe('Full');
    expect(isReducedMotion()).toBe(false);
    expect(document.documentElement.getAttribute('data-ogui-reduced-motion')).toBeNull();
  });

  it('COLOUR PALETTE: the cycle remaps the colours the whole interface reads', () => {
    const before = OGUI.hpFull;
    const button = findRow(panel.element, 'Colour palette').querySelector('button');
    if (!button) throw new Error('no palette button');

    button.click();
    expect(getAccessibilityState().colorVision).toBe('Deuteranopia');
    expect(OGUI.hpFull).not.toBe(before);

    // Put it back, so the next test starts from the same place.
    setColorVisionMode('Default');
    expect(OGUI.hpFull).toBe(before);
  });

  it('UI SCALE: the slider writes the scale the HUD reads', () => {
    const slider = findRow(panel.element, 'UI scale').querySelector('input');
    if (!slider) throw new Error('no UI scale slider');

    slider.value = '1.25';
    slider.dispatchEvent(new Event('input', { bubbles: true }));

    expect(getAccessibilityState().uiScale).toBe(1.25);
    expect(document.documentElement.style.getPropertyValue('--ogui-ui-scale')).toBe('1.25');
  });

  it('SPEECH CAPTIONS: the toggle changes what the conversation UI does', () => {
    const toggle = findRow(panel.element, 'Speech captions').querySelector('button');
    if (!toggle) throw new Error('no captions toggle');

    expect(isCaptionsEnabled()).toBe(true);
    toggle.click();
    expect(getAccessibilityState().captions).toBe(false);
    expect(isCaptionsEnabled()).toBe(false);
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
  });

  it('RESTORE ALL DEFAULTS: restores the accessibility preferences too', () => {
    const motion = findRow(panel.element, 'Reduced motion').querySelector('button');
    motion?.click();
    const captions = findRow(panel.element, 'Speech captions').querySelector('button');
    captions?.click();
    expect(getAccessibilityState().motion).toBe('Reduced');
    expect(getAccessibilityState().captions).toBe(false);

    const reset = Array.from(panel.element.querySelectorAll('button'))
      .find((button) => button.textContent === 'Restore all defaults');
    if (!reset) throw new Error('no reset button');
    reset.click();

    expect(getAccessibilityState().motion).toBe('System');
    expect(getAccessibilityState().captions).toBe(true);
    expect(isReducedMotion()).toBe(false);
    expect(isCaptionsEnabled()).toBe(true);
  });
});
