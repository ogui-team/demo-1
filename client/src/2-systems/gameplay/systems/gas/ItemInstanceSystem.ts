/**
 * ItemInstanceSystem.ts
 *
 * Handles the full lifecycle of `ItemInstance` objects:
 *
 *   1. **Instancing** — rolls a new `ItemInstance` from an `ItemTemplate`
 *      (affix selection, rarity, UUID generation).
 *   2. **Inventory management** — backpack ↔ equip-slot book-keeping for each
 *      player, including slot-capacity rules.
 *   3. **Passive effect wiring** — when an item is equipped / unequipped this
 *      system automatically applies / removes its passive effects (base stats +
 *      affix effects) via `EffectSystem`.
 *   4. **Ammo initialisation** — seeds `currentAmmo` / `reserveAmmo` from the
 *      parent template on equip if not already set.
 *   5. **Multiplayer hooks** — emits `sendLobbyAction` for equip/unequip/drop
 *      to keep all clients in sync.
 */

import type {
  ItemInstance,
  ItemAffix,
  PlayerInventory,
  EquipSlot,
  AffixTier,
  Rarity,
  UUID,
  EquipChangeCallback,
} from './CombatTypes';
import type { DataRegistry } from './DataRegistry';
import { gameBus } from '@engine/1-kernel/core/public-api';

/**
 * The slots an item can actually be equipped into.
 *
 * `'None'` is deliberately absent. It is a valid `EquipSlot` VALUE and three
 * existing accessories carry it, but `equip()` refuses it outright — so an item
 * in a `None` slot is one that can never be equipped, and a grant sweep that
 * included it would report abilities for a loadout that does not exist.
 */
const EQUIPPABLE_SLOTS: EquipSlot[] = ['Primary', 'Secondary', 'Spellbook'];
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

interface ItemEffectsAdapter {
  apply(playerId: string, effectId: string, source: string, rollMultiplier: number): void;
  removeSource(playerId: string, source: string): void;
}

interface ItemMultiplayerAdapter {
  connected?: boolean;
  sendLobbyAction(type: string, payload: Record<string, unknown>): void;
}

// ── Loot-generation helpers ───────────────────────────────────────────────────

/** How many affixes each rarity tier generates. */
const RARITY_AFFIX_COUNT: Record<Rarity, number> = {
  Common:    0,
  Magic:     1,
  Rare:      2,
  Unique:    3,
  Legendary: 4,
};

/** Roll-multiplier range for each affix tier. */
const AFFIX_TIER_RANGES: Record<AffixTier, [min: number, max: number]> = {
  Minor:   [0.7,  0.9],
  Major:   [0.9,  1.1],
  Exalted: [1.1,  1.4],
};

function randomInRange(min: number, max: number): number {
  return min + Engine.random.next() * (max - min);
}

function pickAffixTier(level: number): AffixTier {
  if (level >= 15) return Engine.random.next() < 0.2 ? 'Exalted' : 'Major';
  if (level >= 7)  return Engine.random.next() < 0.5 ? 'Major'   : 'Minor';
  return 'Minor';
}

/** Simple UUID v4 that works in any browser environment. */
function generateUUID(): UUID {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Fallback — not cryptographically strong but sufficient for game IDs
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Engine.random.next() * 16)|0;
    const v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
}

// ── ItemInstanceSystem ────────────────────────────────────────────────────────

export class ItemInstanceSystem {
  private readonly registry:  DataRegistry;
  private readonly effects:   ItemEffectsAdapter;
  private multiplayer: ItemMultiplayerAdapter | null;
  private systemContext: SystemContext | null = null;

  /** Master store of ALL known instances (by UUID). */
  private readonly instances = new Map<UUID, ItemInstance>();

  /** Per-player inventory state. */
  private readonly inventories = new Map<string, PlayerInventory>();

  /** Equip-change observers. */
  private equipCallbacks: EquipChangeCallback[] = [];

  constructor(
    registry:    DataRegistry,
    effects:     ItemEffectsAdapter,
    multiplayer: ItemMultiplayerAdapter | null = null,
  ) {
    this.registry   = registry;
    this.effects    = effects;
    this.multiplayer = multiplayer;
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    if (!this.multiplayer) {
      this.multiplayer = this.resolveMultiplayer();
    }
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: false,
      usesSystemContext: true,
      usesNetworkFacade: true,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: 'active',
      active: true,
      metrics: {
        instanceCount: this.instances.size,
        inventoryCount: this.inventories.size,
        equipCallbackCount: this.equipCallbacks.length,
        hasMultiplayer: this.multiplayer !== null,
        hasSystemContext: this.systemContext !== null,
      },
    };
  }

  // ── Inventory initialisation ──────────────────────────────────────────────

  /**
   * Create (or reset) an empty inventory for `playerId`.
   * Call once per player on join / respawn.
   */
  initPlayer(playerId: string, maxBackpackSize = 20): PlayerInventory {
    const existing = this.inventories.get(playerId);
    if (existing) return existing;
    const inv: PlayerInventory = {
      playerId,
      backpack: [],
      equipped: {},
      maxBackpackSize,
    };
    this.inventories.set(playerId, inv);
    this.emitMutation(`inventory.${playerId}`);
    return inv;
  }

  getInventory(playerId: string): PlayerInventory | undefined {
    return this.inventories.get(playerId);
  }

  clearAll(): void {
    this.instances.clear();
    this.inventories.clear();
    this.emitMutation('inventory');
  }

  // ── Instance construction ─────────────────────────────────────────────────

  /**
   * Create a **new** `ItemInstance` from a template.
   * Rolls random affixes based on `rarity` and `level`.
   *
   * The instance is stored in the master map but NOT yet placed in any
   * inventory — call `addToBackpack` or `equip` next.
   */
  createInstance(
    templateId: string,
    level       = 1,
    rarity:     Rarity = 'Common',
  ): ItemInstance | null {
    const template = this.registry.getItem(templateId);
    if (!template) {
      getEngineLogger().warn('ItemInstanceSystem', `Unknown item template: ${templateId}`);
      return null;
    }

    const affixCount = RARITY_AFFIX_COUNT[rarity];
    const affixes: ItemAffix[] = [];
    const pool = [...(template.affixPool ?? [])];

    for (let i = 0; i < affixCount && pool.length > 0; i++) {
      const idx      = Math.floor(Engine.random.next() * pool.length);
      const [picked] = pool.splice(idx, 1);     // pick without replacement
      const tier     = pickAffixTier(level);
      const [min, max] = AFFIX_TIER_RANGES[tier];
      affixes.push({
        templateId:     picked,
        tier,
        rollMultiplier: randomInRange(min, max),
      });
    }

    const instance: ItemInstance = {
      uuid:         generateUUID(),
      templateId,
      level,
      rarity,
      affixes,
      currentAmmo:  template.magazineSize,
      reserveAmmo:  template.reserveAmmoCap,
      lastModified: Engine.time.now(),
    };

    this.instances.set(instance.uuid, instance);
    this.emitMutation(`items.instances.${instance.uuid}`);
    return instance;
  }

  /**
   * Register an externally created instance (e.g. received from server).
   */
  registerInstance(instance: ItemInstance): void {
    this.instances.set(instance.uuid, instance);
    this.emitMutation(`items.instances.${instance.uuid}`);
  }

  getInstance(uuid: UUID): ItemInstance | undefined {
    return this.instances.get(uuid);
  }

  // ── Backpack management ───────────────────────────────────────────────────

  /**
   * Add an instance to a player's backpack.
   * @returns `true` on success, `false` if the backpack is full.
   */
  addToBackpack(playerId: string, uuid: UUID): boolean {
    const inv = this.inventories.get(playerId);
    if (!inv) {
      getEngineLogger().warn('ItemInstanceSystem', `No inventory for player: ${playerId}`);
      return false;
    }
    if (inv.backpack.length >= inv.maxBackpackSize) return false;
    if (!inv.backpack.includes(uuid)) {
      inv.backpack.push(uuid);
      this.emitMutation(`inventory.${playerId}.backpack`);
    }
    return true;
  }

  removeFromBackpack(playerId: string, uuid: UUID): void {
    const inv = this.inventories.get(playerId);
    if (!inv) return;
    const previousLength = inv.backpack.length;
    inv.backpack = inv.backpack.filter((id) => id !== uuid);
    if (inv.backpack.length !== previousLength) {
      this.emitMutation(`inventory.${playerId}.backpack`);
    }
  }

  // ── Equip / unequip ───────────────────────────────────────────────────────

  /**
   * Equip an `ItemInstance` to a player's equipment slot.
   *
   * Steps:
   *   1. Unequip anything currently in that slot.
   *   2. Register the item in `equipped`.
   *   3. Apply all passive effects (base + affix) to the player's attributes.
   *   4. Seed ammo if not already set.
   *   5. Send multiplayer event.
   */
  equip(playerId: string, uuid: UUID, slot?: EquipSlot): boolean {
    const inv      = this.inventories.get(playerId);
    const instance = this.instances.get(uuid);
    if (!inv || !instance) return false;

    const template = this.registry.getItem(instance.templateId);
    if (!template) return false;

    const targetSlot = slot ?? template.equipSlot;
    if (targetSlot === 'None') return false;

    // 1. Unequip whatever is there
    const currentUuid = inv.equipped[targetSlot];
    if (currentUuid && currentUuid !== uuid) {
      this._unapplyPassives(playerId, currentUuid);
      // Return to backpack
      this.addToBackpack(playerId, currentUuid);
      // The displaced item is GONE from the hand, and this used to be silent.
      //
      // A grant observer that only heard about the item going IN would never
      // learn that the previous occupant left, so the outgoing item's abilities
      // would stay granted AND its live world objects would survive — swapping a
      // ring for another ring would leave the first ring's orbiting wards
      // circling the player for the rest of the session. Fired BEFORE the new
      // item's callback, so a grant sweep that runs on each event sees the
      // un-grant land first and cannot be reordered into the wrong state.
      for (const cb of this.equipCallbacks) {
        try { cb({ playerId, slot: targetSlot, itemUuid: null }); } catch { /**/ }
      }
    }

    // 2. Remove from backpack + put in slot
    this.removeFromBackpack(playerId, uuid);
    inv.equipped[targetSlot] = uuid;

    // 3. Apply passives
    this._applyPassives(playerId, instance);

    // 4. Ensure ammo is seeded
    if (template.magazineSize !== undefined && instance.currentAmmo === undefined) {
      instance.currentAmmo = template.magazineSize;
      instance.reserveAmmo = template.reserveAmmoCap ?? 0;
    }

    // 5. Notify observers
    instance.lastModified = Engine.time.now();
    for (const cb of this.equipCallbacks) {
      try { cb({ playerId, slot: targetSlot, itemUuid: uuid }); } catch { /**/ }
    }

    // 6. Network sync
    if (this.multiplayer?.connected) {
      this.multiplayer.sendLobbyAction('EQUIP_ITEM', {
        playerId,
        itemUuid: uuid,
        slot:     targetSlot,
      });
    }

    this.emitMutation(`inventory.${playerId}.equipped.${targetSlot}`);

    return true;
  }

  /**
   * Unequip the item in `slot`, moving it back to the backpack.
   */
  unequip(playerId: string, slot: EquipSlot): boolean {
    const inv = this.inventories.get(playerId);
    if (!inv) return false;

    const uuid = inv.equipped[slot];
    if (!uuid) return false;

    this._unapplyPassives(playerId, uuid);

    delete inv.equipped[slot];
    this.addToBackpack(playerId, uuid);

    for (const cb of this.equipCallbacks) {
      try { cb({ playerId, slot, itemUuid: null }); } catch { /**/ }
    }

    if (this.multiplayer?.connected) {
      this.multiplayer.sendLobbyAction('UNEQUIP_ITEM', { playerId, slot });
    }

    this.emitMutation(`inventory.${playerId}.equipped.${slot}`);

    return true;
  }

  /**
   * Drop an item completely — removes it from inventory AND from the instance
   * store (the server decides whether to spawn a world pickup entity).
   */
  dropItem(playerId: string, uuid: UUID, position: { x: number; y: number; z: number }): boolean {
    const inv = this.inventories.get(playerId);
    if (!inv) return false;

    // Was it equipped? Unapply passives first.
    for (const [slot, slotUuid] of Object.entries(inv.equipped) as [EquipSlot, UUID | undefined][]) {
      if (slotUuid === uuid) {
        this._unapplyPassives(playerId, uuid);
        delete inv.equipped[slot];
      }
    }

    this.removeFromBackpack(playerId, uuid);

    if (this.multiplayer?.connected) {
      this.multiplayer.sendLobbyAction('DROP_ITEM', {
        playerId, itemUuid: uuid, position,
      });
    }

    this.emitMutation(`inventory.${playerId}`);

    return true;
  }

  // ── Queries ───────────────────────────────────────────────────────────────

  /** Returns the instance equipped in `slot`, if any. */
  getEquipped(playerId: string, slot: EquipSlot): ItemInstance | undefined {
    const uuid = this.inventories.get(playerId)?.equipped[slot];
    return uuid ? this.instances.get(uuid) : undefined;
  }

  /** Returns all instances in the player's backpack. */
  getBackpack(playerId: string): ItemInstance[] {
    const inv = this.inventories.get(playerId);
    if (!inv) return [];
    return inv.backpack
      .map((uuid) => this.instances.get(uuid))
      .filter((i): i is ItemInstance => i !== undefined);
  }

  /**
   * Returns the `AbilityTemplate` id the player should use when firing from
   * the given slot (respects `abilityIdOverride`).
   */
  getActiveAbilityId(playerId: string, slot: EquipSlot): string | null {
    const instance = this.getEquipped(playerId, slot);
    if (!instance) return null;
    if (instance.abilityIdOverride) return instance.abilityIdOverride;
    const template = this.registry.getItem(instance.templateId);
    return template?.activeAbilityId ?? null;
  }

  /**
   * Everything worn that should answer to a button, granted OR fired.
   *
   * `getAllGrantedAbilities` walks the `grantedAbilities` lists, which is the
   * right question for the GRANT layer — it asks "which abilities does this item
   * own" — and the wrong question for the INPUT layer. A weapon has an
   * `activeAbilityId` and no grant list, so a weapon never appeared in the armed
   * map, and the priority comparison the input path exists to perform had only
   * one participant.
   *
   * This returns the union, per equipped slot: the grants PLUS the item's own
   * active ability, which is the thing the slot's button fires. A weapon appears
   * once, from its active ability; a sigil appears once per grant. An item that
   * both grants an ability and has an active ability of its own contributes both,
   * which is correct — they are two different things the item does.
   *
   * The dedup is by ability id, and it is needed rather than defensive: an item
   * whose `activeAbilityId` is also in its own `grantedAbilities` would otherwise
   * be armed twice, and the press path would scan past the duplicate to find
   * nothing new.
   */
  getAllArmedAbilities(playerId: string): Array<{ itemUuid: UUID; templateId: string; abilityIds: string[] }> {
    const out: Array<{ itemUuid: UUID; templateId: string; abilityIds: string[] }> = [];
    const seen = new Set<string>();
    for (const slot of EQUIPPABLE_SLOTS) {
      const instance = this.getEquipped(playerId, slot);
      if (instance === undefined) continue;
      const template = this.registry.getItem(instance.templateId);
      // `getItem` returns `ItemTemplate | undefined`. The explicit pair rather
      // than `== null` is for the same reason as everywhere else here: it says
      // what the registry promises, and a null-only comparison would narrow
      // nothing and leave every field read below flagged.
      if (template === undefined || template === null) continue;

      const ids: string[] = [];
      for (const granted of template.grantedAbilities ?? []) {
        if (seen.has(granted)) continue;
        seen.add(granted);
        ids.push(granted);
      }
      // `abilityIdOverride` first: a rolled unique that swapped its shot must
      // arm the shot it will actually fire, which is the same precedence
      // `getActiveAbilityId` uses and for the same reason.
      const active = instance.abilityIdOverride ?? template.activeAbilityId;
      if (active !== null && active !== undefined && !seen.has(active)) {
        seen.add(active);
        ids.push(active);
      }
      if (ids.length > 0) {
        out.push({ itemUuid: instance.uuid, templateId: instance.templateId, abilityIds: ids });
      }
    }
    return out;
  }

  /**
   * The abilities the item in `slot` GRANTS, for a grant sweep on equip.
   *
   * Returns the TEMPLATE's list, not an override-merged one: a granted ability
   * is a property of the item, and an instance that swapped its ACTIVE ability
   * (a unique with a custom shot) has not thereby changed what it grants. Mixing
   * the two would mean a rolled unique silently also swapped its orbiting wards
   * for something the loot roller never intended.
   *
   * Also resolves the item UUID alongside the ids, because the caller needs it:
   * `sourceItemId` is stamped per INSTANCE, so releasing on unequip has to know
   * which instance to release — two copies of the same template in two slots are
   * two grants, and only one of them is in the hand.
   */
  getGrantedAbilities(
    playerId: string,
    slot: EquipSlot,
  ): { itemUuid: UUID; templateId: string; abilityIds: string[] } | null {
    const instance = this.getEquipped(playerId, slot);
    if (!instance) return null;
    const template = this.registry.getItem(instance.templateId);
    const abilityIds = template?.grantedAbilities;
    if (!abilityIds || abilityIds.length === 0) return null;
    return { itemUuid: instance.uuid, templateId: instance.templateId, abilityIds: [...abilityIds] };
  }

  /**
   * Every equipped item's grant set, flattened.
   *
   * For the mode-start sweep, where there is no "which slot changed" and the
   * whole point is to be idempotent: running it on every mode start re-grants
   * whatever the player is holding without needing to know what they were
   * holding last time.
   */
  getAllGrantedAbilities(playerId: string): Array<{ itemUuid: UUID; templateId: string; abilityIds: string[] }> {
    const out: Array<{ itemUuid: UUID; templateId: string; abilityIds: string[] }> = [];
    for (const slot of EQUIPPABLE_SLOTS) {
      const grant = this.getGrantedAbilities(playerId, slot);
      if (grant !== null) out.push(grant);
    }
    return out;
  }

  // NOTE: `onEquipChange` already existed further down, under "Observers", with
  // the correct `EquipChangeCallback` type and a working unsubscribe. A second
  // copy was written here on the assumption that the channel did not exist, and
  // it would have shadowed the real one for every caller that landed on this
  // overload — with a `itemUuid: string | null` payload that the callback list
  // does not actually carry for unequips.
  //
  // It also fires on UNEQUIP as well as equip, through the same `equipCallbacks`
  // list, which is exactly what the grant layer needs: `syncItemGrants` is a full
  // rebuild keyed on what is currently worn, and a subscription to equip alone
  // would leave a map that revokes nothing.

  // ── Ammo management ───────────────────────────────────────────────────────

  consumeAmmo(playerId: string, slot: EquipSlot, amount = 1): boolean {
    const instance = this.getEquipped(playerId, slot);
    if (!instance) return false;
    if (instance.currentAmmo === undefined) return true;  // infinite ammo
    if (instance.currentAmmo < amount) return false;
    instance.currentAmmo -= amount;
    instance.lastModified = Engine.time.now();
    this.emitMutation(`inventory.${playerId}.ammo.${slot}`);
    return true;
  }

  startReload(playerId: string, slot: EquipSlot): number {
    const instance = this.getEquipped(playerId, slot);
    const template  = instance ? this.registry.getItem(instance.templateId) : null;
    if (!instance || !template?.magazineSize || !template.reloadTime) return 0;

    const needed    = template.magazineSize - (instance.currentAmmo ?? 0);
    const reserve   = instance.reserveAmmo ?? 0;
    const transfer  = Math.min(needed, reserve);
    instance.currentAmmo  = (instance.currentAmmo ?? 0) + transfer;
    instance.reserveAmmo  = reserve - transfer;
    instance.lastModified = Engine.time.now();
    this.emitMutation(`inventory.${playerId}.ammo.${slot}`);

    return template.reloadTime;
  }

  addReserveAmmo(playerId: string, slot: EquipSlot, amount: number): void {
    const instance = this.getEquipped(playerId, slot);
    const template  = instance ? this.registry.getItem(instance.templateId) : null;
    if (!instance || instance.reserveAmmo === undefined) return;
    const cap = template?.reserveAmmoCap ?? Number.MAX_SAFE_INTEGER;
    instance.reserveAmmo = Math.min(cap, instance.reserveAmmo + amount);
    instance.lastModified = Engine.time.now();
    this.emitMutation(`inventory.${playerId}.ammo.${slot}`);
  }

  // ── Observers ─────────────────────────────────────────────────────────────

  onEquipChange(cb: EquipChangeCallback): () => void {
    this.equipCallbacks.push(cb);
    return () => { this.equipCallbacks = this.equipCallbacks.filter((c) => c !== cb); };
  }

  attachMultiplayer(mp: ItemMultiplayerAdapter): void {
    this.multiplayer = mp;
  }

  // ── Serialisation ─────────────────────────────────────────────────────────

  exportInventory(playerId: string): PlayerInventory | null {
    return this.inventories.get(playerId) ?? null;
  }

  importInventory(inv: PlayerInventory): void {
    this.inventories.set(inv.playerId, inv);
    this.emitMutation(`inventory.${inv.playerId}`);
  }

  // ── Private helpers ───────────────────────────────────────────────────────

  private _applyPassives(playerId: string, instance: ItemInstance): void {
    const template = this.registry.getItem(instance.templateId);
    if (!template) return;

    const sourceBase = `equip:${instance.uuid}:base`;

    // Base passives (always on, roll = 1.0)
    for (const effectId of template.passiveEffectIds) {
      const effectTpl = this.registry.getEffect(effectId);
      if (!effectTpl) continue;
      const tplMods = effectTpl.modifiers.map((m) => ({ ...m }));
      // We apply these as a "passive" registered directly on the AttributeContainer
      // (EffectSystem.apply with kind=Passive keeps them until removeSource is called)
      this.effects.apply(playerId, effectId, sourceBase, 1.0);
    }

    // Affix passives (individual roll multipliers)
    for (const affix of instance.affixes) {
      const sourceAffix = `equip:${instance.uuid}:${affix.templateId}`;
      this.effects.apply(playerId, affix.templateId, sourceAffix, affix.rollMultiplier);
    }
  }

  private _unapplyPassives(playerId: string, uuid: UUID): void {
    const instance = this.instances.get(uuid);
    if (!instance) return;
    const template = this.registry.getItem(instance.templateId);
    if (!template) return;

    const sourceBase = `equip:${uuid}:base`;
    this.effects.removeSource(playerId, sourceBase);

    for (const affix of instance.affixes) {
      const sourceAffix = `equip:${uuid}:${affix.templateId}`;
      this.effects.removeSource(playerId, sourceAffix);
    }
  }

  private resolveMultiplayer(): ItemMultiplayerAdapter | null {
    return this.systemContext?.network.getClient() as ItemMultiplayerAdapter | null;
  }

  private emitMutation(path: string): void {
    gameBus.emit('stateMutation', {
      source: 'itemInstanceSystem',
      path,
      changedCount: 1,
    });
  }
}
