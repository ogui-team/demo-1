import { describe, expect, it } from 'vitest';

import { createPlayerState } from '../../../../server/src/session/playerSessionRuntime';
import { listTropicalHorrorArchetypes, DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID } from '../../../../client/src/2-systems/ArchetypeDefinitions';
import { FRONTIER_ARCHETYPES, deriveFrontierStats } from '../../../../client/src/2-systems/gameplay/systems/frontier/FrontierContracts';

/**
 * Two class systems, both called "archetype", and a sheet that wins on the wrong axis.
 *
 * THE BUG
 * -------
 * `archetypeId` is the TropicalHorror id — it decides APPEARANCE. `frontierArchetypeId`
 * is the D2 sheet class — it decides STATS. `sessionContracts.ts` says so in one line, and
 * `resolvePlayerArchetypeRuntimeState` implemented it on the STATS side by reading the
 * shared Frontier table whenever a sheet was present.
 *
 * It then returned a hardcoded `DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID` for `archetypeId`.
 * The sheet won the argument and took the loser's field with it. Nothing crashed and
 * nothing was logged: on first spawn the player still looked right, because
 * `createPlayerState` receives `options.appearance` carrying the real pick. The damage
 * only showed on the SECOND read of the same value:
 *
 *   · the appearance fallback at `playerSessionRuntime.ts:315` — a reconnect or late join
 *     without an `appearance` payload rebuilt the player as the default altar, so a Ravager
 *     silently became the default on rejoin;
 *   · the scoreboard line, which sends `archetypeId` beside `archetypeName` — the roster
 *     showed the sheet's class NAME beside the default altar's id, disagreeing on one row.
 *
 * So the stored lobby record was right and the derived runtime value was wrong: §3's
 * diagnostic tell — correct data, wrong result, because a later derivation overwrote it.
 *
 * WHY THIS IS A TEST AND NOT A COMMENT
 * ------------------------------------
 * `archetypeId: DEFAULT_…` reads as a deliberate "the sheet overrides everything" and is
 * invisible in review. Only a case that names Ravager, supplies a Ranger sheet, and
 * demands both survive can fail here.
 */

const ALTARS = listTropicalHorrorArchetypes();
const NON_DEFAULT_ALTAR = ALTARS.find((a) => a.id !== DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID);

/**
 * `createPlayerState` is the exported entry point `GameSession.addPlayer` uses, so this
 * exercises the real path rather than a test-only re-export of the private resolver.
 */
const makePlayer = (options: {
  archetypeId?: string;
  frontierArchetypeId?: string;
  allocation?: { strength: number; dexterity: number; vitality: number; energy: number };
}) => createPlayerState({
  id: 'p1',
  name: 'Probe',
  spawn: { x: 0, y: 0, z: 0 },
  now: 0,
  ...options,
} as Parameters<typeof createPlayerState>[0]);

describe('a character sheet decides STATS without overwriting the player\u2019s altar', () => {
  it('keeps the chosen altar id when a sheet is present', () => {
    expect(NON_DEFAULT_ALTAR, 'the fixture needs an altar that is not the default').toBeDefined();
    expect(NON_DEFAULT_ALTAR!.id).not.toBe(DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID);

    const player = makePlayer({
      archetypeId: NON_DEFAULT_ALTAR!.id,
      frontierArchetypeId: 'ranger',
      allocation: { strength: 8, dexterity: 22, vitality: 14, energy: 12 },
    });

    // THE ASSERTION. Before the fix this was DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID.
    expect(player.archetypeId).toBe(NON_DEFAULT_ALTAR!.id);
  });

  it('still derives the stats from the sheet, not from the altar', () => {
    const player = makePlayer({
      archetypeId: DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID,
      frontierArchetypeId: 'ranger',
      allocation: { strength: 8, dexterity: 22, vitality: 14, energy: 12 },
    });

    // The sheet is the stats authority. Asserted against the SHARED derivation rather
    // than a literal, so retuning a coefficient moves both sides together and the test
    // still catches a divergence.
    const sheet = deriveFrontierStats(FRONTIER_ARCHETYPES.ranger, {
      strength: 8, dexterity: 22, vitality: 14, energy: 12,
    });

    expect(player.maxHealth).toBe(sheet.maxHealth);
    expect(player.maxMana).toBe(sheet.maxMana);
    expect(player.damageMultiplier).toBe(sheet.damageMultiplier);

    // And specifically NOT the altar's table, which is what the lobby used to print.
    const altarStats = ALTARS.find((a) => a.id === DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID)!.stats;
    expect(player.maxHealth).not.toBe(altarStats.maxHealth);
  });

  it('still falls back to the altar table when no sheet exists', () => {
    // THE LEGITIMATE CASE THAT MUST STAY CLEAN. A player who never made a sheet is
    // genuinely governed by the altar table, and this branch is what they get.
    const player = makePlayer({ archetypeId: DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID });

    const altar = ALTARS.find((a) => a.id === DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID)!;
    expect(player.archetypeId).toBe(DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID);
    expect(player.maxHealth).toBe(altar.stats.maxHealth);
    expect(player.maxMana).toBe(altar.stats.maxMana);
  });
});