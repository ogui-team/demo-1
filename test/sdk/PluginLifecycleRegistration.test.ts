/**
 * PLUG-002: the plugin pipeline's lifecycle registration must survive a
 * reload, and `unregister` must actually unregister.
 *
 * Two real defects, both verified in the source before fixing:
 *
 * 1. `PluginRegistry.unregister()` was `void this.unloadPlugin(id)` — a
 *    floating promise that never removed the entry from the map. So an
 *    unregistered plugin stayed registered forever: `getPluginCount()` kept
 *    counting it, and re-registering the same id threw
 *    `Plugin "<id>" is already registered` for the rest of the session. A
 *    reload cycle (unregister the old module, register the new one) failed on
 *    the second half — which is what "failing lifecycle-hook registrations" is
 *    from the outside.
 *
 * 2. `initializeAll()` had no guard against a second pass. It re-ran `init()`
 *    and `onLoad()` on plugins that were already loaded, and every built-in
 *    plugin registers services from `init()` — `RuntimeServiceRegistry
 *    .registerService()` THROWS on a duplicate id — so the second pass left
 *    every service-registering plugin in the error state (`loaded: false`,
 *    "Service ... is already registered") rather than being a no-op.
 *
 * Mutation-checked: restoring the `void this.unloadPlugin(...)` body fails the
 * re-registration case, and removing the `entry.loaded` guard fails the
 * second-pass case.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GamePlugin, IEventBus, PluginInitContext } from '@shared/contracts';
import { PluginRegistry } from '../../client/src/4-runtime/runtime/PluginRegistry';
import { PublicSystemRegistry } from '../../client/src/1-kernel/core/PublicSystemRegistry';
import { PublicEventBus } from '../../client/src/1-kernel/core/PublicEventBus';
import { GameEngineSDKImpl } from '../../client/src/4-runtime/runtime/GameEngineSdk';

/** A service id, duplicated on purpose: the SDK throws on the SECOND registration. */
const MIXER_SERVICE_ID = 'runtime.mixer';

/** `RegistryAdminPort`: the surface `PublicSystemRegistry` actually calls. */
class MockInternalSystemRegistry {
  private readonly systems = new Map<string, unknown>();
  private readonly phaseOwners = new Map<string, string>();
  add(name: string): void { if (!this.systems.has(name)) this.systems.set(name, {}); }
  list(): string[] { return Array.from(this.systems.keys()); }
  register(name: string, system: unknown, phaseId?: string | null): void {
    this.systems.set(name, system);
    if (phaseId != null) this.phaseOwners.set(name, phaseId);
  }
  unregister(name: string): boolean { this.phaseOwners.delete(name); return this.systems.delete(name); }
  removePhase(phaseId: string): void {
    for (const [id, owner] of this.phaseOwners) {
      if (owner === phaseId) { this.phaseOwners.delete(id); this.systems.delete(id); }
    }
  }
  getAllSystems(): Map<string, unknown> { return new Map(this.systems); }
  hasSystem(id: string): boolean { return this.systems.has(id); }
  get<T = unknown>(id: string): T | undefined { return this.systems.get(id) as T | undefined; }
  getSystem<T = unknown>(id: string): T | null { return (this.systems.get(id) as T | undefined) ?? null; }
  getSystemIds(): string[] { return this.list(); }
  getPhaseOwner(id: string): string | null { return this.phaseOwners.get(id) ?? null; }
  getDiagnostics(): Record<string, unknown> { return { systems: this.systems.size }; }
  registerSystem(id: string, system: unknown): void { this.register(id, system); }
  unregisterSystem(id: string): void { this.unregister(id); }
  listSystems(): string[] { return this.list(); }
}

class MockInternalEventBus implements IEventBus {
  private readonly handlers = new Map<string, Set<(data: any) => void>>();
  emit(event: string, data?: any): void {
    for (const handler of this.handlers.get(event) ?? []) handler(data);
  }
  on(event: string, handler: (data: any) => void): () => void {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event)!.add(handler);
    return () => this.off(event, handler);
  }
  once(event: string, handler: (data: any) => void): () => void {
    const wrapped = (data: any) => {
      try { handler(data); } finally { this.off(event, wrapped); }
    };
    return this.on(event, wrapped);
  }
  off(event: string, handler?: (data: any) => void): void {
    if (!handler) { this.handlers.delete(event); return; }
    this.handlers.get(event)?.delete(handler);
  }
}

/** A plugin shaped like the built-ins: it registers a service from `init()`. */
class ServiceRegisteringPlugin implements GamePlugin {
  readonly version = '1.0.0';
  private initCount = 0;
  private loadCount = 0;
  private ctx: PluginInitContext | null = null;

  constructor(
    readonly id: string,
    readonly name: string,
    private readonly serviceId: string,
  ) {}

  init(ctx: PluginInitContext): void {
    this.ctx = ctx;
    this.initCount += 1;
    ctx.sdk.registerService(this.serviceId, {
      id: this.serviceId,
      dispose: () => undefined,
    } as never);
  }

  onLoad(): void {
    this.loadCount += 1;
  }

  dispose(): void {
    // Same shape as the built-ins: the plugin owns its services and releases
    // them on unload. A plugin that skips this leaks the service id, and the
    // replacement then cannot register it — a plugin bug, not the registry's.
    this.ctx?.sdk.unregisterService(this.serviceId);
  }

  get initCalls(): number { return this.initCount; }
  get loadCalls(): number { return this.loadCount; }
}

function createContext(): { pluginRegistry: PluginRegistry; context: PluginInitContext; sdk: GameEngineSDKImpl } {
  const pluginRegistry = new PluginRegistry();
  const publicSystemRegistry = new PublicSystemRegistry(new MockInternalSystemRegistry());
  const publicEventBus = new PublicEventBus(new MockInternalEventBus());
  const sdk = new GameEngineSDKImpl(pluginRegistry, publicSystemRegistry, publicEventBus);

  const context: PluginInitContext = {
    sdk,
    gameLoop: { currentTick: 0 },
    stateManager: { get: () => undefined, set: () => undefined },
    systemContext: publicSystemRegistry,
    systemRegistry: publicSystemRegistry,
    gameBus: publicEventBus,
    eventBus: publicEventBus,
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
    features: { isEnabled: () => false, enable: () => undefined, disable: () => undefined },
    config: sdk.config,
  };

  return { pluginRegistry, context, sdk };
}

describe('PluginRegistry lifecycle registration', () => {
  let pluginRegistry: PluginRegistry;
  let context: PluginInitContext;
  let sdk: GameEngineSDKImpl;

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    ({ pluginRegistry, context, sdk } = createContext());
  });

  afterEach(async () => {
    await pluginRegistry.unloadAll();
    sdk.dispose();
    pluginRegistry.dispose();
    vi.restoreAllMocks();
  });

  it('actually unregisters: the id is free again and the count drops', async () => {
    const plugin = new ServiceRegisteringPlugin('reload-plugin', 'Reload Plugin', MIXER_SERVICE_ID);
    pluginRegistry.register(plugin);
    await pluginRegistry.initializeAll(context);
    expect(pluginRegistry.getPluginCount()).toBe(1);
    expect(pluginRegistry.isLoaded('reload-plugin')).toBe(true);

    await pluginRegistry.unregister('reload-plugin');

    // The defect: the entry was never removed, so every one of these lied.
    expect(pluginRegistry.getPluginCount()).toBe(0);
    expect(pluginRegistry.getPlugin('reload-plugin')).toBeUndefined();
    expect(pluginRegistry.getLoadedPlugins()).not.toContain('reload-plugin');

    // And the reload itself — register the new module under the same id — must
    // not throw "already registered".
    const replacement = new ServiceRegisteringPlugin('reload-plugin', 'Reload Plugin v2', MIXER_SERVICE_ID);
    expect(() => pluginRegistry.register(replacement)).not.toThrow();
    await pluginRegistry.initializeAll(context);
    expect(pluginRegistry.isLoaded('reload-plugin')).toBe(true);
    expect(pluginRegistry.getPlugin('reload-plugin')).toBe(replacement);
  });

  it('is a no-op on a second initializeAll pass instead of breaking every plugin', async () => {
    const plugin = new ServiceRegisteringPlugin('service-plugin', 'Service Plugin', MIXER_SERVICE_ID);
    pluginRegistry.register(plugin);
    await pluginRegistry.initializeAll(context);
    expect(sdk.services.hasService(MIXER_SERVICE_ID)).toBe(true);

    // A second pass (reload, or a bootstrap that runs twice) must not re-run
    // init(): re-registering the service THROWS inside the plugin's error
    // boundary, which silently unloads it.
    await expect(pluginRegistry.initializeAll(context)).resolves.toBeUndefined();

    expect(pluginRegistry.isLoaded('service-plugin')).toBe(true);
    expect(pluginRegistry.getError('service-plugin')).toBeNull();
    expect(plugin.initCalls).toBe(1);
    expect(plugin.loadCalls).toBe(1);
    expect(pluginRegistry.getDiagnostics().failed).toBe(0);
  });

  it('unregisters a plugin that was never initialized', async () => {
    const plugin = new ServiceRegisteringPlugin('never-loaded', 'Never Loaded', MIXER_SERVICE_ID);
    pluginRegistry.register(plugin);

    await pluginRegistry.unregister('never-loaded');

    expect(pluginRegistry.getPluginCount()).toBe(0);
    expect(pluginRegistry.getPlugin('never-loaded')).toBeUndefined();
  });
});
