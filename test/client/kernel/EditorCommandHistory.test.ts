// @vitest-environment happy-dom
//
// Milestone 1 — CommandHistory: dual-stack undo/redo, drag coalescing, byte
// budget eviction, and branch-preserving fork recovery. Pure kernel: a numeric
// context and a command that adds to it, no UI.

import { describe, expect, it } from 'vitest';
import { CommandHistory, type IEditorCommand } from '@engine/1-kernel/core/public-api';

interface Ctx { value: number }

class AddCommand implements IEditorCommand<Ctx, number> {
  private amount: number;
  constructor(public label: string, amount: number, private readonly mergeable = false) {
    this.amount = amount;
  }
  execute(ctx: Ctx): number { const before = ctx.value; ctx.value += this.amount; return before; }
  undo(ctx: Ctx, data: number): void { ctx.value = data; }
  redo(ctx: Ctx): number { return this.execute(ctx); }
  merge(next: IEditorCommand<Ctx, number>): boolean {
    if (!this.mergeable) return false;
    const other = next as AddCommand;
    if (!other.mergeable) return false;
    this.amount += other.amount;
    return true;
  }
  byteSize(): number { return 16; }
}

describe('CommandHistory', () => {
  it('executes, undoes and redoes in order', () => {
    const ctx: Ctx = { value: 0 };
    const history = new CommandHistory<Ctx, number>();
    history.execute(ctx, new AddCommand('a', 1));
    history.execute(ctx, new AddCommand('b', 2));
    history.execute(ctx, new AddCommand('c', 3));
    expect(ctx.value).toBe(6);
    expect(history.canUndo()).toBe(true);

    expect(history.undo(ctx)).toBe(true);
    expect(ctx.value).toBe(3);
    expect(history.redo(ctx)).toBe(true);
    expect(ctx.value).toBe(6);
  });

  it('coalesces a drag into a single undo step', () => {
    const ctx: Ctx = { value: 0 };
    const history = new CommandHistory<Ctx, number>({ coalesce: { shouldCoalesce: () => true } });
    history.execute(ctx, new AddCommand('drag', 1, true));
    history.execute(ctx, new AddCommand('drag', 2, true));
    history.execute(ctx, new AddCommand('drag', 3, true));

    expect(ctx.value).toBe(6);
    expect(history.getUndoDepth()).toBe(1); // one entry for the whole drag
    expect(history.undo(ctx)).toBe(true);
    expect(ctx.value).toBe(0); // reverts the entire run
  });

  it('evicts oldest entries past the byte budget but never the tip', () => {
    const ctx: Ctx = { value: 0 };
    const history = new CommandHistory<Ctx, number>({ maxBytes: 48, maxDepth: 128 });
    for (let i = 0; i < 10; i++) history.execute(ctx, new AddCommand(`c${i}`, 1));
    // 10 × 16B = 160B requested, budget 48B → oldest evicted, tip kept.
    expect(history.getMemoryBytes()).toBeLessThanOrEqual(48);
    expect(history.getUndoDepth()).toBeLessThan(10);
    expect(history.getUndoDepth()).toBeGreaterThanOrEqual(1);
  });

  it('preserves the abandoned redo path as a recoverable branch on fork', () => {
    const ctx: Ctx = { value: 0 };
    const history = new CommandHistory<Ctx, number>();
    history.execute(ctx, new AddCommand('a', 1));
    history.execute(ctx, new AddCommand('b', 2));
    history.undo(ctx); // abandon 'b'
    history.execute(ctx, new AddCommand('c', 4)); // fork

    const branches = history.getBranches();
    expect(branches.length).toBe(2); // trunk + abandoned branch
    expect(branches[0]?.id).toBe(0);
    const abandoned = branches.find((branch) => branch.id !== 0);
    expect(abandoned?.entries.map((entry) => entry.command.label)).toEqual(['b']);
  });
});