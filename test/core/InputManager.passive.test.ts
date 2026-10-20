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

/// <reference types="vitest" />

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { InputManager } from '@engine/1-kernel/core/InputManager';
import { InputRouter } from '@engine/1-kernel/core/InputRouter';

describe('InputManager passive listeners (M1)', () => {
  let addSpy: any;
  let removeSpy: any;
  beforeEach(() => {
    addSpy = vi.spyOn(window, 'addEventListener');
    removeSpy = vi.spyOn(window, 'removeEventListener');
  });
  afterEach(() => {
    addSpy.mockRestore();
    removeSpy.mockRestore();
  });

  it('registers contextmenu listener as non-passive (preventDefault must work)', () => {
    const router = new InputRouter({} as any);
    const manager = new InputManager(router);
    manager.enable();
    const ctxCalls = addSpy.mock.calls.filter((c: any[]) => c[0] === 'contextmenu');
    expect(ctxCalls.length).toBe(1);
    const opts = ctxCalls[0][2];
    expect(opts).toMatchObject({ passive: false });
    manager.disable();
  });

  it('registers pointermove listener as non-passive (handler may preventDefault)', () => {
    const router = new InputRouter({} as any);
    const manager = new InputManager(router);
    manager.enable();
    const moveCalls = addSpy.mock.calls.filter((c: any[]) => c[0] === 'pointermove');
    expect(moveCalls.length).toBe(1);
    const opts = moveCalls[0][2];
    expect(opts).toMatchObject({ passive: false });
    manager.disable();
  });

  it('registers wheel listener as non-passive', () => {
    const router = new InputRouter({} as any);
    const manager = new InputManager(router);
    manager.enable();
    const wheelCalls = addSpy.mock.calls.filter((c: any[]) => c[0] === 'wheel');
    expect(wheelCalls.length).toBe(1);
    const opts = wheelCalls[0][2];
    expect(opts).toMatchObject({ passive: false });
    manager.disable();
  });
});
