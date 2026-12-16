import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GLIDER_CONFIG,
  canActivateGlider,
  isGlideCorridorPlausible,
  stepGlide,
} from '../../packages/shared-contracts/src/social/glider';
import { GlideService } from '../../server/src/gameplay/GlideService';

// E11: glider activation (>= 2.5 m), auto-close on ground/water/stamina, and the
// anti-cheat corridor (no false rubber-bands while sailing).

const config = DEFAULT_GLIDER_CONFIG;

describe('glider contracts', () => {
  it('activates only at/above 2.5 m with stamina and not already gliding', () => {
    expect(canActivateGlider({ heightAboveGroundM: 2.4, isGliding: false, stamina: 10, config })).toBe(false);
    expect(canActivateGlider({ heightAboveGroundM: 2.5, isGliding: false, stamina: 10, config })).toBe(true);
    expect(canActivateGlider({ heightAboveGroundM: 30, isGliding: true, stamina: 10, config })).toBe(false);
    expect(canActivateGlider({ heightAboveGroundM: 30, isGliding: false, stamina: 0, config })).toBe(false);
  });

  it('auto-closes on ground/water/stamina and drains stamina while gliding', () => {
    const start = { isGliding: true, sinkRateMs: config.sinkRateMsMin, forwardSpeedMs: 17, timeMs: 0, staminaRemaining: 100 };
    const ground = stepGlide(start, { heightAboveGroundM: 0.2, stamina: 100, pressed: true, water: false }, 50, config);
    expect(ground.isGliding).toBe(false);
    const water = stepGlide(start, { heightAboveGroundM: 50, stamina: 100, pressed: true, water: true }, 50, config);
    expect(water.isGliding).toBe(false);
    const drained = stepGlide(start, { heightAboveGroundM: 50, stamina: 1, pressed: true, water: false }, 2000, config);
    expect(drained.isGliding).toBe(false);
    // still in the air with stamina -> keeps gliding, stamina decreases
    const ok = stepGlide(start, { heightAboveGroundM: 50, stamina: 100, pressed: true, water: false }, 1000, config);
    expect(ok.isGliding).toBe(true);
    expect(ok.staminaRemaining).toBeCloseTo(100 - config.staminaPerSecond, 5);
  });

  it('accepts a realistic glide corridor and rejects impossible speeds', () => {
    expect(isGlideCorridorPlausible({ verticalDeltaM: -2.5, horizontalDeltaM: 17, dtMs: 1000 })).toBe(true);
    expect(isGlideCorridorPlausible({ verticalDeltaM: -50, horizontalDeltaM: 17, dtMs: 1000 })).toBe(false);
  });
});

describe('GlideService', () => {
  function fakeWorld() {
    const state = new Map<string, { heightAboveGroundM: number; stamina: number; isGliding: boolean }>();
    return {
      state,
      ports: {
        getPlayerState: (id: string) => state.get(id) ?? null,
        setPlayerGlide: (id: string, s: unknown) => {
          const cur = state.get(id);
          if (cur) state.set(id, { ...cur, isGliding: (s as { isGliding: boolean }).isGliding });
          return true;
        },
        now: () => Date.now(),
        newId: () => 'id',
      },
    };
  }

  it('opens a glider above the height and closes it on tick when landed', () => {
    const world = fakeWorld();
    world.state.set('p1', { heightAboveGroundM: 40, stamina: 100, isGliding: false });
    const service = new GlideService(world.ports);
    const opened = service.tryOpen('p1', true, 0);
    expect(opened.ok).toBe(true);
    expect(opened.state?.isGliding).toBe(true);
    // tick while high -> still gliding
    service.tick('p1', 1000, false, 1000);
    expect(world.state.get('p1')!.isGliding).toBe(true);
    // tick near the ground -> auto-close
    world.state.set('p1', { heightAboveGroundM: 0.1, stamina: 100, isGliding: true });
    service.tick('p1', 1000, false, 2000);
    expect(world.state.get('p1')!.isGliding).toBe(false);
  });

  it('refuses to open below the activation height', () => {
    const world = fakeWorld();
    world.state.set('p1', { heightAboveGroundM: 1, stamina: 100, isGliding: false });
    const service = new GlideService(world.ports);
    expect(service.tryOpen('p1', true, 0).reason).toBe('below_activation_height');
  });
});
