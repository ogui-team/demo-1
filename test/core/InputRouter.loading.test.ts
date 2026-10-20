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

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { InputRouter } from '../../client/src/1-kernel/core/InputRouter';
import { setContext } from '../../client/src/1-kernel/core/InputContext';

describe('InputRouter — LOADING context blocks all input', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    setContext('editor');
  });

  it('blocks keydown in loading context', () => {
    const canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    const playController = { handleKeyDown: vi.fn(() => true) };
    const router = new InputRouter({ canvas, playController, enableDebugOverlay: false });

    router.setLoadingContext(true);
    expect(router.getCurrentContext()).toBe('loading');

    const result = router.handleKeyDown(new KeyboardEvent('keydown', { key: 'w' }));
    expect(result).toBe(true); // blocked
    expect(playController.handleKeyDown).not.toHaveBeenCalled();

    router.destroy();
  });

  it('blocks keyup in loading context', () => {
    const canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    const playController = { handleKeyUp: vi.fn(() => true) };
    const router = new InputRouter({ canvas, playController, enableDebugOverlay: false });

    router.setLoadingContext(true);

    const result = router.handleKeyUp(new KeyboardEvent('keyup', { key: 'w' }));
    expect(result).toBe(true); // blocked
    expect(playController.handleKeyUp).not.toHaveBeenCalled();

    router.destroy();
  });

  it('blocks pointer down in loading context', () => {
    const canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    const playController = { handlePointerDown: vi.fn(() => true) };
    const router = new InputRouter({ canvas, playController, enableDebugOverlay: false });

    router.setLoadingContext(true);

    const event = new MouseEvent('mousedown', { button: 0, bubbles: true });
    Object.defineProperty(event, 'target', { value: canvas });
    const result = router.handlePointerDown(event);
    expect(result).toBe(true); // blocked
    expect(playController.handlePointerDown).not.toHaveBeenCalled();

    router.destroy();
  });

  it('blocks pointer move in loading context', () => {
    const canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    const playController = { handlePointerMove: vi.fn(() => true) };
    const router = new InputRouter({ canvas, playController, enableDebugOverlay: false });

    router.setLoadingContext(true);

    const event = new MouseEvent('mousemove', { bubbles: true });
    Object.defineProperty(event, 'target', { value: canvas });
    const result = router.handlePointerMove(event);
    expect(result).toBe(true); // blocked
    expect(playController.handlePointerMove).not.toHaveBeenCalled();

    router.destroy();
  });

  it('blocks pointer up in loading context', () => {
    const canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    const playController = { handlePointerUp: vi.fn(() => true) };
    const router = new InputRouter({ canvas, playController, enableDebugOverlay: false });

    router.setLoadingContext(true);

    const event = new MouseEvent('mouseup', { button: 0, bubbles: true });
    Object.defineProperty(event, 'target', { value: canvas });
    const result = router.handlePointerUp(event);
    expect(result).toBe(true); // blocked
    expect(playController.handlePointerUp).not.toHaveBeenCalled();

    router.destroy();
  });

  it('blocks double click in loading context', () => {
    const canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    const editorController = { handleDoubleClick: vi.fn(() => true) };
    const router = new InputRouter({ canvas, editorController, enableDebugOverlay: false });

    router.setLoadingContext(true);

    const event = new MouseEvent('dblclick', { button: 0, bubbles: true });
    Object.defineProperty(event, 'target', { value: canvas });
    const result = router.handleDoubleClick(event);
    expect(result).toBe(true); // blocked
    expect(editorController.handleDoubleClick).not.toHaveBeenCalled();

    router.destroy();
  });

  it('blocks wheel in loading context', () => {
    const canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    const playController = { handleWheel: vi.fn(() => true) };
    const router = new InputRouter({ canvas, playController, enableDebugOverlay: false });

    router.setLoadingContext(true);

    const event = new WheelEvent('wheel', { bubbles: true });
    Object.defineProperty(event, 'target', { value: canvas });
    const result = router.handleWheel(event);
    expect(result).toBe(true); // blocked
    expect(playController.handleWheel).not.toHaveBeenCalled();

    router.destroy();
  });

  it('restores previous context when loading ends', () => {
    const canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    const router = new InputRouter({ canvas, enableDebugOverlay: false });

    router.forceMode('play');
    expect(router.getCurrentContext()).toBe('game');

    router.setLoadingContext(true);
    expect(router.getCurrentContext()).toBe('loading');

    router.setLoadingContext(false);
    expect(router.getCurrentContext()).toBe('game');

    router.destroy();
  });

  it('defaults to editor when loading ends with no previous context', () => {
    const canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    const router = new InputRouter({ canvas, enableDebugOverlay: false });

    // Current context is 'editor' by default
    router.setLoadingContext(true);
    expect(router.getCurrentContext()).toBe('loading');

    router.setLoadingContext(false);
    expect(router.getCurrentContext()).toBe('editor');

    router.destroy();
  });
});
