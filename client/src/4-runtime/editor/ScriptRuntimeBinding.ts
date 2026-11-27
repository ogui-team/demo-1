/**
 * ScriptRuntimeBinding
 * ====================
 * The wiring between the `editorScript` COMPONENT and the `ScriptingSystem`.
 *
 * WHY THIS FILE EXISTS
 * ────────────────────
 * `ScriptingSystem` is a perfectly good executor with no lifetime. It holds
 * instances keyed by object id and never learns that an object went away, so a
 * script attached to a destroyed entity keeps receiving `onUpdate` forever —
 * work that is invisible, costs frames, and mutates an entity nobody can see.
 * That is the "constructed is not wired, wired is not ticked" shape from the
 * other end: the system was ticked, and nothing ever told it to stop.
 *
 * It also owns the restore path, because a component is data and data does not
 * run itself. `SaveLoadManager` recreates entities and their `editorScript`
 * components, and without this binding those components would sit in the tree
 * looking exactly like a working script.
 *
 * THE FINGERPRINT
 * ───────────────
 * Restoring is triggered from three places — entity creation, the `deserialize`
 * lifecycle event, and the `load` lifecycle event — and on the Titan load path
 * two of those fire for the same entities. A naive restore would attach every
 * script twice and call `onSpawn` twice, which for a script that spawns
 * something is a duplicate, not a no-op.
 *
 * So each attached entity remembers a fingerprint of the entries it was built
 * from, and a restore whose fingerprint matches is skipped. That makes the
 * binding idempotent by construction instead of by event ordering, which is the
 * property a test can pin.
 */

import { gameBus } from '@engine/1-kernel/core/EventBus';
import type { EntityManager } from '@engine/1-kernel/core/EntityManager';
import type { Entity } from '@engine/1-kernel/core/Entity';
import type { ScriptingSystem } from '@engine/1-kernel/core/ScriptingSystem';
import {
  EDITOR_SCRIPT_COMPONENT,
  normalizeEditorScripts,
} from '@engine/2-systems/gameplay/game/components/EditorScriptComponent';

export interface ScriptRestoreFailure {
  entityId: string;
  name: string;
  error: string;
  line?: number | null;
}

export interface ScriptRuntimeBindingOptions {
  scriptingSystem: ScriptingSystem;
  entityManager: EntityManager;
  /**
   * Called for every script that failed to compile during a restore. Restore
   * runs from a lifecycle event with no caller to return to, so this is the
   * only channel that keeps a broken script observable — the alternative is a
   * map that loads and silently does nothing.
   */
  onRestoreFailure?: (failure: ScriptRestoreFailure) => void;
  /** Called with non-fatal authoring warnings (unknown hooks, no hooks). */
  onRestoreWarning?: (entityId: string, name: string, warnings: string[]) => void;
}

export interface ScriptRuntimeBinding {
  /**
   * Rebuild the script attachments for one entity from its component data.
   * Returns the number of scripts attached.
   */
  restoreEntity(entityId: string, force?: boolean): number;
  /** Rebuild every entity's attachments. Returns counts for assertions. */
  restoreAll(force?: boolean): { attached: number; skipped: number; failed: number };
  /** Detach and forget an entity (also called automatically on destroy). */
  releaseEntity(entityId: string): void;
  /** Unsubscribe everything. Idempotent. */
  dispose(): void;
}

export function bindScriptRuntime(options: ScriptRuntimeBindingOptions): ScriptRuntimeBinding {
  const { scriptingSystem, entityManager, onRestoreFailure, onRestoreWarning } = options;

  /** entityId → JSON fingerprint of the entries that produced the live instances. */
  const fingerprints = new Map<string, string>();
  const disposers: Array<() => void> = [];
  let disposed = false;

  const readEntries = (entity: Entity) => {
    const component = entity.getComponent(EDITOR_SCRIPT_COMPONENT);
    return normalizeEditorScripts(component?.data?.scripts);
  };

  const releaseEntity = (entityId: string): void => {
    scriptingSystem.detachAll(entityId);
    fingerprints.delete(entityId);
  };

  const restoreEntity = (entityId: string, force = false): number => {
    if (disposed) return 0;
    const entity = entityManager.getEntity(entityId);
    if (!entity) {
      // The entity is gone. Make sure no instance outlives it rather than
      // returning early and leaving the script ticking a dead id.
      releaseEntity(entityId);
      return 0;
    }

    const entries = readEntries(entity);
    const enabled = entries.filter((entry) => entry.enabled);

    if (enabled.length === 0) {
      // No component, or every entry disabled. Detach whatever is live so the
      // scene matches the data.
      if (scriptingSystem.hasScripts(entityId)) releaseEntity(entityId);
      else fingerprints.delete(entityId);
      return 0;
    }

    const fingerprint = JSON.stringify(enabled);
    if (!force && fingerprints.get(entityId) === fingerprint) return 0;

    // Detach first: a restore REPLACES the attachments, it does not add to them.
    scriptingSystem.detachAll(entityId);

    let attached = 0;
    for (const entry of enabled) {
      const result = scriptingSystem.attachSource(entityId, entry.source, entry.name, entry.params);
      if (!result.ok) {
        onRestoreFailure?.({
          entityId,
          name: entry.name,
          error: result.error ?? 'unknown error',
          line: result.line ?? null,
        });
        continue;
      }
      if (result.warnings.length > 0) onRestoreWarning?.(entityId, entry.name, result.warnings);
      attached += 1;
    }

    fingerprints.set(entityId, fingerprint);
    return attached;
  };

  const restoreAll = (force = false) => {
    let attached = 0;
    let skipped = 0;
    let failed = 0;
    for (const entity of entityManager.getEntities()) {
      const entries = readEntries(entity).filter((entry) => entry.enabled);
      if (entries.length === 0) continue;
      const fingerprint = JSON.stringify(entries);
      if (!force && fingerprints.get(entity.id) === fingerprint) {
        skipped += 1;
        continue;
      }
      const count = restoreEntity(entity.id, force);
      attached += count;
      if (count < entries.length) failed += entries.length - count;
    }
    return { attached, skipped, failed };
  };

  // ── Entity lifetime ───────────────────────────────────────────────────
  //
  // Created: a prefab or a deserialize can carry an `editorScript` component,
  // and the component must run without the editor opening anything.
  disposers.push(entityManager.onEntityCreated((entity) => {
    if (entity.hasComponent(EDITOR_SCRIPT_COMPONENT)) restoreEntity(entity.id);
  }));

  // Destroyed: without this, scripts on dead entities tick forever.
  disposers.push(entityManager.onEntityDestroyed((entity) => {
    releaseEntity(entity.id);
  }));

  // ── Load lifecycle ────────────────────────────────────────────────────
  //
  // `deserialize` covers the SaveLoadManager path (entities exist by the time
  // it fires). `load` covers the Titan path, which emits `deserialize` from an
  // empty base world and then creates the real entities afterwards — the
  // fingerprint is what makes the second pass a no-op on the first path.
  disposers.push(gameBus.on('persistenceLifecycle', (payload) => {
    if (payload.action === 'deserialize' || payload.action === 'load') restoreAll();
  }));

  // ── Authoring edits ───────────────────────────────────────────────────
  //
  // The inspector edits the `editorScript` component through
  // `EDITOR_UPDATE_COMPONENT` like every other field, and ComponentInspector
  // confirms the write with `EDITOR_COMPONENT_UPDATED`. A component is data and
  // data does not run itself, so without this the edit would mutate the
  // component and leave the LIVE instances untouched — the "constructed is not
  // wired" shape: the field changes, the script does not.
  //
  // `force` is correct here because the data just changed; the fingerprint only
  // guards the load path, where the same data arrives twice. This is the single
  // owner of attach/restore, so the inspector never calls the scripting system
  // directly (one writer, one re-attach, no double `onSpawn`).
  disposers.push(gameBus.on('EDITOR_COMPONENT_UPDATED', (payload) => {
    if (payload.componentName !== EDITOR_SCRIPT_COMPONENT) return;
    restoreEntity(payload.entityId, true);
  }));

  return {
    restoreEntity,
    restoreAll,
    releaseEntity,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      for (const dispose of disposers) dispose();
      disposers.length = 0;
      fingerprints.clear();
    },
  };
}
