/**
 * ItemPickupIntent — server-authoritative loot pickup.
 *
 * THE RULE: A CLIENT REQUESTS, THE SERVER DECIDES.
 * -----------------------------------------------
 * `item_pickup_intent` says "I would like that". The server checks range and
 * cooldown against its own record of the drop, and only then credits the
 * inventory. There is no client message that adds an item to a player, and that
 * absence is the guarantee — a client that could say "give me gold" would be a
 * client that says it.
 *
 * WHY THE COOLDOWN EXISTS
 * -----------------------
 * Two players standing on the same corpse both pass the range check. Without a
 * cooldown, whichever intent the server processes second finds the drop already
 * consumed and silently does nothing — the loser's loot window opened, looked
 * right, and then the item vanished. With a cooldown the second player is told
 * plainly that someone else just took it, which is a rule rather than a bug.
 *
 * WHY COOLDOWN IS PER-DROP AND NOT PER-PLAYER
 * --------------------------------------------
 * Per-player would let a group standing on a corpse take turns and empty it
 * between them. Per-drop is the honest model: this corpse, this one pickup
 * window.
 */

import { buildLootChestRenderData } from '@shared/contracts';
import { type WorldObjectState } from '../world/WorldObjects';
import { type Vec3 } from '../sessionContracts';

/** How close a player must be to pick something up, in meters. */
export const PICKUP_RANGE_METERS = 3.0;

export interface PickupIntentActor {
  id: string;
  position: Vec3;
  dead: boolean;
}

export interface PickupRequest {
  playerId: string;
  /** The world-object id of the dropped item. */
  dropId: string;
  /** Server wall-clock when the packet arrived. Never the client's clock. */
  now: number;
}

export type PickupRejectReason =
  | 'drop_not_found'
  | 'already_taken'
  | 'credit_failed'
  | 'out_of_range'
  | 'on_cooldown'
  | 'actor_dead'
  | 'not_a_drop';

export interface PickupAccepted {
  accepted: true;
  itemId: string;
  quantity: number;
  /** The cooldown end, so the client can grey out its own prompt and match. */
  availableAt: number;
}

export interface PickupRejected {
  accepted: false;
  reason: PickupRejectReason;
  /** Present on `on_cooldown` so the client can say *when*, not just *no*. */
  availableAt?: number;
}

export type PickupResult = PickupAccepted | PickupRejected;

/**
 * Per-drop pickup state.
 *
 * Separate from the world object because a drop's cooldown is server bookkeeping
 * that has no business in a replicated payload: shipping it would tell every
 * client exactly when the item becomes available, and a client with a modified
 * clock could then act on that.
 */
export interface DropPickupState {
  itemId: string;
  quantity: number;
  availableAt: number;
  /** Whoever took it, for diagnostics. Null while it is still on the ground. */
  consumedBy: string | null;
}

export interface ItemPickupStore {
  /** Register a freshly dropped item. */
  registerDrop(worldObjectId: string, itemId: string, quantity: number, now: number, cooldownMs: number): void;
  getDrop(worldObjectId: string): DropPickupState | undefined;
  /** Forget a drop entirely. Called when the world object is removed. */
  forgetDrop(worldObjectId: string): boolean;
  listDrops(): IterableIterator<DropPickupState & { worldObjectId: string }>;
  clear(): void;
}

/**
 * A Map with the drop bookkeeping attached.
 *
 * Mirrors the `WorldObjectMapView` decision: the drop's *identity* lives in the
 * world-object store, and this holds the state the world object has no field
 * for. Two maps, one truth, no duplication of the item itself.
 */
export class InMemoryDropPickupStore implements ItemPickupStore {
  private readonly states = new Map<string, DropPickupState>();

  registerDrop(worldObjectId: string, itemId: string, quantity: number, now: number, cooldownMs: number): void {
    this.states.set(worldObjectId, {
      itemId,
      quantity,
      availableAt: now + cooldownMs,
      consumedBy: null,
    });
  }

  getDrop(worldObjectId: string): DropPickupState | undefined {
    return this.states.get(worldObjectId);
  }

  forgetDrop(worldObjectId: string): boolean {
    return this.states.delete(worldObjectId);
  }

  listDrops(): IterableIterator<DropPickupState & { worldObjectId: string }> {
    const out: Array<DropPickupState & { worldObjectId: string }> = [];
    for (const [worldObjectId, state] of this.states) {
      out.push({ worldObjectId, ...state });
    }
    return out[Symbol.iterator]() as IterableIterator<DropPickupState & { worldObjectId: string }>;
  }

  clear(): void {
    this.states.clear();
  }
}

export interface ResolvePickupOptions {
  store: ItemPickupStore;
  actor: PickupIntentActor;
  request: PickupRequest;
  /**
   * Is this id a drop this server placed?
   *
   * Injected rather than looked up, because the caller knows which world
   * objects are loot (they created them from a roll) and which are props a
   * player placed. Without the check, `item_pickup_intent` aimed at a crate
   * would find no drop and be refused — correct, but for the wrong reason, and
   * a debug message that says "not a drop" is much more useful than "out of
   * range" on a prop 2 m away.
   */
  isDrop: (worldObjectId: string) => boolean;
  /** The drop's current world position, for the range check. */
  getDropPosition: (worldObjectId: string) => Vec3 | null;
  distanceBetween: (a: Vec3, b: Vec3) => number;
  /**
   * Credit the player's inventory. The ONLY way an item reaches a player.
   *
   * Returns false when the credit failed, which the caller must treat as a
   * rejection: the drop is not consumed unless the item actually landed, or a
   * failed credit would delete the loot permanently.
   */
  creditItem: (playerId: string, itemId: string, quantity: number) => boolean;
}

/**
 * Validate and apply one pickup intent.
 *
 * Consumes the drop only after `creditItem` reports success. That ordering is
 * the difference between "you picked it up" and "it vanished", and it is the
 * reason a failed inventory write does not eat the player's loot.
 */
export function resolveItemPickup(options: ResolvePickupOptions): PickupResult {
  const { store, actor, request } = options;

  if (actor.dead) return { accepted: false, reason: 'actor_dead' };
  if (!options.isDrop(request.dropId)) return { accepted: false, reason: 'not_a_drop' };

  const drop = store.getDrop(request.dropId);
  if (!drop) return { accepted: false, reason: 'drop_not_found' };

  if (drop.consumedBy !== null) {
    // Already taken. Distinct from `on_cooldown`: this one will never become
    // available again, and telling a player to "wait" for a corpse that is
    // already looted is worse than useless.
    return { accepted: false, reason: 'already_taken' };
  }

  if (request.now < drop.availableAt) {
    return { accepted: false, reason: 'on_cooldown', availableAt: drop.availableAt };
  }

  const dropPosition = options.getDropPosition(request.dropId);
  if (!dropPosition) return { accepted: false, reason: 'drop_not_found' };

  if (options.distanceBetween(actor.position, dropPosition) > PICKUP_RANGE_METERS) {
    return { accepted: false, reason: 'out_of_range' };
  }

  if (!options.creditItem(actor.id, drop.itemId, drop.quantity)) {
    // The drop stays. A failed credit must not consume the item. Reported as
    // `credit_failed`, not `drop_not_found`: the drop exists, the bag does not
    // have room (or the writer refused) — conflating the two made a full bag
    // read as "someone took it".
    return { accepted: false, reason: 'credit_failed' };
  }

  drop.consumedBy = actor.id;
  return {
    accepted: true,
    itemId: drop.itemId,
    quantity: drop.quantity,
    availableAt: drop.availableAt,
  };
}

/**
 * Build the wire payload for a placed drop.
 *
 * The item and quantity ride in `metadata` rather than in dedicated fields
 * because `WorldObjectState` is shared with editor-authored props, which have
 * no such concept. Putting them in metadata means adding loot does not change
 * the object schema — and the plan's open question 4 (does the grid carry a
 * server key per item?) is answered for drops by exactly this field.
 */
export function buildDropWorldObject(
  dropId: string,
  itemId: string,
  quantity: number,
  position: Vec3,
  availableAt: number,
  metadata?: {
    /** v1 smith/affix fields */
    enhancementLevel?: number;
    isCorrupted?: boolean;
    affixes?: string[];
    sourceTableId?: string;
    /** v2 rolled/marketable identity (server-derived). */
    version?: number;
    instanceId?: string;
    seed?: number;
    colorSeed?: number;
    rarity?: string;
    baseItemId?: string;
    gasAffixes?: Array<{ templateId: string; tier: number | string; rollMultiplier: number }>;
  },
): WorldObjectState {
  const bag: Record<string, unknown> = {
    kind: 'loot_drop',
    itemId,
    quantity,
    // Replicated so the client can grey out its own prompt at the same moment
    // the server will accept. Advisory only — the server decides.
    availableAt,
  };
  // Phase 4/v2: the smith/rolled outcome, spread only when the keys are actually
  // present. `enhancementLevel: 0` and an absent key mean different things to
  // `ServerInventoryWriter` — the first is a distinct +0 instance, the second
  // is a stackable plain item — so the spread has to be conditional rather than
  // `{ enhancementLevel: metadata?.enhancementLevel ?? 0 }`.
  if (metadata?.enhancementLevel !== undefined) bag.enhancementLevel = metadata.enhancementLevel;
  if (metadata?.isCorrupted !== undefined) bag.isCorrupted = metadata.isCorrupted;
  if (metadata?.affixes !== undefined) bag.affixes = [...metadata.affixes];
  if (metadata?.sourceTableId !== undefined) bag.sourceTableId = metadata.sourceTableId;
  if (metadata?.version !== undefined) bag.version = metadata.version;
  if (typeof metadata?.instanceId === 'string' && metadata.instanceId) bag.instanceId = metadata.instanceId;
  if (typeof metadata?.seed === 'number' && Number.isFinite(metadata.seed)) bag.seed = metadata.seed;
  if (typeof metadata?.colorSeed === 'number' && Number.isFinite(metadata.colorSeed)) bag.colorSeed = metadata.colorSeed >>> 0;
  if (typeof metadata?.rarity === 'string' && metadata.rarity) bag.rarity = metadata.rarity;
  if (typeof metadata?.baseItemId === 'string' && metadata.baseItemId) bag.baseItemId = metadata.baseItemId;
  if (Array.isArray(metadata?.gasAffixes) && metadata!.gasAffixes.length > 0) {
    bag.gasAffixes = metadata!.gasAffixes.map((e) => ({
      templateId: e.templateId,
      tier: e.tier,
      rollMultiplier: e.rollMultiplier,
    }));
  }

  return {
    id: dropId,
    entityType: 'pickup',
    position: { ...position },
    rotation: { x: 0, y: 0, z: 0 },
    // The shared chest, not a placeholder box. `buildLootChestRenderData` is
    // the ONE definition this payload and the client's singleplayer chest
    // (`FrontierGroundDropSystem.buildChestDef`) are both built from — see
    // `loot-drop-render.ts` for how the two copies drifted apart. The bounds
    // ride along so `getWorldObjectHalfExtents` never has to default them to 1.
    renderData: buildLootChestRenderData(),
    metadata: bag,
  };
}
