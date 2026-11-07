/**
 * The level-scaled attribute budget — the maths behind in-game spending.
 *
 * WHAT THIS GUARDS
 * ----------------
 * The budget is STATELESS: `budget = baseTotal(archetype) + 15 + 5·(level−1)`
 * and `unspent = budget − total(allocation)`, both pure functions of data the
 * server already stores. A persisted balance would be the obvious alternative
 * and the wrong one — two writes of one truth drift, and there is no migration
 * for a balance that forgot why it grew. These tests pin the re-read property
 * instead: the SAME allocation validates as authoritative at every level the
 * formula says it may, and never at one point above.
 *
 * MUTATION-CHECKED: replacing the level term with a flat 15, or capping at the
 * creation budget, fails `grows exactly five per level` and the level-3 cases.
 */

import { describe, expect, it } from 'vitest';
import {
  FRONTIER_ARCHETYPES,
  FRONTIER_ARCHETYPE_IDS,
  FRONTIER_ATTRIBUTE_POINTS,
  FRONTIER_ATTRIBUTE_POINTS_PER_LEVEL,
  attributeBudgetForLevel,
  attributePointsUnspent,
  getRemainingAttributePoints,
  resolveAuthoritativeCharacter,
  type FrontierAttributeAllocation,
} from '@shared/contracts';

function plus(allocation: FrontierAttributeAllocation, stat: 'strength', n: number): FrontierAttributeAllocation {
  return { ...allocation, strength: allocation.strength + n };
}

describe('attributeBudgetForLevel', () => {
  it('at level 1 the budget is the authored base plus exactly the creation points', () => {
    for (const id of FRONTIER_ARCHETYPE_IDS) {
      const base = FRONTIER_ARCHETYPES[id].baseAllocation;
      const baseTotal = base.strength + base.dexterity + base.vitality + base.energy;
      expect(attributeBudgetForLevel(id, 1)).toBe(baseTotal + FRONTIER_ATTRIBUTE_POINTS);
    }
  });

  it('grows exactly five per level after level 1 — and a level below 1 is level 1', () => {
    const id = 'vanguard';
    const base = attributeBudgetForLevel(id, 1);
    expect(base + FRONTIER_ATTRIBUTE_POINTS_PER_LEVEL).toBe(attributeBudgetForLevel(id, 2));
    expect(base + FRONTIER_ATTRIBUTE_POINTS_PER_LEVEL * 9).toBe(attributeBudgetForLevel(id, 10));
    // A level of 0 or −3 reaches the same budget as level 1: the formula is a
    // floor over the level axis, not a place a bad record turns into free points.
    expect(attributeBudgetForLevel(id, 0)).toBe(base);
    expect(attributeBudgetForLevel(id, -3)).toBe(base);
    // A fractional level is a level the store cannot hold; it floors like the
    // level axis itself rather than granting 4.5 points.
    expect(attributeBudgetForLevel(id, 2.9)).toBe(attributeBudgetForLevel(id, 2));
  });
});

describe('attributePointsUnspent', () => {
  it('a fresh character still holds its free points — the base sheet is the class floor, not the finished sheet', () => {
    // The archetypes ship a PRE-ALLOCATED base (vanguard totals 60); the
    // creation allocator moves points within it and autoFill adds the fifteen
    // free points on top. A transfer-only character therefore never APPLIED
    // its free points, and the in-game sheet must offer them exactly like the
    // creation screen would have: +5·3 free for the archetype-owning sheet.
    for (const id of FRONTIER_ARCHETYPE_IDS) {
      expect(attributePointsUnspent(id, FRONTIER_ARCHETYPES[id].baseAllocation, 1)).toBe(FRONTIER_ATTRIBUTE_POINTS);
    }
  });

  it('unspent is the level budget minus the TOTAL allocation, recomputed from stored state', () => {
    const base = FRONTIER_ARCHETYPES.vanguard.baseAllocation;
    // Vanguard base total = 20 + 10 + 22 + 8 = 60. A character that moved ten
    // of its level-earned points into strength at level 3 (budget 60 + 15 + 10
    // = 85) holds every point it did not move: the plus 15−10.
    const sheet = plus(base, 'strength', 10);
    expect(attributePointsUnspent('vanguard', sheet, 3)).toBe(15);
    // ...and at level 9 the six remaining level-ups have landed on it: budget
    // 60 + 15 + 40 = 115, total stays 70 → 45 unspent.
    expect(attributePointsUnspent('vanguard', sheet, 9)).toBe(45);
  });

  it('never returns negative — an allocation above budget reads as ZERO to spend, not a debt', () => {
    const base = FRONTIER_ARCHETYPES.vanguard.baseAllocation;
    expect(attributePointsUnspent('vanguard', plus(base, 'strength', 999), 1)).toBe(0);
  });
});

describe('resolveAuthoritativeCharacter with a level', () => {
  const base = FRONTIER_ARCHETYPES.vanguard.baseAllocation;
  const sheetAt = (n: number): FrontierAttributeAllocation => plus(base, 'strength', n);

  it('accepts every authored base sheet at ANY level a server could record', () => {
    for (const id of FRONTIER_ARCHETYPE_IDS) {
      for (const level of [1, 7, 40]) {
        const resolved = resolveAuthoritativeCharacter({
          archetypeId: id,
          allocation: FRONTIER_ARCHETYPES[id].baseAllocation,
          level,
        });
        expect(resolved, `${id} at level ${level}`).not.toBeNull();
      }
    }
  });

  it('admits exactly the points the level budget says, and refuses one more', () => {
    // Vanguard base total = 60. Level 1 budget = 60 + 15 = 75: a sheet with
    // fifteen free points applied lands at exactly 75, and one at 76 is forged.
    const base = FRONTIER_ARCHETYPES.vanguard.baseAllocation;
    expect(resolveAuthoritativeCharacter({ archetypeId: 'vanguard', allocation: plus(base, 'strength', 15), level: 1 })).not.toBeNull();
    expect(resolveAuthoritativeCharacter({ archetypeId: 'vanguard', allocation: plus(base, 'strength', 16), level: 1 })).toBeNull();
    // Level 2 = +5 · (2−1) = 80; level 3 = 85 — one option opens per level.
    expect(resolveAuthoritativeCharacter({ archetypeId: 'vanguard', allocation: plus(base, 'strength', 20), level: 2 })).not.toBeNull();
    expect(resolveAuthoritativeCharacter({ archetypeId: 'vanguard', allocation: plus(base, 'strength', 21), level: 2 })).toBeNull();
    expect(resolveAuthoritativeCharacter({ archetypeId: 'vanguard', allocation: plus(base, 'strength', 25), level: 3 })).not.toBeNull();
    expect(resolveAuthoritativeCharacter({ archetypeId: 'vanguard', allocation: plus(base, 'strength', 26), level: 3 })).toBeNull();
  });

  it('WITHOUT a level the default creation cap is unchanged — forged totals still refuse', () => {
    // The pre-spend contract, pinned in AuthoritativeCharacter.test.ts, must
    // not have widened: a level-less call validates exactly as before.
    expect(resolveAuthoritativeCharacter({ archetypeId: 'vanguard', allocation: sheetAt(999) })).toBeNull();
    expect(getRemainingAttributePoints(sheetAt(999))).toBe(0);
    // And an authored sheet STILL resolves on the default path.
    expect(resolveAuthoritativeCharacter({ archetypeId: 'vanguard', allocation: base })).not.toBeNull();
  });
});
