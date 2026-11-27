// File: client/src/1-kernel/core/editor/EditorCommand.ts
//
// Milestone 1 — Transaction Kernel.
//
// The single contract every editor mutation implements. A command is a value:
// it knows how to apply itself, how to revert (given the undo data its apply
// produced), how to re-apply, whether it can absorb a following command (drag
// coalescing), and how many bytes it costs the history budget.
//
// Generic over TContext (the services a command needs — entity manager, scene
// graph, …) and TUndoData (the value `execute`/`redo` capture for `undo`). The
// kernel never inspects either; that is what keeps this layer-0 and lets the
// 4-runtime editor commands and the headless test runner share one history.

export interface IEditorCommand<TContext = unknown, TUndoData = unknown> {
  /** Human-readable label, shown in the undo menu / history panel. */
  readonly label: string;
  /** Apply the change and return the data `undo` needs to revert it. */
  execute(context: TContext): TUndoData;
  /** Revert a previously-executed command using its captured undo data. */
  undo(context: TContext, data: TUndoData): void;
  /** Re-apply after an undo; returns fresh undo data (state may have moved). */
  redo(context: TContext): TUndoData;
  /**
   * Try to absorb `next` (a following command) into this one. Return true when
   * merged — the history then keeps ONE entry instead of two. Used for drag
   * coalescing: a continuous transform drag produces a single discrete delta.
   */
  merge(next: IEditorCommand<TContext, TUndoData>): boolean;
  /** Approximate retained-memory cost of this command, in bytes. */
  byteSize(): number;
}

/** A command paired with the undo data its last apply produced. */
export interface CommandEntry<TContext = unknown, TUndoData = unknown> {
  command: IEditorCommand<TContext, TUndoData>;
  data: TUndoData;
}

/** A node in the branch-preserving history tree. */
export interface HistoryBranch<TContext = unknown, TUndoData = unknown> {
  id: number;
  /** Entries from the fork point to the tip, oldest first. */
  entries: Array<CommandEntry<TContext, TUndoData>>;
  /** Parent branch id, or null for the root (trunk). */
  parentId: number | null;
}

/** Coalescing policy: when two consecutive commands may be merged. */
export interface CoalescePolicy<TContext = unknown, TUndoData = unknown> {
  /** Return true if `next` should be offered to the current tip's `merge`. */
  shouldCoalesce(current: IEditorCommand<TContext, TUndoData>, next: IEditorCommand<TContext, TUndoData>): boolean;
}

/**
 * Adapt a minimal `{ label, undo, redo }` action (the shape the existing
 * `UndoRedoSystem` and 4-runtime commands use) into an `IEditorCommand`. Used
 * as the migration bridge so legacy commands flow through the new kernel
 * unchanged: `execute` = `redo`, no merge, approximate byte size.
 */
export function adaptLegacyAction<TContext = unknown>(
  action: { label: string; undo(): void; redo(): void },
  byteSize = 64,
): IEditorCommand<TContext, void> {
  return {
    label: action.label,
    execute: () => { action.redo(); },
    undo: (_context, _data) => { action.undo(); },
    redo: () => { action.redo(); },
    merge: () => false,
    byteSize: () => byteSize,
  };
}