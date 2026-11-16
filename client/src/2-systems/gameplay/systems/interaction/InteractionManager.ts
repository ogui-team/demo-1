/**
 * InteractionManager
 *
 * Priority coordinator for all interaction + highlight logic.
 *
 * Architecture
 * ────────────
 * InteractionManager owns three sub-systems:
 *   • HighlightSystem      — purely visual, receives the winner each frame
 *   • RaycastInteraction   — crosshair detection (used by physgun, future doors)
 *   • ProximityInteraction — radius detection (used for pickups)
 *
 * Each frame InteractionManager collects candidates from:
 *   1. External overrides registered by gameplay systems (physgun held/hover).
 *   2. The built-in ProximityInteraction (priority 10) — and nothing else.
 *
 * The highest-priority candidate wins and drives HighlightSystem.
 *
 * THE CROSSHAIR IS NOT A CANDIDATE
 * ───────────────────────────────
 * `RaycastInteraction` still runs every frame, but its hit is a TIE-BREAK handed
 * to `ProximityInteraction`, not a target in its own right. It was one, at
 * priority 40, and that single fact produced every symptom this file has had:
 *
 *   • A 22 m crosshair outranking a 2.4 m sphere drew an outline on things E
 *     could not touch — and then a distance gate on that candidate was tried as
 *     the fix, which closed the DISTANCE disagreement and left the IDENTITY one.
 *   • `PickupSystem.handleKeyDown` reads `getProximityTarget()` and nothing
 *     else, so with two objects in range the outline could sit on the coin bag
 *     (`highlightable: false`, `pickupable: false`, aimed at for the look of it)
 *     while E collected the chest behind it.
 *
 * One candidate, taken from the only scanner the verb actually reads, makes the
 * two structurally incapable of disagreeing rather than keeping them in sync by
 * comparison. The crosshair still chooses WHICH of two things you are standing
 * between; it just cannot reach past the radius or name something the key cannot
 * take.
 *
 * Priority constants
 * ──────────────────
 *   PHYSGUN_HELD  = 100   physgun currently dragging an object
 *   PHYSGUN_HOVER =  50   physgun is active and crosshair is on an object
 *   PROXIMITY     =  10   walk-up proximity for pickups
 *
 * System ordering requirement
 * ────────────────────────────
 * PhysGunSystem.update() must run BEFORE InteractionManager.update() each frame
 * so that physgun overrides are registered before priority resolution happens.
 * Ensure PhysGunSystem is listed before InteractionManager in Engine.ts
 * auxiliarySystems.
 *
 * External API used by PhysGunSystem
 * ────────────────────────────────────
 *   interactionManager.setOverride('physgun', entityId, mesh, INTERACTION_PRIORITY.PHYSGUN_HELD)
 *   interactionManager.clearOverride('physgun')
 *   interactionManager.getRaycastTarget()   // to find grab target on click
 *
 * External API used by PickupSystem
 * ──────────────────────────────────
 *   interactionManager.getProximityTarget() // E-key grab target
 */

import * as THREE from 'three';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { HighlightSystem, type HighlightMode, RaycastInteraction, type RaycastTarget, ProximityInteraction, type ProximityTarget } from './InteractionRuntime';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import { INTERACTION_PRIORITY } from './InteractionContracts';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

// ─── Priority constants ───────────────────────────────────────────────────────

// ─── Types ────────────────────────────────────────────────────────────────────

interface InteractionEntity {
  id: string;
  type: string;
  hasComponent(name: string): boolean;
  getComponent(name: string): { data: unknown } | undefined;
  getPosition(): { x: number; y: number; z: number };
}

interface InteractionEntityManagerAdapter {
  getEntities(): InteractionEntity[];
}

interface InteractionEntityRendererAdapter {
  getMeshForEntity(entityId: string): THREE.Object3D | null | undefined;
}

export interface InteractionTarget {
  entityId: string;
  mesh:     THREE.Object3D;
  source:   string;
  priority: number;
}

interface OverrideEntry {
  entityId: string;
  mesh:     THREE.Object3D;
  priority: number;
}

export interface InteractionManagerConfig {
  scene:             THREE.Scene;
  /**
   * The live camera, resolved per frame.
   *
   * A closure, not a value: the P-editor's orthographic switch REPLACES the
   * engine camera rather than mutating it (Camera.ts:135), so a camera captured
   * at construction leaves the proximity scan measuring from a camera that is no
   * longer the one rendering — which reads as "E collects from the wrong place"
   * and cannot be diagnosed from the symptom. Same reasoning as the PhysGun
   * wiring at EngineBootstrapper.ts:248.
   */
  getCamera:         () => THREE.PerspectiveCamera | null;
  entityManager:     InteractionEntityManagerAdapter;
  entityRenderer:    InteractionEntityRendererAdapter;
  /** Max raycast distance in metres. Default: 22. */
  raycastMaxDist?:   number;
  /** Proximity detection radius in metres. Default: 2.4. */
  proximityRadius?:  number;
}

// ─── InteractionManager ───────────────────────────────────────────────────────

export class InteractionManager {
  private highlight: HighlightSystem;
  private raycast:   RaycastInteraction;
  private proximity: ProximityInteraction;
  private getCamera: () => THREE.PerspectiveCamera | null;

  /** External priority overrides (e.g. physgun). Source key → entry. */
  private overrides = new Map<string, OverrideEntry>();

  private _active: InteractionTarget | null = null;
  private systemContext: SystemContext | null = null;
  private warnedBeforeInit = false;

  constructor(cfg: InteractionManagerConfig) {
    this.getCamera = cfg.getCamera;

    const raycastEntityManager = cfg.entityManager as unknown as ConstructorParameters<typeof RaycastInteraction>[0]['entityManager'];
    const raycastEntityRenderer = cfg.entityRenderer as unknown as ConstructorParameters<typeof RaycastInteraction>[0]['entityRenderer'];
    const proximityEntityManager = cfg.entityManager as unknown as ConstructorParameters<typeof ProximityInteraction>[0]['entityManager'];
    const proximityEntityRenderer = cfg.entityRenderer as unknown as ConstructorParameters<typeof ProximityInteraction>[0]['entityRenderer'];

    this.highlight = new HighlightSystem(cfg.scene);

    this.raycast = new RaycastInteraction({
      getCamera:    cfg.getCamera,
      entityManager:  raycastEntityManager,
      entityRenderer: raycastEntityRenderer,
      maxDistance:    cfg.raycastMaxDist ?? 22,
      // Only highlight interactable entities; physgun hover uses its own override at higher priority.
      requireInteractable: true,
    });

    this.proximity = new ProximityInteraction({
      entityManager:  proximityEntityManager,
      entityRenderer: proximityEntityRenderer,
      radius:         cfg.proximityRadius ?? 2.4,
    });
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: true,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: 'ok',
      active: true,
      metrics: {
        hasSystemContext: this.systemContext !== null,
        overrideCount: this.overrides.size,
        activeTargetId: this._active?.entityId ?? null,
        proximityRadius: this.getProximityRadius(),
      },
    };
  }

  // ── Override API (used by PhysGunSystem) ───────────────────────────────────

  /**
   * Register a high-priority target that overrides the built-in detection
   * systems. If the same source calls this again it replaces the previous entry.
   *
   * @param source   Stable string key identifying the caller, e.g. 'physgun'.
   * @param entityId The entity being targeted.
   * @param mesh     Root Object3D of the entity.
   * @param priority Numeric priority. Use INTERACTION_PRIORITY constants.
   */
  setOverride(
    source:   string,
    entityId: string,
    mesh:     THREE.Object3D,
    priority: number,
  ): void {
    this.overrides.set(source, { entityId, mesh, priority });
    gameBus.emit('stateMutation', {
      source: 'interactionManager',
      path: `interaction.overrides.${source}`,
      changedCount: 1,
    });
  }

  /**
   * Remove a previously registered override.
   * Call this when the source system deactivates (e.g. physgun exits mode).
   */
  clearOverride(source: string): void {
    if (!this.overrides.delete(source)) return;
    gameBus.emit('stateMutation', {
      source: 'interactionManager',
      path: `interaction.overrides.${source}`,
      changedCount: 1,
    });
  }

  // ── Per-frame update ───────────────────────────────────────────────────────

  /**
   * Run all detection systems, resolve priority, and drive HighlightSystem.
   * Must be called once per frame (after PhysGunSystem.update()).
   */
  update(dt: number): void {
    if (!this.systemContext && !this.warnedBeforeInit) {
      this.warnedBeforeInit = true;
      getEngineLogger().debug('InteractionManager', 'update() called before SystemContext init (will activate when context is ready)');
    }

    const previousActive = this._active;

    // Resolved per frame, and a missing camera is a real state rather than an
    // error: the P-editor swaps in an orthographic camera while drafting, and
    // there is no perspective camera to measure a proximity radius from. Running
    // the detection against a stale camera would keep the highlight and the
    // prompt alive on objects nobody is looking at, so both are cleared instead.
    const camera = this.getCamera();
    if (!camera) {
      this.raycast.update(null);
      // The PROXIMITY target as well as the resolved winner. `PickupSystem` reads
      // `getProximityTarget()` directly, so clearing only `_active` would hide
      // the highlight while E still collected through a camera that is not
      // rendering anything.
      this.proximity.clearTarget();
      this._clearActive();
      this.highlight.setTarget(null, 'hover');
      this.highlight.update(dt);
      return;
    }

    // 1. Run built-in detection.
    //
    // The raycast still runs — the physgun reads it, and it is the crosshair's
    // tie-break below — but it is NOT a candidate in its own right. It used to
    // be, at priority 40, and that is what let the outline and the E key name
    // two different objects.
    this.raycast.update(camera);
    this.proximity.update(camera.position, dt, this.raycast.getTarget()?.entityId ?? null);

    // 2. Collect ALL candidates with their priorities.
    const candidates: InteractionTarget[] = [];

    for (const [source, o] of this.overrides) {
      candidates.push({ source, ...o });
    }

    // One built-in candidate, and it is the proximity target — the same object
    // `PickupSystem.handleKeyDown` reads. `PickupSystem` has no access to
    // anything else in this file, so "the outline is on A" and "E collects B"
    // were two answers to one question, and only one of them was load-bearing.
    const pt = this.proximity.getTarget();
    if (pt) {
      candidates.push({
        entityId: pt.entityId,
        mesh:     pt.mesh,
        source:   'proximity',
        priority: INTERACTION_PRIORITY.PROXIMITY,
      });
    }

    // 3. Resolve winner.
    if (candidates.length === 0) {
      this.highlight.setTarget(null, 'hover');
      this.highlight.update(dt);
      this._clearActive();
      return;
    }

    candidates.sort((a, b) => b.priority - a.priority);
    const best = candidates[0];
    this._active = best;
    if (
      previousActive?.entityId !== best.entityId
      || previousActive?.source !== best.source
      || previousActive?.priority !== best.priority
    ) {
      gameBus.emit('stateMutation', {
        source: 'interactionManager',
        path: 'interaction.activeTarget',
        changedCount: 1,
      });
    }

    // 4. Determine visual mode.
    //
    // The built-in candidate is always `proximity`, so an interactable in reach
    // gets the AMBER box — the colour that says "E works here" — instead of the
    // dim blue-grey crosshair colour. Physgun hover is what blue-grey is for,
    // and physgun hover is an override, which is why the test is on priority
    // rather than on source.
    const mode: HighlightMode =
      best.priority >= INTERACTION_PRIORITY.PHYSGUN_HELD ? 'held' :
      best.priority >= INTERACTION_PRIORITY.PHYSGUN_HOVER ? 'hover' : 'proximity';

    // 5. Optional color override from interactable component (proximity case).
    let colorOverride: number | undefined;
    if (mode === 'proximity' && pt) {
      colorOverride = pt.interactable.highlightColor;
    }

    this.highlight.setTarget(best.mesh, mode, colorOverride);
    this.highlight.update(dt);
  }

  /**
   * Drop the active target and announce the transition.
   *
   * Shared by the two ways a target can go away — no candidates this frame, and no
   * camera to detect them with — because a `stateMutation` that fires on one and
   * not the other makes the two indistinguishable to any subscriber counting
   * transitions, and the second one is exactly the state a debugger needs to see.
   */
  private _clearActive(): void {
    if (!this._active) return;
    this._active = null;
    gameBus.emit('stateMutation', {
      source: 'interactionManager',
      path: 'interaction.activeTarget',
      changedCount: 1,
    });
  }

  /**
   * Release the scene objects this system owns.
   *
   * `HighlightSystem` adds a `LineSegments` to the scene in its constructor, so
   * without this a `__reloadPhase` accumulates one outline per cycle — and
   * `getDebugState()` keeps reporting a healthy system while the leaks do.
   */
  destroy(): void {
    this._clearActive();
    this.overrides.clear();
    this.highlight.destroy();
  }

  // ── Accessors ──────────────────────────────────────────────────────────────
  /** The winning target after priority resolution. Null when nothing targeted. */
  getActiveTarget(): InteractionTarget | null {
    return this._active;
  }

  /**
   * The current proximity target (nearest highlightable entity within radius).
   * Used by PickupSystem for E-key pickup.
   */
  getProximityTarget(): ProximityTarget | null {
    return this.proximity.getTarget();
  }

  /**
   * The current raycast target (what the crosshair is over).
   * Read by PhysGunSystem to decide what object to grab on click.
   */
  getRaycastTarget(): RaycastTarget | null {
    return this.raycast.getTarget();
  }

  /** Access the proximity radius for tuning or HUD display. */
  getProximityRadius(): number {
    return this.proximity.getRadius();
  }

  /** Adjust proximity radius at runtime (e.g. crouch reduces reach). */
  setProximityRadius(r: number): void {
    this.proximity.setRadius(r);
    gameBus.emit('stateMutation', {
      source: 'interactionManager',
      path: 'interaction.proximityRadius',
      changedCount: 1,
    });
  }
}
