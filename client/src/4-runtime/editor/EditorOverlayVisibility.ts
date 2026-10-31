/**
 * Editor overlays: the one place that decides whether they are drawn at all.
 *
 * THE PROBLEM
 * -----------
 * Aurelia carries two independent sets of authoring overlay, and before this
 * module both were created unconditionally as part of building the frontier
 * world — the same code path play mode uses:
 *
 *   1. `AureliaZoneEditor` draws a `THREE.LineLoop` per authored zone. The ring
 *      uses `depthTest: false` and `renderOrder: 1000`, so it is visible through
 *      terrain and painted over the combat.
 *   2. `AureliaFrontierWorldBuilder` draws a group per authored spawner: a
 *      translucent column plus two rings, also `depthTest: false`.
 *
 * Those three choices are correct for an EDITOR — a zone handle has to stay
 * findable through a hill, or it cannot be found at all — and all of them are
 * wrong for PLAY. The result was a faint cyan circle and a forest of cyan posts
 * over the fight, which reads as a rendering artifact nobody can attribute,
 * because it is not an artifact: it is an authoring overlay that outlived the
 * authoring tool.
 *
 * WHY THE EXISTANT HIDING MACHINERY COULD NOT REACH ANY OF IT
 * -----------------------------------------------------------
 * The codebase already has three marker-hiding mechanisms, and every one of
 * them is structurally incapable of touching these objects:
 *
 *   - `hideInPlay` on a spawner component, applied via
 *     `DummyEnemySystem.applyMarkerVisibility` → `setInvisible(entity, …)`.
 *     That path is ECS-ENTITY-scoped, and the Aurelia `AureliaEnemySpawner`
 *     entities carry no `render` component, so there is no mesh to hide.
 *   - `hideAllSpawnerMarkers()`, re-run on an interval from
 *     `AureliaFrontierRuntimeDirector.update()`. It reaches meshes via
 *     `getMeshForEntity`, so for Aurelia spawners it hides exactly 0 and the
 *     `[FrontierPack] hid N spawner marker meshes` line is not evidence that
 *     anything was hidden.
 *   - `AureliaSceneProbe.setZoneRingsVisible()`, reachable only from three
 *     `window.__` globals a human types into the console.
 *
 * All three operate on ECS entities or on a scene traversal a human has to
 * trigger. The overlays are raw `THREE.Object3D` children of the level group, so
 * the fix has to own a scene-graph group and toggle it.
 *
 * WHY A LISTENER AND NOT A BUILD-TIME CHECK
 * -----------------------------------------
 * Because editor and play are a RUNTIME state machine, not two builds. F1
 * toggles them on a running client (`Engine.setEngineMode`), so an overlay
 * decided once at world-build time is correct only until the first toggle — and
 * in a world that is torn down and rebuilt on every mode switch, a one-shot
 * check is wrong exactly when it is most visible. So: read the mode once for the
 * initial state, then subscribe.
 *
 * This follows `EditorLightingSetup` (`bootstrapEditorLighting`), which is the
 * existing precedent for the same problem in the same codebase.
 */

import type * as THREE from 'three';
import { editorLog } from './EditorLogger';

/**
 * The group name every editor overlay hangs off.
 *
 * One name, and both marker systems adopt it, so a single `visible` flag
 * reaches all of them. The alternative — each system keeping its own flag — is
 * how two overlays end up disagreeing about which mode the game is in, which is
 * a bug you can only see by toggling F1 and looking.
 */
export const EDITOR_OVERLAY_GROUP_NAME = 'AureliaEditorOverlays';

/**
 * The editor/play mode source.
 *
 * A narrow structural type rather than the engine singleton: this module runs
 * in a unit test with no engine, and the caller decides whether the answer
 * comes from `Engine.isEngineInPlayMode()` or from a stub.
 */
export interface EditorOverlayModeSource {
  isPlayMode: () => boolean;
}

/**
 * The subset of `ModeManager` this module needs.
 *
 * `ModeManager.registerListener` is the only existing editor↔play
 * change-notification mechanism in the codebase, and it is already used by
 * production code for exactly this class of problem. Declared structurally so
 * this module does not import a gameplay system, and so the listener shape is
 * checked here rather than at the call site.
 */
export interface EditorOverlayModeEvents {
  registerListener(listener: {
    onEnterEditor?(): void;
    onEnterPlay?(): void;
  }): () => void;
}

/**
 * Keeps editor-only overlays hidden while the game is being played.
 *
 * ## What is intentionally NOT here
 *
 * **Zone ENTITIES are left alone.** `AureliaZoneEditor.sync()` also projects
 * every zone into the ECS as a real, `serialize: true` entity so it shows up in
 * the Scene Hierarchy, can be selected, and round-trips through a map save.
 * Those rows are editor data with a persistence reason, not a drawing, and
 * skipping `sync()` in play would drop them from the hierarchy and change what
 * a saved map contains. Only the RINGS are overlays. That is why this class
 * toggles a scene-graph group instead of skipping construction — and why
 * skipping construction would have been the wrong fix, not merely a riskier one.
 *
 * **The gizmos are still BUILT in play.** `AureliaFrontierWorldBuilder` creates
 * ~35 gizmo groups of 3 primitives each, and the build is a chunked async
 * routine with a progress bar. Toggling a flag at the end is cheap and cannot
 * change the build's shape; not creating them would need a new build parameter,
 * would change the chunk accounting, and would leave nothing to show if the
 * player toggled back to editor. Hidden-but-present is the reversible choice.
 */
export class EditorOverlayVisibility {
  private readonly getScene: () => THREE.Scene | null;
  private readonly isPlayMode: () => boolean;
  private unsubscribe: (() => void) | null = null;
  /**
   * The mode the groups were last set to, or null before the first apply.
   *
   * NOT a reason to skip the walk. The first version of this used exactly that
   * — a single `boolean` that early-returned when the desired state had not
   * changed — and it did not work at all, because the ordering is the opposite
   * of what that assumed:
   *
   *   1. The coordinator is constructed and subscribes, while in EDITOR mode.
   *      The first `apply()` latches `false` and finds no overlays, because the
   *      frontier world has not been built yet.
   *   2. F1 switches to play mode. The listener fires, `apply()` traverses,
   *      still finds nothing, latches `true`.
   *   3. THE WORLD IS BUILT — after the transition. The builder and
   *      `zoneEditor.sync()` each create a fresh `Group` named
   *      `EDITOR_OVERLAY_GROUP_NAME` with the default `visible = true`.
   *   4. No mode change follows, so `apply()` is never called again — and if it
   *      were, the latch would early-return on `true === true` and leave them
   *      visible.
   *
   * The overlay would then be drawn over the whole session in play mode, which
   * is the entire bug this class was written to fix. A latch that records the
   * DESIRED state cannot detect that the OBJECTS it applies to are new.
   */
  private lastApplied: boolean | null = null;
  /**
   * The groups already set, so a walk that finds an unchanged group costs one
   * `has` check instead of a property write.
   *
   * This is the correct memory of "what has been applied": it is keyed on the
   * objects, not on the mode, so a group built after the mode settled is simply
   * not in the set and gets written on the next walk.
   */
  private readonly appliedGroups = new WeakSet<THREE.Object3D>();

  constructor(options: {
    getScene: () => THREE.Scene | null;
    isPlayMode: () => boolean;
  }) {
    this.getScene = options.getScene;
    this.isPlayMode = options.isPlayMode;
  }

  /**
   * Apply the mode once, then follow every later change.
   *
   * Order matters: the initial apply happens BEFORE the subscription, so a
   * client that starts in play mode never spends a frame drawing an overlay
   * just because the subscription had not been registered yet.
   *
   * @returns an unsubscribe function that also drops the initial apply's
   *   subscription. Idempotent — calling it twice is safe.
   */
  attach(modeEvents: EditorOverlayModeEvents): () => void {
    this.detach();
    this.apply();

    this.unsubscribe = modeEvents.registerListener({
      onEnterPlay: () => this.apply(),
      onEnterEditor: () => this.apply(),
    });

    return () => this.detach();
  }

  /** Stop following mode changes. Does not change current visibility. */
  detach(): void {
    const unsubscribe = this.unsubscribe;
    this.unsubscribe = null;
    if (typeof unsubscribe === 'function') unsubscribe();
  }

  /**
   * True when overlays are currently hidden because the game is in play mode.
   *
   * For diagnostics, and so a reader can tell "hidden" from "the overlay group
   * was never built" — which look identical from the outside and mean opposite
   * things when someone reports faint cyan lines they can no longer see.
   */
  isOverlaySuppressed(): boolean {
    return this.lastApplied === true;
  }

  /**
   * Set every overlay group to match the current mode.
   *
   * Walks the scene EVERY call, but only writes to a group that needs it. The
   * walk is unconditional on purpose: the world is built after the mode
   * settles, so the group that matters most does not exist yet on the first
   * apply, and a walk that could be skipped on "nothing changed" is a walk that
   * misses it. A group is written when either the mode changed since the last
   * apply, or this particular group has never been written to — the second half
   * is what catches a freshly built world, and it is why `appliedGroups` is
   * keyed on objects instead of the previous design's single boolean.
   *
   * Safe to call from a per-frame path: the steady state is one `has` check per
   * candidate object and no property writes.
   */
  apply(): void {
    const suppressed = this.isPlayMode();
    const modeChanged = suppressed !== this.lastApplied;
    this.lastApplied = suppressed;

    const scene = this.getScene();
    if (!scene) return;

    let found = 0;
    scene.traverse((object) => {
      if (object.name !== EDITOR_OVERLAY_GROUP_NAME) return;
      found += 1;
      if (!modeChanged && this.appliedGroups.has(object)) return;
      object.visible = !suppressed;
      this.appliedGroups.add(object);
    });

    if (found === 0 && !suppressed) {
      // Only worth saying when we were asked to SHOW them. "No overlay group
      // found" is the normal state of a client that has not built Aurelia yet,
      // and reporting it on every play-to-editor toggle would be noise that
      // trains people to ignore the console.
      editorLog('[EditorOverlays] no overlay group in the scene to show');
    }
  }
}

/**
 * Walk up from `object` and return the nearest ancestor editor overlay group,
 * or null.
 *
 * This is the side that keeps the group's `visible` flag authoritative. Without
 * it, a single `visible = false` on a group is undone by anything that later
 * sets `visible = true` on one of its children — and a spawner gizmo that
 * rebuilt its own mesh would pop back into view in play mode while its siblings
 * stayed hidden, which is the kind of bug that reads as "the overlay comes back
 * sometimes".
 */
export function findEditorOverlayAncestor(object: THREE.Object3D | null): THREE.Object3D | null {
  let current: THREE.Object3D | null = object;
  while (current) {
    if (current.name === EDITOR_OVERLAY_GROUP_NAME) return current;
    current = current.parent;
  }
  return null;
}

/**
 * Hide `object` if it lives under an editor overlay group.
 *
 * Returns whether the object was suppressed, so a caller creating thousands of
 * overlay primitives can count what it hid without a second traversal.
 */
export function suppressIfEditorOverlay(object: THREE.Object3D): boolean {
  if (findEditorOverlayAncestor(object)) {
    object.visible = false;
    return true;
  }
  return false;
}

