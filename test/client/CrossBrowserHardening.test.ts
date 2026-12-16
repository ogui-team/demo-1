import { describe, expect, it } from 'vitest';
import {
  AudioUnlock,
  ContextLossTracker,
  UI_SCALE_MAX,
  UI_SCALE_MIN,
  attachContextLossHandlers,
  clampUiScale,
  isHighContrastActive,
} from '../../client/src/2-systems/render/CrossBrowserHardening';

describe('CrossBrowserHardening (E21)', () => {
  it('tracks loss/restored and settles back to running', () => {
    const t = new ContextLossTracker();
    expect(t.state.status).toBe('running');
    t.markLost();
    expect(t.state.status).toBe('lost');
    expect(t.state.losses).toBe(1);
    t.markLost(); // idempotent while already lost
    expect(t.state.losses).toBe(1);
    t.markRestored();
    expect(t.state.status).toBe('restored');
    t.settle();
    expect(t.state.status).toBe('running');
  });

  it('wires the canvas listeners and removes them on teardown', () => {
    const listeners: Record<string, Array<EventListener>> = {};
    const canvas = {
      addEventListener: (t: string, fn: EventListener) => { (listeners[t] ??= []).push(fn); },
      removeEventListener: (t: string, fn: EventListener) => {
        listeners[t] = (listeners[t] ?? []).filter((x) => x !== fn);
      },
    };
    let lost = 0;
    let restored = 0;
    const teardown = attachContextLossHandlers(canvas, {
      onLost: () => { lost += 1; },
      onRestored: () => { restored += 1; },
    });
    expect(listeners['webglcontextlost']?.length).toBe(1);
    // Simulate the browser event (preventDefault is called, so restorable).
    listeners['webglcontextlost']![0]!({ preventDefault: () => undefined } as Event);
    expect(lost).toBe(1);
    listeners['webglcontextrestored']![0]!({} as Event);
    expect(restored).toBe(1);
    teardown();
    expect(listeners['webglcontextlost']?.length ?? 0).toBe(0);
  });

  it('unlocks audio on the first gesture only', () => {
    const a = new AudioUnlock();
    let calls = 0;
    const unlock = () => { calls += 1; };
    a.onGesture(unlock);
    a.onGesture(unlock);
    expect(calls).toBe(1);
    expect(a.isUnlocked).toBe(true);
  });

  it('clamps UI scale to 85-125% and treats non-finite as 1', () => {
    expect(clampUiScale(0.5)).toBe(UI_SCALE_MIN);
    expect(clampUiScale(2)).toBe(UI_SCALE_MAX);
    expect(clampUiScale(1.1)).toBe(1.1);
    expect(clampUiScale(Number.NaN)).toBe(1);
    expect(clampUiScale(Infinity)).toBe(UI_SCALE_MAX);
  });

  it('reports high-contrast only when explicitly enabled', () => {
    expect(isHighContrastActive({ highContrast: true })).toBe(true);
    expect(isHighContrastActive({ highContrast: false })).toBe(false);
    expect(isHighContrastActive({})).toBe(false);
  });
});
