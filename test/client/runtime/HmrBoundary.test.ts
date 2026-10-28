// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('HmrBoundary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as any).window = globalThis.window ?? ({} as Window & typeof globalThis);
    (globalThis as any).window.__bootstrapState = {};
    (globalThis as any).window.__reloadAllPhases = vi.fn();
    (globalThis as any).window.__PrefabSystem = { hotReloadBuiltinPrefabs: vi.fn() };
    const hot = { accept: vi.fn(), dispose: vi.fn() };
    (globalThis as any).module = { hot };
  });

  it('registers module.hot.accept and invokes __reloadAllPhases on update', async () => {
    const { registerHmrBoundary } = await import('../../../client/src/4-runtime/runtime/hmr/HmrBoundary');
    const hot = (globalThis as any).module.hot;
    registerHmrBoundary();

    expect(hot.accept).toHaveBeenCalled();
    // find the callback registered for the runtime boundary
    const call = hot.accept.mock.calls.find((c: any[]) => String(c[0]).includes('bootstrapClientRuntime'));
    expect(call).toBeTruthy();
    const cb = call[1];
    expect(typeof cb).toBe('function');
    cb();
    expect((globalThis as any).window.__reloadAllPhases).toHaveBeenCalled();
  });

  it('is a no-op when module.hot is absent', async () => {
    (globalThis as any).module = {};
    const { registerHmrBoundary } = await import('../../../client/src/4-runtime/runtime/hmr/HmrBoundary');
    const result = registerHmrBoundary();
    expect(result).toBeNull();
  });
});
