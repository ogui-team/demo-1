import { describe, expect, it } from 'vitest';
import {
  canOpenGlider,
  formatStamina,
  GLIDER_LAUNCH_HINT,
  reduceGliderView,
} from '../../client/src/2-systems/gameplay/systems/feel/GliderClientView';

const gliding = {
  isGliding: true,
  sinkRateMs: -0.5,
  forwardSpeedMs: 12,
  timeMs: 1000,
  staminaRemaining: 64,
};

describe('GliderClientView (E11 client visibility)', () => {
  it('shows the launch hint when holding the key on the ground', () => {
    const v = reduceGliderView(null, { holdingLaunchKey: true });
    expect(v.showLaunchHint).toBe(true);
    expect(v.hudText).toBe(GLIDER_LAUNCH_HINT);
    expect(v.isGliding).toBe(false);
  });

  it('shows glide status + stamina while gliding', () => {
    const v = reduceGliderView(gliding, { holdingLaunchKey: false });
    expect(v.isGliding).toBe(true);
    expect(v.staminaText).toBe('64%');
    expect(v.showLaunchHint).toBe(false);
  });

  it('hides the HUD when idle without the key', () => {
    const v = reduceGliderView(null, { holdingLaunchKey: false });
    expect(v.hudText).toBe('');
    expect(v.staminaText).toBeNull();
  });

  it('clamps stamina display to 0-100', () => {
    expect(formatStamina(-5)).toBe('0%');
    expect(formatStamina(140)).toBe('100%');
  });

  it('allows opening only above 2 m with the key released and not already gliding', () => {
    expect(canOpenGlider(null, 2.5, true)).toBe(true);
    expect(canOpenGlider(null, 1.9, true)).toBe(false); // below 2 m
    expect(canOpenGlider(null, 3, false)).toBe(false); // key still held
    expect(canOpenGlider(gliding, 3, true)).toBe(false); // already gliding
  });
});
