import type { DeepReadonly } from './HermeticStateStore';
import type { RTSGameState } from './RTSGameState';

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

export interface RTSCommand<TPayload = unknown> {
  readonly type: string;
  readonly payload: TPayload;
}

export type ReadonlyRTSGameState = DeepReadonly<RTSGameState>;
