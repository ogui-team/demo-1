/**
 * Gathering / production skills — nodes, level gates, XP, respawn.
 *
 * THE GUARD THIS FILE IS
 * ------------------------
 * The XP-to-level curve is monotonic, a node's `levelRequired` gates who
 * can gather it, a successful gather yields the node's items plus XP (and
 * levels up when the curve is crossed), and a node stays on cooldown for
 * `respawnMs` before it can be gathered again. Five skills only.
 */

import { describe, expect, it } from 'vitest';
import {
  createGatheringState,
  gather,
  getProgress,
  GATHERING_SKILL_IDS,
  isGatheringSkillId,
  levelForXP,
  xpForGather,
  xpForLevel,
  type ResourceNode,
} from '@shared/contracts';

const TREE: ResourceNode = {
  id: 'node_oak_1',
  x: 100,
  z: 200,
  skillId: 'woodcutting',
  levelRequired: 5,
  respawnMs: 60_000,
  yields: [{ itemId: 'log_oak', count: 3 }],
};

const COPPER: ResourceNode = {
  id: 'node_copper_1',
  x: 0,
  z: 0,
  skillId: 'mining',
  levelRequired: 1,
  respawnMs: 30_000,
  yields: [{ itemId: 'ore_copper', count: 1 }, { itemId: 'ore_copper', count: 1 }],
};

const now = () => 1_000_000_000_000;

describe('skills', () => {
  it('is exactly five gathering skill ids, import-free', () => {
    expect(GATHERING_SKILL_IDS).toEqual([
      'woodcutting',
      'mining',
      'fishing',
      'cooking',
      'crafting',
    ]);
    for (const id of GATHERING_SKILL_IDS) expect(isGatheringSkillId(id)).toBe(true);
    expect(isGatheringSkillId('smithing')).toBe(false);
  });
});

describe('XP curve', () => {
  it('is monotonic: each level costs more than the last', () => {
    let previous = 0;
    for (let level = 1; level <= 100; level += 1) {
      const cost = xpForLevel(level);
      expect(cost).toBeGreaterThanOrEqual(previous);
      previous = cost;
    }
    expect(xpForLevel(1)).toBe(0);
    expect(xpForLevel(2)).toBeGreaterThan(xpForLevel(1));
    expect(xpForLevel(10)).toBeGreaterThan(xpForLevel(9));
  });

  it('levelForXP inverts xpForLevel and is monotonic', () => {
    let previous = 0;
    for (let xp = 0; xp <= 50_000; xp += 500) {
      const level = levelForXP(xp);
      expect(level).toBeGreaterThanOrEqual(previous);
      previous = level;
    }
    expect(levelForXP(0)).toBe(1);
    expect(levelForXP(99)).toBe(1);
    expect(levelForXP(100)).toBe(2);
    expect(levelForXP(xpForLevel(50))).toBe(50);
  });
});

describe('gathering', () => {
  it('grants the node yields and XP to a qualified player', () => {
    const state = createGatheringState([COPPER]);
    const { result, nextState } = gather(state, 'p1', COPPER.id, now());
    expect(result.ok).toBe(true);
    expect(result.yields).toEqual([{ itemId: 'ore_copper', count: 1 }, { itemId: 'ore_copper', count: 1 }]);
    expect(result.xpGained).toBe(xpForGather(COPPER));
    expect(result.level).toBe(1);

    const progress = getProgress(nextState, 'p1', 'mining');
    expect(progress.experience).toBe(xpForGather(COPPER));
    expect(progress.level).toBe(1);
  });

  it('levels up when gathered XP crosses the curve', () => {
    const state = createGatheringState([COPPER]);
    const start = now();
    let current = state;
    for (let i = 0; i < 4; i += 1) {
      const { result, nextState } = gather(
        current,
        'p1',
        COPPER.id,
        start + i * COPPER.respawnMs,
      );
      expect(result.ok).toBe(true);
      current = nextState;
    }
    const progress = getProgress(current, 'p1', 'mining');
    expect(progress.level).toBe(2);
    expect(progress.experience).toBe(120);
  });

  it('levelRequired gates the node: too low is refused', () => {
    const state = createGatheringState([TREE]);
    const { result } = gather(state, 'p1', TREE.id, now());
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('level-too-low');
    expect(result.yields).toEqual([]);
    expect(result.xpGained).toBe(0);
  });

  it('refuses an unknown node', () => {
    const state = createGatheringState([TREE]);
    const { result } = gather(state, 'p1', 'node_does_not_exist', now());
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('unknown-node');
  });

  it('puts the node on cooldown for respawnMs, then it respawns', () => {
    const state = createGatheringState([COPPER]);
    const start = now();

    const first = gather(state, 'p1', COPPER.id, start);
    expect(first.result.ok).toBe(true);

    const still = gather(first.nextState, 'p1', COPPER.id, start);
    expect(still.result.ok).toBe(false);
    expect(still.result.reason).toBe('node-on-cooldown');

    const notYet = gather(first.nextState, 'p1', COPPER.id, start + COPPER.respawnMs - 1);
    expect(notYet.result.ok).toBe(false);

    const again = gather(first.nextState, 'p1', COPPER.id, start + COPPER.respawnMs);
    expect(again.result.ok).toBe(true);
    expect(again.result.yields).toEqual(COPPER.yields);
  });
});
