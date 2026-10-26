/**
 * DRIFT BOMB CONTROLLER
 * Manages moving bomb mechanics, pathing, and tether mechanics
 * Authority owned via EngineController
 */

import { stepDriftingBomb, type DriftSweepWorld } from './DriftBombDriftPhysics';
import { updatePetBehavior, DEFAULT_PET_CONFIG, createPetContext, type PetConfig, type PetContext } from './DriftBombPetBehavior';

export interface BombWaypoint {
  position: { x: number; y: number; z: number };
  order: number;
  epoch: number;
}

export interface BombDriftState {
  isMoving: boolean;
  currentWaypointIndex: number;
  progressToNextWaypoint: number; // 0-1
  velocity: { x: number; y: number; z: number };
  driftStartFrame: number;
  determinismEpoch: number;
  direction: 1 | -1;
}

export interface DefuseTether {
  defuserEntityId: string;
  maxDistance: number;
  isActive: boolean;
  distanceBroken: boolean;
  losRequired: boolean;
}

export class DriftBombBombController {
  private waypoints: BombWaypoint[] = [];
  private driftState: BombDriftState;
  private defuseTether: DefuseTether | null = null;

  // Creature ("dog") bomb behavior. When active, wishVel comes from the pure
  // pet module and the bomb drifts under its sit/trot authority instead of the
  // direct waypoint velocity.
  private petBehaviorActive = false;
  private petConfig: PetConfig = { ...DEFAULT_PET_CONFIG };
  private petContext: PetContext = createPetContext(0);
  private petRandomFloat: () => number = () => 0.5;

  constructor() {
    this.driftState = {
      isMoving: false,
      currentWaypointIndex: 0,
      progressToNextWaypoint: 0,
      velocity: { x: 0, y: 0, z: 0 },
      driftStartFrame: 0,
      determinismEpoch: 0,
      direction: 1,
    };
  }

  /**
   * Initialize bomb drift path
   * Must be deterministic and match across replays
   */
  initializeDriftPath(waypoints: BombWaypoint[]): void {
    if (waypoints.length < 2) {
      throw new Error('DriftPath requires at least 2 waypoints');
    }

    // Sort by order for determinism
    this.waypoints = waypoints.sort((a, b) => a.order - b.order);
    this.driftState.determinismEpoch += 1;
    this.petContext = createPetContext(this.waypoints.length);
    this.petBehaviorActive = false;
  }

  /**
   * Start bomb moving along path
   */
  startDrift(frameIndex: number): void {
    if (this.waypoints.length < 2) {
      throw new Error('Cannot start drift without initialized path');
    }

    this.driftState.isMoving = true;
    this.driftState.driftStartFrame = frameIndex;
    this.driftState.currentWaypointIndex = 0;
    this.driftState.progressToNextWaypoint = 0;
    this.driftState.direction = 1;
    this.driftState.determinismEpoch += 1;
  }

  /**
   * Update bomb position along path
   * Called each frame with deterministic dt
   */
  updateDriftPosition(
    frameIndex: number,
    dtSeconds: number,
    world?: DriftSweepWorld,
    dt?: number,
  ): { x: number; y: number; z: number } {
    if (!this.driftState.isMoving || this.waypoints.length < 2) {
      return this.waypoints[0]?.position ?? { x: 0, y: 0, z: 0 };
    }

    if (world) {
      const dtUse = dt ?? dtSeconds;
      const ignoreEntityId = this.defuseTether?.defuserEntityId ?? undefined;

      if (this.petBehaviorActive) {
        // Creature authority: wishVel from the pure pet module. Sitting yields
        // wishVel = 0 so Source friction stops the bomb crisply.
        const result = updatePetBehavior(
          this.petContext,
          this.interpolatePosition(),
          this.waypoints.map((wp) => wp.position),
          dtUse,
          this.petConfig,
          this.petRandomFloat,
        );
        this.petContext = result.nextCtx;
        const vel = result.wishVel;
        const pos = this.interpolatePosition();
        stepDriftingBomb(pos, vel, dtUse, world as any, 0.4, ignoreEntityId);
        this.driftState.velocity = vel;
        return pos;
      }

      // derive velocity toward next waypoint
      const nextIndex = this.targetWaypointIndex();
      const from = this.waypoints[this.driftState.currentWaypointIndex].position;
      const to = this.waypoints[nextIndex].position;
      const segDx = to.x - from.x;
      const segDy = to.y - from.y;
      const segDz = to.z - from.z;
      const segLen = Math.sqrt(segDx * segDx + segDy * segDy + segDz * segDz) || 1;
      const speed = 10;
      const vel = {
        x: (segDx / segLen) * speed,
        y: (segDy / segLen) * speed,
        z: (segDz / segLen) * speed,
      };
      const pos = this.interpolatePosition();
      stepDriftingBomb(pos, vel, dtUse, world as any, 0.4, ignoreEntityId);
      this.driftState.velocity = vel;

      // Advance on arrival; stop at final waypoint (never teleport, never wrap)
      const arrived = Math.sqrt(
        Math.pow(pos.x - to.x, 2) + Math.pow(pos.y - to.y, 2) + Math.pow(pos.z - to.z, 2),
      ) < 0.5;
      if (arrived) {
        this.driftState.currentWaypointIndex = nextIndex;
        if (this.driftState.currentWaypointIndex >= this.waypoints.length - 1) {
          this.driftState.isMoving = false;
          this.driftState.currentWaypointIndex = this.waypoints.length - 1;
        }
      }
      return pos;
    }

    // Advance progress along current segment
    const speedPerSecond = 10; // units/sec
    this.driftState.progressToNextWaypoint += (dtSeconds * speedPerSecond) / this.getSegmentLength();

    // Move to next waypoint if segment complete; stop at final waypoint (no teleport)
    if (this.driftState.progressToNextWaypoint >= 1.0) {
      const targetIndex = this.targetWaypointIndex();
      this.driftState.currentWaypointIndex = targetIndex;
      if (this.driftState.currentWaypointIndex >= this.waypoints.length - 1) {
        this.driftState.isMoving = false;
        this.driftState.currentWaypointIndex = this.waypoints.length - 1;
      }
    }

    // Interpolate current position
    const position = this.interpolatePosition();

    return position;
  }

  /**
   * Defuser attempts to establish tether
   * Must stay within radius and maintain LOS
   */
  activateDefuseTether(defuserEntityId: string, maxDistance: number, requireLOS: boolean): void {
    this.defuseTether = {
      defuserEntityId,
      maxDistance,
      isActive: true,
      distanceBroken: false,
      losRequired: requireLOS,
    };
  }

  /**
   * Check if tether is still valid
   */
  validateTether(defuserPosition: { x: number; y: number; z: number }): boolean {
    if (!this.defuseTether || !this.defuseTether.isActive) {
      return false;
    }

    const bombPos = this.interpolatePosition();
    const distance = Math.sqrt(
      Math.pow(defuserPosition.x - bombPos.x, 2) +
        Math.pow(defuserPosition.y - bombPos.y, 2) +
        Math.pow(defuserPosition.z - bombPos.z, 2),
    );

    const valid = distance <= this.defuseTether.maxDistance;

    if (!valid && !this.defuseTether.distanceBroken) {
      this.defuseTether.distanceBroken = true;
    }

    return valid;
  }

  /**
   * Activate the creature ("dog") bomb behavior. When active, `updateDriftPosition`
   * (world branch) uses `updatePetBehavior` wishVel instead of the direct
   * waypoint velocity. Sitting yields wishVel = 0 so Source friction stops the
   * bomb crisply.
   */
  activatePetBehavior(config?: Partial<PetConfig>, randomFloat?: () => number): void {
    this.petBehaviorActive = true;
    this.petConfig = { ...DEFAULT_PET_CONFIG, ...config };
    this.petRandomFloat = randomFloat ?? (() => 0.5);
    this.petContext = createPetContext(this.waypoints.length);
  }

  /**
   * Deactivate the creature behavior; the bomb resumes direct waypoint drift.
   */
  deactivatePetBehavior(): void {
    this.petBehaviorActive = false;
    this.petContext = createPetContext(this.waypoints.length);
  }

  getPetBehaviorActive(): boolean {
    return this.petBehaviorActive;
  }

  getPetContext(): Readonly<PetContext> {
    return { ...this.petContext };
  }

  getDriftState(): Readonly<BombDriftState> {
    return { ...this.driftState };
  }

  getWaypoints(): readonly BombWaypoint[] {
    return [...this.waypoints];
  }

  getTetherState(): DefuseTether | null {
    return this.defuseTether ? { ...this.defuseTether } : null;
  }

  private getSegmentLength(): number {
    if (this.driftState.currentWaypointIndex >= this.waypoints.length - 1) {
      return 1;
    }

    const from = this.waypoints[this.driftState.currentWaypointIndex].position;
    const to = this.waypoints[this.driftState.currentWaypointIndex + 1].position;

    return Math.sqrt(
      Math.pow(to.x - from.x, 2) + Math.pow(to.y - from.y, 2) + Math.pow(to.z - from.z, 2),
    );
  }

  private targetWaypointIndex(): number {
    const length = this.waypoints.length;
    let next = this.driftState.currentWaypointIndex + this.driftState.direction;
    if (next >= length) next = length - 1;
    if (next < 0) next = 0;
    return next;
  }

  private interpolatePosition(): { x: number; y: number; z: number } {
    if (this.driftState.currentWaypointIndex >= this.waypoints.length - 1) {
      return this.waypoints[this.waypoints.length - 1].position;
    }

    const from = this.waypoints[this.driftState.currentWaypointIndex].position;
    const to = this.waypoints[this.driftState.currentWaypointIndex + 1].position;
    const t = this.driftState.progressToNextWaypoint;

    return {
      x: from.x + (to.x - from.x) * t,
      y: from.y + (to.y - from.y) * t,
      z: from.z + (to.z - from.z) * t,
    };
  }
}
