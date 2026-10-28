// Example plugin: UI overlay
import type { GamePlugin, PluginInitContext } from '../../packages/shared-contracts/src/sdk';

export class UiOverlayPlugin implements GamePlugin {
  readonly id = 'ui-overlay-example';
  readonly name = 'UI Overlay Example';
  readonly version = '1.0.0';

  init(context: PluginInitContext): void {
    context.logger.log('UI overlay plugin loaded');
  }

  dispose(): void {}
}
