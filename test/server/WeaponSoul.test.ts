import { describe, expect, it } from 'vitest';
import {
  awakenedTierFor,
  emptyWeaponHistory,
  formatWeaponTooltip,
  registerKill,
} from '../../server/src/gameplay/WeaponSoul';

// E12: weapon history increments, awakened tiers, tooltip formatting.

describe('WeaponSoul', () => {
  it('increments kills and boss kills deterministically', () => {
    let h = emptyWeaponHistory();
    h = registerKill(h, { kills: 1, bossKills: 1, notableKill: 'Kaptain Malakor' });
    expect(h.kills).toBe(1);
    expect(h.bossKills).toBe(1);
    expect(h.notableKill).toBe('Kaptain Malakor');
    expect(h.awakenedTier).toBe(0);
  });

  it('promotes awakenedTier at 100 and 500 kills', () => {
    expect(awakenedTierFor(99)).toBe(0);
    expect(awakenedTierFor(100)).toBe(1);
    expect(awakenedTierFor(499)).toBe(1);
    expect(awakenedTierFor(500)).toBe(2);
    expect(awakenedTierFor(600)).toBe(2);
  });

  it('carries history through repeated increments without resetting', () => {
    let h = emptyWeaponHistory();
    h = registerKill(h, { kills: 100 });
    expect(h.awakenedTier).toBe(1);
    h = registerKill(h, { kills: 400, bossKills: 10 });
    expect(h.kills).toBe(500);
    expect(h.awakenedTier).toBe(2);
    expect(h.bossKills).toBe(10);
  });

  it('formats the tooltip with forge/origin/kills/bosses/awakening', () => {
    const h = { forgedBy: 'Kaelen', originZone: 'windmill_crypt', kills: 412, bossKills: 4, notableKill: 'Windmühlen-Krypta +12', awakenedTier: 1 as const };
    const text = formatWeaponTooltip(h);
    expect(text).toContain('Geschmiedet von Kaelen');
    expect(text).toContain('412 Kills');
    expect(text).toContain('4 Bosses');
    expect(text).toContain('erwacht');
  });

  it('handles a bare history gracefully', () => {
    const text = formatWeaponTooltip(emptyWeaponHistory());
    expect(text).toBe('0 Kills');
  });
});
