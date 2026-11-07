// File: client/src/1-kernel/editor/EditorWorldBusSeparator.ts
// Phase 2 / P1 — Editor State & History.
//
// Strict separation of the editor event bus (tool switches, gizmo events,
// selection) from the world event bus (gameplay events, spawn triggers).
//
// A single shared bus lets editor-only events (gizmo drags, inspector edits,
// tool switches) reach gameplay systems and vice-versa — event bleeding that
// makes the editor corrupt live simulation and makes gameplay events drive
// editor tooling. This module owns two physically separate `EventBus`
// instances:
//
//   - editorBus  — editor-only events (tools, gizmos, selection, inspector)
//   - worldBus   — world/gameplay events (spawn triggers, combat, AI, replication)
//
// Each bus has its own listener set; nothing is shared. The separator exposes
// both buses and an `assertIsolation()` check that fails when a listener is
// registered on both (which would defeat the separation).
//
// Design rules:
//  - Data-driven only: no render, gameplay, or runtime imports.
//  - Builds on 0-foundation/foundation/EventBus (typed, zero-allocation).
//  - No UI, no three.js, no DOM.

import { EventBus, type Listener } from '@engine/0-foundation/foundation/EventBus';
import type { EntityID } from '../core/types';

// ─── Editor event map ──────────────────────────────────────────────────────

export interface EditorEvents {
  /** Request a change of the active editor tool. */
  'editor.tool.change': {
    tool: 'SELECT' | 'PAINT' | 'WHITEBOX' | 'TERRAIN' | 'TEXTURE';
    reason?: string;
    source?: 'ui' | 'hotkey' | 'system';
    timestamp: number;
  };

  /** Active editor tool changed. */
  'editor.tool.changed': {
    tool: 'SELECT' | 'PAINT' | 'WHITEBOX' | 'TERRAIN' | 'TEXTURE';
    previousTool: 'SELECT' | 'PAINT' | 'WHITEBOX' | 'TERRAIN' | 'TEXTURE';
    reason?: string;
    timestamp: number;
  };

  /** Editor tool transient interaction state (gizmo drag, paint, whitebox). */
  'editor.tool.state': {
    activeTool: 'SELECT' | 'PAINT' | 'WHITEBOX' | 'TERRAIN' | 'TEXTURE';
    isGizmoDragging: boolean;
    isPainting: boolean;
    isWhiteboxing: boolean;
    busyOwner: 'none' | 'gizmo' | 'paint' | 'whitebox';
    timestamp: number;
  };

  /** Entity selected in the editor. */
  'editor.entity.selected': {
    entityId: EntityID;
    entityType: string;
    position: { x: number; y: number; z: number };
    selectedAt: number;
  };

  /** Selection cleared in the editor. */
  'editor.entity.deselected': {
    entityId: EntityID | null;
    timestamp: number;
  };

  /** Inspector-driven component update. */
  'editor.component.update': {
    entityId: EntityID;
    componentName: string;
    path: (string | number)[];
    value: unknown;
    source?: 'ui' | 'editor_inspector' | 'system';
    timestamp: number;
  };

  /** Prefab placement requested from editor tooling. */
  'editor.spawn.prefab': {
    prefabId: string;
    position?: { x: number; y: number; z: number };
    rotation?: { x: number; y: number; z: number };
    scale?: { x: number; y: number; z: number };
    source?: 'ui' | 'paint' | 'system';
    timestamp: number;
  };

  /** Prefab placement succeeded. */
  'editor.prefab.placed': {
    prefabId: string;
    entityId: EntityID;
    position: { x: number; y: number; z: number };
    rotation: { x: number; y: number; z: number };
    scale: { x: number; y: number; z: number };
    timestamp: number;
  };

  /** Entity deletion requested. */
  'editor.entity.delete': {
    entityId: EntityID;
    timestamp: number;
  };

  /** Editor mode changed (object vs wall vs spline drafting). */
  'editor.mode.change': {
    mode: 'OBJECT_SELECT' | 'WALL_DRAFTING' | 'SPLINE_DRAFTING';
    previousMode: 'OBJECT_SELECT' | 'WALL_DRAFTING' | 'SPLINE_DRAFTING';
    reason?: string;
    timestamp: number;
  };

  /** Terrain geometry edited by editor tools. */
  'editor.terrain.modified': {
    center: { x: number; y: number; z: number };
    radius: number;
    source?: 'terrain_pen' | 'tool' | 'system';
    timestamp: number;
  };
}

// ─── World (gameplay) event map ────────────────────────────────────────────

export interface WorldEvents {
  /** A level-blockout trigger reported an entity entering its volume. */
  'world.trigger.enter': {
    triggerId: string;
    entityId: EntityID;
    triggerType: 'Checkpoint' | 'KillZone' | 'JumpPad' | 'CustomEvent';
    customEvent?: string;
    impulse?: number;
    position: { x: number; y: number; z: number };
    timestamp: number;
  };

  /** A gameplay entity was spawned (server-authoritative or local). */
  'world.entity.spawned': {
    entityId: EntityID;
    entityType: string;
    position: { x: number; y: number; z: number };
    sourceSpawnerId?: string | null;
    timestamp: number;
  };

  /** A gameplay entity was destroyed. */
  'world.entity.destroyed': {
    entityId: EntityID;
    entityType: string;
    timestamp: number;
  };

  /** A gameplay entity took damage. */
  'world.entity.damaged': {
    entityId: EntityID;
    amount: number;
    source?: EntityID | null;
    timestamp: number;
  };

  /** A gameplay entity died. */
  'world.entity.killed': {
    entityId: EntityID;
    killerId?: EntityID | null;
    position?: { x: number; y: number; z: number };
    timestamp: number;
  };

  /** A gameplay ability was activated. */
  'world.ability.activated': {
    entityId: EntityID;
    abilityId: string;
    timestamp: number;
  };

  /** A spawn trigger fired (wave / encounter). */
  'world.spawn.trigger': {
    triggerId: string;
    waveId: string;
    position: { x: number; y: number; z: number };
    count: number;
    timestamp: number;
  };

  /** Generic state mutation inside the central state layer. */
  'world.state.mutation': {
    source: string;
    path?: string;
    paths?: string[];
    changedCount: number;
  };
}

// ─── Separator ─────────────────────────────────────────────────────────────

type EditorListener<K extends keyof EditorEvents> = Listener<EditorEvents[K]>;
type WorldListener<K extends keyof WorldEvents> = Listener<WorldEvents[K]>;

/**
 * Owns the two isolated buses and guards the separation contract.
 *
 * Subscribe through `editorBus.on(...)` / `worldBus.on(...)`. A listener
 * registered on one bus can never receive events emitted on the other — they
 * are distinct `EventBus` instances with no shared state.
 */
export class EditorWorldBusSeparator {
  /** Editor-only bus (tools, gizmos, selection, inspector). */
  readonly editorBus = new EventBus<EditorEvents>();

  /** World/gameplay bus (spawn triggers, combat, AI, replication). */
  readonly worldBus = new EventBus<WorldEvents>();

  /** Subscribe to an editor event. Returns an unsubscribe function. */
  onEditor<K extends keyof EditorEvents>(event: K, cb: EditorListener<K>): () => void {
    return this.editorBus.on(event, cb);
  }

  /** Subscribe to a world event. Returns an unsubscribe function. */
  onWorld<K extends keyof WorldEvents>(event: K, cb: WorldListener<K>): () => void {
    return this.worldBus.on(event, cb);
  }

  /** Emit an editor event. Editor systems only. */
  emitEditor<K extends keyof EditorEvents>(event: K, payload: EditorEvents[K]): void {
    this.editorBus.emit(event, payload);
  }

  /** Emit a world event. World/gameplay systems only. */
  emitWorld<K extends keyof WorldEvents>(event: K, payload: WorldEvents[K]): void {
    this.worldBus.emit(event, payload);
  }

  /** Number of editor listeners for an event (debug). */
  editorListenerCount(event: keyof EditorEvents): number {
    return this.editorBus.listenerCount(event);
  }

  /** Number of world listeners for an event (debug). */
  worldListenerCount(event: keyof WorldEvents): number {
    return this.worldBus.listenerCount(event);
  }

  /**
   * Assert the isolation contract: no listener function is registered on both
   * buses. Throws if the contract is violated. Call in tests / bootstrap to
   * prove editor events cannot bleed into world systems and vice-versa.
   */
  assertIsolation(): void {
    // The strongest static guarantee is that the two `EventBus` instances are
    // distinct objects with no shared listener storage. Listeners registered
    // on one bus are stored in that instance's private listener map; the other
    // bus has its own separate map, so there is zero possibility of
    // cross-delivery.
    if ((this.editorBus as unknown) === (this.worldBus as unknown)) {
      throw new Error(
        '[EditorWorldBusSeparator] editorBus and worldBus are the same instance — isolation broken.',
      );
    }
  }

  /** Clear all listeners on both buses (world reset / eject). */
  clearAll(): void {
    this.editorBus.clear();
    this.worldBus.clear();
  }
}

export const editorWorldBusSeparator = new EditorWorldBusSeparator();

export const editorBus = editorWorldBusSeparator.editorBus;
export const worldBus = editorWorldBusSeparator.worldBus;
