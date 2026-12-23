/**
 * PlayerModelSystem (NEXUS ENGINE - Hardened)
 *
 * Spawns and synchronises low-poly PS1-style player models for all players.
 */

import * as THREE from 'three';
import { Entity, Vector3 } from '../../../1-kernel/core/Entity';
import { setRaycastLayersRecursive } from '../../../1-kernel/core/RaycastLayers';
import { gameBus } from '../../../1-kernel/core/EventBus';
import type { SystemCapabilities, SystemContext } from '../../../1-kernel/core/SystemContract';
import {
  avatarRootOffsetY,
  AvatarAppearance,
  AvatarAppearanceInput,
  AvatarRig,
  createAvatarGroup,
  disposeAvatarGroup,
  normalizeAvatarAppearance,
  setAvatarCosmeticProduct,
  setAvatarEquippedItem,
} from './AvatarBuilder';
import { ReplicatedPlayerState } from './ReplicatedPlayerState';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

type CharacterDashboardPanel = { sync(): void; getElement(): HTMLElement; destroy(): void };
type CharacterDashboardSource = any;
type StatusMovementModifier = any;

// ─── Emote pose channel (W1.3) ─────────────────────────────────────────────
//
// Valid emote IDs and their target bone rotations (radians). Unknown IDs are
// rejected by `playEmote` so the wire cannot freeze a rig on a half-pose.
interface EmoteBoneTarget {
  readonly rightArm?: { x: number; y: number; z: number };
  readonly leftArm?: { x: number; y: number; z: number };
  readonly rightLeg?: { x: number; y: number; z: number };
  readonly leftLeg?: { x: number; y: number; z: number };
  readonly torso?: { x: number; y: number; z: number };
  readonly head?: { x: number; y: number; z: number };
}

interface EmotePose {
  readonly bones: EmoteBoneTarget;
  /** Seconds to blend in from rest pose. */
  readonly blendInSeconds: number;
  /** Seconds to blend out to rest pose after expiry. */
  readonly blendOutSeconds: number;
}

const EMOTE_BLEND_IN_SECONDS = 0.1;
const EMOTE_BLEND_OUT_SECONDS = 0.1;

const VALID_EMOTES: ReadonlyMap<string, EmotePose> = new Map([
  [
    'wave',
    {
      bones: {
        rightArm: { x: 0, y: 0, z: 2.2 },
      },
      blendInSeconds: EMOTE_BLEND_IN_SECONDS,
      blendOutSeconds: EMOTE_BLEND_OUT_SECONDS,
    },
  ],
  [
    'sit',
    {
      bones: {
        leftLeg: { x: -1.2, y: 0, z: 0 },
        rightLeg: { x: -1.2, y: 0, z: 0 },
      },
      blendInSeconds: EMOTE_BLEND_IN_SECONDS,
      blendOutSeconds: EMOTE_BLEND_OUT_SECONDS,
    },
  ],
  [
    'salute',
    {
      bones: {
        rightArm: { x: -1.4, y: 0, z: 0 },
      },
      blendInSeconds: EMOTE_BLEND_IN_SECONDS,
      blendOutSeconds: EMOTE_BLEND_OUT_SECONDS,
    },
  ],
  [
    'dance',
    {
      bones: {
        leftArm: { x: 0, y: 0, z: -1.8 },
        rightArm: { x: 0, y: 0, z: 1.8 },
      },
      blendInSeconds: EMOTE_BLEND_IN_SECONDS,
      blendOutSeconds: EMOTE_BLEND_OUT_SECONDS,
    },
  ],
  // The remaining server-broadcast poses. These were in the wire vocabulary
  // (`AvatarEmoteId`) but rejected here, so `/point`, `/lean` and `/kneel`
  // arrived and silently did nothing.
  [
    'point',
    {
      bones: { rightArm: { x: -1.5, y: 0, z: 0 } },
      blendInSeconds: EMOTE_BLEND_IN_SECONDS,
      blendOutSeconds: EMOTE_BLEND_OUT_SECONDS,
    },
  ],
  [
    'lean',
    {
      bones: {
        torso: { x: 0.35, y: 0, z: 0 },
        head: { x: -0.2, y: 0, z: 0 },
        leftArm: { x: -0.3, y: 0, z: 0.4 },
      },
      blendInSeconds: EMOTE_BLEND_IN_SECONDS,
      blendOutSeconds: EMOTE_BLEND_OUT_SECONDS,
    },
  ],
  [
    'kneel',
    {
      bones: {
        leftLeg: { x: -0.5, y: 0, z: 0 },
        rightLeg: { x: -0.5, y: 0, z: 0 },
        torso: { x: 0.15, y: 0, z: 0 },
      },
      blendInSeconds: EMOTE_BLEND_IN_SECONDS,
      blendOutSeconds: EMOTE_BLEND_OUT_SECONDS,
    },
  ],
  // RP emotes (`EmoteId` in shared contracts). `beg`/`pray` are the vocation
  // poses; `cheer` is the celebratory arm raise; `campfire` is the seated
  // fireside pose (the fire itself is a pooled prop, not part of the rig).
  [
    'beg',
    {
      bones: {
        leftLeg: { x: -0.5, y: 0, z: 0 },
        rightLeg: { x: -0.5, y: 0, z: 0 },
        rightArm: { x: -1.0, y: 0, z: -0.35 },
        leftArm: { x: -1.0, y: 0, z: 0.35 },
        torso: { x: 0.3, y: 0, z: 0 },
        head: { x: 0.35, y: 0, z: 0 },
      },
      blendInSeconds: EMOTE_BLEND_IN_SECONDS,
      blendOutSeconds: EMOTE_BLEND_OUT_SECONDS,
    },
  ],
  [
    'pray',
    {
      bones: {
        leftLeg: { x: -0.5, y: 0, z: 0 },
        rightLeg: { x: -0.5, y: 0, z: 0 },
        rightArm: { x: -0.7, y: 0, z: -0.55 },
        leftArm: { x: -0.7, y: 0, z: 0.55 },
        torso: { x: 0.2, y: 0, z: 0 },
        head: { x: 0.4, y: 0, z: 0 },
      },
      blendInSeconds: EMOTE_BLEND_IN_SECONDS,
      blendOutSeconds: EMOTE_BLEND_OUT_SECONDS,
    },
  ],
  [
    'cheer',
    {
      bones: {
        leftArm: { x: 0, y: 0, z: -2.7 },
        rightArm: { x: 0, y: 0, z: 2.7 },
        head: { x: -0.25, y: 0, z: 0 },
      },
      blendInSeconds: EMOTE_BLEND_IN_SECONDS,
      blendOutSeconds: EMOTE_BLEND_OUT_SECONDS,
    },
  ],
  [
    'campfire',
    {
      bones: {
        leftLeg: { x: -1.2, y: 0, z: 0 },
        rightLeg: { x: -1.2, y: 0, z: 0 },
        torso: { x: 0.12, y: 0, z: 0 },
      },
      blendInSeconds: EMOTE_BLEND_IN_SECONDS,
      blendOutSeconds: EMOTE_BLEND_OUT_SECONDS,
    },
  ],
]);

const EMOTE_MOVE_CANCEL_SPEED_MS = 0.5; // planar m/s above which an emote is cancelled


interface PlayerModelEntityManagerAdapter {
  createEntity(type: string, initialData?: { position?: Vector3; rotation?: Vector3 }): Entity;
  destroyEntity(entity: Entity): void;
  markPlayerPhaseReady?: (playerId: string, phase: import('../../../1-kernel/core/EntityManager').PlayerInitPhase) => void;
}

interface PlayerModelRendererAdapter {
  syncEntity(entity: Entity): void;
  getMeshForEntity?(entityId: string): THREE.Object3D | undefined;
}

interface PlayerModelStateStoreAdapter {
  set(path: string, value: unknown): void;
  get(path: string): unknown;
  subscribe(path: string, callback: (next: unknown, prev: unknown) => void): () => void;
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface NetworkPlayerPayload {
  id?: string;
  type?: string;
  prefabId?: string;
  archetype?: string;
  position?: Vector3;
  rotation?: Vector3;
  velocity?: Vector3;
  isCrouching?: boolean;
  isAirborne?: boolean;
  health?: number;
  dead?: boolean;
  name?: string;
  statusMovementModifier?: StatusMovementModifier;
  /**
   * Authoritative equipment. Previously absent from this interface entirely,
   * which is why no remote avatar ever showed a weapon: the field was on the
   * wire, `MultiplayerClient` read it for `inventory_state_sync`, and the array
   * stopped there.
   */
  equipment?: string[];
  /** The server's notion of which slot is active. Wins over `equipment[0]`. */
  activeWeaponId?: string;
  /** Persistent RP emote state (sent only while non-`'none'`). */
  emoteId?: string;
  raceId?: string;
  vocationId?: string;
  wantedLevel?: number;
}

export interface RemoteNameplateTarget {
  readonly playerId: string;
  readonly name: string;
  readonly dead: boolean;
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly headHeight: number;
  /** Vocation nametag prefix data (`[Büttel]`), from the replicated state. */
  readonly vocationId?: string;
  readonly emoteId?: string | null;
  readonly wantedLevel?: number;
}

function vectorDistance(left: Vector3, right: Vector3): number {
  return Math.hypot(left.x - right.x, left.y - right.y, left.z - right.z);
}

function rotationDistance(left: Vector3, right: Vector3): number {
  return Math.max(
    Math.abs(left.x - right.x),
    Math.abs(left.y - right.y),
    Math.abs(left.z - right.z),
  );
}

interface BufferedRemoteSnapshot {
  position: Vector3;
  rotation: Vector3;
  dead: boolean;
  /**
   * The SERVER's stamp for this snapshot.
   *
   * Kept for diagnostics and for ordering-of-record on the wire. It is NOT a
   * deadline, and using it as one is what froze every remote avatar: the server
   * stamps `Date.now()` on its own machine (real epoch, ~1.79e12), while this
   * client's `Engine.time.now()` and `Date.now()` are both pinned to 0 by the
   * determinism shim, so `snapshotTimestamp <= now - 50` could never hold for a
   * single snapshot that ever arrived. The buffer filled to its cap of 8, lost
   * the oldest entry of every burst, and never drained — the wire moved, the
   * rendered avatar did not.
   */
  timestamp: number;
  /**
   * Local arrival time, on a clock that ADVANCES and belongs to THIS machine.
   *
   * The interpolation delay is a statement about local time — "hold each
   * snapshot for 50 ms before rendering it" — so it must be measured from
   * arrival rather than compared against a remote clock. Two machines' wall
   * clocks are never something this buffer can safely subtract, and the shimmed
   * one here is not a wall clock at all.
   */
  arrivedAtMs: number;
  /**
   * Local push counter, strictly increasing, so the "never queue an older
   * snapshot after a newer one" guard cannot depend on either clock.
   */
  seq: number;
}

/**
 * A monotonic, machine-local clock in milliseconds.
 *
 * `Engine.time.now()` is the deterministic SIM clock and, with the shim
 * installed as it is, is pinned to 0; `Date.now()` is patched to the same
 * value. Neither can measure elapsed wall time. `performance.now()` is neither
 * patched nor epoch-based, and is monotonic across NTP steps and suspend — which
 * is exactly the property an interpolation delay needs. Used only for timing
 * this buffer; never in a simulation path.
 */
function localMonotonicMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/** Strictly increasing id for buffered snapshots — the ordering key of the queue. */
let bufferedSnapshotSeq = 0;

type PlayerModelBindingState = 'pending' | 'initializing' | 'bound';

interface EntityRegistryEntry {
  playerId: string;
  entityId: string;
  state: PlayerModelBindingState;
  lastSeenAt: number;
}

interface PlayerRecord {
  entity: Entity;
  prevPos: Vector3;
  prevRot: Vector3;
  targetPos: Vector3;
  targetRot: Vector3;
  alpha: number;
  dead: boolean;
  /** Current death tip-over angle (radians, 0 = upright). Damped toward π/2
   *  while dead in `update()` — the fall is an animation, not a teleport. */
  deathTipAngle: number;
  lastVisualX: number;
  lastVisualZ: number;
  animationTime: number;
  statusMovementModifier: StatusMovementModifier | null;
  isCrouching: boolean;
  isAirborne: boolean;
  emoteId: string | null;
  emoteUntilMs: number;
  emoteBlendStartMs: number;
  /** Replicated RP identity for nametags; undefined until the server sends it. */
  raceId: string | undefined;
  vocationId: string | undefined;
  wantedLevel: number;
  /** Measured once at spawn; `Box3.setFromObject` per nameplate frame would
   *  traverse ~50 meshes per player per frame for a constant. */
  headHeightCache: number;
  /** Non-rig detail meshes (fingers, face, hair…) hidden beyond LOD tier 0. */
  lodDetailMeshes: THREE.Mesh[];
  lodTier: number;
  lodFrame: number;
  pendingSnapshots: BufferedRemoteSnapshot[];
  /**
   * `seq` of the last buffered snapshot handed to the interpolator.
   *
   * A local counter, deliberately. This guard was previously the server's stamp
   * against the last server stamp, which was sound while the server's clock was
   * monotonic — but it is a clock this client does not own, its value starts at
   * 0, and a server restart would send it backwards and stall every avatar in
   * the room from then on with no error. A counter is monotonic by construction
   * and belongs to the reader.
   */
  lastQueuedSnapshotSeq: number;
  lastSeenSnapshotTimestamp: number;
  /**
   * The `replicatedInstance` handed to `NetworkSyncSystem.bindRemotePlayer`.
   *
   * Owned by this record, created once at spawn, and handed over rather than
   * registered from here: `PlayerModelSystem` is in 2-systems and the binding
   * lives in 3-network, so the call goes out through `syncRemotePlayerBindings`
   * with a narrow callback rather than this system importing the network layer.
   *
   * `applyReplicatedState` writes into it; `PlayerModelSystem` reads it to
   * decide when the held-item mesh needs rebuilding.
   */
  replicatedState: ReplicatedPlayerState;
  /** Equipment signature the mesh was last built for, so we rebuild on change only. */
  renderedEquipmentId: string;
}

const DEAD_COLOR           = 0x555555;
const WALK_SPEED_THRESHOLD = 0.08;
const WALK_SPEED_NORMALIZER = 3.5;
const LIMB_SWING_FREQUENCY = 8;
const ARM_SWING_AMPLITUDE = 0.55;
const LEG_SWING_AMPLITUDE = 0.7;
const LIMB_RESET_SPEED = 10;
const CROUCH_BLEND_SPEED = 12;
const CROUCH_TORSO_DROP = 0.22;
const CROUCH_HEAD_DROP = 0.28;
const CROUCH_ARM_DROP = 0.14;
const CROUCH_LEG_BEND = 0.45;
const CROUCH_ARM_BEND = 0.18;
const AIRBORNE_BLEND_SPEED = 10;
const AIRBORNE_ARM_RAISE = 0.35;
const AIRBORNE_LEG_TUCK = 0.28;
const LOBBY_LOCAL_APPEARANCE_PATH = 'lobby.localPlayer.appearance';
const LEGACY_LOCAL_APPEARANCE_PATH = 'player.local.appearance';
const REMOTE_POSITION_DEADBAND = 0.035;
const REMOTE_ROTATION_DEADBAND = 0.02;
const REMOTE_IDLE_VELOCITY_EPSILON = 0.05;
const REMOTE_STALE_PRUNE_MS = 2000;

// ─── PlayerModelSystem ───────────────────────────────────────────────────────

export class PlayerModelSystem implements CharacterDashboardSource {
  private readonly resolveParent: () => THREE.Object3D;
  private entityManager:  PlayerModelEntityManagerAdapter;
  private entityRenderer: PlayerModelRendererAdapter;
  private stateManager:   PlayerModelStateStoreAdapter;
  private systemContext:  SystemContext | null = null;

  private localPlayerId:  string = '';
  private localPlayerEntity: Entity | null = null;
  private localAvatarGroup: THREE.Group | null = null;
  private localEquippedItemId: string | null = null;
  private localAvatarVisible = false;
  private localAppearance: AvatarAppearance = normalizeAvatarAppearance();
  private localCosmeticProductId: string | null = null;
  private characterDashboardPanel: CharacterDashboardPanel | null = null;
  private players:        Map<string, PlayerRecord> = new Map();
  private playerGroups:   Map<string, THREE.Group>  = new Map();
  private readonly entityRegistry: Map<string, EntityRegistryEntry> = new Map();
  private appearanceUnsubs: Map<string, () => void> = new Map();
  private localAppearanceUnsub: (() => void) | null = null;
  /** Local death visual state, driven by LOCAL_PLAYER_DEAD_CHANGED (emitted by
   *  LocalPlayerBootstrapCoordinator.setLocalPlayerDead, the single funnel all
   *  death/respawn paths write through). Mirrors the remote records' `dead`. */
  private localAvatarDead = false;
  private localDeathTipAngle = 0;
  private localDeadUnsub: (() => void) | null = null;
  private localAvatarAnimationTime = 0;
  private localAvatarLastX = 0;
  private localAvatarLastZ = 0;
  private localAvatarMotionInitialized = false;
  private localPresentationMovementState = { isCrouching: false, isAirborne: false };
  /** ALT aim pitch offset applied to the upper torso in local bone space (radians). */
  private localAimPitch = 0;
  /** ALT aim yaw offset applied to the upper torso in local bone space (radians). */
  private localAimYaw = 0;
  /** Blend weight for the aim offset (0 = none, 1 = full). */
  private localAimWeight = 0;
  /** Offset applied to the local avatar's visual position when mounted. Null when not mounted. */
  private avatarMountOffset: { x: number; y: number; z: number } | null = null;
  /**
   * Players pruned since the last `releaseRemotePlayerBindings` call.
   *
   * The network layer's binding map is keyed by player id and outlives this
   * system's records, so a prune has to be reported upward or the sync system
   * keeps a destroyed entity alive as a replication target. Collected during
   * the prune loop and drained by the coordinator.
   */
  private readonly staleBindingPlayerIds: Set<string> = new Set();
  private lastUpdateDt = 1 / 60;
  private snapshotInterpolationDelayMs = 50;
  private expectedSnapshotIntervalMs = 1000 / 60;
  private readonly INTERP_SPEED = 8;

  constructor(
    scene: THREE.Object3D,
    entityManager: PlayerModelEntityManagerAdapter,
    entityRenderer: PlayerModelRendererAdapter,
    stateManager: PlayerModelStateStoreAdapter,
    entityRoot?: THREE.Group,
    /**
     * Resolves the LIVE parent for every mesh this system adds or removes.
     *
     * The boot-time `entityRoot` reference is detached by `replaceSceneRoot` on
     * every editor→play and play→editor transition (the mounted clone keeps the
     * name; the held reference does not). Without this, every model added after
     * the first transition lands in a detached group: present in the ECS, absent
     * from the viewport — the same shape as the 2026-10-29 `EntityRenderer`
     * rebind, one system over.
     */
    resolveParent?: () => THREE.Object3D,
  ) {
    this.entityManager  = entityManager;
    this.entityRenderer  = entityRenderer;
    this.stateManager   = stateManager;
    this.resolveParent  = resolveParent ?? (() => entityRoot ?? scene);
    this.localAppearance = this.readPendingLocalAppearance();
    this.bindLocalAppearanceSubscription();
    this.localDeadUnsub = gameBus.on('LOCAL_PLAYER_DEAD_CHANGED', ({ dead }) => {
      this.localAvatarDead = dead;
      this._applyLocalDeadTint(dead);
    });
  }

  /** The live group player meshes belong under. Never the detached boot root. */
  private parent(): THREE.Object3D {
    return this.resolveParent();
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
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
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: 'ok',
      active: true,
      metrics: {
        trackedPlayers: this.players.size,
        activeModels: this.playerGroups.size,
        // Groups that are actually in the scene graph AND not flagged hidden.
        // `activeModels` counts the same groups and is therefore NOT a
        // visibility number — reading it as one is what made the multiplayer
        // diagnosis subtract a phantom local avatar from it.
        visibleModels: this.countVisibleGroups(),
        localPlayerId: this.localPlayerId || null,
        localPlayerEntityId: this.localPlayerEntity?.id ?? null,
        localAvatarVisible: this.localAvatarVisible,
        hasSystemContext: this.systemContext !== null,
        entityRegistrySize: this.entityRegistry.size,
        samplePlayerIds: [...this.players.keys()].slice(0, 12),
        // World position per tracked player, so the diagnosis can say HOW FAR
        // the partner is instead of only that nothing is drawn.
        samplePlayerPositions: this.collectPlayerPositions(),
      },
      localAppearance: this.localAppearance,
      localPresentationMovementState: { ...this.localPresentationMovementState },
    };
  }

  /**
   * Remote avatar groups that are in the scene AND not hidden.
   *
   * Deliberately counts `playerGroups` and nothing else. The local avatar lives
   * in its own group outside this map, so a caller that wants to know "how many
   * partners are on screen" must not subtract one: doing so turned a healthy
   * two-player session into a permanent "0 of 1 remote avatars visible".
   */
  private countVisibleGroups(): number {
    let visible = 0;
    for (const group of this.playerGroups.values()) {
      if (group.visible && group.parent === this.parent()) visible += 1;
    }
    return visible;
  }

  private collectPlayerPositions(): Record<string, { x: number; y: number; z: number }> {
    const result: Record<string, { x: number; y: number; z: number }> = {};
    for (const [playerId, record] of this.players.entries()) {
      const position = record.entity.getPosition();
      result[playerId] = { x: position.x, y: position.y, z: position.z };
    }
    return result;
  }

  getMovementDebugStates(): Array<any> {
    return [...this.players.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([playerId, record]) => ({
        playerId,
        entityId: record.entity.id,
        networkEntityId: playerId,
        currentPosition: record.entity.getPosition(),
        movementIntent: null,
        isCrouching: record.isCrouching,
        isAirborne: record.isAirborne,
        animationState: {
          crouching: record.isCrouching,
          airborne: record.isAirborne,
        },
        statusMovementModifier: record.statusMovementModifier,
        derivedStatusMovementModifier: null,
        debugStatusMovementModifier: null,
        effectiveStatusMovementModifier: record.statusMovementModifier,
      }));
  }

  getLocalPresentationMovementState(): { isCrouching: boolean; isAirborne: boolean } {
    return { ...this.localPresentationMovementState };
  }

  setLocalPlayerId(id: string): void {
    if (id && this.players.has(id)) {
      this.removePlayer(id);
    }
    this.localPlayerId = id;
    this.localAppearance = this.readPendingLocalAppearance();
    this.bindLocalAppearanceSubscription();
    this.persistLocalAppearance();
    this.characterDashboardPanel?.sync();
  }

  bindLocalPlayerEntity(entity: Entity | null): void {
    this.localPlayerEntity = entity;
    if (!entity) {
      this.disposeLocalAvatarGroup();
      this.localAvatarMotionInitialized = false;
      this.characterDashboardPanel?.sync();
      return;
    }

    if (entity.hasComponent('render')) {
      entity.removeComponent('render');
      this.entityRenderer.syncEntity(entity);
    }

    this.rebuildLocalAvatarGroup();
    if (this.localPlayerId) {
      this.entityManager.markPlayerPhaseReady?.(this.localPlayerId, 'avatar');
    }
    this.characterDashboardPanel?.sync();
  }

   setLocalAvatarVisible(visible: boolean): void {
     this.localAvatarVisible = visible;
     if (this.localAvatarGroup) {
       this.localAvatarGroup.visible = visible;
       // Free-look body visibility must not use a blunt `.visible = false`
       // toggle, because that also disables shadow casting (three.js shadow
       // pass honours `mesh.visible`). Keep meshes visible and rely on camera
       // layers / head-culling instead; only the group's overall flag changes.
       this.localAvatarGroup.traverse((obj: any) => {
         if (obj && obj.isMesh) {
           obj.castShadow = true;
           obj.receiveShadow = true;
         }
       });
     }
     this.characterDashboardPanel?.sync();
   }

   setFreeLookActive(enabled: boolean): void {
     // Show the local body while free-looking without disabling shadows.
     const HEAD_LAYER = 1;
     if (this.localAvatarGroup) {
       this.localAvatarGroup.visible = true;
       this.localAvatarGroup.traverse((obj: any) => {
         if (obj && obj.isMesh) {
           obj.visible = true;
           obj.castShadow = true;
           obj.receiveShadow = true;
           if (obj.userData && obj.userData.avatarPart === 'head') {
             if (enabled) obj.layers.set(HEAD_LAYER);
             else obj.layers.set(0);
           } else {
             obj.layers.enable(0);
           }
         }
       });
       if (!enabled) {
         this.localAvatarGroup.visible = this.localAvatarVisible;
       }
     }
     // Ensure shadow cameras render the head layer so culling the head from
     // the main view does not remove its shadow.
     if (enabled) {
       try {
         this.parent().traverse((obj: any) => {
           if (obj && obj.isCamera) obj.layers.enable(HEAD_LAYER);
         });
       } catch { /* ignore */ }
       try {
         const cam = (globalThis as any).Engine?.getEngineCamera?.();
         if (cam) cam.layers.disable(HEAD_LAYER);
       } catch { /* ignore */ }
     }
   }
   setFreeLook(enabled: boolean): void { this.setFreeLookActive(enabled); }
   enableFreeLook(): void { this.setFreeLookActive(true); }
   disableFreeLook(): void { this.setFreeLookActive(false); }
   isFreeLookActive(): boolean { return this.localAvatarVisible; }
   isLocalBodyVisible(): boolean { return this.localAvatarGroup ? this.localAvatarGroup.visible : this.localAvatarVisible; }

  syncVisualTransformsNow(): void {
    for (const [playerId, record] of this.players.entries()) {
      const group = this.playerGroups.get(playerId);
      if (!group) continue;

      const position = record.entity.getPosition();
      const rotation = record.entity.getRotation();
      record.prevPos = { ...position };
      record.targetPos = { ...position };
      record.prevRot = { ...rotation };
      record.targetRot = { ...rotation };
      record.alpha = 1;
      record.lastVisualX = position.x;
      record.lastVisualZ = position.z;

      group.position.set(position.x, this.toVisualGroundY(position.y, record.isCrouching), position.z);
      group.rotation.set(0, rotation.y, 0);
    }

    this.syncLocalAvatarTransform();
  }

  setLocalPresentationMovementState(state: { isCrouching: boolean; isAirborne: boolean } | null): void {
    this.localPresentationMovementState = state
      ? {
          isCrouching: state.isCrouching === true,
          isAirborne: state.isAirborne === true,
        }
      : { isCrouching: false, isAirborne: false };
  }

  /**
   * Set the ALT aim offset applied to the upper torso during aiming.
   *
   * `pitch` and `yaw` are in local bone space relative to the root orientation,
   * not world space — they rotate the spine/torso around its own local axes so
   * the capsule and root position are never moved by aiming. `weight` blends
   * the offset in (0 = idle, 1 = full aim).
   */
  setLocalAimOffset(pitch: number, yaw: number, weight: number): void {
    this.localAimPitch = Number.isFinite(pitch) ? pitch : 0;
    this.localAimYaw = Number.isFinite(yaw) ? yaw : 0;
    this.localAimWeight = Math.min(1, Math.max(0, Number.isFinite(weight) ? weight : 0));
  }

  setSnapshotInterpolationDelayMs(delayMs: number): void {
    this.snapshotInterpolationDelayMs = Math.max(0, Number.isFinite(delayMs) ? delayMs : 0);
  }

  onServerTickSync(tickRate: number): void {
    if (tickRate > 0 && Number.isFinite(tickRate)) {
      this.expectedSnapshotIntervalMs = 1000 / tickRate;
    }
  }

  getLocalAppearance(): AvatarAppearanceInput {
    return { ...this.localAppearance, cosmeticProductId: this.localCosmeticProductId };
  }

  setLocalAppearance(next: AvatarAppearanceInput): void {
    if (Object.prototype.hasOwnProperty.call(next, 'cosmeticProductId')) {
      this.localCosmeticProductId = typeof next.cosmeticProductId === 'string'
        ? next.cosmeticProductId
        : null;
    }
    this.localAppearance = normalizeAvatarAppearance({ ...this.localAppearance, ...next });
    this.persistLocalAppearance();
    this.rebuildLocalAvatarGroup();
    this.characterDashboardPanel?.sync();
    gameBus.emit('PLAYER_APPEARANCE_CHANGED', {
      playerId: this.localPlayerId || 'local',
      appearance: this.getLocalAppearance(),
    });
  }

  getLocalBindingSummary(): { playerId: string | null; entityId: string | null; liveAvatarVisible: boolean; bound: boolean } {
    return {
      playerId: this.localPlayerId || null,
      entityId: this.localPlayerEntity?.id ?? null,
      liveAvatarVisible: this.localAvatarVisible,
      bound: this.localPlayerEntity !== null,
    };
  }

  getLocalAvatarMesh(): THREE.Mesh | null {
    if (!this.localAvatarGroup) return null;
    let nestedMesh: THREE.Mesh | null = null;
    this.localAvatarGroup.traverse((child) => {
      if (!nestedMesh && child instanceof THREE.Mesh) {
        nestedMesh = child;
      }
    });
    return nestedMesh;
  }

  /** Set a Y offset applied to the local avatar's visual position while mounted. */
  setAvatarMountOffset(offset: { x: number; y: number; z: number } | null): void {
    this.avatarMountOffset = offset;
  }

  getPlayerWorldPosition(playerId: string): Vector3 | null {
    if (!playerId) return null;
    if (playerId === this.localPlayerId) {
      const localEntity = this.localPlayerEntity;
      return localEntity ? { ...localEntity.getPosition() } : null;
    }
    const record = this.players.get(playerId);
    return record ? { ...record.entity.getPosition() } : null;
  }

  getDebugPanel(requestRefresh: () => void): HTMLElement | null {
    if (!this.characterDashboardPanel) {
      return null;
    }
    this.characterDashboardPanel.sync();
    return this.characterDashboardPanel.getElement();
  }

  // ─── Spawn ─────────────────────────────────────────────────────────────────

  isEntityRegistryEmpty(): boolean {
    return this.entityRegistry.size === 0;
  }

  isEntityRegistryReady(playerId: string | null | undefined): boolean {
    if (!playerId) return false;
    const entry = this.entityRegistry.get(playerId);
    return !!entry && entry.state === 'bound';
  }

  private upsertEntityRegistryEntry(playerId: string, entityId: string, state: PlayerModelBindingState): EntityRegistryEntry {
    const now = Engine.time.now();
    const existing = this.entityRegistry.get(playerId);
    const next: EntityRegistryEntry = {
      playerId,
      entityId,
      state,
      lastSeenAt: now,
    };
    if (existing && existing.state === 'bound' && state !== 'bound') {
      next.state = 'bound';
      next.entityId = existing.entityId;
    }
    this.entityRegistry.set(playerId, next);
    return next;
  }

  private deriveManifestEntityId(payload: NetworkPlayerPayload): string | null {
    return (typeof payload.id === 'string' && payload.id.length > 0) ? payload.id : null;
  }

  private refreshEntityRegistryFromSnapshot(entities: NetworkPlayerPayload[], snapshotTimestamp: number): void {
    for (const payload of entities) {
      if (payload.type && payload.type !== 'player') continue;
      const playerId = typeof payload.id === 'string' ? payload.id : null;
      if (!playerId || playerId === this.localPlayerId) continue;
      const manifestEntityId = this.deriveManifestEntityId(payload);
      if (!manifestEntityId) continue;
      const state: PlayerModelBindingState = this.players.has(playerId) ? 'bound' : 'pending';
      const entry = this.upsertEntityRegistryEntry(playerId, manifestEntityId, state);
      entry.lastSeenAt = snapshotTimestamp;
      this.entityRegistry.set(playerId, entry);
    }
  }

  /**
   * Spawn a fully assembled low-poly character model for a remote player.
   */
  spawnPlayer(playerId: string, position: Vector3, rotation: Vector3): void {
    if (playerId === this.localPlayerId) return;
    if (this.players.has(playerId)) return;

    // A respawn, a zone re-entry or a hard reset can bring back a player whose
    // binding was queued for release. Drop the pending release: the coordinator
    // drains this set right AFTER it binds every live record, so a stale id
    // that has since become live again would unbind a healthy player one
    // statement after binding it — and the mirror would go silent until the
    // next full resync, with nothing in the logs to say why.
    this.staleBindingPlayerIds.delete(playerId);

    let registryEntry = this.entityRegistry.get(playerId);
    if (!registryEntry) {
      registryEntry = this.upsertEntityRegistryEntry(playerId, playerId, 'initializing');
    }

    const entity = this.entityManager.createEntity('RemotePlayer', {
      position,
      rotation,
    });

    // Remove any default placeholder render component
    if (entity.hasComponent('render')) {
      entity.removeComponent('render');
    }
    this.entityRenderer.syncEntity(entity);

    // Fallback safely to normalized appearance if not yet set in state
    const savedAppearance = this.stateManager.get(`player.${playerId}.appearance`);
    const spawnAppearance: AvatarAppearanceInput = (savedAppearance && typeof savedAppearance === 'object')
      ? (savedAppearance as AvatarAppearanceInput)
      : normalizeAvatarAppearance();

    const group = createAvatarGroup(spawnAppearance);
    setAvatarCosmeticProduct(group, spawnAppearance.cosmeticProductId);
    group.position.set(position.x, this.toVisualGroundY(position.y), position.z);
    group.rotation.set(0, rotation.y, 0);
    group.userData.playerId = playerId;
    group.userData.isPlayerModel = true;
    setRaycastLayersRecursive(group, 'player');
    this.parent().add(group);
    this.playerGroups.set(playerId, group);

    const record: PlayerRecord = {
      entity,
      prevPos:   { ...position },
      prevRot:   { ...rotation },
      targetPos: { ...position },
      targetRot: { ...rotation },
      alpha:     1,
      dead:      false,
      deathTipAngle: 0,
      lastVisualX: position.x,
      lastVisualZ: position.z,
      animationTime: 0,
      statusMovementModifier: null,
      isCrouching: false,
      isAirborne: false,
      emoteId: null,
      emoteUntilMs: 0,
      emoteBlendStartMs: 0,
      raceId: undefined,
      vocationId: undefined,
      wantedLevel: 0,
      headHeightCache: 0,
      lodDetailMeshes: [],
      lodTier: 0,
      lodFrame: 0,
      pendingSnapshots: [],
      lastQueuedSnapshotSeq: 0,
      // Engine clock, not the server clock. Every writer of
      // `lastSeenSnapshotTimestamp` is compared against
      // `Math.max(snapshotTimestamp, Engine.time.now())`, and the engine value
      // is the floor of that pair, so seeding a server-clock value here would
      // let a record that the server already stopped sending survive the
      // prune for as long as the two clocks differ.
      lastSeenSnapshotTimestamp: Engine.time.now(),
      // One mirror per remote player, created here and handed to the network
      // layer on the next `syncRemotePlayerBindings`. Allocated at spawn, not
      // per snapshot — the snapshot path reuses this exact instance.
      replicatedState: new ReplicatedPlayerState(),
      renderedEquipmentId: '',
    };
    this.players.set(playerId, record);
    record.lodDetailMeshes = this.classifyLodDetailMeshes(group);
    this.upsertEntityRegistryEntry(playerId, registryEntry.entityId, 'bound');

    this.stateManager.set(`players.${playerId}.entityId`, entity.id);
    this.stateManager.set(`players.${playerId}.type`, 'remote');

    const unsub = this.stateManager.subscribe(
      `player.${playerId}.appearance`,
      (next) => {
        if (next && typeof next === 'object') {
          this._applyAppearanceToRemoteGroup(playerId, next as Partial<AvatarAppearance>);
        }
      },
    );
    this.appearanceUnsubs.set(playerId, unsub);

    gameBus.emit('playerModelSpawned', {
      playerId,
      entityId: entity.id,
      position: { ...position },
    });

    getEngineLogger().debug('PlayerModelSystem', `Spawned PS1 character model for remote player: ${playerId}`);
  }

  // ─── Sync / update from network ────────────────────────────────────────────

  /**
   * Hand each live remote player's `replicatedInstance` to the network layer.
   *
   * Called after `syncFromPayload` from the runtime coordinator, in the same
   * frame the records were created or refreshed. Registering the binding is
   * idempotent (`bindRemotePlayer` short-circuits on an unchanged instance), so
   * this is safe at snapshot rate.
   *
   * The indirection through a callback is a layer boundary, not indirection for
   * its own sake: this system is 2-systems, `NetworkSyncSystem` is 3-network, and
   * a 2 → 3 import is the direction the architecture forbids. The coordinator in
   * 4-runtime owns the wiring for both sides.
   */
  syncRemotePlayerBindings(
    bind: (playerId: string, entity: Entity, replicatedInstance: ReplicatedPlayerState) => void,
  ): void {
    for (const [playerId, record] of this.players.entries()) {
      bind(playerId, record.entity, record.replicatedState);
    }
  }

  /**
   * Release the network-layer binding for players that no longer exist here.
   *
   * The sync system's delta baseline and binding map are keyed by player id and
   * would otherwise keep a destroyed entity alive as a replication target.
   */
  releaseRemotePlayerBindings(
    unbind: (playerId: string) => void,
  ): void {
    if (this.staleBindingPlayerIds.size === 0) return;
    for (const playerId of this.staleBindingPlayerIds) {
      // Second guard, behind the one in `spawnPlayer`. This runs immediately
      // after the coordinator has bound every live record, so unbinding an id
      // that has a record again would tear down a binding that was just
      // established. Cheap, and it makes the invariant local instead of
      // depending on the caller's ordering.
      if (this.players.has(playerId)) continue;
      unbind(playerId);
    }
    this.staleBindingPlayerIds.clear();
  }

  /**
   * Apply authoritative equipment to the avatar's held-item mesh.
   *
   * Only rebuilds when the visible item actually changed. The server re-sends
   * the full `equipment` array on every snapshot, and a naive implementation
   * would construct and discard a mesh 60 times a second per player for an
   * unchanged weapon. `ReplicatedPlayerState.hasEquipmentChanged` does the
   * element-wise compare; the `renderedEquipmentId` guard is the second line of
   * defence for the `activeWeaponId`-only case.
   */
  private syncEquipmentMesh(playerId: string, record: PlayerRecord, equipment: readonly string[] | undefined, activeWeaponId: string | undefined): void {
    if (equipment !== undefined) {
      record.replicatedState.equipment = Array.isArray(equipment) ? equipment : [];
    }
    if (activeWeaponId !== undefined) {
      record.replicatedState.activeWeaponId = typeof activeWeaponId === 'string' ? activeWeaponId : '';
    }

    const visibleItemId = record.replicatedState.getVisibleItemId();
    if (visibleItemId === record.renderedEquipmentId) return;
    record.renderedEquipmentId = visibleItemId;

    const group = this.playerGroups.get(playerId);
    if (!group) return;
    setAvatarEquippedItem(group, visibleItemId);
  }

  /**
   * Equip the LOCAL avatar's held item.
   *
   * The local player has no snapshot entry — `syncFromPayload` skips the local
   * id — so the authoritative equipment path that feeds `syncEquipmentMesh` never
   * runs for them and the local avatar stays bare. The toolbar / combat layer
   * already knows the held item, so the local equip is pushed here through the
   * same `setAvatarEquippedItem` entry point the remote path uses.
   */
  equipLocalAvatar(itemId: string | null | undefined): void {
    this.localEquippedItemId = itemId ?? null;
    const group = this.localAvatarGroup;
    if (!group) return;
    setAvatarEquippedItem(group, itemId ?? null);
  }

  syncFromPayload(entities: NetworkPlayerPayload[], snapshotTimestamp = Engine.time.now()): void {
    this.refreshEntityRegistryFromSnapshot(entities, snapshotTimestamp);
    const seenRemotePlayerIds = new Set<string>();

    for (const we of entities) {
      try {
        if (!we.id) continue;
        if (we.id === this.localPlayerId) continue;

        const existing = this.players.get(we.id);
        if (!existing) {
          if (!we.position || !we.rotation) continue;
          this.spawnPlayer(we.id, we.position, we.rotation);
          const created = this.players.get(we.id);
          seenRemotePlayerIds.add(we.id);
          if (created) {
            if (we.statusMovementModifier) created.statusMovementModifier = we.statusMovementModifier;
            if (we.isCrouching !== undefined) created.isCrouching = we.isCrouching;
            if (we.isAirborne !== undefined) created.isAirborne = we.isAirborne;
            this.applyReplicatedRpState(created, we);
            created.lastSeenSnapshotTimestamp = snapshotTimestamp;
            // Equipment is applied BEFORE `syncRemotePlayerBindings` runs, so the
            // first mesh the peer sees is already the right one rather than a
            // bare-handed avatar that fills in a frame later.
            this.syncEquipmentMesh(we.id, created, we.equipment, we.activeWeaponId);
            if (typeof we.name === 'string' && we.name.trim() !== '') {
              created.replicatedState.name = we.name;
            }
          }
        } else {
          seenRemotePlayerIds.add(we.id);
          existing.lastSeenSnapshotTimestamp = snapshotTimestamp;
          if (we.statusMovementModifier !== undefined) existing.statusMovementModifier = we.statusMovementModifier;
          if (we.isCrouching !== undefined) existing.isCrouching = we.isCrouching;
          if (we.isAirborne !== undefined) existing.isAirborne = we.isAirborne;
          this.applyReplicatedRpState(existing, we);
          if (we.health !== undefined && Number.isFinite(we.health)) {
            existing.replicatedState.health = we.health;
          }
          if (typeof we.name === 'string' && we.name.trim() !== '') {
            existing.replicatedState.name = we.name;
          }
          this.syncEquipmentMesh(we.id, existing, we.equipment, we.activeWeaponId);

          const currentGroup = this.playerGroups.get(we.id);
          const pos: Vector3 = we.position
            ?? existing.targetPos
            ?? (currentGroup ? { x: currentGroup.position.x, y: this.fromVisualGroundY(currentGroup.position.y, existing.isCrouching), z: currentGroup.position.z } : { x: 0, y: 0, z: 0 });
          const rot: Vector3 = we.rotation
            ?? existing.targetRot
            ?? (currentGroup ? { x: currentGroup.rotation.x, y: currentGroup.rotation.y, z: currentGroup.rotation.z } : { x: 0, y: 0, z: 0 });

          this.queueDelayedTransformUpdate(we.id, pos, rot, we.dead ?? false, snapshotTimestamp);
        }
      } catch (error) {
        getEngineLogger().error('PlayerModelSystem', `Skipping snapshot sync for "${we.id ?? 'unknown'}"`, error);
      }
    }

    // Prune unconditionally.
    //
    // This block used to be gated on `seenRemotePlayerIds.size > 0`, which is
    // the one condition under which the prune has nothing to do. The set is
    // populated only from the loop above, and the loop skips the local player —
    // so in a room containing exactly one partner who has walked out of the
    // server's relevance radius, the snapshot carries the local player alone,
    // the set is EMPTY, and the whole prune is skipped. The guard that exists
    // to detect "the peer set shrank" was therefore gated on "the peer set is
    // non-empty", and could never observe the transition it was written for.
    //
    // The bug only reproduced botless. Bots are force-included server-side
    // (SnapshotBroadcast), so a bot id kept the set non-empty on every tick and
    // the prune ran — which is exactly why the two-human test looked fine
    // whenever a bot was present and leaked a permanent ghost avatar without
    // one: the departed partner froze at their last interpolated position,
    // kept their walk pose, stayed lit and hittable, and was never removed.
    //
    // The debounce below is what makes running this on an empty set safe: a
    // single dropped snapshot cannot evict anyone, so a transient gap in the
    // stream does not make avatars blink.
    const pruneNow = Math.max(snapshotTimestamp, Engine.time.now());
    for (const [playerId, record] of this.players.entries()) {
      if (seenRemotePlayerIds.has(playerId)) continue;
      if (pruneNow - record.lastSeenSnapshotTimestamp < REMOTE_STALE_PRUNE_MS) continue;
      this.removePlayer(playerId);
    }
  }

  private queueDelayedTransformUpdate(
    playerId: string,
    position: Vector3,
    rotation: Vector3,
    dead: boolean,
    snapshotTimestamp: number,
  ): void {
    const rec = this.players.get(playerId);
    if (!rec) return;

    if (this.snapshotInterpolationDelayMs <= 0) {
      this._queueTransformUpdate(playerId, position, rotation, dead);
      return;
    }

    rec.pendingSnapshots.push({
      position: { ...position },
      rotation: { ...rotation },
      dead,
      timestamp: snapshotTimestamp,
      // Stamped HERE, on arrival, so the delay measures time this machine has
      // actually waited — see the field docs for why neither clock above can.
      arrivedAtMs: localMonotonicMs(),
      seq: ++bufferedSnapshotSeq,
    });

    while (rec.pendingSnapshots.length > 8) {
      rec.pendingSnapshots.shift();
    }
  }

  /**
   * Drain the interpolation queue once per frame.
   *
   * `now` is a LOCAL monotonic timestamp (`performance.now()`), never
   * `Engine.time.now()` — the deterministic sim clock, which the determinism
   * shim pins to 0 — and never a server stamp. Passing it in rather than
   * reading it here keeps the deadline injectable, which is what makes the
   * regression test able to freeze a clock and prove the buffer still drains.
   */
  private flushDelayedSnapshot(playerId: string, rec: PlayerRecord, now: number): void {
    if (rec.pendingSnapshots.length === 0) return;
    const deadline = now - this.snapshotInterpolationDelayMs;
    let selected: BufferedRemoteSnapshot | null = null;

    // FIFO by arrival, so the last one popped is the newest one that has aged
    // past the delay.
    while (rec.pendingSnapshots.length > 0 && (rec.pendingSnapshots[0] as BufferedRemoteSnapshot).arrivedAtMs <= deadline) {
      selected = rec.pendingSnapshots.shift() ?? null;
    }

    if (!selected || selected.seq <= rec.lastQueuedSnapshotSeq) return;
    rec.lastQueuedSnapshotSeq = selected.seq;
    this._queueTransformUpdate(playerId, selected.position, selected.rotation, selected.dead);
  }

  private _queueTransformUpdate(

    playerId: string,
    position: Vector3,
    rotation: Vector3,
    dead: boolean,
  ): void {
    const rec = this.players.get(playerId);
    if (!rec) return;

    const currentGroup = this.playerGroups.get(playerId);
    if (currentGroup) {
      rec.prevPos = {
        x: currentGroup.position.x,
        y: this.fromVisualGroundY(currentGroup.position.y, rec.isCrouching),
        z: currentGroup.position.z,
      };
      rec.prevRot = { x: currentGroup.rotation.x, y: currentGroup.rotation.y, z: currentGroup.rotation.z };
    } else {
      rec.prevPos = { ...rec.targetPos };
      rec.prevRot = { ...rec.targetRot };
    }
    rec.targetPos = { ...position };
    rec.targetRot = { ...rotation };
    rec.alpha = 0;

    if (dead !== rec.dead) {
      rec.dead = dead;
      this._applyDeadState(playerId, dead);
    }
  }

  /** Apply an active emote pose to the rig, blending in/out over time.
   *  Returns true if an emote is currently active on this player. */
  private applyEmotePose(
    group: THREE.Group,
    rec: PlayerRecord,
    now: number,
    planarSpeed: number,
    dt: number,
  ): void {
    const rig = group.userData.avatarRig as AvatarRig | undefined;
    if (!rig) return;

    const emoteId = rec.emoteId;
    if (!emoteId) return;

    const pose = VALID_EMOTES.get(emoteId);
    if (!pose) {
      rec.emoteId = null;
      return;
    }

    // Movement cancels the emote on the spot.
    if (planarSpeed > EMOTE_MOVE_CANCEL_SPEED_MS) {
      rec.emoteId = null;
      group.userData.emoteId = null;
      group.userData.emoteUntil = 0;
      return;
    }

    const expired = now >= rec.emoteUntilMs;
    if (expired) {
      rec.emoteId = null;
      group.userData.emoteId = null;
      group.userData.emoteUntil = 0;
    }

    // Blend progress: 0 -> 1 during blend-in, stays 1 while active, 1 -> 0 during blend-out.
    const blendIn = pose.blendInSeconds * 1000;
    const blendOut = pose.blendOutSeconds * 1000;
    const age = now - rec.emoteBlendStartMs;
    let t = 1;
    if (!expired && age < blendIn) t = age / blendIn;
    else if (expired && now < rec.emoteUntilMs + blendOut) {
      const decayAge = now - rec.emoteUntilMs;
      t = 1 - decayAge / blendOut;
    } else if (expired) {
      rec.emoteId = null;
      group.userData.emoteId = null;
      group.userData.emoteUntil = 0;
      return;
    }

    const s = Math.max(0, Math.min(1, t));
    const inv = 1 - s;

    const bones: Array<{ mesh: THREE.Mesh; target: { x: number; y: number; z: number } | undefined }> = [
      { mesh: rig.rightArm, target: pose.bones.rightArm },
      { mesh: rig.leftArm, target: pose.bones.leftArm },
      { mesh: rig.rightLeg, target: pose.bones.rightLeg },
      { mesh: rig.leftLeg, target: pose.bones.leftLeg },
      { mesh: rig.torso, target: pose.bones.torso },
      { mesh: rig.head, target: pose.bones.head },
    ];

    for (const bone of bones) {
      if (!bone.mesh || !bone.target) continue;
      bone.mesh.rotation.x = bone.mesh.rotation.x * inv + bone.target.x * s;
      bone.mesh.rotation.y = bone.mesh.rotation.y * inv + bone.target.y * s;
      bone.mesh.rotation.z = bone.mesh.rotation.z * inv + bone.target.z * s;
    }

    if (!expired) {
      group.userData.emoteId = emoteId;
      group.userData.emoteUntil = rec.emoteUntilMs;
    }
  }

  /**
   * Detail meshes for LOD: everything that is not a rig bone and not under
   * one (equipment hangs under the hand/arm bones and must survive tier 1).
   * Classified ONCE per spawn/rebuild — the sets are constant per avatar.
   */
  private classifyLodDetailMeshes(group: THREE.Group): THREE.Mesh[] {
    const rig = group.userData.avatarRig as AvatarRig | undefined;
    if (!rig) return [];
    const rigUuids = new Set<string>();
    for (const value of Object.values(rig)) {
      if (value && typeof value === 'object' && 'uuid' in value) rigUuids.add((value as THREE.Object3D).uuid);
    }
    const detail: THREE.Mesh[] = [];
    group.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      let cursor: THREE.Object3D | null = obj;
      let underRig = false;
      while (cursor) {
        if (rigUuids.has(cursor.uuid)) { underRig = true; break; }
        cursor = cursor.parent;
      }
      if (!underRig) detail.push(obj);
    });
    return detail;
  }

  private lodFrameCounter = 0;
  private lastShadowRebalanceMs = 0;

  private computeLodTier(record: PlayerRecord, local: { x: number; z: number } | null): number {
    if (!local) return 0;
    const dx = record.targetPos.x - local.x;
    const dz = record.targetPos.z - local.z;
    const distSq = dx * dx + dz * dz;
    if (distSq <= 25 * 25) return 0;
    if (distSq <= 70 * 70) return 1;
    return 2;
  }

  private rebalanceRemoteShadows(): void {
    const local = this.localPlayerId ? this.getPlayerWorldPosition(this.localPlayerId) : null;
    if (!local) return;
    const ranked: Array<{ playerId: string; distSq: number }> = [];
    for (const [playerId, record] of this.players.entries()) {
      if (playerId === this.localPlayerId) continue;
      const dx = record.targetPos.x - local.x;
      const dz = record.targetPos.z - local.z;
      ranked.push({ playerId, distSq: dx * dx + dz * dz });
    }
    ranked.sort((a, b) => a.distSq - b.distSq);
    const casters = new Set(ranked.slice(0, 8).map((entry) => entry.playerId));
    for (const playerId of this.players.keys()) {
      if (playerId === this.localPlayerId) continue;
      const group = this.playerGroups.get(playerId);
      if (!group) continue;
      const cast = casters.has(playerId);
      group.traverse((obj) => {
        if (obj instanceof THREE.Mesh) obj.castShadow = cast;
      });
    }
  }

  /**
   * Nearest remote player matching a predicate over replicated RP state —
   * the lookup behind the [E] donate/arrest prompts. Returns null when the
   * local position is unknown or nobody matches.
   */
  findNearestRemotePlayer(
    predicate: (info: { readonly emoteId: string | null; readonly wantedLevel: number; readonly dead: boolean }) => boolean,
  ): { readonly playerId: string; readonly distM: number } | null {
    const local = this.localPlayerId ? this.getPlayerWorldPosition(this.localPlayerId) : null;
    if (!local) return null;
    let best: { playerId: string; distM: number } | null = null;
    for (const [playerId, record] of this.players.entries()) {
      if (playerId === this.localPlayerId) continue;
      if (!predicate({ emoteId: record.emoteId, wantedLevel: record.wantedLevel, dead: record.dead })) continue;
      const dx = record.targetPos.x - local.x;
      const dz = record.targetPos.z - local.z;
      const distM = Math.sqrt(dx * dx + dz * dz);
      if (!best || distM < best.distM) best = { playerId, distM };
    }
    return best;
  }

  /** Remote vitals for the raid HUD. Null for unknown/local (local has no record). */
  getRemoteVitals(playerId: string): { health: number; maxHealth: number; dead: boolean } | null {
    const record = this.players.get(playerId);
    if (!record) return null;
    return {
      health: record.replicatedState.health,
      maxHealth: record.replicatedState.maxHealth,
      dead: record.dead,
    };
  }

  update(deltaTime: number): void {
    const dt = Math.min(deltaTime, 0.1);
    // Local monotonic clock, NOT `Engine.time.now()` — see `flushDelayedSnapshot`.
    const now = localMonotonicMs();
    this.lastUpdateDt = Math.max(dt, 1 / 240);
    this.lodFrameCounter += 1;

    // Shadow budget: only the nearest 8 remote avatars cast. Recomputed at
    // 2 Hz — sorting every frame buys nothing a camera can perceive.
    if (now - this.lastShadowRebalanceMs >= 500) {
      this.lastShadowRebalanceMs = now;
      this.rebalanceRemoteShadows();
    }

    // One local-position read per frame (the getter allocates a spread);
    // LOD tiers for every remote record read from this snapshot.
    const lodLocalPos = this.localPlayerId ? this.getPlayerWorldPosition(this.localPlayerId) : null;

    for (const [playerId, rec] of this.players.entries()) {
      try {
        const group = this.playerGroups.get(playerId);
        if (!group) continue;

        this.flushDelayedSnapshot(playerId, rec, now);

        rec.alpha = Math.min(1, rec.alpha + dt * this.INTERP_SPEED);
        const t = rec.alpha;

        const ix = rec.prevPos.x + (rec.targetPos.x - rec.prevPos.x) * t;
        const iy = rec.prevPos.y + (rec.targetPos.y - rec.prevPos.y) * t;
        const iz = rec.prevPos.z + (rec.targetPos.z - rec.prevPos.z) * t;

        const iry = rec.prevRot.y + (rec.targetRot.y - rec.prevRot.y) * t;
        const planarDistance = Math.hypot(ix - rec.lastVisualX, iz - rec.lastVisualZ);
        const planarSpeed = dt > 0 ? planarDistance / dt : 0;
        rec.lastVisualX = ix;
        rec.lastVisualZ = iz;

        group.position.set(ix, this.toVisualGroundY(iy), iz);
        group.rotation.y = iry;
        // Death fall: damp the tip toward flat instead of snapping (the old
        // _applyDeadState set rotation.z = π/2 in one frame — a teleport
        // players read as "no death animation"). update() owns the angle
        // every frame here, so respawn just targets 0 again.
        const targetTip = rec.dead ? Math.PI / 2 : 0;
        if (rec.deathTipAngle !== targetTip) {
          rec.deathTipAngle += (targetTip - rec.deathTipAngle) * Math.min(1, dt * 5);
          if (Math.abs(targetTip - rec.deathTipAngle) < 0.002) rec.deathTipAngle = targetTip;
        }
        group.rotation.z = rec.deathTipAngle;
        // LOD: detail meshes exist only inside 25 m; procedural swing (the
        // expensive per-frame bone writes) throttles with distance. Emote
        // posing stays per-frame — it is a handful of lerps and a raised
        // salute must not turn to jelly at 30 m.
        const tier = this.computeLodTier(rec, lodLocalPos);
        if (tier !== rec.lodTier) {
          rec.lodTier = tier;
          const detailVisible = tier === 0;
          for (const mesh of rec.lodDetailMeshes) mesh.visible = detailVisible;
        }
        rec.lodFrame += 1;
        const animSkip = tier === 2 ? 6 : tier === 1 ? 3 : 1;
        if (rec.lodFrame % animSkip === 0) {
          this.applyProceduralAnimation(group, rec, planarSpeed, dt * animSkip);
        }
        this.applyEmotePose(group, rec, now, planarSpeed, dt);

        rec.entity.setPosition({ x: ix, y: iy, z: iz });
        rec.entity.setRotation({ x: 0, y: iry, z: 0 });
      } catch (error) {
        getEngineLogger().error('PlayerModelSystem', `Skipping remote player update for "${playerId}"`, error);
      }
    }

    try {
      this.syncLocalAvatarTransform();
    } catch (error) {
      getEngineLogger().error('PlayerModelSystem', 'Failed to sync local avatar transform', error);
    }
  }

  removePlayer(playerId: string): void {
    const rec = this.players.get(playerId);
    const removedEntityId = rec?.entity?.id ?? null;
    if (rec) {
      this.entityManager.destroyEntity(rec.entity);
      this.players.delete(playerId);
      // Tell the network layer its binding is orphaned. The sync system holds
      // the entity reference and would keep applying snapshots to a destroyed
      // entity for as long as the id stayed in its map.
      this.staleBindingPlayerIds.add(playerId);
    }

    this.appearanceUnsubs.get(playerId)?.();
    this.appearanceUnsubs.delete(playerId);

    const group = this.playerGroups.get(playerId);
    if (group) {
      this.parent().remove(group);
      this._disposeGroup(group);
      this.playerGroups.delete(playerId);
    }

    this.stateManager.set(`players.${playerId}`, undefined as any);
    this.entityRegistry.delete(playerId);
    gameBus.emit('playerModelRemoved', {
      playerId,
      entityId: removedEntityId,
    });
  }

  clearAll(): void {
    for (const playerId of [...this.players.keys()]) {
      this.removePlayer(playerId);
    }
    this.disposeLocalAvatarGroup();
  }

  handleRespawn(playerId: string, position: Vector3, rotation: Vector3 = { x: 0, y: 0, z: 0 }): void {
    if (!this.players.has(playerId)) {
      this.upsertEntityRegistryEntry(playerId, playerId, 'initializing');
      this.spawnPlayer(playerId, position, rotation);
      return;
    }

    const record = this.players.get(playerId);
    const group = this.playerGroups.get(playerId);
    if (!record || !group) return;

    record.prevPos = { ...position };
    record.targetPos = { ...position };
    record.prevRot = { ...rotation };
    record.targetRot = { ...rotation };
    record.alpha = 1;
    record.dead = false;
    record.deathTipAngle = 0;
    record.lastVisualX = position.x;
    record.lastVisualZ = position.z;
    record.animationTime = 0;
    record.isCrouching = false;
    record.isAirborne = false;

    group.position.set(position.x, this.toVisualGroundY(position.y), position.z);
    group.rotation.set(0, rotation.y, 0);
    this.applyIdlePose(group, 0);
    this.applyAirbornePose(group, false, 0);
    this.applyCrouchPose(group, false, 0);

    record.entity.setPosition({ ...position });
    record.entity.setRotation({ ...rotation });
    this._applyDeadState(playerId, false);
  }

  hasPlayer(playerId: string): boolean { return this.players.has(playerId); }
  getPlayerIds(): string[] { return [...this.players.keys()]; }
  getEntity(playerId: string): Entity | undefined { return this.players.get(playerId)?.entity; }
  getGroup(playerId: string): THREE.Group | undefined { return this.playerGroups.get(playerId); }
  getPlayerCount(): number { return this.players.size; }

  getDisplayName(playerId: string): string {
    const record = this.players.get(playerId);
    const name = record?.replicatedState.name?.trim();
    return name && name.length > 0 ? name : playerId;
  }

  playEmote(playerId: string, emoteId: string, durationMs: number): void {
    const group = this.playerGroups.get(playerId);
    if (!group) return;
    const pose = VALID_EMOTES.get(emoteId);
    if (!pose) return;
    const record = this.players.get(playerId);
    if (!record) return;
    const now = localMonotonicMs();
    record.emoteId = emoteId;
    record.emoteUntilMs = now + durationMs;
    record.emoteBlendStartMs = now;
    group.userData.emoteId = emoteId;
    group.userData.emoteUntil = record.emoteUntilMs;
  }

  /**
   * Fold the replicated RP fields onto a record. Split out so the spawn and
   * steady-state branches of `syncFromPayload` cannot drift: a player who
   * spawns already sitting/begging must pose on the first frame, not after
   * the next snapshot.
   *
   * The emote is PERSISTENT state here (refreshed every snapshot it rides),
   * unlike the transient `playEmote` broadcast: `emoteUntilMs` is pushed
   * 2 s ahead of the local clock on each sighting, so a standing emote
   * holds still pose between snapshots and expires shortly after the
   * server stops sending it.
   */
  private applyReplicatedRpState(record: PlayerRecord, payload: NetworkPlayerPayload): void {
    if (typeof payload.raceId === 'string' && payload.raceId.length > 0) record.raceId = payload.raceId;
    if (typeof payload.vocationId === 'string' && payload.vocationId.length > 0) record.vocationId = payload.vocationId;
    if (typeof payload.wantedLevel === 'number' && Number.isFinite(payload.wantedLevel)) {
      record.wantedLevel = Math.max(0, Math.floor(payload.wantedLevel));
    }
    if (typeof payload.emoteId === 'string' && payload.emoteId !== 'none' && VALID_EMOTES.has(payload.emoteId)) {
      if (record.emoteId !== payload.emoteId) record.emoteBlendStartMs = localMonotonicMs();
      record.emoteId = payload.emoteId;
      record.emoteUntilMs = localMonotonicMs() + 2_000;
    } else if (payload.emoteId === 'none' || payload.emoteId === undefined) {
      // Absent on old servers / sparse deltas: leave a transient pose alone
      // rather than clearing it on a field this snapshot simply didn't carry.
      if (payload.emoteId === 'none') record.emoteId = null;
    }
  }

  forEachRemoteNameplateTarget(visit: (target: RemoteNameplateTarget) => void): void {
    for (const [playerId, record] of this.players.entries()) {
      if (playerId === this.localPlayerId) continue;
      const group = this.playerGroups.get(playerId);
      if (!group) continue;

      const pos = group.position;
      let headHeight = record.headHeightCache;
      if (headHeight <= 0) {
        group.updateWorldMatrix(true, true);
        const bounds = new THREE.Box3().setFromObject(group);
        headHeight = bounds.max.y - pos.y;
        if (!(headHeight > 0) || !Number.isFinite(headHeight)) headHeight = 1.85;
        record.headHeightCache = headHeight;
      }

      visit({
        playerId,
        name: this.getDisplayName(playerId),
        dead: record.dead,
        position: { x: pos.x, y: pos.y, z: pos.z },
        headHeight,
        vocationId: record.vocationId,
        emoteId: record.emoteId,
        wantedLevel: record.wantedLevel,
      });
    }
  }

  getHitbox(playerId: string): THREE.Mesh | null {
    const group = this.playerGroups.get(playerId);
    if (!group) return null;
    let hitbox: THREE.Mesh | null = null;
    group.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.userData.isHitbox) hitbox = obj;
    });
    return hitbox;
  }

  getAllHitboxes(): THREE.Mesh[] {
    const result: THREE.Mesh[] = [];
    for (const playerId of this.players.keys()) {
      const hb = this.getHitbox(playerId);
      if (hb) result.push(hb);
    }
    return result;
  }

  private _applyDeadState(playerId: string, dead: boolean): void {
    const group = this.playerGroups.get(playerId);
    if (!group) return;

    // Tint only. The tip-over itself is damped in update() via
    // `rec.deathTipAngle` — setting rotation.z here snapped the corpse flat
    // in a single frame, which reads as no animation at all.
    group.traverse((obj) => {
      if (obj.userData.isHitbox) return;
      if (obj instanceof THREE.Mesh) {
        const mat = obj.material as THREE.MeshLambertMaterial;
        if (dead) {
          mat.color.setHex(DEAD_COLOR);
        } else {
          if (typeof obj.userData._baseColor === 'number') {
            mat.color.setHex(obj.userData._baseColor);
          }
        }
      }
    });
  }

  private _disposeGroup(group: THREE.Group): void {
    disposeAvatarGroup(group);
  }

  destroy(): void {
    this.clearAll();
    this.localAppearanceUnsub?.();
    this.localAppearanceUnsub = null;
    this.localDeadUnsub?.();
    this.localDeadUnsub = null;
    this.characterDashboardPanel?.destroy();
    this.characterDashboardPanel = null;
  }

  private _applyLocalDeadTint(dead: boolean): void {
    const group = this.localAvatarGroup;
    if (!group) return;
    group.traverse((obj) => {
      if (obj.userData.isHitbox || obj.userData.isEquipmentMesh) return;
      if (obj instanceof THREE.Mesh) {
        const mat = obj.material as THREE.MeshLambertMaterial;
        if (dead) {
          mat.color.setHex(DEAD_COLOR);
        } else if (typeof obj.userData._baseColor === 'number') {
          mat.color.setHex(obj.userData._baseColor);
        }
      }
    });
  }

  private rebuildLocalAvatarGroup(): void {
    this.disposeLocalAvatarGroup();
    if (!this.localPlayerEntity) return;

    this.localAvatarGroup = createAvatarGroup(this.localAppearance, { includeHitbox: false });
    setAvatarCosmeticProduct(this.localAvatarGroup, this.localCosmeticProductId);
    this.equipLocalAvatar(this.localEquippedItemId);
    this.localAvatarGroup.userData.playerId = this.localPlayerId || 'local';
    this.localAvatarGroup.userData.isLocalPlayerAvatar = true;
    this.localAvatarGroup.visible = this.localAvatarVisible;
    this.parent().add(this.localAvatarGroup);
    const transform = this.localPlayerEntity.getTransform();
    this.localAvatarLastX = transform.position.x;
    this.localAvatarLastZ = transform.position.z;
    this.localAvatarAnimationTime = 0;
    this.localAvatarMotionInitialized = true;
    this.applyIdlePose(this.localAvatarGroup, 0);
    if (this.localAvatarDead) this._applyLocalDeadTint(true);
    this.syncLocalAvatarTransform();
  }

  private disposeLocalAvatarGroup(): void {
    if (!this.localAvatarGroup) return;
    this.parent().remove(this.localAvatarGroup);
    this._disposeGroup(this.localAvatarGroup);
    this.localAvatarGroup = null;
  }

  private syncLocalAvatarTransform(): void {
    if (!this.localAvatarGroup || !this.localPlayerEntity) return;
    const transform = this.localPlayerEntity.getTransform();
    const dx = transform.position.x - this.localAvatarLastX;
    const dz = transform.position.z - this.localAvatarLastZ;
    const planarSpeed = this.localAvatarMotionInitialized ? Math.hypot(dx, dz) / this.lastUpdateDt : 0;
    const ox = this.avatarMountOffset?.x ?? 0;
    const oy = this.avatarMountOffset?.y ?? 0;
    const oz = this.avatarMountOffset?.z ?? 0;
    this.localAvatarGroup.position.set(
      transform.position.x + ox,
      this.toVisualGroundY(transform.position.y, this.localPresentationMovementState.isCrouching) + oy,
      transform.position.z + oz,
    );
    // Death tip-over, damped like the remote records': the local body falls
    // to π/2 over ~0.5s and rights itself on respawn instead of standing
    // idle through its own death (in third person / on a partner's client the
    // local avatar is visible; in first person this is harmless).
    const targetTip = this.localAvatarDead ? Math.PI / 2 : 0;
    if (this.localDeathTipAngle !== targetTip) {
      this.localDeathTipAngle += (targetTip - this.localDeathTipAngle)
        * Math.min(1, this.lastUpdateDt * 5);
      if (Math.abs(targetTip - this.localDeathTipAngle) < 0.002) this.localDeathTipAngle = targetTip;
    }
    this.localAvatarGroup.rotation.set(0, transform.rotation.y + Math.PI, this.localDeathTipAngle);
    this.localAvatarGroup.visible = this.localAvatarVisible;
    this.applyLocalAvatarAnimation(planarSpeed, this.lastUpdateDt);
    this.localAvatarLastX = transform.position.x;
    this.localAvatarLastZ = transform.position.z;
    this.localAvatarMotionInitialized = true;
  }

  private toVisualGroundY(worldY: number, isCrouching: boolean = false): number {
    return worldY - avatarRootOffsetY(isCrouching);
  }

  private fromVisualGroundY(visualY: number, isCrouching: boolean = false): number {
    return visualY + avatarRootOffsetY(isCrouching);
  }

  private applyLocalAvatarAnimation(planarSpeed: number, dt: number): void {
    if (!this.localAvatarGroup) return;
    const { isCrouching, isAirborne } = this.localPresentationMovementState;
    if (this.localAvatarDead) {
      // Corpse: limbs settle to idle; the group tip in syncLocalAvatarTransform
      // carries the fall. (Remote records do the same in applyProceduralAnimation.)
      this.applyIdlePose(this.localAvatarGroup, dt);
      return;
    }
    if (!this.localAvatarVisible) {
      this.applyIdlePose(this.localAvatarGroup, dt);
      this.applyAirbornePose(this.localAvatarGroup, isAirborne, dt);
      this.applyCrouchPose(this.localAvatarGroup, isCrouching && !isAirborne, dt);
      this.applyAimPose(this.localAvatarGroup, dt);
      return;
    }

    if (isAirborne) {
      this.applyIdlePose(this.localAvatarGroup, dt);
      this.applyAirbornePose(this.localAvatarGroup, true, dt);
      this.applyCrouchPose(this.localAvatarGroup, false, dt);
      this.applyAimPose(this.localAvatarGroup, dt);
      return;
    }

    const speedFactor = Math.min(1, planarSpeed / WALK_SPEED_NORMALIZER);
    if (speedFactor <= WALK_SPEED_THRESHOLD) {
      this.applyIdlePose(this.localAvatarGroup, dt);
      this.applyAirbornePose(this.localAvatarGroup, false, dt);
      this.applyCrouchPose(this.localAvatarGroup, isCrouching, dt);
      this.applyAimPose(this.localAvatarGroup, dt);
      return;
    }

    this.localAvatarAnimationTime += dt * (0.4 + speedFactor * LIMB_SWING_FREQUENCY);
    this.applyWalkPose(this.localAvatarGroup, this.localAvatarAnimationTime, speedFactor);
    this.applyAirbornePose(this.localAvatarGroup, false, dt);
    this.applyCrouchPose(this.localAvatarGroup, isCrouching, dt);
    this.applyAimPose(this.localAvatarGroup, dt);
  }

  private applyProceduralAnimation(group: THREE.Group, record: PlayerRecord, planarSpeed: number, dt: number): void {
    if (record.dead) {
      this.applyIdlePose(group, dt);
      this.applyAirbornePose(group, false, dt);
      this.applyCrouchPose(group, false, dt);
      return;
    }

    if (record.isAirborne) {
      this.applyIdlePose(group, dt);
      this.applyAirbornePose(group, true, dt);
      this.applyCrouchPose(group, false, dt);
      return;
    }

    const speedFactor = Math.min(1, planarSpeed / WALK_SPEED_NORMALIZER);
    if (speedFactor <= WALK_SPEED_THRESHOLD) {
      this.applyIdlePose(group, dt);
      this.applyAirbornePose(group, false, dt);
      this.applyCrouchPose(group, record.isCrouching, dt);
      return;
    }

    record.animationTime += dt * (0.4 + speedFactor * LIMB_SWING_FREQUENCY);
    this.applyWalkPose(group, record.animationTime, speedFactor);
    this.applyAirbornePose(group, false, dt);
    this.applyCrouchPose(group, record.isCrouching, dt);
  }

  private applyWalkPose(group: THREE.Group, animationTime: number, speedFactor: number): void {
    const rig = this.getAvatarRig(group);
    if (!rig) return;

    const swing = Math.sin(animationTime);
    rig.leftArm.rotation.x = swing * ARM_SWING_AMPLITUDE * speedFactor;
    rig.rightArm.rotation.x = -swing * ARM_SWING_AMPLITUDE * speedFactor;
    rig.leftLeg.rotation.x = -swing * LEG_SWING_AMPLITUDE * speedFactor;
    rig.rightLeg.rotation.x = swing * LEG_SWING_AMPLITUDE * speedFactor;
  }

  private applyIdlePose(group: THREE.Group, dt: number): void {
    const rig = this.getAvatarRig(group);
    if (!rig) return;
    const resetFactor = Math.min(1, Math.max(0, dt) * LIMB_RESET_SPEED);
    rig.leftArm.rotation.x += (0 - rig.leftArm.rotation.x) * resetFactor;
    rig.rightArm.rotation.x += (0 - rig.rightArm.rotation.x) * resetFactor;
    rig.leftLeg.rotation.x += (0 - rig.leftLeg.rotation.x) * resetFactor;
    rig.rightLeg.rotation.x += (0 - rig.rightLeg.rotation.x) * resetFactor;
  }

  private getAvatarRig(group: THREE.Group): AvatarRig | null {
    return (group.userData.avatarRig as AvatarRig | undefined) ?? null;
  }

  private applyCrouchPose(group: THREE.Group, isCrouching: boolean, dt: number): void {
    const rig = this.getAvatarRig(group);
    const restPose = group.userData.avatarRestPose as {
      torsoY: number;
      headY: number;
      leftArmY: number;
      rightArmY: number;
      leftLegY: number;
      rightLegY: number;
    } | undefined;
    if (!rig || !restPose) return;

    const targetBlend = isCrouching ? 1 : 0;
    const currentBlend = typeof group.userData.crouchBlend === 'number' ? group.userData.crouchBlend : 0;
    const blend = currentBlend + (targetBlend - currentBlend) * Math.min(1, Math.max(0, dt) * CROUCH_BLEND_SPEED);
    const blendDelta = blend - currentBlend;
    group.userData.crouchBlend = blend;

    rig.torso.position.y = restPose.torsoY - CROUCH_TORSO_DROP * blend;
    rig.head.position.y = restPose.headY - CROUCH_HEAD_DROP * blend;
    rig.leftArm.position.y = restPose.leftArmY - CROUCH_ARM_DROP * blend;
    rig.rightArm.position.y = restPose.rightArmY - CROUCH_ARM_DROP * blend;
    rig.leftLeg.position.y = restPose.leftLegY;
    rig.rightLeg.position.y = restPose.rightLegY;
    rig.leftLeg.rotation.x += CROUCH_LEG_BEND * blendDelta;
    rig.rightLeg.rotation.x += CROUCH_LEG_BEND * blendDelta;
    rig.leftArm.rotation.x += CROUCH_ARM_BEND * blendDelta;
    rig.rightArm.rotation.x += CROUCH_ARM_BEND * blendDelta;
  }

  private applyAirbornePose(group: THREE.Group, isAirborne: boolean, dt: number): void {
    const rig = this.getAvatarRig(group);
    if (!rig) return;

    const targetBlend = isAirborne ? 1 : 0;
    const currentBlend = typeof group.userData.airborneBlend === 'number' ? group.userData.airborneBlend : 0;
    const factor = Math.min(1, Math.max(0, dt) * AIRBORNE_BLEND_SPEED);
    const blend = currentBlend + (targetBlend - currentBlend) * factor;
    group.userData.airborneBlend = blend;

    const targetArmRotation = -AIRBORNE_ARM_RAISE * blend;
    const targetLegRotation = AIRBORNE_LEG_TUCK * blend;
    rig.leftArm.rotation.x += (targetArmRotation - rig.leftArm.rotation.x) * factor;
    rig.rightArm.rotation.x += (targetArmRotation - rig.rightArm.rotation.x) * factor;
    rig.leftLeg.rotation.x += (targetLegRotation - rig.leftLeg.rotation.x) * factor;
    rig.rightLeg.rotation.x += (targetLegRotation - rig.rightLeg.rotation.x) * factor;
  }

  /**
   * Apply the ALT aim offset to the upper torso in local bone space.
   *
   * The pitch/yaw offsets rotate `rig.torso` around its own local X/Y axes,
   * relative to the avatar root orientation. The capsule position, root
   * rotation, and lower-body walk cycle are never touched by this pass — the
   * legs keep swinging while the torso aims independently.
   *
   * Three.js vector/quaternion methods mutate their receivers in place, so
   * each Euler is built fresh from the current offset values rather than
   * accumulating onto an existing rotation.
   */
  private applyAimPose(group: THREE.Group, dt: number): void {
    const rig = this.getAvatarRig(group);
    if (!rig) return;

    const weight = this.localAimWeight;
    if (weight <= 0) {
      // Reset torso rotation to neutral when aim is fully released.
      rig.torso.rotation.set(0, 0, 0);
      return;
    }

    // Aim offsets are in local bone space relative to root orientation.
    // Build a fresh Euler each frame — never accumulate onto rig.torso.rotation.
    const pitch = this.localAimPitch * weight;
    const yaw = this.localAimYaw * weight;
    rig.torso.rotation.set(pitch, yaw, 0);
  }

  private _onLocalAppearanceStateChange(next: unknown): void {
    if (!next || typeof next !== 'object') return;
    const stateAppearance = next as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(stateAppearance, 'cosmeticProductId')) {
      this.localCosmeticProductId = typeof stateAppearance.cosmeticProductId === 'string'
        ? stateAppearance.cosmeticProductId
        : null;
    }
    this.localAppearance = normalizeAvatarAppearance({
      ...this.localAppearance,
      ...(next as Partial<AvatarAppearanceInput>),
    });
    this.rebuildLocalAvatarGroup();
    this.characterDashboardPanel?.sync();
    gameBus.emit('PLAYER_APPEARANCE_CHANGED', {
      playerId: this.localPlayerId || 'local',
      appearance: this.getLocalAppearance(),
    });
  }

  private persistLocalAppearance(): void {
    const appearance = this.getLocalAppearance();
    this.stateManager.set(LOBBY_LOCAL_APPEARANCE_PATH, appearance);
    if (this.localPlayerId) {
      this.stateManager.set(`player.${this.localPlayerId}.appearance`, appearance);
    }
  }

  private readPendingLocalAppearance(): AvatarAppearance {
    const runtimeAppearance = this.localPlayerId
      ? this.stateManager.get(`player.${this.localPlayerId}.appearance`)
      : undefined;
    const lobbyAppearance = this.stateManager.get(LOBBY_LOCAL_APPEARANCE_PATH);
    const legacyAppearance = this.stateManager.get(LEGACY_LOCAL_APPEARANCE_PATH);
    const source = runtimeAppearance ?? lobbyAppearance ?? legacyAppearance;
    if (!source || typeof source !== 'object') {
      this.localCosmeticProductId = null;
      return normalizeAvatarAppearance();
    }
    const appearance = source as AvatarAppearanceInput;
    this.localCosmeticProductId = typeof appearance.cosmeticProductId === 'string'
      ? appearance.cosmeticProductId
      : null;
    return normalizeAvatarAppearance(appearance);
  }

  private bindLocalAppearanceSubscription(): void {
    this.localAppearanceUnsub?.();
    const statePath = this.localPlayerId
      ? `player.${this.localPlayerId}.appearance`
      : LOBBY_LOCAL_APPEARANCE_PATH;
    this.localAppearanceUnsub = this.stateManager.subscribe(
      statePath,
      (next) => this._onLocalAppearanceStateChange(next),
    );
  }

  private _applyAppearanceToRemoteGroup(
    playerId: string,
    appearance: AvatarAppearanceInput,
  ): void {
    const group = this.playerGroups.get(playerId);
    if (!group) return;
    const normalized = normalizeAvatarAppearance(appearance);

    // Structural fields decide the GEOMETRY (variant proportions, gender
    // silhouette — `undead` draws a skeleton, masculine a rounded head).
    // Recolouring a masculine avatar can never produce a skeleton, and the
    // spawn race is real: the snapshot usually spawns this player with the
    // default appearance BEFORE their PLAYER_APPEARANCE broadcast lands, so
    // the broadcast is the first moment the true silhouette is known. When a
    // structural field actually changed, rebuild the group and swap it in
    // (rig accessors all read `group.userData.avatarRig` per call, so the
    // swap is invisible to animation; equipment + cosmetic are reapplied).
    const current = group.userData.avatarAppearance as AvatarAppearance | undefined;
    const structuralChange = !current
      || current.modelVariant !== normalized.modelVariant
      || current.gender !== normalized.gender
      || current.raceId !== normalized.raceId
      || current.chestSize !== normalized.chestSize
      || current.shoulderWidth !== normalized.shoulderWidth
      || current.armLength !== normalized.armLength;
    if (structuralChange) {
      const replacement = createAvatarGroup(normalized);
      setAvatarCosmeticProduct(replacement, appearance.cosmeticProductId);
      replacement.position.copy(group.position);
      replacement.rotation.copy(group.rotation);
      replacement.visible = group.visible;
      replacement.userData.playerId = playerId;
      replacement.userData.isPlayerModel = true;
      setRaycastLayersRecursive(replacement, 'player');
      const record = this.players.get(playerId);
      if (record) record.lodDetailMeshes = this.classifyLodDetailMeshes(replacement);
      if (record?.renderedEquipmentId) {
        setAvatarEquippedItem(replacement, record.renderedEquipmentId);
      }
      const parent = group.parent;
      if (parent) {
        parent.add(replacement);
        parent.remove(group);
      }
      this.playerGroups.set(playerId, replacement);
      this._disposeGroup(group);
      return;
    }

    setAvatarCosmeticProduct(group, appearance.cosmeticProductId);

    group.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (obj.userData.isHitbox) return;
      // Equipment meshes are excluded on purpose. The recolour below works by
      // comparing each mesh's `_baseColor` against the current body/leg/skin
      // colour, and an equipment mesh carries its own `_baseColor` from
      // `EQUIPMENT_PROFILES`. A player whose leg colour happens to equal a
      // weapon colour would otherwise have their weapon silently recoloured to
      // match their trousers on every appearance update.
      if (obj.userData.isEquipmentMesh) return;
      const mat = obj.material as THREE.MeshLambertMaterial;
      const base = obj.userData._baseColor as number | undefined;
      if (base === undefined) return;

       const currentBody = group.userData.avatarAppearance?.bodyColor as number | undefined;
       const currentLeg  = group.userData.avatarAppearance?.legColor  as number | undefined;
       const currentSkin = group.userData.avatarAppearance?.skinColor  as number | undefined;
       const currentBone = group.userData.avatarAppearance?.boneColor  as number | undefined;

       if (base === currentBody) {
         mat.color.setHex(normalized.bodyColor);
         obj.userData._baseColor = normalized.bodyColor;
       } else if (base === currentLeg) {
         mat.color.setHex(normalized.legColor);
         obj.userData._baseColor = normalized.legColor;
       } else if (base === currentSkin) {
         mat.color.setHex(normalized.skinColor);
         obj.userData._baseColor = normalized.skinColor;
       } else if (base === currentBone) {
         mat.color.setHex(normalized.boneColor);
         obj.userData._baseColor = normalized.boneColor;
       }
      mat.needsUpdate = true;
    });

    group.scale.set(normalized.scaleX, normalized.scaleY, normalized.scaleZ);
    group.userData.avatarAppearance = normalized;
  }
}