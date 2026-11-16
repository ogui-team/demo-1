/**
 * UnifiedCameraSystem.ts — M6: unified RTS ↔ third-person camera.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Milestone 6 (RTS→third-person) needs a single camera system that can run in
 * both modes without two independent writers fighting over the camera transform.
 * Previously:
 *   - RTSCameraSystem (top-down, pan/zoom) and
 *   - the third-person boom branch in ClientWorldRuntimeCoordinatorCameraSync
 *     (4 m behind + 1.8 m above, derived from body yaw) each wrote the camera
 *     whenever their mode was active. The boom branch also had a bug: it offset
 *     by the *body's* transform yaw, discarded its own `lookAtTarget`, and
 *     hard-clamped the player's Y to `>= 1.0`, so the camera sat *beside* the
 *     player rather than behind them and drifted as the capsule turned.
 *
 * This system owns the camera in both modes. Mode is switched via `setMode()`;
 * only the active mode writes the transform, so there is no writer conflict.
 *
 * Modes:
 *   - 'rts': top-down orthographic-ish view, WASD + border pan, wheel zoom,
 *     clamped to map bounds.
 *   - 'thirdperson': boom behind the player along the *view* direction (not
 *     body yaw), fixed height above feet, no Y clamp. The player stays framed
 *     in front of the camera.
 *   - 'hybrid': third-person boom but with first-person FOV and no
 *     boom pitch clamp, so looking down does not drive the camera through the
 *     floor.
 *
 * The boom is derived from the UNROLLED view rotation so a cosmetic camera lean
 * does not change the boom placement.
 */

import * as THREE from 'three';
import { getCamera } from '../../../../render/Camera';
import { getCameraStateAdapter, setCameraAuthority, getCameraAuthority, type CameraAuthority } from '../../../../camera/CameraStateAdapter';
import type { IDisposable, IRTSGamemodeConfig } from '../lifecycle';
import type { RoutedInputHandler } from '@engine/1-kernel/core/public-api';
import { PHYSICS_CONSTANTS } from '../../../../../PhysicsConstants';

export type UnifiedCameraMode = 'rts' | 'thirdperson' | 'hybrid';

export interface UnifiedCameraSettings {
  /** RTS: top-down pan speed (units/sec). */
  panSpeed: number;
  /** RTS: zoom speed (units/sec). */
  zoomSpeed: number;
  /** RTS: min/max zoom distance. */
  minZoom: number;
  maxZoom: number;
  /** RTS: camera pitch (radians, 0 = straight down). */
  cameraAngle: number;
  /** RTS: border-pan threshold in screen px. */
  borderPanThreshold: number;
  /** Third-person: boom distance behind the player (metres). */
  boomDistance: number;
  /** Third-person: boom height above the player's feet (metres). */
  boomHeight: number;
  /** Third-person: FOV while in third-person mode. */
  thirdPersonFov: number;
  /** Third-person: FOV while in hybrid mode. */
  hybridFov: number;
  /** First-person: FOV while in first-person mode. */
  firstPersonFov: number;
  /**
   * Third-person: how fast the boom length follows the target, per second.
   *
   * This is the OpenMW-style smooth zoom: the boom is a DISTANCE, not a mode, so
   * pulling it to zero is first person and letting it out is third person. The
   * rate is exponential (frame-rate independent) and the target is set by ADS,
   * so the camera never cuts between two poses.
   */
  zoomBlendRate: number;
}

const DEFAULT_SETTINGS: UnifiedCameraSettings = {
  panSpeed: 18,
  zoomSpeed: 12,
  minZoom: 12,
  maxZoom: 80,
  cameraAngle: 1.2,
  borderPanThreshold: 10,
  boomDistance: 4,
  boomHeight: 1.8,
  thirdPersonFov: 60,
  hybridFov: 70,
  firstPersonFov: 60,
  zoomBlendRate: 10,
};

/**
 * UnifiedCameraSystem — single owner of the camera in RTS, third-person, and
 * hybrid modes.
 *
 * Construct with the map bounds (for RTS clamping) and a terrain height
 * provider. Call `setMode()` to switch modes; only the active mode writes.
 * Pump `update(dt)` every frame. Call `dispose()` on teardown.
 *
 * Implements RoutedInputHandler so it can be registered with the InputRouter
 * in place of RTSCameraSystem when third-person is active.
 */
export class UnifiedCameraSystem implements IDisposable, RoutedInputHandler {
  private readonly bounds: IRTSGamemodeConfig['mapBounds'];
  private readonly settings: UnifiedCameraSettings;
  private readonly cameraAdapter = getCameraStateAdapter();

  private mode: UnifiedCameraMode = 'thirdperson';

  // RTS state
  private currentPan = { x: 0, z: 0 };
  private targetZoom = 30;
  private currentZoom = 30;
  private activeKeys = new Set<string>();
  private mouseX = 0;
  private mouseY = 0;
  private pendingScroll = 0;

  // Third-person smoothing state (lerped toward the boom target).
  private smoothedPosition = new THREE.Vector3();
  private hasSmoothedPosition = false;
  /** True while the player holds aim-down-sights (right mouse). */
  private adsActive = false;
  /**
   * Current boom length in metres. Null until the first third-person update.
   *
   * Held as a length rather than a 0..1 blend because the length is what the
   * placement maths wants, and `getBoomBlend()` is a read of it for the caller
   * that decides whether the avatar should be drawn.
   */
  private currentBoom: number | null = null;
  /**
   * Player-adjusted boom distance in metres, or null to use the configured one.
   *
   * Kept as an override rather than written into `settings` so the settings
   * object stays the authored default and the player's live value is one field
   * with one writer. The runtime persists it; this system only reports it.
   */
  private userBoomDistance: number | null = null;
  /** Clamp limits for the view pitch (radians). */
  private readonly minPitch = -Math.PI / 3;
  private readonly maxPitch = Math.PI / 6;
  /** Minimum clearance above terrain for the camera (metres). */
  private readonly cameraTerrainClearance = 0.5;
  private terrainHeightProvider: ((x: number, z: number) => number) | null = null;

  constructor(config: { bounds: IRTSGamemodeConfig['mapBounds']; settings?: Partial<UnifiedCameraSettings> }) {
    this.bounds = config.bounds;
    this.settings = { ...DEFAULT_SETTINGS, ...(config.settings ?? {}) };
    this.currentPan = {
      x: (this.bounds.minX + this.bounds.maxX) / 2,
      z: (this.bounds.minZ + this.bounds.maxZ) / 2,
    };
  }

  // ── Mode switching ────────────────────────────────────────────────────────

  setMode(mode: UnifiedCameraMode): void {
    if (this.mode === mode) return;
    this.mode = mode;

    // Reset mode-specific state so the switch does not drift.
    if (mode === 'rts') {
      this.targetZoom = this.settings.minZoom;
      this.currentZoom = this.settings.minZoom;
    }

    // Claim camera authority for this system while we are active.
    setCameraAuthority('game');
  }

  getMode(): UnifiedCameraMode {
    return this.mode;
  }

  /**
   * Aim-down-sights: the target the boom length is pulled toward.
   *
   * The caller owns the input gate (PlayController's right mouse); this system
   * only turns it into a distance and smooths it. Writing the target here rather
   * than moving the camera directly is what makes the transition continuous:
   * there is no branch where the camera is suddenly at a different distance.
   */
  setAds(active: boolean): void {
    this.adsActive = active;
  }

  isAdsActive(): boolean {
    return this.adsActive;
  }

  /**
   * 0 = the camera is at the player's eye (first person), 1 = full boom.
   *
   * Exists so the coordinator can decide avatar and view-model visibility from
   * the SAME number the camera is placed with. Two sources for "are we in first
   * person" is how a body ends up drawn at the camera's near plane.
   */
  getBoomBlend(): number {
    if (this.currentBoom === null) return 1;
    const full = this.getBoomDistance();
    if (full <= 0) return 0;
    return Math.max(0, Math.min(1, this.currentBoom / full));
  }

  /** The boom distance in force, player override included. */
  getBoomDistance(): number {
    return this.userBoomDistance ?? this.settings.boomDistance;
  }

  /**
   * Nudge the boom distance by `delta` metres and return the new value.
   *
   * Clamped to 0.5 m at the near end — a camera inside the capsule renders the
   * inside of the avatar's head — and 12 m at the far end. This is the OpenMW
   * zoom the mode switch used to replace: the distance is continuous and the
   * camera blends along it.
   */
  adjustBoomTarget(delta: number): number {
    const base = this.getBoomDistance();
    const next = Math.max(0.5, Math.min(12, base + (Number.isFinite(delta) ? delta : 0)));
    this.userBoomDistance = next;
    return next;
  }

  setTerrainHeightProvider(provider: (x: number, z: number) => number): void {
    this.terrainHeightProvider = provider;
  }

  // ── Input (RoutedInputHandler) ────────────────────────────────────────────

  handleKeyDown(event: KeyboardEvent): boolean {
    if (event.defaultPrevented) return false;
    if (this.mode !== 'rts') return false;

    const key = event.key;
    const validKeys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'a', 'A', 'd', 'D', 'w', 'W', 's', 'S'];
    if (!validKeys.includes(key)) return false;

    event.preventDefault();
    event.stopPropagation();

    if (key === 'ArrowLeft' || key.toLowerCase() === 'a') this.activeKeys.add('ArrowLeft');
    if (key === 'ArrowRight' || key.toLowerCase() === 'd') this.activeKeys.add('ArrowRight');
    if (key === 'ArrowUp' || key.toLowerCase() === 'w') this.activeKeys.add('ArrowUp');
    if (key === 'ArrowDown' || key.toLowerCase() === 's') this.activeKeys.add('ArrowDown');

    return true;
  }

  handleKeyUp(event: KeyboardEvent): boolean {
    if (this.mode !== 'rts') return false;

    const key = event.key;
    let consumed = false;

    if (key === 'ArrowLeft' || key.toLowerCase() === 'a') { this.activeKeys.delete('ArrowLeft'); consumed = true; }
    if (key === 'ArrowRight' || key.toLowerCase() === 'd') { this.activeKeys.delete('ArrowRight'); consumed = true; }
    if (key === 'ArrowUp' || key.toLowerCase() === 'w') { this.activeKeys.delete('ArrowUp'); consumed = true; }
    if (key === 'ArrowDown' || key.toLowerCase() === 's') { this.activeKeys.delete('ArrowDown'); consumed = true; }

    return consumed;
  }

  handlePointerMove(event: MouseEvent): boolean {
    this.mouseX = event.clientX;
    this.mouseY = event.clientY;
    return false;
  }

  handleWheel(event: WheelEvent): boolean {
    if (event.defaultPrevented) return false;
    if (this.mode !== 'rts') return false;

    this.pendingScroll += -event.deltaY * 0.02;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  // ── Update ────────────────────────────────────────────────────────────────

  update(
    dt: number,
    playerPosition?: { x: number; y: number; z: number },
    viewRotation?: { x: number; y: number; z: number },
  ): void {
    const camera = getCamera();
    if (!camera || !this.cameraAdapter) return;

    if (this.mode === 'rts') {
      this.updateRts(dt);
      return;
    }

    // Third-person / hybrid: boom behind the player along the view direction.
    if (!playerPosition || !viewRotation) return;
    this.updateThirdPerson(playerPosition, viewRotation, dt);
  }

  private updateRts(dt: number): void {
    const camera = getCamera();
    if (!camera || !this.terrainHeightProvider) return;

    const scroll = Math.max(-1, Math.min(1, this.pendingScroll));
    this.pendingScroll = 0;
    this.targetZoom = Math.max(
      this.settings.minZoom,
      Math.min(this.settings.maxZoom, this.targetZoom + scroll * this.settings.zoomSpeed * dt),
    );
    this.currentZoom = this.lerp(this.currentZoom, this.targetZoom, 1 - Math.exp(-10 * dt));

    if (this.activeKeys.has('ArrowLeft') || this.mouseX < this.settings.borderPanThreshold) {
      this.currentPan.x -= this.settings.panSpeed * dt;
    }
    if (this.activeKeys.has('ArrowRight') || this.mouseX > window.innerWidth - this.settings.borderPanThreshold) {
      this.currentPan.x += this.settings.panSpeed * dt;
    }
    if (this.activeKeys.has('ArrowUp') || this.mouseY < this.settings.borderPanThreshold) {
      this.currentPan.z -= this.settings.panSpeed * dt;
    }
    if (this.activeKeys.has('ArrowDown') || this.mouseY > window.innerHeight - this.settings.borderPanThreshold) {
      this.currentPan.z += this.settings.panSpeed * dt;
    }

    this.currentPan.x = Math.max(this.bounds.minX, Math.min(this.bounds.maxX, this.currentPan.x));
    this.currentPan.z = Math.max(this.bounds.minZ, Math.min(this.bounds.maxZ, this.currentPan.z));

    const groundHeight = this.terrainHeightProvider(this.currentPan.x, this.currentPan.z);
    const cameraY = groundHeight + this.currentZoom * Math.sin(this.settings.cameraAngle);
    const cameraZ = this.currentPan.z + this.currentZoom * Math.cos(this.settings.cameraAngle);

    if (getCameraAuthority() !== 'game') return;
    this.cameraAdapter?.applySnapshot({
      position: { x: this.currentPan.x, y: cameraY, z: cameraZ },
      rotation: { x: -this.settings.cameraAngle, y: 0, z: 0 },
    }, 'game');
  }

  private updateThirdPerson(
    playerPosition: { x: number; y: number; z: number },
    viewRotation: { x: number; y: number; z: number },
    dt: number,
  ): void {
    const camera = getCamera();
    if (!camera) return;

    // Rigid boom-arm chase camera anchored behind the player's head.
    // Doctrine 8:
    //   headPivot = playerPosition + Vector3(0, headHeight, 0)
    //   forwardVector = Vector3(sin(yaw) * cos(pitch), sin(pitch), -cos(yaw) * cos(pitch))
    //   cameraPos = headPivot - forwardVector * boomDistance
    // At yaw=0, pitch=0: forward = (0, 0, -1), cameraPos = headPivot + (0, 0, boomDistance)
    // — camera sits behind the player (player faces +Z), looking at the player's back.
    // Camera rotation matches the view so W moves the player away from the camera.
    const playerFeetY = playerPosition.y - PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT;
    const headPivot = new THREE.Vector3(
      playerPosition.x,
      playerFeetY + PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT,
      playerPosition.z,
    );

    // Clamp pitch so the camera cannot flip over the top or through the floor.
    const clampedPitch = Math.max(this.minPitch, Math.min(this.maxPitch, viewRotation.x));

    const cosPitch = Math.cos(clampedPitch);
    const sinPitch = Math.sin(clampedPitch);
    const sinYaw = Math.sin(viewRotation.y);
    const cosYaw = Math.cos(viewRotation.y);

    const forwardX = sinYaw * cosPitch;
    const forwardY = sinPitch;
    const forwardZ = -cosYaw * cosPitch;

    // ── Smooth zoom (3rd → 1st person) ────────────────────────────────────
    // The boom is a DISTANCE. ADS pulls it to zero, release lets it back out,
    // and the exponential step means the pose is continuous in both directions.
    // A hard `if (ads)` branch would cut the camera between two positions, which
    // is exactly the "mode switch" this replaces.
    const targetBoom = this.adsActive ? 0 : this.getBoomDistance();
    if (this.currentBoom === null) {
      this.currentBoom = targetBoom;
    } else {
      this.currentBoom += (targetBoom - this.currentBoom) * (1 - Math.exp(-this.settings.zoomBlendRate * dt));
    }
    const boom = Math.max(0, this.currentBoom);

    const targetPosition = new THREE.Vector3(
      headPivot.x - forwardX * boom,
      headPivot.y - forwardY * boom,
      headPivot.z - forwardZ * boom,
    );

    // Camera collision vs terrain: keep the camera above the ground.
    if (this.terrainHeightProvider) {
      const terrainH = this.terrainHeightProvider(targetPosition.x, targetPosition.z);
      const minY = terrainH + this.cameraTerrainClearance;
      if (targetPosition.y < minY) targetPosition.y = minY;
    }

    // Smooth follow: lerp toward the boom target so motion is not jerky.
    if (!this.hasSmoothedPosition) {
      this.smoothedPosition.copy(targetPosition);
      this.hasSmoothedPosition = true;
    } else {
      const smoothing = 1 - Math.exp(-12 * dt);
      this.smoothedPosition.lerp(targetPosition, smoothing);
    }

    // Camera looks at the head pivot (player's back), matching view pitch/yaw.
    const cameraPos = new THREE.Vector3(
      this.smoothedPosition.x,
      this.smoothedPosition.y,
      this.smoothedPosition.z,
    );
    const lookYaw = Math.atan2(forwardX, -forwardZ);
    const lookPitch = Math.asin(forwardY);

    const fov = this.mode === 'hybrid' ? this.settings.hybridFov : this.settings.thirdPersonFov;

    if (getCameraAuthority() !== 'game') return;
    this.cameraAdapter?.applySnapshot({
      position: { x: cameraPos.x, y: cameraPos.y, z: cameraPos.z },
      rotation: { x: lookPitch, y: lookYaw, z: 0 },
      fov,
    }, 'game');
  }

  private lerp(start: number, end: number, amt: number): number {
    return start + (end - start) * Math.max(0, Math.min(1, amt));
  }

  // ── Teardown ─────────────────────────────────────────────────────────────

  dispose(): void {
    this.activeKeys.clear();
    this.terrainHeightProvider = null;
  }
}
