import type { CommandContext, ICommandDefinition, RTSCommand } from './RTSCommandTypes';
import type { DeepReadonly } from './HermeticStateStore';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

export class RTSCommandProcessor<TState extends object> {
  private readonly registeredCommands = new Map<string, ICommandDefinition<any, TState>>();

  public register<TPayload>(command: ICommandDefinition<TPayload, TState>): void {
    this.registeredCommands.set(command.type, command as ICommandDefinition<any, TState>);
  }

  public process(
    command: RTSCommand,
    store: { view: DeepReadonly<TState>; getWritableInternalState(token: symbol): TState },
    context: CommandContext,
    token: symbol
  ): void {
    const definition = this.registeredCommands.get(command.type);
    if (!definition) {
      throw new Error(`Unknown command: ${command.type}`);
    }

    const validation = definition.validate(command.payload, store.view, context);
    if (!validation.isValid) {
      getEngineLogger().warn('RTSCommandProcessor', `RTS command rejected: ${validation.reason ?? 'invalid command'}`);
      return;
    }

    const writableState = store.getWritableInternalState(token);
    definition.apply(command.payload, writableState, context);
  }
}
