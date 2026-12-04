/**
 * CLASS-001 — the class you pick is the kit you spawn with.
 *
 * THE BUG THIS LOCKS
 * ------------------
 * An Arcanist pressed PLAY ONLINE and got pistol + knife. Three separate
 * writers agreed on the wrong answer, and no one of them was "the bug":
 *
 *  1. `SpawnSystem.spawnPlayer` overwrote `player.equipment` — which
 *     `createPlayerState` had just derived from the character sheet — with the
 *     player prefab's `['pistol','knife']`. Two writers of one field; the more
 *     specific one lost to the more recent one.
 *  2. The GRID inventory (the thing INVENTORY_SYNC sends, and the thing the
 *     toolbar is fed from) was seeded with the same generic starter kit for
 *     everybody: `makeDefaultInventory` had no idea a class existed.
 *  3. The archetype's `signatureAbilityId` had no reader anywhere in the tree,
 *     so the class's own spell was never granted — abilities come from items,
 *     and no item grants Frost Nova.
 *
 * The first two halves are asserted here over the REAL `SpawnSystem`, the REAL
 * `createPlayerState` and the REAL `InventoryManager`. The third half is in the
 * GAS suite, because it needs a real `AbilitySystem`.
 */
// `fs` is intercepted rather than faked wholesale: `SpawnSystem` reads the
// player prefab off disk at module load, so the real `readFileSync` has to keep
// working while the inventory writes are stilled. A full `vi.mock('fs', …)`
// here would take the prefab down with them and every case below would be
// measuring nothing.
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    existsSync: vi.fn((path: unknown) => actual.existsSync(path as never)),
    readFileSync: vi.fn((path: unknown, options?: never) => actual.readFileSync(path as never, options)),
    writeFileSync: vi.fn(() => undefined),
  };
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import { SpawnSystem } from '../../server/src/session/SpawnSystem';
import { createPlayerState } from '../../server/src/session/playerSessionRuntime';
import { InventoryManager } from '../../server/src/system/InventoryManager';
import { FRONTIER_ARCHETYPES } from '../../packages/shared-contracts/src/gameplay/frontier-archetypes';

/**
 * The spawn kit for an archetype, by driving the REAL derivation.
 *
 * `resolvePlayerArchetypeRuntimeState` is module-private, so the public
 * `createPlayerState` is driven instead — that is the function the join path
 * actually calls, and the one whose output `SpawnSystem` used to throw away.
 *
 * The allocation is the ARCHETYPE'S OWN, not `null`: `resolveAuthoritativeCharacter`
 * requires a budget-legal allocation to accept a sheet at all, and a null one
 * falls back to the default class. That fallback is correct behaviour (a sheet
 * the server cannot read must not become a custom character), and a test that
 * passed null would be asserting the fallback's kit and calling it the class's.
 */
function playerFor(frontierArchetypeId: string) {
  return createPlayerState({
    id: `player-${frontierArchetypeId}`,
    name: 'Test',
    appearance: null,
    archetypeId: 'tropicalhorror_ravager',
    frontierArchetypeId,
    allocation: FRONTIER_ARCHETYPES[frontierArchetypeId as keyof typeof FRONTIER_ARCHETYPES].baseAllocation,
    spawn: { x: 0, y: 1, z: 0 },
    now: 0,
  } as never);
}

describe('CLASS-001 — a class spawns with its own kit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('the prefab does not overwrite the class-derived loadout', () => {
    // THE REGRESSION for writer #1. Without the preservation in `spawnPlayer`,
    // an Arcanist's `spiritSwarmStaff` is replaced by the prefab's pistol.
    //
    // The expected kit is DERIVED from the archetype, not written out here.
    // It used to be the literal `['spiritSwarmStaff']`, and the archetype's
    // `startItems` were rebalanced afterwards — every class gained a Secondary
    // and a Spellbook — which turned this assertion into a check on a data
    // change rather than on the behaviour it is here to protect. A hardcoded
    // kit in a test about "the class kit is not overwritten" is a kit that
    // goes stale the next time the class is rebalanced, and the failure then
    // reads as a bug in the server.
    //
    // Derived, the assertion says what it means: the loadout the archetype
    // defines is the loadout the player gets.
    const expectedKit = FRONTIER_ARCHETYPES.arcanist.startItems.map((item) => item.itemId);
    expect(expectedKit.length).toBeGreaterThan(0);

    const player = playerFor('arcanist');
    expect(player.equipment).toEqual(expectedKit);

    const result = new SpawnSystem().spawnPlayer({ ...player } as never, 'player_v1', { x: 0, y: 1, z: 0 });

    expect(result.player.equipment).toEqual(expectedKit);
    // …and it reaches the replicated entity, not just the player record. Two
    // consumers of one kit; a fix on one of them is half a fix.
    expect(result.entity.equipment).toEqual(expectedKit);
    // The class's own first weapon is the one announced as held — NOT the
    // prefab's `equipped`, which names a weapon this class does not carry.
    expect(result.entity.activeWeaponId).toBe(expectedKit[0]);
  });

  it('every archetype keeps its own signature weapon through the same path', () => {
    // Not just the Arcanist. A fix that only special-cased the arcanist is how
    // the other two classes become the silent regression.
    for (const archetypeId of Object.keys(FRONTIER_ARCHETYPES)) {
      const player = playerFor(archetypeId);
      const result = new SpawnSystem().spawnPlayer({ ...player } as never, 'player_v1', { x: 0, y: 1, z: 0 });
      expect(result.player.equipment, `${archetypeId} lost its kit`).toEqual(player.equipment);
      expect(result.player.equipment.length, `${archetypeId} kits on nothing`).toBeGreaterThan(0);
    }
  });

  it('a player with no class kit still falls back to the prefab', () => {
    // The preservation must not turn the prefab into dead code: a hand-built
    // player state with an empty kit is a real input (bots, tests), and it has
    // to keep getting the prefab's weapon rather than nothing.
    const player = { equipment: [] as string[] };
    const result = new SpawnSystem().spawnPlayer(player as never, 'player_v1', { x: 0, y: 1, z: 0 });

    expect(result.player.equipment.length).toBeGreaterThan(0);
    expect(result.entity.equipment!.length).toBeGreaterThan(0);
  });

  it('falls back for a player record with no equipment field at all', () => {
    // THE REGRESSION IN BOTH SHAPES. "Absent" and "present but empty" are two
    // states of one optional field and they mean the same thing — no class kit —
    // but only the first one is enough to crash a naive length read, which is
    // what happened on this line's first run: `test/server/SpawnSystem.test.ts`
    // builds a player by hand, omits `equipment`, and took the whole suite down
    // with a TypeError rather than a wrong answer.
    const player = {} as { equipment?: string[] };
    expect(player.equipment).toBeUndefined();

    const result = new SpawnSystem().spawnPlayer(player as never, 'player_v1', { x: 0, y: 1, z: 0 });

    expect(result.player.equipment.length).toBeGreaterThan(0);
    expect(result.entity.equipment!.length).toBeGreaterThan(0);
  });

  describe('the grid the toolbar is fed from', () => {
    let existsSpy: ReturnType<typeof vi.fn>;
    let readSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      existsSpy = fs.existsSync as unknown as ReturnType<typeof vi.fn>;
      readSpy = fs.readFileSync as unknown as ReturnType<typeof vi.fn>;
      // Nothing on disk: every case below is a FIRST-TIME player, which is the
      // branch `getOrCreate` seeds and therefore the only branch the class kit
      // can reach.
      existsSpy.mockReturnValue(false);
      readSpy.mockReturnValue('{}' as never);
    });

    it('seeds the class weapon for a first-time player', () => {
      // THE REGRESSION for writer #2. A first-time Arcanist's GRID — what
      // INVENTORY_SYNC sends to the toolbar — used to be pistol + knife.
      const inventory = new InventoryManager().getOrCreate(
        'arcanist-1',
        ['spiritSwarmStaff', 'shotgun', 'tome_frost_nova'],
      );

      const itemIds = inventory.items.map((item) => item.itemId);
      expect(itemIds).toContain('weapon_spiritSwarmStaff');
      expect(itemIds).toContain('weapon_shotgun');
      expect(itemIds).toContain('tome_frost_nova');
      expect(itemIds.filter((itemId) => itemId === 'torch')).toHaveLength(1);
      expect(itemIds).not.toContain('weapon_pistol');

      // The class's own weapon is WORN, not merely present: the toolbar equips
      // the first row, and "first" is "in your hand at spawn".
      const staff = inventory.items.find((item) => item.itemId === 'weapon_spiritSwarmStaff');
      expect(staff?.equipped).toBe(true);
      expect(inventory.equippedWeapon).toBe(staff?.instanceId);
      const tome = inventory.items.find((item) => item.itemId === 'tome_frost_nova');
      expect(tome?.equipped).toBe(false);
      expect(tome?.gridY).toBeGreaterThanOrEqual(2);
      expect(tome?.gridX).not.toBe(staff?.gridX);
    });

    it('leaves the generic kit alone when there is no class loadout', () => {
      // The pre-class behaviour, preserved on purpose: a caller with no kit
      // still gets the starter pistol and knife rather than an empty bag.
      const inventory = new InventoryManager().getOrCreate('generic-1');
      const itemIds = inventory.items.map((item) => item.itemId);

      expect(itemIds).toContain('weapon_pistol');
      expect(itemIds).toContain('weapon_knife');
      expect(itemIds.filter((itemId) => itemId === 'torch')).toHaveLength(1);
    });

    it('stores new characters separately and does not change another character inventory', () => {
      const manager = new InventoryManager();
      const returning = manager.getOrCreate('character-returning', ['spiritSwarmStaff']);
      returning.items = [];

      const created = manager.getOrCreate('character-new', ['tome_frost_nova']);

      expect(created.items.map((item) => item.itemId)).toContain('tome_frost_nova');
      expect(created.items.map((item) => item.itemId)).toContain('torch');
      expect(returning.items).toEqual([]);
      expect(manager.get('character-returning')?.items).toEqual([]);
    });

    it('does not re-seed a returning player\'s own bag', () => {
      // The guard on the other side: seeding is for first-time players only. An
      // Arcanist who sold their staff must not have one handed back by the join
      // handler — the same bug wearing the opposite hat.
      const savedOff = new InventoryManager().getOrCreate('arcanist-returning', ['spiritSwarmStaff']);
      for (const item of [...savedOff.items]) {
        savedOff.items.length = 0;
        break;
      }

      readSpy.mockReturnValue(JSON.stringify(savedOff) as never);
      existsSpy.mockReturnValue(true);

      const rejoined = new InventoryManager().getOrCreate('arcanist-returning', ['spiritSwarmStaff']);
      expect(rejoined.items.some((item) => item.itemId === 'weapon_spiritSwarmStaff')).toBe(false);
      expect(rejoined.items.some((item) => item.itemId === 'torch')).toBe(false);
    });
  });
});
