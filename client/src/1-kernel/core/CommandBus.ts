import { gameBus } from './EventBus';
import type { SystemContext } from './SystemContract';
import { UndoRedoSystem } from './UndoRedoSystem';
import type { Command, CommandContext } from '@shared/contracts';

export type CommandBusListener = (cmd: Command) => void;

export class CommandBus {
  private undoRedo: UndoRedoSystem;
  private systemContext: SystemContext | null = null;
  private executedListeners = new Set<CommandBusListener>();
  private undoneListeners = new Set<CommandBusListener>();
  private transientMode = false;

  constructor(undoRedo?: UndoRedoSystem) {
    this.undoRedo = undoRedo ?? new UndoRedoSystem();
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    this.undoRedo.init(ctx);
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  getUndoRedo(): UndoRedoSystem {
    return this.undoRedo;
  }

  private makeContext(): CommandContext {
    return { systemContext: this.systemContext } as CommandContext;
  }

  execute(cmd: Command): void {
    const ctx = this.makeContext();
    cmd.execute(ctx);
    this.undoRedo.execute({
      label: cmd.label ?? 'command',
      undo: () => cmd.undo(ctx),
      redo: () => cmd.execute(ctx),
    });
    this.notifyExecuted(cmd);
    gameBus.emit('stateMutation', { source: 'commandBus', path: 'command.execute', changedCount: 1 });
  }

  executeTransient(cmd: Command): void {
    const ctx = this.makeContext();
    cmd.execute(ctx);
    // No undo push, no network serialize.
  }

  commit(cmd: Command): void {
    const ctx = this.makeContext();
    cmd.execute(ctx);
    this.undoRedo.pushCompletedAction({
      label: cmd.label ?? 'command',
      undo: () => cmd.undo(ctx),
      redo: () => cmd.execute(ctx),
    });
    this.notifyExecuted(cmd);
    gameBus.emit('stateMutation', { source: 'commandBus', path: 'command.commit', changedCount: 1 });
  }

  undo(): boolean {
    const before = this.undoRedo.snapshot().nextUndoLabel;
    const ok = this.undoRedo.undo();
    if (ok) {
      // Notify undone listeners with a best-effort cmd; listeners re-sync from manager.
      for (const l of this.undoneListeners) {
        try { l({ execute() {}, undo() {} } as Command); } catch { /* ignore */ }
      }
    }
    return ok;
  }

  redo(): boolean {
    return this.undoRedo.redo();
  }

  onExecuted(listener: CommandBusListener): () => void {
    this.executedListeners.add(listener);
    return () => this.executedListeners.delete(listener);
  }

  onUndone(listener: CommandBusListener): () => void {
    this.undoneListeners.add(listener);
    return () => this.undoneListeners.delete(listener);
  }

  private notifyExecuted(cmd: Command): void {
    for (const l of this.executedListeners) {
      try { l(cmd); } catch { /* ignore */ }
    }
  }

  snapshot() {
    return this.undoRedo.snapshot();
  }

  clear(): void {
    this.undoRedo.clear();
  }

  dispose(): void {
    this.executedListeners.clear();
    this.undoneListeners.clear();
    this.undoRedo.dispose();
  }
}
