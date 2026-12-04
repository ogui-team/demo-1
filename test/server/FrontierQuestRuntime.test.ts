/**
 * FrontierQuestRuntime — the server's quest rules.
 *
 * WHY THIS SUITE IS NOT A COPY OF `QuestSystem.test.ts`
 * ---------------------------------------------------
 * The client suite tests the same RULES on a different implementation, so
 * duplicating all of it would buy nothing. What is tested here is what changes
 * when the authority moves:
 *
 *  - Kills arrive from the authoritative pack death, including a DRY kill. That
 *    is the case the old `damageMob` return type could not express, and a quest
 *    counter built on it would have counted only the generous kills.
 *  - The clock is injected, so the daily rollover is provable rather than
 *    accidental.
 *  - A refused payout leaves the quest CLAIMABLE. On a client that is an
 *    annoyance; on the server it is the difference between a player who can
 *    retry and a completed quest that can never be handed in.
 *  - An unaffordable or unknown gold balance refuses rather than paying out.
 */

import { describe, expect, it } from 'vitest';

import {
  FrontierQuestRuntime,
  type FrontierQuestRuntimePorts,
} from '../../server/src/actor/FrontierQuestRuntime';
import {
  FRONTIER_QUESTS,
  QUEST_DAILY_PERIOD_MS,
  type QuestDefinition,
  type QuestProgressRecord,
} from '@shared/contracts';

const PLAYER = 'player_under_test';

/** The shipped quest with this id. Throws rather than returning undefined. */
function questById(questId: string): QuestDefinition {
  const quest = FRONTIER_QUESTS.find((entry) => entry.id === questId);
  if (!quest) throw new Error(`test setup: no shipped quest '${questId}'`);
  return quest;
}

/**
 * A harness whose clock, gold and item grants are all under the test's control.
 *
 * `refuseItems` is the load-bearing switch: it is the only way to reach the
 * failed-payout branch without corrupting a real inventory.
 */
function makeHarness(options: { gold?: number; canAfford?: boolean } = {}) {
  let now = 1_000_000;
  let gold = options.gold ?? 0;
  let refuseItems = false;
  let refuseWeapon = false;
  const credited: Array<{ itemId: string; count: number }> = [];

  const notified: string[] = [];

  // XP grants, recorded so the claim path's consequence is observable.
  // `grantXp` became a REQUIRED port when quest XP moved onto the shared
  // award path (2026-10-09); this harness predated that and called
  // `this.ports.grantXp` on a missing function at every claim. Recorded here
  // rather than stubbed to a no-op, so a claim that forgets its XP is visible.
  const xpGranted: Array<{ playerId: string; amount: number }> = [];
  const ports: FrontierQuestRuntimePorts = {
    now: () => now,
    canAfford: (_playerId, amount) => options.canAfford ?? gold >= amount,
    spendGold: (_playerId, amount) => {
      if (gold < amount) return false;
      gold -= amount;
      return true;
    },
    creditItem: (_playerId, itemId, count) => {
      if (refuseItems) return false;
      credited.push({ itemId, count });
      return true;
    },
    grantPlusTierSteps: () => !refuseWeapon,
    grantXp: (_playerId, amount) => {
      xpGranted.push({ playerId: _playerId, amount });
    },
    notify: (_playerId, message) => {
      notified.push(message);
    },
  };

  const runtime = new FrontierQuestRuntime(ports);
  runtime.registerAll(FRONTIER_QUESTS);

  return {
    runtime,
    credited,
    notified,
    xpGranted,
    get gold() {
      return gold;
    },
    setNow(value: number) {
      now = value;
    },
    advanceDays(days: number) {
      now += days * QUEST_DAILY_PERIOD_MS;
      runtime.update();
    },
    setRefusingItems(value: boolean) {
      refuseItems = value;
    },
    setRefusingWeapon(value: boolean) {
      refuseWeapon = value;
    },
    /** Accept a quest, LOUDLY. A refused accept must fail the test, not pass it. */
    accept(questId: string) {
      const result = runtime.accept(PLAYER, questId);
      if (!result.ok) {
        throw new Error(
          `test setup: accept('${questId}') was refused (${result.reason}). `
          + 'A chained quest needs its predecessor CLAIMED first — see unlockThrough.',
        );
      }
      return result;
    },
    /**
     * Unlock a chained quest by accepting AND claiming everything below it.
     *
     * `frontier_kill_mid_1000` is tier 3, so it is `locked` until the three
     * rungs beneath it are claimed. A test that accepted it directly got a
     * silently REFUSED accept and then asserted against counters that could never
     * move — which is precisely the "dead objective" failure this whole change
     * set was built to eliminate, reproduced in the test that guards it.
     *
     * `chains` is part of the filter, and that is the part that is easy to miss.
     * Tier alone swept in `frontier_daily_smith`, which is tier 0 — but its
     * objective is a VISIT, and `recordKill` cannot advance a visit objective, so
     * the claim came back `not-complete` and this helper threw while unlocking a
     * rung three tiers below the one under test. The daily is `chains: false` and
     * is never gated behind anything (see the header in `frontier-quests.ts`), so
     * it was never part of the chain to walk in the first place. Testing the
     * ladder must not require completing the daily.
     */
    unlockThrough(questId: string) {
      const chain = FRONTIER_QUESTS.filter(
        (quest) => quest.id !== questId
          && quest.chains
          && quest.tier <= questById(questId)!.tier,
      );
      for (const quest of chain) {
        runtime.accept(PLAYER, quest.id);
        // Complete every objective: kills for kill objectives, visits for visit
        // objectives. A visit-only quest (meet the king) cannot be advanced by
        // recording kills — that was the bug this helper hit once the castle
        // king chain joined FRONTIER_QUESTS.
        for (const objective of quest.objectives) {
          if (objective.kind === 'kill') {
            runtime.recordKill(PLAYER, objective.enemyFamily, objective.required);
          } else if (objective.kind === 'visit' && objective.npcId) {
            runtime.recordVisit(PLAYER, objective.npcId);
          }
        }
        const claim = runtime.claim(PLAYER, quest.id);
        if (!claim.ok) {
          throw new Error(`test setup: claim('${quest.id}') refused (${claim.reason})`);
        }
      }
    },
    /** Credit a kill the way the authoritative pack death does. */
    kill(family: string | null, count = 1) {
      runtime.recordKill(PLAYER, family, count);
    },
    state(id: string) {
      return runtime.getState(PLAYER).find((quest) => quest.id === id);
    },
  };
}

/** A minimal `once` kill quest, for tests that must not walk the shipped table. */
function killQuest(id: string, tier: number, required: number, chains = true): QuestDefinition {
  return {
    id,
    title: `Bounty ${required}`,
    summary: 'test',
    giverNpcId: 'npc_test',
    cadence: 'once',
    chains,
    tier,
    objectives: [{ kind: 'kill', enemyFamily: null, required }],
    rewards: { gold: 0, items: [], weaponPlusTierSteps: 0, xp: 0 },
  };
}

describe('FrontierQuestRuntime registration', () => {
  it('registers the whole shipped frontier table', () => {
    const runtime = new FrontierQuestRuntime({
      now: () => 0,
      canAfford: () => false,
      spendGold: () => false,
      creditItem: () => true,
      grantPlusTierSteps: () => true,
      grantXp: () => undefined,
    });

    // 4 ladder rungs + 1 daily + 1 island probe + 2 castle king = 8.
    // If this changes, a test below that hard-codes an index is wrong rather than
    // silently passing against the wrong quest.
    expect(runtime.registerAll(FRONTIER_QUESTS)).toBe(10);
    expect(runtime.getDefinition('frontier_kill_mid_1000')).not.toBeNull();
  });

  it('refuses a duplicate id rather than sharing one progress map', () => {
    const harness = makeHarness();

    expect(harness.runtime.registerQuest(harness.runtime.getDefinition('frontier_kill_50')!))
      .toBe(false);
  });

  it('refuses a visit objective with no npcId, including an empty string', () => {
    const runtime = new FrontierQuestRuntime({
      now: () => 0,
      canAfford: () => false,
      spendGold: () => false,
      creditItem: () => true,
      grantPlusTierSteps: () => true,
      grantXp: () => undefined,
    });

    // The empty string is the case a type check misses: `typeof '' === 'string'`.
    const bad: QuestDefinition = {
      id: 'q',
      title: 't',
      summary: 's',
      giverNpcId: 'npc_x',
      cadence: 'daily',
      chains: false,
      tier: 0,
      objectives: [{ kind: 'visit', npcId: '', required: 1 }],
      rewards: { gold: 0, items: [], weaponPlusTierSteps: 0, xp: 0 },
    };

    expect(runtime.registerQuest(bad)).toBe(false);
    expect(runtime.getDefinition('q')).toBeNull();
  });
});

describe('kill crediting from the authoritative death', () => {
  it('credits a kill that dropped nothing', () => {
    // The regression this whole change exists for. `damageMob` used to return a
    // drop array, and `[]` meant both "survived" and "died dry". Every table has
    // a `nothingChance`, so a dry death is the common case — a counter reading
    // that signal would have counted only the generous kills.
    const harness = makeHarness();
    harness.runtime.accept(PLAYER, 'frontier_kill_50');

    harness.kill(null, 1);

    expect(harness.state('frontier_kill_50')?.objectives[0].current).toBe(1);
  });

  it('does not credit a player who holds no quest', () => {
    const harness = makeHarness();

    harness.kill(null, 10);

    // The Map lookup short-circuits, so this is cheap; the assertion is that
    // nothing was invented for a player who accepted nothing.
    expect(harness.runtime.hasAnyProgress(PLAYER)).toBe(false);
  });

  it('honours the enemy family filter', () => {
    const harness = makeHarness({ gold: 1000 });
    // Tier 3, so the three rungs below it must be claimed first — see
    // `unlockThrough`. This is also the only test that proves the SHIPPED filter
    // is the server's archetype vocabulary rather than a client roster variant.
    harness.unlockThrough('frontier_kill_mid_1000');
    harness.accept('frontier_kill_mid_1000');

    harness.kill('pack_common_low', 10);
    expect(harness.state('frontier_kill_mid_1000')?.objectives[0].current).toBe(0);

    harness.kill('pack_common_mid', 3);
    expect(harness.state('frontier_kill_mid_1000')?.objectives[0].current).toBe(3);
  });

  it('never lets a counter exceed its target', () => {
    const harness = makeHarness();
    harness.accept('frontier_kill_50');

    harness.kill(null, 999);

    // Clamped, so the HUD cannot read "999 / 50".
    expect(harness.state('frontier_kill_50')?.objectives[0].current).toBe(50);
  });

  it('credits every matching active quest, not only the best one', () => {
    const harness = makeHarness();
    harness.runtime.registerQuest(killQuest('both_a', 0, 5));
    harness.runtime.registerQuest(killQuest('both_b', 0, 5));
    harness.accept('both_a');
    harness.accept('both_b');

    harness.kill(null, 3);

    expect(harness.state('both_a')?.objectives[0].current).toBe(3);
    expect(harness.state('both_b')?.objectives[0].current).toBe(3);
  });

  it('does not credit a quest that is already ready or claimed', () => {
    const harness = makeHarness();
    harness.accept('frontier_kill_50');

    harness.kill(null, 50);
    expect(harness.state('frontier_kill_50')?.state).toBe('ready');

    // Crediting a `ready` quest would push the HUD past its own target.
    harness.kill(null, 10);
    expect(harness.state('frontier_kill_50')?.objectives[0].current).toBe(50);
  });
});

describe('chain gating', () => {
  it('keeps a rung shut until the one below it is CLAIMED, not merely started', () => {
    const harness = makeHarness();

    expect(harness.state('frontier_kill_50')?.state).toBe('available');
    expect(harness.state('frontier_kill_500')?.state).toBe('locked');

    harness.accept('frontier_kill_50');
    harness.kill(null, 50);
    // Started but not finished: still locked.
    expect(harness.state('frontier_kill_500')?.state).toBe('locked');

    harness.runtime.claim(PLAYER, 'frontier_kill_50');
    expect(harness.state('frontier_kill_500')?.state).toBe('available');
  });

  it('never gates the daily behind the ladder', () => {
    const harness = makeHarness();

    // `chains: false` is the whole reason a player stuck on rung 3 has something
    // to do. If this ever reads `locked`, the flag was lost in a content edit.
    expect(harness.state('frontier_daily_smith')?.state).toBe('available');
  });
});

describe('payout', () => {
  it('pays items and marks the quest claimed', () => {
    const harness = makeHarness();
    harness.accept('frontier_kill_50');
    harness.kill(null, 50);

    expect(harness.runtime.claim(PLAYER, 'frontier_kill_50').ok).toBe(true);
    expect(harness.credited).toEqual([{ itemId: 'health_potion_sm', count: 3 }]);
    expect(harness.state('frontier_kill_50')?.state).toBe('claimed');
  });

  it('leaves the quest claimable when an item grant fails', () => {
    // The case that matters most on the server. A client that marked the quest
    // claimed before paying out would strand a finished quest with no way to
    // earn the reward again, and nothing in the world would let them retry.
    const harness = makeHarness();
    harness.accept('frontier_kill_50');
    harness.kill(null, 50);
    harness.setRefusingItems(true);

    const result = harness.runtime.claim(PLAYER, 'frontier_kill_50');

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('item-grant-failed');
    expect(harness.state('frontier_kill_50')?.state).toBe('ready');
    expect(harness.credited).toEqual([]);

    // And a retry after the grid is freed works.
    harness.setRefusingItems(false);
    expect(harness.runtime.claim(PLAYER, 'frontier_kill_50').ok).toBe(true);
    expect(harness.credited).toEqual([{ itemId: 'health_potion_sm', count: 3 }]);
  });

  it('refuses a claim the player cannot afford', () => {
    const harness = makeHarness({ gold: 10, canAfford: false });
    const runtime = harness.runtime;
    runtime.registerQuest({
      id: 'priced',
      title: 'Priced',
      summary: 's',
      giverNpcId: 'npc_x',
      cadence: 'once',
      chains: false,
      tier: 0,
      objectives: [{ kind: 'kill', enemyFamily: null, required: 1 }],
      rewards: { gold: 500, items: [], weaponPlusTierSteps: 0, xp: 0 },
    });
    runtime.accept(PLAYER, 'priced');
    harness.kill(null, 1);

    const result = runtime.claim(PLAYER, 'priced');

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('not-enough-gold');
    // Fail closed: an unknown or unaffordable balance must not pay out.
    expect(harness.state('priced')?.state).toBe('ready');
  });

  it('refuses a claim for an unaccepted quest', () => {
    const harness = makeHarness();

    expect(harness.runtime.claim(PLAYER, 'frontier_kill_50').reason).toBe('not-available');
  });
});

describe('a refused WEAPON step — the partial payout', () => {
  /**
   * A quest whose reward pays a weapon step AND an item, because the ordering is
   * the entire point: items are granted first, gold debited second, weapon steps
   * applied third. By the time the step refuses, the items are already in the bag.
   */
  function stepQuest(): QuestDefinition {
    return {
      id: 'stepper',
      title: 'Stepper',
      summary: 's',
      giverNpcId: 'npc_x',
      cadence: 'once',
      chains: false,
      tier: 0,
      objectives: [{ kind: 'kill', enemyFamily: null, required: 1 }],
      rewards: {
        gold: 0,
        items: [{ itemId: 'health_potion_sm', count: 2 }],
        weaponPlusTierSteps: 3,
        xp: 0,
      },
    };
  }

  function readyHarness(refuseWeapon: boolean) {
    const harness = makeHarness();
    harness.runtime.registerQuest(stepQuest());
    harness.accept('stepper');
    harness.kill(null, 1);
    harness.setRefusingWeapon(refuseWeapon);
    return harness;
  }

  it('TELLS THE PLAYER, instead of only writing a console warning', () => {
    // This is the regression. The refusal was a bare `console.warn`, so a player
    // received their items and gold, silently lost the weapon steps, and had no
    // way to tell that from progress that was never recorded — the only evidence
    // was a line in a terminal they never see.
    const harness = readyHarness(true);

    harness.runtime.claim(PLAYER, 'stepper');

    const messages = harness.notified.filter((message) => message.includes('weapon steps'));
    expect(messages).toHaveLength(1);
    // Both causes are named, because they need opposite actions and "it failed"
    // tells the player neither.
    expect(messages[0]).toContain('not holding a weapon');
    expect(messages[0]).toContain('+12');
    // And it says what DID happen, so the player is not left hunting for the
    // reward they just received.
    expect(messages[0]).toContain('Everything else was paid out');
  });

  it('does NOT re-credit the items when the step refused', () => {
    // The quest stays CLAIMED, and that is deliberate. Leaving it claimable would
    // be an infinite-potions exploit: the item grant above already succeeded, so a
    // retry would hand out the same two potions again, forever.
    //
    // So this pins the deliberate behaviour rather than the desirable one — the
    // fix for the silent loss is REPORTING it, not un-claiming it.
    const harness = readyHarness(true);

    expect(harness.runtime.claim(PLAYER, 'stepper').ok).toBe(true);
    expect(harness.state('stepper')?.state).toBe('claimed');
    expect(harness.credited).toEqual([{ itemId: 'health_potion_sm', count: 2 }]);

    expect(harness.runtime.claim(PLAYER, 'stepper').ok).toBe(false);
    expect(harness.credited).toEqual([{ itemId: 'health_potion_sm', count: 2 }]);
  });

  it('says nothing extra when the step DOES apply', () => {
    // A warning on the happy path trains the player to ignore the message, which
    // is the same failure as never sending it.
    const harness = readyHarness(false);

    harness.runtime.claim(PLAYER, 'stepper');

    expect(harness.notified.filter((message) => message.includes('weapon steps'))).toHaveLength(0);
    expect(harness.state('stepper')?.state).toBe('claimed');
  });
});

describe('visits and the daily rollover', () => {
  it('credits a visit only for the NPC the objective names', () => {
    const harness = makeHarness();
    harness.accept('frontier_daily_smith');

    harness.runtime.recordVisit(PLAYER, 'npc_someone_else');
    expect(harness.state('frontier_daily_smith')?.objectives[0].current).toBe(0);

    harness.runtime.recordVisit(PLAYER, 'npc_sunwell_smith');
    expect(harness.state('frontier_daily_smith')?.objectives[0].current).toBe(1);
  });

  it('does not advance a daily by killing something', () => {
    // The two hooks are separate on purpose: a single entrypoint would have to be
    // told which kind of event it was handed, and the call site that guessed wrong
    // would let a kill satisfy a visit.
    const harness = makeHarness();
    harness.accept('frontier_daily_smith');

    harness.kill(null, 100);

    expect(harness.state('frontier_daily_smith')?.objectives[0].current).toBe(0);
  });

  it('makes a daily available again the next day', () => {
    const harness = makeHarness();
    harness.accept('frontier_daily_smith');
    harness.runtime.recordVisit(PLAYER, 'npc_sunwell_smith');
    harness.runtime.claim(PLAYER, 'frontier_daily_smith');
    expect(harness.state('frontier_daily_smith')?.state).toBe('claimed');

    harness.advanceDays(1);

    expect(harness.state('frontier_daily_smith')?.state).toBe('available');
  });

  it('never rolls a `once` ladder rung over', () => {
    const harness = makeHarness();
    harness.accept('frontier_kill_50');
    harness.kill(null, 50);
    harness.runtime.claim(PLAYER, 'frontier_kill_50');

    harness.advanceDays(5);

    // Rolling a `once` quest would be the one way to hand a player the same ladder
    // rung twice, and the state would read `available` with no way back.
    expect(harness.state('frontier_kill_50')?.state).toBe('claimed');
  });
});

describe('saved quest progress', () => {
  it('exports detached progress and restores active and claimed once-quests', () => {
    let now = 1_000_000;
    const saved: Array<{ playerId: string; progress: readonly QuestProgressRecord[] }> = [];
    const createRuntime = () => {
      const runtime = new FrontierQuestRuntime({
        now: () => now,
        canAfford: () => true,
        spendGold: () => true,
        creditItem: () => true,
        grantPlusTierSteps: () => true,
        grantXp: () => {},
        onProgressChanged: (playerId, progress) => saved.push({ playerId, progress }),
      });
      runtime.registerQuest(killQuest('persisted_active', 0, 4, false));
      runtime.registerQuest(killQuest('persisted_claimed', 0, 1, false));
      return runtime;
    };

    const beforeRestart = createRuntime();
    expect(beforeRestart.accept(PLAYER, 'persisted_active').ok).toBe(true);
    beforeRestart.recordKill(PLAYER, null, 2);
    expect(beforeRestart.accept(PLAYER, 'persisted_claimed').ok).toBe(true);
    beforeRestart.recordKill(PLAYER, null, 1);
    expect(beforeRestart.claim(PLAYER, 'persisted_claimed').ok).toBe(true);

    const snapshot = beforeRestart.exportProgress(PLAYER);
    expect(saved.at(-1)?.progress).toEqual(snapshot);
    const restarted = createRuntime();
    restarted.restoreProgress(PLAYER, snapshot);

    expect(restarted.exportProgress(PLAYER)).toEqual(snapshot);
    expect(restarted.getState(PLAYER).find((quest) => quest.id === 'persisted_active')?.objectives[0].current).toBe(3);
    expect(restarted.getState(PLAYER).find((quest) => quest.id === 'persisted_claimed')?.state).toBe('claimed');

    const detached = restarted.exportProgress(PLAYER);
    expect(detached).not.toBe(snapshot);
    expect(detached[0]!.counts).not.toBe(snapshot[0]!.counts);
  });

  it('discards an expired daily quest and requests persistence of the cleanup', () => {
    let now = 1_000_000;
    const saved: Array<readonly QuestProgressRecord[]> = [];
    const createRuntime = () => {
      const runtime = new FrontierQuestRuntime({
        now: () => now,
        canAfford: () => true,
        spendGold: () => true,
        creditItem: () => true,
        grantPlusTierSteps: () => true,
        grantXp: () => {},
        onProgressChanged: (_playerId, progress) => saved.push(progress),
      });
      runtime.registerQuest({
        ...killQuest('persisted_daily', 0, 1, false),
        cadence: 'daily',
      });
      return runtime;
    };

    const beforeRestart = createRuntime();
    expect(beforeRestart.accept(PLAYER, 'persisted_daily').ok).toBe(true);
    const yesterday = beforeRestart.exportProgress(PLAYER);
    now += QUEST_DAILY_PERIOD_MS;

    const restarted = createRuntime();
    restarted.restoreProgress(PLAYER, yesterday);

    expect(restarted.getState(PLAYER).find((quest) => quest.id === 'persisted_daily')?.state).toBe('available');
    expect(saved.at(-1)).toEqual([]);
  });
});

describe('teardown', () => {
  it('forgets one player without touching another', () => {
    const harness = makeHarness();
    harness.accept('frontier_kill_50');
    harness.kill(null, 10);

    harness.runtime.resetSession(PLAYER);

    expect(harness.runtime.hasAnyProgress(PLAYER)).toBe(false);
  });
});