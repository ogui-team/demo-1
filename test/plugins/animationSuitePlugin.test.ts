import { describe, expect, it } from 'vitest';
import type { IEventBus, PluginInitContext } from '@shared/contracts';
import { PublicEventBus } from '../../client/src/1-kernel/core/PublicEventBus';
import { AnimationSuitePlugin } from '../../client/src/4-runtime/runtime/AnimationSuitePlugin';
import {
  EVENT_EXPORT_REQUEST,
  EVENT_EXPORTED,
  EVENT_IMPORT,
  EVENT_IMPORTED,
  EVENT_REGISTER_CLIPS,
  EVENT_REGISTERED_CLIPS,
  EVENT_SET_CLIP,
  EVENT_CLIP_SET,
} from '../../client/src/4-runtime/runtime/AnimationSuiteBridge';

class MockInternalEventBus implements IEventBus {
  private readonly handlers = new Map<string, Set<(data: any) => void>>();
  emit(event: string, data?: any): void {
    for (const h of this.handlers.get(event) ?? []) h(data);
  }
  on(event: string, handler: (data: any) => void): () => void {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event)!.add(handler);
    return () => this.off(event, handler);
  }
  once(event: string, handler: (data: any) => void): () => void {
    const wrapped = (data: any) => { try { handler(data); } finally { this.off(event, wrapped); } };
    return this.on(event, wrapped);
  }
  off(event: string, handler?: (data: any) => void): void {
    if (!handler) { this.handlers.delete(event); return; }
    this.handlers.get(event)?.delete(handler);
  }
}

describe('animationSuitePlugin', () => {
  it('initializes without unwhitelisted event errors', () => {
    const internalBus = new MockInternalEventBus();
    const eventBus = new PublicEventBus(internalBus);

    const prefabSystem = {
      getSpawnCatalog: () => [],
      getPrefabDefinition: () => undefined,
      registerPrefab: () => {},
    };

    const systemRegistry = {
      getSystem: (id: string) => (id === 'prefab' ? prefabSystem : undefined),
    };

    const sdk = {
      version: '0.3.2',
      registerService: () => {},
      unregisterService: () => {},
    };

    const context: PluginInitContext = {
      sdk: sdk as any,
      gameLoop: null,
      stateManager: null,
      systemContext: null,
      systemRegistry: systemRegistry as any,
      gameBus: eventBus,
      eventBus,
      logger: { log: () => {}, warn: () => {}, error: () => {} },
    } as any;

    const plugin = new AnimationSuitePlugin();
    expect(() => plugin.init(context)).not.toThrow();
    expect(plugin.id).toBe('plugin_animation_suite');

    const events = [EVENT_EXPORT_REQUEST, EVENT_EXPORTED, EVENT_IMPORT, EVENT_IMPORTED, EVENT_REGISTER_CLIPS, EVENT_REGISTERED_CLIPS, EVENT_SET_CLIP, EVENT_CLIP_SET];
    for (const e of events) {
      expect(e.startsWith('plugin:')).toBe(true);
    }
  });
});
