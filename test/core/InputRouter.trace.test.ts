/**
 * The router's per-keydown trace must be OFF by default.
 *
 * `InputRouter.handleKeyDown` logged a line for EVERY WASD keypress (plus one
 * per 50 keys otherwise) and warned for every keystroke that arrived while a
 * text field had focus. Holding W for five seconds is ~25 console lines, and
 * typing a sentence into the dev console is one warning per character — the
 * loudest thing in the console during normal play and during normal chat.
 *
 * The gate is `DiagnosticLogFlags` (default OFF), read at module load, so each
 * case resets the module registry and imports fresh.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setContext } from '../../client/src/1-kernel/core/InputContext';

type RouterModule = typeof import('../../client/src/engine/core/InputRouter');

const ORIGINAL = process.env.INPUT_TRACE_LOG;

async function loadRouter(): Promise<RouterModule> {
  vi.resetModules();
  return import('../../client/src/engine/core/InputRouter');
}

describe('InputRouter keydown trace', () => {
  let canvas: HTMLCanvasElement;

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.INPUT_TRACE_LOG;
    document.body.innerHTML = '';
    canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    setContext('editor');
  });

  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.INPUT_TRACE_LOG;
    else process.env.INPUT_TRACE_LOG = ORIGINAL;
  });

  it('logs nothing for movement keys with no flag set', async () => {
    const { InputRouter } = await loadRouter();
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const router = new InputRouter({ canvas, editorController: {}, enableDebugOverlay: false });

    for (let i = 0; i < 10; i += 1) {
      router.handleKeyDown(new KeyboardEvent('keydown', { key: 'w' }));
    }

    expect(log).not.toHaveBeenCalled();
  });

  it('traces movement keys again with INPUT_TRACE_LOG=1', async () => {
    process.env.INPUT_TRACE_LOG = '1';
    const { InputRouter } = await loadRouter();
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const router = new InputRouter({ canvas, editorController: {}, enableDebugOverlay: false });

    router.handleKeyDown(new KeyboardEvent('keydown', { key: 'w' }));

    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]?.[0])).toContain('[InputRouter.handleKeyDown]');
  });

  it('stays silent when a text field has focus, unless the trace is on', async () => {
    const { InputRouter } = await loadRouter();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const router = new InputRouter({ canvas, editorController: {}, enableDebugOverlay: false });
    const field = document.createElement('input');
    document.body.appendChild(field);
    // `InputRouter.isTypingTarget()` reads `document.activeElement` (it passes no
    // argument to `isTextEntryTarget`), so the field has to hold focus for the
    // block to be reachable at all — otherwise this case passes vacuously.
    field.focus();

    const event = new KeyboardEvent('keydown', { key: 'a' });
    Object.defineProperty(event, 'target', { value: field });
    router.handleKeyDown(event);

    expect(warn).not.toHaveBeenCalled();
  });

  it('warns about the typing-target block again with INPUT_TRACE_LOG=1', async () => {
    process.env.INPUT_TRACE_LOG = '1';
    const { InputRouter } = await loadRouter();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const router = new InputRouter({ canvas, editorController: {}, enableDebugOverlay: false });
    const field = document.createElement('input');
    document.body.appendChild(field);
    field.focus();

    const event = new KeyboardEvent('keydown', { key: 'a' });
    Object.defineProperty(event, 'target', { value: field });
    router.handleKeyDown(event);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('isTypingTarget=true');
  });
});
