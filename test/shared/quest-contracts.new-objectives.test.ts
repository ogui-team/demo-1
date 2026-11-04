/**
 * Quest objective kinds: `reach-zone` and `have-item`.
 *
 * THE GUARD THIS FILE IS
 * ------------------------
 * The `QuestObjective` union is what stops a content author from shipping a
 * quest that can never complete. Adding a kind here must not silently break
 * the completion arithmetic or the fresh-progress builder, and an objective
 * the runtime does not understand must remain unrepresentable at the type
 * level.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  areObjectivesComplete,
  createInitialQuestProgress,
  FrontierQuestRuntime,
  type QuestDefinition,
  type QuestObjective,
} from '@shared/contracts';

const reachZone: QuestObjective = { kind: 'reach-zone', zoneId: 'verdant-hollow', required: 1 };
const haveItem: QuestObjective = { kind: 'have-item', itemId: 'consumable_health_potion', count: 3 };

const definition: QuestDefinition = {
  id: 'quest_new_objectives',
  title: 'New conditions',
  summary: 'reach-zone plus have-item',
  giverNpcId: 'npc_smith',
  cadence: 'once',
  objectives: [reachZone, haveItem],
  rewards: { gold: 10, items: [], weaponPlusTierSteps: 0, xp: 50 },
  tier: 1,
  chains: false,
};

describe('reach-zone objective', () => {
  it('is incomplete until the required arrivals are counted', () => {
    const counts = [0, 0];
    expect(areObjectivesComplete(definition, counts)).toBe(false);

    const arrived = [1, 0];
    expect(areObjectivesComplete(definition, arrived)).toBe(false); // item still missing

    const done = [1, 3];
    expect(areObjectivesComplete(definition, done)).toBe(true);
  });

  it('clamps above the target so a surplus never reads as incomplete', () => {
    const over = [5, 3];
    expect(areObjectivesComplete(definition, over)).toBe(true);
  });
});

describe('have-item objective', () => {
  it('is incomplete until the required count is held', () => {
    const counts = [1, 2];
    expect(areObjectivesComplete(definition, counts)).toBe(false);

    const done = [1, 3];
    expect(areObjectivesComplete(definition, done)).toBe(true);
  });
});

describe('createInitialQuestProgress', () => {
  it('starts every objective at zero, one count per objective', () => {
    const progress = createInitialQuestProgress(definition);
    expect(progress.counts).toEqual([0, 0]);
    expect(progress.counts.length).toBe(definition.objectives.length);
  });
});

describe('recordReachZone', () => {
  const now = () => 1_000_000_000_000;

  function makeRuntime(): FrontierQuestRuntime {
    return new FrontierQuestRuntime({
      now,
      canAfford: () => true,
      spendGold: () => true,
      creditItem: () => true,
      grantPlusTierSteps: () => true,
      grantXp: () => undefined,
      enableLogging: false,
    });
  }

  it('advances a reach-zone objective on arrival', () => {
    const runtime = makeRuntime();
    runtime.registerQuest(definition);
    runtime.accept('p1', 'quest_new_objectives');

    runtime.recordReachZone('p1', 'verdant-hollow');
    const views = runtime.getState('p1');
    const obj = views.find((v) => v.id === 'quest_new_objectives')!.objectives[0];
    expect(obj.current).toBe(1);
    expect(obj.complete).toBe(true);

    // Idempotent: re-arriving does not over-count beyond required.
    runtime.recordReachZone('p1', 'verdant-hollow');
    expect(runtime.getState('p1')[0].objectives[0].current).toBe(1);
  });

  it('does not credit a different zone', () => {
    const runtime = makeRuntime();
    runtime.registerQuest(definition);
    runtime.accept('p1', 'quest_new_objectives');

    runtime.recordReachZone('p1', 'somewhere-else');
    expect(runtime.getState('p1')[0].objectives[0].current).toBe(0);
  });
});
