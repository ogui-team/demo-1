/**
 * InventoryPickupService
 *
 * Turns "the player pressed E on this" into "the player has this item", and is
 * the only place that decides WHICH inventory a pickup lands in.
 *
 * WHY THIS IS NOT A LINE IN THE WIRING
 * ====================================
 * Because there is more than one answer, and picking the wrong one destroys loot.
 *
 * The live client boots through `Engine.initCore()`, which never reaches
 * `EngineBootstrapper`. The single `onPickup` assignment in the repo therefore
 * never ran, and `PickupSystem` destroyed the world entity and called a handler
 * that did not exist: E on a ground item deleted it and granted nothing. The bug
 * was not that the wiring was wrong, it was that there was no wiring and the
 * system had no way to say so.
 *
 * Given wiring, the next question is where the item goes, and the honest answer
 * depends on whether the server knows the drop:
 *
 *   • SERVER-REGISTERED DROP → `item_pickup_intent` over the WebSocket. The server
 *     range-checks, applies the per-drop cooldown and credits the inventory itself,
 *     consuming the drop only after the credit landed. This is the real path and it
 *     is already implemented and server-tested (`server/src/gameplay/ItemPickupCommands.ts`).
 *     The client half existed too — `sendItemPickupIntent`, plus demultiplexing for
 *     both answers — and had no call site.
 *
 *   • LOCALLY SPAWNED DROP → the grid's local grant. Frontier coin bags and chests
 *     are spawned by `FrontierGroundDropSystem` with no server drop id, so the
 *     intent has nothing to address and would be refused. This grant is NOT
 *     persisted; it behaves exactly like a Frontier chest, which already credits
 *     the same way. See the honesty note on `_grantLocally`.
 *
 * WHY `giveItem` IS NOT USED
 * ==========================
 * `InventoryGridManager.giveItem` POSTs `/inventory/give`, and that route is
 * gated by `requireAdminApi` — which answers 404 when `ADMIN_API_TOKEN` is unset,
 * and 401 when it is set and the client sends no token (it sends no `Authorization`
 * header at all). So the grant always fails, always reverts the optimistic insert,
 * and returns false. Against the old destroy-first order that was an item delete;
 * against the settle contract it is merely "nothing happens", which is why this
 * file exists rather than a one-line change to `onPickup`.
 *
 * Every path settles EXACTLY ONCE. `settle` is idempotent, but a service that
 * settles twice has still shipped a double-destroy bug into a caller that happens
 * to tolerate it.
 */

import { gameBus } from '@engine/1-kernel/core/public-api';
import type { PickupResult, PickupSettle } from '../interaction/PickupSystem';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

/** What a pickup grant can report back. */
export type PickupOutcome = 'granted' | 'refused' | 'no-handler';

/**
 * The minimum inventory surface this service needs.
 *
 * Structural rather than a concrete `InventoryGridManager` so the grant policy is
 * testable without the manager's HTTP machinery, and so a future inventory
 * implementation can be substituted without touching this file.
 */
export interface PickupGrantPort {
  /**
   * Credits the item locally. Returns the quantity that did NOT fit.
   *
   * DELIBERATELY THE MANAGER'S CONVENTION, NOT THE OBVIOUS ONE.
   *
   * `InventoryGridManager.addItemLocal` returns the REMAINDER — the amount it
   * could not place — so zero means the whole grant landed and a positive number
   * means the bag ran out. Reading that as "amount taken" inverts the single most
   * important branch in this file: a successful pickup reports as a full bag and a
   * full bag reports as a successful pickup, so the player either never collects
   * anything or watches a full grid swallow loot.
   *
   * Mirrored rather than renamed because the alternative is a second, opposite
   * convention for the same method on the same object — and the one that looks
   * intuitive is the one that would be wrong.
   */
  addItemLocal(itemId: string, quantity: number): number;
}

/**
 * The server-authoritative path, or null when it cannot answer.
 *
 * Injected rather than reached through the engine facade so this service has no
 * import cycle and no hidden dependency on bootstrap order.
 */
export interface PickupIntentPort {
  /** The world-object id of the drop, or null when it has none. */
  dropIdFor(result: PickupResult): string | null;
  /** Ask the server to decide. Must not resolve until the server answered. */
  requestPickup(dropId: string): Promise<PickupIntentAnswer>;
}

export type PickupIntentAnswer =
  | { accepted: true }
  | { accepted: false; reason: string };

/**
 * Told about the outcome so it can tell the PLAYER.
 *
 * Every failure in the chain above is silent by default: the server refuses with
 * a reason code, the grant returns zero, the intent times out. None of those
 * reaches the player on its own. This port is the one place that decides the
 * player finds out.
 */
export interface PickupFeedbackPort {
  granted(itemId: string, quantity: number): void;
  refused(reason: string): void;
}

/** How long a server pickup intent may stay unanswered before it is a refusal. */
const DEFAULT_INTENT_TIMEOUT_MS = 4000;

export class InventoryPickupService {
  private readonly _inventory: PickupGrantPort;
  private _intent: PickupIntentPort | null;
  private readonly _feedback: PickupFeedbackPort;
  private readonly _timeoutMs: number;

  /**
   * In-flight grants, so a second press on the same entity cannot double-credit
   * while the first is still waiting for the server.
   *
   * Keyed by entity, not by item: two identical items on the ground are two
   * pickups.
   */
  private readonly _inFlight = new Set<string>();

  constructor(options: {
    inventory: PickupGrantPort;
    intent?: PickupIntentPort | null;
    feedback: PickupFeedbackPort;
    intentTimeoutMs?: number;
  }) {
    this._inventory = options.inventory;
    this._intent = options.intent ?? null;
    this._feedback = options.feedback;
    this._timeoutMs = options.intentTimeoutMs ?? DEFAULT_INTENT_TIMEOUT_MS;
  }

  /**
   * Attaches the server path once it exists.
   *
   * A SETTER rather than a constructor argument because of bootstrap order: the
   * inventory stack is built before the multiplayer client and the world-object
   * authority service are known, and both are needed to answer "is this entity a
   * server drop, and what is its server id". Passing null at construction and
   * filling it in here keeps the inventory owning its own policy without forcing
   * the runtime to exist before the inventory does.
   */
  setIntent(intent: PickupIntentPort | null): void {
    this._intent = intent;
  }

  /** True when pickups go through the server. Read by the tests and diagnostics. */
  hasIntent(): boolean {
    return this._intent !== null;
  }

  /**
   * The `PickupSystem.onPickup` handler.
   *
   * `settle` is called on every path, including the unhappy ones. A handler that
   * could simply not answer would put the burden of "did it work?" back on the
   * player, standing in front of an item that may or may not have been taken.
   */
  handlePickup = (result: PickupResult, settle: PickupSettle): void => {
    const itemId = result.interactable.itemId;
    if (typeof itemId !== 'string' || itemId.length === 0) {
      // A pickupable with no item id cannot be granted by anything. Say so once
      // rather than standing there looking functional.
      this._feedback.refused('That item has nothing to collect.');
      settle(false);
      return;
    }

    if (this._inFlight.has(result.entityId)) return;
    this._inFlight.add(result.entityId);

    const quantity = Math.max(1, Math.trunc(result.interactable.quantity ?? 1));
    const dropId = this._intent?.dropIdFor(result) ?? null;

    const finish = (outcome: PickupOutcome, refusal: string): void => {
      this._inFlight.delete(result.entityId);
      if (outcome === 'granted') this._feedback.granted(itemId, quantity);
      else this._feedback.refused(refusal);
      settle(outcome === 'granted');
    };

    if (dropId !== null && this._intent !== null) {
      this._requestFromServer(dropId, quantity, finish);
      return;
    }

    this._grantLocally(itemId, quantity, finish);
  };

  /**
   * Asks the server, and treats silence as a refusal.
   *
   * The timeout is not defensive padding. A dropped WebSocket, a server that
   * never answers, or an intent aimed at a drop the server has since forgotten
   * all end the same way — and in every one of those cases the server has NOT
   * consumed the drop, so settling `false` is the only answer that keeps the
   * client's world in agreement with the server's.
   */
  private _requestFromServer(
    dropId: string,
    quantity: number,
    finish: (outcome: PickupOutcome, refusal: string) => void,
  ): void {
    const intent = this._intent;
    if (intent === null) {
      finish('refused', 'Pickup unavailable.');
      return;
    }

    let settled = false;
    const once = (outcome: PickupOutcome, refusal: string): void => {
      if (settled) return;
      settled = true;
      finish(outcome, refusal);
    };

    const timer = setTimeout(() => {
      once('refused', 'The server did not answer. The item is still there.');
    }, this._timeoutMs);

    intent.requestPickup(dropId).then(
      (answer) => {
        clearTimeout(timer);
        if (answer.accepted) {
          once('granted', '');
          return;
        }
        once('refused', refusalForReason(answer.reason));
      },
      (error: unknown) => {
        clearTimeout(timer);
        getEngineLogger().warn('InventoryPickupService', 'Pickup intent failed', error);
        once('refused', 'Pickup failed. The item is still there.');
      },
    );
  }

  /**
   * Grants without the server, for drops it does not know about.
   *
   * HONESTY NOTE, because this is the part that would otherwise be a lie: the
   * credit is LOCAL. It survives for the session and it is in the grid, but it is
   * not written to the server's inventory file, so a reconnect loses it. That is
   * the same behaviour Frontier chests already have
   * (`AureliaFrontierRuntimeDirector` credits them through `addItemLocal`), and
   * it is the honest ceiling for a drop the server has no record of.
   *
   * The alternative — refusing — would leave the player unable to pick up anything
   * in the Frontier at all, which is strictly worse and looks like a broken game.
   */
  private _grantLocally(
    itemId: string,
    quantity: number,
    finish: (outcome: PickupOutcome, refusal: string) => void,
  ): void {
    let remaining: number;
    try {
      // REMAINDER, not taken. See `PickupGrantPort.addItemLocal` for why that
      // distinction is the whole ballgame.
      remaining = this._inventory.addItemLocal(itemId, quantity);
    } catch (error) {
      getEngineLogger().warn('InventoryPickupService', 'Local grant threw', error);
      finish('refused', 'Could not collect that.');
      return;
    }

    const taken = Math.max(0, quantity - remaining);

    if (taken <= 0) {
      // A full grid, or an item the catalogue has never heard of (which is also a
      // remainder of the full quantity). The item stays on the ground, and that is
      // the correct outcome: it is still there after the player makes room.
      finish('refused', 'No room in the inventory.');
      return;
    }
    if (taken < quantity) {
      // Partial stacks exist, so this is reachable: some of it went in, the rest
      // is still on the ground. Reporting it as a refusal would be a lie, and
      // settling false would leave a stack the player already owns on the ground.
      finish('granted', '');
      getEngineLogger().warn('InventoryPickupService', `Partial pickup: took ${taken} of ${quantity} for ${itemId}`, );
      return;
    }
    finish('granted', '');
  }

  /**
   * Releases the busy marks. Called when the play session ends.
   *
   * Without it, a pickup that was in flight when the player left the session
   * leaves its entity id in `_inFlight` forever, and if the world ever reuses that
   * id the item becomes permanently unpickable.
   */
  dispose(): void {
    this._inFlight.clear();
  }
}

/**
 * Turns a server reject reason into something a player can act on.
 *
 * The server's codes are precise and none of them is a sentence: `out_of_range`
 * means you walked away, `on_cooldown` means wait, `drop_not_found` means someone
 * beat you to it. Passing the code through raw would put `out_of_range` in front
 * of a player, which is the same as saying nothing.
 */
export function refusalForReason(reason: string): string {
  switch (reason) {
    case 'out_of_range':
      return 'Too far away.';
    case 'on_cooldown':
      return 'Not ready yet.';
    case 'actor_dead':
      return 'Not while you are down.';
    case 'not_a_drop':
      return 'That cannot be collected.';
    case 'drop_not_found':
      return 'Someone already took it.';
    case 'already_taken':
      return 'Already taken.';
    case 'credit_failed':
      return 'Your bag is full.';
    default:
      return 'Pickup refused.';
  }
}

/**
 * A feedback port backed by the HUD notification system.
 *
 * `gameBus` rather than an injected notifier because `HUDSystem` lives behind the
 * engine facade and this service is constructed from the inventory stack, which
 * runs before the HUD is guaranteed to exist. The event is emitted only when
 * something is listening, so a session with no HUD costs nothing.
 */
export function hudPickupFeedback(): PickupFeedbackPort {
  return {
    granted(itemId, quantity) {
      gameBus.emit('itemPickedFeedback', { itemId, quantity, ok: true });
    },
    refused(reason) {
      gameBus.emit('itemPickedFeedback', { itemId: '', quantity: 0, ok: false, reason });
    },
  };
}