/**
 * PhysGunSystem
 *
 * Garry's Mod-style physics gun for play mode.
 * Press Shift+G (the `physgun` binding) to toggle physgun mode.
 * Left-click: grab the object the crosshair is aimed at.
 * Left-click again (or R): release/drop.
 * Mouse wheel: adjust hold distance.
 *
 * Works entirely in play mode without touching the editor systems.
 * Ticked every frame by `RuntimeAuxiliaryAssembly` (named `physgunSystem`
 * entry, registered immediately BEFORE `interactionManager` — see the
 * ordering requirement below). This tick was missing until 2026-12-11:
 * the system was constructed and bound but never updated, so the held
 * object never followed the camera and the grab list froze at activation.
 *
 * Highlight delegation
 * ────────────────────
 * Visual highlighting is fully delegated to InteractionManager via
 * setOverride / clearOverride. PhysGunSystem has NO THREE.LineSegments mesh;
 * it only tells InteractionManager what its current target is and at what
 * priority so that HighlightSystem can render the correct colour.
 *
 * Ordering requirement
 * ────────────────────
 * PhysGunSystem.update() must run BEFORE InteractionManager.update() each
 * frame (ensured by registration order in RuntimeAuxiliaryAssembly).
 */

import * as THREE from 'three';
import type { RoutedInputHandler } from '@engine/1-kernel/core/public-api';
import { gameBus, getContext, onContextChange } from '@engine/1-kernel/core/public-api';
import { isActionBindingActive } from '@engine/0-foundation/foundation/KeybindingStore';
import { INTERACTION_PRIORITY } from './InteractionContracts';
import { OGUI } from '@engine/2-systems/render/ui/OGUITheme';
import {
  WORLD_OBJECT_CLIENT_GRAB_REACH_METERS,
  WORLD_OBJECT_HOLD_RANGE_METERS,
} from '@shared/contracts';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';

interface PhysGunEntity {
  id: string;
  type: string;
  getPosition(): { x: number; y: number; z: number };
  setPosition(position: { x: number; y: number; z: number }): void;
  hasComponent?(name: string): boolean;
}

interface PhysGunEntityManagerAdapter {
  getEntity(id: string): PhysGunEntity | null | undefined;
  getEntities(): PhysGunEntity[];
}

interface PhysGunEntityRendererAdapter {
  getMeshForEntity(entityId: string): THREE.Object3D | null | undefined;
}

interface PhysGunStateStoreAdapter {
  set(path: string, value: unknown): void;
}

interface InteractionManagerAdapter {
  setOverride(source: string, entityId: string, mesh: THREE.Object3D, priority: number): void;
  clearOverride(source: string): void;
}

interface WorldObjectAuthorityAdapter {
  syncAuthorityTransformForEntity(entityId: string): boolean;
  /**
   * The server-side holder lock. Optional so the offline construction path —
   * and the existing test doubles — keep working; when absent the physgun
   * behaves exactly as it did before multiplayer authority.
   */
  getHolderPlayerId?(authorityIdOrEntityId: string): string | null;
  requestWorldObjectGrab?(authorityIdOrEntityId: string): boolean;
  requestWorldObjectRelease?(authorityIdOrEntityId: string): boolean;
  getLocalPlayerId?(): string | null;
  /**
   * Is this a server-owned loot drop? Optional for the same reason as the rest:
   * absent means "no authority service", which is the offline path, and offline
   * drops are locally owned and genuinely grabbable.
   */
  isServerDropEntity?(idOrAuthorityId: string): boolean;
}

/**
 * How far the grab ray reaches, in meters.
 *
 * DERIVED from the shared server contract (`WORLD_OBJECT_CLIENT_GRAB_REACH_METERS`
 * = server grab range + camera-boom allowance), not a free tuning number. This
 * used to be a literal 34 m while the server claimed grabs only inside 8 m of
 * the PLAYER, so most long clicks grabbed locally and were refused silently.
 * The server still measures from the player entity; the boom allowance covers
 * the camera sitting behind it.
 */
const GRAB_REACH_METERS = WORLD_OBJECT_CLIENT_GRAB_REACH_METERS;

/**
 * Seconds between grab-target list rebuilds while the physgun is active.
 *
 * A hover highlight at 4 Hz reads as instant, and the entity walk costs a quarter
 * of what it did at frame rate. The list is rebuilt immediately on activation, so
 * this is a steady-state cost and never a first-frame one.
 */
const MESH_REFRESH_SECONDS = 0.25;

// ─── PhysGunSystem ────────────────────────────────────────────────────────────

export class PhysGunSystem implements RoutedInputHandler {
  // ── Tuning constants ──────────────────────────────────────────────────────
  private readonly HOLD_DIST_MIN  = 1.5;
  // The server's hold radius, shared (`WORLD_OBJECT_HOLD_RANGE_METERS`). The
  // wheel distance is camera-relative and the boom eats part of it, so the
  // player-relative distance stays inside the server's validation without a
  // second, drifting clamp.
  private readonly HOLD_DIST_MAX  = WORLD_OBJECT_HOLD_RANGE_METERS;
  private readonly LERP_SPEED     = 16;   // units/sec
  private readonly SCROLL_FACTOR  = 0.008;

  // ── Dependencies ──────────────────────────────────────────────────────────
  /**
   * The live camera, or null when none is available.
   *
   * RE-RESOLVED EVERY FRAME, never the constructor-captured instance. The engine
   * camera is a module singleton that the P-editor's orthographic switch
   * REPLACES, so a captured reference silently keeps aiming at the abandoned
   * perspective camera: the crosshair drifts, the grab lands on whatever the
   * old frustum pointed at, and there is nothing in the log to explain it.
   */
  private camera: THREE.PerspectiveCamera | null;
  /**
   * Optional live camera resolver, preferred over the captured instance when
   * present. The director binds this so a camera swap is picked up without a
   * re-construction of this system.
   */
  private readonly getCamera: (() => THREE.PerspectiveCamera | null) | null;
  private readonly scene: THREE.Scene;
  private entityManager: PhysGunEntityManagerAdapter;
  private entityRenderer: PhysGunEntityRendererAdapter;
  private stateManager: PhysGunStateStoreAdapter;
  private interactionManager: InteractionManagerAdapter | null = null;
  private worldObjectAuthority: WorldObjectAuthorityAdapter | null = null;
  private systemContext: SystemContext | null = null;

  // ── Runtime state ─────────────────────────────────────────────────────────
  /** System is active (we are in play mode). */
  private _enabled = false;
  /** Physgun mode is toggled on by the player pressing G. */
  private _active  = false;
  /** Entity currently being held, or null.  */
  private _heldId: string | null = null;
  /** Distance in front of the camera at which the held object floats. */
  private _holdDist = 5;
  /** Smooth-movement target position. */
  private _targetPos = new THREE.Vector3();

  // ── Raycast (used only for grab action + hover detection) ─────────────────
  private _raycaster = new THREE.Raycaster();

  /** Reusable forward vector (shared scratch, never allocated per frame). */
  private readonly _forward = new THREE.Vector3();

  /** Reusable grab-target list, refilled in place (see _collectEntityMeshes). */
  private readonly _meshScratch: THREE.Object3D[] = [];

  /** Seconds until the grab-target list is refilled. */
  private _meshRefreshTimer = 0;

  /** Holds the world-object authority service once injected via init() or setter. */
  private _worldObjectAuthoritySet = false;

  /**
   * Whether the current game mode allows the physgun.
   *
   * SEPARATE FROM `_enabled` on purpose. `_enabled` is the Play-mode lifecycle
   * (the system may be running); this is the MODE POLICY (should the tool be
   * offered at all). The launch coordinator used to encode that policy as
   * `disable()` — a one-way latch with no inverse — so a mode that turned the
   * physgun off could not turn it back on without leaving and re-entering Play
   * mode. Two fields with distinct meanings means the policy can be flipped per
   * mode in one place.
   */
  private _modeAvailable = true;

  // ── HUD ───────────────────────────────────────────────────────────────────
  private _hudEl:    HTMLDivElement | null = null;
  private _beamEl:   HTMLDivElement | null = null;   // thin "tether" line visual
  private _lifecycleDisposers: Array<() => void> = [];
  /**
   * Menu-awareness subscription, held only while enabled.
   *
   * The badge is written once, when the tool is raised, and then never again
   * until the state changes — so nothing in the play lifecycle would ever take
   * it down. Opening the main menu over a live session therefore left
   * "PHYSGUN [LMB grab · SCROLL dist:… · G exit]" sitting in the middle of the
   * menu, next to a toolbar that had the same problem. Both are the same mistake
   * made twice: a gameplay HUD with no notion of a modal UI over it.
   *
   * `MainMenu.show()` is what sets the `'ui'` context, so this needs no new
   * signal and no cooperation from the menu.
   */
  private _unsubContext: (() => void) | null = null;

  // ─────────────────────────────────────────────────────────────────────────

  constructor(deps: {
    camera: THREE.PerspectiveCamera;
    scene: THREE.Scene;
    entityManager: PhysGunEntityManagerAdapter;
    entityRenderer: PhysGunEntityRendererAdapter;
    stateManager: PhysGunStateStoreAdapter;
    interactionManager?: InteractionManagerAdapter;
    /**
     * Live camera resolver. When provided it wins over the captured `camera` on
     * every frame, so a camera replacement is picked up without rebuilding this
     * system. See the field comment on `_forward`/`camera` for why the captured
     * reference alone is not enough.
     */
    getCamera?: () => THREE.PerspectiveCamera | null;
  }) {
    this.camera             = deps.camera;
    this.getCamera          = deps.getCamera ?? null;
    this.scene              = deps.scene;
    this.entityManager      = deps.entityManager;
    this.entityRenderer     = deps.entityRenderer;
    this.stateManager       = deps.stateManager;
    this.interactionManager = deps.interactionManager ?? null;
    this._lifecycleDisposers.push(
      gameBus.on('ENGINE_RESET', () => this.deactivate()),
      gameBus.on('ROUND_TRANSITION', () => this.deactivate()),
    );
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  /** Called when entering play mode. */
  enable(): void {
    this._enabled = true;
    this._buildHUD();
    // Idempotent: `activate()` calls `enable()` when the tool is picked up
    // outside play, so this runs again on a path that has no business
    // attaching a second listener.
    if (this._unsubContext) return;
    this._unsubContext = onContextChange((next) => {
      if (next === 'ui') this._hideHUD();
      else this._refreshHUD();
    });
  }

  /** Hides both HUD elements. Separate from `_refreshHUD` so it can be called
   *  from the context listener, where the point is precisely NOT to re-evaluate
   *  a state that would put them back. */
  private _hideHUD(): void {
    if (this._hudEl) this._hudEl.style.display = 'none';
    if (this._beamEl) this._beamEl.style.display = 'none';
  }

  /** Activate physgun mode while staying inside play-mode lifecycle. */
  activate(): void {
    if (!this._enabled) this.enable();
    if (!this._modeAvailable) return;
    // Rebuild the grab list NOW, not on the first hover tick: picking the tool up
    // and having the highlight lag a quarter second behind the crosshair is the
    // difference between "responsive" and "broken".
    this._meshRefreshTimer = 0;
    this._collectEntityMeshes();
    this._setActive(true);
  }

  /** Deactivate physgun mode without disabling the whole system. */
  deactivate(): void {
    this._setActive(false);
  }

  /** Called when leaving play mode. */
  disable(): void {
    this._enabled = false;
    this._setActive(false);
    if (this._unsubContext) { this._unsubContext(); this._unsubContext = null; }
    // Belt to the `update()` backstop's braces. `_setActive(false)` already calls
    // `_refreshHUD()`, which hides both elements when `_enabled` is already false
    // — but that ordering is a coincidence of two methods, and this is the
    // method whose entire job is to leave nothing on screen.
    this._hideHUD();
  }

  /**
   * Re-points the system at the live camera.
   *
   * Exposed for the case where a host prefers an explicit rebind over the
   * `getCamera` resolver supplied at construction. The resolver is the better
   * mechanism — it needs no callsite cooperation — but a system assembled without
   * one can still be corrected.
   */
  setCamera(camera: THREE.PerspectiveCamera | null): void {
    this.camera = camera;
  }

  destroy(): void {
    this.disable();
    while (this._lifecycleDisposers.length > 0) {
      this._lifecycleDisposers.pop()?.();
    }
    this._hudEl?.remove();
    this._beamEl?.remove();
    this._hudEl   = null;
    this._beamEl  = null;
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    const sys = ctx.systems ?? null;
    if (!this.interactionManager && sys) {
      this.interactionManager = sys.interactionManager as InteractionManagerAdapter | null;
    }
    if (!this.worldObjectAuthority && sys) {
      this.worldObjectAuthority = sys.worldObjectAuthorityService as WorldObjectAuthorityAdapter | null;
      // The injection flag must follow EVERY assignment path: `init()` used
      // to set the field without the flag, so `hasWorldObjectAuthority()` and
      // the debug metrics reported false for a physgun that was in fact wired.
      this._worldObjectAuthoritySet = this.worldObjectAuthority !== null;
    }
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: true,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: false,
      usesSystemContext: true,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: this._enabled ? 'active' : 'idle',
      active: this._active,
      metrics: {
        enabled: this._enabled,
        modeAvailable: this._modeAvailable,
        holding: this._heldId !== null,
        heldId: this._heldId,
        holdDistance: this._holdDist,
        // Null when no camera is resolvable, which is the one state that explains
        // "I am aiming at it and grabbing the wall".
        hasCamera: this.camera !== null,
        grabTargets: this._meshScratch.length,
        hasInteractionManager: this.interactionManager !== null,
        hasWorldObjectAuthority: this._worldObjectAuthoritySet && this.worldObjectAuthority !== null,
        hasSystemContext: this.systemContext !== null,
      },
    };
  }

  /**
   * Inject or replace the InteractionManager dependency after construction.
   * Engine.ts calls this after both systems are created.
   */
  setInteractionManager(im: InteractionManagerAdapter): void {
    this.interactionManager = im;
  }

  /**
   * Inject or replace the WorldObjectAuthority dependency after construction.
   * Optional: when absent the physgun behaves exactly as before authority
   * (offline path, local grabs only).
   */
  setWorldObjectAuthority(authority: WorldObjectAuthorityAdapter): void {
    this.worldObjectAuthority = authority;
    this._worldObjectAuthoritySet = true;
  }

  hasWorldObjectAuthority(): boolean {
    return this._worldObjectAuthoritySet && this.worldObjectAuthority !== null;
  }

  /** Current hold distance in metres (clamped to HOLD_DIST_MIN..HOLD_DIST_MAX). */
  getHoldDistance(): number {
    return this._holdDist;
  }

  // ── Per-frame update ──────────────────────────────────────────────────────

  update(dt: number): void {
    if (!this._enabled) {
      // The HUD is taken down HERE rather than trusting `disable()` to have run.
      // `update()` is the only thing that turns the beam on (`_updateBeam`), and
      // it is also the only thing that turns it off — every other path sets
      // `display` optimistically while holding. A player who was holding a crate
      // when a mode ended therefore left a 16x2 px cyan rule parked in the middle
      // of the screen, and the main menu — which never disables this system, and
      // never ticks it — is exactly where such a rule is most visible and least
      // explicable.
      //
      // Guarded on the current value, so the common case — already hidden, every
      // frame, for the rest of the session — costs one property read instead of
      // two style writes.
      if (this._beamEl && this._beamEl.style.display !== 'none') this._refreshHUD();
      return;
    }
    // Re-resolve the camera BEFORE anything reads `this.camera`. See the field
    // comment: the P-editor replaces the engine camera, and a stale one aims the
    // grab at the abandoned frustum.
    const resolvedCamera = this.getCamera?.();
    if (resolvedCamera !== undefined) {
      this.camera = resolvedCamera;
    }
    if (!this.camera) {
      // No camera yet (world mid-rebuild). Hold nothing rather than raycasting
      // from the origin, which is how a physgun ends up grabbing the floor.
      this._drop();
      return;
    }

    // Decay the grab-target refresh timer while active. The list is only needed
    // for the hover ray, and the held branch does not touch it at all.
    if (this._active && !(this._heldId)) {
      this._meshRefreshTimer -= Math.min(Math.max(dt, 0), 0.1);
    }

    if (this._active && this._heldId) {
      this._updateHeld(dt);
      this._updateBeam();
      // Tell InteractionManager: physgun is holding this object (highest priority).
      const mesh = this.entityRenderer.getMeshForEntity(this._heldId);
      if (mesh && this.interactionManager) {
        this.interactionManager.setOverride(
          'physgun', this._heldId, mesh, INTERACTION_PRIORITY.PHYSGUN_HELD,
        );
      }
    } else if (this._active) {
      this._beamEl && (this._beamEl.style.display = 'none');
      // Raycast for hover and register with InteractionManager (mid priority).
      this._detectHoverAndRegister();
    } else {
      this._beamEl && (this._beamEl.style.display = 'none');
      this.interactionManager?.clearOverride('physgun');
    }
  }

  /**
   * Whether the current game mode offers the physgun.
   *
   * The mode policy, and REVERSIBLE. The launch coordinator used to call
   * `disable()` for a mode that did not want the tool, which latched the whole
   * system off: re-enabling it required leaving and re-entering Play mode, and
   * the toolbar's slot 0 was emptied along the way. This is the inverse.
   */
  setModeAvailable(available: boolean): void {
    this._modeAvailable = available;
    if (!available) {
      // Drop before disabling, or a held object is stranded mid-air with no way to
      // release it: `_drop` also clears the interaction override, which a bare
      // `disable()` would leave pinned to a gone entity.
      this._drop();
      this._setActive(false);
    }
  }

  isModeAvailable(): boolean {
    return this._modeAvailable;
  }

  isActive(): boolean {
    return this._active;
  }

  isHolding(): boolean {
    return this._heldId !== null;
  }

  isEnabled(): boolean {
    return this._enabled;
  }

  // ── Input routing ─────────────────────────────────────────────────────────

  handleKeyDown(e: KeyboardEvent): boolean {
    // Shift+G (the physgun binding) toggles active/inactive. The default
    // combo lives in the keybinding store, so a player who prefers plain G —
    // or a different key entirely — gets that instead.
    //
    // This check runs BEFORE the `_enabled` gate, and self-enables, for two
    // reasons found live 2026-12-11 ("Shift+G doesn't work, I don't have it in
    // my equipment"): the coordinator launch paths never run
    // `enablePlayRuntimeLifecycle` (the only routine that enables this system
    // besides the toolbar's `activate()`), so `_enabled` stayed false for a
    // whole session and every key was refused; and owning the `physgun_tool`
    // item is possession, not activation — in granted modes the toggle is the
    // access path for a player who was never issued the item. `activate()`
    // already self-enables on the toolbar path; the toggle is the same door.
    // The router only delivers this handler in game context, so self-enabling
    // here cannot resurrect the tool in the editor or menus.
    if (isActionBindingActive(e, 'physgun')) {
      // The mode policy gates the toggle too: `activate()` checks it, and a
      // toggle that bypassed it switched the tool on in modes that revoked it.
      if (!this._modeAvailable) return false;
      if (!this._enabled) this.enable();
      e.preventDefault();
      this._setActive(!this._active);
      return true;
    }

    if (!this._enabled) return false;

    // Press R to drop grabbed object (only when physgun is active AND holding).
    // Gated on `_heldId` too: consuming reload while empty-handed blocked the
    // weapon reload behind an active-but-idle tool.
    if (this._active && this._heldId && isActionBindingActive(e, 'reload')) {
      e.preventDefault();
      this._drop();
      return true;
    }

    return false;
  }

  handleKeyUp(_e: KeyboardEvent): boolean {
    return false;
  }

  handlePointerDown(e: MouseEvent): boolean {
    if (!this._enabled || !this._active) {
      // NO LOG HERE. This used to log on every single click, in every mode,
      // because the method is consulted first for all pointer-down. The pack
      // and viewmodel diagnostics the project relies on all live in the console,
      // and this line buried them at click rate.
      return false;
    }

    if (e.button === 0) {
      if (this._heldId) {
        // Already holding — drop it.
        this._drop();
        return true;
      }
      // Try to grab, and consume the click ONLY on success. Returning false on a
      // miss is what lets the same click fall through to combatSystem as a shot:
      // a tool that swallowed every left-click in every mode would make the game
      // unplayable the moment the physgun slot were selected.
      this._tryGrab();
      return !!this._heldId;
    }

    if (e.button === 2) {
      // Right-click drops a held object, but only if something is held.
      // Returning false when empty lets the event fall through to PlayController
      // so right-click ADS still works when the physgun isn't holding anything.
      if (this._heldId) {
        this._drop();
        return true;
      }
      return false;
    }

    return false;
  }

  handlePointerMove(_e: MouseEvent): boolean {
    return false;   // camera handles mouse movement; we read it each frame
  }

  handlePointerUp(_e: MouseEvent): boolean {
    return false;
  }

  handleWheel(e: WheelEvent): boolean {
    if (!this._enabled || !this._active) return false;

    const delta = e.deltaY * this.SCROLL_FACTOR;
    this._holdDist = Math.max(this.HOLD_DIST_MIN, Math.min(this.HOLD_DIST_MAX, this._holdDist + delta));
    this._refreshHUD();
    return true;
  }

  // ── Private helpers ───────────────────────────────────────────────────────

  private _setActive(on: boolean): void {
    this._active = on;
    if (!on) {
      this._drop();
      this.interactionManager?.clearOverride('physgun');
    }
    this._refreshHUD();
  }

  /**
   * The live camera, re-resolved through the injected resolver when present.
   *
   * `update()` re-resolves every frame, but the input handlers run between
   * frames and read `this.camera` directly — a stale captured camera (the
   * P-editor replaces the engine camera) aimed the grab at the abandoned
   * frustum. Every entry point that raycasts resolves through here first.
   */
  private _resolveCamera(): THREE.PerspectiveCamera | null {
    const resolved = this.getCamera?.();
    if (resolved !== undefined) this.camera = resolved;
    return this.camera;
  }

  /**
   * The entity id a raycast hit belongs to, walking up the ancestor chain.
   *
   * Only meshes `EntityRenderer` stamped carry `userData.entityId` on the hit
   * object itself; child meshes added later (health bars, composed prefab
   * parts, frontier group children) carry it on an ancestor. Reading only the
   * hit object made those ungrabbable.
   */
  private _entityIdOf(object: THREE.Object3D): string | null {
    let current: THREE.Object3D | null = object;
    while (current) {
      const entityId = current.userData.entityId as string | undefined;
      if (entityId) return entityId;
      current = current.parent;
    }
    return null;
  }

  private _tryGrab(): void {
    const camera = this._resolveCamera();
    if (!camera) return;
    this._forward.set(0, 0, -1).applyQuaternion(camera.quaternion);
    this._raycaster.set(camera.position, this._forward);
    // Sprite.raycast needs the casting camera; `set()` does not assign it
    // (only `setFromCamera` does). Without this, every health-bar/pickup
    // sprite under the recursive grab cast logs "Raycaster.camera needs to
    // be set" and never hit-tests.
    this._raycaster.camera = camera;
    // Longer than the hold range on purpose: you should be able to REACH OUT and
    // take something, then pull it in with the wheel. The old far plane was
    // HOLD_DIST_MAX, so the maximum reach and the maximum hold distance were the
    // same number and pulling an object in was the only way to move it closer.
    this._raycaster.far = GRAB_REACH_METERS;

    const hits = this._raycaster.intersectObjects(this._collectEntityMeshes(), true);
    const hit = hits.find((h) => {
      const entityId = this._entityIdOf(h.object);
      if (!entityId) return false;
      return this._isEntityGrabbable(this.entityManager.getEntity(entityId));
    });
    if (!hit) return;

    const hitEntityId = this._entityIdOf(hit.object);
    if (!hitEntityId) return;
    // Ask the server for the holder lock BEFORE entering the held state. In
    // multiplayer this is the point where authority transfers: until the
    // server grants it, other clients keep seeing the crate where it was, and
    // until they say so the local move is just prediction.
    //
    // A `false` return while we HAVE a local player id means a live session
    // exists but the grab request could not be sent (no connected transport /
    // no intent support) — holding locally then would predict a drag nobody
    // else can see and the server never locks. Offline (no local id) a false
    // simply means "no server", and the local grab is the correct behaviour.
    const grabAccepted = this.worldObjectAuthority?.requestWorldObjectGrab?.(hitEntityId);
    if (grabAccepted === false && this.worldObjectAuthority?.getLocalPlayerId?.()) {
      return;
    }
    this._heldId = hitEntityId;
    // CLAMP the player's chosen hold distance into the reachable range rather
    // than overwriting it. The old line set `_holdDist` to the hit distance, so
    // every grab threw away the wheel setting — pick something up, and the tool
    // forgot how far out you had set it.
    this._holdDist = Math.max(
      this.HOLD_DIST_MIN,
      Math.min(this.HOLD_DIST_MAX, this._holdDist),
    );
    this._refreshHUD();
  }

  private _drop(): void {
    if (!this._heldId) return;
    const droppedId = this._heldId;
    // Hand the lock back before clearing the local id, otherwise the service
    // cannot resolve the authority id and the release would go out for an
    // untracked object.
    this.worldObjectAuthority?.requestWorldObjectRelease?.(droppedId);
    // Record the drop for the play->edit handoff: the editor-granted
    // physgun is an editing tool, so its moves must survive the P cycle.
    // WorldBuildService merges ONLY these touched transforms back into the
    // editor buffer; every other play mutation still discards.
    gameBus.emit('PHYSGUN_ENTITY_DROPPED', { entityId: droppedId });
    this._heldId = null;
    this.interactionManager?.clearOverride('physgun');
    this._refreshHUD();
  }

  private _updateHeld(dt: number): void {
    if (!this._heldId) return;
    const camera = this.camera;
    if (!camera) return;

    const entity = this.entityManager.getEntity(this._heldId);
    // Route through `_drop()`, not a bare null-out: the held entity was deleted
    // (editor delete, server destroy), and clearing the id alone strands the
    // server-side holder lock until disconnect and leaves the interaction
    // override pinned to a gone entity. `_drop()` releases first, then clears.
    if (!entity) { this._drop(); return; }

    // Target = camera origin + look * holdDist (keep Y free for 3D movement).
    // The forward vector is the shared scratch — `getWorldDirection` was writing
    // into a fresh Vector3 on this line, every frame, for every held object.
    this._forward.set(0, 0, -1).applyQuaternion(camera.quaternion);
    this._targetPos.copy(camera.position).addScaledVector(this._forward, this._holdDist);

    // Smooth lerp
    const cur = entity.getPosition();
    const f   = Math.min(1, this.LERP_SPEED * dt);
    const np  = {
      x: cur.x + (this._targetPos.x - cur.x) * f,
      y: cur.y + (this._targetPos.y - cur.y) * f,
      z: cur.z + (this._targetPos.z - cur.z) * f,
    };

    // Update entity data
    entity.setPosition(np);

    // Directly move mesh (no need to wait for EntityManager tick)
    const mesh = this.entityRenderer.getMeshForEntity(this._heldId);
    if (mesh) mesh.position.set(np.x, np.y, np.z);

    // Keep StateManager in sync
    this.stateManager.set(`entities.${this._heldId}.position`, np);
    this.worldObjectAuthority?.syncAuthorityTransformForEntity(this._heldId);
  }

  /**
   * Raycast each frame while physgun is active (not holding) and report the
   * hover target to InteractionManager at PHYSGUN_HOVER priority.
   * This ensures physgun hover always overrides the proximity highlight.
   */
  private _detectHoverAndRegister(): void {
    const camera = this._resolveCamera();
    if (!camera) return;
    this._forward.set(0, 0, -1).applyQuaternion(camera.quaternion);
    this._raycaster.set(camera.position, this._forward);
    // Sprite.raycast needs the casting camera; `set()` does not assign it
    // (only `setFromCamera` does). Without this, every health-bar/pickup
    // sprite under the recursive grab cast logs "Raycaster.camera needs to
    // be set" and never hit-tests.
    this._raycaster.camera = camera;
    this._raycaster.far = GRAB_REACH_METERS;

    const hits = this._raycaster.intersectObjects(this._collectEntityMeshes(), true);
    const hit = hits.find((h) => this._entityIdOf(h.object) !== null);

    if (!hit || !this.interactionManager) {
      this.interactionManager?.clearOverride('physgun');
      return;
    }

    const entityId = this._entityIdOf(hit.object);
    if (!entityId) {
      this.interactionManager.clearOverride('physgun');
      return;
    }
    const mesh = this.entityRenderer.getMeshForEntity(entityId) ?? hit.object;
    this.interactionManager.setOverride(
      'physgun', entityId, mesh, INTERACTION_PRIORITY.PHYSGUN_HOVER,
    );
  }

  /**
   * Grabbable meshes, REUSED across calls.
   *
   * The returned array is the shared scratch: callers must not retain it, and
   * must finish with it before the next call. That is the whole point — this used
   * to return a fresh array, and the hover ray called it once per frame, so
   * pointing the tool at a wall allocated a list of every prop in the level on
   * every single frame.
   */
  private _collectEntityMeshes(): THREE.Object3D[] {
    if (this._meshRefreshTimer <= 0) {
      this._meshRefreshTimer = MESH_REFRESH_SECONDS;
      this._meshScratch.length = 0;
      for (const entity of this.entityManager.getEntities()) {
        if (!this._isEntityGrabbable(entity)) continue;
        const mesh = this.entityRenderer.getMeshForEntity(entity.id);
        if (mesh) this._meshScratch.push(mesh);
      }
    }
    return this._meshScratch;
  }

  private _isEntityGrabbable(entity: PhysGunEntity | null | undefined): entity is PhysGunEntity {
    if (!entity) return false;
    if (entity.type === 'LocalPlayer' || entity.type === 'RemotePlayer') return false;
    if (entity.type === 'WorldGround' || entity.type === 'EditorObject_Floor') return false;
    if (typeof entity.hasComponent === 'function' && entity.hasComponent('locked')) {
      return false;
    }
    // Loot is not a prop. The server refuses a grab on anything it owns
    // (`WorldObjectStore.claim` checks `serverAuthoritative`), and a drop is
    // grabbable-LOOKING: mesh, in the entity list, sitting under the crosshair, so
    // the refusal would fire every time a player points at their own loot. This is
    // the client asking first. The server's check is still the boundary — this one
    // only keeps the refusal routine.
    //
    // Deliberately keyed on the DROP flag rather than on "was this replicated":
    // server-placed crates are replicated too, and refusing those would take crate
    // handling away from the game.
    if (this.worldObjectAuthority?.isServerDropEntity?.(entity.id)) {
      return false;
    }
    // Held by SOMEONE ELSE. The holder lock is server state the client learns
    // from world-object updates; offering the grab anyway set a local `_heldId`
    // and predicted a drag the server had already refused (`held_by_other`).
    // Only a known other-holder refuses — an unknown holder (offline, or no
    // authority wired) cannot block a local grab.
    const holderId = this.worldObjectAuthority?.getHolderPlayerId?.(entity.id);
    if (holderId) {
      const localPlayerId = this.worldObjectAuthority?.getLocalPlayerId?.();
      if (localPlayerId && holderId !== localPlayerId) return false;
    }
    // Projectile effects and similar transient visuals are grabbable-looking:
    // they have a mesh, they are in the entity list, and they sit right in front
    // of the crosshair when a mob is shooting. Grabbing one gives the player a
    // glowing ball on a string and no way to make anything interesting happen.
    if (entity.type === 'FlyingMaskShot') return false;
    return true;
  }

  // ── Beam visual (thin vertical line in HUD to suggest tether) ────────────

  private _updateBeam(): void {
    if (!this._beamEl) return;
    // Written every frame while an object is held, so the menu guard cannot live
    // only in the context listener: this is the line that would put the rule
    // straight back over the menu one frame after the menu appeared.
    if (getContext() === 'ui') {
      this._beamEl.style.display = 'none';
      return;
    }
    this._beamEl.style.display = 'block';
  }

  // ── HUD ───────────────────────────────────────────────────────────────────

  private _buildHUD(): void {
    if (this._hudEl) return;

    // Status badge
    this._hudEl = document.createElement('div');
    Object.assign(this._hudEl.style, {
      position:    'fixed',
      bottom:      '84px',
      left:        '50%',
      transform:   'translateX(-50%)',
      fontFamily:  OGUI.font,
      fontSize:    '10px',
      letterSpacing: '2px',
      pointerEvents: 'none',
      zIndex:      String(OGUI.zHUD + 10),
      display:     'none',
      background:  OGUI.bgPanel,
      border:      `1px solid ${OGUI.border}`,
      padding:     '4px 14px',
      userSelect:  'none',
    });
    document.body.appendChild(this._hudEl);

    // Crosshair beam  (thin horizontal rule centred on screen)
    this._beamEl = document.createElement('div');
    Object.assign(this._beamEl.style, {
      position:    'fixed',
      top:         '50%',
      left:        '50%',
      transform:   'translate(-50%, -50%)',
      width:       '16px',
      height:      '2px',
      background:  'rgba(128, 210, 255, 0.6)',
      pointerEvents: 'none',
      zIndex:      String(OGUI.zHUD + 9),
      display:     'none',
      borderRadius: '1px',
    });
    document.body.appendChild(this._beamEl);
  }

  private _refreshHUD(): void {
    if (!this._hudEl) return;

    // The `'ui'` arm is the one that had no equivalent in the play lifecycle:
    // everything else here is answered by `_enabled`/`_active`, and neither of
    // those changes when the player merely opens a menu over a live session.
    if (!this._enabled || !this._active || getContext() === 'ui') {
      this._hideHUD();
      return;
    }

    this._hudEl.style.display = 'block';

    if (this._heldId) {
      this._hudEl.textContent        = `PHYSGUN · HOLDING  [LMB release · R drop · SCROLL distance]`;
      this._hudEl.style.color        = OGUI.ok;
      this._hudEl.style.borderColor  = OGUI.borderSel;
    } else {
      const dist = this._holdDist.toFixed(1);
      this._hudEl.textContent        = `PHYSGUN  [LMB grab · SCROLL dist:${dist} · G exit]`;
      this._hudEl.style.color        = OGUI.textSec;
      this._hudEl.style.borderColor  = OGUI.border;
    }
  }
}
