// @vitest-environment happy-dom
//
// THE ADAPTIVE-RESOLUTION ROW
// ===========================
//
// A7 built the adaptive-resolution API on the render pipeline and asked this
// panel to reach it. That makes this panel the control's READER, and the rule
// that governs it is the one this panel has been held to all along: a
// control that changes nothing reads as a working preference.
//
// So every case here asserts the CALL, not the label.
//
// There is one interaction worth a test of its own. The pipeline REFUSES the
// Auto/Off call while a manual pin is held, because a pin is an explicit
// instruction. If the panel did not release the pin first, a player who had
// dragged the scale slider and then chose "Off" would watch the control do
// nothing at all — and the manual override and the Auto mode would be
// contradicting each other on screen.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  state: { current: null as unknown },
  setEnabled: vi.fn(),
  setManual: vi.fn(),
}));

vi.mock('@engine/2-systems/render/PS1RenderingPipeline', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/2-systems/render/PS1RenderingPipeline')>();
  return {
    ...actual,
    setActiveAdaptiveQualityEnabled: (enabled: boolean) => {
      mocks.setEnabled(enabled);
      return true;
    },
    setActiveManualResolutionScale: (scale: number | null) => {
      mocks.setManual(scale);
      return true;
    },
    getActiveAdaptiveQualityState: () => mocks.state.current,
  };
});

import { SettingsPanel } from '@engine/4-runtime/ui/SettingsPanel';
import { RENDER_PERFORMANCE_BUDGETS } from '@engine/1-kernel/core/PerformanceBudgets';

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

/** A live pipeline's state, as the API would report it. */
function fakeState(overrides: Record<string, unknown> = {}): unknown {
  return {
    enabled: true,
    authority: 'auto',
    scale: 0.5,
    minScale: 0.35,
    maxScale: 0.75,
    targetFrameMs: 16.67,
    frameTimeMs: 14.2,
    medianFrameTimeMs: 15.1,
    tier: 'medium',
    tierBand: { min: 0.35, max: 0.75 },
    ...overrides,
  };
}

describe('SettingsPanel — the adaptive-resolution row', () => {
  let panel: SettingsPanel | null = null;

  /**
   * Build the panel and open the Visual style tab.
   *
   * The panel is built AFTER the pipeline state is set, because the rows
   * read the pipeline when they are RENDERED: a row that is dimmed and
   * disabled is dimmed at render time, and a test that changed the pipeline
   * afterwards would be testing a repaint that this panel does not do.
   */
  function openPanel(): SettingsPanel {
    panel = new SettingsPanel();
    document.body.appendChild(panel.element);
    const tab = Array.from(panel.element.querySelectorAll('button'))
      .find((button) => button.textContent === 'Visual style');
    if (!tab) throw new Error('no Visual style tab');
    tab.click();
    return panel;
  }

  beforeEach(() => {
    window.localStorage.clear();
    mocks.state.current = fakeState();
    mocks.setEnabled.mockClear();
    mocks.setManual.mockClear();
  });

  afterEach(() => {
    panel?.destroy();
    panel?.element.remove();
    panel = null;
    window.localStorage.clear();
  });

  it('offers the adaptive-resolution controls on the Visual style tab', () => {
    const built = openPanel();
    const text = built.element.textContent ?? '';
    expect(text).toContain('Adaptive resolution');
    expect(text).toContain('Resolution scale');
  });

  it('the controls are LIVE when a render pipeline is running', () => {
    const built = openPanel();
    const button = findRow(built.element, 'Adaptive resolution').querySelector('button');
    const slider = findRow(built.element, 'Resolution scale').querySelector('input');
    expect(button?.disabled).toBe(false);
    expect(slider?.disabled).toBe(false);
  });

  it('the controls are DIMMED and DISABLED when no render pipeline is running', () => {
    // No pipeline: the module-level API answers null, and the control could
    // not do anything. A control that is visibly live and does nothing is
    // worse than one that says so.
    mocks.state.current = null;
    const built = openPanel();
    const button = findRow(built.element, 'Adaptive resolution').querySelector('button');
    const slider = findRow(built.element, 'Resolution scale').querySelector('input');
    expect(button?.disabled).toBe(true);
    expect(button?.style.opacity).toBe('0.45');
    expect(slider?.disabled).toBe(true);
    expect(slider?.style.opacity).toBe('0.45');
    expect(built.element.textContent).toContain('The render pipeline is not running');
  });

  it('a DISABLED row does not answer a click', () => {
    mocks.state.current = null;
    const built = openPanel();
    const button = findRow(built.element, 'Adaptive resolution').querySelector('button');
    button?.click();
    expect(mocks.setEnabled).not.toHaveBeenCalled();
  });

  it('choosing Auto calls the pipeline reader', () => {
    mocks.state.current = fakeState({ enabled: false });
    const built = openPanel();
    const button = findRow(built.element, 'Adaptive resolution').querySelector('button');
    button?.click();
    expect(mocks.setEnabled).toHaveBeenCalledWith(true);
  });

  it('choosing Off calls the pipeline reader', () => {
    mocks.state.current = fakeState({ enabled: true });
    const built = openPanel();
    const button = findRow(built.element, 'Adaptive resolution').querySelector('button');
    button?.click();
    expect(mocks.setEnabled).toHaveBeenCalledWith(false);
  });

  it('RELEASES the manual pin before it sets the mode, so the two cannot contradict each other', () => {
    // The pipeline refuses the Auto/Off call while a pin is held. Releasing
    // the pin first is what makes the player's choice take effect at all.
    mocks.state.current = fakeState({ enabled: true, authority: 'manual', scale: 0.8 });
    const built = openPanel();
    const button = findRow(built.element, 'Adaptive resolution').querySelector('button');
    button?.click();

    expect(mocks.setManual).toHaveBeenCalledWith(null);
    expect(mocks.setEnabled).toHaveBeenCalledWith(false);
    // ORDER, not just both: the release has to come first.
    expect(mocks.setManual.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.setEnabled.mock.invocationCallOrder[0]);
  });

  it('dragging the resolution scale calls the manual reader', () => {
    const built = openPanel();
    const slider = findRow(built.element, 'Resolution scale').querySelector('input');
    if (!slider) throw new Error('no resolution scale slider');
    slider.value = '0.75';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    expect(mocks.setManual).toHaveBeenCalledWith(0.75);
  });

  it('the slider offers exactly the range the pipeline clamps into', () => {
    // If the panel offered a wider range, the pipeline would clamp the
    // player's choice and the slider would show a value the engine is not
    // using.
    const built = openPanel();
    const slider = findRow(built.element, 'Resolution scale').querySelector('input');
    expect(slider?.min).toBe(String(RENDER_PERFORMANCE_BUDGETS.minInternalResolutionScale));
    expect(slider?.max).toBe(String(RENDER_PERFORMANCE_BUDGETS.maxInternalResolutionScale));
  });

  it('the description says who owns the scale, so the row cannot lie', () => {
    mocks.state.current = fakeState({ enabled: true, authority: 'manual', scale: 0.8 });
    const built = openPanel();
    const row = findRow(built.element, 'Adaptive resolution');
    expect(row.textContent).toContain('manual override');

    mocks.state.current = fakeState({ enabled: true, authority: 'auto' });
    const second = openPanel();
    const autoRow = findRow(second.element, 'Adaptive resolution');
    expect(autoRow.textContent).toContain('the loop moves the internal resolution');
  });
});
