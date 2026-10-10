import type { ICommandDefinition, CommandContext, ValidationResult } from './RTSCommandTypes';
import type { RTSGameState } from './RTSGameState';

export interface HudCommandPayload {
  readonly commandId: string;
}

export class HudCommand implements ICommandDefinition<HudCommandPayload, RTSGameState> {
  public readonly type = 'RTS_HUD_COMMAND';

  public validate(payload: HudCommandPayload, _state: Readonly<RTSGameState>, context: CommandContext): ValidationResult {
    if (!context.callerId) {
      return { isValid: false, reason: 'callerId is required' };
    }
    if (!payload.commandId || payload.commandId.trim().length === 0) {
      return { isValid: false, reason: 'commandId must be present' };
    }
    return { isValid: true };
  }

  public apply(payload: HudCommandPayload, state: RTSGameState, context: CommandContext): void {
    state.lastHudCommand = payload.commandId;
    state.selectedEntityIds = [];
    state.selectedEntityIds.push(context.callerId);
  }
}
