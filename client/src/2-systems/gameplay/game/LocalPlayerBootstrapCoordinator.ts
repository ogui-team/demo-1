import type { Entity, Vector3 } from '@engine/1-kernel/core/public-api';
import { gameBus } from '@engine/1-kernel/core/public-api';
import type { LocalPlayerAuthorityCoordinator } from './LocalPlayerAuthorityCoordinator';

export interface AuthoritativeSnapshotEntity {
  id: string;
  networkEntityId?: string;
  position?: Vector3;
  rotation?: Vector3;
  velocity?: Vector3;
  type?: string;
}

export interface AuthoritativeSnapshotSummaryPayload {
  tick: number;
  ack: number;
  timestamp?: number;
  entities: AuthoritativeSnapshotEntity[];
  round?: {
    status?: string | null;
    timeRemainingMs?: number | null;
  };
  events: Array<{ type: string }>;
}

export interface AuthoritativeSnapshotSummary {
  tick: number;
  ack: number;
  entityCount: number;
  containsLocalPlayer: boolean;
  localPlayerEntityId: string | null;
  localPlayerHasPosition: boolean;
  roundStatus: string | null;
  roundTimeRemainingMs: number | null;
  eventTypes: string[];
}

export type LocalPlayerActualizationState = 'idle' | 'awaiting_snapshot' | 'snapshot_received' | 'actualized' | 'forced';

/**
 * The server's last known transform for the LOCAL player.
 *
 * STICKY across the snapshots that omit the player, and that is the whole
 * point. `SNAPSHOT_ENTITY_DELTA` is on by default (flipped 2026-10-11, see
 * `server/src/snapshot/SnapshotBroadcast.ts`), and a delta record carries only
 * what CHANGED: a player who is standing still is simply not in the frame. So
 * "the last snapshot" is not a source of truth for where the local player
 * stands — it is a source of truth only while they are walking. Anything that
 * needs the server's answer has to remember the last frame that DID carry it.
 *
 * Without this, every consumer that asks the snapshot stream for the local
 * player's position falls back to the client's own guess exactly when the
 * player is standing still — which is the only time a spawn placement is
 * being decided.
 */
export interface AuthoritativeLocalPlayerTransform {
  position: Vector3;
  rotation: Vector3;
  tick: number;
}


export interface LocalPlayerActualizedPayload {
  playerId: string | null;
  entityId: string | null;
  tick: number | null;
  forced: boolean;
  latencyMs: number | null;
  source: string;
}

interface LocalBindingStatus {
  isBound: boolean;
  entityId?: string | null;
  playerId?: string | null;
  networkEntityId?: string | null;
}

interface LocalTransformState {
  position: Vector3;
  rotation: Vector3;
}

interface LocalPlayerActualizationTriggerOptions {
  playerId?: string | null;
  entityId?: string | null;
  tick?: number | null;
  forced?: boolean;
  source: string;
}

export interface LocalPlayerBootstrapCoordinatorConfig {
  authorityCoordinator: LocalPlayerAuthorityCoordinator;
  getMultiplayerState: () => {
    connected: boolean;
    playerId: string | null;
    lastSnapshot: AuthoritativeSnapshotSummaryPayload | null;
  };
  getActiveRuntimePlayerId: () => string | null;
  getLocalPlayerEntity: () => Entity | null;
  getLocalBindingStatus: () => LocalBindingStatus;
  getLocalTransform: () => LocalTransformState | null;
  getLastLocalSnapshotTick: () => number | null | undefined;
  getLastAppliedSnapshotTick: () => number | null | undefined;
  resetPlayController: () => void;
  stopInputSending: () => void;
  logDiagnostic: (message: string, details?: Record<string, unknown>) => void;
  emitActualized: (payload: LocalPlayerActualizedPayload) => void;
  actualizationTimeoutMs?: number;
}

export class LocalPlayerBootstrapCoordinator {
  private readonly config: LocalPlayerBootstrapCoordinatorConfig;
  private awaitingAuthoritativeSpawn = false;
  private localPlayerDead = false;
  private actualizationState: LocalPlayerActualizationState = 'idle';
  private lastAuthoritativeSnapshotSummary: AuthoritativeSnapshotSummary | null = null;
  private localPlayerFoundInSnapshot = false;
  private lastValidSnapshotTick: number | null = null;
  private lastAuthoritativeLocalPlayerTransform: AuthoritativeLocalPlayerTransform | null = null;
  private actualizationLatencyMs: number | null = null;
  private authoritativeSpawnRequestedAt = 0;
  private actualizationTimeoutId: ReturnType<typeof setTimeout> | null = null;

  constructor(config: LocalPlayerBootstrapCoordinatorConfig) {
    this.config = config;
  }

  isAwaitingAuthoritativeSpawn(): boolean {
    return this.awaitingAuthoritativeSpawn;
  }

  isLocalPlayerDead(): boolean {
    return this.localPlayerDead;
  }

  setLocalPlayerDead(dead: boolean): void {
    if (this.localPlayerDead === dead) return;
    this.localPlayerDead = dead;
    // The one funnel every death/respawn path writes through. PlayerModelSystem
    // listens so the LOCAL avatar tips over and greys like remote ones do —
    // before this event the local body simply kept standing idle through its
    // own death, because nothing told the model layer the flag had flipped.
    gameBus.emit('LOCAL_PLAYER_DEAD_CHANGED', { dead });
  }

  getActualizationState(): LocalPlayerActualizationState {
    return this.actualizationState;
  }

  getActualizationLatencyMs(): number | null {
    return this.actualizationLatencyMs;
  }

  getLastValidSnapshotTick(): number | null {
    return this.lastValidSnapshotTick;
  }

  hasLocalPlayerInSnapshot(): boolean {
    return this.localPlayerFoundInSnapshot;
  }

  getLastAuthoritativeSnapshotSummary(): AuthoritativeSnapshotSummary | null {
    return this.lastAuthoritativeSnapshotSummary;
  }

  /**
   * The server's last known transform for the local player, or null when no
   * snapshot has carried one yet.
   *
   * Read by the multiplayer launch, which has to place the local player before
   * it can bind them. While the world builds (tens of seconds on the frontier)
   * the only knowledge of where this player stands that is not invented by the
   * client is this record: the live entity position is the client's own
   * prediction, and the launch used to place that prediction at a spawn point
   * derived locally — 1.5 m off the server's ring point on the frontier map,
 * measured.
   */
  getLastAuthoritativeLocalPlayerTransform(): AuthoritativeLocalPlayerTransform | null {
    return this.lastAuthoritativeLocalPlayerTransform
      ? {
          position: { ...this.lastAuthoritativeLocalPlayerTransform.position },
          rotation: { ...this.lastAuthoritativeLocalPlayerTransform.rotation },
          tick: this.lastAuthoritativeLocalPlayerTransform.tick,
        }
      : null;
  }

  reset(): void {
    this.awaitingAuthoritativeSpawn = false;
    this.localPlayerDead = false;
    this.actualizationState = 'idle';
    this.lastAuthoritativeSnapshotSummary = null;
    this.localPlayerFoundInSnapshot = false;
    this.lastValidSnapshotTick = null;
    this.lastAuthoritativeLocalPlayerTransform = null;
    this.actualizationLatencyMs = null;
    this.authoritativeSpawnRequestedAt = 0;
    this.cancelActualizationFailsafe();
  }

  summarizeAuthoritativeSnapshot(payload: AuthoritativeSnapshotSummaryPayload): AuthoritativeSnapshotSummary {
    const localEntity = this.findLocalAuthoritativeSnapshotEntity(payload.entities);

    return {
      tick: payload.tick,
      ack: payload.ack,
      entityCount: payload.entities.length,
      containsLocalPlayer: !!localEntity,
      localPlayerEntityId: localEntity?.id ?? null,
      localPlayerHasPosition: !!localEntity?.position,
      roundStatus: payload.round?.status ?? null,
      roundTimeRemainingMs: payload.round?.timeRemainingMs ?? null,
      eventTypes: payload.events.map((event) => event.type),
    };
  }

  findLocalAuthoritativeSnapshotEntity(
    entities: AuthoritativeSnapshotEntity[],
    playerId: string | null = this.config.getMultiplayerState().playerId,
  ): AuthoritativeSnapshotEntity | null {
    const expectedIds = new Set(this.getExpectedLocalSnapshotIds(playerId));

    return entities.find((entity) => {
      const maybeNetworkEntityId = typeof entity.networkEntityId === 'string' ? entity.networkEntityId : null;
      return expectedIds.has(entity.id) || (!!maybeNetworkEntityId && expectedIds.has(maybeNetworkEntityId));
    }) ?? null;
  }

  updateAuthoritativeSnapshotTracking(payload: AuthoritativeSnapshotSummaryPayload): void {
    const localEntity = this.findLocalAuthoritativeSnapshotEntity(payload.entities);
    const previouslyFound = this.localPlayerFoundInSnapshot;

    this.lastValidSnapshotTick = payload.tick;
    this.lastAuthoritativeSnapshotSummary = this.summarizeAuthoritativeSnapshot(payload);
    this.localPlayerFoundInSnapshot = !!localEntity;

    // REMEMBER THE ANSWER whenever the server gives it. Read on every snapshot,
    // not only while `awaitingAuthoritativeSpawn` is set: the value has to be
    // current at the moment a launch or a gate decision asks for it, and the
    // frame that carries the player may be several seconds old by then.
    if (localEntity?.position) {
      this.lastAuthoritativeLocalPlayerTransform = {
        position: { ...localEntity.position },
        rotation: localEntity.rotation ? { ...localEntity.rotation } : { x: 0, y: 0, z: 0 },
        tick: payload.tick,
      };
    }

    if (this.localPlayerFoundInSnapshot && (!previouslyFound || this.awaitingAuthoritativeSpawn)) {
      this.config.logDiagnostic('LOCAL PLAYER FOUND', {
        tick: payload.tick,
        playerId: this.config.getMultiplayerState().playerId,
        entityId: localEntity?.id ?? null,
        expectedIds: this.getExpectedLocalSnapshotIds(this.config.getMultiplayerState().playerId),
        hasPosition: !!localEntity?.position,
      });
    }

    if (this.awaitingAuthoritativeSpawn && this.localPlayerFoundInSnapshot) {
      this.actualizationState = 'snapshot_received';
    }
  }

  syncLocalPlayerToAuthoritativeSpawn(
    position: Vector3,
    rotation?: Vector3,
    options: { source?: string; tick?: number | null; forced?: boolean } = {},
  ): void {
    const multiplayerState = this.config.getMultiplayerState();
    const runtimePlayerId = this.config.getActiveRuntimePlayerId() ?? multiplayerState.playerId ?? 'LocalPlayer';
    const binding = this.config.getLocalBindingStatus();
    const liveEntityId = binding.entityId ?? this.config.getLocalPlayerEntity()?.id ?? null;
    const localTransform = this.config.getLocalTransform();
    const correctionDistance = localTransform
      ? Math.hypot(
          position.x - localTransform.position.x,
          position.y - localTransform.position.y,
          position.z - localTransform.position.z,
        )
      : null;
    const alreadyActualized = this.actualizationState === 'actualized' || this.actualizationState === 'forced';
    const canReuseLiveBinding = !this.awaitingAuthoritativeSpawn
      && !this.localPlayerDead
      && !options.forced
      && alreadyActualized
      && binding.isBound
      && !!liveEntityId;

    if (canReuseLiveBinding) {
      this.config.authorityCoordinator.forceAuthoritativeState(
        runtimePlayerId,
        multiplayerState.connected ? 'remote' : 'local',
        position,
        rotation ?? { x: 0, y: 0, z: 0 },
      );
      this.config.logDiagnostic('ACTUALIZATION SKIPPED', {
        playerId: runtimePlayerId,
        entityId: liveEntityId,
        tick: options.tick ?? this.lastValidSnapshotTick,
        forced: false,
        source: options.source ?? 'sync_local_player_to_authoritative_spawn',
        correctionDistance,
        actualizationState: this.actualizationState,
      });
      return;
    }

    this.config.resetPlayController();

    this.config.authorityCoordinator.forceAuthoritativeState(
      runtimePlayerId,
      multiplayerState.connected ? 'remote' : 'local',
      position,
      rotation ?? { x: 0, y: 0, z: 0 },
    );

    this.triggerLocalPlayerActualization({
      playerId: runtimePlayerId,
      entityId: this.config.getLocalPlayerEntity()?.id ?? null,
      tick: options.tick ?? this.lastValidSnapshotTick,
      forced: options.forced ?? false,
      source: options.source ?? 'sync_local_player_to_authoritative_spawn',
    });
  }

  requestAuthoritativeSpawnSync(): void {
    this.awaitingAuthoritativeSpawn = true;
    this.localPlayerDead = false;
    this.actualizationState = 'awaiting_snapshot';
    this.localPlayerFoundInSnapshot = false;
    this.lastValidSnapshotTick = null;
    this.actualizationLatencyMs = null;
    this.authoritativeSpawnRequestedAt = Engine.time.now();
    this.cancelActualizationFailsafe();
    this.scheduleActualizationFailsafe('request_authoritative_spawn_sync');
    this.config.stopInputSending();
  }

  private triggerLocalPlayerActualization(options: LocalPlayerActualizationTriggerOptions): void {
    const binding = this.config.getLocalBindingStatus();
    const playerId = options.playerId ?? this.config.getActiveRuntimePlayerId() ?? this.config.getMultiplayerState().playerId ?? binding.playerId ?? null;
    const entityId = options.entityId ?? binding.entityId ?? this.config.getLocalPlayerEntity()?.id ?? null;
    const tick = options.tick ?? this.lastValidSnapshotTick ?? this.config.getLastLocalSnapshotTick() ?? this.config.getLastAppliedSnapshotTick() ?? null;
    const forced = options.forced ?? false;
    const latencyMs = this.authoritativeSpawnRequestedAt > 0 ? Engine.time.now() - this.authoritativeSpawnRequestedAt : null;

    this.actualizationLatencyMs = latencyMs;
    this.actualizationState = forced ? 'forced' : 'actualized';
    this.awaitingAuthoritativeSpawn = false;
    this.localPlayerDead = false;
    this.authoritativeSpawnRequestedAt = 0;
    this.cancelActualizationFailsafe();

    this.config.logDiagnostic('ACTUALIZATION TRIGGERED', {
      playerId,
      entityId,
      tick,
      forced,
      latencyMs,
      source: options.source,
    });

    this.config.emitActualized({
      playerId,
      entityId,
      tick,
      forced,
      latencyMs,
      source: options.source,
    });

    if (playerId && entityId) {
      gameBus.emit('ENTITY_SPAWNED', {
        entityId,
        playerId,
        source: 'local_player_actualization',
        timestamp: Engine.time.now(),
      });
    }
  }

  scheduleActualizationFailsafe(source: string): void {
    this.cancelActualizationFailsafe();
    const multiplayerState = this.config.getMultiplayerState();
    if (!this.awaitingAuthoritativeSpawn || !multiplayerState.connected) return;

    this.actualizationTimeoutId = Engine.timer.setTimeout(() => {
      this.actualizationTimeoutId = null;
      const currentMultiplayerState = this.config.getMultiplayerState();
      if (!this.awaitingAuthoritativeSpawn || !currentMultiplayerState.connected) return;

      const snapshot = currentMultiplayerState.lastSnapshot;
      const binding = this.config.getLocalBindingStatus();
      const localTransform = this.config.getLocalTransform();
      if (!snapshot || !binding.isBound || !binding.entityId || !localTransform) return;

      // The SNAPSHOT's position, not the entity's. This failsafe exists because
      // the normal path did not run, and the normal path takes its position from
      // the authoritative snapshot. Re-asserting the entity's own transform can
      // never correct anything: on a late join the entity was just minted at the
      // world origin, so the failsafe pinned the player to the centre of the
      // Crownspire keep until the launch placed him — the "snaps to the middle
      // before going to his zone" report.
      const authoritativeEntity = this.findLocalAuthoritativeSnapshotEntity(
        snapshot.entities,
        currentMultiplayerState.playerId,
      );
      const position = authoritativeEntity?.position ?? localTransform.position;

      this.syncLocalPlayerToAuthoritativeSpawn(position, localTransform.rotation, {
        source: `${source}:timeout`,
        tick: snapshot.tick,
        forced: true,
      });
    }, this.config.actualizationTimeoutMs ?? 500);
  }

  private cancelActualizationFailsafe(): void {
    if (this.actualizationTimeoutId !== null) {
      Engine.timer.clearTimeout(this.actualizationTimeoutId);
      this.actualizationTimeoutId = null;
    }
  }

  private getExpectedLocalSnapshotIds(playerId: string | null): string[] {
    const binding = this.config.getLocalBindingStatus();
    const ids = new Set<string>();

    const addId = (value: unknown): void => {
      if (typeof value === 'string' && value.trim().length > 0) {
        ids.add(value);
      }
    };

    addId(playerId);
    addId(binding.playerId);
    addId(binding.networkEntityId);

    return [...ids];
  }
}