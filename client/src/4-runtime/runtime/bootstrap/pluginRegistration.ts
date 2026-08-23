import { PublicSystemRegistry } from '../../../1-kernel/core/PublicSystemRegistry';
import { PublicEventBus } from '../../../1-kernel/core/PublicEventBus';
import { PluginRegistry } from '../PluginRegistry';
import { GameEngineSDKImpl, createPluginLogger, exposeGameEngineSDK } from '../GameEngineSdk';
import { DODInspectorPlugin } from '../DODInspectorPlugin';
import { EditorShellPlugin } from '../EditorShellPlugin';
import { AuthPlugin } from '../AuthPlugin';
import { RuntimeMixerPlugin } from '../RuntimeMixerPlugin';
import { AudioPlugin } from '../AudioPlugin';
import { SettingsPlugin } from '../SettingsPlugin';
import { FeatureManager } from '../../../1-kernel/core/FeatureManager';
import type { ExtendedConfig } from '../../../0-foundation/foundation/EngineTypes';
import type { TeardownRegistry } from '../../../1-kernel/core/TeardownRegistry';

export interface PluginRegistrationContext {
  readonly internalSystemRegistry: ReturnType<typeof import('../../../0-foundation/foundation/Engine').getSystemRegistry>;
  readonly gameBus: unknown;
  readonly mpClient: unknown;
  readonly stateManager: unknown;
  readonly config: ExtendedConfig & { hotReloadSnapshot?: Record<string, unknown> };
  readonly runtimeTeardownRegistry: TeardownRegistry;
}

export interface PluginRegistrationResult {
  readonly pluginRegistry: PluginRegistry;
  readonly gameEngineSdk: ReturnType<typeof exposeGameEngineSDK>;
  readonly publicSystemRegistry: PublicSystemRegistry;
  readonly publicEventBus: PublicEventBus;
  readonly pluginContext: {
    readonly sdk: ReturnType<typeof exposeGameEngineSDK>;
    readonly gameLoop: typeof import('../../../0-foundation/foundation/Engine');
    readonly systemContext: PublicSystemRegistry;
    readonly systemRegistry: PublicSystemRegistry;
    readonly gameBus: PublicEventBus;
    readonly eventBus: PublicEventBus;
    readonly stateManager: unknown;
    readonly mpClient: unknown;
    readonly features: {
      readonly isEnabled: (feature: string) => boolean;
      readonly enable: (feature: string) => void;
      readonly disable: (feature: string) => void;
    };
    readonly config: ExtendedConfig & { hotReloadSnapshot?: Record<string, unknown> };
    readonly logger: { log(...args: unknown[]): void; warn(...args: unknown[]): void; error(...args: unknown[]): void; debug(...args: unknown[]): void };
  };
}

export function registerRuntimePlugins(context: PluginRegistrationContext): PluginRegistrationResult {
  const publicSystemRegistry = new PublicSystemRegistry(context.internalSystemRegistry as any);
  const publicEventBus = new PublicEventBus(context.gameBus as any);
  const pluginRegistry = new PluginRegistry();
  const gameEngineSdk = exposeGameEngineSDK(
    new GameEngineSDKImpl(pluginRegistry, publicSystemRegistry, publicEventBus),
  );

  pluginRegistry.register(new DODInspectorPlugin());
  pluginRegistry.register(new EditorShellPlugin());
  pluginRegistry.register(new AuthPlugin());
  pluginRegistry.register(new RuntimeMixerPlugin());
  pluginRegistry.register(new AudioPlugin());
  pluginRegistry.register(new SettingsPlugin());

  const pluginContext = {
    sdk: gameEngineSdk,
    gameLoop: require('../../../0-foundation/foundation/Engine') as typeof import('../../../0-foundation/foundation/Engine'),
    systemContext: publicSystemRegistry,
    systemRegistry: publicSystemRegistry,
    gameBus: publicEventBus,
    eventBus: publicEventBus,
    stateManager: context.stateManager,
    mpClient: context.mpClient,
    features: {
      isEnabled: (feature: string) => gameEngineSdk.features.isEnabled(feature),
      enable: (feature: string) => FeatureManager.enable(feature as never),
      disable: (feature: string) => FeatureManager.disable(feature as never),
    },
    config: gameEngineSdk.config,
    logger: createPluginLogger('SDK'),
  };

  void pluginRegistry.initializeAll(pluginContext).then(() => {
    console.log('[SDK] Built-in plugins initialized', pluginRegistry.getLoadedPlugins());
  });

  (globalThis as any).__gameEngineSdk = {
    ...gameEngineSdk,
    pluginRegistry,
    systemRegistry: publicSystemRegistry,
    eventBus: publicEventBus,
    pluginContext,
  };

  context.runtimeTeardownRegistry.register(async () => {
    console.log('[SDK] Shutting down plugin system...');
    await pluginRegistry.unloadAll();
    gameEngineSdk.dispose?.();
    pluginRegistry.dispose();
    publicSystemRegistry.dispose();
    publicEventBus.dispose();
  });

  console.log('[SDK] Tier 2 SDK initialized - Plugin system ready');

  return {
    pluginRegistry,
    gameEngineSdk,
    publicSystemRegistry,
    publicEventBus,
    pluginContext,
  };
}
