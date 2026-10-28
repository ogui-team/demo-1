// Example plugin: input remapping
import type { GamePlugin, PluginInitContext } from '../../packages/shared-contracts/src/sdk';

export class InputRemappingPlugin implements GamePlugin {
  readonly id = 'input-remapping-example';
  readonly name = 'Input Remapping Example';
  readonly version = '1.0.0';

  init(context: PluginInitContext): void {
    context.logger.log('Input remapping plugin loaded');
  }

  dispose(): void {}
}
