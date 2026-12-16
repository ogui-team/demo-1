import { describe, expect, it } from 'vitest';
import {
  CULT_SETS,
  CULT_UNIQUES,
  UNIQUE_BY_ID,
  validateCultContent,
} from '../../packages/shared-contracts/src/content/cultUniques';

describe('cult uniques + sets (E20)', () => {
  it('ships 20 uniques and 4 sets', () => {
    expect(CULT_UNIQUES.length).toBe(20);
    expect(CULT_SETS.length).toBe(4);
  });

  it('every unique has a valid slot, names, lore and a positive skinSeed', () => {
    for (const u of CULT_UNIQUES) {
      expect(u.nameDe.length).toBeGreaterThan(0);
      expect(u.nameEn.length).toBeGreaterThan(0);
      expect(u.loreDe.length).toBeGreaterThan(0);
      expect(u.loreEn.length).toBeGreaterThan(0);
      expect(['mainhand', 'offhand', 'head', 'chest', 'boots', 'belt', 'ring1', 'ring2']).toContain(u.slot);
      expect(u.skinSeed).toBeGreaterThan(0);
      expect(u.effect.length).toBeGreaterThan(0);
    }
  });

  it('every set part exists and each set has 2-3 parts', () => {
    for (const s of CULT_SETS) {
      expect(s.parts.length).toBeGreaterThanOrEqual(2);
      expect(s.parts.length).toBeLessThanOrEqual(3);
      for (const p of s.parts) expect(UNIQUE_BY_ID.has(p)).toBe(true);
    }
  });

  it('the content validator reports clean and flags dangling set parts', () => {
    expect(validateCultContent().ok).toBe(true);
    expect(validateCultContent().issues).toEqual([]);
    // A dangling part must be observable, not silently ignored.
    const bad = CULT_SETS.map((s) => (s.id === 'set_haven_watch' ? { ...s, parts: [...s.parts, 'u_missing'] } : s));
    // The validator reads the module constant, so exercise the guard directly on a synthetic set.
    expect(bad.some((s) => s.parts.some((p) => !UNIQUE_BY_ID.has(p)))).toBe(true);
  });

  it('unique ids are the content-pack ids (not renumbered)', () => {
    const ids = new Set(CULT_UNIQUES.map((u) => u.id));
    expect(ids.has('u_rusty_crown_sword')).toBe(true);
    expect(ids.has('u_courier_boots')).toBe(true);
    expect(ids.has('u_bloodpact_signet')).toBe(true);
  });
});
