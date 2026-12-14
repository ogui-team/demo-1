// G3-T1 — seeded spawn variation + risk modifiers (pure logic + session stamp).

import { describe, expect, it } from 'vitest';

import {
  dungeonRunModifierFor,
  selectSeededSpawnSubset,
  rankForClearTime,
} from '@shared/contracts';

describe('dungeon run modifiers', () => {
  it('normal entry is always NORMAL; risk picks by seed parity deterministically', () => {
    expect(dungeonRunModifierFor(false, 2)).toBe('NORMAL');
    expect(dungeonRunModifierFor(false, 3)).toBe('NORMAL');
    expect(dungeonRunModifierFor(true, 2)).toBe('CURSED_STORM');
    expect(dungeonRunModifierFor(true, 3)).toBe('ELITE_SURGE');
    expect(dungeonRunModifierFor(true, 2)).toBe(dungeonRunModifierFor(true, 2));
  });
});

describe('selectSeededSpawnSubset', () => {
  it('is deterministic for a seed and varies across seeds', () => {
    const a = selectSeededSpawnSubset(8, 42, 0.5);
    const b = selectSeededSpawnSubset(8, 42, 0.5);
    expect(a).toEqual(b);
    expect(a).toHaveLength(4);

    const variants = new Set<string>();
    for (let seed = 1; seed <= 12; seed++) {
      variants.add(selectSeededSpawnSubset(8, seed, 0.5).join(','));
    }
    expect(variants.size).toBeGreaterThan(6);
  });

  it('keeps indices in range, sorted, and at least one when candidates exist', () => {
    for (const seed of [0, 1, 7, 999]) {
      const picked = selectSeededSpawnSubset(5, seed, 0.5);
      expect(picked.length).toBeGreaterThanOrEqual(1);
      for (const i of picked) {
        expect(i).toBeGreaterThanOrEqual(0);
        expect(i).toBeLessThan(5);
      }
      expect([...picked].sort((x, y) => x - y)).toEqual(picked);
    }
    expect(selectSeededSpawnSubset(0, 42, 0.5)).toEqual([]);
  });
});

describe('rankForClearTime', () => {
  it('bands by par fractions', () => {
    // sunwell_catacombs par = 480_000.
    expect(rankForClearTime(200_000, 'sunwell_catacombs')).toBe('S');
    expect(rankForClearTime(300_000, 'sunwell_catacombs')).toBe('A');
    expect(rankForClearTime(470_000, 'sunwell_catacombs')).toBe('B');
    expect(rankForClearTime(900_000, 'sunwell_catacombs')).toBe('C');
    expect(rankForClearTime(100_000, 'unknown_dungeon')).toBe('S');
  });
});
