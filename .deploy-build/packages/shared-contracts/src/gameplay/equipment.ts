/**
 * Equipment contract — shared between client and server.
 *
 * WHY THIS LIVES HERE AND NOT IN EITHER CATALOG
 * ---------------------------------------------
 * `GridInventory` is written to disk by the server, read by the client, and both
 * sides declare it by hand behind a comment that says "must match client". That
 * worked until the equipment system needed a type both sides could actually
 * import, because a slot name that exists in only one of the two files is the
 * shape of bug where equipping silently works solo and vanishes in multiplayer:
 * the server rejects an id it has never heard of, or stores it in a field the
 * client does not read back.
 *
 * So the slot list lives here, once, and both sides import it. Adding gloves
 * later is one line in this file rather than two edits that have to agree.
 *
 * TWO AXES, DELIBERATELY
 * ---------------------
 * `EquipmentKind` is WHAT AN ITEM IS. `EquipmentSlot` is WHERE IT GOES. They
 * are not the same type, and collapsing them is the mistake this file exists to
 * prevent:
 *
 *   - `armor_vest` and `armor_helmet` are both `type: 'armor'` in the catalog,
 *     because that field predates this one and is about stacking and filtering.
 *     They occupy different slots, so the slot cannot be derived from `type`.
 *   - A ring is one kind and occupies TWO slots. D2 players expect to click a
 *     ring and have it take a free finger, and to drag one onto a specific
 *     finger when both are full. Modelling `ring1`/`ring2` as two kinds would
 *     make `equipmentSlotFor` return a slot the item does not own.
 *
 * A single field could have been an either/or; a map whose keys are kinds and
 * whose values are slot arrays collapses the same decision, but leaves nowhere
 * to put "this item has no slot at all" — which is most of the catalog.
 */

/**
 * Coarse item category — the whole catalog's classification axis.
 *
 * Lives here for the same reason `EquipmentKind` does: the client and the server
 * both declare `CatalogItem`, and the server previously exported its own copy of
 * this union while the client's was a bare `string`. Two spellings of the same
 * classification is how a category ends up handled in one process and silently
 * unhandled in the other.
 *
 * `charm`, `rune` and `material` were appended 2026-10-09 for the grind economy
 * (`frontier-items.ts` owns their definitions). Widening a union is backwards
 * compatible for every existing consumer: no `switch` over `ItemCategory` existed
 * that was not already handling the old six, and the three new members are
 * resolved by registry membership in `classifyFrontierItem`, not by guessing.
 */
export type ItemCategory =
  | 'weapon'
  | 'armor'
  | 'consumable'
  | 'ammo'
  | 'key'
  | 'misc'
  | 'charm'
  | 'rune'
  | 'material';

/**
 * What an item is. A subset of `ItemCategory`: everything equippable is also a
 * category, but not every category is equippable, which is why this is not the
 * same union.
 */
export type EquipmentKind =
  | 'weapon'
  | 'helm'
  | 'armor'
  | 'gloves'
  | 'boots'
  | 'belt'
  | 'amulet'
  | 'ring';


/**
 * Where an item can be worn.
 *
 * `ring1` and `ring2` are two SLOTS of one kind on purpose. The alternative —
 * a `rings: string[]` array — reads nicer and is worse: it loses the property
 * that the UI actually needs, which is "is this exact finger empty", and it
 * makes unequipping a question of array identity instead of a key lookup.
 */
export type EquipmentSlot =
  | 'weapon'
  | 'helm'
  | 'armor'
  | 'gloves'
  | 'boots'
  | 'belt'
  | 'amulet'
  | 'ring1'
  | 'ring2';

/**
 * Every equipment slot, in a stable declared order.
 *
 * The order is a DECLARED order, not an object key order, because the two are
 * different things and a UI that iterates `Object.keys` of a record it happens
 * to build in the right order is one refactor away from shuffling the layout.
 *
 * It is also no longer the paper doll's draw order. The client lays the doll out
 * from its own `EQUIP_DOLL` table, which is a layout concern and has no business
 * in shared contracts: a UI may arrange the same nine slots however it likes
 * without touching the slot list that the server validates against. This array
 * is now the tab order, nothing more.
 */
export const EQUIPMENT_SLOTS: readonly EquipmentSlot[] = [
  'weapon',
  'helm',
  'armor',
  'gloves',
  'boots',
  'belt',
  'amulet',
  'ring1',
  'ring2',
];

/**
 * Every slot a kind can occupy, most-preferred first.
 *
 * TOTAL on purpose, and that is the fix for a type error this file used to have.
 * The map was `Partial<Record<EquipmentKind, readonly EquipmentSlot[]>>` with a
 * `?? [kind]` fallback, which does not typecheck: `[kind]` is
 * `EquipmentKind[]`, and the return type is `readonly EquipmentSlot[]`. The two
 * unions share seven members, so the fallback is fine for those — but `ring` is
 * a kind that is NOT a slot name, and the fallback could have handed it back.
 *
 * It never did, because `ring` is the one key the map contains. That is the
 * whole reason it is only a type error and not a bug, which is exactly why it
 * was not worth working around: the safety rested on a coincidence between the
 * map's contents and the type system's inability to see it.
 *
 * A `Record` instead of a `Partial` makes the compiler enforce what was only
 * true by accident — adding a new `EquipmentKind` is now a compile error until
 * its slots are declared, which is the one edit this file's header asks for.
 * (And do not "fix" this by narrowing the fallback to `'ring1'`: that is a kind
 * mislabelled as a slot, and `defaultSlotForKind` would then answer a question
 * about slots with an answer about kinds.)
 */
const SLOTS_FOR_KIND: Record<EquipmentKind, readonly EquipmentSlot[]> = {
  weapon: ['weapon'],
  helm: ['helm'],
  armor: ['armor'],
  gloves: ['gloves'],
  boots: ['boots'],
  belt: ['belt'],
  amulet: ['amulet'],
  ring: ['ring1', 'ring2'],
};

/**
 * Every slot this kind can occupy, most-preferred first.
 *
 * A single-slot kind returns exactly one, so callers can treat the result as a
 * list without branching on whether the item is a ring.
 */
export function slotsForKind(kind: EquipmentKind): readonly EquipmentSlot[] {
  return SLOTS_FOR_KIND[kind];
}

/**
 * The slot an item should take by default.
 *
 * The first of `slotsForKind`, which for a ring is `ring1`. Preferring `ring1`
 * rather than "first empty" is deliberate at the CONTRACT level: this function
 * answers "where does a catalog item belong", and the empty-slot preference is a
 * decision the equip path makes with the player's inventory in front of it.
 */
export function defaultSlotForKind(kind: EquipmentKind): EquipmentSlot {
  return slotsForKind(kind)[0];
}

/**
 * Can `kind` be worn in `slot`?
 *
 * The guard every equip call passes through. Without it a client bug or a stale
 * UI can put a helmet on a finger, and because `equipment` is a plain record
 * nothing downstream would complain — the item would simply stop contributing
 * its stats, which is the hardest kind of bug to notice.
 */
export function kindFitsSlot(kind: EquipmentKind, slot: EquipmentSlot): boolean {
  return slotsForKind(kind).includes(slot);
}

/**
 * A type guard for values arriving off the wire.
 *
 * Slot names reach the server from a request body. An unknown slot must be
 * rejected before it is used as a record key — otherwise `equipment[garbage]`
 * is a permanent, invisible entry that no slot query will ever return.
 */
export function isEquipmentSlot(value: unknown): value is EquipmentSlot {
  return typeof value === 'string' && (EQUIPMENT_SLOTS as readonly string[]).includes(value);
}

/**
 * slot -> instanceId. Absent slot means empty.
 *
 * A `Partial` record rather than a map of `string | null`, because "absent" and
 * "explicitly null" would then be the same value written two ways, and the
 * second one to arrive wins. Partial is the one that has a single way to be
 * empty.
 */
export type EquipmentMap = Partial<Record<EquipmentSlot, string>>;

/**
 * Normalises an inventory of unknown provenance into one that is guaranteed to
 * have an `equipment` map.
 *
 * Needed on both sides and for the same reason: this shape is persisted as JSON,
 * so every inventory written before the equipment system existed comes back
 * without the field. Reading it as `EquipmentMap` without passing it through
 * here yields `undefined`, and `undefined.equipment.helm` is the sort of crash
 * that only happens for players who started the game before a particular day.
 */
export function normalizeEquipment(raw: unknown): EquipmentMap {
  if (!raw || typeof raw !== 'object') return {};
  const source = raw as Record<string, unknown>;
  if (!source.equipment || typeof source.equipment !== 'object') return {};
  const result: EquipmentMap = {};
  for (const [slot, instanceId] of Object.entries(source.equipment as Record<string, unknown>)) {
    // An unknown slot is DROPPED rather than kept. Keeping it would preserve the
    // data for a future client that understands it, at the cost of every
    // consumer having to tolerate keys it cannot render — and there is exactly
    // one consumer shape here, so dropping loses nothing today.
    if (!isEquipmentSlot(slot)) continue;
    if (typeof instanceId === 'string' && instanceId.length > 0) result[slot] = instanceId;
  }
  return result;
}
