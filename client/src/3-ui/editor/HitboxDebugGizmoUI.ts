// File: client/src/3-ui/editor/HitboxDebugGizmoUI.ts
// Phase 5 — Editor / Debug Hitbox Gizmo Overlay.
//
// Connects CombatExecutionEngine, SpatialHashGrid3D, and KernelMetricsProfiler.
// In-game toggleable Debug Overlay: Colored Hitbox (red) & Hurtbox (green/blue)
// wireframe gizmo rendering, Real-time FPS / Frame-time profiler graphs, and
// Entity Inspector panel.
//
// Pure data; no DOM, no UI, no rendering. Designed for a debug overlay renderer
// to consume and draw gizmos.
//
// Layer rule: imports from 0-foundation, 1-kernel, 2-gameplay, and 3-ui.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';
import { CombatExecutionEngine, type HitBox, type HurtBox, type CombatTextEvent } from '@engine/1-kernel/combat/CombatExecutionEngine';
import { SpatialHashGrid3D, type EntityId } from '@engine/1-kernel/spatial/SpatialHashGrid3D';
import { KernelMetricsProfiler, type MetricSnapshot, type FrameStats } from '@engine/1-kernel/metrics/KernelMetricsProfiler';

export type GizmoType = 'hitbox' | 'hurtbox' | 'collider' | 'trigger';

export interface DebugGizmo {
  readonly id: string;
  readonly entityId: EntityId;
  readonly type: GizmoType;
  readonly min: { x: number; y: number; z: number };
  readonly max: { x: number; y: number; z: number };
  readonly color: { r: number; g: number; b: number; a: number };
  readonly wireframe: boolean;
  readonly ttlMs: number | null;
}

export interface EntityInspectorEntry {
  readonly entityId: EntityId;
  readonly position: { x: number; y: number; z: number };
  readonly velocity: { x: number; y: number; z: number };
  readonly health: number | null;
  readonly maxHealth: number | null;
  readonly isAlive: boolean;
  readonly hitboxes: ReadonlyArray<HitBox>;
  readonly hurtboxes: ReadonlyArray<HurtBox>;
}

export interface FPSGraphPoint {
  readonly timestamp: number;
  readonly fps: number;
  readonly frameTimeMs: number;
}

export interface DebugOverlayState {
  readonly enabled: boolean;
  readonly showHitboxes: boolean;
  readonly showHurtboxes: boolean;
  readonly showColliders: boolean;
  readonly showTriggers: boolean;
  readonly showFPS: boolean;
  readonly showEntityInspector: boolean;
  readonly gizmos: ReadonlyArray<DebugGizmo>;
  readonly entityInspector: ReadonlyArray<EntityInspectorEntry>;
  readonly fpsGraph: ReadonlyArray<FPSGraphPoint>;
  readonly currentFPS: number;
  readonly currentFrameTimeMs: number;
  readonly metrics: ReadonlyArray<MetricSnapshot>;
}

export interface HitboxDebugGizmoUIOptions {
  /** Max FPS graph points to keep. Default 120. */
  readonly maxFPSPoints?: number;
  /** Default gizmo TTL in ms. Default 0 (no expiry). */
  readonly defaultGizmoTTLMs?: number;
  /** Default gizmo colors per type. */
  readonly defaultColors?: Record<GizmoType, { r: number; g: number; b: number; a: number }>;
}

export interface HitboxDebugGizmoUIOptions {
  /** Max FPS graph points to keep. Default 120. */
  readonly maxFPSPoints?: number;
  /** Default gizmo TTL in ms. Default 0 (no expiry). */
  readonly defaultGizmoTTLMs?: number;
  /** Default gizmo colors per type. */
  readonly defaultColors?: Record<GizmoType, { r: number; g: number; b: number; a: number }>;
}

export class HitboxDebugGizmoUI {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly combat: CombatExecutionEngine;
  private readonly spatialGrid: SpatialHashGrid3D;
  private readonly metrics: KernelMetricsProfiler;

  private readonly opts: Required<HitboxDebugGizmoUIOptions>;
  private state: DebugOverlayState;
  private fpsPoints: FPSGraphPoint[] = [];
  private lastFrameTime: number | null = null;

  constructor(
    combat: CombatExecutionEngine,
    spatialGrid: SpatialHashGrid3D,
    metrics: KernelMetricsProfiler,
    options: Partial<HitboxDebugGizmoUIOptions>,
    eventBus?: EventBus<Record<string, unknown>>,
  ) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.combat = combat;
    this.spatialGrid = spatialGrid;
    this.metrics = metrics;
    this.opts = {
      maxFPSPoints: options.maxFPSPoints ?? 120,
      defaultGizmoTTLMs: options.defaultGizmoTTLMs ?? 0,
      defaultColors: {
        hitbox: { r: 1, g: 0, b: 0, a: 0.6 },
        hurtbox: { r: 0, g: 1, b: 0, a: 0.6 },
        collider: { r: 0, g: 0, b: 1, a: 0.6 },
        trigger: { r: 1, g: 1, b: 0, a: 0.4 },
        ...options.defaultColors,
      },
    };
    this.state = this._initialState();
  }

  /** Subscribe to debug UI events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a debug UI event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Combat engine accessor. */
  getCombat(): CombatExecutionEngine {
    return this.combat;
  }

  /** Spatial grid accessor. */
  getSpatialGrid(): SpatialHashGrid3D {
    return this.spatialGrid;
  }

  /** Metrics profiler accessor. */
  getMetrics(): KernelMetricsProfiler {
    return this.metrics;
  }

  /** Get current debug overlay state. */
  getState(): DebugOverlayState {
    return {
      ...this.state,
      gizmos: [...this.state.gizmos],
      entityInspector: [...this.state.entityInspector],
      fpsGraph: [...this.state.fpsGraph],
      metrics: [...this.state.metrics],
    };
  }

  /** Toggle debug overlay on/off. */
  toggleOverlay(enabled: boolean): { readonly ok: boolean; readonly enabled: boolean } {
    this.state = { ...this.state, enabled };
    this.emit('debug_overlay_toggled', { enabled, at: Date.now() });
    return { ok: true, enabled };
  }

  /** Set gizmo visibility filters. */
  setGizmoFilters(showHitboxes: boolean, showHurtboxes: boolean, showColliders: boolean, showTriggers: boolean): void {
    this.state = {
      ...this.state,
      showHitboxes,
      showHurtboxes,
      showColliders,
      showTriggers,
    };
    this.emit('debug_gizmo_filters_changed', { showHitboxes, showHurtboxes, showColliders, showTriggers, at: Date.now() });
  }

  /** Register a gizmo to draw (temporary or persistent). */
  registerGizmo(gizmo: DebugGizmo): { readonly ok: boolean; readonly id: string } {
    this.state = {
      ...this.state,
      gizmos: [...this.state.gizmos, gizmo],
    };
    this.emit('debug_gizmo_added', { id: gizmo.id, type: gizmo.type, at: Date.now() });
    return { ok: true, id: gizmo.id };
  }

  /** Remove a gizmo by id. */
  removeGizmo(id: string): { readonly ok: boolean; readonly reason?: string } {
    if (!this.state.gizmos.some((g) => g.id === id)) return { ok: false, reason: 'gizmo_not_found' };
    this.state = {
      ...this.state,
      gizmos: this.state.gizmos.filter((g) => g.id !== id),
    };
    this.emit('debug_gizmo_removed', { id, at: Date.now() });
    return { ok: true };
  }

  /** Clear all gizmos. */
  clearGizmos(): { readonly ok: boolean; readonly count: number } {
    const count = this.state.gizmos.length;
    this.state = { ...this.state, gizmos: [] };
    this.emit('debug_gizmos_cleared', { count, at: Date.now() });
    return { ok: true, count };
  }

  /** Set entity inspector data (called each frame from the render loop). */
  setEntityInspector(entries: ReadonlyArray<EntityInspectorEntry>): void {
    this.state = { ...this.state, entityInspector: [...entries] };
  }

  /** Record an FPS frame point. */
  recordFPS(timestamp: number, fps: number, frameTimeMs: number): void {
    this.fpsPoints.push({ timestamp, fps, frameTimeMs });
    if (this.fpsPoints.length > this.opts.maxFPSPoints) {
      this.fpsPoints = this.fpsPoints.slice(-this.opts.maxFPSPoints);
    }
    this.state = {
      ...this.state,
      fpsGraph: [...this.fpsPoints],
      currentFPS: fps,
      currentFrameTimeMs: frameTimeMs,
    };
  }

  /** Record metrics snapshot. */
  recordMetrics(snapshot: ReadonlyArray<MetricSnapshot>): void {
    this.state = { ...this.state, metrics: [...snapshot] };
  }

  /** Get entity inspector entry by id. */
  getEntityInspector(entityId: EntityId): EntityInspectorEntry | null {
    return this.state.entityInspector.find((e) => e.entityId === entityId) ?? null;
  }

  /** Teardown. */
  clear(): void {
    this.state = this._initialState();
    this.fpsPoints = [];
    this.emit('debug_overlay_cleared', { at: Date.now() });
  }

  /** Is the overlay currently enabled. */
  get isEnabled(): boolean {
    return this.state.enabled;
  }

  // ─── Internal ──────────────────────────────────────────────────────────

  private _initialState(): DebugOverlayState {
    return {
      enabled: false,
      showHitboxes: true,
      showHurtboxes: true,
      showColliders: false,
      showTriggers: false,
      showFPS: true,
      showEntityInspector: false,
      gizmos: [],
      entityInspector: [],
      fpsGraph: [],
      currentFPS: 0,
      currentFrameTimeMs: 0,
      metrics: [],
    };
  }
}
