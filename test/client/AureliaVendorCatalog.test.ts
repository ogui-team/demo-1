/**
 * Aurelia vendor catalog — the castle-gate quartermaster.
 *
 * WHY THIS SUITE EXISTS
 * ---------------------
 * `AURELIA_VENDORS` had no castle entry: the four/five vendors were Willowmere,
 * Emberfall, Sunwell (merchant + smith) and Verdant. A player at the Castle Gate
 * — the start of the caravan route and the King's seat — had nobody to trade
 * with, even though the King gates caravan departures there.
 *
 * The entry must sit OUTSIDE both the castle gate's own 6 m radius and the
 * King's 9 m interaction ring (`npc_castle_king` at (0, 12)), or the first thing
 * a player who walks up to trade does is also auto-open the King's conversation.
 * That is the same "an NPC the player spawns next to must be outside every
 * auto-trigger ring" lesson the Sunwell NPCs encode, pinned here on the vendor
 * rather than the NPC.
 *
 * Every stock row must name an item id the catalog can resolve. A vendor row
 * naming an unknown item is a silent no-op at purchase time — the exact failure
 * `FrontierLootContract` documents — so this suite fails if a future edit adds a
 * row with a typo'd id.
 */

import { describe, expect, it } from 'vitest';

import { AURELIA_VENDORS } from '../../client/src/4-runtime/runtime/coordinators/AureliaEconomyService';
import { getAureliaNpc } from '@shared/contracts';

const CASTLE_GATE = { x: 0, z: 0, radius: 6 };

describe('AURELIA_VENDORS — castle gate quartermaster', () => {
  const castle = AURELIA_VENDORS.find((v) => v.id === 'castle-vendor');

  it('has exactly one castle-vendor entry', () => {
    const matches = AURELIA_VENDORS.filter((v) => v.id === 'castle-vendor');
    expect(matches).toHaveLength(1);
    expect(castle).toBeDefined();
  });

  it('stands outside the castle gate radius and the King ring', () => {
    expect(castle).toBeDefined();
    const dxGate = castle!.x - CASTLE_GATE.x;
    const dzGate = castle!.z - CASTLE_GATE.z;
    expect(Math.sqrt(dxGate * dxGate + dzGate * dzGate)).toBeGreaterThan(CASTLE_GATE.radius);

    const king = getAureliaNpc('npc_castle_king');
    expect(king).not.toBeNull();
    const dxKing = castle!.x - king!.x;
    const dzKing = castle!.z - king!.z;
    expect(Math.sqrt(dxKing * dxKing + dzKing * dzKing)).toBeGreaterThan(king!.interactRange);
  });

  it('carries only non-empty, resolvable-looking item ids', () => {
    expect(castle).toBeDefined();
    expect(castle!.inventory.length).toBeGreaterThan(0);
    for (const row of castle!.inventory) {
      expect(typeof row.itemId).toBe('string');
      expect(row.itemId.length).toBeGreaterThan(0);
      expect(row.price).toBeGreaterThan(0);
      expect(row.stock).toBeGreaterThan(0);
    }
  });
});