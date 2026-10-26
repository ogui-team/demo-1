// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IEventBus, PluginInitContext } from '@shared/contracts';
import { PluginRegistry } from '../../client/src/4-runtime/runtime/PluginRegistry';
import { PublicSystemRegistry } from '../../client/src/1-kernel/core/PublicSystemRegistry';
import { PublicEventBus } from '../../client/src/1-kernel/core/PublicEventBus';
import { GameEngineSDKImpl } from '../../client/src/4-runtime/runtime/GameEngineSdk';
import { DODInspectorPlugin } from '../../client/src/4-runtime/runtime/DODInspectorPlugin';

/** `RegistryAdminPort`: the surface `PublicSystemRegistry` actually calls. */
class MockInternalSystemRegistry {
  private readonly systems = new Map<string, unknown>();
  private readonly phaseOwners = new Map<string, string>();

  add(name: string): void {
    if (!this.systems.has(name)) this.systems.set(name, {});
  }

  list(): string[] {
    return Array.from(this.systems.keys());
  }

  register(name: string, system: unknown, phaseId?: string | null): void {
    this.systems.set(name, system);
    if (phaseId != null) this.phaseOwners.set(name, phaseId);
  }

  unregister(name: string): boolean {
    this.phaseOwners.delete(name);
    return this.systems.delete(name);
  }

  removePhase(phaseId: string): void {
    for (const [id, owner] of this.phaseOwners) {
      if (owner === phaseId) {
        this.phaseOwners.delete(id);
        this.systems.delete(id);
      }
    }
  }

  getAllSystems(): Map<string, unknown> {
    return new Map(this.systems);
  }

  hasSystem(id: string): boolean {
    return this.systems.has(id);
  }

  get<T = unknown>(id: string): T | undefined {
    return this.systems.get(id) as T | undefined;
  }

  getSystem<T = unknown>(id: string): T | null {
    return (this.systems.get(id) as T | undefined) ?? null;
  }

  getSystemIds(): string[] {
    return this.list();
  }

  getPhaseOwner(id: string): string | null {
    return this.phaseOwners.get(id) ?? null;
  }

  getDiagnostics(): Record<string, unknown> {
    return { systems: this.systems.size };
  }

  registerSystem(id: string, system: unknown): void { this.register(id, system); }
  unregisterSystem(id: string): void { this.unregister(id); }
  listSystems(): string[] { return this.list(); }
}

class MockInternalEventBus implements IEventBus {
  private readonly handlers = new Map<string, Set<(data: any) => void>>();

  emit(event: string, data?: any): void {
    for (const handler of this.handlers.get(event) ?? []) {
      handler(data);
    }
  }

  on(event: string, handler: (data: any) => void): () => void {
    if (!this.handlers.has(event)) {
      this.handlers.set(event, new Set());
    }
    this.handlers.get(event)!.add(handler);
    return () => this.off(event, handler);
  }

  once(event: string, handler: (data: any) => void): () => void {
    const wrapped = (data: any) => {
      try {
        handler(data);
      } finally {
        this.off(event, wrapped);
      }
    };
    return this.on(event, wrapped);
  }

  off(event: string, handler?: (data: any) => void): void {
    if (!handler) {
      this.handlers.delete(event);
      return;
    }
    this.handlers.get(event)?.delete(handler);
  }
}

class MockStateManager {
  private readonly values = new Map<string, unknown>();

  set(path: string, value: unknown): void {
    this.values.set(path, value);
  }

  get(path: string): unknown {
    return this.values.get(path);
  }
}

function createContext(): {
  context: PluginInitContext;
  publicSystemRegistry: PublicSystemRegistry;
  publicEventBus: PublicEventBus;
  pluginRegistry: PluginRegistry;
  sdk: GameEngineSDKImpl;
} {
  const pluginRegistry = new PluginRegistry();
  const publicSystemRegistry = new PublicSystemRegistry(new MockInternalSystemRegistry());
  const publicEventBus = new PublicEventBus(new MockInternalEventBus());
  const sdk = new GameEngineSDKImpl(pluginRegistry, publicSystemRegistry, publicEventBus);
  const stateManager = new MockStateManager();

  const context: PluginInitContext = {
    sdk,
    gameLoop: { currentTick: 0 },
    stateManager,
    systemContext: publicSystemRegistry,
    systemRegistry: publicSystemRegistry,
    gameBus: publicEventBus,
    eventBus: publicEventBus,
    logger: {
      log: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
    features: {
      isEnabled: () => false,
      enable: () => undefined,
      disable: () => undefined,
    },
    config: sdk.config,
  };

  return { context, publicSystemRegistry, publicEventBus, pluginRegistry, sdk };
}

describe('DODInspectorPlugin', () => {
  let context: PluginInitContext;
  let publicSystemRegistry: PublicSystemRegistry;
  let publicEventBus: PublicEventBus;
  let pluginRegistry: PluginRegistry;
  let sdk: GameEngineSDKImpl;

  beforeEach(() => {
    document.body.innerHTML = '';
    vi.useFakeTimers();
    ({ context, publicSystemRegistry, publicEventBus, pluginRegistry, sdk } = createContext());

    publicSystemRegistry.registerSystem('ui2DSystem', {
      dispose: vi.fn(),
    });
    publicSystemRegistry.registerSystem('hud', {
      showNotification: vi.fn(),
      dispose: vi.fn(),
    });
    publicSystemRegistry.registerSystem('physicsSystem', {
      getDebugState: () => ({ frame: 1 }),
      dispose: vi.fn(),
    });
  });

  afterEach(async () => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    await pluginRegistry.unloadAll();
    sdk.dispose();
    pluginRegistry.dispose();
    publicSystemRegistry.dispose();
    publicEventBus.dispose();
    document.body.innerHTML = '';
  });

  it('removes all inspector DOM elements from the document on dispose()', () => {
    const plugin = new DODInspectorPlugin();
    plugin.init(context);

    const rootBeforeDispose = document.getElementById('dod-inspector-overlay');
    expect(rootBeforeDispose).not.toBeNull();
    expect(document.body.textContent).toContain('DOD INSPECTOR [F4]');
    expect(document.body.textContent).toContain('BUFFER SNAPSHOT');

    plugin.dispose();

    expect(document.getElementById('dod-inspector-overlay')).toBeNull();
    expect(document.body.textContent).not.toContain('DOD INSPECTOR [F4]');
    expect(document.body.textContent).not.toContain('BUFFER SNAPSHOT');
    expect(document.querySelectorAll('#dod-inspector-overlay, #dod-inspector-overlay *').length).toBe(0);
  });

  it('cleans timers/listeners safely and supports repeated dispose()', () => {
    const plugin = new DODInspectorPlugin();
    plugin.init(context);

    expect(vi.getTimerCount()).toBeGreaterThan(0);

    plugin.dispose();
    plugin.dispose();

    expect(vi.getTimerCount()).toBe(0);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F4' }));
    vi.advanceTimersByTime(1200);

    expect(document.getElementById('dod-inspector-overlay')).toBeNull();
  });
});
