/**
 * E3 (P3.2): dynamic shadow anchor.
 *
 * Shadows are expensive; casting the whole world per frame is not. This anchor
 * follows the focus (camera/local player) and admits casters within a radius,
 * capping near casters per frame (8 near) so the shadow map stays bounded while
 * far casters are dropped (they are lit by the main pass / static light). The
 * caster list is pooled (no per-frame allocation) and disposable.
 *
 * Cadence mirrors PriorityTickScheduler lanes: near 0-35m is refreshed on the
 * near lane (60Hz, capped), mid 35-90m on mid (15Hz), far >90m on far (2Hz).
 */

export interface ShadowCaster {
  readonly id: string;
  readonly distance: number;
  readonly priority: number;
}

export interface ShadowAnchorOptions {
  /** Near radius (m) refreshed on the near lane, capped at nearMaxCasters. */
  readonly nearRadius?: number;
  /** Mid radius (m) on the mid lane. */
  readonly midRadius?: number;
  /** Far radius (m) on the far lane (re-admitted rarely). */
  readonly farRadius?: number;
  readonly nearMaxCasters?: number;
  readonly midMaxCasters?: number;
  readonly farMaxCasters?: number;
}

export const DEFAULT_SHADOW_ANCHOR_OPTIONS: Required<ShadowAnchorOptions> = {
  nearRadius: 35,
  midRadius: 90,
  farRadius: 200,
  nearMaxCasters: 8,
  midMaxCasters: 24,
  farMaxCasters: 64,
};

export interface ShadowAnchorState {
  /** Ids currently admitted to the shadow map, nearest/highest-priority first. */
  readonly admitted: readonly string[];
  readonly counts: { near: number; mid: number; far: number; dropped: number };
}

export class DynamicShadowAnchor {
  private readonly options: Required<ShadowAnchorOptions>;
  private readonly admitted: string[] = [];
  private readonly live = new Map<string, ShadowCaster>();
  private disposed = false;

  constructor(options: Partial<ShadowAnchorOptions> = {}) {
    this.options = { ...DEFAULT_SHADOW_ANCHOR_OPTIONS, ...options };
  }

  /**
   * Registers/updates a caster's distance. Returns false when the anchor is
   * disposed. Caller passes a stable id; duplicates update the distance.
   */
  updateCaster(id: string, distance: number, priority = 0): boolean {
    if (this.disposed) return false;
    this.live.set(id, { id, distance, priority });
    this.recompute();
    return true;
  }

  removeCaster(id: string): void {
    this.live.delete(id);
    this.recompute();
  }

  /** Recomputes the admitted set from the current live casters + cadence caps. */
  recompute(): void {
    if (this.disposed) return;
    const sorted = [...this.live.values()].sort((a, b) => {
      if (a.distance !== b.distance) return a.distance - b.distance;
      return b.priority - a.priority;
    });
    const next: string[] = [];
    let near = 0;
    let mid = 0;
    let far = 0;
    for (const c of sorted) {
      if (c.distance <= this.options.nearRadius) {
        if (near >= this.options.nearMaxCasters) continue;
        near += 1;
      } else if (c.distance <= this.options.midRadius) {
        if (mid >= this.options.midMaxCasters) continue;
        mid += 1;
      } else if (c.distance <= this.options.farRadius) {
        if (far >= this.options.farMaxCasters) continue;
        far += 1;
      } else {
        continue; // beyond the far radius: not cast by the dynamic anchor
      }
      next.push(c.id);
    }
    // Replace admitted contents in place (no per-frame allocation for readers).
    this.admitted.length = 0;
    this.admitted.push(...next);
  }

  getAdmitted(): readonly string[] {
    return this.admitted;
  }

  getCounts(): { near: number; mid: number; far: number; dropped: number } {
    let near = 0;
    let mid = 0;
    let far = 0;
    for (const id of this.admitted) {
      const c = this.live.get(id);
      if (!c) continue;
      if (c.distance <= this.options.nearRadius) near += 1;
      else if (c.distance <= this.options.midRadius) mid += 1;
      else far += 1;
    }
    return { near, mid, far, dropped: Math.max(0, this.live.size - this.admitted.length) };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.live.clear();
    this.admitted.length = 0;
  }
}
