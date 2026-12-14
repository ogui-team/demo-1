/**
 * InventoryManager (server-side)
 *
 * - One GridInventory per player, identified by playerId
 * - Persisted under the resolved data root at `inventories/{sanitized_id}_inventory.json`
 *   — see `DataPaths`, which is why this is not a `__dirname` expression
 * - Validates all moves before applying (bounds + no overlap)
 * - Singleton – import { inventoryManager } from './inventoryManager'
 */

import * as fs   from 'fs';
import * as path from 'path';
import { EventEmitter } from 'events';
import { CATALOG_MAP, CatalogItem } from '../data/itemCatalog';
import { generateDeterministicItemId } from '../utils/DeterministicIdHash';  // ─ TIER 0D: Deterministic IDs ─
import { resolveServerDataPath } from './DataPaths';
import {
  kindFitsSlot,
  normalizeEquipment,
  slotsForKind,
  type EquipmentMap,
  type EquipmentSlot,
} from '@shared/contracts';

// ─── Shared types (must match client) ────────────────────────────────────────

export interface GridItem {
  instanceId: string;
  itemId:     string;
  gridX:      number;
  gridY:      number;
  quantity:   number;
  equipped:   boolean;
  metadata?:  Record<string, unknown>;
}

export interface GridInventory {
  playerId:       string;
  cols:           number;
  rows:           number;
  items:          GridItem[];
  /**
   * Slot -> instanceId. The whole equipment system lives here.
   *
   * `equippedWeapon` / `equippedArmor` are KEPT, deliberately, as derived
   * mirrors of `equipment.weapon` / `equipment.armor`. Two consumers outside this
   * file read them — `dropItem`'s client-side counterpart and anything reading a
   * saved inventory — and a field that vanishes is a silent data loss, whereas a
   * field that is written in the same three lines as its source cannot drift.
   * They are projections, not inputs: nothing may write them directly.
   */
  equipment:      EquipmentMap;
  equippedWeapon: string | null;
  equippedArmor:  string | null;
  /**
   * Toolbar slot index -> instanceId. The hotbar arrangement, server-owned.
   *
   * Written through `setToolbarPins` and read as-is everywhere else. There is no
   * derived mirror of it, deliberately: nothing projects pins into a second field,
   * so there is nothing to keep in step.
   */
  toolbarPins:    ToolbarPins;
  version:        number;
}

export interface OpResult {
  ok:        boolean;
  reason?:   string;
  inventory: GridInventory;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const GRID_COLS = 10;
const GRID_ROWS = 6;

// ─── Helpers ──────────────────────────────────────────────────────────
//
// `ensureDir` is gone with the old `DATA_DIR` constant: `resolveServerDataPath` creates
// the directory it returns, on the path that also asserts it is outside `dist/`. One
// place to be wrong instead of two.

/** Sanitise playerId so it is safe as a filename component. */
function safeName(playerId: string): string {
  return playerId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
}

function inventoryPath(playerId: string): string {
  // `<data root>/inventories/{sanitized_id}_inventory.json`, via `DataPaths`.
  //
  // WAS `path.resolve(__dirname, '../../data/inventories')`, which is correct under
  // `ts-node` and wrong in a build: the compiled layout puts this module at
  // `dist/server/src/system`, so every save landed under `dist/` — which
  // `npm run build` deletes outright (`rmSync('dist', { recursive: true })`) before
  // recompiling. A production deploy therefore erased every player inventory, silently.
  //
  // `DataPaths` resolves the same location in both layouts and throws if it is ever
  // handed a path inside `dist/`, so this cannot regress unnoticed.
  return path.join(resolveServerDataPath('inventories'), `${safeName(playerId)}_inventory.json`);
}

function makeInstanceId(): string {
  // ─ TIER 0D: This will be updated to use deterministic generation ─
  // For now, use temporary ID - should be called via proper inventory context
  return `itm_temp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * TIER 0D: Generate deterministic item instance ID
 * Called when creating items with full context (playerId, slot, itemId)
 */
export function makeDeterministicInstanceId(playerId: string, slotIndex: number, itemId: string): string {
  return generateDeterministicItemId(playerId, slotIndex, itemId);
}

/**
 * Where live inventory snapshots are stored.
 *
 * The default is the per-player JSON file under `<data>/inventories/`. The
 * server installs a SQLite port at boot (`server/src/db/SqliteInventoryPersistence.ts`)
 * so the same manager writes to the database without a second implementation.
 *
 * WHY A MODULE-LEVEL PORT AND NOT A CONSTRUCTOR ARGUMENT
 * -----------------------------------------------------
 * `inventoryManager` is a singleton imported by a dozen modules and constructed
 * at module load. A constructor port would either open the database as an import
 * side effect (wrong in tests) or require every call site to pass it (a second
 * writer waiting to happen). The port is installed once, before the first
 * request, and every load/save reads the same module-level value.
 */
export interface InventoryPersistencePort {
  /** The stored JSON, or null when this player has no snapshot. */
  load(playerId: string): string | null;
  /** Persist the JSON for this player. */
  save(playerId: string, json: string): void;
}

let activePersistence: InventoryPersistencePort | null = null;

export function setInventoryPersistence(port: InventoryPersistencePort | null): void {
  activePersistence = port;
}

function loadFromDisk(playerId: string): GridInventory | null {
  if (activePersistence) {
    try {
      const raw = activePersistence.load(playerId);
      return raw ? (JSON.parse(raw) as GridInventory) : null;
    } catch {
      return null;
    }
  }
  try {
    const p = inventoryPath(playerId);
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf-8')) as GridInventory;
  } catch {
    return null;
  }
}

function saveToDisk(inv: GridInventory): void {
  if (activePersistence) {
    try {
      activePersistence.save(inv.playerId, JSON.stringify(inv));
    } catch (err) {
      console.error('[InventoryManager] Save error:', (err as Error).message);
    }
    return;
  }
  try {
    // `inventoryPath` resolves and creates the directory itself.
    fs.writeFileSync(inventoryPath(inv.playerId), JSON.stringify(inv, null, 2), 'utf-8');
  } catch (err) {
    console.error('[InventoryManager] Save error:', (err as Error).message);
  }
}

function saveToDiskOrThrow(inv: GridInventory): void {
  if (activePersistence) {
    activePersistence.save(inv.playerId, JSON.stringify(inv));
    return;
  }
  fs.writeFileSync(inventoryPath(inv.playerId), JSON.stringify(inv, null, 2), 'utf-8');
}

/**
 * Build the default starter inventory with the CLASS's own kit in it.
 *
 * `classLoadout` is the archetype's starting kit from the character sheet.
 * Weapon ids are bare in that sheet and get the `weapon_` catalog prefix here;
 * tome ids already use their inventory catalog ids and are kept as-is.
 *
 * WHAT THIS REPLACES: a pistol + knife for EVERYBODY. The kit was authored once
 * for a game with no classes; with three archetypes it is what made "class
 * selection does not affect my starting loadout" true in the live game, because
 * the first inventory a player ever received was the generic one and the class
 * kit never arrived. The archetype's own weapon is EQUIPPED, not merely present,
 * because the toolbar equips the first weapon row. Other class items stay in
 * the grid without replacing that weapon.
 *
 * Ids the catalog cannot resolve are SKIPPED, not defaulted. A starter kit that
 * silently substitutes a pistol for the staff is the same defect with better
 * manners: the player sees a weapon they did not choose and no way to tell that
 * the one they did choose was refused.
 */
function makeDefaultInventory(playerId: string, classLoadout: readonly string[] = []): GridInventory {
  const classItems = [...new Set(classLoadout
    .map((itemId) => {
      if (CATALOG_MAP.has(itemId)) return itemId;
      const weaponItemId = itemId.startsWith('weapon_') ? itemId : `weapon_${itemId}`;
      return CATALOG_MAP.has(weaponItemId) ? weaponItemId : null;
    })
    .filter((itemId): itemId is string => itemId !== null))];

  const items: GridItem[] = [
    // Two small health potions at (0,0) — 1×2 each
    // ─ TIER 0D: Use deterministic instance IDs ─
    { instanceId: makeDeterministicInstanceId(playerId, 0, 'health_potion_sm'), itemId: 'health_potion_sm', gridX: 0, gridY: 0, quantity: 2, equipped: false },
    // Stim pack — 1×1
    { instanceId: makeDeterministicInstanceId(playerId, 4, 'stim_pack'), itemId: 'stim_pack', gridX: 6, gridY: 0, quantity: 3, equipped: false },
  ];

  // The class items, including non-weapon spell tomes, or the generic kit when there is no
  // class kit (a player who never opened the creation screen spawns on the
  // default archetype, whose kit the caller passes down anyway).
  const starterItems = classItems.length > 0
    ? classItems
    : ['weapon_pistol', 'weapon_knife', 'ammo_9mm'];

  if (!starterItems.includes('torch')) starterItems.push('torch');

  // Start below the fixed potion/stim row so class items cannot overlap them.
  let cursorX = 0;
  let cursorY = 2;
  let rowHeight = 1;
  for (const itemId of starterItems) {
    const def = CATALOG_MAP.get(itemId);
    if (!def) continue;
    if (cursorX + def.gridW > GRID_COLS) {
      cursorX = 0;
      cursorY += rowHeight;
      rowHeight = 1;
    }
    items.push({
      instanceId: makeDeterministicInstanceId(playerId, items.length, itemId),
      itemId,
      gridX: cursorX,
      gridY: cursorY,
      quantity: 1,
      equipped: false,
    });
    cursorX += def.gridW;
    rowHeight = Math.max(rowHeight, def.gridH);
  }

  const equippedWeapon = starterItems.find((itemId) => itemId.startsWith('weapon_')) ?? 'weapon_pistol';
  const equippedInstance =
    items.find((it) => it.itemId === equippedWeapon)?.instanceId ?? null;
  for (const it of items) it.equipped = it.instanceId === equippedInstance;

  return {
    playerId,
    cols: GRID_COLS,
    rows: GRID_ROWS,
    items,
    equipment: equippedInstance ? { weapon: equippedInstance } : {},
    equippedWeapon: equippedInstance,
    equippedArmor: null,
    toolbarPins: {},
    version: 1,
  };
}

/**
 * Check whether `itemId` can be placed at (toX, toY) without exceeding
 * grid bounds or overlapping another item.
 * Pass `excludeId` to temporarily ignore the item being moved (so it doesn't
 * block its own destination when the source and destination overlap).
 */
function canPlace(
  inv: GridInventory,
  excludeId: string | null,
  itemId: string,
  toX: number,
  toY: number,
): boolean {
  const def: CatalogItem | undefined = CATALOG_MAP.get(itemId);
  if (!def) return false;

  // Grid bounds
  if (toX < 0 || toY < 0 || toX + def.gridW > inv.cols || toY + def.gridH > inv.rows) return false;

  // Build occupied-cell set (exclude the item being moved)
  const occupied = new Set<string>();
  for (const it of inv.items) {
    if (it.instanceId === excludeId) continue;
    const d: CatalogItem | undefined = CATALOG_MAP.get(it.itemId);
    if (!d) continue;
    for (let dx = 0; dx < d.gridW; dx++) {
      for (let dy = 0; dy < d.gridH; dy++) {
        occupied.add(`${it.gridX + dx},${it.gridY + dy}`);
      }
    }
  }

  // Check proposed cells
  for (let dx = 0; dx < def.gridW; dx++) {
    for (let dy = 0; dy < def.gridH; dy++) {
      if (occupied.has(`${toX + dx},${toY + dy}`)) return false;
    }
  }
  return true;
}

/**
 * Rewrites the legacy single-slot fields from `equipment`.
 *
 * Called after every mutation rather than at read time, so the two can never be
 * out of step on disk. The alternative — deriving them in a getter — does not
 * exist for a plain interface, which is exactly why the projection has to be
 * written out somewhere and the somewhere has to be one function.
 */
function projectLegacyFields(inv: GridInventory): void {
  inv.equippedWeapon = inv.equipment.weapon ?? null;
  inv.equippedArmor  = inv.equipment.armor  ?? null;
}

/**
 * Drops equipment entries pointing at instances the inventory no longer holds.
 *
 * Reachable by migration and by drop. The invariant is that every value in
 * `equipment` is an `instanceId` present in `items`; without it, a slot can
 * name something the player does not own, and the UI's first job on render is
 * to decide what to draw for a hole.
 */
function pruneEquipmentToOwnedItems(inv: GridInventory): void {
  const owned = new Set(inv.items.map((i) => i.instanceId));
  for (const [slot, instanceId] of Object.entries(inv.equipment)) {
    if (!owned.has(instanceId)) delete inv.equipment[slot as EquipmentSlot];
  }
}

/**
 * Toolbar pins: slot index (as a string key) -> instanceId.
 *
 * The player's hotbar arrangement. It lives HERE, in the inventory document,
 * because the alternative is what it was: a `Map` in client RAM, so the
 * arrangement survived exactly as long as the tab did. The client still keeps a
 * local copy — it has to, to render before the first sync — but the server's word
 * is the one that survives a reload, the same way `equipment` is.
 */
export type ToolbarPins = Record<string, string>;

/**
 * Validate an incoming pin map down to what it is allowed to say.
 *
 * Three things are refused, and each of them is a way the map could lie:
 *
 *  - a slot key that is not a non-negative integer, which no toolbar slot ever is;
 *  - an instance id that is not a string, which no inventory row ever has;
 *  - the same instance in two slots, which the toolbar cannot represent — it
 *    deletes the old entry when pinning, so a map claiming both is describing a
 *    state the UI cannot draw. The FIRST slot wins, matching that behaviour.
 *
 * An empty result is `{}`, not undefined: a pin map is always present, and a field
 * that is sometimes missing is a field every reader has to guard.
 */
function normalizeToolbarPins(raw: unknown): ToolbarPins {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: ToolbarPins = {};
  const seen = new Set<string>();
  // Sorted so "first slot wins" is deterministic rather than dependent on key order.
  for (const slot of Object.keys(raw as Record<string, unknown>).sort((a, b) => Number(a) - Number(b))) {
    const index = Number(slot);
    if (!Number.isInteger(index) || index < 0) continue;
    const instanceId = (raw as Record<string, unknown>)[slot];
    if (typeof instanceId !== 'string' || instanceId.length === 0) continue;
    if (seen.has(instanceId)) continue;
    seen.add(instanceId);
    out[String(index)] = instanceId;
  }
  return out;
}

/**
 * Drops pins pointing at instances the inventory no longer holds.
 *
 * Same invariant as `pruneEquipmentToOwnedItems`, and for the same reason: every
 * value names a row in `items`, and a pin that names nothing is a toolbar slot the
 * player cannot clear.
 *
 * Reachable by migration, by drop, and by a consumed stack — which is why it also
 * runs on every write rather than only on the paths that know they removed
 * something. A pin set by a client that no longer owns the item is refused at the
 * door for the same reason.
 */
function pruneToolbarPinsToOwnedItems(inv: GridInventory): void {
  const owned = new Set(inv.items.map((i) => i.instanceId));
  for (const [slot, instanceId] of Object.entries(inv.toolbarPins)) {
    if (!owned.has(instanceId)) delete inv.toolbarPins[slot];
  }
}

/**
 * Sets every `equipped` flag in `items` from `equipment`, in one pass.
 *
 * `equipped` predates the slot system and is a plain boolean, so an item in any
 * slot is `true`. Recomputing it wholesale — rather than flipping the one item
 * being touched — is what stops the flag from going stale after a drop or a
 * migration, where the item that lost its slot is not the item that was passed
 * in.
 */
function syncEquippedFlags(inv: GridInventory): void {
  const worn = new Set(Object.values(inv.equipment));
  for (const it of inv.items) it.equipped = worn.has(it.instanceId);
}

// ─── InventoryManager ────────────────────────────────────────────────────────

export class InventoryManager {
  /** In-memory cache: playerId → inventory */
  private cache = new Map<string, GridInventory>();
  private readonly events = new EventEmitter();
  private mutationCount = 0;
  private diskWriteCount = 0;

  // ── Retrieval ────────────────────────────────────────────────────────────

  /**
   * Load from disk, or create a default inventory seeded with the class kit.
   *
   * `classLoadout` is only consulted for a FIRST-TIME player — the one branch
   * that builds a fresh document. A returning player's inventory comes off
   * disk, and their class kit is not re-applied on every join: they may have
   * sold the staff, and re-granting it would take away the one decision that
   * matters about an item they own. What a returning player gets on a NEW
   * character is decided by the caller, and the honest place to change a
   * character's kit is the character screen, not the join handler.
   */
  getOrCreate(playerId: string, classLoadout?: readonly string[]): GridInventory {
    const cached = this.cache.get(playerId);
    if (cached) return cached;

    const loaded = loadFromDisk(playerId);
    if (!loaded) {
      // Deliberately NOT saved here, as it never was: the document is written
      // by its first mutation. Saving at creation would double `diskWriteCount`
      // for every fresh player and — worse — make "created" indistinguishable
      // from "changed" in the one diagnostic that counts writes.
      const fresh = makeDefaultInventory(playerId, classLoadout);
      this.cache.set(playerId, fresh);
      return fresh;
    }

    // MIGRATION. Every inventory written before the equipment system existed
    // comes back from `loadFromDisk` without an `equipment` field — it is a
    // plain `JSON.parse`, so there is no schema to reject it against. Left
    // alone, `loaded.equipment` is `undefined`, and the first `equipment.helm`
    // read throws for exactly the players who have played longest.
    //
    // Seeded from the legacy pair rather than from `{}` so an old save does not
    // come back naked: it had an equipped weapon, and that fact is still in the
    // file, in the only place it could be.
    const legacy: EquipmentMap = {};
    if (typeof loaded.equippedWeapon === 'string') legacy.weapon = loaded.equippedWeapon;
    if (typeof loaded.equippedArmor === 'string') legacy.armor = loaded.equippedArmor;

    loaded.equipment = { ...normalizeEquipment(loaded), ...legacy };
    // A stale legacy pointer to something the player no longer carries would
    // otherwise render a paper doll slot pointing at a dropped item.
    pruneEquipmentToOwnedItems(loaded);
    // Same migration for the hotbar: a file written before pins existed has no
    // field at all, and `Object.entries(undefined)` is the kind of crash that only
    // ever happens to the player who has played longest.
    loaded.toolbarPins = normalizeToolbarPins(loaded.toolbarPins);
    pruneToolbarPinsToOwnedItems(loaded);
    projectLegacyFields(loaded);

    // Written back immediately so the migration is a one-time event rather than
    // a per-boot one, and so a player who never equips anything still ends up
    // with a file that matches the current shape.
    saveToDisk(loaded);
    this.diskWriteCount += 1;

    this.cache.set(playerId, loaded);
    return loaded;
  }

  /**
   * Transfer the old account-scoped save to its last-played character once.
   * Never overwrite a character inventory: the legacy account file is shared
   * history, not authority over a character that already has its own save.
   */
  migrateLegacyInventory(ownerUserId: string, characterId: string): boolean {
    if (ownerUserId === characterId) return false;

    const targetPath = inventoryPath(characterId);
    if (this.cache.has(characterId) || fs.existsSync(targetPath)) return false;

    const legacyPath = inventoryPath(ownerUserId);
    const legacyFileExists = fs.existsSync(legacyPath);
    const legacy = this.cache.get(ownerUserId) ?? loadFromDisk(ownerUserId);
    if (!legacy) {
      if (legacyFileExists) {
        throw new Error(`Legacy inventory exists but could not be read for owner ${ownerUserId}`);
      }
      return false;
    }

    const migrated: GridInventory = { ...legacy, playerId: characterId };
    saveToDiskOrThrow(migrated);

    if (legacyFileExists) {
      try {
        fs.unlinkSync(legacyPath);
      } catch (error) {
        console.error('[InventoryManager] Migrated inventory but could not remove the legacy account file:', error);
      }
    }

    this.cache.delete(ownerUserId);
    this.cache.set(characterId, migrated);
    this.diskWriteCount += 1;
    this.events.emit('changed', { action: 'migrate', playerId: characterId });
    return true;
  }

  /** Return cached inventory (null if player has not yet connected). */
  get(playerId: string): GridInventory | null {
    return this.cache.get(playerId) ?? null;
  }

  /** Flush a specific player's inventory to disk. */
  savePlayer(playerId: string): void {
    const inv = this.cache.get(playerId);
    if (inv) {
      saveToDisk(inv);
      this.diskWriteCount += 1;
    }
  }

  // ── Mutations ────────────────────────────────────────────────────────────

  /**
   * Give an item to a player's inventory.
   * Scans for the first free position that fits the item dimensions.
   */
  giveItem(playerId: string, itemId: string, quantity = 1): OpResult {
    const inv = this.getOrCreate(playerId);
    const def = CATALOG_MAP.get(itemId);
    if (!def) return { ok: false, reason: `Unknown item id: ${itemId}`, inventory: inv };

    // Place across as many stacks as the quantity needs. The previous
    // clamp silently truncated any grant above one maxStack (a 1,313-gold
    // dungeon bonus landed as 999) — gold grants are the common case, so
    // overflow that fits on the grid must never vanish.
    let remaining = Math.max(0, Math.floor(quantity));
    let placed = 0;
    let firstStackInstanceId: string | null = null;

    if (def.maxStack > 1) {
      for (const it of inv.items) {
        if (remaining <= 0) break;
        if (it.itemId === itemId && it.quantity < def.maxStack) {
          const added = Math.min(def.maxStack - it.quantity, remaining);
          it.quantity += added;
          remaining -= added;
          placed += added;
          firstStackInstanceId ??= it.instanceId;
        }
      }
    }

    while (remaining > 0) {
      const qty = Math.min(remaining, def.maxStack);
      let placedStack = false;
      for (let y = 0; y <= inv.rows - def.gridH && !placedStack; y++) {
        for (let x = 0; x <= inv.cols - def.gridW; x++) {
          if (canPlace(inv, null, itemId, x, y)) {
            const instanceId = makeInstanceId();
            inv.items.push({
              instanceId,
              itemId,
              gridX: x,
              gridY: y,
              quantity: qty,
              equipped: false,
            });
            firstStackInstanceId ??= instanceId;
            remaining -= qty;
            placed += qty;
            placedStack = true;
            break;
          }
        }
      }
      if (!placedStack) break;
    }

    if (placed === 0) {
      return { ok: false, reason: 'Inventory full — no space for item', inventory: inv };
    }

    inv.version++;
    saveToDisk(inv);
    this.diskWriteCount += 1;
    this.mutationCount += 1;
    this.events.emit('changed', {
      action: firstStackInstanceId && def.maxStack > 1 ? 'stack' : 'give',
      playerId,
      itemId,
      instanceId: firstStackInstanceId ?? undefined,
    });
    return { ok: true, inventory: inv };
  }

  /**
   * Give a DISTINCT item instance, carrying metadata, never stacked.
   *
   * Added in Phase 4 because `giveItem` stacks, and stacking destroys
   * per-instance state: the pushed record has no `metadata`, so crediting a +12
   * sword into an inventory already holding three +0 swords produces one
   * quantity-4 sword with no enhancement level. The roll happened, the drop was
   * consumed, and the smith's result was gone — with no error anywhere.
   *
   * The cost of not stacking is one grid cell per dropped weapon, which is the
   * correct trade. A cell is recoverable; a vanished +12 is not.
   */
  giveInstance(
    playerId: string,
    itemId: string,
    quantity = 1,
    metadata: Record<string, unknown> = {},
  ): OpResult {
    const inv = this.getOrCreate(playerId);
    const def = CATALOG_MAP.get(itemId);
    if (!def) return { ok: false, reason: `Unknown item id: ${itemId}`, inventory: inv };

    const qty = Math.max(1, Math.min(quantity, def.maxStack));

    // Copied, never aliased. `metadata` is the caller's object — the smith roll
    // result — and storing it by reference would let a later mutation of that
    // object rewrite an item's enhancement level after the fact. The +12 was
    // rolled once; it does not get to change its mind.
    const bag: Record<string, unknown> = { ...metadata };

    for (let y = 0; y <= inv.rows - def.gridH; y++) {
      for (let x = 0; x <= inv.cols - def.gridW; x++) {
        if (canPlace(inv, null, itemId, x, y)) {
          const explicitId = typeof bag.instanceId === 'string' && bag.instanceId.length > 0 && bag.instanceId.length <= 128
            ? bag.instanceId
            : null;
          const instanceId = explicitId ?? makeInstanceId();
          if (!('instanceId' in bag) || bag.instanceId !== instanceId) bag.instanceId = instanceId;
          inv.items.push({
            instanceId,
            itemId,
            gridX: x,
            gridY: y,
            quantity: qty,
            equipped: false,
            metadata: bag,
          });
          inv.version++;
          saveToDisk(inv);
          this.diskWriteCount += 1;
          this.mutationCount += 1;
          this.events.emit('changed', {
            action: 'give-instance',
            playerId,
            itemId,
            instanceId: inv.items[inv.items.length - 1].instanceId,
          });
          return { ok: true, inventory: inv };
        }
      }
    }

    return { ok: false, reason: 'Inventory full — no space for item', inventory: inv };
  }

  /**
   * Move an item to a new grid position.
   * Validates bounds and overlap before applying.
   */
  moveItem(playerId: string, instanceId: string, toX: number, toY: number): OpResult {
    const inv  = this.getOrCreate(playerId);
    const item = inv.items.find((i) => i.instanceId === instanceId);
    if (!item) return { ok: false, reason: 'Item instance not found', inventory: inv };

    if (!canPlace(inv, instanceId, item.itemId, toX, toY)) {
      return { ok: false, reason: 'Invalid placement (out of bounds or overlap)', inventory: inv };
    }

    item.gridX = toX;
    item.gridY = toY;
    inv.version++;
    saveToDisk(inv);
    this.diskWriteCount += 1;
    this.mutationCount += 1;
    this.events.emit('changed', { action: 'move', playerId, instanceId });
    return { ok: true, inventory: inv };
  }

  /**
   * Equip an item into a slot, or take it back out if it is already there.
   *
   * Generalised from the old `'weapon' | 'armor'` pair. Three things the old
   * version did not have to do, because with two slots there was nothing to get
   * wrong:
   *
   *   1. Check the item is wearable at all. `def.equipment` is undefined for
   *      every potion and bullet in the catalog, and an equip request for one of
   *      those used to be impossible only because the client had no way to send
   *      it.
   *   2. Check the KIND fits the slot. A helmet must not go on a finger. This is
   *      the check that keeps `equipment` from becoming a bag of nonsense: it is
   *      a plain record, so nothing downstream would ever notice.
   *   3. Clear the OLD occupant. A single-slot toggle could get away with
   *      clearing one id; with rings there are two, and the displaced item has to
   *      come off cleanly or two things end up claiming to be worn.
   */
  toggleEquip(playerId: string, instanceId: string, slot: EquipmentSlot): OpResult {
    const inv  = this.getOrCreate(playerId);
    const item = inv.items.find((i) => i.instanceId === instanceId);
    if (!item) return { ok: false, reason: 'Item instance not found', inventory: inv };

    const def = CATALOG_MAP.get(item.itemId);
    const kind = def?.equipment;
    if (!kind) return { ok: false, reason: `${item.itemId} is not equipment`, inventory: inv };
    if (!kindFitsSlot(kind, slot)) {
      return { ok: false, reason: `A ${kind} cannot go in the ${slot} slot`, inventory: inv };
    }

    if (inv.equipment[slot] === instanceId) {
      // Unequip. Deletes rather than nulls — `Partial` means absent IS empty.
      delete inv.equipment[slot];
    } else {
      const displacedId = inv.equipment[slot];
      if (displacedId) delete inv.equipment[slot];
      // A ring moved between fingers must not leave a ghost on the old one.
      // Only relevant for multi-slot kinds, hence the guard rather than a loop
      // over all slots: for a single-slot kind `slot` IS its only slot, and the
      // delete above already handled it.
      if (slotsForKind(kind).length > 1) {
        for (const other of slotsForKind(kind)) {
          if (other !== slot && inv.equipment[other] === instanceId) delete inv.equipment[other];
        }
      }
      inv.equipment[slot] = instanceId;
      // The displaced item is deliberately not announced separately. The
      // `toggle_equip` event below already describes the whole operation, and an
      // event fired here — before `version++` and before the save — would reach
      // listeners with a state that is not on disk yet.
    }

    pruneEquipmentToOwnedItems(inv);
    syncEquippedFlags(inv);
    projectLegacyFields(inv);
    inv.version++;
    saveToDisk(inv);
    this.diskWriteCount += 1;
    this.mutationCount += 1;
    this.events.emit('changed', { action: 'toggle_equip', playerId, instanceId, slot });
    return { ok: true, inventory: inv };
  }

  /**
   * Remove an item from the inventory (drop / delete).
   */
  dropItem(playerId: string, instanceId: string): OpResult {
    const inv = this.getOrCreate(playerId);
    const idx = inv.items.findIndex((i) => i.instanceId === instanceId);
    if (idx === -1) return { ok: false, reason: 'Item instance not found', inventory: inv };

    const item = inv.items[idx];

    // Every slot, not just the two legacy ones. A dropped helmet that left
    // `equipment.helm` pointing at itself would be the worst shape of this bug:
    // the paper doll renders a helmet the player no longer owns, and nothing
    // anywhere reports an error.
    for (const [slot, wornId] of Object.entries(inv.equipment)) {
      if (wornId === instanceId) delete inv.equipment[slot as EquipmentSlot];
    }
    // And the same for the hotbar. The client's toolbar prunes this on the next
    // sync, but the server's copy is the one that has to be right on disk: a pin
    // left here is a slot naming an item that is on the floor.
    for (const [slot, pinnedId] of Object.entries(inv.toolbarPins)) {
      if (pinnedId === instanceId) delete inv.toolbarPins[slot];
    }
    pruneEquipmentToOwnedItems(inv);
    pruneToolbarPinsToOwnedItems(inv);
    syncEquippedFlags(inv);
    projectLegacyFields(inv);

    inv.items.splice(idx, 1);
    inv.version++;
    saveToDisk(inv);
    this.diskWriteCount += 1;
    this.mutationCount += 1;
    this.events.emit('changed', { action: 'drop', playerId, instanceId });
    return { ok: true, inventory: inv };
  }

  /**
   * Remove a PARTIAL quantity of an item, by item id rather than by instance.
   *
   * Added 2026-10-02 for the server-side gold balance check, which debits a
   * price rather than dropping a stack. `dropItem` could not express that: it
   * takes an `instanceId` and removes the WHOLE stack, so "take 1,500 gold" from
   * a stack of 400 was inexpressible, and the nearest reachable behaviour —
   * deleting the stack — would have destroyed the remainder.
   *
   * Drains ACROSS stacks, because a stackable is not guaranteed to be one stack.
   * `giveItem` pushes a second `GridItem` of the same id once the first hits
   * `maxStack`, and `gold_coin` caps at 99 while the tiered denominations cap at
   * 999 — so a player holding 400 gold genuinely does have more than one gold
   * `GridItem`, and a checker that summed only the first would under-report.
   *
   * ORDER IS LARGEST-STACK-FIRST, and deliberately so: draining the biggest
   * stack empties the most slots in the fewest removals, and it makes the
   * resulting grid layout stable for a given balance rather than dependent on
   * the order the player happened to loot in.
   *
   * ALL-OR-NOTHING. The balance is checked before anything is removed and the
   * method returns `false` having changed nothing if it is short. A partial debit
   * that quietly charged 900 of a 1,500 price would leave the player short with
   * no indication that anything went wrong.
   */
  removeItem(playerId: string, itemId: string, quantity = 1): OpResult {
    const inv = this.getOrCreate(playerId);
    const def = CATALOG_MAP.get(itemId);
    if (!def) return { ok: false, reason: `Unknown item id: ${itemId}`, inventory: inv };

    const wanted = Math.floor(quantity);
    if (!Number.isFinite(wanted) || wanted <= 0) {
      return { ok: false, reason: 'Quantity must be a positive integer', inventory: inv };
    }

    const matching = inv.items.filter((i) => i.itemId === itemId);
    const available = matching.reduce((sum, i) => sum + i.quantity, 0);
    if (available < wanted) {
      return { ok: false, reason: 'Not enough items', inventory: inv };
    }

    // Largest stack first — see the method comment.
    const ordered = [...matching].sort((a, b) => b.quantity - a.quantity);
    let remaining = wanted;
    const emptied: GridItem[] = [];

    for (const stack of ordered) {
      if (remaining <= 0) break;
      const taken = Math.min(stack.quantity, remaining);
      stack.quantity -= taken;
      remaining -= taken;
      if (stack.quantity === 0) emptied.push(stack);
    }

    for (const stack of emptied) {
      // An emptied stack leaves no entity behind, exactly as `dropItem` argues:
      // a zero-quantity row would be a free grid cell the player can neither see
      // nor use, and `giveItem` would stack onto it.
      const idx = inv.items.indexOf(stack);
      if (idx !== -1) inv.items.splice(idx, 1);
      for (const [slot, wornId] of Object.entries(inv.equipment)) {
        if (wornId === stack.instanceId) delete inv.equipment[slot as EquipmentSlot];
      }
    }
    if (emptied.length > 0) pruneEquipmentToOwnedItems(inv);

    syncEquippedFlags(inv);
    projectLegacyFields(inv);
    inv.version++;
    saveToDisk(inv);
    this.diskWriteCount += 1;
    this.mutationCount += 1;
    this.events.emit('changed', { action: 'remove', playerId, itemId });
    return { ok: true, inventory: inv };
  }

  /**
   * Edit the metadata of an item that is ALREADY in the grid, in place.
   *
   * Added 2026-10-02 for the plus-tier step reward, and it exists because the
   * obvious implementation is wrong. Reaching for `giveInstance` with new
   * metadata creates a SECOND instance rather than editing the first, so the
   * caller is left wanting to delete the original — and a `removeItem` by itemId
   * cannot safely do that, because it removes the first matching stack, which by
   * then may be the new copy. The player ends up with two weapons at two
   * different enhancement levels, or with the wrong one deleted.
   *
   * Editing in place has no such failure: the instance id is stable, the grid
   * coordinates do not move, and the player's equipped weapon stays equipped
   * because nothing about `equipment` is touched.
   *
   * `metadata` REPLACES the bag rather than merging into it. Merge semantics are
   * the trap here: a caller that wrote `{ enhancementLevel }` over a bag that
   * also carried affixes would silently strip them, and the item would look
   * upgraded and less valuable at the same time. Callers that want to add a key
   * read the existing bag, spread it, and pass the result.
   */
  setInstanceMetadata(
    playerId: string,
    instanceId: string,
    metadata: Record<string, unknown>,
  ): OpResult {
    const inv = this.getOrCreate(playerId);
    const item = inv.items.find((i) => i.instanceId === instanceId);
    if (!item) return { ok: false, reason: 'Item instance not found', inventory: inv };

    item.metadata = { ...metadata };
    inv.version++;
    saveToDisk(inv);
    this.diskWriteCount += 1;
    this.mutationCount += 1;
    this.events.emit('changed', { action: 'set_metadata', playerId, instanceId, itemId: item.itemId });
    return { ok: true, inventory: inv };
  }

  /**
   * Replace a player's toolbar pins.
   *
   * The hotbar arrangement is a SERVER FACT now, for the same reason equipment is:
   * a `Map` in client RAM does not survive a reload, so every session started with
   * whatever order the items happened to arrive in.
   *
   * WHOLE MAP, NOT A DIFF. The client owns the arrangement while the player drags
   * it, and it knows the complete state; sending one pin at a time would make
   * "unpin everything" inexpressible and would need its own unpin verb. A map is one
   * message and one atomic write.
   *
   * Validated on the way in, never trusted: `normalizeToolbarPins` drops slot keys
   * that are not slot indices, values that are not instance ids, and any instance
   * claimed by two slots — the toolbar cannot represent that state, so accepting it
   * would store a map the UI cannot draw. Then `pruneToolbarPinsToOwnedItems`
   * refuses to keep a pin on an item the player does not hold, which is what stops
   * a client from pinning an arbitrary instance id to keep a slot busy.
   */
  setToolbarPins(playerId: string, raw: unknown): OpResult {
    const inv = this.getOrCreate(playerId);
    inv.toolbarPins = normalizeToolbarPins(raw);
    pruneToolbarPinsToOwnedItems(inv);
    inv.version++;
    saveToDisk(inv);
    this.diskWriteCount += 1;
    this.mutationCount += 1;
    this.events.emit('changed', { action: 'set_toolbar_pins', playerId });
    return { ok: true, inventory: inv };
  }

  /**
   * Remove a player's inventory from the in-memory cache.
   * Call on disconnect to free memory (disk copy is already saved).
   */
  evict(playerId: string): void {
    this.cache.delete(playerId);
    this.events.emit('changed', { action: 'evict', playerId });
  }

  onChanged(listener: (payload: { action: string; playerId: string; instanceId?: string; itemId?: string; slot?: string }) => void): () => void {
    this.events.on('changed', listener);
    return () => {
      this.events.off('changed', listener);
    };
  }

  getDiagnostics(): Record<string, unknown> {
    return {
      status: 'ok',
      active: true,
      metrics: {
        cachedInventories: this.cache.size,
        mutationCount: this.mutationCount,
        diskWriteCount: this.diskWriteCount,
      },
    };
  }
}

/** Singleton — import this directly wherever needed. */
export const inventoryManager = new InventoryManager();
