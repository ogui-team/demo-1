/**
 * QuestWeaponPlusSteps — the weapon-step reward, on BOTH sides.
 *
 * WHY BOTH IMPLEMENTATIONS ARE IN ONE FILE
 * -----------------------------------------
 * The quest RULES are shared (`packages/shared-contracts`), but the reward lands
 * on a weapon, and the weapon is owned by two different stores on each side:
 * client = grid + `WeaponSystem`, server = grid + `ServerInventoryWriter`. So the
 * step grant is written twice, and if the two copies disagree a player completes
 * the same quest in singleplayer and watches nothing happen in multiplayer.
 *
 * The duplication is deliberate — a reward ceiling must not resolve through a
 * module the client ships its own build of — which makes the ONLY thing standing
 * between the two copies a test that fails when they diverge. This is that test,
 * and it is the same arrangement `FrontierSmithRoll`'s plus bands use.
 *
 * Both planners were extracted out of their classes for exactly one reason:
 * before that, the client rule lived inside a 4,000-line director that needs a
 * scene and a DOM to construct, and the server rule was a `private` method on
 * `GameSession` reachable only by booting a session. Neither could be run in CI,
 * and an untestable rule in a codebase that fails silently is indistinguishable
 * from a working one.
 *
 * WHAT IS DELIBERATELY NOT HERE
 * -----------------------------
 * No session, no DOM, no grid. What is tested is the DECISION — which level the
 * reward moves a weapon to, and whether it refuses — because that is where every
 * silent failure lived. The two WRITES that follow the decision (the grid metadata
 * and the weapon-system enhancement) are the director's and the session's, and a
 * test that needed a live world would prove more about the wiring than the rule.
 */

import { describe, expect, it } from 'vitest';

import {
  computePlusTierStepTarget,
  findHeldWeaponInstance,
  MAX_ENHANCEMENT_LEVEL as SERVER_CEILING,
  planPlusTierStepGrant,
  readEnhancementLevel,
} from '../../server/src/gameplay/PlusTierSteps';
import { planQuestWeaponStep } from '../../client/src/2-systems/gameplay/systems/frontier/QuestWeaponSteps';
import {
  createFrontierItemMetadata,
  EMPTY_LOOT_AFFIX_SET,
  type FrontierLootAffixSet,
} from '../../client/src/2-systems/gameplay/systems/frontier/FrontierLootContract';
import {
  MAX_ENHANCEMENT_LEVEL as CLIENT_CEILING,
} from '../../client/src/2-systems/gameplay/systems/combat/WeaponStatCalculator';
import type { GridInventory, GridItem } from '../../server/src/system/InventoryManager';

// ─────────────────────────────────────────────────────────────────────────────
// Fixtures
// ─────────────────────────────────────────────────────────────────────────────

const AFFIXES: FrontierLootAffixSet = { ids: ['of_the_lion'] };

/**
 * A grid holding `count` copies of one weapon, the last of which is equipped.
 *
 * The duplicates are the point: `PlayerState.equipment` names an ITEM ID, so a
 * bag with two copies of the same blade can only be resolved by the equipped
 * flag, and a planner that picked the first match would upgrade the wrong one.
 */
function makeGrid(
  heldItemId: string,
  options: { count?: number; metadata?: Record<string, unknown> } = {},
): GridInventory {
  const count = options.count ?? 1;
  const items: GridItem[] = [];
  for (let index = 0; index < count; index += 1) {
    items.push({
      instanceId: `itm_${index}`,
      itemId: heldItemId,
      gridX: index * 2,
      gridY: 0,
      quantity: 1,
      // Only the LAST copy is equipped, so "the equipped one" is never also
      // "the first one" — a planner that got the order wrong fails here.
      equipped: index === count - 1,
      ...(options.metadata === undefined ? {} : { metadata: { ...options.metadata } }),
    });
  }
  return {
    playerId: 'player_under_test',
    cols: 10,
    rows: 6,
    items,
    equipment: { weapon: items[items.length - 1].instanceId },
    equippedWeapon: items[items.length - 1].instanceId,
    equippedArmor: null,
    toolbarPins: {},
    version: 1,
  };
}

/** Client-side metadata at a given level, with a rolled affix attached. */
function clientMetadata(level: number): Record<string, unknown> {
  return {
    ...createFrontierItemMetadata('shortsword', AFFIXES),
    enhancementLevel: level,
  } as unknown as Record<string, unknown>;
}

// ─────────────────────────────────────────────────────────────────────────────
// The two ceilings must be the same number
// ─────────────────────────────────────────────────────────────────────────────

describe('plus-tier ceiling parity', () => {
  it('is the same value on both sides', () => {
    // `WeaponSystem.setEnhancement` clamps the CLIENT against this number and
    // `creditItem` rejects out-of-range levels on the SERVER. Two constants that
    // agree today are not the same constant, and a drift test is the only thing
    // that notices.
    expect(CLIENT_CEILING).toBe(SERVER_CEILING);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Reading a level out of a metadata bag
// ─────────────────────────────────────────────────────────────────────────────

describe('readEnhancementLevel', () => {
  it('reads a plain integer level', () => {
    expect(readEnhancementLevel({ enhancementLevel: 4 })).toBe(4);
  });

  it('treats a missing bag as +0 rather than refusing to pay out', () => {
    // A legacy save with no metadata must still be upgradable, or the reward is
    // unreachable for every player who started before the field existed.
    expect(readEnhancementLevel(undefined)).toBe(0);
    expect(readEnhancementLevel({})).toBe(0);
  });

  it('rejects wrongly-typed values instead of producing NaN', () => {
    expect(readEnhancementLevel({ enhancementLevel: '7' })).toBe(0);
    expect(readEnhancementLevel({ enhancementLevel: Number.NaN })).toBe(0);
    expect(readEnhancementLevel({ enhancementLevel: Infinity })).toBe(0);
  });

  it('floors a fractional level', () => {
    expect(readEnhancementLevel({ enhancementLevel: 3.9 })).toBe(3);
  });

  it('clamps a hand-edited +99 to the ceiling', () => {
    // Without this clamp the next level would compute as equal to the current
    // one and the reward would vanish with no error — the exact silent shape this
    // whole rule exists to avoid.
    expect(readEnhancementLevel({ enhancementLevel: 99 })).toBe(SERVER_CEILING);
  });

  it('treats a negative level as +0', () => {
    expect(readEnhancementLevel({ enhancementLevel: -5 })).toBe(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The arithmetic
// ─────────────────────────────────────────────────────────────────────────────

describe('computePlusTierStepTarget', () => {
  it('adds the steps', () => {
    expect(computePlusTierStepTarget(0, 1)).toBe(1);
    expect(computePlusTierStepTarget(1, 3)).toBe(4);
  });

  it('clamps to the ceiling instead of exceeding it', () => {
    expect(computePlusTierStepTarget(10, 5)).toBe(SERVER_CEILING);
  });

  it('returns null — not the unchanged level — when nothing would move', () => {
    // Returning the current level would let a caller write the metadata back and
    // report success, and the quest would mark itself paid while nothing changed.
    expect(computePlusTierStepTarget(SERVER_CEILING, 1)).toBeNull();
    expect(computePlusTierStepTarget(0, 0)).toBeNull();
    expect(computePlusTierStepTarget(0, -1)).toBeNull();
    expect(computePlusTierStepTarget(0, Number.NaN)).toBeNull();
  });

  it('floors a fractional step count', () => {
    expect(computePlusTierStepTarget(0, 2.9)).toBe(2);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Resolving the held weapon
// ─────────────────────────────────────────────────────────────────────────────

describe('findHeldWeaponInstance', () => {
  it('prefers the equipped copy over the first matching one', () => {
    const grid = makeGrid('weapon_shortsword', { count: 3 });
    const found = findHeldWeaponInstance(grid, 'weapon_shortsword');
    expect(found?.instanceId).toBe('itm_2');
  });

  it('falls back to the first copy when none is flagged equipped', () => {
    // `equipment[0]` can name a weapon the grid has since dropped. Refusing here
    // would make the reward vanish over a bookkeeping mismatch, which is strictly
    // worse than applying it to the other copy of the SAME item.
    const grid = makeGrid('weapon_shortsword', { count: 2 });
    for (const item of grid.items) item.equipped = false;
    expect(findHeldWeaponInstance(grid, 'weapon_shortsword')?.instanceId).toBe('itm_0');
  });

  it('returns null for an item id the grid does not hold', () => {
    expect(findHeldWeaponInstance(makeGrid('weapon_pistol'), 'weapon_rifle_ar')).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The server planner
// ─────────────────────────────────────────────────────────────────────────────

describe('planPlusTierStepGrant (server)', () => {
  it('moves a plain weapon up by exactly the steps', () => {
    const plan = planPlusTierStepGrant(makeGrid('weapon_pistol'), 'weapon_pistol', 1);
    expect(plan.ok).toBe(true);
    expect(plan.previousLevel).toBe(0);
    expect(plan.nextLevel).toBe(1);
    expect(plan.metadata).toEqual({ enhancementLevel: 1 });
    expect(plan.refusal).toBeNull();
  });

  it('PRESERVES the rest of the metadata bag', () => {
    // `setInstanceMetadata` REPLACES rather than merges. A planner that returned
    // only `{ enhancementLevel }` would strip every affix off a weapon the player
    // had already earned — an item that looks upgraded and is worth less.
    const grid = makeGrid('weapon_shortsword', {
      metadata: { enhancementLevel: 2, affixes: { ids: ['of_the_lion'] }, isCorrupted: true },
    });
    const plan = planPlusTierStepGrant(grid, 'weapon_shortsword', 1);
    expect(plan.ok).toBe(true);
    expect(plan.metadata).toEqual({
      enhancementLevel: 3,
      affixes: { ids: ['of_the_lion'] },
      isCorrupted: true,
    });
  });

  it('does not mutate the inventory — planning and writing are separate', () => {
    const grid = makeGrid('weapon_pistol', { metadata: { enhancementLevel: 4 } });
    planPlusTierStepGrant(grid, 'weapon_pistol', 2);
    expect(grid.items[0].metadata).toEqual({ enhancementLevel: 4 });
  });

  it('writes onto the EQUIPPED copy when the bag holds duplicates', () => {
    const grid = makeGrid('weapon_shortsword', {
      count: 2,
      metadata: { enhancementLevel: 0 },
    });
    const plan = planPlusTierStepGrant(grid, 'weapon_shortsword', 3);
    expect(plan.instanceId).toBe('itm_1');
    expect(plan.nextLevel).toBe(3);
  });

  it('clamps at the ceiling rather than exceeding it', () => {
    const plan = planPlusTierStepGrant(
      makeGrid('weapon_pistol', { metadata: { enhancementLevel: 10 } }),
      'weapon_pistol',
      5,
    );
    expect(plan.ok).toBe(true);
    expect(plan.nextLevel).toBe(SERVER_CEILING);
  });

  it('refuses at the ceiling, and says so', () => {
    const plan = planPlusTierStepGrant(
      makeGrid('weapon_pistol', { metadata: { enhancementLevel: SERVER_CEILING } }),
      'weapon_pistol',
      1,
    );
    expect(plan.ok).toBe(false);
    expect(plan.refusal).toBe('already-maxed');
    expect(plan.previousLevel).toBe(SERVER_CEILING);
    // Nothing to write. A caller that got a metadata bag here would write the
    // weapon back unchanged and could report the reward as paid.
    expect(plan.nextLevel).toBeNull();
    expect(plan.metadata).toBeNull();
    expect(plan.instanceId).toBeNull();
  });

  it('refuses a hand-edited +99 as already maxed rather than as a valid level', () => {
    const plan = planPlusTierStepGrant(
      makeGrid('weapon_pistol', { metadata: { enhancementLevel: 99 } }),
      'weapon_pistol',
      1,
    );
    expect(plan.ok).toBe(false);
    expect(plan.refusal).toBe('already-maxed');
    expect(plan.previousLevel).toBe(SERVER_CEILING);
  });

  it('refuses when no weapon is held', () => {
    const plan = planPlusTierStepGrant(makeGrid('weapon_pistol'), null, 1);
    expect(plan.ok).toBe(false);
    expect(plan.refusal).toBe('no-held-weapon');
  });

  it('refuses when the held weapon is not in the grid', () => {
    const plan = planPlusTierStepGrant(makeGrid('weapon_pistol'), 'weapon_rifle_ar', 1);
    expect(plan.ok).toBe(false);
    expect(plan.refusal).toBe('weapon-not-in-grid');
  });

  it('refuses when there is no inventory at all, and does not create one', () => {
    // `get` and not `getOrCreate`: asking what a reward may upgrade must never
    // conjure an inventory for a player who has none.
    const plan = planPlusTierStepGrant(null, 'weapon_pistol', 1);
    expect(plan.ok).toBe(false);
    expect(plan.refusal).toBe('no-held-weapon');
  });

  it('distinguishes a broken step value from a maxed weapon', () => {
    // Both refuse, and a caller that branches on the reason to tell the player
    // "nothing left to give" from "that reward is broken" must not be told the
    // wrong one.
    const grid = makeGrid('weapon_pistol', { metadata: { enhancementLevel: SERVER_CEILING } });
    expect(planPlusTierStepGrant(grid, 'weapon_pistol', 0).refusal).toBe('invalid-steps');
    expect(planPlusTierStepGrant(grid, 'weapon_pistol', 0.9).refusal).toBe('invalid-steps');
    expect(planPlusTierStepGrant(grid, 'weapon_pistol', Number.NaN).refusal).toBe('invalid-steps');
    expect(planPlusTierStepGrant(grid, 'weapon_pistol', 1).refusal).toBe('already-maxed');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The client planner
// ─────────────────────────────────────────────────────────────────────────────

describe('planQuestWeaponStep (client)', () => {
  it('moves a plain weapon with no metadata at all', () => {
    // The common case: an item that was never smithed carries no bag, and a rule
    // that refused here would leave a legacy save permanently unrewardable.
    const plan = planQuestWeaponStep(undefined, 'shortsword', 1);
    expect(plan.ok).toBe(true);
    expect(plan.previousLevel).toBe(0);
    expect(plan.nextLevel).toBe(1);
    expect(plan.metadata?.enhancementLevel).toBe(1);
  });

  it('synthesises metadata for a plain item, keeping the base id', () => {
    const plan = planQuestWeaponStep(undefined, 'shortsword', 2);
    expect(plan.metadata?.baseItemId).toBe('shortsword');
    expect(plan.metadata?.isCorrupted).toBe(false);
    expect(plan.metadata?.affixes).toEqual(EMPTY_LOOT_AFFIX_SET);
  });

  it('PRESERVES affixes and corruption across the grant', () => {
    const plan = planQuestWeaponStep(clientMetadata(2), 'shortsword', 1);
    expect(plan.ok).toBe(true);
    expect(plan.nextLevel).toBe(3);
    expect(plan.metadata?.affixes).toEqual(AFFIXES);
  });

  it('refuses at the ceiling', () => {
    const plan = planQuestWeaponStep(clientMetadata(CLIENT_CEILING), 'shortsword', 1);
    expect(plan.ok).toBe(false);
    expect(plan.refusal).toBe('already-maxed');
    expect(plan.metadata).toBeNull();
  });

  it('refuses a hand-edited +99 as already maxed, matching the server', () => {
    // `readFrontierItemMetadata` accepts any finite level >= 0, so without the
    // planner's own clamp this would read 99, compute min(12, 100) === 12, decide
    // the weapon HAD moved, and quietly rewrite it down to +12 — while the server
    // refused the very same reward. The clamp is what makes the two agree.
    const plan = planQuestWeaponStep(clientMetadata(99), 'shortsword', 1);
    expect(plan.ok).toBe(false);
    expect(plan.refusal).toBe('already-maxed');
    expect(plan.previousLevel).toBe(CLIENT_CEILING);
  });

  it('refuses a broken step value', () => {
    expect(planQuestWeaponStep(clientMetadata(0), 'shortsword', 0).refusal).toBe('invalid-steps');
    expect(planQuestWeaponStep(clientMetadata(0), 'shortsword', 0.9).refusal).toBe('invalid-steps');
    expect(planQuestWeaponStep(clientMetadata(0), 'shortsword', -1).refusal).toBe('invalid-steps');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// DRIFT: the same input must produce the same answer on both sides
// ─────────────────────────────────────────────────────────────────────────────

describe('server and client planners agree', () => {
  const LEVELS = [0, 1, 5, 10, 11, 12, 13, 99];
  const STEP_SETS = [1, 2, 3, 5, 12, 0, -1, 0.9, 2.9, Number.NaN];

  for (const level of LEVELS) {
    for (const steps of STEP_SETS) {
      it(`level ${level} + ${String(steps)} steps`, () => {
        const server = planPlusTierStepGrant(
          makeGrid('weapon_shortsword', { metadata: { enhancementLevel: level } }),
          'weapon_shortsword',
          steps,
        );
        const client = planQuestWeaponStep(clientMetadata(level), 'shortsword', steps);

        expect(client.ok).toBe(server.ok);
        expect(client.nextLevel).toBe(server.nextLevel);
        expect(client.previousLevel).toBe(server.previousLevel);
        // The refusal reason must match too: a client that said "already maxed"
        // where the server said "broken reward" would show the player a
        // different explanation than the one the authority actually applied.
        expect(client.refusal).toBe(server.refusal);
      });
    }
  }
});