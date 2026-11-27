// @vitest-environment happy-dom
//
// Core architectural contracts: the ICommandBus is executable over the M1
// CommandHistory (async execute, undo/redo, batch coalescing + cancel), and
// defineCommand stamps id/name/timestamp. Types are compile-checked by tsc.

import { describe, expect, it } from 'vitest';
import { createCommandBus, defineCommand, type ICommand } from '@engine/1-kernel/core/public-api';

interface Ctx { value: number }

const addCmd = (n: number): ICommand<Ctx> => defineCommand<Ctx>(`add ${n}`, {
  execute: (ctx) => { ctx.value += n; },
  undo: (ctx) => { ctx.value -= n; },
  redo: (ctx) => { ctx.value += n; },
  byteSize: () => 8,
});

describe('EditorContracts', () => {
  it('defineCommand stamps id, name and timestamp', () => {
    const cmd = addCmd(1);
    expect(cmd.name).toBe('add 1');
    expect(cmd.id).toMatch(/^cmd_\d+$/);
    expect(typeof cmd.timestamp).toBe('number');
  });

  it('bus executes, undoes and redoes', async () => {
    const ctx: Ctx = { value: 0 };
    const bus = createCommandBus(ctx);
    await bus.execute(addCmd(3));
    await bus.execute(addCmd(4));
    expect(ctx.value).toBe(7);
    expect(bus.getHistory().map((entry) => entry.name)).toEqual(['add 3', 'add 4']);

    expect(await bus.undo()).toBe(true);
    expect(ctx.value).toBe(3);
    expect(await bus.redo()).toBe(true);
    expect(ctx.value).toBe(7);
  });

  it('cancelBatch reverts everything the batch applied', async () => {
    const ctx: Ctx = { value: 0 };
    const bus = createCommandBus(ctx);
    await bus.execute(addCmd(10));

    bus.beginBatch('tune');
    await bus.execute(addCmd(5));
    await bus.execute(addCmd(5));
    expect(ctx.value).toBe(20);
    bus.cancelBatch();
    expect(ctx.value).toBe(10); // batch fully reverted, prior command kept
  });
});