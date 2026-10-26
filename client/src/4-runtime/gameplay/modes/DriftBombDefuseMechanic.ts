/**
 * DRIFT BOMB DEFUSE MECHANIC
 * Tether validation, defuse progress tracking, interruption detection
 */

import { validateDefusalStep, IN_USE, IN_ATTACK, type DefusalCollisionWorld } from './DriftBombDefusalValidation';

export interface DefuseSession {
  defuserId: string;
  activeDefuserId?: string;
  bombEntityId: string;
  startFrame: number;
  progress: number; // 0-1
  tetherDistance: number;
  tetherBroken: boolean;
  interrupted: boolean;
  interruptedFrame: number | null;
  interruptReason: 'distance' | 'damage' | 'movement' | 'manual' | 'los' | 'facing' | 'tether' | 'attack' | null;
}

export interface DefuseConfig {
  defuseTimeSec: number;
  tetherRadiusMeters: number;
  losRequired: boolean;
  damageInterruptThreshold: number; // health loss that breaks defuse
}

export class DriftBombDefuseMechanic {
  private session: DefuseSession | null = null;
  private config: DefuseConfig;
  private defuserLastHealth: number = 100;
  private defuserLastPosition: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 };
  private collisionWorld: DefusalCollisionWorld | null = null;
  private defuseKit: boolean = false;

  constructor(
    defuseTimeSec: number = 40,
    tetherRadiusMeters: number = 15,
    losRequired: boolean = true,
    damageInterruptThreshold: number = 10,
    collisionWorld?: DefusalCollisionWorld,
    defuseKit: boolean = false,
  ) {
    this.defuseKit = defuseKit;
    this.collisionWorld = collisionWorld ?? null;
    const radius = tetherRadiusMeters * (defuseKit ? 1.5 : 1);
    this.config = {
      defuseTimeSec,
      tetherRadiusMeters: radius,
      losRequired,
      damageInterruptThreshold,
    };
  }

  /**
   * Start defuse attempt
   */
  startDefuse(defuserId: string, bombEntityId: string, frameIndex: number): boolean {
    // Mutex: only one defuser may hold the defuse at a time.
    if (this.session && this.session.defuserId !== defuserId) {
      return false;
    }
    this.session = {
      defuserId,
      activeDefuserId: defuserId,
      bombEntityId,
      startFrame: frameIndex,
      progress: 0,
      tetherDistance: 0,
      tetherBroken: false,
      interrupted: false,
      interruptedFrame: null,
      interruptReason: null,
    };
    this.defuserLastHealth = 100;
    this.defuserLastPosition = { x: 0, y: 0, z: 0 };
    return true;
  }

  /**
   * Update defuse progress each frame
   * Returns true if defuse is still active, false if completed/interrupted
   */
  updateDefuse(
    frameIndex: number,
    dtSeconds: number,
    defuserPos: { x: number; y: number; z: number },
    bombPos: { x: number; y: number; z: number },
    defuserHealth: number,
    defuserAlive: boolean,
    inputs?: number,
    playerForward?: { x: number; y: number; z: number },
    playerEyePos?: { x: number; y: number; z: number },
  ): boolean {
    if (!this.session) {
      return false;
    }

    // Check if defuser is dead
    if (!defuserAlive) {
      this.interruptDefuse(frameIndex, 'manual');
      return false;
    }

    const inputsVal = inputs ?? IN_USE;
    const forwardVal = playerForward ?? {
      x: bombPos.x - defuserPos.x,
      y: bombPos.y - defuserPos.y,
      z: bombPos.z - defuserPos.z,
    };
    const eyeVal = playerEyePos ?? { ...defuserPos };

    // Tether distance
    const distance = this.calculateDistance(defuserPos, bombPos);
    this.session.tetherDistance = distance;

    const hasValidationArgs =
      inputs !== undefined || playerForward !== undefined || playerEyePos !== undefined;

    // Validation step (only when trailing params provided)
    if (hasValidationArgs) {
      const world: DefusalCollisionWorld = this.collisionWorld ?? {
        raycast: () => null,
      };
      const ctx = {
        bombPos,
        playerPos: defuserPos,
        playerEyePos: eyeVal,
        playerForward: forwardVal,
        inputs: inputsVal,
        maxTetherDist: this.config.tetherRadiusMeters,
      };
      if (!validateDefusalStep(ctx, world)) {
        let reason: DefuseSession['interruptReason'] = 'los';
        if (inputsVal & IN_ATTACK) reason = 'attack';
        else if (!(inputsVal & IN_USE)) reason = 'tether';
        else if (distance > this.config.tetherRadiusMeters) reason = 'tether';
        else {
          const toBomb = {
            x: bombPos.x - defuserPos.x,
            y: bombPos.y - defuserPos.y,
            z: bombPos.z - defuserPos.z,
          };
          const fwdLen = Math.sqrt(forwardVal.x ** 2 + forwardVal.y ** 2 + forwardVal.z ** 2);
          const toLen = Math.sqrt(toBomb.x ** 2 + toBomb.y ** 2 + toBomb.z ** 2);
          const dot = (fwdLen > 0 && toLen > 0)
            ? (forwardVal.x * toBomb.x + forwardVal.y * toBomb.y + forwardVal.z * toBomb.z) / (fwdLen * toLen)
            : 0;
          if (dot < 0.5) reason = 'facing';
          else reason = 'los';
        }
        this.interruptDefuse(frameIndex, reason);
        this.session.tetherBroken = distance > this.config.tetherRadiusMeters;
        return false;
      }
    }

    // Check tether distance (existing)
    if (distance > this.config.tetherRadiusMeters) {
      this.interruptDefuse(frameIndex, 'distance');
      this.session.tetherBroken = true;
      return false;
    }

    // Check damage interruption
    const healthLoss = this.defuserLastHealth - defuserHealth;
    if (healthLoss >= this.config.damageInterruptThreshold) {
      this.interruptDefuse(frameIndex, 'damage');
      return false;
    }

    // Check excessive movement (moving away from bomb)
    const movementDist = this.calculateDistance(this.defuserLastPosition, defuserPos);
    if (movementDist > 2) {
      // More than 2 units moved per frame indicates active evasion
      this.interruptDefuse(frameIndex, 'movement');
      return false;
    }

    // Progress defuse
    const elapsedSeconds = (frameIndex - this.session.startFrame) * (1 / 60); // Assume 60fps
    const defuseProgress = elapsedSeconds / this.config.defuseTimeSec;
    this.session.progress = Math.min(1, defuseProgress);

    // Store for next frame
    this.defuserLastHealth = defuserHealth;
    this.defuserLastPosition = { ...defuserPos };

    return this.session.progress < 1;
  }

  /**
   * Check if defuse is complete
   */
  isDefuseComplete(): boolean {
    if (!this.session) return false;
    return this.session.progress >= 1 && !this.session.interrupted;
  }

  /**
   * Interrupt defuse attempt
   */
  interruptDefuse(frameIndex: number, reason: DefuseSession['interruptReason']): void {
    if (!this.session) return;

    // Wipe progress on any interrupt so a resume starts from zero.
    this.session.progress = 0;
    this.session.interrupted = true;
    this.session.interruptedFrame = frameIndex;
    this.session.interruptReason = reason;
  }

  /**
   * Get current session state
   */
  getSession(): Readonly<DefuseSession | null> {
    return this.session ? { ...this.session } : null;
  }

  /**
   * Get config
   */
  getConfig(): Readonly<DefuseConfig> {
    return { ...this.config };
  }

  /**
   * End defuse session (success or cancel)
   */
  endDefuse(): DefuseSession | null {
    const result = this.session;
    this.session = null;
    return result;
  }

  /**
   * Get defuse progress percentage
   */
  getProgressPercent(): number {
    if (!this.session) return 0;
    return Math.round(this.session.progress * 100);
  }

  /**
   * Get tether status (distance and violation)
   */
  getTetherStatus(): {
    distance: number;
    maxDistance: number;
    valid: boolean;
    percentOfMax: number;
  } {
    const distance = this.session?.tetherDistance ?? 0;
    return {
      distance,
      maxDistance: this.config.tetherRadiusMeters,
      valid: distance <= this.config.tetherRadiusMeters,
      percentOfMax: (distance / this.config.tetherRadiusMeters) * 100,
    };
  }

  /**
   * Get violation reason if defuse was interrupted
   */
  getInterruptionReason(): string {
    if (!this.session || !this.session.interrupted) {
      return '';
    }

    switch (this.session.interruptReason) {
      case 'distance':
        return 'Tether broken (moved too far)';
      case 'damage':
        return 'Interrupted (took damage)';
      case 'movement':
        return 'Interrupted (excessive movement)';
      case 'manual':
        return 'Defuser eliminated';
      default:
        return 'Defuse interrupted';
    }
  }

  private calculateDistance(
    pos1: { x: number; y: number; z: number },
    pos2: { x: number; y: number; z: number },
  ): number {
    const dx = pos2.x - pos1.x;
    const dy = pos2.y - pos1.y;
    const dz = pos2.z - pos1.z;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
}
