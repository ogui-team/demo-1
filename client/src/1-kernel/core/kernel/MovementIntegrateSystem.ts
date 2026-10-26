import { EntityRegistry } from './EntityRegistry';
import { VelocityStorage } from './VelocityStorage';
import { PHYSICS_CONSTANTS } from '@shared/contracts';
import type { BufferSystem, EntityHandle, KernelCommandConsumer } from './types';

interface MoveCommandPayload {
  handle?: unknown;
  moveX?: unknown;
  moveY?: unknown;
  moveZ?: unknown;
  speed?: unknown;
}

interface MovementIntegrateSystemConfig {
  entityRegistry: EntityRegistry;
  velocityStorage: VelocityStorage;
  resolveHandleByPlayerId?: (playerId: string) => EntityHandle | null;
  isReconciling?: () => boolean;
  defaultSpeed?: number;
  /** When false, gravity is NOT applied here — the network prediction layer
   *  (`applyInput`) owns gravity and ground contact in multiplayer. Defaults
   *  to true for single-player / local-authority modes. */
  applyGravity?: boolean;
}

function toFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export class MovementIntegrateSystem implements BufferSystem {
  readonly id = 'movementIntegrateSystem';

  private readonly entityRegistry: EntityRegistry;
  private readonly velocityStorage: VelocityStorage;
  private readonly resolveHandleByPlayerId?: (playerId: string) => EntityHandle | null;
  private readonly isReconciling: () => boolean;
  private readonly defaultSpeed: number;
  private applyGravity: boolean;
  private activeCount = 0;

  constructor(config: MovementIntegrateSystemConfig) {
    this.entityRegistry = config.entityRegistry;
    this.velocityStorage = config.velocityStorage;
    this.resolveHandleByPlayerId = config.resolveHandleByPlayerId;
    this.isReconciling = config.isReconciling ?? (() => false);
    this.defaultSpeed = config.defaultSpeed ?? 6;
    this.applyGravity = config.applyGravity ?? true;
  }

  /** Enable or disable gravity application in `execute()`. Used by the
   *  multiplayer coordinator to disable kernel gravity when network
   *  prediction (`applyInput`) owns gravity and ground contact. */
  setApplyGravity(applyGravity: boolean): void {
    this.applyGravity = applyGravity;
  }

  readonly consumeCommand: KernelCommandConsumer = (
    _seq,
    _tick,
    _timestamp,
    _source,
    type,
    playerId,
    payload,
  ) => {
    if (type !== 'MOVE_CMD') {
      return;
    }

    const movePayload = (payload ?? {}) as MoveCommandPayload;
    const explicitHandle = typeof movePayload.handle === 'number' ? movePayload.handle : null;
    const resolvedHandle = explicitHandle
      ?? (playerId && this.resolveHandleByPlayerId ? this.resolveHandleByPlayerId(playerId) : null);

    if (resolvedHandle == null) {
      return;
    }

    const dense = this.entityRegistry.getDenseIndex(resolvedHandle);
    if (dense < 0) {
      return;
    }

    const speed = toFiniteNumber(movePayload.speed, this.defaultSpeed);
    const moveX = toFiniteNumber(movePayload.moveX, 0);
    const moveY = toFiniteNumber(movePayload.moveY, 0);
    const moveZ = toFiniteNumber(movePayload.moveZ, 0);

    // Only overwrite the vertical velocity when there is an explicit jump
    // impulse (moveY !== 0). Otherwise the kernel's gravity integration in
    // execute() would be wiped every frame, and the player would never fall.
    const velX = moveX * speed;
    const velY = moveY !== 0 ? moveY * speed : null;
    const velZ = moveZ * speed;

    const current = this.velocityStorage.getAuthoritativeBuffer();
    const base = dense * 3;
    this.velocityStorage.setAuthoritativeXYZ(
      dense,
      velX,
      velY === null ? current[base + 1] : velY,
      velZ,
    );
  };

  setActiveCount(count: number): void {
    this.activeCount = count;
  }

  execute(positionWriteBuffer: Float32Array, dt: number): void {
    // ─ FIX: Don't block movement during reconciliation ─
    // Reconciliation happens at the NETWORK layer (lerp correction),
    // not here. This layer should always integrate velocity.
    // Blocking here causes complete movement freeze if isReconciling
    // gets stuck TRUE (which shouldn't happen, but prevents disaster).
    
    const velocity = this.velocityStorage.getAuthoritativeBuffer();
    const gravityY = this.applyGravity ? -PHYSICS_CONSTANTS.PLAYER_GRAVITY : 0;
    const limit = this.activeCount * 3;
    for (let i = 0; i < limit; i += 3) {
      // Apply gravity to the vertical component every frame so the player
      // falls when not grounded instead of sliding gently down.
      // In multiplayer, gravity is owned by `applyInput` (network prediction),
      // so kernel gravity is disabled here to avoid double-application.
      velocity[i + 1] += gravityY * dt;
      positionWriteBuffer[i] += velocity[i] * dt;
      positionWriteBuffer[i + 1] += velocity[i + 1] * dt;
      positionWriteBuffer[i + 2] += velocity[i + 2] * dt;
    }
  }
}
