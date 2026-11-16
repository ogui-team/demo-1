/**
 * MountSystem — client-side mount rendering, prediction, and stamina UI.
 *
 * WHAT THIS DOES
 * --------------
 * - Renders the mount visual from the prefab catalogue
 * - Predicts mount movement locally (interpolation toward server state)
 * - Manages stamina bar UI (drains on gallop, regens when idle)
 * - Handles Z-key summon/dismiss (wired by the runtime director)
 * - Sends mount actions to server via MultiplayerClient
 *
 * ARCHITECTURE
 * ------------
 * The server is authoritative for mount state (position, stamina, gear, cooldown).
 * The client receives MountSnapshot updates and renders + predicts locally.
 * Prediction runs at 60 Hz; server updates arrive at ~20 Hz.
 *
 * MOUNT ENTITY
 * ------------
 * A mount is a regular kernel entity with:
 * - Prefab visual (composite mesh from tropical_horror_prefabs.ts)
 * - Physics body (capsule collider, kinematic when mounted)
 * - Stamina attribute (managed by GAS or local prediction)
 *
 * SUMMON/DISMISS
 * --------------
 * - Summon: 2s cast time, 30s cooldown after dismiss, 60s after forced dismount
 * - Cannot summon in combat (FrontierCombatLockSystem gate)
 * - Mount appears at player position, already mounted
 *
 * STAMINA
 * -------
 * - Drains while galloping (Shift held)
 * - Regenerates when not galloping
 * - Auto-dismount at 0 stamina
 * - UI: stamina bar above mount or in HUD
 *
 * GEAR
 * ----
 * - Saddle: +speed, +stamina
 * - Barding: +armour, -speed
 * - Saddlebags: +inventory capacity
 * Gear visuals attach to mount prefab mount points.
 */

import * as THREE from 'three';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import type { Entity, Vector3 } from '@engine/1-kernel/core/public-api';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { isActionBindingActive } from '@engine/0-foundation/foundation/KeybindingStore';
import type { MountSnapshot, MountVariantId, MountVariantStats, MountGearSlot } from '@shared/contracts';
import { getMountVariantStats, DEFAULT_MOUNT_VARIANT, MOUNT_SUMMON_CONFIG, getMountGear } from '@shared/contracts';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

/** Adapter for entity manager operations. */
interface EntityManagerAdapter {
  getEntity(id: string): Entity | undefined;
  createEntity(): Entity;
  removeEntity(id: string): void;
}

/** Adapter for entity renderer operations. */
interface EntityRendererAdapter {
  getMeshForEntity(entityId: string): THREE.Object3D | null;
  syncEntity(entity: Entity): void;
}

/** Adapter for physics system operations. */
interface PhysicsSystemAdapter {
  setKinematic(entityId: string, kinematic: boolean): void;
  setPosition(entityId: string, position: Vector3): void;
  getPosition(entityId: string): Vector3 | null;
}

/** Adapter for prefab system. */
interface PrefabSystemAdapter {
  create(prefabKey: string, position: Vector3, rotation?: number): Promise<Entity | null>;
}

/** Adapter for player model system. */
interface PlayerModelSystemAdapter {
  getLocalPlayerEntity(): Entity | null;
  getLocalPlayerPosition(): Vector3 | null;
  getLocalPlayerRotation(): number;
  /** Offset the local avatar's visual position while mounted (feet above the mount). Null when not mounted. */
  setAvatarMountOffset(offset: { x: number; y: number; z: number } | null): void;
}

/** Adapter for combat lock system. */
interface CombatLockAdapter {
  isInCombat(): boolean;
}

/** Adapter for multiplayer client (replaces import from layer 3). */
interface MultiplayerClientAdapter {
  sendMountSummon(variantId: MountVariantId, x: number, y: number, z: number): void;
  sendMountDismiss(): void;
  sendMountGearEquip(gearId: string, slot: MountGearSlot): void;
  sendMountGearUnequip(slot: MountGearSlot): void;
  on(event: 'mount_state', handler: (event: { snapshot: MountSnapshot }) => void): void;
  on(event: 'mount_error', handler: (event: { action: string; reason: string; cooldownMs?: number }) => void): void;
  /**
   * Dismissal, broadcast to every client and carrying no mount state. This is
   * the only path that clears the mounted flag — see `bindNetworkEvents`.
   */
  on(event: 'mount_dismissed', handler: (event: { playerId: string }) => void): void;
  /** The local player's own id, so a broadcast meant for someone else is ignored. */
  readonly playerId?: string;
  /**
   * `off` takes the SAME handler the `on` took.
   *
   * This used to be typed `(...args: unknown[]) => void`, which no concrete
   * handler is assignable to under `strictFunctionTypes` — so the only way to
   * call it was with a fresh arrow, and a fresh arrow matches nothing. The
   * signature was the reason the unbind was fake.
   */
  off(event: 'mount_state', handler: (event: { snapshot: MountSnapshot }) => void): void;
  off(event: 'mount_error', handler: (event: { action: string; reason: string; cooldownMs?: number }) => void): void;
  off(event: 'mount_dismissed', handler: (event: { playerId: string }) => void): void;
}

/** Adapter for update loop (replaces GameLoop from layer 4). */
interface UpdateLoopAdapter {
  onUpdate: (callback: (dt: number) => void) => () => void;
}

/** Vertical offset (in world units) of the rider's feet above the mount's origin when mounted. */
const MOUNT_RIDER_OFFSET_Y = 1.5;

/** Internal mount state. */
interface MountState {
  /**
   * The SERVER's id for the live mount instance, or null.
   *
   * This is the mounted flag, and it comes from the snapshot the server sends —
   * not from a visual. `entityId` below is the visual, and it is created
   * ASYNCHRONOUSLY from a prefab that may fail, resolve late, or not exist at
   * all. Reading the wrong one of the two means a player whose mount was
   * refused by the world is still "mounted" on the client, or — the case this
   * fixes — a player who IS mounted presses Z to dismiss and gets another
   * summon, because the prefab had not come back yet.
   *
   * Written from `MOUNT_STATE` and cleared ONLY by `MOUNT_DISMISSED`. Those
   * are two different messages and the second is the only one that can do it:
   * the server never sends a snapshot whose instanceId is null.
   */
  instanceId: string | null;
  /** Mount entity ID (the VISUAL entity, or null when there is no visual). */
  entityId: string | null;
  /** Current variant. */
  variantId: MountVariantId | null;
  /** Current server snapshot. */
  snapshot: MountSnapshot | null;
  /** Predicted position (client-side). */
  predictedPosition: Vector3 | null;
  /** Predicted rotation (client-side). */
  predictedRotation: number;
  /** Predicted stamina (client-side). */
  predictedStamina: number;
  /** Whether currently galloping. */
  isGalloping: boolean;
  /** Summon cooldown remaining (ms). */
  summonCooldownMs: number;
  /** Dismiss cooldown remaining (ms). */
  dismissCooldownMs: number;
  /** Whether a summon is in progress (cast time). */
  isSummoning: boolean;
  /** Summon cast progress (0..1). */
  summonCastProgress: number;
}

/** Mount stamina bar UI element. */
interface StaminaBarUI {
  container: HTMLDivElement;
  fill: HTMLDivElement;
  label: HTMLDivElement;
}

export interface MountSystemConfig {
  multiplayerClient?: MultiplayerClientAdapter;
  entityManager?: EntityManagerAdapter;
  entityRenderer?: EntityRendererAdapter;
  physicsSystem?: PhysicsSystemAdapter;
  prefabSystem?: PrefabSystemAdapter;
  playerModelSystem?: PlayerModelSystemAdapter;
  combatLock?: CombatLockAdapter;
  updateLoop?: UpdateLoopAdapter;
  isEnabled: () => boolean;
  /** Called when mount is summoned. */
  onMountSummoned?: (variantId: MountVariantId) => void;
  /** Called when mount is dismissed. */
  onMountDismissed?: () => void;
  /** Called when mount action fails. */
  onMountError?: (action: string, reason: string, cooldownMs?: number) => void;
}

export class MountSystem {
  private config: MountSystemConfig;
  private readonly state: MountState = {
    instanceId: null,
    entityId: null,
    variantId: null,
    snapshot: null,
    predictedPosition: null,
    predictedRotation: 0,
    predictedStamina: 0,
    isGalloping: false,
    summonCooldownMs: 0,
    dismissCooldownMs: 0,
    isSummoning: false,
    summonCastProgress: 0,
  };
  private systemContext: SystemContext | null = null;
  private staminaBarUI: StaminaBarUI | null = null;
  /**
   * The last values written to `staminaBarUI`, so the 60 Hz update can skip the
   * DOM writes when nothing they show has changed. Reset in `dispose()` along
   * with the nodes themselves, because a fresh bar starts with no known state.
   */
  private staminaBarLast: {
    percent: number;
    label: string;
    display: string;
    gradient: string;
  } | null = null;
  /** The prediction-loop unsubscribe. */
  private updateUnsubscribe: (() => void) | null = null;
  /**
   * The Z-key listener's unsubscribe, tracked SEPARATELY.
   *
   * It used to share `updateUnsubscribe` with the loop, which meant
   * `startUpdateLoop` overwrote it with the loop's subscription and
   * `dispose()` only ever removed ONE of the two: the loop came off and the
   * keydown listener stayed, so every `bindPorts` call left another Z handler
   * on `window` for the rest of the session. Two listeners for one key is
   * not a doubled press — both handlers run, and each one dismisses or
   * summons on its own read of `state.instanceId`, which is how a keypress
   * ends up both answered and ignored.
   */
  private inputUnsubscribe: (() => void) | null = null;
  /**
   * The bound network handlers, kept so `dispose` can remove THESE.
   *
   * `dispose` used to call `mp.off('mount_state', () => {})` — a fresh arrow
   * that matches nothing, which is the same as not unbinding at all. An
   * `off` that takes a different function than the `on` is a no-op that
   * reads as cleanup.
   *
   * Stored as an `off` CLOSURE rather than an event/handler pair: the adapter's
   * `off` is overloaded per event name, and a pair stored apart loses the link
   * between the two, so the call cannot be narrowed. A closure captures the
   * pairing at bind time, where it is still known, and `dispose` calls it.
   */
  private networkHandlers: Array<{ off: () => void }> = [];
  private lastServerTime = 0;
  private lastPredictionTime = 0;

  constructor(config: MountSystemConfig) {
    this.config = config;
  }

  /**
   * Re-bind the system ports with real dependencies.
   *
   * WHY THIS DOES NOT DEPEND ON A PRIOR `init`
   * ----------------------------------------
   * This used to read `if (this.systemContext) this.init(this.systemContext)` —
   * and nothing ever called `init` or `setSystemContext` on the mount system.
   * It is built inert in phase 3 (`phase3-gameplay.ts:259`), registered through
   * the kernel system registry (`bootstrapClientRuntime.ts:782`), and that
   * registry does not call `setSystemContext`; the corridor manifest
   * (`systemRegistration.ts`) has no mount entry, so `CorridorOrchestrator`'s
   * `candidate.init?.(context)` never reaches it either.
   *
   * The result was the whole system being constructed, registered, and then
   * handed real ports that it threw away: `bindPorts` stored the config and
   * returned, so the Z key handler, the prediction loop, the stamina bar and
   * the mount_state listener were never bound. Pressing Z called nothing at
   * all — which is exactly what "the mount doesn't work" looks like from the
   * player's seat.
   *
   * The context is not what makes the mount work; the PORTS are. So the
   * binding no longer waits for a context that was never coming, and `init`
   * has been reduced to recording one.
   */
  bindPorts(config: MountSystemConfig): void {
    // If already bound, tear the previous bindings down first. Without this,
    // re-entering the frontier adds a second listener for everything below.
    this.dispose();
    this.config = config;
    this.bindAll();
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    this.bindAll();
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  /**
   * Bind everything that makes the mount system do its job.
   *
   * Called from BOTH entry points — `init` (a corridor bootstrap that has a
   * context) and `bindPorts` (the runtime director that has ports and no
   * context). One path, so the two cannot drift into binding different halves.
   */
  private bindAll(): void {
    // A DOM-less environment (a unit test, a headless bootstrap) has nowhere to
    // put the stamina bar. Creating it is the only part of `bindAll` that needs
    // a document, and losing the rest of the binding to a missing one would be
    // the same bug in a quieter place.
    this.createStaminaBarUI();
    this.bindNetworkEvents();
    this.bindInput();
    this.startUpdateLoop();
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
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
      status: this.state.instanceId ? 'mounted' : 'unmounted',
      variant: this.state.variantId,
      stamina: this.state.predictedStamina,
      isGalloping: this.state.isGalloping,
      summonCooldownMs: this.state.summonCooldownMs,
      dismissCooldownMs: this.state.dismissCooldownMs,
      metrics: {
        hasEntity: !!this.state.instanceId,
        predictedPosition: this.state.predictedPosition,
        serverSnapshot: this.state.snapshot,
      },
    };
  }

  /** Create the stamina bar UI element. */
  private createStaminaBarUI(): void {
    // GUARDED, and the guard is the only reason `bindAll` can be called from a
    // headless bootstrap: without it, a missing `document` throws here and takes
    // the Z key, the prediction loop and the mount_state listener down with it —
    // three bindings that need nothing from the DOM.
    if (typeof document === 'undefined') return;
    if (this.staminaBarUI) return;
    const container = document.createElement('div');
    container.style.cssText = `
      position: fixed;
      bottom: 120px;
      left: 50%;
      transform: translateX(-50%);
      width: 200px;
      height: 16px;
      background: rgba(0, 0, 0, 0.6);
      border: 2px solid #3a342a;
      border-radius: 8px;
      overflow: hidden;
      display: none;
      z-index: 100;
      pointer-events: none;
    `;

    const fill = document.createElement('div');
    fill.style.cssText = `
      width: 100%;
      height: 100%;
      background: linear-gradient(90deg, #8a7a4a, #c4b88a);
      transition: width 0.1s linear;
      border-radius: 6px;
    `;

    const label = document.createElement('div');
    label.style.cssText = `
      position: absolute;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
      color: #f0e8d8;
      font-family: 'Press Start 2P', monospace;
      font-size: 8px;
      text-shadow: 1px 1px 0 #000;
      pointer-events: none;
      white-space: nowrap;
    `;

    container.appendChild(fill);
    container.appendChild(label);
    document.body.appendChild(container);

    this.staminaBarUI = { container, fill, label };
  }

  /** Bind network event handlers. */
  private bindNetworkEvents(): void {
    const mp = this.config.multiplayerClient;
    if (!mp) return;

    // Mount state update from server
    const onState = (event: { snapshot: MountSnapshot }): void => {
      this.handleMountState(event.snapshot);
    };

    // Mount action error from server
    const onError = (event: { action: string; reason: string; cooldownMs?: number }): void => {
      this.handleMountError(event.action, event.reason, event.cooldownMs);
    };

    // Dismissal, which arrives as its OWN message carrying no mount state.
    //
    // This is the clearing path for `state.instanceId`, and it has to exist:
    // the flag is written in exactly one place (from a `MOUNT_STATE` snapshot)
    // and the server never sends a snapshot whose instanceId is null — it sends
    // this instead. Without this listener the flag outlives the mount, Z keeps
    // taking the dismiss branch for the rest of the session, and every later
    // summon is answered `no-mount`.
    const onDismissed = (event: { playerId: string }): void => {
      this.handleMountDismissed(event.playerId);
    };

    mp.on('mount_state', onState);
    mp.on('mount_error', onError);
    mp.on('mount_dismissed', onDismissed);

    // Kept so `dispose` removes THESE handlers. `off` with a different function
    // is a no-op, so the alternative is a listener per frontier entry.
    this.networkHandlers.push(
      { off: () => mp.off('mount_state', onState) },
      { off: () => mp.off('mount_error', onError) },
      { off: () => mp.off('mount_dismissed', onDismissed) },
    );
  }

  /** Bind Z-key input for summon/dismiss. */
  private bindInput(): void {
    if (typeof window === 'undefined') return;
    // Idempotent: rebinding without removing the previous listener is how one
    // keypress ends up running two handlers, each reading their own view of
    // `state.instanceId`.
    this.inputUnsubscribe?.();
    this.inputUnsubscribe = null;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!this.config.isEnabled()) return;

      if (e.key !== 'z' && e.key !== 'Z' && e.key !== 'y' && e.key !== 'Y') return;
      this.toggle();
    };

    window.addEventListener('keydown', handleKeyDown);
    this.inputUnsubscribe = () => window.removeEventListener('keydown', handleKeyDown);
  }

  /**
   * Summon or dismiss, from the SERVER's answer.
   *
   * ONE implementation, and both the Z key and the dev console's `/mount`
   * command call it. The branch used to live inside `bindInput`'s closure,
   * where no other caller could reach it — so the console command would have
   * had to re-derive "am I mounted?" from a second reading of the state, which
   * is how the two answers drift apart and one press ends up both answered and
   * ignored.
   *
   * `instanceId`, not `entityId`: the SERVER's id decides whether a press is a
   * summon or a dismiss. Reading the visual's id made the branch depend on a
   * prefab resolving, so a mounted player could press Z and send a second
   * summon.
   *
   * @returns which action was taken, for the caller to report.
   */
  /**
   * `disabled` is the mode gate (outside the frontier); `refused` is the system
   * up and answering no (in combat, on cooldown, no ports). They are different
   * answers to different questions, and collapsing them into one is how the
   * console ends up printing "disabled" for a mount the player could summon
   * again in three seconds.
   */
  toggle(): 'summon' | 'dismiss' | 'disabled' | 'refused' {
    if (!this.config.isEnabled()) return 'disabled';
    if (this.state.instanceId) {
      return this.requestDismiss() ? 'dismiss' : 'refused';
    }
    return this.requestSummon() ? 'summon' : 'refused';
  }

  /** Start the prediction update loop. */
  private startUpdateLoop(): void {
    const updateLoop = this.config.updateLoop;
    if (!updateLoop) return;
    this.updateUnsubscribe = updateLoop.onUpdate((dt: number) => this.update(dt));
  }

  /** Main update loop - runs at 60 Hz. */
  private update(dt: number): void {
    if (!this.config.isEnabled()) return;

    this.updateCooldowns(dt);
    this.updatePrediction(dt);
    this.updateStaminaBar();
    this.syncEntityTransform();
  }

  /** Update cooldown timers. */
  private updateCooldowns(dt: number): void {
    const dtMs = dt * 1000;

    if (this.state.summonCooldownMs > 0) {
      this.state.summonCooldownMs = Math.max(0, this.state.summonCooldownMs - dtMs);
    }
    if (this.state.dismissCooldownMs > 0) {
      this.state.dismissCooldownMs = Math.max(0, this.state.dismissCooldownMs - dtMs);
    }
  }

  /** Update client-side prediction. */
  private updatePrediction(dt: number): void {
    if (!this.state.entityId || !this.state.snapshot) return;

    const variantStats = this.state.variantId ? getMountVariantStats(this.state.variantId) : null;
    if (!variantStats) return;

    const now = performance.now();
    const timeSinceServerUpdate = now - this.lastServerTime;

    // If we haven't received a server update in a while, predict forward
    if (timeSinceServerUpdate > 100) {
      // Predict stamina
      if (this.state.isGalloping) {
        this.state.predictedStamina = Math.max(0, this.state.predictedStamina - variantStats.gallopStaminaCostPerSec * dt);
        if (this.state.predictedStamina <= 0) {
          // Auto-dismount on stamina depletion
          this.requestDismiss();
        }
      } else {
        this.state.predictedStamina = Math.min(variantStats.maxStamina, this.state.predictedStamina + variantStats.staminaRegenPerSec * dt);
      }

      // Predict position/rotation based on input
      // (Actual movement is driven by CharacterActorSystem; we just track stamina here)
    }
  }

  /**
   * Update stamina bar UI.
   *
   * Runs at 60 Hz off `startUpdateLoop()` for as long as the frontier is active
   * — and its guard (`state.snapshot`) never goes false again once the first
   * `MOUNT_STATE` lands, so this is per-frame for a whole session. Every write
   * below is a style/textContent mutation, which invalidates layout; doing it
   * unconditionally means paying that on all 60 frames of a second in which
   * stamina only changed twice. Compare against the LAST values written and
   * return early when nothing moved.
   */
  private updateStaminaBar(): void {
    if (!this.staminaBarUI || !this.state.snapshot) return;

    const variantStats = this.state.variantId ? getMountVariantStats(this.state.variantId) : null;
    if (!variantStats) return;

    const maxStamina = variantStats.maxStamina + (this.getGearStaminaBonus() || 0);
    const fraction = maxStamina > 0 ? this.state.predictedStamina / maxStamina : 0;
    const percent = Math.max(0, Math.min(1, fraction)) * 100;

    // The gradient is bucketed rather than continuous: only the bands below are
    // distinguishable, so a stamina change that stays inside a band is not a
    // rewrite.
    const gradient = fraction > 0.5
      ? 'linear-gradient(90deg, #8a7a4a, #c4b88a)'
      : fraction > 0.25
        ? 'linear-gradient(90deg, #c48a4a, #c4b88a)'
        : 'linear-gradient(90deg, #c44a4a, #c48a4a)';
    const label = `STAMINA ${Math.round(this.state.predictedStamina)}/${Math.round(maxStamina)}`;
    const display = this.state.instanceId ? 'block' : 'none';

    const last = this.staminaBarLast;
    if (last
      && last.percent === percent
      && last.label === label
      && last.display === display
      && last.gradient === gradient) {
      return;
    }
    this.staminaBarLast = { percent, label, display, gradient };

    this.staminaBarUI.fill.style.width = `${percent}%`;
    this.staminaBarUI.label.textContent = label;
    // Show/hide based on mounted state
    this.staminaBarUI.container.style.display = display;
    this.staminaBarUI.fill.style.background = gradient;
  }

  /** Sync the mount entity transform to the player's position every frame. */
  private syncEntityTransform(): void {
    if (!this.state.entityId) return;

    const entityManager = this.config.entityManager;
    const entityRenderer = this.config.entityRenderer;
    const playerModelSystem = this.config.playerModelSystem;
    if (!entityManager || !entityRenderer || !playerModelSystem) return;

    const entity = entityManager.getEntity(this.state.entityId);
    if (!entity) return;

    const playerPos = playerModelSystem.getLocalPlayerPosition();
    if (!playerPos) return;

    // The mount rides beneath the player: its origin tracks the player's capsule
    // centre so the rider offset puts the player's feet on the mount's back.
    entity.setPosition(playerPos);
    entityRenderer.syncEntity(entity);
  }

  /** Get stamina bonus from equipped gear. Sums each equipped gear's `staminaMax` modifier. */
  private getGearStaminaBonus(): number {
    if (!this.state.snapshot?.gear) return 0;
    let bonus = 0;
    for (const gearId of Object.values(this.state.snapshot.gear)) {
      if (gearId) {
        const gear = getMountGear(gearId);
        bonus += gear?.modifiers.staminaMax ?? 0;
      }
    }
    return bonus;
  }

  /** Handle incoming mount state from server. */
  private handleMountState(snapshot: MountSnapshot): void {
    this.lastServerTime = performance.now();
    this.state.snapshot = snapshot;
    this.state.variantId = snapshot.variantId;
    this.state.predictedStamina = snapshot.stamina;
    this.state.isGalloping = snapshot.isGalloping;
    this.state.summonCooldownMs = snapshot.summonCooldownMs;
    // THE MOUNTED FLAG, from the server's own instance id.
    //
    // Set here, before any visual exists, because this is what the Z key
    // branches on. Deriving it from `entityId` instead made the branch depend on
    // a prefab coming back from a promise, and a mount whose prefab failed never
    // mounted for the purposes of the key.
    this.state.instanceId = snapshot.instanceId ?? null;

    const hadVisual = !!this.state.entityId;
    const hasInstance = !!snapshot.instanceId;

    if (hasInstance && !hadVisual) {
      // Mount summoned - create visual
      this.createMountVisual(snapshot);
      // Put the rider on the mount: offset the local avatar above the mount origin.
      this.config.playerModelSystem?.setAvatarMountOffset?.({ x: 0, y: MOUNT_RIDER_OFFSET_Y, z: 0 });
      return;
    }
    if (!hasInstance) {
      // Server says no mount: the visual goes, and it is the only thing that goes.
      this.removeMountVisual();
      this.config.playerModelSystem?.setAvatarMountOffset?.(null);
      return;
    }
    this.updateMountVisual(snapshot);
  }

  /**
   * The server's answer to a dismiss: the mount is gone, and carries no state.
   *
   * Called only from the `mount_dismissed` listener, which is the ONLY place
   * `state.instanceId` is ever cleared. See the note in `bindNetworkEvents` for
   * why this listener cannot be omitted.
   */
  private handleMountDismissed(playerId: string): void {
    // The dismiss is broadcast to every client. Only the owner acts on it:
    // clearing a flag that belongs to another player's mount would leave the
    // owner looking unmounted while the server still has them riding.
    const localId = this.config.multiplayerClient?.playerId;
    if (localId && playerId && playerId !== localId) return;

    this.state.instanceId = null;
    this.state.snapshot = null;
    this.state.isGalloping = false;
    this.removeMountVisual();
    this.config.playerModelSystem?.setAvatarMountOffset?.(null);
  }

  /** Create mount visual from prefab. */
  private async createMountVisual(snapshot: MountSnapshot): Promise<void> {
    const variantStats = getMountVariantStats(snapshot.variantId);
    if (!variantStats) return;

    const playerModelSystem = this.config.playerModelSystem;
    const prefabSystem = this.config.prefabSystem;
    const physicsSystem = this.config.physicsSystem;
    if (!playerModelSystem || !prefabSystem || !physicsSystem) return;

    const playerPos = playerModelSystem.getLocalPlayerPosition();
    if (!playerPos) return;

    const position: Vector3 = { x: snapshot.position.x, y: snapshot.position.y, z: snapshot.position.z };

    try {
      const entity = await prefabSystem.create(variantStats.visualPrefab, position, snapshot.rotation);
      if (entity) {
        this.state.entityId = entity.id;
        this.state.predictedPosition = { ...position };
        this.state.predictedRotation = snapshot.rotation;

        // Make kinematic while mounted
        physicsSystem.setKinematic(entity.id, true);

        // Notify
        this.config.onMountSummoned?.(snapshot.variantId);
      }
    } catch (error) {
      getEngineLogger().error('MountSystem', 'Failed to create mount visual:', error);
    }
  }

  /** Remove mount visual. */
  private removeMountVisual(): void {
    if (this.state.entityId) {
      const entityManager = this.config.entityManager;
      if (entityManager) {
        entityManager.removeEntity(this.state.entityId);
      }
      this.state.entityId = null;
      this.state.predictedPosition = null;
      this.config.onMountDismissed?.();
    }
  }

  /** Update existing mount visual. */
  private updateMountVisual(snapshot: MountSnapshot): void {
    if (!this.state.entityId) return;

    this.state.predictedPosition = { x: snapshot.position.x, y: snapshot.position.y, z: snapshot.position.z };
    this.state.predictedRotation = snapshot.rotation;
  }

  /** Handle mount action error from server. */
  private handleMountError(action: string, reason: string, cooldownMs?: number): void {
    getEngineLogger().warn('MountSystem', `${action} refused: ${reason}`);
    this.config.onMountError?.(action, reason, cooldownMs);

    if (cooldownMs && cooldownMs > 0) {
      if (action === 'mount_summon') {
        this.state.summonCooldownMs = cooldownMs;
      } else if (action === 'mount_dismiss') {
        this.state.dismissCooldownMs = cooldownMs;
      }
    }
  }

  /**
   * Request mount summon from server.
   *
   * @returns true when the request was actually SENT. A refusal (in combat, on
   *   cooldown, no player position, no client) returns false, so a caller —
   *   the console command in particular — cannot report a success for a summon
   *   nobody sent.
   */
  private requestSummon(): boolean {
    // `instanceId` — the server's id — and NOT `entityId`, the visual's. Two
    // presses inside the cast window (before the prefab resolves) used to send
    // two summons, because the first one had not produced a visual yet.
    if (this.state.instanceId) return false;
    const combatLock = this.config.combatLock;
    if (combatLock && combatLock.isInCombat()) {
      this.config.onMountError?.('mount_summon', 'Cannot summon while in combat');
      return false;
    }
    if (this.state.summonCooldownMs > 0) {
      this.config.onMountError?.('mount_summon', 'Mount on cooldown', this.state.summonCooldownMs);
      return false;
    }

    const playerModelSystem = this.config.playerModelSystem;
    const multiplayerClient = this.config.multiplayerClient;
    if (!playerModelSystem || !multiplayerClient) return false;

    const playerPos = playerModelSystem.getLocalPlayerPosition();
    if (!playerPos) return false;

    // Use default variant for now; could be selected from UI later
    const variantId = DEFAULT_MOUNT_VARIANT;
    multiplayerClient.sendMountSummon(variantId, playerPos.x, playerPos.y, playerPos.z);

    // Start local cast animation
    this.state.isSummoning = true;
    this.state.summonCastProgress = 0;
    return true;
  }

  /** Request mount dismiss from server. */
  private requestDismiss(): boolean {
    if (!this.state.instanceId) return false; // Not mounted
    const multiplayerClient = this.config.multiplayerClient;
    if (!multiplayerClient) return false;
    multiplayerClient.sendMountDismiss();
    return true;
  }

  /** Request gear equip. */
  equipGear(gearId: string, slot: MountGearSlot): void {
    const multiplayerClient = this.config.multiplayerClient;
    if (!multiplayerClient) return;
    multiplayerClient.sendMountGearEquip(gearId, slot);
  }

  /** Request gear unequip. */
  unequipGear(slot: MountGearSlot): void {
    const multiplayerClient = this.config.multiplayerClient;
    if (!multiplayerClient) return;
    multiplayerClient.sendMountGearUnequip(slot);
  }

  /** Set gallop state (called by input handler). */
  setGalloping(galloping: boolean): void {
    this.state.isGalloping = galloping;
    if (this.state.snapshot) {
      // Send gallop state to server
      // (In a full implementation, this would be a separate network message)
    }
  }

  /**
   * Check if currently mounted.
   *
   * `instanceId`, the server's answer — the same flag the Z key reads, and the
   * one that is true even before the prefab has resolved. `isMounted()` used to
   * read the visual's id, so it could report `false` for a mounted player during
   * the cast, or forever if the visual never arrived.
   */
  isMounted(): boolean {
    return !!this.state.instanceId;
  }

  /**
   * Summon explicitly. False when the system is disabled, already mounted, in
   * combat, on cooldown, or missing the ports it needs.
   *
   * Public because the dev console's `/mount summon` must reach the SAME guard
   * chain the Z key does. A console command that bypassed the combat lock would
   * be a mount you can summon inside a fight while the key refuses to — and a
   * caller that cannot tell "summoned" from "refused" prints a success line for
   * a mount the server is about to reject.
   */
  summon(): boolean {
    if (!this.config.isEnabled()) return false;
    if (this.state.instanceId) return false;
    return this.requestSummon();
  }

  /** Dismiss explicitly. False when there is nothing to dismiss. */
  dismiss(): boolean {
    if (!this.config.isEnabled()) return false;
    if (!this.state.instanceId) return false;
    return this.requestDismiss();
  }

  /** Get current mount variant. */
  getVariant(): MountVariantId | null {
    return this.state.variantId;
  }

  /** Get current stamina. */
  getStamina(): number {
    return this.state.predictedStamina;
  }

  /** Get max stamina (including gear bonuses). */
  getMaxStamina(): number {
    const variantStats = this.state.variantId ? getMountVariantStats(this.state.variantId) : null;
    if (!variantStats) return 0;
    return variantStats.maxStamina + this.getGearStaminaBonus();
  }

  /** Get summon cooldown remaining (ms). */
  getSummonCooldown(): number {
    return this.state.summonCooldownMs;
  }

  /** Get dismiss cooldown remaining (ms). */
  getDismissCooldown(): number {
    return this.state.dismissCooldownMs;
  }

  /** Dispose the system. */
  dispose(): void {
    // ALL THREE subscriptions, each by its own handle. This used to remove one
    // of them and fake the third: `updateUnsubscribe` covered the prediction
    // loop, the Z listener had been overwritten in that same field, and the
    // network handlers were "unbound" with fresh arrows that matched nothing.
    this.updateUnsubscribe?.();
    this.updateUnsubscribe = null;
    this.inputUnsubscribe?.();
    this.inputUnsubscribe = null;
    for (const binding of this.networkHandlers) {
      binding.off();
    }
    this.networkHandlers = [];

    this.removeMountVisual();

    if (this.staminaBarUI) {
      this.staminaBarUI.container.remove();
      this.staminaBarUI = null;
    }
    this.staminaBarLast = null;

    // Cleared, so `getCapabilities().usesSystemContext` stops claiming a context
    // this instance no longer holds — and so a later `bindPorts` cannot read a
    // stale one as "already initialised".
    this.systemContext = null;
  }
}
