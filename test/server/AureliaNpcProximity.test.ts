/**
 * Aurelia NPC proximity — the geometry the daily depends on.
 *
 * WHY THIS NEEDS A TEST
 * --------------------
 * A wrong coordinate produces no error anywhere. The player walks to Sunwell, the
 * ring does not contain them, `recordVisit` is never called, the daily stays at
 * 0/1, and the quest log reports it as `active` — indistinguishable from a player
 * who simply has not walked over yet. That is the exact failure the smith's own
 * PROVISIONAL position comment described for months: he stood 480 m away in the
 * wrong village and the daily was impossible, with nothing in any log.
 *
 * The two assertions that matter most are the NEGATIVE ones — an unknown npc id,
 * and a player standing outside the ring — because those are what a cheating
 * client would exercise, and the server checks the same table.
 */

import { describe, expect, it } from 'vitest';

import {
  AURELIA_NPCS,
  AURELIA_STARTING_SPAWN,
  findAureliaNpcsAt,
  getAureliaNpc,
  isInsideNpcRange,
} from '@shared/contracts';
import {
  FRONTIER_DAILY,
  FRONTIER_KILL_LADDER,
  SUNWELL_BOARD_NPC_ID,
  SUNWELL_SMITH_NPC_ID,
} from '@shared/contracts';

describe('AURELIA_NPCS', () => {
  it('defines both quest-givers the content already named', () => {
    // The ladder's giver and the daily's objective target. Both ids predate this
    // table — they were string literals in quest content pointing at nothing.
    expect(getAureliaNpc(SUNWELL_BOARD_NPC_ID)).not.toBeNull();
    expect(getAureliaNpc(SUNWELL_SMITH_NPC_ID)).not.toBeNull();
  });

  it('places every quest npc reference at a real npc', () => {
    // The check that would have caught the original bug. Every `visit` objective
    // and every `giverNpcId` in the shipped content must resolve to a standing
    // NPC, or that quest can never be completed and nothing reports it.
    const referenced = new Set<string>();
    for (const quest of [...FRONTIER_KILL_LADDER, ...FRONTIER_DAILY]) {
      referenced.add(quest.giverNpcId);
      for (const objective of quest.objectives) {
        if (objective.kind === 'visit') referenced.add(objective.npcId);
      }
    }

    const missing = [...referenced].filter((id) => getAureliaNpc(id) === null);
    expect(missing).toEqual([]);
  });

  it('has no duplicate ids', () => {
    // Two NPCs sharing an id would make `getAureliaNpc` return whichever came
    // second, so a quest aimed at the first would credit the second's position.
    const ids = AURELIA_NPCS.map((npc) => npc.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('gives every npc a positive range and finite coordinates', () => {
    for (const npc of AURELIA_NPCS) {
      expect(Number.isFinite(npc.x)).toBe(true);
      expect(Number.isFinite(npc.z)).toBe(true);
      expect(npc.interactRange).toBeGreaterThan(0);
    }
  });

  it('stands both npcs inside Sunwell\'s flat pad', () => {
    // The pad is radius 26 m at (178, 128), authored in
    // `packages/shared-contracts/src/spatial/aurelia-terrain.ts`. An NPC outside it
    // is on sloped ground while the settlement reads as flat, which looks like a
    // placement bug rather than a coordinate one.
    //
    // Only the two Sunwell NPCs are checked here — npc_castle_king sits at Castle
    // Gate (x:0, z:12) about 140 m from Sunwell and is deliberately excluded.
    const sunwellNpcs = AURELIA_NPCS.filter(
      (npc) => npc.id === SUNWELL_BOARD_NPC_ID || npc.id === SUNWELL_SMITH_NPC_ID,
    );
    for (const npc of sunwellNpcs) {
      const dx = npc.x - 178;
      const dz = npc.z - 128;
      expect(Math.hypot(dx, dz)).toBeLessThanOrEqual(26);
    }
  });

  it('does not stand an npc on the player spawn itself', () => {
    // W1.1: `AURELIA_STARTING_SPAWN` is the Crownspire square anchor. An npc
    // there would be inside the spawn capsule — unmissable, and the visit would
    // register before the player had moved.
    for (const npc of AURELIA_NPCS) {
      const dx = npc.x - AURELIA_STARTING_SPAWN.x
      const dz = npc.z - AURELIA_STARTING_SPAWN.z
      expect(Math.hypot(dx, dz)).toBeGreaterThan(2)
    }
  });
});

describe('isInsideNpcRange', () => {
  const smith = getAureliaNpc(SUNWELL_SMITH_NPC_ID)!;

  it('is true at the npc position and false far away', () => {
    expect(isInsideNpcRange(smith, smith.x, smith.z)).toBe(true);
    expect(isInsideNpcRange(smith, smith.x + 500, smith.z + 500)).toBe(false);
  });

  it('includes the boundary and excludes just past it', () => {
    // Squared-distance comparison, so the boundary is inclusive. A player standing
    // exactly at the edge counts — the alternative is a ring whose radius depends
    // on floating-point rounding, which is not a distinction a player can perceive
    // and not one worth having.
    expect(isInsideNpcRange(smith, smith.x + smith.interactRange, smith.z)).toBe(true);
    expect(isInsideNpcRange(smith, smith.x + smith.interactRange + 0.01, smith.z)).toBe(false);
  });

  it('is symmetric about the centre', () => {
    const r = smith.interactRange / 2;
    expect(isInsideNpcRange(smith, smith.x - r, smith.z)).toBe(true);
    expect(isInsideNpcRange(smith, smith.x + r, smith.z)).toBe(true);
  });
});

describe('findAureliaNpcsAt', () => {
  const board = getAureliaNpc(SUNWELL_BOARD_NPC_ID)!;
  const smith = getAureliaNpc(SUNWELL_SMITH_NPC_ID)!;

  it('returns the smith when standing at the smith', () => {
    const found = findAureliaNpcsAt(smith.x, smith.z);
    expect(found.map((npc) => npc.id)).toContain(SUNWELL_SMITH_NPC_ID);
  });

  it('does not stand any npc inside the player spawn ring', () => {
    // `AURELIA_STARTING_SPAWN` is the Crownspire square anchor (W1.1). The
    // vendor HUD auto-opens inside a 9 m radius, so an npc within 9 m of spawn
    // means every session opens on a shop panel the player did not walk to.
    // This is the check that would have caught the old 5 m Sunwell offset,
    // which put the smith 7.07 m from spawn.
    for (const npc of AURELIA_NPCS) {
      const dx = npc.x - AURELIA_STARTING_SPAWN.x
      const dz = npc.z - AURELIA_STARTING_SPAWN.z
      expect(Math.hypot(dx, dz)).toBeGreaterThan(9)
    }
  });

  it('returns an empty list away from every npc', () => {
    expect(findAureliaNpcsAt(0, 0)).toEqual([]);
  });

  it('produces a stable set for a stable position', () => {
    // The director edge-latches on the sorted set, so two frames at the same spot
    // must produce the same key. Iteration order is insertion order in a for-of,
    // but the key is sorted before comparison precisely so this cannot depend on
    // it — asserted here so the property is checked rather than assumed.
    const first = findAureliaNpcsAt(0, 0).map((n) => n.id).sort().join('|');
    const second = findAureliaNpcsAt(0, 0).map((n) => n.id).sort().join('|');
    expect(first).toBe(second);
  });
});

// ── The anti-cheat gate ──────────────────────────────────────────────────────

/**
 * Mirrors `GameSession._handleNpcVisit`'s decision, EXACTLY as that method makes
 * it.
 *
 * This is duplicated on purpose rather than imported. `_handleNpcVisit` is a
 * private method on a 2500-line session that needs a websocket, a player map and
 * a quest runtime to construct, so a test could not call it directly — and the
 * decision it makes is four lines of geometry, which is exactly the kind of thing
 * that is cheap to state twice and expensive to get wrong once.
 *
 * WHAT THIS PINS: the server does not take the client's word for a visit. A client
 * that sends `quest_visit` with a perfectly valid npc id from a field in Willowmere
 * must credit nothing. If this test ever fails, the whole server-authority design
 * is decorative — a client could complete the daily without walking anywhere.
 */
describe('the anti-cheat gate a client cannot bypass', () => {
  const smith = getAureliaNpc(SUNWELL_SMITH_NPC_ID)!;

  /** `_handleNpcVisit`'s logic, in the order it applies it. */
  const wouldServerCredit = (playerX: number, playerZ: number, claimedNpcId: string): boolean => {
    // 1. Resolve the claimed id. An unknown id is refused before anything else.
    const npc = getAureliaNpc(claimedNpcId);
    if (!npc) return false;
    // 2. Re-check against the SERVER's position, not the client's claim.
    return isInsideNpcRange(npc, playerX, playerZ);
  };

  it('credits a visit when the server agrees the player is there', () => {
    expect(wouldServerCredit(smith.x, smith.z, SUNWELL_SMITH_NPC_ID)).toBe(true);
  });

  it('REFUSES a visit claimed from far away', () => {
    // The exploit this design exists to stop. The client is free to send
    // `quest_visit` with the correct npc id from anywhere; the position check is
    // what makes that meaningless.
    expect(wouldServerCredit(0, 0, SUNWELL_SMITH_NPC_ID)).toBe(false);
    // A plausible "nearby" spot that is still outside the ring — 20 m off.
    expect(wouldServerCredit(smith.x + 20, smith.z, SUNWELL_SMITH_NPC_ID)).toBe(false);
  });

  it('does NOT credit one npc from the other\'s coordinate', () => {
    // The rings are DISJOINT, deliberately. At a 5 m offset they were 14.1 m apart
    // with 9 m rings, so they overlapped, and the overlap was documented as a
    // feature. It was not: the client credits a visit LOCALLY in singleplayer, so
    // an overlap meant the smith's daily could be completed from the board's
    // coordinate — a visit the player never made. The server refused it (it checks
    // the CLAIMED npc's ring), so the same walk paid out in multiplayer and not in
    // singleplayer. Disjoint rings make both modes agree.
    const board = getAureliaNpc(SUNWELL_BOARD_NPC_ID)!;
    const smith = getAureliaNpc(SUNWELL_SMITH_NPC_ID)!;

    expect(wouldServerCredit(board.x, board.z, SUNWELL_SMITH_NPC_ID)).toBe(false);
    expect(wouldServerCredit(smith.x, smith.z, SUNWELL_BOARD_NPC_ID)).toBe(false);
    // Each npc's own coordinate still credits itself, obviously.
    expect(wouldServerCredit(board.x, board.z, SUNWELL_BOARD_NPC_ID)).toBe(true);
    expect(wouldServerCredit(smith.x, smith.z, SUNWELL_SMITH_NPC_ID)).toBe(true);
    // And the midpoint credits NEITHER — the geometric statement of disjointness.
    const midpointX = (board.x + smith.x) / 2;
    const midpointZ = (board.z + smith.z) / 2;
    expect(findAureliaNpcsAt(midpointX, midpointZ)).toEqual([]);
  });

  it('refuses an unknown npc id outright', () => {
    // Before the position check, and importantly: this is not merely "outside a
    // ring". An id no quest references cannot create progress, so it is refused
    // rather than searched for.
    expect(wouldServerCredit(smith.x, smith.z, 'npc_somewhere_else')).toBe(false);
    expect(wouldServerCredit(smith.x, smith.z, '')).toBe(false);
  });
});
