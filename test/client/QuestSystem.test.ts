// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

/**
 * QuestSystem — progression, gating, payout and the daily rollover.
 *
 * WHY THIS LIVES IN `test/` AND NOT BESIDE THE SOURCE
 * ---------------------------------------------------
 * `vitest`'s `include` does not reach `client/src`, which is why the frontier's
 * own suites (`FrontierLootCatalogSuite`, `FrontierCrowdSystem`) are written as
 * in-browser checks exposed on `window` and never run in CI. A test that cannot
 * be executed is worse than no test, because it reads as coverage. `test/client/`
 * CAN import from `client/src` — `FrontierPackPresenter.test.ts` already does —
 * so the quest system gets tests that actually run under `npm test`.
 *
 * THE FAKE CLOCK
 * --------------
 * The daily rollover reads the engine time shim, which reads `__ENGINE_PROXY__`.
 * That is installed here rather than abstracted behind a port because the clock
 * itself is not what is under test: what is under test is the system's reaction to
 * a day boundary, and driving the real shim proves the system would react to the
 * real clock.
 */

import { describe, expect, it, beforeEach, afterEach } from 'vitest';

import { QuestSystem } from '../../client/src/2-systems/gameplay/systems/quests/QuestSystem';
import {
  QUEST_DAILY_PERIOD_MS,
  questDayIndex,
  questMillisUntilDailyReset,
  type QuestDefinition,
} from '../../client/src/2-systems/gameplay/systems/quests/QuestContracts';
import {
  FRONTIER_QUESTS,
  FRONTIER_CLIENT_ENEMY_FAMILIES,
  FRONTIER_SERVER_ENEMY_FAMILIES,
  resolveQuestEnemyFamily,
  SUNWELL_SMITH_NPC_ID,
} from '../../client/src/2-systems/gameplay/systems/frontier/FrontierQuestContent';
import { FALLBACK_ITEM_CATALOG } from '../../client/src/2-systems/gameplay/systems/inventory/InventoryGridManager';

const PLAYER = 'player_under_test';

/** Installs a fake engine clock and returns a setter. */
function installFakeClock(startMs: number): { set: (ms: number) => void; restore: () => void } {
  const previous = (globalThis as any).__ENGINE_PROXY__;
  let current = startMs;
  (globalThis as any).__ENGINE_PROXY__ = {
    ...(previous ?? {}),
    time: {
      now: () => current,
      seconds: () => current / 1000,
      date: () => new Date(current),
    },
  };
  return {
    set: (ms: number) => {
      current = ms;
    },
    restore: () => {
      if (previous === undefined) delete (globalThis as any).__ENGINE_PROXY__;
      else (globalThis as any).__ENGINE_PROXY__ = previous;
    },
  };
}

/** A minimal gold port that refuses to overdraw. */
function makeGold(starting = 0) {
  let gold = starting;
  const spent: number[] = [];
  return {
    spent,
    port: {
      getGold: () => gold,
      addGold: (amount: number) => {
        gold += amount;
        return gold;
      },
      spendGold: (amount: number) => {
        if (gold < amount) return false;
        gold -= amount;
        spent.push(amount);
        return true;
      },
    },
  };
}

/** An item port that records grants and can be told to refuse. */
function makeItems(refuse = false) {
  const granted: Array<{ itemId: string; count: number }> = [];
  return {
    granted,
    port: {
      grantItem: (itemId: string, count: number) => {
        if (refuse) return false;
        granted.push({ itemId, count });
        return true;
      },
    },
  };
}

function killQuest(id: string, tier: number, required: number, chains = true): QuestDefinition {
  return {
    id,
    title: id,
    summary: '',
    giverNpcId: 'npc_board',
    cadence: 'once',
    chains,
    tier,
    objectives: [{ kind: 'kill', enemyFamily: null, required }],
    rewards: { gold: 0, xp: 0, items: [], weaponPlusTierSteps: 0 },
  };
}

function gatherQuest(id: string, resourceId: string, required: number): QuestDefinition {
  return {
    id,
    title: id,
    summary: '',
    giverNpcId: 'npc_merchant',
    cadence: 'once',
    chains: false,
    tier: 0,
    objectives: [{ kind: 'gather', resourceId, required }],
    rewards: { gold: 0, xp: 0, items: [], weaponPlusTierSteps: 0 },
  };
}

describe('QuestContracts day arithmetic', () => {
  it('rolls the day over on the fixed period, not on local midnight', () => {
    expect(questDayIndex(0)).toBe(0);
    expect(questDayIndex(QUEST_DAILY_PERIOD_MS - 1)).toBe(0);
    expect(questDayIndex(QUEST_DAILY_PERIOD_MS)).toBe(1);
  });

  it('reports a countdown that lands exactly on the next boundary', () => {
    expect(questMillisUntilDailyReset(0)).toBe(QUEST_DAILY_PERIOD_MS);
    const halfway = questDayIndex(10_000) * QUEST_DAILY_PERIOD_MS + 10_000;
    expect(questMillisUntilDailyReset(halfway)).toBe(QUEST_DAILY_PERIOD_MS - 10_000);
  });

  it('never returns a non-positive countdown for a negative timestamp', () => {
    // A clock before the epoch would otherwise produce a negative "resets in",
    // which a UI would render as a countdown that is already overdue.
    expect(questMillisUntilDailyReset(-1)).toBeGreaterThan(0);
  });
});

describe('QuestSystem content validation', () => {
  let clock: ReturnType<typeof installFakeClock>;

  beforeEach(() => {
    clock = installFakeClock(1_000_000);
  });
  afterEach(() => clock.restore());

  it('refuses a duplicate id rather than sharing one progress map', () => {
    const system = new QuestSystem({});
    expect(system.registerQuest(killQuest('q', 0, 10))).toBe(true);
    expect(system.registerQuest(killQuest('q', 0, 999))).toBe(false);
    // The SECOND definition must not have displaced the first.
    expect(system.getDefinition('q')?.objectives[0]).toMatchObject({ required: 10 });
  });

  it('refuses a quest with no objectives, which would complete on acceptance', () => {
    const system = new QuestSystem({});
    const broken = { ...killQuest('q', 0, 1), objectives: [] };
    expect(system.registerQuest(broken)).toBe(false);
  });

  it('refuses a non-positive required count', () => {
    const system = new QuestSystem({});
    expect(system.registerQuest(killQuest('q', 0, 0))).toBe(false);
  });

  it('refuses a visit objective with no npc, which could never be completed', () => {
    const system = new QuestSystem({});
    // ANNOTATED, not asserted with `as QuestDefinition`.
    //
    // The `as` cast is a TS2352: with no contextual type on the literal, `kind`
    // widens to `string`, and `string` is assignable to neither member of the
    // `QuestObjective` union — so the cast fails in BOTH directions. Annotating
    // instead pins `kind` to `'visit'` from the union and removes the cast.
    //
    // It did not break `npm test`, because `test/` is in no tsconfig and vitest
    // strips types — which is exactly why it survived: a type error in the one
    // place guarding this is invisible to the whole toolchain.
    const broken: QuestDefinition = {
      ...killQuest('q', 0, 1),
      objectives: [{ kind: 'visit', npcId: '', required: 1 }],
    };
    expect(system.registerQuest(broken)).toBe(false);
  });
});

describe('QuestSystem kill progression', () => {
  let clock: ReturnType<typeof installFakeClock>;

  beforeEach(() => {
    clock = installFakeClock(1_000_000);
  });
  afterEach(() => clock.restore());

  it('advances an active quest and stops counting at its target', () => {
    const system = new QuestSystem({});
    system.registerAll([killQuest('q', 0, 10)]);
    system.accept(PLAYER, 'q');

    system.recordKill(PLAYER, null, 4);
    expect(system.getState(PLAYER)[0].objectives[0].current).toBe(4);

    system.recordKill(PLAYER, null, 99);
    const objective = system.getState(PLAYER)[0].objectives[0];
    expect(objective.current).toBe(10);
    expect(objective.complete).toBe(true);
  });

  it('moves to ready only when every objective is satisfied', () => {
    const system = new QuestSystem({});
    system.registerAll([killQuest('q', 0, 10)]);
    system.accept(PLAYER, 'q');
    system.recordKill(PLAYER, null, 9);
    expect(system.getState(PLAYER)[0].state).toBe('active');
    system.recordKill(PLAYER, null, 1);
    expect(system.getState(PLAYER)[0].state).toBe('ready');
  });

  it('does not advance a quest that was never accepted', () => {
    const system = new QuestSystem({});
    system.registerAll([killQuest('q', 0, 10)]);
    system.recordKill(PLAYER, null, 50);
    expect(system.getState(PLAYER)[0].state).toBe('available');
    expect(system.getState(PLAYER)[0].objectives[0].current).toBe(0);
  });

  it('ignores kills of the wrong family but honours a null filter', () => {
    const system = new QuestSystem({});
    system.registerAll([
      {
        ...killQuest('stalkers', 0, 10),
        objectives: [{ kind: 'kill', enemyFamily: 'pack_common_mid', required: 10 }],
      },
    ]);
    system.accept(PLAYER, 'stalkers');

    system.recordKill(PLAYER, 'decay-husk', 10);
    expect(system.getState(PLAYER)[0].objectives[0].current).toBe(0);

    system.recordKill(PLAYER, 'pack_common_mid', 3);
    expect(system.getState(PLAYER)[0].objectives[0].current).toBe(3);
  });

  it('keeps counting toward two quests accepted at once', () => {
    const system = new QuestSystem({});
    system.registerAll([killQuest('small', 0, 5), killQuest('big', 0, 20, false)]);
    system.accept(PLAYER, 'small');
    system.accept(PLAYER, 'big');
    system.recordKill(PLAYER, null, 7);

    const views = system.getState(PLAYER);
    expect(views.find((v) => v.id === 'small')?.objectives[0].current).toBe(5);
    expect(views.find((v) => v.id === 'big')?.objectives[0].current).toBe(7);
  });
});

describe('QuestSystem chain gating', () => {
  let clock: ReturnType<typeof installFakeClock>;

  beforeEach(() => {
    clock = installFakeClock(1_000_000);
  });
  afterEach(() => clock.restore());

  it('keeps a rung shut until the rung below it is CLAIMED', () => {
    const system = new QuestSystem({});
    system.registerAll([killQuest('t0', 0, 5), killQuest('t1', 1, 5)]);

    expect(system.getState(PLAYER).find((v) => v.id === 't1')?.state).toBe('locked');
    expect(system.canAccept(PLAYER, 't1').reason).toBe('not-available');

    system.accept(PLAYER, 't0');
    system.recordKill(PLAYER, null, 5);
    // READY is not enough: the reward has not been collected yet.
    expect(system.getState(PLAYER).find((v) => v.id === 't1')?.state).toBe('locked');

    system.claim(PLAYER, 't0');
    expect(system.getState(PLAYER).find((v) => v.id === 't1')?.state).toBe('available');
  });

  it('never gates a quest that opts out of chaining', () => {
    const system = new QuestSystem({});
    system.registerAll([killQuest('t0', 0, 5), killQuest('t1', 1, 5), killQuest('daily', 0, 5, false)]);
    system.registerAll([]);
    // A daily sitting at the same tier as an unstarted ladder rung must open.
    expect(system.canAccept(PLAYER, 'daily').ok).toBe(true);
  });

  it('opens a chained quest that has no predecessor, so one quest needs no scaffolding', () => {
    const system = new QuestSystem({});
    system.registerAll([killQuest('lonely', 7, 5)]);
    expect(system.getState(PLAYER)[0].state).toBe('available');
  });
});

describe('QuestSystem visit objectives', () => {
  let clock: ReturnType<typeof installFakeClock>;

  beforeEach(() => {
    clock = installFakeClock(1_000_000);
  });
  afterEach(() => clock.restore());

  it('completes on a visit to the right NPC and ignores the wrong one', () => {
    const system = new QuestSystem({});
    system.registerAll([
      {
        ...killQuest('errand', 0, 1),
        objectives: [{ kind: 'visit', npcId: SUNWELL_SMITH_NPC_ID, required: 1 }],
      },
    ]);
    system.accept(PLAYER, 'errand');

    system.recordVisit(PLAYER, 'somebody_else');
    expect(system.getState(PLAYER)[0].state).toBe('active');

    system.recordVisit(PLAYER, SUNWELL_SMITH_NPC_ID);
    expect(system.getState(PLAYER)[0].state).toBe('ready');
    expect(system.getState(PLAYER)[0].objectives[0].npcId).toBe(SUNWELL_SMITH_NPC_ID);
  });

  it('is not advanced by a kill, which is the whole reason the two hooks are separate', () => {
    const system = new QuestSystem({});
    system.registerAll([
      {
        ...killQuest('errand', 0, 1),
        objectives: [{ kind: 'visit', npcId: SUNWELL_SMITH_NPC_ID, required: 1 }],
      },
    ]);
    system.accept(PLAYER, 'errand');
    system.recordKill(PLAYER, null, 100);
    expect(system.getState(PLAYER)[0].state).toBe('active');
  });
});

describe('QuestSystem gather objectives', () => {
  let clock: ReturnType<typeof installFakeClock>;

  beforeEach(() => {
    clock = installFakeClock(1_000_000);
  });
  afterEach(() => clock.restore());

  it('advances on the right resource and ignores a different one', () => {
    const system = new QuestSystem({});
    system.registerAll([gatherQuest('forage', 'plant_x', 3)]);
    system.accept(PLAYER, 'forage');

    system.recordGather(PLAYER, 'plant_x', 1);
    expect(system.getState(PLAYER)[0].state).toBe('active');

    system.recordGather(PLAYER, 'castle_stone', 99);
    expect(system.getState(PLAYER)[0].state).toBe('active');

    system.recordGather(PLAYER, 'plant_x', 2);
    expect(system.getState(PLAYER)[0].state).toBe('ready');
    expect(system.getState(PLAYER)[0].objectives[0].current).toBe(3);
  });

  it('stops counting at its target and does not overflow the HUD', () => {
    const system = new QuestSystem({});
    system.registerAll([gatherQuest('forage', 'plant_x', 2)]);
    system.accept(PLAYER, 'forage');

    system.recordGather(PLAYER, 'plant_x', 100);
    expect(system.getState(PLAYER)[0].objectives[0].current).toBe(2);
    expect(system.getState(PLAYER)[0].state).toBe('ready');
  });

  it('credits every active gather quest at once, not only the "best" one', () => {
    const system = new QuestSystem({});
    system.registerAll([
      gatherQuest('forage_a', 'plant_x', 2),
      gatherQuest('forage_b', 'plant_x', 1),
    ]);
    system.accept(PLAYER, 'forage_a');
    system.accept(PLAYER, 'forage_b');

    system.recordGather(PLAYER, 'plant_x', 1);
    expect(system.getState(PLAYER).map((v) => v.state).sort()).toEqual(['active', 'ready']);
  });

  it('is not advanced by a kill — gather and kill are separate hooks', () => {
    const system = new QuestSystem({});
    system.registerAll([gatherQuest('forage', 'plant_x', 1)]);
    system.accept(PLAYER, 'forage');

    system.recordKill(PLAYER, null, 100);
    expect(system.getState(PLAYER)[0].state).toBe('active');
  });

  it('does not advance a kill objective when gathering', () => {
    const system = new QuestSystem({});
    system.registerAll([killQuest('slay', 0, 2)]);
    system.accept(PLAYER, 'slay');

    system.recordGather(PLAYER, 'plant_x', 100);
    expect(system.getState(PLAYER)[0].state).toBe('active');
  });
});

describe('QuestSystem payout', () => {
  let clock: ReturnType<typeof installFakeClock>;

  beforeEach(() => {
    clock = installFakeClock(1_000_000);
  });
  afterEach(() => clock.restore());

  it('refuses a claim that is not complete', () => {
    const system = new QuestSystem({});
    system.registerAll([killQuest('q', 0, 10)]);
    system.accept(PLAYER, 'q');
    expect(system.claim(PLAYER, 'q').reason).toBe('not-complete');
  });

  it('pays gold, items and weapon steps on a completed claim', () => {
    const gold = makeGold(500);
    const items = makeItems();
    const steps: number[] = [];
    const system = new QuestSystem({
      gold: gold.port,
      items: items.port,
      weapon: { grantPlusTierSteps: (n) => { steps.push(n); return true; } },
    });
    system.registerAll([
      {
        ...killQuest('q', 0, 1),
        rewards: { gold: 200, xp: 0, items: [{ itemId: 'stim_pack', count: 2 }], weaponPlusTierSteps: 3 },
      },
    ]);
    system.accept(PLAYER, 'q');
    system.recordKill(PLAYER, null, 1);

    expect(system.claim(PLAYER, 'q').ok).toBe(true);
    expect(gold.spent).toEqual([200]);
    expect(items.granted).toEqual([{ itemId: 'stim_pack', count: 2 }]);
    expect(steps).toEqual([3]);
    expect(system.getState(PLAYER)[0].state).toBe('claimed');
  });

  it('pays NOTHING when an item grant refuses, and stays claimable', () => {
    // The payout order is the point of this test: gold is debited LAST, so an
    // item failure cannot take the player's money with it.
    const gold = makeGold(500);
    const items = makeItems(true);
    const system = new QuestSystem({ gold: gold.port, items: items.port });
    system.registerAll([
      {
        ...killQuest('q', 0, 1),
        rewards: { gold: 200, xp: 0, items: [{ itemId: 'stim_pack', count: 1 }], weaponPlusTierSteps: 0 },
      },
    ]);
    system.accept(PLAYER, 'q');
    system.recordKill(PLAYER, null, 1);

    const result = system.claim(PLAYER, 'q');
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('item-grant-failed');
    expect(gold.spent).toEqual([]);
    // Still `ready`, so a second attempt is possible once the inventory is fixed.
    expect(system.getState(PLAYER)[0].state).toBe('ready');
  });

  it('refuses when the player cannot afford the gold, before granting anything', () => {
    const gold = makeGold(10);
    const items = makeItems();
    const system = new QuestSystem({ gold: gold.port, items: items.port });
    system.registerAll([
      {
        ...killQuest('q', 0, 1),
        rewards: { gold: 200, xp: 0, items: [{ itemId: 'stim_pack', count: 1 }], weaponPlusTierSteps: 0 },
      },
    ]);
    system.accept(PLAYER, 'q');
    system.recordKill(PLAYER, null, 1);

    expect(system.claim(PLAYER, 'q').reason).toBe('not-enough-gold');
    expect(items.granted).toEqual([]);
  });

  it('cannot claim the same quest twice', () => {
    const system = new QuestSystem({});
    system.registerAll([killQuest('q', 0, 1)]);
    system.accept(PLAYER, 'q');
    system.recordKill(PLAYER, null, 1);
    expect(system.claim(PLAYER, 'q').ok).toBe(true);
    expect(system.claim(PLAYER, 'q').reason).toBe('already-claimed');
  });
});

describe('QuestSystem daily rollover', () => {
  let clock: ReturnType<typeof installFakeClock>;
  /**
   * A DAY-ALIGNED start, deliberately.
   *
   * The obvious `const day0 = 1_000_000` is wrong for this suite, and it failed
   * for a reason worth writing down: day 0 does not end at `day0 + one period`,
   * it ends at `one period`. A day index is `floor(now / period)`, so starting
   * mid-day means `day0 + QUEST_DAILY_PERIOD_MS` is already day 1, not the end of
   * day 0. "Stays claimed for the rest of the day" then asserted against a clock
   * that had already crossed the boundary, and the system correctly reported the
   * daily as available again. The system was right and the test was wrong.
   *
   * Every other suite in this file starts at `1_000_000` because it does not care
   * where in the day it begins. Only this one does.
   */
  const day0 = QUEST_DAILY_PERIOD_MS * 3;

  function dailyQuest(): QuestDefinition {
    return {
      id: 'daily',
      title: 'daily',
      summary: '',
      giverNpcId: 'npc',
      cadence: 'daily',
      chains: false,
      tier: 0,
      objectives: [{ kind: 'visit', npcId: 'npc', required: 1 }],
      rewards: { gold: 0, xp: 0, items: [], weaponPlusTierSteps: 1 },
    };
  }

  beforeEach(() => {
    clock = installFakeClock(day0);
  });
  afterEach(() => clock.restore());

  it('stays claimed for the rest of the day', () => {
    const system = new QuestSystem({});
    system.registerAll([dailyQuest()]);
    system.accept(PLAYER, 'daily');
    system.recordVisit(PLAYER, 'npc');
    system.claim(PLAYER, 'daily');

    clock.set(day0 + QUEST_DAILY_PERIOD_MS - 1);
    system.update(0.016);
    expect(system.canAccept(PLAYER, 'daily').reason).toBe('on-daily-cooldown');
  });

  it('becomes AVAILABLE again, not silently active, on the next day', () => {
    const system = new QuestSystem({});
    system.registerAll([dailyQuest()]);
    system.accept(PLAYER, 'daily');
    system.recordVisit(PLAYER, 'npc');
    system.claim(PLAYER, 'daily');

    clock.set(day0 + QUEST_DAILY_PERIOD_MS);
    system.update(0.016);

    expect(system.getState(PLAYER)[0].state).toBe('available');
    // Re-accepting starts from zero, not from yesterday's completed counter.
    system.accept(PLAYER, 'daily');
    expect(system.getState(PLAYER)[0].state).toBe('active');
    expect(system.getState(PLAYER)[0].objectives[0].current).toBe(0);
  });

  it('rolls a half-finished daily back to available rather than keeping its counters', () => {
    const system = new QuestSystem({});
    system.registerAll([
      { ...dailyQuest(), objectives: [{ kind: 'kill', enemyFamily: null, required: 10 }] },
    ]);
    system.accept(PLAYER, 'daily');
    system.recordKill(PLAYER, null, 7);

    clock.set(day0 + QUEST_DAILY_PERIOD_MS);
    system.update(0.016);

    expect(system.getState(PLAYER)[0].state).toBe('available');
    expect(system.getState(PLAYER)[0].objectives[0].current).toBe(0);
  });

  it('never rolls a once-only quest, which would hand out the same rung twice', () => {
    const system = new QuestSystem({});
    system.registerAll([killQuest('permanent', 0, 1)]);
    system.accept(PLAYER, 'permanent');
    system.recordKill(PLAYER, null, 1);
    system.claim(PLAYER, 'permanent');

    clock.set(day0 + QUEST_DAILY_PERIOD_MS * 9);
    system.update(0.016);

    expect(system.getState(PLAYER)[0].state).toBe('claimed');
    expect(system.canAccept(PLAYER, 'permanent').reason).toBe('already-claimed');
  });

  it('rolls every player forward in one tick, not one at a time', () => {
    const system = new QuestSystem({});
    system.registerAll([dailyQuest()]);
    system.accept('a', 'daily');
    system.accept('b', 'daily');

    clock.set(day0 + QUEST_DAILY_PERIOD_MS);
    system.update(0.016);

    expect(system.canAccept('a', 'daily').ok).toBe(true);
    expect(system.canAccept('b', 'daily').ok).toBe(true);
  });

  it('clears everything on resetSession, so re-entering starts fresh', () => {
    const system = new QuestSystem({});
    system.registerAll([killQuest('q', 0, 1)]);
    system.accept(PLAYER, 'q');
    system.recordKill(PLAYER, null, 1);
    system.claim(PLAYER, 'q');

    system.resetSession(PLAYER);
    expect(system.canAccept(PLAYER, 'q').ok).toBe(true);
  });
});

describe('Frontier quest content is actually payable', () => {
  /**
   * The failure this guards is the one `FrontierLootContract` already documents:
   * an `itemId` the catalog cannot resolve is a SILENT no-op, except here it is
   * worse — `QuestItemPort.grantItem` refuses and the WHOLE payout is rejected,
   * so a completed quest can become permanently unclaimable because of a typo in
   * a reward row. The type system cannot catch it: `itemId` is a bare `string`.
   */
  it('names only item ids that exist in the catalog', () => {
    const byId = new Map(FALLBACK_ITEM_CATALOG.map((item) => [item.id, item]));
    const unknown: string[] = [];
    for (const quest of FRONTIER_QUESTS) {
      for (const item of quest.rewards.items) {
        if (!byId.has(item.itemId)) unknown.push(`${quest.id}: ${item.itemId}`);
      }
    }
    expect(unknown).toEqual([]);
  });

  it('never asks for more of an item than one stack can hold', () => {
    const byId = new Map(FALLBACK_ITEM_CATALOG.map((item) => [item.id, item]));
    const overfull: string[] = [];
    for (const quest of FRONTIER_QUESTS) {
      for (const item of quest.rewards.items) {
        const entry = byId.get(item.itemId);
        if (!entry) continue;
        if (item.count > entry.maxStack) {
          overfull.push(`${quest.id}: ${item.count}x ${item.itemId} (maxStack ${entry.maxStack})`);
        }
      }
    }
    expect(overfull).toEqual([]);
  });

  it('filters only on enemy families that actually exist', () => {
    // Was a hardcoded set of the three CLIENT variants, which silently stopped
    // covering the content the moment rung 4 was retargeted to the server's
    // `pack_common_mid` — a real archetype, in a vocabulary this test did not
    // know about. The failure mode it guards is precisely that: a family nothing
    // spawns produces an objective that sits at 0 forever with no error, so the
    // list has to come from the content module rather than from a copy of it.
    const known = new Set([
      ...FRONTIER_CLIENT_ENEMY_FAMILIES,
      ...FRONTIER_SERVER_ENEMY_FAMILIES,
    ]);
    const bad: string[] = [];
    for (const quest of FRONTIER_QUESTS) {
      for (const objective of quest.objectives) {
        if (objective.kind !== 'kill') continue;
        if (objective.enemyFamily !== null && !known.has(objective.enemyFamily)) {
          bad.push(`${quest.id}: ${objective.enemyFamily}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('resolves every shipped quest family to a real family', () => {
    // The stronger form of the test above: it calls the resolver rather than
    // reimplementing its check, so a family that is in neither exported list but
    // happens to be resolvable would still be caught, and — more usefully — a
    // family the resolver starts REJECTING (because the table it reads changed)
    // fails here instead of quietly turning a quest into a dead objective.
    //
    // `resolveQuestEnemyFamily` warns on rejection, so this also proves the
    // shipped content never trips the warning path.
    const unresolvable: string[] = [];
    for (const quest of FRONTIER_QUESTS) {
      for (const objective of quest.objectives) {
        if (objective.kind !== 'kill') continue;
        if (objective.enemyFamily === null) continue;
        if (resolveQuestEnemyFamily(objective.enemyFamily) === null) {
          unresolvable.push(`${quest.id}: ${objective.enemyFamily}`);
        }
      }
    }
    expect(unresolvable).toEqual([]);
  });

  it('registers every quest without a refusal', () => {
    const clock = installFakeClock(1_000_000);
    try {
      const system = new QuestSystem({});
      expect(system.registerAll(FRONTIER_QUESTS)).toBe(FRONTIER_QUESTS.length);
    } finally {
      clock.restore();
    }
  });

  it('gives every quest a non-empty title, a summary and at least one objective', () => {
    for (const quest of FRONTIER_QUESTS) {
      expect(quest.title.length).toBeGreaterThan(0);
      expect(quest.summary.length).toBeGreaterThan(0);
      expect(quest.objectives.length).toBeGreaterThan(0);
      expect(quest.giverNpcId.length).toBeGreaterThan(0);
    }
  });
});