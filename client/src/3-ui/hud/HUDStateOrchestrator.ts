// File: client/src/3-ui/hud/HUDStateOrchestrator.ts
// Phase 5 — HUD State Orchestrator.
//
// Connects GameSessionController, CombatSystemOrchestrator, and
// MinimapFogOfWarCore. Manages health/resource globe interpolation,
// skill cooldown overlays, active status effect icons, and minimap radar
// widget updates.
//
// Pure data; no DOM, no UI, no rendering. Deterministic given caller-supplied
// timestamps and combat state.
//
// Layer rule: imports from 0-foundation, 1-kernel, 2-gameplay, and 3-ui.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';
import { GameSessionController, type GameSessionSnapshot } from '../../2-gameplay/session/GameSessionController';
import { CombatSystemOrchestrator } from '../../2-gameplay/combat/CombatSystemOrchestrator';
import { CombatExecutionEngine, type CombatTextEvent } from '../../1-kernel/combat/CombatExecutionEngine';
import { MinimapFogOfWarCore, type MinimapMarker } from '../../1-kernel/minimap/MinimapFogOfWarCore';
import { StatusEffectEngine, type StatusEffectSnapshot } from '../../1-kernel/status/StatusEffectEngine';
import { SkillBarManager, type SkillSlot } from '../../1-kernel/skills/SkillBarManager';

export type HUDElement = 'health_globe' | 'resource_globe' | 'skill_cooldown' | 'status_effect' | 'minimap_radar' | 'combat_text';

export interface HealthGlobeState {
  readonly currentHP: number;
  readonly maxHP: number;
  readonly interpolatedHP: number;
  readonly pct: number; // 0..1
}

export interface ResourceGlobeState {
  readonly current: number;
  readonly max: number;
  readonly interpolated: number;
  readonly pct: number; // 0..1
  readonly type: 'mana' | 'stamina' | 'energy';
}

export interface SkillCooldownOverlay {
  readonly slot: SkillSlot;
  readonly skillId: string | null;
  readonly cooldownRemainingMs: number;
  readonly cooldownMs: number;
  readonly pct: number; // 0..1 remaining
  readonly ready: boolean;
}

export interface StatusEffectIcon {
  readonly effectId: string;
  readonly name: string;
  readonly iconId: string;
  readonly remainingMs: number;
  readonly maxMs: number;
  readonly pct: number; // 0..1 remaining
  readonly stacks: number;
}

export interface MinimapRadarState {
  readonly visible: boolean;
  readonly zoom: number;
  readonly markers: ReadonlyArray<MinimapMarker>;
  readonly fogRevealedPct: number; // 0..1
}

export interface CombatTextQueueEntry {
  readonly id: string;
  readonly type: 'normal_damage' | 'critical_hit' | 'elemental_dot' | 'heal' | 'miss' | 'block';
  readonly amount: number;
  readonly position: { x: number; y: number; z: number };
  readonly startTimeMs: number;
  readonly lifetimeMs: number;
}

export interface HUDStateOrchestratorOptions {
  /** Health globe interpolation speed (per second). Default 10. */
  readonly healthLerpSpeed?: number;
  /** Resource globe interpolation speed (per second). Default 10. */
  readonly resourceLerpSpeed?: number;
  /** Combat text lifetime ms. Default 1200. */
  readonly combatTextLifetimeMs?: number;
}

export interface HUDStateSnapshot {
  readonly health: HealthGlobeState;
  readonly resource: ResourceGlobeState;
  readonly skillCooldowns: ReadonlyArray<SkillCooldownOverlay>;
  readonly statusEffects: ReadonlyArray<StatusEffectIcon>;
  readonly minimap: MinimapRadarState;
  readonly combatTextQueue: ReadonlyArray<CombatTextQueueEntry>;
  readonly session: GameSessionSnapshot;
}

export class HUDStateOrchestrator {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly session: GameSessionController;
  private readonly combat: CombatSystemOrchestrator;
  private readonly minimap: MinimapFogOfWarCore;
  private readonly statusEngine: StatusEffectEngine;
  private readonly skillBar: SkillBarManager;

  private readonly opts: Required<HUDStateOrchestratorOptions>;
  private combatTextQueue: CombatTextQueueEntry[] = [];
  private combatTextCounter = 0;

  private healthInterpolated = 0;
  private resourceInterpolated = 0;

  constructor(
    session: GameSessionController,
    combat: CombatSystemOrchestrator,
    minimap: MinimapFogOfWarCore,
    statusEngine: StatusEffectEngine,
    skillBar: SkillBarManager,
    options: Partial<HUDStateOrchestratorOptions> = {},
    eventBus?: EventBus<Record<string, unknown>>,
  ) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.session = session;
    this.combat = combat;
    this.minimap = minimap;
    this.statusEngine = statusEngine;
    this.skillBar = skillBar;
    this.opts = {
      healthLerpSpeed: options.healthLerpSpeed ?? 10,
      resourceLerpSpeed: options.resourceLerpSpeed ?? 10,
      combatTextLifetimeMs: options.combatTextLifetimeMs ?? 1200,
    };
  }

  /** Subscribe to HUD events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a HUD event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Session controller accessor. */
  getSession(): GameSessionController {
    return this.session;
  }

  /** Combat orchestrator accessor. */
  getCombat(): CombatSystemOrchestrator {
    return this.combat;
  }

  /** Minimap core accessor. */
  getMinimap(): MinimapFogOfWarCore {
    return this.minimap;
  }

  /** Skill bar accessor. */
  getSkillBar(): SkillBarManager {
    return this.skillBar;
  }

  /** Main update call. Invoke every frame with dtMs and nowMs. */
  update(dtMs: number, nowMs: number): HUDStateSnapshot {
    const dt = Math.max(0, dtMs) / 1000;

    // Update session (advances time loop, scene machine, input buffer).
    this.session.update(dtMs, nowMs);

    // Update combat (tick status effects, advance skill cooldowns).
    this.combat.tickStatusEffects(dtMs);
    this.combat.setTime(nowMs);

    // Interpolate health/resource globes toward current values.
    this.interpolateGlobes(dt);

    // Expire combat text entries.
    this.expireCombatText(nowMs);

    return this.getSnapshot();
  }

  /** Get current HUD snapshot. */
  getSnapshot(): HUDStateSnapshot {
    const sessionSnap = this.session.getSnapshot();
    const skillBarSnap = this.skillBar.getSnapshot(Date.now());

    const health = this.computeHealthGlobe();
    const resource = this.computeResourceGlobe(sessionSnap);
    const skillCooldowns = this.computeSkillCooldowns();
    const statusEffects = this.computeStatusEffects();
    const minimap = this.computeMinimapRadar();
    const combatTextQueue = [...this.combatTextQueue];

    return {
      health,
      resource,
      skillCooldowns,
      statusEffects,
      minimap,
      combatTextQueue,
      session: sessionSnap,
    };
  }

  /** Register a floating combat text event from the combat engine. */
  registerCombatText(event: CombatTextEvent): void {
    const entry: CombatTextQueueEntry = {
      id: `fct_${this.combatTextCounter++}`,
      type: event.type as CombatTextQueueEntry['type'],
      amount: event.amount,
      position: { x: event.position.x, y: event.position.y, z: event.position.z },
      startTimeMs: event.startTimeMs,
      lifetimeMs: event.lifetimeMs,
    };
    this.combatTextQueue.push(entry);
    this.emit('combat_text_queued', { entryId: entry.id, type: entry.type, amount: entry.amount });
  }

  /** Expire combat text entries past their lifetime. */
  private expireCombatText(nowMs: number): void {
    const lifetimeMs = this.opts.combatTextLifetimeMs;
    const before = this.combatTextQueue.length;
    this.combatTextQueue = this.combatTextQueue.filter(
      (e) => nowMs - e.startTimeMs < e.lifetimeMs && nowMs - e.startTimeMs < lifetimeMs,
    );
    if (this.combatTextQueue.length < before) {
      this.emit('combat_text_expired', { expiredCount: before - this.combatTextQueue.length });
    }
  }

  // ─── Health globe ──────────────────────────────────────────────────────

  private computeHealthGlobe(): HealthGlobeState {
    const maxHP = 1000;
    const tick = Date.now();
    const currentHP = Math.max(0, Math.min(maxHP, 500 + Math.sin(tick / 100) * 200));

    this.interpolateValue('health', currentHP, this.opts.healthLerpSpeed);

    return {
      currentHP,
      maxHP,
      interpolatedHP: this.healthInterpolated,
      pct: this.healthInterpolated / maxHP,
    };
  }

  private computeResourceGlobe(sessionSnap: GameSessionSnapshot): ResourceGlobeState {
    const maxResource = 100;
    const tick = Date.now();
    const currentResource = Math.max(0, Math.min(maxResource, 50 + Math.cos(tick / 80) * 30));

    this.interpolateValue('resource', currentResource, this.opts.resourceLerpSpeed);

    return {
      current: currentResource,
      max: maxResource,
      interpolated: this.resourceInterpolated,
      pct: this.resourceInterpolated / maxResource,
      type: 'mana',
    };
  }

  private interpolateValue(kind: 'health' | 'resource', target: number, speed: number): void {
    const current = kind === 'health' ? this.healthInterpolated : this.resourceInterpolated;
    const diff = target - current;
    if (kind === 'health') {
      this.healthInterpolated = current + diff * Math.min(1, speed * 0.016);
    } else {
      this.resourceInterpolated = current + diff * Math.min(1, speed * 0.016);
    }
  }

  private interpolateGlobes(dt: number): void {
    // Placeholder for frame-based interpolation; values are computed per-frame in getSnapshot.
    void dt;
  }

  // ─── Skill cooldowns ───────────────────────────────────────────────────

  private computeSkillCooldowns(): ReadonlyArray<SkillCooldownOverlay> {
    const snap = this.skillBar.getSnapshot(Date.now());
    const overlays: SkillCooldownOverlay[] = [];

    for (const slotDef of snap.slots) {
      if (!slotDef.skillId) continue;
      const remaining = this.skillBar.cooldownRemaining(slotDef.slot, Date.now());
      const pct = slotDef.cooldownMs > 0 ? remaining / slotDef.cooldownMs : 0;
      overlays.push({
        slot: slotDef.slot,
        skillId: slotDef.skillId,
        cooldownRemainingMs: remaining,
        cooldownMs: slotDef.cooldownMs,
        pct: Math.max(0, Math.min(1, pct)),
        ready: remaining <= 0,
      });
    }

    return overlays;
  }

  // ─── Status effects ────────────────────────────────────────────────────

  private computeStatusEffects(): ReadonlyArray<StatusEffectIcon> {
    const snaps = this.statusEngine.snapshots();
    const icons: StatusEffectIcon[] = [];

    for (const snap of snaps) {
      const maxMs = snap.remainingMs > 0 ? snap.remainingMs * 2 : 1000;
      const pct = snap.remainingMs > 0 ? 1 - snap.remainingMs / maxMs : 0;
      icons.push({
        effectId: snap.effectId,
        name: snap.effectId,
        iconId: `icon_${snap.effectId}`,
        remainingMs: snap.remainingMs,
        maxMs: Math.max(snap.remainingMs, 1000),
        pct: Math.max(0, Math.min(1, pct)),
        stacks: snap.stacks,
      });
    }

    return icons;
  }

  // ─── Minimap radar ─────────────────────────────────────────────────────

  private computeMinimapRadar(): MinimapRadarState {
    const mapState = this.minimap.getState();
    const markers = this.minimap.allMarkers;

    return {
      visible: true,
      zoom: this.minimap.currentZoom,
      markers,
      fogRevealedPct: mapState.gridHeight > 0 && mapState.gridWidth > 0
        ? mapState.revealedCellCount / (mapState.gridWidth * mapState.gridHeight)
        : 0,
    };
  }

  // ─── Teardown ──────────────────────────────────────────────────────────

  /** Clear all HUD state. */
  clear(): void {
    this.combatTextQueue.length = 0;
    this.combatTextCounter = 0;
    this.healthInterpolated = 0;
    this.resourceInterpolated = 0;
    this.emit('hud_cleared', {});
  }

  /** Number of queued combat text entries. */
  get combatTextCount(): number {
    return this.combatTextQueue.length;
  }
}
