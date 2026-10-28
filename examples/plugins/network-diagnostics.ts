// Example plugin: network diagnostics
import type { GamePlugin, PluginInitContext } from '../../packages/shared-contracts/src/sdk';

export class NetworkDiagnosticsPlugin implements GamePlugin {
  readonly id = 'network-diagnostics-example';
  readonly name = 'Network Diagnostics Example';
  readonly version = '1.0.0';

  init(context: PluginInitContext): void {
    context.logger.log('Network diagnostics plugin loaded');
  }

  dispose(): void {}
}
