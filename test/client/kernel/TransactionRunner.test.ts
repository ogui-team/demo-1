// @vitest-environment happy-dom
//
// Milestone 1 — headless TransactionRunner: applies a command chain atomically
// and rolls back completely on the first failure, with no UI mount.

import { describe, expect, it } from 'vitest';
import { runTransaction, type IEditorCommand } from '@engine/1-kernel/core/public-api';

interface Ctx { value: number }

const add = (amount: number): IEditorCommand<Ctx, number> => ({
  label: `add ${amount}`,
  execute: (ctx) => { const before = ctx.value; ctx.value += amount; return before; },
  undo: (ctx, data) => { ctx.value = data; },
  redo: (ctx) => { const before = ctx.value; ctx.value += amount; return before; },
  merge: () => false,
  byteSize: () => 8,
});

const boom: IEditorCommand<Ctx, number> = {
  label: 'boom',
  execute: () => { throw new Error('kaboom'); },
  undo: () => {},
  redo: () => 0,
  merge: () => false,
  byteSize: () => 8,
};

describe('TransactionRunner', () => {
  it('applies a successful chain in order', () => {
    const ctx: Ctx = { value: 0 };
    const result = runTransaction(ctx, [add(1), add(2), add(3)]);
    expect(result.ok).toBe(true);
    expect(ctx.value).toBe(6);
    expect(result.applied.length).toBe(3);
  });

  it('rolls back every applied command when one throws', () => {
    const ctx: Ctx = { value: 0 };
    const result = runTransaction(ctx, [add(5), boom, add(10)]);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('kaboom');
    expect(ctx.value).toBe(0); // fully reverted
  });
});