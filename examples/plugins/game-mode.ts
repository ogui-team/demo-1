// Example plugin: game mode
import type { GamePlugin, PluginInitContext } from '../../packages/shared-contracts/src/sdk';

export class GameModePlugin implements GamePlugin {
  readonly id = 'game-mode-example';
  readonly name = 'Game Mode Example';
  readonly version = '1.0.0';

  init(context: PluginInitContext): void {
    context.logger.log('Game mode plugin loaded');
  }

  dispose(): void {}
}
