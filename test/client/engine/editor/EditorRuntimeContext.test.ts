/**
 * The typed seam that replaced the `window` CustomEvent channels.
 *
 * THE DEFECT THIS GUARDS
 * ----------------------
 * The editor and its host talked through `window` CustomEvents
 * (`editor:spawn-library-updated`, `editor:spawn-library-drag-start/end`,
 * `editor:world-settings-refresh`, `editor:save-shortcut`, `editor:save-as`).
 * A stringly-typed channel has no compiler and no owner: any file could emit,
 * any file could listen, and a rename was silent. It was also why
 * `window.__Engine` had to exist — the editor had no handle to the engine it was
 * embedded in.
 *
 * `EditorRuntimeContext` is that handle: typed methods, one owner, explicit
 * unsubscribe. These cases pin the three properties the channels had for free
 * and the typed version must keep: ONE instance per process, a payload that
 * survives the hop, and a throwing listener that cannot starve the rest.
 */
import { describe, expect, it, vi } from 'vitest';
import { getEditorRuntimeContext } from '@engine/4-runtime/editor/EditorRuntimeContext';

describe('EditorRuntimeContext', () => {
  it('is one instance per process, so a listener and an emitter cannot miss each other', () => {
    const first = getEditorRuntimeContext();
    const second = getEditorRuntimeContext();
    expect(second).toBe(first);

    const listener = vi.fn();
    first.onSpawnLibraryUpdated(listener);
    second.notifySpawnLibraryUpdated();

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('carries the dragged prefab id across the channel', () => {
    const context = getEditorRuntimeContext();
    const listener = vi.fn();
    context.onSpawnLibraryDragStart(listener);

    context.notifySpawnLibraryDragStart('enemy_jungle_stalker');

    expect(listener).toHaveBeenCalledWith('enemy_jungle_stalker');
  });

  it('stops delivering after unsubscribe', () => {
    const context = getEditorRuntimeContext();
    const listener = vi.fn();
    const off = context.onSpawnLibraryDragEnd(listener);

    context.notifySpawnLibraryDragEnd();
    off();
    context.notifySpawnLibraryDragEnd();

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('isolates a throwing listener: the rest still run', () => {
    const context = getEditorRuntimeContext();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const good = vi.fn();

    context.onSave(() => {
      throw new Error('bad panel');
    });
    context.onSave(good);

    expect(() => context.requestSave()).not.toThrow();
    expect(good).toHaveBeenCalledTimes(1);
    errorSpy.mockRestore();
  });
});