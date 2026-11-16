import { time as engineTime } from '@engine/0-foundation/foundation/EngineGlobals';
import { Entity, Vector3, HermeticStateStore, CommandProcessor, SYSTEM_TICK_TOKEN } from '@engine/1-kernel/core/public-api';
import type {
  DeepReadonly,
  ICommandDefinition,
  CommandContext,
  ValidationResult,
  EngineCommand,
  SystemCapabilities,
  SystemContext,
} from '@engine/1-kernel/core/public-api';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { AnalyticsService } from '../AnalyticsService';
import { createPlayerInventoryComponent, InventorySlotState, PlayerInventoryComponent } from '../components/InventoryComponent';
import { PickupComponent, PickupKind } from '../components/PickupComponent';
import type { PlayerRef } from '../combat/WeaponSystem';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

interface StateStoreAdapter {
  set(path: string, value: unknown): void;
}

interface HealthComponentAdapter {
  armor: number;
}

interface HealthSystemAdapter {
  heal(entityId: string, amount: number): number;
  get(entityId: string): HealthComponentAdapter | undefined;
}

interface WeaponSystemAdapter {
  equip(playerId: string, weaponId: string): boolean;
  pickupWeapon(playerId: string, weaponId: string, reserveAmmo: number, autoEquip: boolean): boolean;
  addAmmo(playerId: string, weaponId: string, amount: number): boolean;
}

interface PrefabSystemAdapter {
  create(prefabName: string, position: Vector3): { id: string };
  remove(entityId: string): boolean;
}

export type ItemType = 'health' | 'armor' | 'ammo' | 'weapon' | 'key' | 'misc' | 'prefab';
export type { PlayerRef } from '../combat/WeaponSystem';

export interface ItemDefinition {
  id: string;
  type: ItemType;
  label: string;
  icon?: string;
  description?: string;
  maxStack?: number;
  quickSlot?: number;
  healAmount?: number;
  armorAmount?: number;
  weapon?: string;
  amount?: number;
  weaponKey?: string;
  keyId?: string;
  prefabName?: string;
  pickupRadius?: number;
  respawnTime?: number;
  autoEquip?: boolean;
  data?: Record<string, unknown>;
}

export interface InventoryItemStack extends InventorySlotState {
  itemType: ItemType;
  label: string;
}

export interface PickupRecord {
  id: string;
  itemId: string;
  entityId: string | null;
  position: Vector3;
  active: boolean;
  respawnTimer: number;
  component: PickupComponent;
}

interface InventoryDomainState {
  inventories: Map<string, PlayerInventoryComponent>;
  pickups: Map<string, PickupRecord>;
  pickupCounter: number;
}

const InventoryCommandType = {
  ADD_ITEM: 'INVENTORY_ADD_ITEM',
  REMOVE_ITEM: 'INVENTORY_REMOVE_ITEM',
  EQUIP_SLOT: 'INVENTORY_EQUIP_SLOT',
  USE_ITEM: 'INVENTORY_USE_ITEM',
} as const;

type InventoryCommandType = (typeof InventoryCommandType)[keyof typeof InventoryCommandType];

interface AddItemPayload {
  readonly playerId: string;
  readonly itemId: string;
  readonly quantity: number;
}

interface RemoveItemPayload {
  readonly playerId: string;
  readonly slotIndex: number;
  readonly quantity: number;
}

interface EquipSlotPayload {
  readonly playerId: string;
  readonly slotIndex: number;
}

interface UseItemPayload {
  readonly playerId: string;
  readonly slotIndex: number;
}

function toPlayerId(player: PlayerRef): string {
  if (typeof player === 'string') return player;
  if (player instanceof Entity) return player.id;
  return player.id;
}

export class InventorySystem {
  private readonly definitions = new Map<string, ItemDefinition>();
  private readonly inventories = new Map<string, PlayerInventoryComponent>();
  private readonly pickups = new Map<string, PickupRecord>();
  private readonly inventoryStateStore = new HermeticStateStore<InventoryDomainState>({
    inventories: this.inventories,
    pickups: this.pickups,
    pickupCounter: 0,
  });
  private readonly inventoryCommandProcessor = new CommandProcessor<InventoryDomainState>();
  private health: HealthSystemAdapter | null;
  private weapons: WeaponSystemAdapter | null;
  private state: StateStoreAdapter | null;
  private prefabSystem: PrefabSystemAdapter | null;
  private readonly enableLogging: boolean;
  private readonly defaultMaxSlots: number;
  private readonly defaultMaxStackPerSlot: number;
  private onPickupCallbacks: Array<(playerId: string, item: ItemDefinition, pickupId: string) => void> = [];
  private systemContext: SystemContext | null = null;
  private eventBusUnsubscribers: Array<() => void> = [];
  private activePhase: string = 'BOOT';
  private isPlayActive = false;
  private didEmitForceInventoryRefresh = false;

  constructor(config: {
    health?: HealthSystemAdapter;
    weapons?: WeaponSystemAdapter;
    state?: StateStoreAdapter;
    prefabSystem?: PrefabSystemAdapter;
    maxSlots?: number;
    maxStackPerSlot?: number;
    enableLogging?: boolean;
  } = {}) {
    this.health = config.health ?? null;
    this.weapons = config.weapons ?? null;
    this.state = config.state ?? null;
    this.prefabSystem = config.prefabSystem ?? null;
    this.enableLogging = config.enableLogging ?? false;
    this.defaultMaxSlots = config.maxSlots ?? 8;
    this.defaultMaxStackPerSlot = config.maxStackPerSlot ?? 99;
    this.registerInventoryCommands();

    // BRIDGE: Subscribe to network inventory sync events from gameBus
    // This fixes the "Inventory Silo" by allowing the gameplay domain (InventorySystem)
    // to receive inventory sync events from the network domain (MultiplayerClient)
    this.eventBusUnsubscribers.push(
      gameBus.on('networkInventorySyncReceived', (payload) => {
        this.onNetworkInventorySync(payload.inventory);
      })
    );

    this.eventBusUnsubscribers.push(
      gameBus.on('FULL_SYNC_DATA', () => {
        this.isPlayActive = false;
        this.activePhase = 'NETWORK_SYNC';
        this.didEmitForceInventoryRefresh = false;
        this.inventories.clear();
      }),
      gameBus.on('LIFECYCLE_CHANGED', ({ to }) => {
        this.activePhase = to;
      }),
      gameBus.on('LIFECYCLE_PLAY_ACTIVE', () => {
        this.activePhase = 'PLAY_ACTIVE';
        this.isPlayActive = true;
        if (!this.didEmitForceInventoryRefresh) {
          this.didEmitForceInventoryRefresh = true;
          gameBus.emit('FORCE_INVENTORY_REFRESH', {
            phase: this.activePhase,
            timestamp: engineTime.now(),
          });
        }
      }),
      gameBus.on('ENGINE_RESET', () => {
        this.activePhase = 'BOOT';
        this.isPlayActive = false;
        this.didEmitForceInventoryRefresh = false;
      }),
    );

    // BRIDGE: Subscribe to ammo state sync events from WeaponSystem via gameBus
    // This fixes the "Ammo State Silo" by allowing InventorySystem to receive
    // ammo updates from WeaponSystem without tight coupling
    this.eventBusUnsubscribers.push(
      gameBus.on('ammoStateSyncBridge', (payload) => {
        this.onAmmoStateSync(payload.playerId, payload.weaponId, {
          current: payload.currentAmmo,
          reserve: payload.reserveAmmo,
          isReloading: payload.isReloading,
        });
      })
    );
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    this.health = (ctx.systems.healthSystem as HealthSystemAdapter | undefined) ?? this.health;
    this.weapons = (ctx.systems.weaponSystem as WeaponSystemAdapter | undefined) ?? this.weapons;
    this.prefabSystem = (ctx.systems.prefabSystem as PrefabSystemAdapter | undefined) ?? this.prefabSystem;
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,  // NOW: Subscribes to gameBus for network inventory sync events
      usesReplication: true,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: false,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: true,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: 'ok',
      active: true,
      metrics: {
        hasSystemContext: this.systemContext !== null,
        definitionCount: this.definitions.size,
        inventoryCount: this.inventoryStateStore.view.inventories.size,
        pickupCount: this.inventoryStateStore.view.pickups.size,
      },
    };
  }

  private getInventoryStateView(): DeepReadonly<InventoryDomainState> {
    return this.inventoryStateStore.view;
  }

  private getInventoryWritableState(): InventoryDomainState {
    return this.inventoryStateStore.getWritableInternalState(SYSTEM_TICK_TOKEN);
  }

  private dispatchInventoryCommand<TPayload>(type: InventoryCommandType, payload: TPayload): boolean {
    return this.inventoryCommandProcessor.process(
      { type, payload },
      this.inventoryStateStore,
      { tick: 0, callerId: 'InventorySystem', isServer: false },
      SYSTEM_TICK_TOKEN
    );
  }

  private registerInventoryCommands(): void {
    const getPlayerInventory = (state: InventoryDomainState, playerId: string): PlayerInventoryComponent => {
      let inventory = state.inventories.get(playerId);
      if (!inventory) {
        inventory = createPlayerInventoryComponent(playerId, this.defaultMaxSlots, this.defaultMaxStackPerSlot);
        state.inventories.set(playerId, inventory);
      }
      return inventory;
    };

    this.inventoryCommandProcessor.register<AddItemPayload>({
      type: InventoryCommandType.ADD_ITEM,
      validate: (payload, state) => {
        const definition = this.definitions.get(payload.itemId);
        if (!definition) {
          return { isValid: false, reason: 'Unknown inventory item' };
        }
        if (payload.quantity <= 0) {
          return { isValid: false, reason: 'Quantity must be positive' };
        }
        const inventory = getPlayerInventory(state, payload.playerId);
        const maxStack = Math.max(1, Math.min(definition.maxStack ?? 1, inventory.maxStackPerSlot));
        let remaining = payload.quantity;
        const existing = inventory.slots.filter((slot: InventorySlotState) => slot.itemId === payload.itemId && (slot as InventorySlotState).quantity < maxStack);
        for (const slot of existing) {
          remaining -= Math.min(maxStack - (slot as InventorySlotState).quantity, remaining);
        }
        const availableSlots = inventory.maxSlots - inventory.slots.length;
        if (remaining > 0 && availableSlots <= 0) {
          return { isValid: false, reason: 'Inventory is full' };
        }
        return { isValid: true };
      },
      apply: (payload, state) => {
        const definition = this.definitions.get(payload.itemId);
        if (!definition) return;
        const inventory = getPlayerInventory(state, payload.playerId);
        const maxStack = Math.max(1, Math.min(definition.maxStack ?? 1, inventory.maxStackPerSlot));
        let remaining = payload.quantity;
        while (remaining > 0) {
          const existing = inventory.slots.find((slot: InventorySlotState) => slot.itemId === payload.itemId && (slot as InventorySlotState).quantity < maxStack);
          if (existing) {
            const transfer = Math.min(maxStack - existing.quantity, remaining);
            existing.quantity += transfer;
            remaining -= transfer;
            continue;
          }
          if (inventory.slots.length >= inventory.maxSlots) break;
          const transfer = Math.min(maxStack, remaining);
          inventory.slots.push({ itemId: payload.itemId, quantity: transfer });
          remaining -= transfer;
        }
        if (definition.quickSlot !== undefined && inventory.equippedSlotIndex < 0) {
          inventory.equippedSlotIndex = Math.min(definition.quickSlot, inventory.slots.length - 1);
        }
      },
    });

    this.inventoryCommandProcessor.register<RemoveItemPayload>({
      type: InventoryCommandType.REMOVE_ITEM,
      validate: (payload, state) => {
        const inventory = state.inventories.get(payload.playerId);
        if (!inventory) {
          return { isValid: false, reason: 'Inventory not found' };
        }
        if (payload.slotIndex < 0 || payload.slotIndex >= inventory.slots.length) {
          return { isValid: false, reason: 'Invalid slot index' };
        }
        if (payload.quantity <= 0) {
          return { isValid: false, reason: 'Quantity must be positive' };
        }
        return { isValid: true };
      },
      apply: (payload, state) => {
        const inventory = state.inventories.get(payload.playerId);
        if (!inventory) return;
        const slot = inventory.slots[payload.slotIndex];
        (slot as InventorySlotState).quantity -= Math.max(1, payload.quantity);
        if ((slot as InventorySlotState).quantity <= 0) {
          inventory.slots.splice(payload.slotIndex, 1);
          if (inventory.equippedSlotIndex === payload.slotIndex) {
            inventory.equippedSlotIndex = inventory.slots.length > 0 ? 0 : -1;
          }
        }
      },
    });

    this.inventoryCommandProcessor.register<EquipSlotPayload>({
      type: InventoryCommandType.EQUIP_SLOT,
      validate: (payload, state) => {
        const inventory = state.inventories.get(payload.playerId);
        if (!inventory) {
          return { isValid: false, reason: 'Inventory not found' };
        }
        if (payload.slotIndex < 0 || payload.slotIndex >= inventory.slots.length) {
          return { isValid: false, reason: 'Invalid slot index' };
        }
        return { isValid: true };
      },
      apply: (payload, state) => {
        const inventory = state.inventories.get(payload.playerId);
        if (!inventory) return;
        inventory.equippedSlotIndex = payload.slotIndex;
        const slot = inventory.slots[payload.slotIndex];
        const definition = this.definitions.get(slot.itemId);
        if (definition?.type === 'weapon' && definition.weaponKey && this.weapons) {
          this.weapons.equip(payload.playerId, definition.weaponKey);
        }
      },
    });

    this.inventoryCommandProcessor.register<UseItemPayload>({
      type: InventoryCommandType.USE_ITEM,
      validate: (payload, state) => {
        const inventory = state.inventories.get(payload.playerId);
        if (!inventory) {
          return { isValid: false, reason: 'Inventory not found' };
        }
        if (payload.slotIndex < 0 || payload.slotIndex >= inventory.slots.length) {
          return { isValid: false, reason: 'Invalid slot index' };
        }
        const slot = inventory.slots[payload.slotIndex];
        const definition = this.definitions.get(slot.itemId);
        if (!definition) {
          return { isValid: false, reason: 'Unknown item definition' };
        }
        return { isValid: true };
      },
      apply: (payload, state) => {
        const inventory = state.inventories.get(payload.playerId);
        if (!inventory) return;
        const slot = inventory.slots[payload.slotIndex];
        const definition = this.definitions.get(slot.itemId);
        if (!definition) return;
        const used = this.applyItemEffect(payload.playerId, definition, payload.slotIndex);
        if (used && definition.type !== 'weapon') {
          (slot as InventorySlotState).quantity -= 1;
          if ((slot as InventorySlotState).quantity <= 0) {
            inventory.slots.splice(payload.slotIndex, 1);
            if (inventory.equippedSlotIndex === payload.slotIndex) {
              inventory.equippedSlotIndex = inventory.slots.length > 0 ? 0 : -1;
            }
          }
        }
      },
    });
  }

  /**
   * Handle network inventory sync payload from MultiplayerClient via gameBus.
   * This bridges the network domain (MultiplayerClient) and gameplay domain (InventorySystem).
   */
  private onNetworkInventorySync(inventory: Record<string, unknown>): void {
    // Navigate the network sync payload and apply inventory updates
    for (const [playerId, inventoryData] of Object.entries(inventory)) {
      if (!inventoryData || typeof inventoryData !== 'object') {
        continue;
      }
      
      // If it's a player inventory component, import it
      if ('slots' in inventoryData && Array.isArray((inventoryData as { slots?: unknown }).slots)) {
        const playerInv = inventoryData as PlayerInventoryComponent;
        this.inventories.set(playerId, {
          type: 'inventory',
          ownerId: playerId,
          slots: [...playerInv.slots],
          maxSlots: playerInv.maxSlots,
          maxStackPerSlot: playerInv.maxStackPerSlot,
          equippedSlotIndex: playerInv.equippedSlotIndex,
          quickSlots: playerInv.quickSlots ? [...playerInv.quickSlots] : [0, 1, 2, 3],
        });
        this.syncInventory(playerId);
      }
    }
  }

  /**
   * Handle ammo state sync from WeaponSystem via gameBus.
   * This bridges the gameplay domain (WeaponSystem ammo state) with InventorySystem
   * so that ammo counts are visible to the player and UI.
   */
  private onAmmoStateSync(
    playerId: string,
    weaponId: string,
    ammoState: {
      current: number;
      reserve: number;
      isReloading: boolean;
    }
  ): void {
    // Log for debugging state flow
    if (this.enableLogging) {
      getEngineLogger().debug('InventorySystem', `Ammo sync bridge: ${playerId}/${weaponId} = ${ammoState.current}/${ammoState.reserve}`, ammoState);
    }
    
    // Emit state mutation so UI and other systems can react to ammo changes
    gameBus.emit('stateMutation', {
      source: 'inventorySystem.ammoSync',
      path: `ammo.${playerId}.${weaponId}`,
      changedCount: 1,
    });
  }

  defineItem(id: string, definition: Omit<ItemDefinition, 'id'>): void {
    this.definitions.set(id, { id, maxStack: definition.maxStack ?? 1, ...definition });
    gameBus.emit('stateMutation', {
      source: 'inventorySystem',
      path: `inventory.definitions.${id}`,
      changedCount: 1,
    });
  }

  defineDefaults(): void {
    this.defineItem('health_small', { type: 'health', label: 'Health Pack', icon: '+', healAmount: 25, maxStack: 3, pickupRadius: 1.8, prefabName: 'pickup_medkit' });
    this.defineItem('health_large', { type: 'health', label: 'Trauma Kit', icon: '++', healAmount: 60, maxStack: 2, pickupRadius: 1.8, prefabName: 'pickup_medkit' });
    this.defineItem('shotgun_shells', { type: 'ammo', label: 'Shotgun Shells', icon: 'SG', weapon: 'shotgun', amount: 8, maxStack: 6, pickupRadius: 1.8, prefabName: 'pickup_ammo_box' });
    this.defineItem('rifle_rounds', { type: 'ammo', label: 'Rifle Rounds', icon: 'RF', weapon: 'rifle', amount: 30, maxStack: 6, pickupRadius: 1.8, prefabName: 'pickup_ammo_box' });
    this.defineItem('weapon_macuahuitl', { type: 'weapon', label: 'Macuahuitl', icon: 'MAC', weaponKey: 'macuahuitl', autoEquip: true, maxStack: 1 });
    this.defineItem('weapon_flareGun', { type: 'weapon', label: 'Flare Gun', icon: 'FLR', weaponKey: 'flareGun', autoEquip: true, maxStack: 1 });
    this.defineItem('weapon_spiritSwarmStaff', { type: 'weapon', label: 'Spirit-Swarm Staff', icon: 'SWS', weaponKey: 'spiritSwarmStaff', autoEquip: true, maxStack: 1 });
    this.defineItem('weapon_poisonBlowgun', { type: 'weapon', label: 'Poison Blowgun', icon: 'PBG', weaponKey: 'poisonBlowgun', autoEquip: true, maxStack: 1 });
    this.defineItem('weapon_shotgun', { type: 'weapon', label: 'Shotgun', icon: 'SG', weaponKey: 'shotgun', autoEquip: true, maxStack: 1, pickupRadius: 1.8, prefabName: 'pickup_shotgun' });
    this.defineItem('weapon_pistol', { type: 'weapon', label: 'Pistol', icon: 'PST', weaponKey: 'pistol', autoEquip: true, maxStack: 1, pickupRadius: 1.8, prefabName: 'pickup_pistol' });
    this.defineItem('weapon_shortsword', { type: 'weapon', label: 'Frontier Shortsword', icon: 'SWD', weaponKey: 'shortsword', autoEquip: true, maxStack: 1 });
    this.defineItem('weapon_longsword', { type: 'weapon', label: 'Crown Longsword', icon: 'LNG', weaponKey: 'longsword', autoEquip: true, maxStack: 1 });

    // -- Downs weapon classes ------------------------------------------------
    // Twelve classes, each with the model its class is built around. The
    // prefabName is what makes it visible: createPickup resolves the
    // prefab and the prefab's ssetKey is the model, so a class with no
    // prefab is an item in a list and nothing in the world.
    this.defineItem('weapon_shortswordDawn', { type: 'weapon', label: 'Dawnbreaker Shortsword', icon: 'DSS', weaponKey: 'shortswordDawn', autoEquip: true, maxStack: 1, pickupRadius: 2.2, prefabName: 'pickup_weapon_dawn_shortsword' });
    this.defineItem('weapon_bastardSword', { type: 'weapon', label: 'Eclipse Bastard Sword', icon: 'BSS', weaponKey: 'bastardSword', autoEquip: true, maxStack: 1, pickupRadius: 2.2, prefabName: 'pickup_weapon_bastard_sword' });
    this.defineItem('weapon_runicAxe', { type: 'weapon', label: 'Runic Cleaver', icon: 'RAX', weaponKey: 'runicAxe', autoEquip: true, maxStack: 1, pickupRadius: 2.2, prefabName: 'pickup_weapon_runic_axe' });
    this.defineItem('weapon_halberd_eclipse', { type: 'weapon', label: 'Halberd of the Eclipse', icon: 'HLB', weaponKey: 'halberdEclipse', autoEquip: true, maxStack: 1, pickupRadius: 2.2, prefabName: 'pickup_weapon_halberd_eclipse' });
    this.defineItem('weapon_warHammer', { type: 'weapon', label: 'Jawbreaker War Hammer', icon: 'WHM', weaponKey: 'warHammer', autoEquip: true, maxStack: 1, pickupRadius: 2.2, prefabName: 'pickup_weapon_war_hammer' });
    this.defineItem('weapon_jadeDagger', { type: 'weapon', label: 'Wavy Jade Kris', icon: 'JKR', weaponKey: 'jadeDagger', autoEquip: true, maxStack: 1, pickupRadius: 2.2, prefabName: 'pickup_weapon_jade_kris' });
    this.defineItem('weapon_cenoteScythe', { type: 'weapon', label: 'Cenote Jade Scythe', icon: 'SCY', weaponKey: 'cenoteScythe', autoEquip: true, maxStack: 1, pickupRadius: 2.2, prefabName: 'pickup_weapon_cenote_scythe' });
    this.defineItem('weapon_sunDiscGlaive', { type: 'weapon', label: 'Sun-Disc Glaive', icon: 'GLV', weaponKey: 'sunDiscGlaive', autoEquip: true, maxStack: 1, pickupRadius: 2.2, prefabName: 'pickup_weapon_glaive_sun_disc' });
    this.defineItem('weapon_jungleCrossbow', { type: 'weapon', label: 'Jungle Repeater Crossbow', icon: 'JCB', weaponKey: 'jungleCrossbow', autoEquip: true, maxStack: 1, pickupRadius: 2.2, prefabName: 'pickup_weapon_jungle_crossbow' });
    this.defineItem('weapon_quetzalBow', { type: 'weapon', label: 'Quetzal Recurve Bow', icon: 'QTB', weaponKey: 'quetzalBow', autoEquip: true, maxStack: 1, pickupRadius: 2.2, prefabName: 'pickup_weapon_quetzal_bow' });
    this.defineItem('weapon_fireStaff', { type: 'weapon', label: 'Cenote Fire Staff', icon: 'CFS', weaponKey: 'fireStaff', autoEquip: true, maxStack: 1, pickupRadius: 2.2, prefabName: 'pickup_weapon_fire_staff' });
    this.defineItem('weapon_soulLanternMace', { type: 'weapon', label: 'Soul-Lantern Mace', icon: 'SLM', weaponKey: 'soulLanternMace', autoEquip: true, maxStack: 1, pickupRadius: 2.2, prefabName: 'pickup_weapon_soul_lantern_mace' });
    this.defineItem('weapon_rifle', { type: 'weapon', label: 'Rifle', icon: 'RF', weaponKey: 'rifle', autoEquip: true, maxStack: 1 });
  }

  getDefinition(id: string): ItemDefinition | undefined {
    return this.definitions.get(id);
  }

  initPlayer(player: PlayerRef, maxSlots = this.defaultMaxSlots, maxStackPerSlot = this.defaultMaxStackPerSlot): PlayerInventoryComponent {
    const playerId = toPlayerId(player);
    const existing = this.inventories.get(playerId);
    if (existing) return existing;
    const inventory = createPlayerInventoryComponent(playerId, maxSlots, maxStackPerSlot);
    this.inventories.set(playerId, inventory);
    this.syncInventory(playerId);
    return inventory;
  }

  getInventoryComponent(player: PlayerRef): PlayerInventoryComponent {
    const inventory = this.initPlayer(player);
    return {
      ...inventory,
      slots: inventory.slots.map((slot: InventorySlotState) => ({ ...slot })),
    };
  }

  getInventory(player: PlayerRef): InventoryItemStack[] {
    const inventory = this.initPlayer(player);
    return inventory.slots.map((slot: InventorySlotState) => ({
      ...slot,
      itemType: this.definitions.get(slot.itemId)?.type ?? 'misc',
      label: this.definitions.get(slot.itemId)?.label ?? slot.itemId,
    }));
  }

  addItem(player: PlayerRef, itemOrId: string | { itemId: string; quantity?: number }, quantity = 1): boolean {
    const playerId = toPlayerId(player);
    const itemId = typeof itemOrId === 'string' ? itemOrId : itemOrId.itemId;
    const stackQuantity = typeof itemOrId === 'string' ? quantity : (itemOrId.quantity ?? quantity);
    const success = this.dispatchInventoryCommand<AddItemPayload>(InventoryCommandType.ADD_ITEM, {
      playerId,
      itemId,
      quantity: Math.max(1, stackQuantity),
    });
    if (success) {
      this.syncInventory(playerId);
    }
    return success;
  }

  giveItem(player: PlayerRef, itemId: string, quantity = 1): boolean {
    return this.addItem(player, itemId, quantity);
  }

  removeItem(player: PlayerRef, slotIndex: number, quantity = 1): boolean {
    const playerId = toPlayerId(player);
    const success = this.dispatchInventoryCommand<RemoveItemPayload>(InventoryCommandType.REMOVE_ITEM, {
      playerId,
      slotIndex,
      quantity: Math.max(1, quantity),
    });
    if (success) {
      this.syncInventory(playerId);
    }
    return success;
  }

  equipSlot(player: PlayerRef, slotIndex: number): boolean {
    const playerId = toPlayerId(player);
    const success = this.dispatchInventoryCommand<EquipSlotPayload>(InventoryCommandType.EQUIP_SLOT, {
      playerId,
      slotIndex,
    });
    if (success) {
      this.syncInventory(playerId);
    }
    return success;
  }

  quickSwap(player: PlayerRef, direction: 1 | -1): boolean {
    const playerId = toPlayerId(player);
    const inventory = this.initPlayer(playerId);
    if (inventory.slots.length === 0) return false;
    const nextIndex = inventory.equippedSlotIndex < 0
      ? 0
      : (inventory.equippedSlotIndex + direction + inventory.slots.length) % inventory.slots.length;
    return this.equipSlot(playerId, nextIndex);
  }

  exportState(): { inventories: Record<string, PlayerInventoryComponent>; pickups: PickupRecord[] } {
    const inventories: Record<string, PlayerInventoryComponent> = {};
    for (const [playerId, inventory] of this.inventories) {
      inventories[playerId] = {
        ...inventory,
        slots: inventory.slots.map((slot: InventorySlotState) => ({ ...slot })),
      };
    }
    return {
      inventories,
      pickups: [...this.pickups.values()].map((pickup) => ({
        ...pickup,
        position: { ...pickup.position },
        component: { ...pickup.component },
      })),
    };
  }

  clearAll(): void {
    this.inventories.clear();
    this.pickups.clear();
  }

  importState(snapshot: { inventories?: Record<string, PlayerInventoryComponent>; pickups?: PickupRecord[] } | undefined): void {
    this.inventories.clear();
    this.pickups.clear();

    for (const [playerId, inventory] of Object.entries(snapshot?.inventories ?? {})) {
      this.inventories.set(playerId, {
        ...inventory,
        slots: (inventory.slots ?? []).map((slot: InventorySlotState) => ({ ...slot })),
      });
      this.syncInventory(playerId);
    }

    for (const pickup of snapshot?.pickups ?? []) {
      this.pickups.set(pickup.id, {
        ...pickup,
        position: { ...pickup.position },
        component: { ...pickup.component },
      });
    }
  }

  useItem(player: PlayerRef, slotIndex: number): boolean {
    const playerId = toPlayerId(player);
    const inventory = this.inventories.get(playerId);
    const itemId = inventory?.slots?.[slotIndex]?.itemId;
    const definition = itemId ? this.definitions.get(itemId) : undefined;
    const success = this.dispatchInventoryCommand<UseItemPayload>(InventoryCommandType.USE_ITEM, {
      playerId,
      slotIndex,
    });
    if (success) {
      if (definition) {
        AnalyticsService.track('item_used', { playerId, itemId: definition.id, type: definition.type });
      }
      this.syncInventory(playerId);
    }
    return success;
  }

  hasKey(player: PlayerRef, keyId: string): boolean {
    const inventory = this.inventories.get(toPlayerId(player));
    if (!inventory) return false;
    return inventory.slots.some((slot: InventorySlotState) => this.definitions.get(slot.itemId)?.keyId === keyId);
  }

  createPickup(itemId: string, position: Vector3, override?: Partial<PickupComponent>): string {
    const definition = this.definitions.get(itemId);
    if (!definition) {
      throw new Error(`Unknown inventory item: ${itemId}`);
    }

    const writableState = this.getInventoryWritableState();
    const pickupId = `pickup_${++writableState.pickupCounter}`;
    let entityId: string | null = null;

    const component: PickupComponent = {
      type: 'pickup',
      pickupKind: this.mapItemTypeToPickupKind(definition.type),
      itemId,
      prefabName: definition.prefabName,
      weaponName: definition.weaponKey ?? definition.weapon,
      amount: definition.amount,
      autoEquip: definition.autoEquip ?? false,
      autoPickup: true,
      respawnSeconds: definition.respawnTime,
      highlightColor: 0xd4a850,
      ...override,
    };

    if (this.prefabSystem && component.prefabName) {
      entityId = this.prefabSystem.create(component.prefabName, position).id;
    }

    this.pickups.set(pickupId, {
      id: pickupId,
      itemId,
      entityId,
      position: { ...position },
      active: true,
      respawnTimer: 0,
      component,
    });

    this.syncPickups();
    return pickupId;
  }

  spawnPickup(itemId: string, position: Vector3): string {
    return this.createPickup(itemId, position);
  }

  removePickup(pickupId: string): void {
    const pickup = this.pickups.get(pickupId);
    if (!pickup) return;
    if (pickup.entityId) {
      this.prefabSystem?.remove(pickup.entityId);
    }
    this.pickups.delete(pickupId);
    this.syncPickups();
  }

  getPickups(): PickupRecord[] {
    return [...this.pickups.values()].map((pickup) => ({ ...pickup, position: { ...pickup.position }, component: { ...pickup.component } }));
  }

  showInventory(player: PlayerRef): string {
    const playerId = toPlayerId(player);
    const inventory = this.getInventory(playerId);
    const summary = inventory.length === 0
      ? 'Inventory empty'
      : inventory.map((slot, index) => `${index}: ${slot.label} x${(slot as InventorySlotState).quantity}${this.inventories.get(playerId)?.equippedSlotIndex === index ? ' [equipped]' : ''}`).join('\n');
    getEngineLogger().debug('InventorySystem', summary);
    return summary;
  }

  update(dt: number, entityPositions: Map<string, Vector3>, playerIds: Set<string>): void {
    for (const pickup of this.pickups.values()) {
      if (!pickup.active) {
        pickup.respawnTimer = Math.max(0, pickup.respawnTimer - dt);
        if (pickup.respawnTimer === 0) {
          pickup.active = true;
        }
        continue;
      }

      const definition = this.definitions.get(pickup.itemId);
      if (!definition) continue;
      const radius = definition.pickupRadius ?? 1.5;

      for (const playerId of playerIds) {
        const playerPosition = entityPositions.get(playerId);
        if (!playerPosition) continue;
        const dx = playerPosition.x - pickup.position.x;
        const dz = playerPosition.z - pickup.position.z;
        if (Math.sqrt(dx * dx + dz * dz) <= radius) {
          this.consumePickup(playerId, pickup, definition);
          break;
        }
      }
    }
  }

  onPickup(callback: (playerId: string, item: ItemDefinition, pickupId: string) => void): void {
    this.onPickupCallbacks.push(callback);
  }

  private consumePickup(playerId: string, pickup: PickupRecord, definition: ItemDefinition): void {
    const consumed = this.applyPickup(playerId, definition, pickup.component);
    if (!consumed) return;

    pickup.active = false;
    if (definition.respawnTime && definition.respawnTime > 0) {
      pickup.respawnTimer = definition.respawnTime;
    } else {
      if (pickup.entityId) {
        this.prefabSystem?.remove(pickup.entityId);
      }
      this.pickups.delete(pickup.id);
    }

    AnalyticsService.track('item_picked_up', { playerId, itemId: definition.id, type: definition.type });
    this.onPickupCallbacks.forEach((callback) => callback(playerId, definition, pickup.id));
    this.syncPickups();
  }

  private applyPickup(playerId: string, definition: ItemDefinition, pickup: PickupComponent): boolean {
    switch (definition.type) {
      case 'health':
        return (definition.healAmount ?? 0) > 0 && (this.health?.heal(playerId, definition.healAmount ?? 0) ?? 0) > 0;
      case 'armor': {
        const component = this.health?.get(playerId);
        if (!component || !definition.armorAmount) return false;
        component.armor = Math.min(1, component.armor + definition.armorAmount);
        return true;
      }
      case 'ammo':
        return !!definition.weapon && !!definition.amount && !!this.weapons?.addAmmo(playerId, definition.weapon, definition.amount);
      case 'weapon': {
        if (!definition.weaponKey || !this.weapons) return false;
        const added = this.weapons.pickupWeapon(playerId, definition.weaponKey, definition.amount ?? -1, pickup.autoEquip ?? definition.autoEquip ?? true);
        if (added) {
          this.addItem(playerId, definition.id, 1);
          const inventory = this.inventories.get(playerId);
          if (inventory) {
            inventory.equippedSlotIndex = inventory.slots.findIndex((slot: InventorySlotState) => slot.itemId === definition.id);
            this.syncInventory(playerId);
          }
        }
        return added;
      }
      case 'prefab':
      case 'key':
      case 'misc':
        return this.addItem(playerId, definition.id, 1);
      default:
        return false;
    }
  }

  private applyItemEffect(playerId: string, definition: ItemDefinition, slotIndex: number): boolean {
    switch (definition.type) {
      case 'health':
        return (this.health?.heal(playerId, definition.healAmount ?? 0) ?? 0) > 0;
      case 'armor': {
        const component = this.health?.get(playerId);
        if (!component || !definition.armorAmount) return false;
        component.armor = Math.min(1, component.armor + definition.armorAmount);
        return true;
      }
      case 'ammo':
        return !!definition.weapon && !!definition.amount && !!this.weapons?.addAmmo(playerId, definition.weapon, definition.amount);
      case 'weapon': {
        const equipped = !!definition.weaponKey && !!this.weapons?.equip(playerId, definition.weaponKey);
        if (equipped) {
          this.applyDirectEquipSlot(playerId, slotIndex);
        }
        return equipped;
      }
      case 'prefab':
        if (!definition.prefabName || !this.prefabSystem) return false;
        this.prefabSystem.create(definition.prefabName, { x: 0, y: 0, z: 0 });
        return true;
      case 'key':
      case 'misc':
        return true;
      default:
        return false;
    }
  }

  private applyDirectEquipSlot(playerId: string, slotIndex: number): void {
    const inventory = this.inventories.get(playerId);
    if (!inventory || slotIndex < 0 || slotIndex >= inventory.slots.length) return;
    inventory.equippedSlotIndex = slotIndex;
  }

  private syncInventory(playerId: string): void {
    const inventory = this.inventories.get(playerId);
    if (!inventory || !this.state) return;
    if (!this.isPlayActive) {
      inventory.slots = [];
      inventory.equippedSlotIndex = -1;
      return;
    }
    this.state.set(`inventory.${playerId}`, {
      ...inventory,
      slots: inventory.slots.map((slot: InventorySlotState) => ({ ...slot })),
    });
    gameBus.emit('stateMutation', {
      source: 'inventorySystem',
      path: `inventory.${playerId}`,
      changedCount: inventory.slots.length,
    });
  }

  private syncPickups(): void {
    if (!this.state) return;
    this.state.set('pickups', [...this.pickups.values()].map((pickup) => ({
      ...pickup,
      position: { ...pickup.position },
      component: { ...pickup.component },
    })));
    gameBus.emit('stateMutation', {
      source: 'inventorySystem',
      path: 'pickups',
      changedCount: this.pickups.size,
    });
  }

  private mapItemTypeToPickupKind(type: ItemType): PickupKind {
    switch (type) {
      case 'weapon': return 'weapon';
      case 'ammo': return 'ammo';
      case 'health':
      case 'armor': return 'health';
      case 'prefab': return 'prefab';
      default:
        getEngineLogger().warn('InventorySystem', `mapItemTypeToPickupKind: unknown item type "${type}", defaulting to misc`);
        return 'misc';
    }
  }
}
