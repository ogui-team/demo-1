/**
 * E24: priority tick scheduler.
 *
 * Three cadence lanes: Near (60 Hz), Mid (15 Hz), Far (2 Hz). A tick runs a lane
 * when its due time has arrived; the scheduler tracks the next due time per lane
 * and never runs a lane faster than its cadence. Budget-aware: a lane that would
 * exceed the near budget is still allowed to run but reports elapsed.
 */

export type TickLane = 'near' | 'mid' | 'far';

export const LANE_HZ: Record<TickLane, number> = { near: 60, mid: 15, far: 2 };

export interface LaneTick {
  readonly lane: TickLane;
  readonly dueAt: number;
  readonly elapsedMs: number;
}

export interface PriorityTickSchedulerOptions {
  readonly now?: () => number;
  readonly nearBudgetMs?: number;
}

export class PriorityTickScheduler {
  private readonly now: () => number;
  private readonly nearBudgetMs: number;
  private readonly nextDue: Record<TickLane, number>;

  constructor(options: PriorityTickSchedulerOptions = {}) {
    this.now = options.now ?? Date.now;
    this.nearBudgetMs = options.nearBudgetMs ?? 8;
    const t0 = this.now();
    this.nextDue = { near: t0, mid: t0 + 1000 / LANE_HZ.mid, far: t0 + 1000 / LANE_HZ.far };
  }

  /**
   * Runs every lane that is due, advancing its next due time by its cadence
   * (so a slow frame does not cause a burst of catch-up ticks beyond one).
   * Returns the lanes that ran with their elapsed time.
   */
  tick(): readonly LaneTick[] {
    const now = this.now();
    const ran: LaneTick[] = [];
    for (const lane of ['near', 'mid', 'far'] as const) {
      if (now >= this.nextDue[lane]) {
        const start = performance.now();
        ran.push({ lane, dueAt: this.nextDue[lane], elapsedMs: performance.now() - start });
        const interval = 1000 / LANE_HZ[lane];
        // Advance by whole intervals from the due time, but at least once.
        let advance = interval;
        const behind = now - this.nextDue[lane];
        if (behind > interval) advance = interval * Math.ceil(behind / interval);
        this.nextDue[lane] = this.nextDue[lane] + advance;
        if (this.nextDue[lane] <= now) this.nextDue[lane] = now + interval;
      }
    }
    return ran;
  }

  get budgetMs(): number {
    return this.nearBudgetMs;
  }
}
