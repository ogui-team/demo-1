/**
 * DRIFT BOMB CONTROLLER
 * Manages moving bomb mechanics, pathing, and tether mechanics
 * Authority owned via EngineController
 */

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
}

export interface DefuseTether {
  defuserEntityId: string;
  maxDistance: number;
  isActive: boolean;
  distanceBroken: boolean;
  losRequired: boolean;
}

interface DriftBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export class DriftBombBombController {
  private waypoints: BombWaypoint[] = [];
  private driftState: BombDriftState;
  private defuseTether: DefuseTether | null = null;

  private position = { x: 0, y: 0, z: 0 };
  private baseHeight = 0;
  private driftBounds: DriftBounds | null = null;
  private moveDirection = { x: 0, y: 0, z: 1 };
  private pauseRemainingSeconds = 0;
  private walkRemainingSeconds = 0;
  private verticalPhase = 0;

  constructor() {
    this.driftState = {
      isMoving: false,
      currentWaypointIndex: 0,
      progressToNextWaypoint: 0,
      velocity: { x: 0, y: 0, z: 0 },
      driftStartFrame: 0,
      determinismEpoch: 0,
    };
  }

  /**
   * Initialize bomb drift controller with the plant position and route bounds.
   */
  initializeDriftPath(waypoints: BombWaypoint[]): void {
    if (waypoints.length < 1) {
      throw new Error('DriftPath requires at least 1 waypoint');
    }

    this.waypoints = waypoints.sort((a, b) => a.order - b.order);
    this.position = { ...this.waypoints[0].position };
    this.baseHeight = this.position.y + 0.25;
    this.driftBounds = this.computeDriftBounds(this.waypoints);
    this.chooseRandomDirection();
    this.pauseRemainingSeconds = 0;
    this.walkRemainingSeconds = this.sampleWalkDuration();
    this.verticalPhase = 0;
    this.driftState.determinismEpoch += 1;
  }

  /**
   * Start bomb movement.
   */
  startDrift(frameIndex: number): void {
    if (this.waypoints.length < 1) {
      throw new Error('Cannot start drift without initialized path');
    }

    this.driftState.isMoving = true;
    this.driftState.driftStartFrame = frameIndex;
    this.driftState.currentWaypointIndex = 0;
    this.driftState.progressToNextWaypoint = 0;
    this.pauseRemainingSeconds = 0;
    this.walkRemainingSeconds = this.sampleWalkDuration();
    this.chooseRandomDirection();
    this.driftState.determinismEpoch += 1;
  }

  /**
   * Update bomb position each frame.
   */
  updateDriftPosition(frameIndex: number, dtSeconds: number): { x: number; y: number; z: number } {
    if (!this.driftState.isMoving || this.waypoints.length < 1) {
      return this.waypoints[0]?.position ?? { x: 0, y: 0, z: 0 };
    }

    this.verticalPhase += dtSeconds * 6;

    if (this.pauseRemainingSeconds > 0) {
      this.pauseRemainingSeconds = Math.max(0, this.pauseRemainingSeconds - dtSeconds);
      if (this.pauseRemainingSeconds <= 0) {
        this.walkRemainingSeconds = this.sampleWalkDuration();
        this.chooseRandomDirection();
      }
      return this.buildCurrentPosition();
    }

    if (this.walkRemainingSeconds <= 0) {
      this.pauseRemainingSeconds = this.samplePauseDuration();
      return this.buildCurrentPosition();
    }

    const speedPerSecond = 8;
    const movementDistance = speedPerSecond * dtSeconds;
    let nextX = this.position.x + this.moveDirection.x * movementDistance;
    let nextZ = this.position.z + this.moveDirection.z * movementDistance;
    let bounced = false;

    if (this.driftBounds) {
      if (nextX < this.driftBounds.minX || nextX > this.driftBounds.maxX) {
        this.moveDirection.x *= -1;
        bounced = true;
        nextX = Math.min(Math.max(nextX, this.driftBounds.minX), this.driftBounds.maxX);
      }
      if (nextZ < this.driftBounds.minZ || nextZ > this.driftBounds.maxZ) {
        this.moveDirection.z *= -1;
        bounced = true;
        nextZ = Math.min(Math.max(nextZ, this.driftBounds.minZ), this.driftBounds.maxZ);
      }
    }

    if (bounced) {
      this.applyBounceVariation();
    }

    this.position.x = nextX;
    this.position.z = nextZ;
    this.walkRemainingSeconds = Math.max(0, this.walkRemainingSeconds - dtSeconds);

    return this.buildCurrentPosition();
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

    const bombPos = this.buildCurrentPosition();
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

  getDriftState(): Readonly<BombDriftState> {
    return { ...this.driftState };
  }

  getWaypoints(): readonly BombWaypoint[] {
    return [...this.waypoints];
  }

  getTetherState(): DefuseTether | null {
    return this.defuseTether ? { ...this.defuseTether } : null;
  }

  private buildCurrentPosition(): { x: number; y: number; z: number } {
    return {
      x: this.position.x,
      y: this.baseHeight + Math.abs(Math.sin(this.verticalPhase)) * 0.4,
      z: this.position.z,
    };
  }

  private chooseRandomDirection(): void {
    const angle = Engine.random.next() * Math.PI * 2;
    this.moveDirection = {
      x: Math.cos(angle),
      y: 0,
      z: Math.sin(angle),
    };
    this.driftState.velocity = { ...this.moveDirection };
  }

  private applyBounceVariation(): void {
    const angleVariation = (Engine.random.next() - 0.5) * 0.8;
    const angle = Math.atan2(this.moveDirection.z, this.moveDirection.x) + angleVariation;
    this.moveDirection = {
      x: Math.cos(angle),
      y: 0,
      z: Math.sin(angle),
    };
    this.driftState.velocity = { ...this.moveDirection };
  }

  private sampleWalkDuration(): number {
    return 2 + Engine.random.next() * 2;
  }

  private samplePauseDuration(): number {
    return 0.3 + Engine.random.next() * 0.8;
  }

  private computeDriftBounds(waypoints: BombWaypoint[]): DriftBounds {
    if (waypoints.length === 0) {
      return { minX: this.position.x - 5, maxX: this.position.x + 5, minZ: this.position.z - 5, maxZ: this.position.z + 5 };
    }

    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;

    for (const waypoint of waypoints) {
      minX = Math.min(minX, waypoint.position.x);
      maxX = Math.max(maxX, waypoint.position.x);
      minZ = Math.min(minZ, waypoint.position.z);
      maxZ = Math.max(maxZ, waypoint.position.z);
    }

    const margin = 4;
    return {
      minX: minX - margin,
      maxX: maxX + margin,
      minZ: minZ - margin,
      maxZ: maxZ + margin,
    };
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
