/**
 * ProximityInteraction
 *
 * Detection-only system. Each frame it scans all entities within a configurable
 * radius for ones that carry the 'interactable' component with highlightable:true,
 * and reports the nearest one as the active proximity target.
 *
 * Anti-flicker
 * ────────────
 * A stability window (default 150 ms) prevents the target from switching
 * between objects that are equidistant or oscillating at the border of range.
 * A new candidate must be closest for the full window duration before it
 * becomes the reported target.
 *
 * Used by:
 *   - InteractionManager  — runs it automatically; exposes getProximityTarget()
 *   - PickupSystem        — reads current proximity target on E-key press
 *
 * Does NOT apply any visual highlight.
 * Does NOT process input.
 * Does NOT know about the physgun or raycast source.
 */

import * as THREE from 'three';
import type { EntityManager } from '@engine/1-kernel/core/public-api';
import type { EntityRenderer } from '@engine/2-systems/render/EntityRenderer';
import type { InteractableComponent } from '../components/InteractableComponent';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface ProximityTarget {
  entityId:      string;
  mesh:          THREE.Object3D;
  distance:      number;
  /** The entity's InteractableComponent data (for highlight color, itemId, etc.) */
  interactable:  InteractableComponent;
}

export interface ProximityInteractionConfig {
  entityManager:   EntityManager;
  entityRenderer:  EntityRenderer;
  /** Interaction radius in world units. Default: 2.4. */
  radius?:         number;
  /**
   * Min time in seconds a new candidate must hold its lead before being
   * promoted to the current target. Prevents flicker. Default: 0.15.
   */
  stabilityWindow?: number;
}

// ─── ProximityInteraction ─────────────────────────────────────────────────────

export class ProximityInteraction {
  private em:              EntityManager;
  private er:              EntityRenderer;
  private radius:          number;
  private stability:       number;

  private _current:       ProximityTarget | null = null;
  private _candidateId:   string | null = null;
  private _candidateTimer = 0;

  private _scratchV = new THREE.Vector3();

  constructor(cfg: ProximityInteractionConfig) {
    this.em        = cfg.entityManager;
    this.er        = cfg.entityRenderer;
    this.radius    = cfg.radius          ?? 2.4;
    this.stability = cfg.stabilityWindow ?? 0.15;
  }

  // ── Detection ──────────────────────────────────────────────────────────────

  /**
   * Scan entities around playerPosition and update the current target.
   * Must be called once per frame with the player/camera world position.
   *
   * @param playerPosition    World-space position to measure distances from.
   * @param dt                Frame delta in seconds (for stability window).
   * @param preferredEntityId An entity the crosshair is on, or null. Wins the
   *   scan WHEN IT IS IN RANGE — this is a tie-break between two things you are
   *   standing between, never a way to reach something further away.
   *
   * WHY THE PREFERENCE IS SCOPED TO THE RADIUS
   * -----------------------------------------
   * The alternative — letting the crosshair name the target outright — is what
   * made the outline and the E key name two DIFFERENT objects. `PickupSystem`
   * reads this class and nothing else, so an outline drawn on some other
   * entity's hit is an outline that lies about what E will collect, and
   * `highlightable: false` is the honest way for an object to say "aiming at me
   * gets you nothing" (a Frontier coin bag: walked over for its gold, never
   * pressed). A preference that can exceed the radius would reinstate exactly
   * that, so the radius stays the only reach model and this only reorders
   * candidates already inside it.
   */
  update(playerPosition: THREE.Vector3, dt: number, preferredEntityId: string | null = null): void {
    let best:     ProximityTarget | null = null;
    let bestDist  = Infinity;
    let preferred: ProximityTarget | null = null;

    for (const entity of this.em.getEntities()) {
      const comp = entity.getComponent('interactable');
      if (!comp) continue;

      const ic = comp.data as InteractableComponent;
      if (!ic.highlightable) continue;

      const mesh = this.er.getMeshForEntity(entity.id);
      if (!mesh) continue;

      const pos = entity.getPosition();
      this._scratchV.set(pos.x, pos.y, pos.z);
      const dist = playerPosition.distanceTo(this._scratchV);
      if (dist > this.radius) continue;

      const target: ProximityTarget = { entityId: entity.id, mesh, distance: dist, interactable: ic };
      if (entity.id === preferredEntityId) preferred = target;
      if (dist < bestDist) {
        bestDist = dist;
        best = target;
      }
    }

    // Collected over the whole walk rather than short-circuiting on the way
    // through: a `dist < bestDist || isPreferred` test lets an entity AFTER the
    // preferred one overwrite it on distance, which is order-dependent and
    // depends on entity iteration order.
    const winner = preferred ?? best;

    // ── Stability anti-flicker logic ─────────────────────────────────────────
    // On `winner`, not `best`: swapping which of two in-range items the crosshair
    // names has to pass through the same window as any other target change, or
    // sweeping the aim across two adjacent items strobes the outline.
    const bestId = winner?.entityId ?? null;

    if (bestId !== this._candidateId) {
      // New candidate — reset timer.
      this._candidateId    = bestId;
      this._candidateTimer = 0;
      // If the candidate is null (walked out of range) clear immediately.
      if (!bestId) this._current = null;
    } else if (winner) {
      // Same candidate — accumulate time.
      this._candidateTimer += dt;
      if (this._candidateTimer >= this.stability) {
        this._current = winner;
      }
    }
    // If the winner is null but candidateId already null, _current stays cleared (handled above).
  }

  /** Returns the stabilised proximity target, or null when outside all entities. */
  getTarget(): ProximityTarget | null {
    return this._current;
  }

  /**
   * Forget the current target outright, including the pending candidate.
   *
   * Needed when the question itself stops being meaningful — the P-editor swaps
   * in an orthographic camera, so there is no player position to measure a radius
   * from. Clearing only the reported target is not enough and is actively
   * dangerous: `PickupSystem.handleKeyDown` reads `getProximityTarget()`, so a
   * stale target left here still lets E collect an item through a camera that is
   * not rendering anything, while the highlight correctly shows nothing.
   *
   * The candidate is cleared too, so re-acquiring the same entity after the
   * camera returns goes through the full stability window rather than snapping
   * straight back to a target that was promoted under the previous camera.
   */
  clearTarget(): void {
    this._current = null;
    this._candidateId = null;
    this._candidateTimer = 0;
  }

  /** Change the detection radius at runtime (e.g. for crouching, items, etc.) */
  setRadius(r: number): void {
    this.radius = r;
  }

  getRadius(): number {
    return this.radius;
  }
}
