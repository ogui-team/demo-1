import { afterEach, describe, expect, it, vi } from 'vitest';
// Depth, not existence: this file sits FOUR levels below the root, so the old
// `../../../` resolved into `test/client/src/…`. The guard itself was present.
import { EditorInputSafetyGuard } from '../../../../client/src/4-runtime/editor/EditorInputSafetyGuard';

describe('EditorInputSafetyGuard', () => {
  afterEach(() => vi.restoreAllMocks());

  it('blocks repeated commands and Ctrl/Cmd+W while the editor is active', () => {
    const secondListener = vi.fn();
    window.addEventListener('keydown', secondListener);
    const guard = new EditorInputSafetyGuard(() => false, () => true);
    guard.attach();

    const repeatedSave = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, repeat: true, cancelable: true });
    window.dispatchEvent(repeatedSave);
    expect(repeatedSave.defaultPrevented).toBe(true);
    expect(secondListener).not.toHaveBeenCalled();

    const close = new KeyboardEvent('keydown', { key: 'w', metaKey: true, cancelable: true });
    window.dispatchEvent(close);
    expect(close.defaultPrevented).toBe(true);
    expect(secondListener).not.toHaveBeenCalled();

    guard.destroy();
    const normalUndo = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, cancelable: true });
    window.dispatchEvent(normalUndo);
    expect(normalUndo.defaultPrevented).toBe(false);
    expect(secondListener).toHaveBeenCalledTimes(1);
    window.removeEventListener('keydown', secondListener);
  });

  it('prompts only when an active dirty editor is unloaded', () => {
    const guard = new EditorInputSafetyGuard(() => true, () => true)
    guard.attach()

    const dirtyUnload = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent
    window.dispatchEvent(dirtyUnload)
    expect(dirtyUnload.defaultPrevented).toBe(true)
    expect(dirtyUnload.returnValue).toContain('unsaved editor changes')

    guard.destroy()
    const cleanGuard = new EditorInputSafetyGuard(() => false, () => true)
    cleanGuard.attach()
    const cleanUnload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(cleanUnload)
    expect(cleanUnload.defaultPrevented).toBe(false)
    cleanGuard.destroy()
  })
})
