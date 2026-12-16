import { describe, expect, it } from 'vitest';
import {
  AFFIXES,
  MYTHIC_TIER_MAX,
  MYTHIC_TIER_MIN,
  isValidAffix,
  isValidTier,
  isoWeekId,
  mythicGoldRate,
  mythicHpScale,
  recordRun,
  sortLeaderboard,
  weeklyAffixes,
} from '../../server/src/gameplay/MythicService';

// E9: mythic tiers 1..30, weekly affix rotation, deterministic scaling, leaderboard.

describe('MythicService tiers', () => {
  it('pins the 1..30 range', () => {
    expect(MYTHIC_TIER_MIN).toBe(1);
    expect(MYTHIC_TIER_MAX).toBe(30);
    expect(isValidTier(1)).toBe(true);
    expect(isValidTier(30)).toBe(true);
    expect(isValidTier(0)).toBe(false);
    expect(isValidTier(31)).toBe(false);
    expect(isValidTier(1.5)).toBe(false);
  });

  it('scales deterministically and stays bounded', () => {
    expect(mythicHpScale(1)).toBe(1);
    expect(mythicHpScale(30)).toBeCloseTo(1 + 29 * 0.15, 6);
    expect(mythicGoldRate(30)).toBeGreaterThan(1);
    // no tier below 1 inflates
    expect(mythicHpScale(0)).toBe(1);
  });
});

describe('MythicService affix rotation', () => {
  it('returns the four affixes across the rotation and is stable per week', () => {
    expect(AFFIXES.length).toBe(4);
    const date = new Date('2026-12-16T12:00:00Z');
    const rotation = weeklyAffixes(date, 4);
    expect(rotation.affixes.length).toBe(4);
    expect(new Set(rotation.affixes).size).toBe(4);
    expect(rotation.affixes.every((a) => AFFIXES.includes(a))).toBe(true);
    // stable: same week -> same affixes
    const again = weeklyAffixes(date, 4);
    expect(again.affixes).toEqual(rotation.affixes);
    // a different week has a different rotation key (affixes themselves may coincide)
    const other = weeklyAffixes(new Date('2027-01-15T12:00:00Z'), 4);
    expect(other.weekId).not.toBe(rotation.weekId);
    expect(other.affixes.length).toBe(4);
  });

  it('exposes a deterministic week id', () => {
    expect(isoWeekId(new Date('2026-01-05T00:00:00Z'))).toMatch(/^\d{4}-W\d{2}$/);
    expect(isValidAffix('blood_moon')).toBe(true);
    expect(isValidAffix('nope')).toBe(false);
  });
});

describe('MythicService records', () => {
  it('records clears and sorts the leaderboard by clears then tier then time', () => {
    let r1: ReturnType<typeof recordRun> = { playerId: 'p1', bestTier: 0, clears: 0, lastClearAt: 0 };
    let r2: ReturnType<typeof recordRun> = { playerId: 'p2', bestTier: 0, clears: 0, lastClearAt: 0 };
    r1 = recordRun(r1, 'p1', 15, 100);
    r2 = recordRun(r2, 'p2', 10, 200);
    r1 = recordRun(r1, 'p1', 20, 300);
    const board = sortLeaderboard([r1, r2]);
    expect(board[0].playerId).toBe('p1'); // more clears and higher tier
    expect(board[0].bestTier).toBe(20);
    // tie on clears/tier -> older lastClearAt first
    const tied = sortLeaderboard([
      { playerId: 'x', bestTier: 20, clears: 5, lastClearAt: 500 },
      { playerId: 'y', bestTier: 20, clears: 5, lastClearAt: 100 },
    ]);
    expect(tied[0].playerId).toBe('y');
  });
});
