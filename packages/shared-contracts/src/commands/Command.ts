export interface CommandId {
  readonly value: string;
}

export interface CommandContext {
  readonly editor?: boolean;
  readonly network?: boolean;
  readonly undoRedo?: unknown;
  readonly [key: string]: unknown;
}

export interface Command {
  readonly id?: CommandId;
  readonly label?: string;
  execute(ctx: CommandContext): void;
  undo(ctx: CommandContext): void;
  serialize?(): unknown;
}

export interface SerializedCommand {
  readonly type: string;
  readonly payload: unknown;
}
