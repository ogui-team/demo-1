/**
 * Bomb Audio Controller — pure timing for bomb beep curve.
 */

export class BombAudioController {
  static TOTAL_TIME = 40;
  get TOTAL_TIME(): number {
    return (this.constructor as typeof BombAudioController).TOTAL_TIME;
  }
  fired10s = false;
  fired5s = false;
  private lastBeepTime = 0;
  private beepPhase = 0;

  reset(): void {
    this.fired10s = false;
    this.fired5s = false;
    this.lastBeepTime = 0;
    this.beepPhase = 0;
  }

  resetMilestones(): void { this.reset(); }
  resetFlags(): void { this.reset(); }
  start(): void { this.reset(); }

  update(currentTime: number, blowTime: number): {
    triggeredBeep: boolean;
    interval: number;
    pitch: number;
    milestone?: 'TEN_SEC_WARNING' | 'FIVE_SEC_WARNING' | 'IMMINENT_DETONATION';
  } {
    const timeLeft = blowTime - currentTime;
    const normalized = Math.max(0, Math.min(1, timeLeft / this.TOTAL_TIME));

    // Exponential beep curve: interval shrinks as time runs out
    const interval = Math.max(0.05, Math.pow(normalized, 2));
    const pitch = 1 + (1 - normalized) * 1.5;

    let milestone: 'TEN_SEC_WARNING' | 'FIVE_SEC_WARNING' | 'IMMINENT_DETONATION' | undefined;
    if (!this.fired10s && timeLeft <= 10) {
      this.fired10s = true;
      milestone = 'TEN_SEC_WARNING';
    }
    if (!this.fired5s && timeLeft <= 5) {
      this.fired5s = true;
      milestone = 'FIVE_SEC_WARNING';
    }
    if (timeLeft <= 1) {
      milestone = 'IMMINENT_DETONATION';
    }

    // Beep trigger: fire when crossing an interval boundary
    let triggeredBeep = false;
    if (this.lastBeepTime === 0 || currentTime - this.lastBeepTime >= interval) {
      triggeredBeep = true;
      this.lastBeepTime = currentTime;
    }

    return { triggeredBeep, interval, pitch, milestone };
  }
}
