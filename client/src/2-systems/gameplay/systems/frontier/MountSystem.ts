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
import type { MountSnapshot, MountVariantId, MountVariantStats, MountGearSlot } from '@shared/contracts/gameplay/frontier-mounts';
import { getMountVariantStats, DEFAULT_MOUNT_VARIANT, MOUNT_SUMMON_CONFIG } from '@shared/contracts/gameplay/frontier-mounts';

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
  off(event: 'mount_state', handler: (...args: unknown[]) => void): void;
  off(event: 'mount_error', handler: (...args: unknown[]) => void): void;
}

/** Adapter for update loop (replaces GameLoop from layer 4). */
interface UpdateLoopAdapter {
  onUpdate: (callback: (dt: number) => void) => () => void;
}

/** Internal mount state. */
interface MountState {
  /** Mount entity ID. */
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
  private updateUnsubscribe: (() => void) | null = null;
  private lastServerTime = 0;
  private lastPredictionTime = 0;

  constructor(config: MountSystemConfig) {
    this.config = config;
  }

  /** Bind or re-bind the system ports with real dependencies. */
  bindPorts(config: MountSystemConfig): void {
    // If already initialized, dispose first
    if (this.systemContext) {
      this.dispose();
    }
    this.config = config;
    // Re-initialize with new config
    if (this.systemContext) {
      this.init(this.systemContext);
    }
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    this.createStaminaBarUI();
    this.bindNetworkEvents();
    this.bindInput();
    this.startUpdateLoop();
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
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: true,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: this.state.entityId ? 'mounted' : 'unmounted',
      variant: this.state.variantId,
      stamina: this.state.predictedStamina,
      isGalloping: this.state.isGalloping,
      summonCooldownMs: this.state.summonCooldownMs,
      dismissCooldownMs: this.state.dismissCooldownMs,
      metrics: {
        hasEntity: !!this.state.entityId,
        predictedPosition: this.state.predictedPosition,
        serverSnapshot: this.state.snapshot,
      },
    };
  }

  /** Create the stamina bar UI element. */
  private createStaminaBarUI(): void {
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
    mp.on('mount_state', (event: { snapshot: MountSnapshot }) => {
      this.handleMountState(event.snapshot);
    });

    // Mount action error from server
    mp.on('mount_error', (event: { action: string; reason: string; cooldownMs?: number }) => {
      this.handleMountError(event.action, event.reason, event.cooldownMs);
    });
  }

  /** Bind Z-key input for summon/dismiss. */
  private bindInput(): void {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!this.config.isEnabled()) return;
      if (e.key !== 'z' && e.key !== 'Z') return;

      // Prevent default only when we handle it
      if (this.state.entityId) {
        // Dismiss if mounted
        this.requestDismiss();
      } else {
        // Summon if not mounted
        this.requestSummon();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    this.updateUnsubscribe = () => window.removeEventListener('keydown', handleKeyDown);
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

  /** Update stamina bar UI. */
  private updateStaminaBar(): void {
    if (!this.staminaBarUI || !this.state.snapshot) return;

    const variantStats = this.state.variantId ? getMountVariantStats(this.state.variantId) : null;
    if (!variantStats) return;

    const maxStamina = variantStats.maxStamina + (this.getGearStaminaBonus() || 0);
    const fraction = maxStamina > 0 ? this.state.predictedStamina / maxStamina : 0;

    this.staminaBarUI.fill.style.width = `${Math.max(0, Math.min(1, fraction)) * 100}%`;
    this.staminaBarUI.label.textContent = `STAMINA ${Math.round(this.state.predictedStamina)}/${Math.round(maxStamina)}`;

    // Show/hide based on mounted state
    this.staminaBarUI.container.style.display = this.state.entityId ? 'block' : 'none';

    // Color based on fraction
    if (fraction > 0.5) {
      this.staminaBarUI.fill.style.background = 'linear-gradient(90deg, #8a7a4a, #c4b88a)';
    } else if (fraction > 0.25) {
      this.staminaBarUI.fill.style.background = 'linear-gradient(90deg, #c48a4a, #c4b88a)';
    } else {
      this.staminaBarUI.fill.style.background = 'linear-gradient(90deg, #c44a4a, #c48a4a)';
    }
  }

  /** Sync the mount entity transform to predicted position. */
  private syncEntityTransform(): void {
    if (!this.state.entityId || !this.state.predictedPosition) return;

    const entityManager = this.config.entityManager;
    const physicsSystem = this.config.physicsSystem;
    if (!entityManager || !physicsSystem) return;

    const entity = entityManager.getEntity(this.state.entityId);
    if (!entity) return;

    // Update position if it differs significantly
    const currentPos = physicsSystem.getPosition(this.state.entityId);
    if (currentPos) {
      const dx = currentPos.x - this.state.predictedPosition.x;
      const dz = currentPos.z - this.state.predictedPosition.z;
      if (dx * dx + dz * dz > 0.01) {
        physicsSystem.setPosition(this.state.entityId, this.state.predictedPosition);
      }
    }

    // Sync rotation
    // (Rotation is handled by CharacterActorSystem for the player; mount follows)
  }

  /** Get stamina bonus from equipped gear. */
  private getGearStaminaBonus(): number {
    if (!this.state.snapshot?.gear) return 0;
    let bonus = 0;
    for (const gearId of Object.values(this.state.snapshot.gear)) {
      if (gearId) {
        // In a full implementation, we'd look up the gear stats
        // For now, just return a placeholder
        bonus += 10;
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

    const hadEntity = !!this.state.entityId;
    const hasEntity = !!snapshot.instanceId;

    if (!hadEntity && hasEntity) {
      // Mount summoned - create visual
      this.createMountVisual(snapshot);
    } else if (hadEntity && !hasEntity) {
      // Mount dismissed - remove visual
      this.removeMountVisual();
    } else if (hadEntity && hasEntity) {
      // Update existing mount
      this.updateMountVisual(snapshot);
    }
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
      console.error('[MountSystem] Failed to create mount visual:', error);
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
    console.warn(`[MountSystem] ${action} refused: ${reason}`);
    this.config.onMountError?.(action, reason, cooldownMs);

    if (cooldownMs && cooldownMs > 0) {
      if (action === 'mount_summon') {
        this.state.summonCooldownMs = cooldownMs;
      } else if (action === 'mount_dismiss') {
        this.state.dismissCooldownMs = cooldownMs;
      }
    }
  }

  /** Request mount summon from server. */
  private requestSummon(): void {
    if (this.state.entityId) return; // Already mounted
    const combatLock = this.config.combatLock;
    if (combatLock && combatLock.isInCombat()) {
      this.config.onMountError?.('mount_summon', 'Cannot summon while in combat');
      return;
    }
    if (this.state.summonCooldownMs > 0) {
      this.config.onMountError?.('mount_summon', 'Mount on cooldown', this.state.summonCooldownMs);
      return;
    }

    const playerModelSystem = this.config.playerModelSystem;
    const multiplayerClient = this.config.multiplayerClient;
    if (!playerModelSystem || !multiplayerClient) return;

    const playerPos = playerModelSystem.getLocalPlayerPosition();
    if (!playerPos) return;

    // Use default variant for now; could be selected from UI later
    const variantId = DEFAULT_MOUNT_VARIANT;
    multiplayerClient.sendMountSummon(variantId, playerPos.x, playerPos.y, playerPos.z);

    // Start local cast animation
    this.state.isSummoning = true;
    this.state.summonCastProgress = 0;
  }

  /** Request mount dismiss from server. */
  private requestDismiss(): void {
    if (!this.state.entityId) return; // Not mounted
    const multiplayerClient = this.config.multiplayerClient;
    if (!multiplayerClient) return;
    multiplayerClient.sendMountDismiss();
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

  /** Check if currently mounted. */
  isMounted(): boolean {
    return !!this.state.entityId;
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
    this.updateUnsubscribe?.();
    this.updateUnsubscribe = null;

    this.removeMountVisual();

    if (this.staminaBarUI) {
      this.staminaBarUI.container.remove();
      this.staminaBarUI = null;
    }

    // Unbind network events
    const mp = this.config.multiplayerClient;
    if (mp) {
      mp.off('mount_state', () => {});
      mp.off('mount_error', () => {});
    }
  }
}