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
