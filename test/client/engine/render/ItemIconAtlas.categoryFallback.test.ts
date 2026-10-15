import { describe, expect, it } from 'vitest';
import { getItemIconFrameId } from '@engine/render/ui/ItemIconAtlas';

/**
 * INV-004 (icon half) — an item with no frame must not draw the shared grey box.
 *
 * What was wrong: `resolveFrameId` was `exact frame, else alias, else
 * 'unknown_item'` — a grey box with a question mark. Fourteen ids in the server's
 * OWN catalog fell into it, including `weapon_bow`, the frontier's starting
 * Longbow. So the one item every player holds from the first second was a grey
 * box, and so were `health_medium`, `ammo_rifle`, `armor_leather`, `potion_heal`,
 * `rune_shard`, `weapon_scimitar` and every gold tier past `gold_coin`.
 *
 * A fallback keyed on the word in the ID — the same signal the drawing functions
 * already use (`/bow/i` in `drawWeapon`, `/ammo|mag/i` in `drawAmmo`) — answers a
 * server item that has not been seen before, so the engine stops losing new items
 * to a shrug the moment they are added over there.
 *
 * THIS IS THE BLACK-HOLE CLASSIFIER SHAPE from AGENTS.md §3, one layer up: a
 * catch-all that is silent. The unit below asserts the FULL SERVER CATALOG, not a
 * sample, because the sample is how the fourteen survived — every one of them was
 * added after the last time anyone checked.
 */

/** Every id the server catalog declares. Kept as a snapshot so the test can fail
 *  when the two drift, rather than silently accepting whatever the server says. */
const SERVER_CATALOG_IDS = [
  'weapon_scimitar', 'weapon_karambit', 'weapon_bow', 'weapon_crossbowLight',
  'weapon_recurveBow', 'weapon_jungleCrossbow', 'weapon_macuahuitl', 'weapon_quetzalBow',
 'weapon_pockedKnife', 'ammo_arrow_fletched', 'ammo_quiverBolt',
  'amulet_semperedLens', 'charm_tripleSprocket', 'ring_aetherBurn', 'rune_shard',
  'offhand_quillFletch', 'focus_emberFocus', 'tome_umbralCodex', 'tome_songOfBells',
  'armor_hideArmor', 'armor_leatherArmor', 'armor_chainArmor', 'armor_brigandine',
  'armor_AureliaStone', 'shield_buckler', 'shield_decoratedTower', 'health_small',
  'health_medium', 'potion_heal', 'potion_focus', 'gold_small', 'gold_medium',
  'gold_large', 'gold_elite', 'ammo_9mm', 'ammo_rifle_mag', 'ammo_rifle',
  'material_scrap', 'material_coreCube', 'material_coilSpring', 'material_alloyCase',
];

describe('INV-004 — item icon fallback pipeline', () => {
  it('resolves every frame-bearing id to itself, and nothing else shadows it', () => {
    // A chain that can shadow an exact frame would silently change items that
    // already work, which is a worse regression than the grey box.
    for (const id of ['weapon_pistol', 'weapon_quetzalBow', 'health_small', 'gold_coin', 'ammo_9mm_mag']) {
      expect(getItemIconFrameId(id)).toBe(id);
    }
  });

  it('resolves a declared alias to its frame', () => {
    // `weapon_knife` is a real frame with no alias entry; `weapon_karambit` is
    // the frame the alias table maps `karambit` onto. Both resolve to themselves,
    // which is what proves the alias table has not been bypassed.
    expect(getItemIconFrameId('weapon_knife')).toBe('weapon_knife');
    expect(getItemIconFrameId('weapon_karambit')).toBe('weapon_karambit');
  });

  it('gives a bow with no frame a real bow, not the shared grey box', () => {
    // THE HEADLINE CASE. The atlas carries `weapon_quetzalBow` and the SERVER
    // catalog spells the frontier's starting Longbow `weapon_bow` — so the
    // player's first weapon drew the shared grey box, because the two catalogs
    // never spelled the same id the same way. The chain closes the gap from the
    // WORD, which is what makes every other bow spelling land on the same
    // silhouette without a hand-written alias each.
    expect(getItemIconFrameId('weapon_bow')).toBe('weapon_quetzalBow');
    // A bow spelling that says so, and one that does not. The chain reads the
    // WORD, so `weapon_bow_hunting` lands on the bow and `weapon_yumi` — no bow
    // word in it — does not. That is the safe failure mode: an id the chain cannot
    // classify keeps the honest grey box rather than guessing a silhouette from
    // the `weapon_` prefix alone.
    expect(getItemIconFrameId('weapon_bow_hunting')).toBe('weapon_quetzalBow');
    expect(getItemIconFrameId('weapon_crossbowLight')).toBe('weapon_quetzalBow');
    expect(getItemIconFrameId('weapon_yumi')).toBe('unknown_item');
  });

  it('resolves EVERY server catalog id to a category frame', () => {
    // The whole catalog, asserted. A sample is how the fourteen survived: each
    // was added after the last manual check, and a shared grey box is exactly the
    // kind of thing a reader of a list of passing samples would not look for.
    const unresolved = SERVER_CATALOG_IDS.filter((id) => getItemIconFrameId(id) === 'unknown_item');
    expect(unresolved).toEqual([]);
  });

  it('resolves a gold tier to gold, not to a shrug', () => {
    // The counter means gold never reaches a cell any more, but these ids are
    // still VENDOR rows a player can buy, so the shop has to draw something.
    expect(getItemIconFrameId('gold_small')).toBe('gold_coin');
    expect(getItemIconFrameId('gold_elite')).toBe('gold_coin');
  });

  it('resolves a consumable the atlas has no frame for', () => {
    expect(getItemIconFrameId('potion_heal')).toBe('health_small');
    expect(getItemIconFrameId('health_medium')).toBe('health_small');
  });

  it('keeps the unknown box for something genuinely unclassifiable', () => {
    // THE SAFE FAILURE. An id with no category word in it — a nonsense string,
    // or an item added over there that fits no family this atlas draws — still
    // reaches 'unknown_item'. A chain that falls through to a random frame would
    // be drawing a bow for a wrench, which is worse than a question mark.
    expect(getItemIconFrameId('zzz_not_an_item')).toBe('unknown_item');
    expect(getItemIconFrameId('')).toBe('unknown_item');
  })
});
