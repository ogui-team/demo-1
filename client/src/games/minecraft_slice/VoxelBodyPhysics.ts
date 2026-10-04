/**
 * VoxelBodyPhysics
 * ================
 * Swept AABB movement against the voxel grid, shared by the player and the mobs.
 *
 * Kept free of THREE on purpose: the player body in `MinecraftSliceRuntime` and
 * every mob in `VoxelMob` are plain `{x, y, z}` structs, so the collision solver
 * is unit-testable and there is no Vector3 allocation in the per-frame path.
 *
 * Resolution order is vertical first, then X, then Z, with a step-up retry for
 * the two horizontal axes. The vertical pass runs first on purpose: it is what
 * re-establishes `onGround` for the current frame, which the step-up retry then
 * needs. Splitting the frame delta into sub-steps of at most MAX_SUB_STEP metres
 * is what stops a sprinting body from tunnelling through a one-block wall.
 */

import { isLiquidBlock, type BlockId } from './VoxelBlocks';
import { boxFromBody, type Box3 } from './VoxelWorld';

/**
 * What the solver needs from a world.
 *
 * Structural on purpose, and this is the seam that makes the slice portable. A
 * host only has to answer two questions — what is in this cell, and does this box
 * hit anything — and gets the full sweep solver back. `VoxelWorld` satisfies it,
 * and so does a host whose terrain is a function rather than an array (see
 * `games/aurelia_voxel/AureliaVoxelLayer.ts`, which is exactly that case).
 */
export interface VoxelSolidWorld {
  getBlock(x: number, y: number, z: number): BlockId;
  isBoxSolid(box: Box3): boolean;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface VoxelBody {
  /** Feet centre. */
  position: Vec3;
  velocity: Vec3;
  width: number;
  height: number;
  onGround: boolean;
  inLiquid: boolean;
}

export interface MoveIntent {
  /** -1 (back) .. 1 (forward), already relative to the view yaw. */
  forward: number;
  /** -1 (left) .. 1 (right), already relative to the view yaw. */
  strafe: number;
  jump: boolean;
  sprint: boolean;
}

export interface BodyPhysicsConfig {
  walkSpeed: number;
  sprintSpeed: number;
  acceleration: number;
  airControl: number;
  friction: number;
  jumpSpeed: number;
  gravity: number;
  terminalVelocity: number;
  stepHeight: number;
  swimSpeed: number;
  swimUpSpeed: number;
  waterGravity: number;
}

/** Longest distance a body may travel in one collision sub-step. */
const MAX_SUB_STEP = 0.35;

/** Contact epsilon so a resolved body never re-tests as overlapping. */
const SKIN = 1e-4;

export const DEFAULT_PLAYER_PHYSICS: BodyPhysicsConfig = {
  walkSpeed: 4.4,
  sprintSpeed: 6.6,
  acceleration: 42,
  airControl: 0.28,
  friction: 12,
  jumpSpeed: 8.2,
  gravity: 24,
  terminalVelocity: 42,
  stepHeight: 1.05,
  swimSpeed: 3.2,
  swimUpSpeed: 3.4,
  waterGravity: 6,
};

export const DEFAULT_MOB_PHYSICS: BodyPhysicsConfig = {
  ...DEFAULT_PLAYER_PHYSICS,
  walkSpeed: 2.6,
  sprintSpeed: 3.9,
  jumpSpeed: 7.4,
  acceleration: 26,
};

export function createBody(position: Vec3, width: number, height: number): VoxelBody {
  return {
    position: { x: position.x, y: position.y, z: position.z },
    velocity: { x: 0, y: 0, z: 0 },
    width,
    height,
    onGround: false,
    inLiquid: false,
  };
}

function approach(current: number, target: number, maxDelta: number): number {
  const diff = target - current;
  if (Math.abs(diff) <= maxDelta) return target;
  return current + Math.sign(diff) * maxDelta;
}

export class VoxelBodyPhysics {
  constructor(
    private readonly world: VoxelSolidWorld,
    private readonly config: BodyPhysicsConfig = DEFAULT_PLAYER_PHYSICS,
  ) {}

  getConfig(): BodyPhysicsConfig {
    return this.config;
  }

  getBodyBox(body: VoxelBody): Box3 {
    return boxFromBody(body.position, body.width, body.height);
  }

  /** Integrate one frame. `yaw` is the camera yaw in radians (0 looks down -Z). */
  integrate(body: VoxelBody, dt: number, intent: MoveIntent, yaw: number): void {
    const safeDt = Math.min(Math.max(dt, 0), 0.1);
    this.refreshLiquid(body);
    this.applyJump(body, intent);
    this.applyHorizontalIntent(body, intent, yaw, safeDt);
    this.applyGravity(body, safeDt);
    this.applyMovement(body, safeDt);
  }

  private refreshLiquid(body: VoxelBody): void {
    const block = this.world.getBlock(
      Math.floor(body.position.x),
      Math.floor(body.position.y + 0.4),
      Math.floor(body.position.z),
    );
    body.inLiquid = isLiquidBlock(block);
  }

  private applyJump(body: VoxelBody, intent: MoveIntent): void {
    if (!intent.jump) return;
    if (body.inLiquid) {
      body.velocity.y = Math.max(body.velocity.y, this.config.swimUpSpeed);
      return;
    }
    if (!body.onGround) return;
    body.velocity.y = this.config.jumpSpeed;
    body.onGround = false;
  }

  private applyHorizontalIntent(
    body: VoxelBody,
    intent: MoveIntent,
    yaw: number,
    dt: number,
  ): void {
    const cfg = this.config;
    const speed = body.inLiquid
      ? cfg.swimSpeed
      : intent.sprint
        ? cfg.sprintSpeed
        : cfg.walkSpeed;

    const sin = Math.sin(yaw);
    const cos = Math.cos(yaw);
    // Forward is the view direction projected onto the ground plane. With a YXZ
    // camera, yaw 0 looks down -Z, hence the negated z term.
    const wishX = intent.strafe * cos - intent.forward * sin;
    const wishZ = -intent.strafe * sin - intent.forward * cos;

    const wishLength = Math.hypot(wishX, wishZ);
    const targetX = wishLength > 1e-4 ? (wishX / wishLength) * speed : 0;
    const targetZ = wishLength > 1e-4 ? (wishZ / wishLength) * speed : 0;

    const control = body.onGround || body.inLiquid ? 1 : cfg.airControl;
    const rate = cfg.acceleration * control;
    body.velocity.x = approach(body.velocity.x, targetX, rate * dt);
    body.velocity.z = approach(body.velocity.z, targetZ, rate * dt);

    if (body.onGround && wishLength < 1e-4) {
      const drop = Math.min(cfg.friction * dt, 1);
      body.velocity.x -= body.velocity.x * drop;
      body.velocity.z -= body.velocity.z * drop;
    }
  }

  private applyGravity(body: VoxelBody, dt: number): void {
    const cfg = this.config;
    if (body.inLiquid) {
      body.velocity.y -= cfg.waterGravity * dt;
      if (body.velocity.y < -3.5) body.velocity.y = -3.5;
      return;
    }
    body.velocity.y -= cfg.gravity * dt;
    if (body.velocity.y < -cfg.terminalVelocity) {
      body.velocity.y = -cfg.terminalVelocity;
    }
  }

  private applyMovement(body: VoxelBody, dt: number): void {
    const dx = body.velocity.x * dt;
    const dy = body.velocity.y * dt;
    const dz = body.velocity.z * dt;

    const longest = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz));
    const steps = Math.max(1, Math.ceil(longest / MAX_SUB_STEP));

    body.onGround = false;

    for (let i = 0; i < steps; i++) {
      this.moveVertical(body, dy / steps);
      this.moveHorizontal(body, dx / steps, dz / steps);
    }
  }

  private moveVertical(body: VoxelBody, deltaY: number): void {
    if (deltaY === 0) return;
    const targetY = body.position.y + deltaY;
    if (this.world.isBoxSolid(this.boxAt(body, body.position.x, targetY, body.position.z))) {
      // Snap flush to the blocking block's face. The face is derived from the
      // BLOCKED position, not the current one: a body falling from y=1.02 by
      // 0.05 lands on top of the block at y=0, i.e. y=1, and resolving from the
      // current y instead would snap it up to y=2 and pop it through the floor.
      if (deltaY < 0) {
        body.position.y = Math.floor(targetY) + 1;
        body.onGround = true;
      } else {
        body.position.y = Math.floor(targetY + body.height) - body.height - SKIN;
      }
      body.velocity.y = 0;
      return;
    }
    body.position.y = targetY;
  }

  private moveHorizontal(body: VoxelBody, deltaX: number, deltaZ: number): void {
    if (deltaX !== 0) this.moveHorizontalAxis(body, deltaX, 'x');
    if (deltaZ !== 0) this.moveHorizontalAxis(body, deltaZ, 'z');
  }

  private moveHorizontalAxis(body: VoxelBody, delta: number, axis: 'x' | 'z'): void {
    const start = axis === 'x' ? body.position.x : body.position.z;
    const startY = body.position.y;
    const target = axis === 'x'
      ? this.boxAt(body, start + delta, startY, body.position.z)
      : this.boxAt(body, body.position.x, startY, start + delta);

    if (!this.world.isBoxSolid(target)) {
      if (axis === 'x') body.position.x = start + delta;
      else body.position.z = start + delta;
      return;
    }

    // Blocked. Try to walk up the obstacle before declaring a wall: a body that
    // was grounded this frame may step onto a one-block ledge.
    if (body.onGround) {
      const stepY = startY + this.config.stepHeight;
      const steppedUp = axis === 'x'
        ? this.boxAt(body, start + delta, stepY, body.position.z)
        : this.boxAt(body, body.position.x, stepY, start + delta);

      if (!this.world.isBoxSolid(steppedUp)) {
        if (axis === 'x') body.position.x = start + delta;
        else body.position.z = start + delta;
        body.position.y = this.settleDown(body, stepY, startY);
        return;
      }
    }

    if (axis === 'x') {
      body.position.x = this.resolveHorizontal(start, delta, body.width / 2);
      body.velocity.x = 0;
    } else {
      body.position.z = this.resolveHorizontal(start, delta, body.width / 2);
      body.velocity.z = 0;
    }
  }

  /** Snap flush against the blocking block face instead of leaving a gap. */
  private resolveHorizontal(start: number, delta: number, half: number): number {
    if (delta > 0) {
      return Math.floor(start + half + delta) - half - SKIN;
    }
    return Math.floor(start - half + delta) + 1 + half + SKIN;
  }

  /**
   * After a successful step-up, drop the body back onto the surface it stepped
   * onto. Bounded by the step height so a body can never tunnel downward here.
   */
  private settleDown(body: VoxelBody, fromY: number, floorReference: number): number {
    let probe = fromY;
    const lowest = Math.max(floorReference, fromY - this.config.stepHeight);
    while (probe - 0.05 > lowest) {
      const candidateY = probe - 0.05;
      const box = this.boxAt(body, body.position.x, candidateY, body.position.z);
      if (this.world.isBoxSolid(box)) break;
      probe = candidateY;
    }
    return probe;
  }

  private boxAt(body: VoxelBody, x: number, y: number, z: number): Box3 {
    return {
      minX: x - body.width / 2,
      minY: y,
      minZ: z - body.width / 2,
      maxX: x + body.width / 2,
      maxY: y + body.height,
      maxZ: z + body.width / 2,
    };
  }
}
