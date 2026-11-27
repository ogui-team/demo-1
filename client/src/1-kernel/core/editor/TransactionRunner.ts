// File: client/src/1-kernel/core/editor/TransactionRunner.ts
//
// Milestone 1 — headless transactional runner.
//
// Executes a chain of commands against a context WITHOUT any UI mount, so unit
// tests can drive a command chain (and its rollback) directly. On the first
// throw, every already-applied command is undone in reverse order and the error
// is rethrown — the context is left where it started.

import type { CommandEntry, IEditorCommand } from './EditorCommand';

export interface TransactionResult<TContext, TUndoData> {
  ok: boolean;
  /** Entries applied (and retained for undo), in order. */
  applied: Array<CommandEntry<TContext, TUndoData>>;
  /** Error message when `ok` is false. */
  error?: string;
}

/**
 * Run one command, capturing its undo data. Throws if the command throws.
 */
export function runCommand<TContext, TUndoData>(
  context: TContext,
  command: IEditorCommand<TContext, TUndoData>,
): CommandEntry<TContext, TUndoData> {
  const data = command.execute(context);
  return { command, data };
}

/**
 * Run a chain atomically: apply each in order; on any throw, undo the applied
 * ones in reverse and report the failure. Never leaves a half-applied chain.
 */
export function runTransaction<TContext, TUndoData>(
  context: TContext,
  commands: Array<IEditorCommand<TContext, TUndoData>>,
): TransactionResult<TContext, TUndoData> {
  const applied: Array<CommandEntry<TContext, TUndoData>> = [];
  for (const command of commands) {
    try {
      applied.push(runCommand(context, command));
    } catch (error) {
      rollback(context, applied);
      return { ok: false, applied, error: error instanceof Error ? error.message : String(error) };
    }
  }
  return { ok: true, applied };
}

/** Undo applied entries in reverse. Used by the runner and by tests. */
export function rollback<TContext, TUndoData>(
  context: TContext,
  applied: Array<CommandEntry<TContext, TUndoData>>,
): void {
  for (let i = applied.length - 1; i >= 0; i--) {
    const entry = applied[i];
    if (entry) entry.command.undo(context, entry.data);
  }
}