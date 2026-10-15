/**
 * The loot a frontier mob can actually drop must be a weapon the player can
 * hold — and the report that prompted this file is exactly that not happening.
 *
 * WHAT THE PLAYER SAW
 * -------------------
 * "Enemy mobs didn't drop any of the newly implemented weapons, maybe one bow
 * was dropped, which was buggy — no model, no arrow."
 *
 * WHAT WAS ACTUALLY TRUE
 * ----------------------
 * The frontier drop tables emit exactly two weapon ids, `weapon_scimitar` and
 * `weapon_bow`. Neither resolves to a `WEAPON_PRESETS` key: the resolver strips
 * the `weapon_` prefix and looks up `scimitar` and `bow`, neither of which is a
 * preset, and the alias table knew about neither. So the loot path's
 * `giveWeapon(player, 'bow', -1)` found no definition, registered nothing, and
 * the bow the player picked up was a bag row with no weapon behind it — nothing
 * to fire, nothing to draw, no view model, and no arrow, because a weapon that
 * never registered has no presets' worth of anything.
 *
 * That is the doctrine's recurring shape wearing a content hat: two writers of
 * one vocabulary. The drop table authored `weapon_bow`, the presets authored
 * `quetzalBow`, and the only thing that could have said they are the same weapon
 * — the alias table — had no entry, and the failure at every layer was "unknown
 * item", which is a normal return value.
 *
 * The asserted contract is therefore not "the bow is fun" but narrower and
 * permanent: EVERY weapon id the frontier tables can drop resolves through the
 * SAME function the toolbar and the loot bridge use, to a preset that exists.
 * A drop table entry that fails that is a drop the player can see and cannot use.
 */
import { describe, expect, it, vi } from 'vitest';
import { LOOT_TABLES } from '../../server/src/actor/FrontierLootTable';
import { resolveCombatWeaponKey } from '@shared/contracts';
import { WEAPON_PRESETS } from '@shared/contracts';
import { WeaponSystem } from '../../client/src/2-systems/gameplay/systems/combat/WeaponSystem';
import {
  normalizeSilhouetteKey,
  resolveWeaponSilhouetteClass,
  WeaponSilhouetteClass,
} from '../../client/src/2-systems/gameplay/game/WeaponViewModelFactory';

/** Every weapon item id any frontier table can roll. */
const droppableWeaponIds: readonly string[] = LOOT_TABLES
  .flatMap((table) => table.entries)
  .map((entry) => entry.itemId)
  .filter((itemId) => itemId.startsWith('weapon_'));

describe('frontier drops resolve to real weapons', () => {
  it('the tables do drop weapons', () => {
    // The guard that keeps the rest of this file meaningful: an empty list would
    // make every assertion below pass by never running.
    expect(droppableWeaponIds.length).toBeGreaterThan(0);
  });

  it('every droppable weapon id resolves to a preset', () => {
    const unresolved = droppableWeaponIds.filter((itemId) => {
      const key = resolveCombatWeaponKey(itemId);
      return key === null || WEAPON_PRESETS[key] === undefined;
    });

    // Per id, not a count: "2 weapons cannot be used" is not actionable and
    // "weapon_bow has no preset" is.
    expect(unresolved).toEqual([]);
  });

  it('the bow drop resolves to the longbow the player can actually draw', () => {
    // THE REGRESSION, named. `weapon_bow` is the drop; `quetzalBow` is the
    // longbow with a model, a hold-to-draw and an arrow. The alias is what
    // connects them.
    const key = resolveCombatWeaponKey('weapon_bow');
    expect(key).toBe('quetzalBow');
    const preset = WEAPON_PRESETS[key as string];
    expect(preset?.type).toBe('projectile');
    // …and it is the one with a draw, so the drop cannot silently be a pistol.
    expect(preset?.charge).toBeDefined();
  });
});

describe('a dropped bow becomes a weapon the player can hold', () => {
  /**
   * The REAL weapon system, stubbed only where the code under test does not
   * reach. Everything the grant path reads — the definition table, the
   * resolution, the ammo — is the shipped one.
   */
  function makeWeaponSystem(): WeaponSystem {
    const system = new WeaponSystem(
      {
        getBody: vi.fn(() => undefined),
        overlapSphere: vi.fn(() => []),
        raycastFirst: vi.fn(() => null),
        addBody: vi.fn(),
        removeBody: vi.fn(),
      } as never,
      { applyDamage: vi.fn(() => 10) } as never,
      { set: vi.fn() } as never,
      {
        entityManager: {
          createEntity: vi.fn(() => ({ id: 'proj-1', addComponent: vi.fn() })),
          getEntity: vi.fn(() => ({ setPosition: vi.fn() })),
          destroyEntity: vi.fn(),
        } as never,
        prefabSystem: { create: vi.fn(() => ({ id: 'visual-1' })) } as never,
        multiplayer: { connected: true, sendGameplayCommand: vi.fn() } as never,
      },
    );
    system.registerPresets();
    return system;
  }

  it('grants from the drop table id, exactly as the loot bridge calls it', () => {
    // WHAT THE PLAYER HIT. The frontier director hands `giveWeapon` the id the
    // drop carried — `weapon_bow`, straight out of `LOOT_TABLES` — and until the
    // resolution moved inside the weapon system that call found no definition,
    // returned false, and left the player holding a bag row. This drives the
    // REAL call the loot bridge makes, with no prefix-stripping at the call
    // site, because that strip was the bug.
    const system = makeWeaponSystem();
    const player = 'player-drop';

    const granted = system.giveWeapon(player, 'weapon_bow', 15);

    expect(granted, 'the drop granted a weapon').toBe(true);
    expect(system.getDefinition('quetzalBow')?.name).toBe('Quetzal Recurve Bow');
    // Stored under the RESOLVED key, and only that one: inside the system there
    // is one vocabulary. `getInventoryEntry` is a lookup, not a resolver — the
    // grid id is translated at the door (`giveWeapon` / `equip`), which is what
    // keeps the alias table in one place instead of at every read.
    expect(system.getInventoryEntry(player, 'quetzalBow')).toBeDefined();

    // …and equipping it puts the longbow in hand, not a pistol: the draw is the
    // tell that this is the bow with a charge block rather than the sidearm the
    // classifier's default arm would have drawn.
    expect(system.equip(player, 'weapon_bow')).toBe(true);
    expect(system.getEquipped(player)).toBe('quetzalBow');

    // A first grant equips (nothing was held); a SECOND one must not. That is
    // the loot rule the director's docblock is protecting — walking over a
    // corpse must not swap the weapon out of the player's hands mid-fight — and
    // it is asserted from the weapon system's side because the system, not the
    // caller, is what makes it true.
    const second = 'player-drop-second';
    system.giveWeapon(second, 'weapon_pistol', 48);
    expect(system.getEquipped(second)).toBe('pistol');
    system.giveWeapon(second, 'weapon_bow', 15);
    expect(system.getEquipped(second)).toBe('pistol');
  });

  it('drops a bow that can be drawn and loosed', () => {
    // The whole point of the fix, end to end: the dropped bow holds a round,
    // draws, and fires. A weapon that registers but cannot fire is the same bug
    // wearing a better coat.
    const system = makeWeaponSystem();
    const player = 'player-draw';
    system.giveWeapon(player, 'weapon_bow', 15);
    system.equip(player, 'weapon_bow');
    system.setFireContextResolver(() => ({ origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: -1 } }));

    expect(system.getCurrentAmmo(player)).toBe(1);
    system.setTriggerHeld(player, true);
    expect(system.fire(player), 'a press must not loose the arrow').toBe(false);
    for (let tick = 0; tick < 8; tick += 1) system.update(0.1);
    system.setTriggerHeld(player, false);

    expect(system.getCurrentAmmo(player)).toBe(0);
  });

  it('draws a bow in the player`s hands, not a pistol', () => {
    // "No model", the other half of the report. The held view model is chosen
    // from the equipped weapon's key, and the silhouette classifier's DEFAULT
    // arm is SIDEARM — so before the BOW class existed, a longbow in hand was
    // drawn as a pistol. This closes the loop from the drop id to what the
    // player actually sees.
    const system = makeWeaponSystem();
    system.giveWeapon('player-model', 'weapon_bow', 15);
    system.equip('player-model', 'weapon_bow');

    const held = normalizeSilhouetteKey(system.getEquipped('player-model') as string);
    expect(held).toBe('quetzalBow');
    expect(resolveWeaponSilhouetteClass(held)).toBe(WeaponSilhouetteClass.BOW);
    // …and the same normaliser is what the third-person avatar uses, so a
    // remote player sees the bow too, not a pistol in someone else's hands.
    expect(resolveWeaponSilhouetteClass(normalizeSilhouetteKey('weapon_bow'))).toBe(WeaponSilhouetteClass.BOW);
  });
});
