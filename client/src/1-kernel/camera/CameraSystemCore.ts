// File: client/src/1-kernel/camera/CameraSystemCore.ts
// Phase 3 & 4 — ARPG Camera System Core.
//
// Classic Diablo-style isometric 3D camera controller with spring-arm
// obstacle/wall avoidance, integrated trauma-based camera shake buffer,
// smooth target tracking, and orbit/fly-cam mode toggles.
//
// Pure math; no render/DOM/three.js imports. Deterministic: same inputs +
// delta time → same camera state. Obstacle distances are fed in by the caller
// (physics/raycast layer), so this module stays render-agnostic.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { Vec3, Quaternion } from '@engine/1-kernel/core/public-api';
import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type CameraMode = 'isometric' | 'orbit' | 'fly';

export interface CameraConfig {
  /** Target follow distance (spring arm length). Default 8. */
  readonly distance: number;
  /** Minimum spring-arm compression. Default 2. */
  readonly minDistance: number;
  /** Camera pitch (elevation) in radians. Default -0.6 (~-34° Diablo iso). */
  readonly pitch: number;
  /** Camera yaw in radians. Default 0. */
  readonly yaw: number;
  /** Field of view in radians. Default 1.0 (~57°). */
  readonly fov: number;
  /** Target smoothing factor 0..1 per second. Default 8. */
  readonly followSharpness: number;
  /** Whether the camera orbits the target. Default true. */
  readonly orbitEnabled: boolean;
  /** Collision radius of the spring arm sphere. Default 0.25. */
  readonly collisionRadius: number;
}

const DEFAULT_CONFIG: Required<CameraConfig> = {
  distance: 8,
  minDistance: 2,
  pitch: -0.6,
  yaw: 0,
  fov: 1.0,
  followSharpness: 8,
  orbitEnabled: true,
  collisionRadius: 0.25,
};

export interface CameraObstacle {
  readonly id: string;
  readonly min: { x: number; y: number; z: number };
  readonly max: { x: number; y: number; z: number };
}

export interface CameraState {
  readonly position: Vec3;
  readonly target: Vec3;
  readonly forward: Vec3;
  readonly up: Vec3;
  readonly right: Vec3;
  readonly distance: number; // current (possibly compressed) spring-arm length
  readonly fov: number;
  readonly mode: CameraMode;
  readonly shakeOffset: Vec3;
  readonly viewMatrixDirty: boolean;
}

export interface CameraInput {
  /** Desired target position the camera should look at / follow. */
  readonly lookAt: { x: number; y: number; z: number };
  /** Desired camera position override for fly mode. */
  readonly position?: { x: number; y: number; z: number };
  /** Yaw delta in radians this frame. */
  readonly yawDelta?: number;
  /** Pitch delta in radians this frame. */
  readonly pitchDelta?: number;
  /** Zoom delta (positive = closer). */
  readonly zoomDelta?: number;
  /** Trauma impulse 0..1 added to the shake buffer. */
  readonly shakeTrauma?: number;
}

export interface ShakeSample {
  readonly offset: Vec3;
  readonly intensity: number;
}

export class CameraSystemCore {
  private readonly config: Required<CameraConfig>;
  private readonly eventBus: EventBus<Record<string, unknown>>;

  private mode: CameraMode = 'isometric';
  private position = new Vec3(0, 10, -10);
  private target = new Vec3(0, 0, 0);
  private desiredTarget = new Vec3(0, 0, 0);
  private pitch = -0.6;
  private yaw = 0;
  private distance = 8;
  private desiredDistance = 8;
  private fov = 1.0;
  private followSharpness = 8;

  // Trauma-based shake (screen shake from explosions/heavy hits).
  private trauma = 0;
  private traumaDecay = 2; // per second
  private shakeDuration = 0;
  private shakeTime = 0;

  private viewDirty = true;

  constructor(config: Partial<CameraConfig> = {}, eventBus?: EventBus<Record<string, unknown>>) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.distance = this.config.distance;
    this.desiredDistance = this.config.distance;
    this.pitch = this.config.pitch;
    this.yaw = this.config.yaw;
    this.fov = this.config.fov;
    this.followSharpness = this.config.followSharpness;
    this.mode = this.config.orbitEnabled ? 'isometric' : 'fly';
    this.position = this.orbitPosition(this.target, this.yaw, this.pitch, this.distance);
    this.viewDirty = true;
  }
  /** Subscribe to camera events (mode switched, shake started, etc.). */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a camera event to listeners. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Current camera mode. */
  get cameraMode(): CameraMode {
    return this.mode;
  }

  /** Toggle between isometric/orbit and fly-cam mode. */
  setMode(mode: CameraMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.viewDirty = true;
    this.emit('camera_mode_changed', { mode, at: Date.now() });
  }

  /** Current config (copy). */
  get cfg(): Required<CameraConfig> {
    return { ...this.config };
  }

  /** Set follow sharpness (higher = snappier target tracking). */
  setFollowSharpness(value: number): void {
    this.followSharpness = Math.max(0, value);
    this.viewDirty = true;
  }

  /** Set FOV in radians. */
  setFov(value: number): void {
    this.fov = Math.max(0.2, Math.min(2.5, value));
    this.viewDirty = true;
  }

  /** Set yaw/pitch in radians. */
  setOrbit(yaw: number, pitch: number): void {
    this.yaw = yaw;
    this.pitch = Math.max(-1.4, Math.min(1.4, pitch));
    this.viewDirty = true;
  }

  /** Add a trauma impulse (0..1) to the shake buffer. */
  addShakeTrauma(trauma: number): void {
    const t = Math.max(0, Math.min(1, trauma));
    this.trauma = Math.max(this.trauma, t);
    this.viewDirty = true;
    this.emit('camera_shake', { trauma: this.trauma, at: Date.now() });
  }

  /**
   * Advance the camera by `dtMs` milliseconds. `obstacles` are AABBs the spring
   * arm should avoid; the camera compresses its distance to keep clear of them.
   * Returns the current CameraState.
   */
  update(dtMs: number, input: CameraInput, obstacles: ReadonlyArray<CameraObstacle> = []): CameraState {
    const dt = Math.max(0, dtMs) / 1000;

    // 1. Target tracking (smooth).
    if (input.lookAt) {
      this.desiredTarget = new Vec3(input.lookAt.x, input.lookAt.y, input.lookAt.z);
    }
    const lerpT = 1 - Math.exp(-this.followSharpness * dt);
    this.target = Vec3.lerp(this.target, this.desiredTarget, lerpT);

    // 2. Orbit input.
    if (input.yawDelta !== undefined) this.yaw += input.yawDelta;
    if (input.pitchDelta !== undefined) {
      this.pitch += input.pitchDelta;
      this.pitch = Math.max(-1.4, Math.min(1.4, this.pitch));
    }
    if (input.zoomDelta !== undefined) {
      this.desiredDistance = Math.max(
        this.config.minDistance,
        this.desiredDistance - input.zoomDelta,
      );
    }

    // 3. Trauma decay.
    if (this.trauma > 0) {
      this.trauma = Math.max(0, this.trauma - this.traumaDecay * dt);
    }

    // 4. Desired camera position from orbit angles + distance.
    const desired = this.orbitPosition(this.target, this.yaw, this.pitch, this.desiredDistance);

    // 5. Spring-arm obstacle avoidance: compress distance against obstacles.
    let compressed = this.desiredDistance;
    for (const obs of obstacles) {
      const hit = this.springArmHit(this.target, desired, obs);
      if (hit !== null && hit < compressed) {
        compressed = hit;
      }
    }
    compressed = Math.max(this.config.minDistance, compressed);
    this.distance = this.lerp(this.distance, compressed, 1 - Math.exp(-20 * dt));

    // Recompute final position with compressed distance.
    this.position = this.orbitPosition(this.target, this.yaw, this.pitch, this.distance);

    // Fly mode: explicit position override takes precedence.
    if (this.mode === 'fly' && input.position) {
      this.position = new Vec3(input.position.x, input.position.y, input.position.z);
      this.target = this.position.clone();
    }

    // 6. Shake offset from trauma.
    const shake = this.computeShake(dt);

    // 7. Build orientation vectors.
    const forward = this.computeForward();
    const up = new Vec3(0, 1, 0);
    const right = forward.cross(up).normalize(); // doctrine-allow: Vec3.cross() returns a new vector (non-mutating), unlike three.js.
    const orthoUp = right.cross(forward).normalize(); // doctrine-allow: Vec3.cross() returns a new vector (non-mutating), unlike three.js.

    this.viewDirty = false;

    return {
      position: this.position.add(shake.offset),
      target: this.target,
      forward,
      up: orthoUp,
      right,
      distance: this.distance,
      fov: this.fov,
      mode: this.mode,
      shakeOffset: shake.offset,
      viewMatrixDirty: true,
    };
  }

  // ─── Internal ──────────────────────────────────────────────────────────

  private orbitPosition(
    target: Vec3,
    yaw: number,
    pitch: number,
    distance: number,
  ): Vec3 {
    const x = Math.cos(pitch) * Math.sin(yaw);
    const y = Math.sin(pitch);
    const z = Math.cos(pitch) * Math.cos(yaw);
    const offset = new Vec3(x, y, z).scale(distance);
    return target.subtract(offset); // camera looks toward target
  }

  private computeForward(): Vec3 {
    const x = Math.cos(this.pitch) * Math.sin(this.yaw);
    const y = Math.sin(this.pitch);
    const z = Math.cos(this.pitch) * Math.cos(this.yaw);
    return new Vec3(x, y, z).normalize();
  }

  private springArmHit(
    origin: Vec3,
    targetPos: Vec3,
    obs: CameraObstacle,
  ): number | null {
    // Ray-sphere-ish approach: closest approach of segment origin->targetPos
    // to the obstacle's center; if within (collisionRadius + extents), return
    // the fractional distance along the arm where compression starts.
    const dir = targetPos.subtract(origin);
    const dirLen = dir.length();
    if (dirLen === 0) return null;
    const dirNorm = dir.normalize();

    const boxCenter = new Vec3(
      (obs.min.x + obs.max.x) * 0.5,
      (obs.min.y + obs.max.y) * 0.5,
      (obs.min.z + obs.max.z) * 0.5,
    );
    const boxExt = new Vec3(
      (obs.max.x - obs.min.x) * 0.5,
      (obs.max.y - obs.min.y) * 0.5,
      (obs.max.z - obs.min.z) * 0.5,
    );

    // Closest point on segment to box center.
    const toCenter = boxCenter.subtract(origin);
    let t = toCenter.dot(dirNorm);
    t = Math.max(0, Math.min(dirLen, t));
    const closest = origin.add(dirNorm.scale(t));

    const dx = Math.max(0, Math.abs(closest.x - boxCenter.x) - boxExt.x);
    const dy = Math.max(0, Math.abs(closest.y - boxCenter.y) - boxExt.y);
    const dz = Math.max(0, Math.abs(closest.z - boxCenter.z) - boxExt.z);
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const threshold = this.config.collisionRadius;

    if (dist > threshold) return null; // no hit
    // Return fraction along arm (0 = at origin, 1 = at target).
    return t / dirLen;
  }

  private computeShake(dt: number): ShakeSample {
    if (this.trauma <= 0) {
      return { offset: new Vec3(0, 0, 0), intensity: 0 };
    }
    // Trauma^2 shake intensity, pseudo-random direction from a simple hash.
    const intensity = this.trauma * this.trauma;
    const t = this.trauma;
    const seed = t * 123.45 + this.shakeTime;
    const r1 = Math.sin(seed) * 43758.5453 % 1;
    const r2 = Math.sin(seed * 2.1) * 43758.5453 % 1;
    const offset = new Vec3(
      (r1 * 2 - 1) * intensity,
      (r2 * 2 - 1) * intensity * 0.5,
      0,
    );
    this.shakeTime += dt;
    return { offset, intensity };
  }

  private lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
  }
}

/** Create a default Diablo-style isometric camera config. */
export function createIsometricConfig(): Partial<CameraConfig> {
  return {
    distance: 10,
    minDistance: 3,
    pitch: -0.6,
    yaw: 0,
    fov: 1.0,
    followSharpness: 10,
    orbitEnabled: true,
    collisionRadius: 0.3,
  };
}

/** Create a third-person follow camera config. */
export function createFollowConfig(): Partial<CameraConfig> {
  return {
    distance: 5,
    minDistance: 2,
    pitch: -0.4,
    yaw: 0,
    fov: 1.0,
    followSharpness: 8,
    orbitEnabled: true,
    collisionRadius: 0.25,
  };
}
