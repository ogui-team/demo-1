import type { DeepReadonly } from './CommandState';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

export interface CommandContext {
  tick: number;
  callerId: string;
  isServer: boolean;
}

export interface ValidationResult {
  isValid: boolean;
  reason?: string;
}

export interface ICommandDefinition<TPayload, TState> {
  readonly type: string;
  validate(payload: TPayload, state: DeepReadonly<TState>, context: CommandContext): ValidationResult;
  apply(payload: TPayload, state: TState, context: CommandContext): void;
}

export interface EngineCommand<TPayload = unknown> {
  readonly type: string;
  readonly payload: TPayload;
}

export class CommandProcessor<TState extends object> {
  private readonly registeredCommands = new Map<string, ICommandDefinition<any, TState>>();

  public register<TPayload>(command: ICommandDefinition<TPayload, TState>): void {
    this.registeredCommands.set(command.type, command as ICommandDefinition<any, TState>);
  }

  public process<TPayload>(
    command: EngineCommand<TPayload>,
    store: { view: DeepReadonly<TState>; getWritableInternalState(token: symbol): TState },
    context: CommandContext,
    token: symbol
  ): boolean {
    const definition = this.registeredCommands.get(command.type);
    if (!definition) {
      throw new Error(`Unknown command: ${command.type}`);
    }

    const validation = definition.validate(command.payload, store.view, context);
    if (!validation.isValid) {
      getEngineLogger().warn('CommandProcessor', `Command rejected: ${validation.reason ?? 'invalid command'}`);
      return false;
    }

    const writableState = store.getWritableInternalState(token);
    definition.apply(command.payload, writableState, context);
    return true;
  }
}
