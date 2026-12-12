// File: client/src/1-kernel/core/editor/CommandHistory.ts
//
// Milestone 1 — dual-stack history with a memory ceiling, branch-preserving
// tree, and coalescing. Layer-0: it knows only `IEditorCommand`, never what a
// command does. The 4-runtime editor and the headless test runner share it.
//
// Invariants:
//  - `execute` applies, then either coalesces into the tip (one undo step for a
//    whole drag) or pushes a new entry and invalidates the redo stack.
//  - Undoing then executing a DIFFERENT command forks: the abandoned redo path
//    is preserved as a recoverable branch, not silently dropped.
//  - Total retained `byteSize()` is bounded; the oldest entries are evicted
//    (LRU) when the budget or depth is exceeded — never the tip.

import type { CommandEntry, CoalescePolicy, HistoryBranch, IEditorCommand } from './EditorCommand';

export interface CommandHistoryOptions<TContext, TUndoData> {
  /** Retained-memory ceiling in bytes. Default 256 MiB. */
  maxBytes?: number;
  /** Maximum undo entries. Default 128. */
  maxDepth?: number;
  /** When two consecutive commands may merge (drag coalescing). */
  coalesce?: CoalescePolicy<TContext, TUndoData>;
  /** Time window (ms) for time-debounced coalescing; 0 disables the time gate. */
  coalesceWindowMs?: number;
}

const DEFAULT_MAX_BYTES = 256 * 1024 * 1024;
const DEFAULT_MAX_DEPTH = 128;

export class CommandHistory<TContext = unknown, TUndoData = unknown> {
  private undoStack: Array<CommandEntry<TContext, TUndoData>> = [];
  private redoStack: Array<CommandEntry<TContext, TUndoData>> = [];
  private readonly branches: HistoryBranch<TContext, TUndoData>[] = [{ id: 0, entries: [], parentId: null }];
  private nextBranchId = 1;
  private currentBranchId = 0;
  private memoryBytes = 0;
  private lastExecuteAt = 0;
  private coalescing = false;

  private readonly maxBytes: number;
  private readonly maxDepth: number;
  private readonly coalesce?: CoalescePolicy<TContext, TUndoData> | undefined;
  private readonly coalesceWindowMs: number;

  constructor(options: CommandHistoryOptions<TContext, TUndoData> = {}) {
    this.maxBytes = Math.max(1, options.maxBytes ?? DEFAULT_MAX_BYTES);
    this.maxDepth = Math.max(1, options.maxDepth ?? DEFAULT_MAX_DEPTH);
    this.coalesce = options.coalesce;
    this.coalesceWindowMs = Math.max(0, options.coalesceWindowMs ?? 0);
  }

  /** Force the next commands to coalesce until `endCoalesce()` (action-debounced). */
  beginCoalesce(): void { this.coalescing = true; }
  endCoalesce(): void { this.coalescing = false; }

  /**
   * Apply a command. Returns the resulting entry (the tip, whether new or
   * coalesced). Coalescing never pushes a second entry.
   */
  execute(context: TContext, command: IEditorCommand<TContext, TUndoData>): CommandEntry<TContext, TUndoData> {
    const data = command.execute(context);
    return this.pushCompleted(command, data);
  }

  /**
   * Push a command whose effect is ALREADY applied (async command buses await
   * `execute` first, then record). Same coalescing/fork/budget rules as
   * {@link execute}, minus the apply.
   */
  pushCompleted(command: IEditorCommand<TContext, TUndoData>, data: TUndoData, now = nowMs()): CommandEntry<TContext, TUndoData> {
    const tip = this.undoStack[this.undoStack.length - 1];

    if (tip && this.tryCoalesce(tip, command, now)) {
      // The command's effect is already applied; the tip keeps its ORIGINAL
      // undo data so one undo reverts the whole coalesced run.
      this.lastExecuteAt = now;
      return tip;
    }

    // A new command after an undo FORKS: preserve the abandoned redo path.
    if (this.redoStack.length > 0) this.forkBranch();

    const entry: CommandEntry<TContext, TUndoData> = { command, data };
    this.undoStack.push(entry);
    this.memoryBytes += safeByteSize(command);
    this.redoStack.length = 0;
    this.lastExecuteAt = now;
    this.enforceBudget();
    this.syncBranchEntries();
    return entry;
  }

  undo(context: TContext): boolean {
    const entry = this.undoStack.pop();
    if (!entry) return false;
    this.memoryBytes = Math.max(0, this.memoryBytes - safeByteSize(entry.command));
    entry.command.undo(context, entry.data);
    this.redoStack.push(entry);
    this.syncBranchEntries();
    return true;
  }

  redo(context: TContext): boolean {
    const entry = this.redoStack.pop();
    if (!entry) return false;
    entry.data = entry.command.redo(context);
    this.undoStack.push(entry);
    this.memoryBytes += safeByteSize(entry.command);
    this.enforceBudget();
    this.syncBranchEntries();
    return true;
  }

  canUndo(): boolean { return this.undoStack.length > 0; }
  canRedo(): boolean { return this.redoStack.length > 0; }

  getMemoryBytes(): number { return this.memoryBytes; }
  getUndoDepth(): number { return this.undoStack.length; }
  getRedoDepth(): number { return this.redoStack.length; }

  /** Labels of the undo entries, oldest first (for a history panel). */
  getHistoryLabels(): string[] { return this.undoStack.map((entry) => entry.command.label); }

  /** All branches, including abandoned forks. Branch 0 is the trunk. */
  getBranches(): HistoryBranch<TContext, TUndoData>[] {
    return this.branches.map((branch) => ({ ...branch, entries: [...branch.entries] }));
  }

  clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.memoryBytes = 0;
    this.coalescing = false;
    this.branches.length = 0;
    this.branches.push({ id: 0, entries: [], parentId: null });
    this.currentBranchId = 0;
    this.nextBranchId = 1;
  }

  private tryCoalesce(tip: CommandEntry<TContext, TUndoData>, command: IEditorCommand<TContext, TUndoData>, now: number): boolean {
    const forced = this.coalescing;
    const windowed = this.coalesceWindowMs > 0 && now - this.lastExecuteAt <= this.coalesceWindowMs;
    const allowed = forced || windowed || (this.coalesce?.shouldCoalesce(tip.command, command) ?? false);
    if (!allowed) return false;
    // `merge` is optional on the contract; a command without it never coalesces.
    return typeof tip.command.merge === 'function' ? tip.command.merge(command) : false;
  }

  private forkBranch(): void {
    // The redo stack holds undone entries with the most-recently-undone last;
    // redo order is its reverse. Preserve that order on the branch.
    const abandoned = [...this.redoStack].reverse();
    if (abandoned.length === 0) { this.redoStack.length = 0; return; }
    this.branches.push({
      id: this.nextBranchId++,
      entries: abandoned,
      parentId: this.currentBranchId,
    });
    this.redoStack.length = 0;
  }

  private enforceBudget(): void {
    while (this.undoStack.length > 1 && (this.memoryBytes > this.maxBytes || this.undoStack.length > this.maxDepth)) {
      const evicted = this.undoStack.shift();
      if (evicted) this.memoryBytes = Math.max(0, this.memoryBytes - safeByteSize(evicted.command));
    }
  }

  private syncBranchEntries(): void {
    const trunk = this.branches.find((branch) => branch.id === 0);
    if (trunk) trunk.entries = [...this.undoStack];
  }
}

function safeByteSize<TContext, TUndoData>(command: IEditorCommand<TContext, TUndoData>): number {
  const size = command.byteSize();
  return Number.isFinite(size) && size > 0 ? size : 0;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}