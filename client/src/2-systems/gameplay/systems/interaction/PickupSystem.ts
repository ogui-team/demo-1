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
 * TWO prompts, because they answer different questions and the second one is the
 * one that was asked for.
 *
 *   • A screen-space DOM bar at the bottom of the viewport: "[ E ]  TAKE
 *     MEDKIT". Cheap, always legible, and it names the ACTION rather than the
 *     object.
 *   • A world-space billboard sprite floating just above the target object:
 *     "[ E ]". This is the affordance that reads as "this specific thing on the
 *     ground is interactable" — the DOM bar cannot say that, because it is in
 *     the same screen position whether the target is a medkit under your feet or
 *     a chest across the room.
 *
 * The world prompt is positioned per frame from the target mesh, not once on
 * show. Ground drops still settle after they spawn (`FrontierGroundDropSystem`
 * arcs them out and lets them land), so a position captured at show time leaves
 * the label hanging in the air where the item used to be.
 */

import * as THREE from 'three';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import type { RoutedInputHandler } from '@engine/1-kernel/core/public-api';
import type { InteractableComponent } from '../components/InteractableComponent';
import { time as engineTime } from '@engine/0-foundation/foundation/EngineGlobals';
const isConsoleOpen = () => false;
import { OGUI } from '@engine/2-systems/render/ui/OGUITheme';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { keyCapForAction, isActionBindingActive } from '@engine/0-foundation/foundation/KeybindingStore';

interface PickupEntityAdapter {
  getComponent(componentName: string): { data: unknown } | undefined;
}

interface EntityManagerAdapter {
  getEntity(entityId: string): PickupEntityAdapter | undefined;
  destroyEntity(entityId: string): void;
}

interface InteractionManagerAdapter {
  /**
   * The current proximity target.
   *
   * `mesh` is optional because this adapter is also satisfied by test doubles and
   * by any future source that resolves a target without one. Absent a mesh there
   * is no object to anchor a world label to, and the world prompt hides — the DOM
   * bar is unaffected and still names the action.
   */
  getProximityTarget(): { entityId: string; interactable: InteractableComponent; mesh?: THREE.Object3D } | null;
}

/** Resolves the live perspective camera, or null while the P-editor is orthographic. */
type CameraResolver = () => THREE.PerspectiveCamera | null;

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

export class PickupSystem implements RoutedInputHandler {
  private em: EntityManagerAdapter;
  private im: InteractionManagerAdapter;
  private systemContext: SystemContext | null = null;
  /**
   * Clock for `availableAt`.
   *
   * The server stamps that number with ITS wall clock. The live bootstrap
   * supplies the network-synchronized clock, so the comparison is server time
   * against server time; tests and offline runs fall back to the engine shim.
   */
  private _now: () => number;

  private _enabled = false;

  // HUD prompt element
  private _promptEl: HTMLDivElement | null = null;
  private _lastPromptId: string | null = null;

  /**
   * Whether the world-anchored prompt billboard is drawn. Off since
   * 2026-12-11 (floating map text removed); the HUD prompt is unaffected.
   */
  private static readonly WORLD_PROMPT_ENABLED = false;

  /**
   * World-space "[ E ]" billboard above the target.
   *
   * Created lazily and only once: a `CanvasTexture` is a real GPU upload, and
   * rebuilding it per target change would churn one per item picked up. The
   * texture is redrawn in place when the LABEL changes — the canvas is reused,
   * only the pixels and the `needsUpdate` flag are rewritten.
   */
  private _worldPromptSprite: THREE.Sprite | null = null;
  private _worldPromptCanvas: HTMLCanvasElement | null = null;
  private _worldPromptTexture: THREE.CanvasTexture | null = null;
  private _worldPromptLabel: string | null = null;
  /** The key cap last drawn, so a rebind repaints the world prompt too. */
  private _worldPromptKey = '';
  /**
   * Whole seconds still to wait, or 0 when ready.
   *
   * Compared rather than the raw millisecond remainder, because the label only
   * needs repainting when the DISPLAYED number changes — and a `CanvasTexture`
   * repaint is a GPU upload. Comparing milliseconds would upload once per frame
   * for two and a half seconds.
   */
  private _worldPromptSeconds = 0;
  private _worldPromptTargetId: string | null = null;
  private _scene: THREE.Scene | null = null;
  private _getCamera: CameraResolver | null = null;

  /**
   * Metres to float ABOVE the target's own bounding-box top.
   *
   * A constant GAP, not a constant height — the box top is read per frame from
   * the target's geometry, so a 0.35 m coin bag and a 1.2 m chest both get the
   * same clearance above their own silhouette. A fixed world Y would instead have
   * to be tuned for the smallest item and would bury the label inside anything
   * taller.
   */
  private static readonly WORLD_PROMPT_CLEARANCE = 0.28;
  /** Sprite height in metres; width follows the canvas aspect ratio. */
  private static readonly WORLD_PROMPT_HEIGHT = 0.34;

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
    /**
     * Scene the world prompt is mounted into. Optional: without it the system
     * still detects, still collects and still shows the DOM bar, it just has
     * nowhere to put the billboard. Passed as a value because the scene is
     * created once by the kernel and never replaced — only the camera is.
     */
    scene?:           THREE.Scene | null;
    /** Resolved per frame; null while the P-editor is orthographic. */
    getCamera?:       CameraResolver;
    /**
     * Clock for the server-stamped pickup cooldown. Defaults to the engine
     * shim; the live bootstrap injects the network-synchronized clock so a
     * server timestamp is never compared against a skewed local one.
     */
    now?:             () => number;
  }) {
    this.em = deps.entityManager;
    this.im = deps.interactionManager;
    this._scene = deps.scene ?? null;
    this._getCamera = deps.getCamera ?? null;
    this._now = deps.now ?? (() => engineTime.now());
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
        // The two prompt channels are separate objects with separate lifetimes,
        // so "the DOM bar is up but the world label is not" is a real state and
        // not something to infer from the bar alone.
        worldPromptVisible: this._worldPromptSprite?.visible ?? false,
        worldPromptLabel: this._worldPromptLabel,
        // Server cool-down is a per-frame answer, so it is reported rather than
        // inferred. "The prompt is up" stopped meaning "E will work" the moment
        // drops gained an unlock time, and without this a stuck countdown and a
        // ready drop look identical from outside.
        cooldownRemainingMs: (() => {
          const target = this.im.getProximityTarget();
          return target ? this.cooldownRemainingMs(target.interactable) : 0;
        })(),
      },
    };
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  enable(): void  { this._enabled = true; }
  disable(): void {
    this._enabled = false;
    this._hidePrompt();
    // Taken off the scene, not merely hidden. `disable()` runs on every exit from
    // play, and a label left parented to the scene renders in the editor view of
    // the same world with no system driving it.
    if (this._worldPromptSprite) this._worldPromptSprite.visible = false;
    this._worldPromptTargetId = null;
  }

  /** EngineController drives this each frame to update the HUD prompt. */
  update(_dt: number): void {
    if (!this._enabled) return;
    this._updatePrompt();
    // Positioned EVERY frame, unlike the DOM text above.
    //
    // `_updatePrompt` early-outs when the target entity is unchanged, which is
    // correct for the label and wrong for the transform: a drop that is still
    // settling moves under a frozen label, so the "[ E ]" ends up hovering where
    // the item was when the player walked into range rather than where it is.
    this._syncWorldPrompt();
  }

  // ── Input ──────────────────────────────────────────────────────────────────

  handleKeyDown(e: KeyboardEvent): boolean {
    if (!this._enabled) return false;
    // Edge-triggered: a held key auto-repeats keydown, and the routed chain does
    // NOT filter `event.repeat` (only the global P/M handlers do). Without this,
    // holding E re-toggles a door every cooldown — the "loop with a break".
    if (e.repeat) return false;
    if (isConsoleOpen?.()) return false;
    // The key comes from the binding store, so a player who rebinds "pick up"
    // from E to anything else still picks things up — and the on-screen
    // prompt can be told which key to draw.
    if (!isActionBindingActive(e, 'interact')) return false;

    const target = this.im.getProximityTarget();
    if (!target) return false;

    const entity = this.em.getEntity(target.entityId);
    if (!entity) return false;

    const comp = entity.getComponent('interactable');
    if (!comp) return false;

    const ic = comp.data as InteractableComponent;
    const result: PickupResult = { entityId: target.entityId, interactable: ic };

    // Non-pickup interactables (doors, NPCs, buttons, tech-demo props): dispatch
    // custom interaction hooks/state toggles before the pickup-only flow. This keeps
    // E working for `interactionType: 'door'` / `pickupable: false` entities without
    // hijacking pickup cooldown/settlement semantics.
    if (!ic.pickupable) {
      try {
        if (typeof ic.onInteract === 'function') {
          const consumed = ic.onInteract({ entityId: target.entityId, interactable: ic });
          if (consumed !== false) {
            this._lastPromptId = null;
            this._updatePrompt();
            this._syncWorldPrompt();
            return true;
          }
        }
      } catch (err) {
        console.warn('[PickupSystem] Interactable onInteract failed', err);
        return true;
      }

      if (ic.door) {
        const doorState = (ic.state && typeof ic.state === 'object') ? ic.state : (ic.state = {});
        const isLocked = ic.door.locked === true || (doorState as Record<string, unknown>).locked === true;
        const currentlyOpen = ic.door.open === true || (doorState as Record<string, unknown>).open === true;
        if (isLocked && !currentlyOpen) {
          ic.prompt = ic.door.lockedPrompt ?? ic.prompt ?? 'Locked';
          this._lastPromptId = null;
          this._updatePrompt();
          this._syncWorldPrompt();
          return true;
        }
        // Per-door cooldown: the DOOR is cooling down, not the player. The
        // timestamp lives on THIS door's own state, so a player can open many
        // different doors in quick succession — each door gates only itself.
        const cooldownMs = Number(ic.door.cooldownMs ?? 0);
        if (cooldownMs > 0) {
          const lastToggleAt = Number((doorState as Record<string, unknown>).lastToggleAt ?? 0);
          const now = this._now();
          if (Number.isFinite(lastToggleAt) && lastToggleAt > 0 && now - lastToggleAt < cooldownMs) {
            this._lastPromptId = null;
            this._updatePrompt();
            this._syncWorldPrompt();
            return true;
          }
        }
        const nextOpen = !currentlyOpen;
        ic.door.open = nextOpen;
        (doorState as Record<string, unknown>).open = nextOpen;
        (doorState as Record<string, unknown>).lastToggleAt = this._now();
        ic.prompt = nextOpen
          ? (ic.door.promptOpen ?? ic.prompt ?? 'Close')
          : (ic.door.promptClosed ?? ic.prompt ?? 'Open');
        gameBus.emit('stateMutation', {
          source: 'pickupSystem',
          path: 'interaction.door.toggle',
          changedCount: 1,
        });
        this._lastPromptId = null;
        this._updatePrompt();
        this._syncWorldPrompt();
        return true;
      }

      if (ic.action) {
        gameBus.emit('stateMutation', {
          source: 'pickupSystem',
          path: `interaction.action.${ic.action}`,
          changedCount: 1,
        });
        this._lastPromptId = null;
        this._updatePrompt();
        this._syncWorldPrompt();
        return true;
      }

      // Non-pickupable with no custom handler/action: do not consume, so other
      // systems can decide (matches legacy behavior for inert non-pickupables).
      return false;
    }

    // ── Server cool-down gate (pickupable only) ──────────────────────────────
    //
    // Checked HERE, at press time, and not when the drop spawned — see the
    // `availableAt` docblock on `InteractableComponent`. A spawn-time boolean
    // would be a snapshot taken while the cool-down was still running and
    // therefore permanently false, which is the same defect as reading a stale
    // store: the field would look like current state and be wrong from the frame
    // it was written.
    //
    // The server stamps `availableAt = now + PICKUP_COOLDOWN_MS` (2500 ms) on
    // every drop it places. Until this gate existed the client ignored it, offered
    // the prompt immediately, sent the intent, and the server refused with
    // `on_cooldown` → "Not ready yet." So the failure mode was a prompt the game
    // showed and then refused to honour — a UI promising something it would not
    // deliver. The value is replicated and was simply never read.
    //
    // ADVISORY, not authoritative: the server still re-checks, and this race is
    // handled by `InventoryPickupService`'s `on_cooldown` → "Not ready yet.".
    // Suppressing the doomed request buys the player an immediate, honest answer
    // instead of a round trip that is already known to fail.
    const remaining = this.cooldownRemainingMs(ic);
    if (remaining > 0) {
      this._showCooldownPrompt(this._promptLabelFor(ic), remaining);
      // Returned as HANDLED rather than ignored. An unhandled press falls through
      // the router to the toolbar and then to combat, so a player mashing E during
      // a cool-down would fire their weapon at the item they are trying to pick up.
      // The press is consumed and explained, exactly as a successful press is.
      return true;
    }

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
          ...(ic.metadata && typeof ic.metadata === 'object' ? { metadata: ic.metadata as Record<string, unknown> } : {}),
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

  /**
   * Milliseconds until this drop may be collected, or 0 if it may be now.
   *
   * Answers the question against the CURRENT clock on every call. That is the
   * whole reason `availableAt` is a timestamp rather than the `pickupable: false`
   * it would have been cheaper to write: this is a per-frame question, and a
   * snapshot of it cannot be refreshed.
   *
   * Clock comes from the injected `now` provider. The live bootstrap supplies
   * the network-synchronized clock, because `availableAt` is stamped with the
   * SERVER's wall clock: subtracting the client's clock rejects a valid cooldown
   * whenever the two machines disagree. Tests and offline runs default to the
   * engine shim, so a deterministic replay still drives the same path.
   *
   * The result is clamped at 0 rather than allowed to go negative, so a caller can
   * compare it with `> 0` without also having to reason about sign.
   */
  cooldownRemainingMs(interactable: InteractableComponent): number {
    const availableAt = interactable.availableAt;
    // `typeof … === 'number'` rather than a truthiness test: `0` is a legal
    // timestamp and means "immediately", and `NaN` must not slip through a `??`.
    if (typeof availableAt !== 'number' || !Number.isFinite(availableAt)) return 0;
    return Math.max(0, availableAt - this._now());
  }

  private _updatePrompt(): void {
    const target = this.im.getProximityTarget();

    if (!target) {
      if (this._lastPromptId !== null) this._hidePrompt();
      return;
    }

    // Re-evaluated on EVERY frame, and that is the fix rather than an optimisation.
    //
    // This used to early-out on `target.entityId === this._lastPromptId`, which is
    // correct for the label — the entity does not change — and wrong for
    // availability: the drop's cool-down counts down while the player stands over
    // it, so the prompt that said "Not ready yet. 2s" never became "press E"
    // without the player stepping away and back. A cached "no change" is a cached
    // ANSWER, and the answer was time-dependent.
    const label = this._promptLabelFor(target.interactable);
    const remaining = this.cooldownRemainingMs(target.interactable);
    if (remaining > 0) {
      this._showCooldownPrompt(label, remaining);
    } else {
      this._showPrompt(label);
    }
    this._lastPromptId = target.entityId;
  }

  private _showPrompt(label: string): void {
    if (!this._promptEl) return;
    // Clear the cool-down styling only when this call is UN-marking an element that
    // was marked. The condition reads the state being left behind, not the state
    // being entered — so `!== '1'` here would clear the styling on the frame the
    // cool-down STARTED and leave it stuck on once it ended, making a ready drop
    // look unready. That is the original bug's shape pointed the other way: the UI
    // asserting something untrue about an object the player is looking at.
    if (this._promptEl.dataset.cooling === '1') {
      delete this._promptEl.dataset.cooling;
      this._promptEl.style.color = '';
    }
    this._promptEl.textContent = `[ ${this._promptKeyCap()} ]  ${label.toUpperCase()}`;
    this._promptEl.style.display = 'block';
  }

  /**
   * The key cap the prompts draw, read from the binding store every time.
   *
   * The prompts used to be born with a hardcoded "E" — and the moment the
   * player rebinds "pick up", a prompt that says E while the key is F is a
   * prompt that lies. Reading the live binding here is what keeps the
   * affordance true; the rendering rule itself lives in the store's
   * `keyCapForAction`, so this prompt, the world billboard and the loot panel
   * cannot drift into showing three different caps for one key.
   */
  private _promptKeyCap(): string {
    return keyCapForAction('interact');
  }

  /**
   * The "still settling" variant.
   *
   * Shows the label rather than hiding the prompt, because the item IS there and
   * the player needs to know they are in range of something real. It only stops
   * PROMISING a key press it will not honour.
   *
   * Whole seconds, rounded UP. `Math.ceil` rather than `Math.round` or `Math.floor`
   * because rounding down displays "0s" while the cool-down is still running — a
   * countdown stuck on zero is worse than one that runs to one and stops.
   */
  private _showCooldownPrompt(label: string, remainingMs: number): void {
    if (!this._promptEl) return;
    const seconds = Math.max(1, Math.ceil(remainingMs / 1000));
    this._promptEl.dataset.cooling = '1';
    this._promptEl.style.color = 'rgba(180, 170, 150, 0.75)';
    this._promptEl.textContent = `${label.toUpperCase()} — READY IN ${seconds}s`;
    this._promptEl.style.display = 'block';
  }

  private _hidePrompt(): void {
    if (this._promptEl) this._promptEl.style.display = 'none';
    this._lastPromptId = null;
  }

  // ── World-space prompt ──────────────────────────────────────────────────────

  /**
   * Put the billboard above the current target, or take it off the scene.
   *
   * Position comes from the target's own world bounding box rather than its
   * entity position: a dropped chest's pivot is at its base, so anchoring to it
   * puts the label inside the crate.
   */
  private _syncWorldPrompt(): void {
    // Floating world prompts removed 2026-12-11 at the user's direction
    // ("remove all the floating text in the map"): the screen-space HUD
    // prompt below the crosshair still shows the key, item and cooldown —
    // only the world-anchored billboard is gone, so no sprite is created.
    if (!PickupSystem.WORLD_PROMPT_ENABLED) {
      if (this._worldPromptSprite) this._worldPromptSprite.visible = false;
      this._worldPromptTargetId = null;
      return;
    }
    const target = this.im.getProximityTarget();

    if (!target) {
      if (this._worldPromptSprite) this._worldPromptSprite.visible = false;
      this._worldPromptTargetId = null;
      return;
    }

    // No camera means the P-editor is orthographic and nothing is being rendered
    // through a perspective frustum. Hiding is correct; leaving it visible would
    // draw the label into the editor view.
    const camera = this._getCamera?.() ?? null;
    if (!camera || !this._scene) {
      if (this._worldPromptSprite) this._worldPromptSprite.visible = false;
      this._worldPromptTargetId = null;
      return;
    }

    const sprite = this._ensureWorldPrompt();
    if (!sprite) return;

    const label = this._promptLabelFor(target.interactable);
    const remaining = this.cooldownRemainingMs(target.interactable);
    // Repaint on a REAL change of state, not merely a new target: the world label
    // has to cross from "ready" to "2s" to "1s" to ready while the player stands
    // over one drop. Comparing the seconds rather than the raw remainder keeps
    // this to one repaint per visible tick instead of one per frame.
    const seconds = remaining > 0 ? Math.max(1, Math.ceil(remaining / 1000)) : 0;
    const keyCap = this._promptKeyCap();
    if (
      label !== this._worldPromptLabel
      || seconds !== this._worldPromptSeconds
      || keyCap !== this._worldPromptKey
      || this._worldPromptTargetId !== target.entityId
    ) {
      this._drawWorldPromptCanvas(label, seconds > 0 ? `${seconds}s` : '', keyCap);
      this._worldPromptLabel = label;
      this._worldPromptSeconds = seconds;
      this._worldPromptKey = keyCap;
    }
    this._worldPromptTargetId = target.entityId;

    // Recomputed every frame rather than on show: the box is in world space, so
    // a settling drop genuinely moves it.
    const mesh = target.mesh ?? null;
    if (!mesh) {
      sprite.visible = false;
      return;
    }

    const box = new THREE.Box3().setFromObject(mesh);
    if (box.isEmpty()) {
      sprite.visible = false;
      return;
    }

    sprite.position.set(
      (box.min.x + box.max.x) / 2,
      box.max.y + PickupSystem.WORLD_PROMPT_CLEARANCE,
      (box.min.z + box.max.z) / 2,
    );
    sprite.visible = true;
  }

  private _promptLabelFor(interactable: InteractableComponent): string {
    const explicit = interactable.prompt ?? interactable.itemId;
    return (explicit ?? 'ITEM').toUpperCase();
  }

  /**
   * Build the sprite on first use.
   *
   * Returns null — rather than a broken sprite — when there is no DOM to make a
   * canvas with, so a headless run degrades to the DOM bar instead of throwing
   * during a frame.
   */
  private _ensureWorldPrompt(): THREE.Sprite | null {
    if (this._worldPromptSprite) return this._worldPromptSprite;
    if (!this._scene) return null;
    if (typeof document === 'undefined') return null;

    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    this._worldPromptCanvas = canvas;

    const texture = new THREE.CanvasTexture(canvas);
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearFilter;
    this._worldPromptTexture = texture;

    const material = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      // Always drawn on top, never written into the depth buffer.
      //
      // A label ~30 cm above a dropped item is very often occluded from the
      // player's own eye line — behind a crate, under a table, round the far side
      // of a chest — and a prompt you cannot see is the same as no prompt. It
      // costs nothing to be wrong in the other direction: at this size, over at
      // most one object, a label that shows through a wall is less confusing than
      // one that hides behind it. `depthWrite: false` keeps it from occluding
      // whatever is genuinely in front of it.
      depthTest: false,
    });

    const sprite = new THREE.Sprite(material);
    sprite.renderOrder = 999;
    // The camera-facing billboard is what makes a Sprite a Sprite; setting it
    // explicitly documents that the rotation is never ours to write.
    sprite.center.set(0.5, 0);
    sprite.scale.set(
      PickupSystem.WORLD_PROMPT_HEIGHT * 4,
      PickupSystem.WORLD_PROMPT_HEIGHT,
      1,
    );
    sprite.visible = false;

    this._scene.add(sprite);
    this._worldPromptSprite = sprite;
    return sprite;
  }

  /**
   * Repaint the shared canvas.
   *
   * The canvas is reused rather than replaced, so `_worldPromptCanvas` and the
   * texture stay bound to the same upload target for the system's lifetime. Only
   * `needsUpdate` is set, which is what schedules the re-upload.
   *
   * `cooldown` is the seconds remaining, or '' when the drop is ready. The key cap
   * is then drawn WITHOUT its `[ E ]` bracket, because promising a key that will
   * be refused is the exact defect the cool-down gate exists to remove.
   */
  private _drawWorldPromptCanvas(label: string, cooldown: string, keyCap: string): void {
    const canvas = this._worldPromptCanvas;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const w = canvas.width;
    const h = canvas.height;
    const pad = 6;
    const cooling = cooldown.length > 0;

    ctx.fillStyle = 'rgba(12, 12, 12, 0.82)';
    ctx.fillRect(pad, 8, w - pad * 2, h - 20);
    ctx.strokeStyle = cooling ? 'rgba(150, 145, 130, 0.7)' : 'rgba(212, 168, 80, 0.92)';
    ctx.lineWidth = 3;
    ctx.strokeRect(pad, 8, w - pad * 2, h - 20);

    // The key cap is drawn, not typed, so "[ E ]" reads as a key the player can
    // press rather than as punctuation in a sentence. While cooling down the cap
    // is greyed and shows the countdown instead of the letter. The letter is the
    // live binding, so a rebound key reads correctly here too — and a wide label
    // ("Space", "Tab") shrinks to fit the cap rather than spilling out of it.
    const capW = 46;
    const capH = 34;
    const capX = w / 2 - capW / 2;
    const capY = h / 2 - capH / 2 - 2;
    ctx.fillStyle = cooling ? 'rgba(150, 145, 130, 0.16)' : 'rgba(212, 168, 80, 0.20)';
    ctx.fillRect(capX, capY, capW, capH);
    ctx.strokeStyle = cooling ? 'rgba(170, 165, 150, 0.6)' : 'rgba(232, 200, 120, 0.95)';
    ctx.lineWidth = 2;
    ctx.strokeRect(capX, capY, capW, capH);
    ctx.fillStyle = cooling ? 'rgba(190, 185, 170, 0.8)' : '#f0dcb0';
    const capText = cooling ? cooldown : keyCap;
    let capFontSize = cooling ? 16 : 22;
    ctx.font = `bold ${capFontSize}px Consolas, Monaco, monospace`;
    // One shrink pass: measure, and if the label does not fit inside the cap
    // with a margin, drop the size until it does (floor 9px, still legible at
    // the sprite's world scale).
    while (capFontSize > 9 && ctx.measureText(capText).width > capW - 8) {
      capFontSize -= 1;
      ctx.font = `bold ${capFontSize}px Consolas, Monaco, monospace`;
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(capText, capX + capW / 2, capY + capH / 2 + 1);

    // The label sits under the key cap, and only when there is something to say.
    // An item with no `prompt` and no `itemId` shows the key alone rather than
    // the word "UNDEFINED", which is what `?? 'ITEM'` used to imply here.
    if (label) {
      ctx.fillStyle = cooling ? 'rgba(170, 165, 150, 0.75)' : 'rgba(200, 200, 200, 0.92)';
      ctx.font = '13px Consolas, Monaco, monospace';
      ctx.fillText(label.slice(0, 26), w / 2, h - 12);
    }

    if (this._worldPromptTexture) this._worldPromptTexture.needsUpdate = true;
  }

  /** Remove the sprite from the scene and release its GPU resources. */
  private _disposeWorldPrompt(): void {
    if (this._worldPromptSprite) {
      this._worldPromptSprite.removeFromParent();
      (this._worldPromptSprite.material as THREE.Material).dispose();
      this._worldPromptSprite = null;
    }
    if (this._worldPromptTexture) this._worldPromptTexture.dispose();
    this._worldPromptTexture = null;
    this._worldPromptCanvas = null;
    this._worldPromptLabel = null;
    // Reset with its siblings. Left behind, a recycled PickupSystem would treat the
    // previous target's countdown as this one's and skip the first repaint.
    this._worldPromptSeconds = 0;
    this._worldPromptTargetId = null;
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
    this._disposeWorldPrompt();
    this._scene = null;
    this._getCamera = null;
  }
}
