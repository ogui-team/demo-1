/**
 * PickupSystem
 *
 * Purely gameplay logic. Listens for the E key in play mode and picks up the
 * entity that ProximityInteraction currently reports as the nearest interactable.
 *
 * Conditions for a successful pickup
 * ────────────────────────────────────
 *   • PickupSystem is enabled (play mode).
 *   • A proximity target exists (player is within interaction radius).
 *   • The target entity has the 'interactable' component.
 *   • The component has pickupable: true.
 *
 * On pickup
 * ─────────
 *   1. `onPickup` fires WITH A SETTLE CALLBACK, and the entity is still standing.
 *   2. The callback grants the item — which may be a network round-trip.
 *   3. Only when it calls `settle(true)` is the entity destroyed and `itemPicked`
 *      emitted.
 *
 * WHY THE ENTITY IS NOT DESTROYED FIRST
 * ─────────────────────────────────────
 * It used to be, unconditionally, at step 1: `destroyEntity` ran and the grant
 * was a fire-and-forget `.then()` afterwards. Two failures followed from that
 * order, and both cost the player an item.
 *
 *   • If nothing was listening on `onPickup`, the press deleted the world entity
 *      and granted nothing. That was the LIVE behaviour: the only assignment of
 *     `onPickup` sat in `EngineBootstrapper`, which has no call site — the app
 *     boots through `Engine.initCore()`. So pressing E on loot removed it.
 *   • When a listener did exist and the grant failed, the world item was already
 *     gone and could not be given back.
 *
 * The grant is now the gate and the destruction the consequence. An E press on a
 * world item either puts the item in the bag and removes the item from the
 * ground, or leaves both alone and says why.
 *
 * Decoupling
 * ──────────
 * PickupSystem has no dependency on InventorySystem. The Engine wires the
 * onPickup callback to whatever inventory implementation is active, and settles
 * the outcome. This keeps the system open for extension (netcode, animation,
 * sound) without touching PickupSystem.
 *
 * HUD prompt
 * ──────────
 * A small "[E] INTERACT" label appears whenever a proximity target is active.
 * It reads the target's `prompt` or `itemId` for the label text.
 */

import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import type { RoutedInputHandler } from '@engine/1-kernel/core/public-api';
import type { InteractableComponent } from '../components/InteractableComponent';
const isConsoleOpen = () => false;
import { OGUI } from '@engine/2-systems/render/ui/OGUITheme';
import { gameBus } from '@engine/1-kernel/core/public-api';

interface PickupEntityAdapter {
  getComponent(componentName: string): { data: unknown } | undefined;
}

interface EntityManagerAdapter {
  getEntity(entityId: string): PickupEntityAdapter | undefined;
  destroyEntity(entityId: string): void;
}

interface InteractionManagerAdapter {
  getProximityTarget(): { entityId: string; interactable: InteractableComponent } | null;
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface PickupResult {
  entityId:    string;
  interactable: InteractableComponent;
}

/**
 * How a pickup ended, handed to the `onPickup` callback so it can decide when the
 * world item is allowed to disappear.
 *
 * Calling it true destroys the entity and emits `itemPicked`. Calling it false
 * leaves the entity exactly where it was, so the player can try again — which is
 * the only reason to have a false at all, since a pickup that cannot be honoured
 * should not be a pickup.
 *
 * Idempotent per press. A callback that settles twice — once on a timeout and
 * again on the real answer — is a bug, and swallowing it here turns that bug into
 * a no-op instead of a second `destroyEntity` on an id the world has already
 * forgotten.
 */
export type PickupSettle = (ok: boolean) => void;

// ─── PickupSystem ─────────────────────────────────────────────────────────────

/** Interaction sources that may claim the `E` press. */
const INTERACTABLE_SOURCES = new Set(['raycast', 'proximity']);

export class PickupSystem implements RoutedInputHandler {
  private em: EntityManagerAdapter;
  private im: InteractionManagerAdapter;
  private systemContext: SystemContext | null = null;

  private _enabled = false;

  // HUD prompt element
  private _promptEl: HTMLDivElement | null = null;
  private _lastPromptId: string | null = null;

  /**
   * Wire this to an inventory/gameplay callback in Engine.ts.
   *
   * Called on a valid press with the entity STILL STANDING, together with the
   * settle callback that decides its fate. The callback may grant the item
   * asynchronously — a server round-trip is the normal case — and the world is
   * only mutated once it says how it went.
   *
   * Returning without settling leaves the item on the ground. That is deliberate
   * and it is the whole point: the alternative, destroying first and granting
   * afterwards, means any failure along the way deletes loot.
   */
  onPickup: ((result: PickupResult, settle: PickupSettle) => void) | null = null;

  /**
   * Asked BEFORE the world is mutated. Return true to consume the press and do
   * nothing else — the entity stays, no item is granted, no event is emitted.
   *
   * Exists because "the entity disappears and the item is in the bag" is not
   * the only possible meaning for E. A loot container wants to show its contents
   * and wait, and by the time `onPickup` fires the grant has already happened,
   * so there is nothing left to intercept. Anything that needs a decision first
   * claims the press here instead.
   *
   * Opt-in and last-in-the-chain: null (the default, and the state of every
   * existing caller) reproduces the original behaviour exactly.
   */
  onPickupBlocked: ((result: PickupResult) => boolean) | null = null;

  constructor(deps: {
    entityManager:     EntityManagerAdapter;
    interactionManager: InteractionManagerAdapter;
  }) {
    this.em = deps.entityManager;
    this.im = deps.interactionManager;
    this._buildPromptEl();
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    this.em = (ctx.entityManager as EntityManagerAdapter | null) ?? this.em;
    this.im = (ctx.systems.interactionManager as InteractionManagerAdapter | undefined) ?? this.im;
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
      deterministic: true,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: true,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: 'ok',
      active: this._enabled,
      metrics: {
        hasSystemContext: this.systemContext !== null,
        promptVisible: this._promptEl?.style.display === 'block',
        lastPromptId: this._lastPromptId,
        proximityTargetId: this.im.getProximityTarget()?.entityId ?? null,
      },
    };
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  enable(): void  { this._enabled = true; }
  disable(): void {
    this._enabled = false;
    this._hidePrompt();
  }

  /** EngineController drives this each frame to update the HUD prompt. */
  update(_dt: number): void {
    if (!this._enabled) return;
    this._updatePrompt();
  }

  // ── Input ──────────────────────────────────────────────────────────────────

  handleKeyDown(e: KeyboardEvent): boolean {
    if (!this._enabled) return false;
    if (isConsoleOpen?.()) return false;
    if (e.key !== 'e' && e.key !== 'E') return false;

    const target = this.im.getProximityTarget();
    if (!target) return false;

    const entity = this.em.getEntity(target.entityId);
    if (!entity) return false;

    const comp = entity.getComponent('interactable');
    if (!comp) return false;

    const ic = comp.data as InteractableComponent;
    if (!ic.pickupable) return false;

    // ── Perform pickup ──────────────────────────────────────────────────────
    const result: PickupResult = { entityId: target.entityId, interactable: ic };

    // Before anything at all, and before the grant. A handler that answers true
    // owns the press outright, so it must be able to leave the entity standing — a
    // container that has not been emptied yet is still there when the player
    // walks away from it.
    if (this.onPickupBlocked?.(result) === true) {
      return true;
    }

    // Nothing is listening.
    //
    // This used to fall through to an unconditional `destroyEntity`, so an E press
    // on loot deleted the item from the world and granted nothing. It was the
    // live behaviour, not a hypothetical: `onPickup` was only ever assigned in
    // `EngineBootstrapper`, which the app never calls. Leaving the item alone and
    // saying so is the correct outcome for "no inventory is attached".
    if (this.onPickup === null) {
      console.warn(
        '[PickupSystem] E pressed on a pickupable, but no onPickup handler is wired. ' +
          'The item was left on the ground — check that the inventory stack was bootstrapped.',
      );
      return true;
    }

    // The grant is asynchronous, so the entity goes away AFTER it, not before.
    let settled = false;
    const settle: PickupSettle = (ok) => {
      // First settle wins. A timeout that fires while the real answer is still in
      // flight must not be able to then destroy the entity a second time.
      if (settled) return;
      settled = true;

      if (!ok) {
        // The item stays. Re-show the prompt so the player is not left standing in
        // front of loot with no interaction affordance and no explanation.
        this._lastPromptId = null;
        this._updatePrompt();
        return;
      }

      this.em.destroyEntity(result.entityId);

      // Emitted on the confirmed path only. It used to fire unconditionally after
      // the destroy, so a subscriber could not tell a pickup from a deletion.
      if (ic.itemId) {
        gameBus.emit('itemPicked', {
          entityId:   result.entityId,
          itemId:     ic.itemId,
          quantity:   ic.quantity ?? 1,
        });
      }

      // The target is gone, so the prompt has nothing to describe.
      this._hidePrompt();
    };

    this.onPickup(result, settle);

    // Immediately hide prompt while the request is in flight. If the grant fails,
    // `settle(false)` puts it back.
    this._hidePrompt();

    return true;
  }

  // ── HUD prompt ─────────────────────────────────────────────────────────────

  private _updatePrompt(): void {
    const target = this.im.getProximityTarget();

    if (!target) {
      if (this._lastPromptId !== null) this._hidePrompt();
      return;
    }

    if (target.entityId === this._lastPromptId) return; // no change

    // Build label: prefer explicit prompt, then itemId, then generic fallback.
    const label = target.interactable.prompt
      ?? target.interactable.itemId
      ?? 'ITEM';

    this._showPrompt(label);
    this._lastPromptId = target.entityId;
  }

  private _showPrompt(label: string): void {
    if (!this._promptEl) return;
    this._promptEl.textContent = `[ E ]  ${label.toUpperCase()}`;
    this._promptEl.style.display = 'block';
  }

  private _hidePrompt(): void {
    if (this._promptEl) this._promptEl.style.display = 'none';
    this._lastPromptId = null;
  }

  private _buildPromptEl(): void {
    if (this._promptEl) return;
    this._promptEl = document.createElement('div');
    Object.assign(this._promptEl.style, {
      position:      'fixed',
      bottom:        '120px',
      left:          '50%',
      transform:     'translateX(-50%)',
      fontFamily:    OGUI.font,
      fontSize:      '10px',
      letterSpacing: '2px',
      color:         OGUI.textPri,
      background:    OGUI.bgPanel,
      border:        `1px solid ${OGUI.border}`,
      padding:       '4px 14px',
      pointerEvents: 'none',
      userSelect:    'none',
      display:       'none',
      zIndex:        String(OGUI.zHUD + 5),
    });
    document.body.appendChild(this._promptEl);
  }

  destroy(): void {
    this._promptEl?.remove();
    this._promptEl = null;
  }
}
