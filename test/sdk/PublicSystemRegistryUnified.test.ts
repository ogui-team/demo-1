import { describe, it, expect, vi } from 'vitest';
import { PublicSystemRegistry } from '../../client/src/1-kernel/core/PublicSystemRegistry';
import { SystemRegistry as UnifiedSystemRegistry } from '../../client/src/1-kernel/kernel/SystemRegistry';

function makeDisposable(overrides: Record<string, unknown> = {}) {
  return { dispose: vi.fn(), initialize: vi.fn(), ...overrides };
}

describe('PublicSystemRegistry over UnifiedSystemRegistry (Seam 3 adapter)', () => {
  it('registers plugin systems through the unified registry', () => {
    const unified = new UnifiedSystemRegistry({ now: () => 1 });
    const registry = new PublicSystemRegistry(unified as never);
    const sys = makeDisposable();

    registry.registerSystem('plugin_demo', sys as never);

    expect(registry.hasSystem('plugin_demo')).toBe(true);
    expect(unified.getSystem('plugin_demo')).toBe(sys);
    expect(unified.getScope('plugin_demo')).toBe('phase');
  });

  it('requires IDisposable systems', () => {
    const unified = new UnifiedSystemRegistry({ now: () => 1 });
    const registry = new PublicSystemRegistry(unified as never);
    expect(() => registry.registerSystem('plugin_bad', { initialize: vi.fn() } as never)).toThrow(/IDisposable/);
  });

  it('unregisters through the unified registry and disposes exactly once', () => {
    const unified = new UnifiedSystemRegistry({ now: () => 1 });
    const registry = new PublicSystemRegistry(unified as never);
    const sys = makeDisposable();
    registry.registerSystem('plugin_x', sys as never);

    registry.unregisterSystem('plugin_x');

    expect(sys.dispose as ReturnType<typeof vi.fn>).toHaveBeenCalledOnce();
    expect(unified.hasSystem('plugin_x')).toBe(false);
  });

  it('listSystems reports unified insertion order', () => {
    const unified = new UnifiedSystemRegistry({ now: () => 1 });
    unified.registerPhaseSystem('engine_one', makeDisposable(), 'core');
    const registry = new PublicSystemRegistry(unified as never);
    registry.registerSystem('plugin_two', makeDisposable() as never);

    expect(registry.listSystems()).toEqual(['engine_one', 'plugin_two']);
  });

  it('dispose cascades to plugin-owned systems only', () => {
    const unified = new UnifiedSystemRegistry({ now: () => 1 });
    const engineSys = makeDisposable();
    const pluginSys = makeDisposable();
    unified.registerPhaseSystem('engine_core', engineSys, 'core');

    const registry = new PublicSystemRegistry(unified as never);
    registry.registerSystem('plugin_temp', pluginSys as never);
    registry.dispose();

    expect(pluginSys.dispose as ReturnType<typeof vi.fn>).toHaveBeenCalledOnce();
    expect(engineSys.dispose as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
    expect(unified.hasSystem('engine_core')).toBe(true);
  });

  it('the canonical registry IS the RegistryAdminPort, so no adapter is required', () => {
    // `adaptUnifiedSystemRegistry` used to wrap the kernel registry into the
    // port shape. The canonical `SystemRegistry` now implements the port
    // itself; this case pins that contract so the adapter cannot quietly come
    // back as a second mapping of the same surface.
    const unified = new UnifiedSystemRegistry({ now: () => 1 });
    const sys = makeDisposable();

    unified.register('adapter_sys', sys);
    expect(unified.hasSystem('adapter_sys')).toBe(true);
    expect(unified.getSystem('adapter_sys')).toBe(sys);
    expect(unified.list()).toEqual(['adapter_sys']);
    expect(unified.getAllSystems().get('adapter_sys')).toBe(sys);

    unified.unregister('adapter_sys');
    expect(unified.hasSystem('adapter_sys')).toBe(false);
    // `unregister` is the admin port's removal, not the SDK's disposal path:
    // PublicSystemRegistry.unregisterSystem() is what calls dispose().
    expect(sys.dispose as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
  });
});
