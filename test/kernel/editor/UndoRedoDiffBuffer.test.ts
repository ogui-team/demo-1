import { describe, expect, it, vi } from 'vitest';
import {
  UndoRedoDiffBuffer,
  type TransformDiff,
  type SpawnDiff,
  type DeleteDiff,
  type DiffBufferHandlers,
} from '../../../client/src/1-kernel/editor/UndoRedoDiffBuffer';
import type { EditorEntityTransformSnapshot } from '../../../client/src/1-kernel/core/types';

const makeTransform = (x = 0, y = 0, z = 0): EditorEntityTransformSnapshot => ({
  position: { x, y, z },
  rotation: { x: 0, y: 0, z: 0 },
  scale: { x: 1, y: 1, z: 1 },
});

function makeHandlers(): {
  handlers: DiffBufferHandlers;
  applied: string[];
  inverted: string[];
} {
  const applied: string[] = [];
  const inverted: string[] = [];
  const handlers: DiffBufferHandlers = {
    applyTransform: (d) => applied.push(`apply-transform:${d.entityId}`),
    invertTransform: (d) => inverted.push(`invert-transform:${d.entityId}`),
    applySpawn: (d) => applied.push(`apply-spawn:${d.entityId}`),
    invertSpawn: (d) => inverted.push(`invert-spawn:${d.entityId}`),
    applyDelete: (d) => applied.push(`apply-delete:${d.entityId}`),
    invertDelete: (d) => inverted.push(`invert-delete:${d.entityId}`),
  };
  return { handlers, applied, inverted };
}

function transformDiff(entityId: string, prev: number, curr: number): TransformDiff {
  return {
    kind: 'transform',
    entityId,
    previous: makeTransform(prev, 0, 0),
    current: makeTransform(curr, 0, 0),
    timestamp: 1,
  };
}

function spawnDiff(entityId: string, type = 'tree'): SpawnDiff {
  return {
    kind: 'spawn',
    entityId,
    entityType: type,
    transform: makeTransform(0, 0, 0),
    timestamp: 1,
  };
}

function deleteDiff(entityId: string, type = 'tree', prev = 5): DeleteDiff {
  return {
    kind: 'delete',
    entityId,
    entityType: type,
    transform: makeTransform(prev, 0, 0),
    timestamp: 1,
  };
}

describe('UndoRedoDiffBuffer', () => {
  it('starts empty: nothing to undo or redo', () => {
    const buf = new UndoRedoDiffBuffer(10);
    expect(buf.canUndo()).toBe(false);
    expect(buf.canRedo()).toBe(false);
    expect(buf.undoDepth).toBe(0);
    expect(buf.redoDepth).toBe(0);
    expect(buf.sizeValue).toBe(0);
  });

  it('applies on push, undo inverts, redo re-applies', () => {
    const { handlers, applied, inverted } = makeHandlers();
    const buf = new UndoRedoDiffBuffer(10, handlers);

    buf.push(transformDiff('e1', 0, 5));
    expect(applied).toEqual(['apply-transform:e1']);
    expect(buf.canUndo()).toBe(true);
    expect(buf.canRedo()).toBe(false);
    expect(buf.undoDepth).toBe(1);

    const undone = buf.undo();
    expect(undone?.kind).toBe('transform');
    expect(undone?.entityId).toBe('e1');
    expect(inverted).toEqual(['invert-transform:e1']);
    expect(buf.canUndo()).toBe(false);
    expect(buf.canRedo()).toBe(true);
    expect(buf.redoDepth).toBe(1);

    const redone = buf.redo();
    expect(redone?.entityId).toBe('e1');
    expect(applied).toEqual(['apply-transform:e1', 'apply-transform:e1']);
    expect(buf.canUndo()).toBe(true);
    expect(buf.canRedo()).toBe(false);
  });

  it('undo returns null when nothing to undo', () => {
    const buf = new UndoRedoDiffBuffer(10);
    expect(buf.undo()).toBeNull();
    expect(buf.redo()).toBeNull();
  });

  it('pushing after undo discards the redo future', () => {
    const { handlers, applied } = makeHandlers();
    const buf = new UndoRedoDiffBuffer(10, handlers);

    buf.push(transformDiff('e1', 0, 5));
    buf.push(transformDiff('e2', 0, 3));
    buf.undo(); // undo e2
    expect(buf.canRedo()).toBe(true);

    // New push discards the redo future (e2).
    buf.push(transformDiff('e3', 0, 7));
    expect(buf.canRedo()).toBe(false);
    expect(buf.undoDepth).toBe(2); // e1 applied, e3 applied
    expect(applied.filter((a) => a.endsWith(':e2'))).toHaveLength(1); // e2 not re-applied
  });

  it('supports spawn and delete diffs', () => {
    const { handlers, applied, inverted } = makeHandlers();
    const buf = new UndoRedoDiffBuffer(10, handlers);

    buf.push(spawnDiff('mob1', 'enemy'));
    buf.push(deleteDiff('mob1', 'enemy', 2));

    expect(applied).toEqual(['apply-spawn:mob1', 'apply-delete:mob1']);

    buf.undo(); // invert delete -> re-add mob1
    buf.undo(); // invert spawn -> remove mob1
    expect(inverted).toEqual(['invert-delete:mob1', 'invert-spawn:mob1']);
    expect(buf.canUndo()).toBe(false);
    expect(buf.canRedo()).toBe(true);
  });

  it('ring buffer overwrites the oldest when full', () => {
    const { handlers } = makeHandlers();
    const buf = new UndoRedoDiffBuffer(3, handlers);
    buf.push(transformDiff('a', 0, 1));
    buf.push(transformDiff('b', 0, 2));
    buf.push(transformDiff('c', 0, 3)); // full: a, b, c
    expect(buf.sizeValue).toBe(3);
    expect(buf.canUndo()).toBe(true);
    expect(buf.undoDepth).toBe(3);

    buf.push(transformDiff('d', 0, 4)); // overwrites oldest (a)
    expect(buf.sizeValue).toBe(3);
    expect(buf.undoDepth).toBe(3);
    // Undo d, then c, then b — a is gone.
    expect(buf.undo()?.entityId).toBe('d');
    expect(buf.undo()?.entityId).toBe('c');
    expect(buf.undo()?.entityId).toBe('b');
    expect(buf.canUndo()).toBe(false);
  });

  it('snapshot reports depths and labels', () => {
    const { handlers } = makeHandlers();
    const buf = new UndoRedoDiffBuffer(10, handlers);
    buf.push(transformDiff('e1', 0, 5));
    buf.push(transformDiff('e2', 0, 3));
    const snap = buf.snapshot();
    expect(snap.capacity).toBe(10);
    expect(snap.size).toBe(2);
    expect(snap.undoDepth).toBe(2);
    expect(snap.redoDepth).toBe(0);
    expect(snap.nextUndoLabel).toBe('transform:e2');
    expect(snap.nextRedoLabel).toBe(null);

    buf.undo();
    const snap2 = buf.snapshot();
    expect(snap2.undoDepth).toBe(1);
    expect(snap2.redoDepth).toBe(1);
    expect(snap2.nextRedoLabel).toBe('transform:e2');
  });

  it('clear resets everything', () => {
    const { handlers } = makeHandlers();
    const buf = new UndoRedoDiffBuffer(10, handlers);
    buf.push(transformDiff('e1', 0, 5));
    buf.clear();
    expect(buf.sizeValue).toBe(0);
    expect(buf.undoDepth).toBe(0);
    expect(buf.redoDepth).toBe(0);
    expect(buf.canUndo()).toBe(false);
    expect(buf.canRedo()).toBe(false);
  });

  it('rejects invalid capacity', () => {
    expect(() => new UndoRedoDiffBuffer(0)).toThrow();
    expect(() => new UndoRedoDiffBuffer(-5)).toThrow();
    // capacity 1 is valid
    expect(() => new UndoRedoDiffBuffer(1)).not.toThrow();
  });

  it('throws when no handlers registered for apply/invert', () => {
    const buf = new UndoRedoDiffBuffer(10);
    expect(() => buf.push(transformDiff('e1', 0, 5))).toThrow(/no handlers/);
  });
});
