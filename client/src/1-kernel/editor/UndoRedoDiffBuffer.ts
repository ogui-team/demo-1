// File: client/src/1-kernel/editor/UndoRedoDiffBuffer.ts
// Phase 2 / P1 — Editor State & History.
//
// A fixed-capacity diff ring buffer for editor undo/redo. Instead of storing
// full world snapshots, each slot holds a minimal inverse-capable diff:
//
//   - transform   — entity moved/rotated/scaled (stores previous + current)
//   - spawn       — entity created (stores entity id + type + transform)
//   - delete      — entity removed (stores entity id + type + previous transform)
//
// Undo applies the inverse of a diff; redo reapplies it. A ring buffer keeps
// memory bounded (default 50 steps) and allocation-free after the initial slot
// array is allocated: pushes overwrite the oldest slot when full, and no
// per-frame array copies are made.
//
// Design rules:
//  - Data-driven only: no render, gameplay, or runtime imports.
//  - All entry data is plain objects; no three.js, no DOM.
//  - The caller supplies apply/inverse callbacks, so the buffer never owns the
//    entity system — it only records and replays diffs.

import type { EditorEntityTransformSnapshot } from '../core/types';

export type DiffKind = 'transform' | 'spawn' | 'delete';

export interface TransformDiff {
  readonly kind: 'transform';
  readonly entityId: string;
  readonly previous: EditorEntityTransformSnapshot;
  readonly current: EditorEntityTransformSnapshot;
  readonly timestamp: number;
}

export interface SpawnDiff {
  readonly kind: 'spawn';
  readonly entityId: string;
  readonly entityType: string;
  readonly transform: EditorEntityTransformSnapshot;
  readonly timestamp: number;
}

export interface DeleteDiff {
  readonly kind: 'delete';
  readonly entityId: string;
  readonly entityType: string;
  readonly transform: EditorEntityTransformSnapshot;
  readonly timestamp: number;
}

export type DiffEntry = TransformDiff | SpawnDiff | DeleteDiff;

export interface UndoRedoDiffBufferSnapshot {
  readonly capacity: number;
  readonly size: number;        // total entries in buffer
  readonly undoDepth: number;   // entries that can be undone (cursor)
  readonly redoDepth: number;   // entries that can be redone (size - cursor)
  readonly nextUndoLabel: string | null;
  readonly nextRedoLabel: string | null;
}

/** How the buffer should apply or invert a diff — owned by the caller. */
export interface DiffBufferHandlers {
  applyTransform(diff: TransformDiff): void;
  invertTransform(diff: TransformDiff): void;
  applySpawn(diff: SpawnDiff): void;
  invertSpawn(diff: SpawnDiff): void;
  applyDelete(diff: DeleteDiff): void;
  invertDelete(diff: DeleteDiff): void;
}

const DEFAULT_CAPACITY = 50;

function cloneTransform(t: EditorEntityTransformSnapshot): EditorEntityTransformSnapshot {
  return {
    position: { x: t.position.x, y: t.position.y, z: t.position.z },
    rotation: { x: t.rotation.x, y: t.rotation.y, z: t.rotation.z },
    scale: { x: t.scale.x, y: t.scale.y, z: t.scale.z },
  };
}

function diffLabel(kind: DiffKind, entityId: string): string {
  return `${kind}:${entityId}`;
}

/**
 * Logical sequence stored in a circular buffer.
 *
 *   logicalStart — buffer index of logical entry 0
 *   size         — number of valid logical entries
 *   cursor       — number of entries applied from the start (0..size)
 *
 *   cursor == 0   → nothing applied (everything undone)
 *   cursor == size → everything applied (nothing left to redo)
 *
 *   Entry at logical index i lives at buffer[(logicalStart + i) % capacity].
 */
export class UndoRedoDiffBuffer {
  private readonly capacity: number;
  private readonly buffer: (DiffEntry | null)[];
  private logicalStart = 0;
  private size = 0;
  private cursor = 0;

  constructor(capacity: number = DEFAULT_CAPACITY, handlers?: DiffBufferHandlers) {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 1000) {
      throw new RangeError(`UndoRedoDiffBuffer capacity must be in 1..1000`);
    }
    this.capacity = capacity;
    // Pre-allocate the slot array once — pushes never resize it.
    this.buffer = new Array(capacity).fill(null);
    this._handlers = handlers;
  }

  private readonly _handlers: DiffBufferHandlers | undefined;

  /** Total entries currently in the buffer. */
  get sizeValue(): number {
    return this.size;
  }

  /** Entries that can be undone. */
  get undoDepth(): number {
    return this.cursor;
  }

  /** Entries that can be redone. */
  get redoDepth(): number {
    return this.size - this.cursor;
  }

  /** Can an undo be performed right now? */
  canUndo(): boolean {
    return this.cursor > 0;
  }

  /** Can a redo be performed right now? */
  canRedo(): boolean {
    return this.cursor < this.size;
  }

  /** The logical index of the entry that would be undone next. */
  private indexOf(i: number): number {
    return (this.logicalStart + i) % this.capacity;
  }

  /** Push a new diff, becoming the new present. Discards any redo future. */
  push(entry: DiffEntry): void {
    // Discard the redo future: truncate the logical sequence at cursor.
    if (this.cursor < this.size) {
      this.size = this.cursor;
    }

    const writeIdx = this.indexOf(this.size); // logicalEnd slot
    // Clone transforms so the buffer owns its data and caller mutation
    // cannot corrupt a stored diff.
    const cloned: DiffEntry =
      entry.kind === 'transform'
        ? {
            ...entry,
            previous: cloneTransform(entry.previous),
            current: cloneTransform(entry.current),
          }
        : entry;
    this.buffer[writeIdx] = cloned;

    if (this.size === this.capacity) {
      // Buffer full: overwriting the oldest entry, advance the window start.
      this.logicalStart = (this.logicalStart + 1) % this.capacity;
    } else {
      this.size += 1;
    }
    this.cursor = this.size; // the new entry is now the present

    // Applying the diff makes it the live state (matches execute() semantics:
    // an action is applied when it is pushed, then undone/redone via the
    // inverse/apply pair).
    this.apply(cloned);
  }

  /** Undo one step: apply the inverse of the entry just before the cursor. */
  undo(): DiffEntry | null {
    if (this.cursor === 0) return null;
    this.cursor -= 1;
    const entry = this.buffer[this.indexOf(this.cursor)]!;
    this.invert(entry);
    return entry;
  }

  /** Redo one step: apply the entry at the cursor. */
  redo(): DiffEntry | null {
    if (this.cursor >= this.size) return null;
    const entry = this.buffer[this.indexOf(this.cursor)]!;
    this.apply(entry);
    this.cursor += 1;
    return entry;
  }

  /** Clear the buffer (new world / new seed / eject). */
  clear(): void {
    for (let i = 0; i < this.capacity; i += 1) {
      this.buffer[i] = null;
    }
    this.logicalStart = 0;
    this.size = 0;
    this.cursor = 0;
  }

  /** Read-only snapshot for UI / debug. */
  snapshot(): UndoRedoDiffBufferSnapshot {
    const undoEntry = this.canUndo() ? this.buffer[this.indexOf(this.cursor - 1)] : null;
    const redoEntry = this.canRedo() ? this.buffer[this.indexOf(this.cursor)] : null;
    return {
      capacity: this.capacity,
      size: this.size,
      undoDepth: this.cursor,
      redoDepth: this.size - this.cursor,
      nextUndoLabel: undoEntry ? diffLabel(undoEntry.kind, undoEntry.entityId) : null,
      nextRedoLabel: redoEntry ? diffLabel(redoEntry.kind, redoEntry.entityId) : null,
    };
  }

  // ─── apply / invert ───────────────────────────────────────────────

  private apply(entry: DiffEntry): void {
    const h = this._handlers;
    if (!h) throw new Error('UndoRedoDiffBuffer: no handlers registered.');
    switch (entry.kind) {
      case 'transform': h.applyTransform(entry); break;
      case 'spawn': h.applySpawn(entry); break;
      case 'delete': h.applyDelete(entry); break;
    }
  }

  private invert(entry: DiffEntry): void {
    const h = this._handlers;
    if (!h) throw new Error('UndoRedoDiffBuffer: no handlers registered.');
    switch (entry.kind) {
      case 'transform': h.invertTransform(entry); break;
      case 'spawn': h.invertSpawn(entry); break;
      case 'delete': h.invertDelete(entry); break;
    }
  }
}

export const defaultUndoRedoDiffBuffer = new UndoRedoDiffBuffer(DEFAULT_CAPACITY);
