// File: client/src/2-gameplay/net/ClientNetworkSyncBridge.ts
// Phase 5 — Client Network Sync Bridge.
//
// Integrates BinaryPacketProtocol, ClientPredictionMath, and
// EntityReplicationBuffer. Packs player move inputs, sends binary frames,
// receives server state snapshots, and applies reconciliation & interpolation
// to world entities.
//
// Pure data; no DOM, no WebRTC, no Socket imports. Deterministic given
// caller-supplied inputs and server snapshots.
//
// Layer rule: imports from 0-foundation, 1-kernel, and within 2-gameplay.

import { Vec3 } from '@engine/1-kernel/core/runtime';
import { BinaryPacketWriter, BinaryPacketReader, PACKET_MAGIC, PACKET_PROTOCOL_VERSION, PacketTag, quantizeCoord, dequantizeCoord, quantizeAngle, dequantizeAngle } from '../../1-kernel/netcode/BinaryPacketProtocol';
import {
  PredictionHistoryRingbuffer,
  checkReconciliation,
  applyReconciliation,
  type PredictionEntry,
  type ReconciliationResult,
  RttTracker,
} from '../../1-kernel/netcode/ClientPredictionMath';
import { EntityReplicationBuffer, type ReplicationFrame } from '../../1-kernel/netcode/EntityReplicationBuffer';
import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type EntityId = string;

export interface PlayerInput {
  readonly tick: number;
  readonly forward: number; // -1..1
  readonly strafe: number; // -1..1
  readonly yaw: number; // radians
  readonly pitch: number; // radians
  readonly jump: boolean;
  readonly attack: boolean;
}

export interface ServerSnapshot {
  readonly tick: number;
  readonly serverTimeMs: number;
  readonly entities: ReadonlyArray<{
    readonly entityId: string;
    readonly position: { x: number; y: number; z: number };
    readonly velocity: { x: number; y: number; z: number };
    readonly yaw: number;
  }>;
}

export interface ClientSyncState {
  readonly localPlayerId: string;
  readonly localPosition: { x: number; y: number; z: number };
  readonly localYaw: number;
  readonly predictedPosition: { x: number; y: number; z: number };
  readonly correctedPosition: { x: number; y: number; z: number } | null;
  readonly reconciliationDeviation: number;
  readonly rttMs: number | null;
  readonly interpolatedEntities: ReadonlyArray<{
    readonly entityId: string;
    readonly position: { x: number; y: number; z: number };
    readonly yaw: number;
    readonly tick: number;
  }>;
}

export interface ClientNetworkSyncOptions {
  /** Local player entity id. */
  readonly localPlayerId: string;
  /** Reconciliation correction threshold (metres). Default 0.1. */
  readonly correctionThreshold?: number;
  /** Prediction history capacity. Default 120. */
  readonly predictionCapacity?: number;
  /** Replication buffer capacity per entity. Default 8. */
  readonly replicationCapacity?: number;
  /** RTT tracker alpha. Default 0.25. */
  readonly rttAlpha?: number;
}

export class ClientNetworkSyncBridge {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly localPlayerId: string;
  private readonly correctionThreshold: number;

  private readonly writer = new BinaryPacketWriter();
  private reader = new BinaryPacketReader(new Uint8Array(0));
  private readonly predictionHistory = new PredictionHistoryRingbuffer();
  private readonly rttTracker = new RttTracker();
  private readonly replicationBuffer = new EntityReplicationBuffer();

  private localPosition = new Vec3(0, 0, 0);
  private localVelocity = new Vec3(0, 0, 0);
  private localYaw = 0;
  private localPitch = 0;

  private lastSendTick = 0;
  private lastAckTick = 0;
  private lastServerTick = 0;
  private lastServerTimeMs = 0;

  constructor(options: ClientNetworkSyncOptions, eventBus?: EventBus<Record<string, unknown>>) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.localPlayerId = options.localPlayerId;
    this.correctionThreshold = options.correctionThreshold ?? 0.1;
    this.predictionHistory = new PredictionHistoryRingbuffer(options.predictionCapacity);
    this.rttTracker = new RttTracker(options.rttAlpha);
    this.replicationBuffer = new EntityReplicationBuffer(options.replicationCapacity);
  }

  /** Subscribe to network events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a network event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Local player id. */
  get playerId(): string {
    return this.localPlayerId;
  }

  /** Current RTT in ms, or null. */
  get rttMs(): number | null {
    return this.rttTracker.rttMs;
  }

  /** Current reconciliation deviation (metres). */
  get reconciliationDeviation(): number {
    return this._lastReconciliation?.deviation ?? 0;
  }

  private _lastReconciliation: ReconciliationResult | null = null;

  /** Current tick. */
  get currentTick(): number {
    return this.lastSendTick;
  }

  // ─── Input packing ──────────────────────────────────────────────────────

  /**
   * Pack a player input into a binary frame ready to send to the server.
   * Returns the Uint8Array payload (without magic/version header).
   */
  packPlayerInput(input: PlayerInput): Uint8Array {
    this.writer.reset();
    this.writer.writeHeader(PACKET_MAGIC, PACKET_PROTOCOL_VERSION);
    this.writer.writeTag(PacketTag.PLAYER_INPUT);
    this.writer.writeUint32(input.tick);
    this.writer.writeFloat32(input.forward);
    this.writer.writeFloat32(input.strafe);
    this.writer.writeAngleQuantized(input.yaw);
    this.writer.writeAngleQuantized(input.pitch);
    this.writer.writeBool(input.jump);
    this.writer.writeBool(input.attack);

    const bytes = this.writer.finish();
    this.lastSendTick = input.tick;

    // Store in prediction history.
    const entry: PredictionEntry = {
      tick: input.tick,
      input,
      predictedPosition: new Vec3(this.localPosition.x, this.localPosition.y, this.localPosition.z),
      predictedVelocity: new Vec3(this.localVelocity.x, this.localVelocity.y, this.localVelocity.z),
    };
    this.predictionHistory.push(entry);

    this.emit('input_packed', { tick: input.tick, byteLength: bytes.length });
    return bytes;
  }

  /**
   * Unpack a received binary frame into a server snapshot.
   * Returns null when the frame is invalid or not a snapshot.
   */
  unpackServerFrame(data: Uint8Array | ArrayBuffer): ServerSnapshot | null {
    try {
      this.reader = new BinaryPacketReader(data);
      const version = this.reader.readHeader(PACKET_MAGIC);
      const tag = this.reader.readTag();

      if (tag !== PacketTag.SNAPSHOT_DIFF) return null;

      const tick = this.reader.readUint32();
      const serverTimeMs = this.reader.readFloat32();
      const entityCount = this.reader.readPackedUint();

      const entities: Array<{
        readonly entityId: string;
        readonly position: { x: number; y: number; z: number };
        readonly velocity: { x: number; y: number; z: number };
        readonly yaw: number;
      }> = [];
      for (let i = 0; i < entityCount; i += 1) {
        const entityId = this.reader.readString();
        const position = this.reader.readVec3Quantized();
        const velocity = this.reader.readVec3Quantized();
        const yaw = this.reader.readAngleQuantized();
        entities.push({ entityId, position: { x: position.x, y: position.y, z: position.z }, velocity: { x: velocity.x, y: velocity.y, z: velocity.z }, yaw });
      }

      this.lastServerTick = tick;
      this.lastServerTimeMs = serverTimeMs;

      const snapshot: ServerSnapshot = { tick, serverTimeMs, entities };
      this.emit('snapshot_received', { tick, entityCount, at: serverTimeMs });
      return snapshot;
    } catch {
      return null;
    }
  }

  /**
   * Apply a server snapshot: insert entities into the replication buffer and
   * run reconciliation for the local player.
   */
  applySnapshot(snapshot: ServerSnapshot): ClientSyncState {
    // Insert all entity frames into the replication buffer.
    for (const ent of snapshot.entities) {
      const frame: ReplicationFrame = {
        tick: snapshot.tick,
        position: new Vec3(ent.position.x, ent.position.y, ent.position.z),
        velocity: new Vec3(ent.velocity.x, ent.velocity.y, ent.velocity.z),
        yaw: ent.yaw,
        receivedAtMs: snapshot.serverTimeMs,
      };
      this.replicationBuffer.insert(ent.entityId, frame);
    }

    // Reconcile local player position against server.
    const serverEnt = snapshot.entities.find((e) => e.entityId === this.localPlayerId);
    let correctedPosition: { x: number; y: number; z: number } | null = null;

    if (serverEnt) {
      const result = checkReconciliation(
        serverEnt.position,
        serverEnt.velocity,
        { x: this.localPosition.x, y: this.localPosition.y, z: this.localPosition.z },
        this.correctionThreshold,
      );

      const replayed = applyReconciliation(result, this.predictionHistory, this.lastAckTick);
      this._lastReconciliation = replayed;
      this.lastAckTick = snapshot.tick;

      if (replayed.corrected) {
        this.localPosition = new Vec3(replayed.correctedPosition.x, replayed.correctedPosition.y, replayed.correctedPosition.z);
        this.localVelocity = new Vec3(replayed.correctedVelocity.x, replayed.correctedVelocity.y, replayed.correctedVelocity.z);
        correctedPosition = { x: this.localPosition.x, y: this.localPosition.y, z: this.localPosition.z };

        this.emit('reconciliation', {
          tick: snapshot.tick,
          deviation: replayed.deviation,
          corrected: true,
          inputsReplayed: replayed.inputsReplayed,
        });
      } else {
        this.emit('reconciliation', {
          tick: snapshot.tick,
          deviation: replayed.deviation,
          corrected: false,
          inputsReplayed: 0,
        });
      }
    }

    return this.buildSyncState(correctedPosition);
  }

  /**
   * Apply local input prediction (call before sending input).
   * Updates local position based on input and returns the predicted state.
   */
  applyLocalInput(input: PlayerInput, dtSec: number): void {
    const speed = 5.0;
    const moveX = Math.sin(this.localYaw) * input.strafe + Math.cos(this.localYaw) * input.forward;
    const moveZ = Math.cos(this.localYaw) * input.strafe - Math.sin(this.localYaw) * input.forward;

    this.localVelocity = new Vec3(moveX * speed, 0, moveZ * speed);
    this.localPosition = new Vec3(
      this.localPosition.x + this.localVelocity.x * dtSec,
      this.localPosition.y,
      this.localPosition.z + this.localVelocity.z * dtSec,
    );
    this.localYaw = input.yaw;
    this.localPitch = input.pitch;
  }

  /** Build the current sync state for rendering. */
  buildSyncState(correctedPosition: { x: number; y: number; z: number } | null = null): ClientSyncState {
    const interpolated: Array<{
      readonly entityId: string;
      readonly position: { x: number; y: number; z: number };
      readonly yaw: number;
      readonly tick: number;
    }> = [];
    const alpha = this.predictionHistory.size > 0 ? 0.5 : 0; // sub-tick alpha from time loop

    for (const [entityId] of this.replicationBuffer['entries']) {
      const interp = this.replicationBuffer.interpolate(entityId, this.lastServerTick, alpha);
      if (interp) {
        interpolated.push({
          entityId,
          position: { x: interp.position.x, y: interp.position.y, z: interp.position.z },
          yaw: interp.yaw,
          tick: interp.tick,
        });
      }
    }

    return {
      localPlayerId: this.localPlayerId,
      localPosition: { x: this.localPosition.x, y: this.localPosition.y, z: this.localPosition.z },
      localYaw: this.localYaw,
      predictedPosition: correctedPosition
        ? { x: correctedPosition.x, y: correctedPosition.y, z: correctedPosition.z }
        : { x: this.localPosition.x, y: this.localPosition.y, z: this.localPosition.z },
      correctedPosition,
      reconciliationDeviation: this._lastReconciliation?.deviation ?? 0,
      rttMs: this.rttTracker.rttMs,
      interpolatedEntities: interpolated,
    };
  }

  /** Feed an RTT sample (milliseconds). */
  updateRTT(sampleMs: number): void {
    this.rttTracker.update(sampleMs);
    this.emit('rtt_updated', { rttMs: sampleMs });
  }

  /** Evict stale entity snapshots. Returns dropped entity count. */
  evictStale(nowMs: number, maxAgeMs: number): number {
    return this.replicationBuffer.evictStale(nowMs, maxAgeMs);
  }

  /** Clear all network state (disconnect / new session). */
  clear(): void {
    this.writer.reset();
    this.reader = new BinaryPacketReader(new Uint8Array(0));
    this.predictionHistory.clear();
    this.rttTracker.reset();
    this.replicationBuffer.clear();
    this.localPosition = new Vec3(0, 0, 0);
    this.localVelocity = new Vec3(0, 0, 0);
    this.localYaw = 0;
    this.localPitch = 0;
    this.lastSendTick = 0;
    this.lastAckTick = 0;
    this.lastServerTick = 0;
    this.lastServerTimeMs = 0;
    this._lastReconciliation = null;
  }
}
