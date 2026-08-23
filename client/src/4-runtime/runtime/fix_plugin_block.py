with open('bootstrapClientRuntime.ts', 'r', encoding='utf-8') as f:
    content = f.read()

old = '''  // Create public SDK components
  const publicSystemRegistry = new PublicSystemRegistry(internalSystemRegistry as any);
  const publicEventBus = new PublicEventBus(gameBus as any);
  const pluginRegistry = new PluginRegistry();
  const gameEngineSdk = exposeGameEngineSDK(
    new GameEngineSDKImpl(pluginRegistry, publicSystemRegistry, publicEventBus),
  );
  pluginRegistry.register(new DODInspectorPlugin());
  pluginRegistry.register(new EditorShellPlugin());
  pluginRegistry.register(new AuthPlugin());
  pluginRegistry.register(new RuntimeMixerPlugin());
  // Note: Engine.time.now() and Engine.random.next() are already shimmed to be deterministic
  const pluginContext = {
    sdk: gameEngineSdk,
    gameLoop: Engine,
    systemContext: publicSystemRegistry,
    systemRegistry: publicSystemRegistry,
    gameBus: publicEventBus,
    eventBus: publicEventBus,
    stateManager,
    mpClient,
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
  // Store on window for plugin access
  (window as any).__gameEngineSdk = {
    ...pluginRegistrationResult.gameEngineSdk,
    pluginRegistry: pluginRegistrationResult.pluginRegistry,
    systemRegistry: pluginRegistrationResult.publicSystemRegistry,
    eventBus: pluginRegistrationResult.publicEventBus,
    pluginContext: pluginRegistrationResult.pluginContext,
  };
  // Register for cleanup
  runtimeTeardownRegistry.register(async () => {
    console.log('[SDK] Shutting down plugin system...');
    await pluginRegistry.unloadAll();
    gameEngineSdk.dispose?.();
    pluginRegistry.dispose();
    publicSystemRegistry.dispose();
    publicEventBus.dispose();
  });
  console.log('[SDK] Tier 2 SDK initialized - Plugin system ready');'''

new = '''  const pluginRegistrationContext: PluginRegistrationContext = {
    internalSystemRegistry: Engine.getSystemRegistry(),
    gameBus,
    mpClient,
    stateManager,
    config,
    runtimeTeardownRegistry,
  };
  const pluginRegistrationResult = registerRuntimePlugins(pluginRegistrationContext);
  (window as any).__gameEngineSdk = {
    ...pluginRegistrationResult.gameEngineSdk,
    pluginRegistry: pluginRegistrationResult.pluginRegistry,
    systemRegistry: pluginRegistrationResult.publicSystemRegistry,
    eventBus: pluginRegistrationResult.publicEventBus,
    pluginContext: pluginRegistrationResult.pluginContext,
  };
  console.log('[SDK] Tier 2 SDK initialized - Plugin system ready');'''

if old in content:
    content = content.replace(old, new)
    with open('bootstrapClientRuntime.ts', 'w', encoding='utf-8') as f:
        f.write(content)
    print('SUCCESS: Replaced plugin registration block')
else:
    print('ERROR: Old text not found in file')
    lines = content.split('\n')
    for i in range(1825, min(1900, len(lines))):
        print(f'{i+1}: {repr(lines[i])}')
