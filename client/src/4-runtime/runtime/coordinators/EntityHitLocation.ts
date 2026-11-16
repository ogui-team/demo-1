/**
 * Where on a target a ray landed, for the live weapon path.
 *
 * `CombatExecutionEngine` computes zones from registered hurt-box AABBs, and the
 * arena path uses them. The world path has no hurt-boxes at all — it has a scene
 * graph — so the zone has to come from what the player actually sees.
 *
 * The lookup uses the one naming convention the renderer already owns:
 * `EntityRenderer` names every entity root `entity_<id>` (`EntityRendererTypes`,
 * and the 2026-10-29 rebind note in AGENTS.md §3). That is the same handle
 * `rebindSceneRoot` uses, so a zone read here cannot disagree with the mesh the
 * player is looking at.
 *
 * No zone source at all returns 'torso' — the honest degrade. Inventing a Y
 * heuristic against the entity ORIGIN would headshot a quadruped and leg-shot a
 * drone, which is a wrong answer to a question the caller did not ask.
 */

import * as THREE from 'three';
import { classifyHitLocation, type HitLocation } from '@engine/1-kernel/combat/HitLocationEffects';

/** Reused per call: a raycast is a per-shot path, not a per-frame one. */
const scratchBounds = new THREE.Box3();

export function entityRootName(entityId: string): string {
  return `entity_${entityId}`;
}

/**
 * Classify a world-space impact point against the entity's rendered bounds.
 *
 * `scene` may be null (early boot, headless harness); every such case resolves
 * to the torso row rather than throwing, because a missing zone must never take
 * the hit down with it.
 */
export function resolveEntityHitLocation(
  scene: THREE.Object3D | null,
  entityId: string,
  point: { x: number; y: number; z: number },
): HitLocation {
  if (!scene || !entityId) return 'torso';

  const root = scene.getObjectByName(entityRootName(entityId));
  if (!root) return 'torso';

  scratchBounds.setFromObject(root);
  if (scratchBounds.isEmpty()) return 'torso';

  return classifyHitLocation(point.y, scratchBounds.min.y, scratchBounds.max.y);
}