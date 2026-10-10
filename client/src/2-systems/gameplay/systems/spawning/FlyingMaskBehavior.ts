import { random as engineRandom } from '@engine/0-foundation/foundation/EngineGlobals';

export interface FlyingMaskMotionScratch {
  x: number;
  y: number;
  z: number;
}

export interface FlyingMaskPackAiSurface {
  resolveFlyMotion?(entityId: string, dt: number, out: FlyingMaskMotionScratch): boolean;
}

export interface FlyingMaskShootTarget {
  x: number;
  y: number;
  z: number;
}

export interface FlyingMaskBehaviorContext {
  packAiSurface?: FlyingMaskPackAiSurface | null;
  flyScratch: FlyingMaskMotionScratch;
  posBuffer: Float32Array;
  readBuffer: Float32Array;
  velBuffer: Float32Array;
  basePos: number;
  baseVel: number;
  yVelocity: number;
  idleBobTime: number;
  fireShot: (dummy: any, target: FlyingMaskShootTarget) => void;
  getLocalPlayerPosition: () => { x: number; y: number; z: number } | null;
}

export interface FlyingMaskDummyLike {
  enemyType: 'default' | 'flyingMask';
  visualEntityId?: string | null;
  position: [number, number, number];
  hoverY?: number;
  hitFlashTimer?: number;
  staggerTimer?: number;
  shootTimer?: number;
  orbitPhase?: number;
  orbitRadius?: number;
  baseY?: number;
  visualScale?: number;
  level?: number;
  variantId: any;
}

export class FlyingMaskBehavior {
  // Tuned to be easier to hit / track (float in view)
  private readonly orbitSpeed = Math.PI * 0.16; // rad/s
  private readonly baseHeight = 0.9; // above player/anchor
  private readonly shootIntervalMin = 0.9;
  private readonly shootIntervalMax = 1.4;
  private readonly bobSpeedFactor = 1.7;
  private readonly bobAmplitude = 0.16;

  update(
    dummy: FlyingMaskDummyLike,
    dt: number,
    ctx: FlyingMaskBehaviorContext,
  ): void {
    const visualEntityId = dummy.visualEntityId ?? null;

    // Pack-driven flight takes priority (owns altitude/hover)
    if (
      visualEntityId &&
      ctx.packAiSurface?.resolveFlyMotion?.(visualEntityId, dt, ctx.flyScratch) === true
    ) {
      const motion = ctx.flyScratch;
      const nextX = ctx.readBuffer[ctx.basePos] + motion.x * dt;
      const nextZ = ctx.readBuffer[ctx.basePos + 2] + motion.z * dt;

      ctx.posBuffer[ctx.basePos] = nextX;
      ctx.posBuffer[ctx.basePos + 1] = motion.y;
      ctx.posBuffer[ctx.basePos + 2] = nextZ;

      ctx.velBuffer[ctx.baseVel] = motion.x;
      ctx.velBuffer[ctx.baseVel + 1] =
        dt > 0 ? (motion.y - dummy.position[1]) / dt : 0;
      ctx.velBuffer[ctx.baseVel + 2] = motion.z;

      dummy.position[0] = nextX;
      dummy.position[1] = motion.y;
      dummy.position[2] = nextZ;
      dummy.hoverY = motion.y;

      if (typeof dummy.hitFlashTimer === 'number') {
        dummy.hitFlashTimer = Math.max(0, dummy.hitFlashTimer - dt);
      }
      if (typeof dummy.staggerTimer === 'number') {
        dummy.staggerTimer = Math.max(0, dummy.staggerTimer - dt);
      }

      if (typeof dummy.shootTimer === 'number') {
        dummy.shootTimer -= dt;
        if (dummy.shootTimer <= 0) {
          const local = ctx.getLocalPlayerPosition();
          if (local) {
            ctx.fireShot(dummy, {
              x: local.x,
              y: local.y + 0.4,
              z: local.z,
            });
            const range = this.shootIntervalMax - this.shootIntervalMin;
            dummy.shootTimer = this.shootIntervalMin + engineRandom.next() * range;
          }
        }
      }
      return;
    }

    // Fallback: legacy player-orbit (kept for non-pack cases)
    const orbitPhase = ((dummy.orbitPhase ?? 0) + dt * this.orbitSpeed) % (Math.PI * 2);
    dummy.orbitPhase = orbitPhase;
    const radius = dummy.orbitRadius ?? 3.2;

    const localPlayer = ctx.getLocalPlayerPosition();
    const targetCenter = localPlayer ?? {
      x: dummy.position[0],
      y: dummy.baseY ?? dummy.position[1],
      z: dummy.position[2],
    };

    const orbitX = targetCenter.x + Math.cos(orbitPhase) * radius;
    const orbitZ = targetCenter.z + Math.sin(orbitPhase) * radius;
    const orbitY =
      targetCenter.y +
      this.baseHeight +
      Math.sin(ctx.idleBobTime * this.bobSpeedFactor) * this.bobAmplitude;

    ctx.posBuffer[ctx.basePos] = orbitX;
    ctx.posBuffer[ctx.basePos + 1] = orbitY;
    ctx.posBuffer[ctx.basePos + 2] = orbitZ;

    const invDt = dt > 0 ? 1 / dt : 0;
    ctx.velBuffer[ctx.baseVel] = (orbitX - dummy.position[0]) * invDt;
    ctx.velBuffer[ctx.baseVel + 1] = (orbitY - dummy.position[1]) * invDt;
    ctx.velBuffer[ctx.baseVel + 2] = (orbitZ - dummy.position[2]) * invDt;

    dummy.position[0] = orbitX;
    dummy.position[1] = orbitY;
    dummy.position[2] = orbitZ;
    dummy.hoverY = orbitY;

    if (typeof dummy.hitFlashTimer === 'number') {
      dummy.hitFlashTimer = Math.max(0, dummy.hitFlashTimer - dt);
    }
    if (typeof dummy.staggerTimer === 'number') {
      dummy.staggerTimer = Math.max(0, dummy.staggerTimer - dt);
    }

    if (typeof dummy.shootTimer === 'number') {
      dummy.shootTimer -= dt;
      if (dummy.shootTimer <= 0) {
        if (localPlayer) {
          ctx.fireShot(dummy, {
            x: localPlayer.x,
            y: localPlayer.y + 0.4,
            z: localPlayer.z,
          });
          const range = this.shootIntervalMax - this.shootIntervalMin;
          dummy.shootTimer = this.shootIntervalMin + engineRandom.next() * range;
        }
      }
    }
  }
}
