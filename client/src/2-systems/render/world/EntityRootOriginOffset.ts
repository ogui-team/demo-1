/**
 * The entity root's share of the floating origin.
 *
 * WHY THIS EXISTS
 * ---------------
 * The render window (`RenderOriginShift.beginRenderFrame`) moves the camera
 * into RENDER space by `-origin`. The kernel places entity meshes from the
 * position buffer in WORLD space (`MeshBindingTable.syncFromPositionBuffer`,
 * via `KernelMovementIntegration.syncMeshes`), and every one of them is a
 * descendant of the scene's `entityRoot` group. So during every window the
 * group has to carry the same `-origin` translation the camera just took, or
 * the entities are displaced from the camera by exactly `+origin`.
 *
 * That is false at spawn and true after the first rebase past the band — the
 * whole §4b signature: correct in a fresh session, wrong after a 256 m walk.
 *
 * WHY A HELPER AND NOT THREE COPIES
 * ---------------------------------
 * `Renderer.render()` and `PS1RenderingPipeline.render()` each opened with the
 * same eight lines, and the THIRD entry point — the CrunchyModern branch in
 * `EngineBootstrapCore` — opened the window, rendered the world and never
 * translated the root at all. Three copies of a window application is how the
 * third one goes missing: the two that had it were written by hand, and the
 * one that did not was written later, by a different pass, while still
 * type-checking and looking complete. This module is the one implementation;
 * the three call sites are the test's problem now
 * (`EntityRootOriginOffset.test.ts` asserts all three call it).
 *
 * WHY `getObjectByName` INSIDE AND NOT A REFERENCE
 * ------------------------------------------------
 * The group is created during bootstrap and re-created in some editor flows,
 * and a stale reference would silently stop following the live scene — the
 * "later pass collapses it" shape in reverse. The lookup is one hash-free
 * name walk over a shallow scene, once per window, which the two existing
 * copies already paid.
 */

import * as THREE from 'three';
import type { RenderOriginShift } from './RenderOriginShift';

/** The scene-graph name both bootstraps give the entity root (`EngineBootstrapCore.ts:133`). */
const ENTITY_ROOT_NAME = 'entityRoot';

/**
 * WORLD → RENDER for the entity root, for the duration of a window.
 *
 * Call it AFTER `beginRenderFrame` and BEFORE the world render, inside the
 * window. Returns the group it displaced so the caller can hand the SAME node
 * to {@link restoreEntityRootAfterRenderWindow} — a second lookup would be a
 * second opinion about which group is live.
 *
 * A null origin, an identity origin, or a scene without the group all leave
 * the scene untouched and return null: there is no second space to convert
 * into, and writing `(0,0,0)` unconditionally would be a second, hidden
 * meaning for "no shift".
 */
export function offsetEntityRootForRenderWindow(
  scene: THREE.Object3D,
  origin: RenderOriginShift | null,
): THREE.Group | null {
  if (origin === null || origin.isIdentity()) return null;
  const entityRoot = scene.getObjectByName(ENTITY_ROOT_NAME) as THREE.Group | undefined;
  if (!entityRoot) return null;
  entityRoot.position.set(
    -origin.getOriginX(),
    -origin.getOriginY(),
    -origin.getOriginZ(),
  );
  return entityRoot;
}

/**
 * RENDER → WORLD for the group {@link offsetEntityRootForRenderWindow}
 * displaced. Call it in the window's `finally`, before `endRenderFrame`.
 *
 * It writes `(0, 0, 0)` rather than the pre-window value, which is the same
 * contract the entity root has always had: nothing owns a persistent
 * transform on it, and the kernel rewrites every child's transform each sync
 * anyway. A `finally` that must never throw, so a missing group is silent.
 */
export function restoreEntityRootAfterRenderWindow(entityRoot: THREE.Group | null): void {
  if (entityRoot === null) return;
  entityRoot.position.set(0, 0, 0);
}
