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

/**
 * BUG-001: the keylistener bootstrap must survive a facade that has not
 * registered yet.
 *
 * The reported crash was `Engine.getEngineController is not a function` from a
 * keyDown handler. Verified in source before fixing: no keydown listener in the
 * live input chain calls `Engine.getEngineController()` itself — every call site
 * in a routed handler is optional-chained, and the window-level listeners
 * target unrelated surfaces. What DOES exist is the shape the message
 * describes: `bootstrapInputStack.ts` reads the facade namespace directly, and
 * an `import * as Engine` namespace can be missing a binding when the module is
 * evaluated inside a webpack import cycle (`Engine.ts` re-exports
 * `EngineRuntimeApi` with `export *`, and those re-exports only exist once that
 * module has executed). The direct call then throws inside the bootstrap that
 * installs every window key listener, so the first keypress afterwards crashes
 * and nothing routes.
 *
 * This locks the degradation: with `getEngineController` (and the two facade
 * reads before it) absent from the namespace, the stack still constructs and
 * binds — the two `if (engineController)` guards already handle `null`, and the
 * optional call is what gets them there instead of a TypeError.
 *
 * Mutation-checked: restoring the direct call at either facade read fails the
 * first case with `Engine.getEngineController is not a function`.
 */

import { describe, expect, it, vi } from 'vitest';
import { setContext } from '@engine/1-kernel/core/InputContext';

// The facade namespace, minus the three accessors `bootstrapGameplayInputStack`
// reaches for before it knows the core has booted. `undefined` rather than
// `delete` because that is literally what a webpack namespace looks like while
// a cycle is unresolved: the star re-exports in `Engine.ts` are defined when
// `EngineRuntimeApi` executes, so a module evaluated before that sees the key
// absent — i.e. reading it as `undefined`, not a throwing getter. Everything
// else stays real, so the rest of the stack exercises the real modules.
vi.mock('@engine/4-runtime/runtime/foundation/Engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/4-runtime/runtime/foundation/Engine')>();
  return {
    ...actual,
    getEngineController: undefined,
    getPlayController: undefined,
    getInputRouter: undefined,
  };
});

vi.mock('@engine/4-runtime/runtime/foundation/PlayController', () => ({
  PlayController: class {
    enable = vi.fn();
    disable = vi.fn();
    releasePointerLock = vi.fn();
    setScene = vi.fn();
  },
}));

vi.mock('@engine/2-systems/render/Camera', () => ({ getCamera: () => null }));
vi.mock('@engine/2-systems/camera/CameraStateAdapter', () => ({
  canWriteCamera: () => false,
  getCameraStateAdapter: () => null,
}));
vi.mock('@engine/4-runtime/editor/Console', () => ({ isConsoleOpen: () => false }));

describe('bootstrapGameplayInputStack with a facade that has not registered', () => {
  it('constructs and binds the input stack instead of throwing', async () => {
    const { bootstrapGameplayInputStack } = await import('@engine/4-runtime/runtime/bootstrap/bootstrapInputStack');
    setContext('editor');

    const canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    const teardown: Array<() => void> = [];

    let stack: ReturnType<typeof import('@engine/4-runtime/runtime/bootstrap/bootstrapInputStack').bootstrapGameplayInputStack> | undefined;
    expect(() => {
      stack = bootstrapGameplayInputStack({ canvas, teardown: { register: (cb) => teardown.push(cb) } });
    }).not.toThrow();

    // The point of the guard: the editor controller and the router exist, so
    // WASD and the F-keys have somewhere to go even though the EngineController
    // is not registered yet.
    expect(stack?.editorController).toBeTruthy();
    expect(stack?.inputRouter).toBeTruthy();

    // And a real keypress routes through it rather than crashing.
    const routed = vi.fn(() => true);
    (stack?.editorController as unknown as { handleKeyDown?: (e: KeyboardEvent) => void }).handleKeyDown = routed;
    stack?.inputRouter.handleKeyDown(new KeyboardEvent('keydown', { key: 'w' }));
    expect(routed).toHaveBeenCalledTimes(1);

    teardown.reverse().forEach((cb) => cb());
    canvas.remove();
  });
});
