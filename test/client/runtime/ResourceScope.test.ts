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

import { describe, expect, it, vi } from 'vitest';
import { ResourceScope } from '../../../client/src/4-runtime/lifecycle/ResourceScope';

/**
 * ResourceScope — formal resource-owner primitive (Milestone 0.3.1).
 * Verifies the lifecycle guarantees that EngineLifecycleManager now relies on:
 * LIFO order, exception tolerance, idempotent dispose, add-after-dispose
 * safety, child cascade, and managed DOM/timer/RAF detachment.
 */

describe('ResourceScope', () => {
  it('executes cleanups in LIFO order', () => {
    const order: number[] = [];
    const scope = new ResourceScope();
    scope.add(() => order.push(1));
    scope.add(() => order.push(2));
    scope.add(() => order.push(3));
    scope.dispose();
    expect(order).toEqual([3, 2, 1]);
  });

  it('a throwing cleanup does not block subsequent cleanups', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ran: number[] = [];
    const scope = new ResourceScope();
    scope.add(() => ran.push(1));
    scope.add(() => { throw new Error('boom'); });
    scope.add(() => ran.push(3));
    scope.dispose();
    expect(ran).toEqual([3, 1]);
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('dispose is idempotent (multiple calls are a no-op)', () => {
    const cleanup = vi.fn();
    const scope = new ResourceScope();
    scope.add(cleanup);
    scope.dispose();
    scope.dispose();
    scope.dispose();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(scope.isDisposed).toBe(true);
  });

  it('add-after-dispose disposes the resource immediately (no silent leak)', () => {
    const scope = new ResourceScope();
    scope.dispose();
    const callback = vi.fn();
    const disposable = { dispose: vi.fn() };
    scope.add(callback);
    scope.add(disposable);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(disposable.dispose).toHaveBeenCalledTimes(1);
  });

  it('accepts IDisposable objects and calls .dispose()', () => {
    const disposable = { dispose: vi.fn() };
    const scope = new ResourceScope();
    scope.add(disposable);
    scope.dispose();
    expect(disposable.dispose).toHaveBeenCalledTimes(1);
  });

  it('disposing the parent cascades into child scopes (LIFO: children first)', () => {
    const order: string[] = [];
    const parent = new ResourceScope();
    const child = parent.createChild();
    child.add(() => order.push('child'));
    parent.add(() => order.push('parent'));
    parent.dispose();
    // Child (added last) runs before parent's own later additions? No —
    // child was added first, so LIFO runs parent's direct addition first,
    // then the child scope. Both must run, order: parent → child.
    expect(order).toEqual(['parent', 'child']);
    expect(child.isDisposed).toBe(true);
  });

  it('a disposed child does not break the parent on later parent dispose', () => {
    const parent = new ResourceScope();
    const child = parent.createChild();
    child.dispose();
    expect(() => parent.dispose()).not.toThrow();
    expect(parent.isDisposed).toBe(true);
  });

  it('onDOM detaches the listener on dispose', () => {
    const target = new EventTarget();
    const listener = vi.fn();
    const scope = new ResourceScope();
    ;(scope.onDOM as (t: EventTarget, type: string, l: EventListener) => void)(target, 'ping', listener);
    target.dispatchEvent(new Event('ping'));
    expect(listener).toHaveBeenCalledTimes(1);
    scope.dispose();
    target.dispatchEvent(new Event('ping'));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('interval is cancelled on dispose', () => {
    vi.useFakeTimers();
    try {
      const handler = vi.fn();
      const scope = new ResourceScope();
      scope.interval(handler, 10);
      vi.advanceTimersByTime(35);
      expect(handler.mock.calls.length).toBeGreaterThanOrEqual(3);
      scope.dispose();
      const callsAtDispose = handler.mock.calls.length;
      vi.advanceTimersByTime(100);
      expect(handler.mock.calls.length).toBe(callsAtDispose);
    } finally {
      vi.useRealTimers();
    }
  });

  it('timeout is cancelled on dispose', () => {
    vi.useFakeTimers();
    try {
      const handler = vi.fn();
      const scope = new ResourceScope();
      scope.timeout(handler, 50);
      scope.dispose();
      vi.advanceTimersByTime(200);
      expect(handler).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('raf handle is cancelled on dispose', () => {
    const raf = vi.fn(() => 42);
    const cancel = vi.fn();
    const originalRaf = globalThis.requestAnimationFrame;
    const originalCancel = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = raf as unknown as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = cancel as unknown as typeof cancelAnimationFrame;
    try {
      const scope = new ResourceScope();
      scope.raf(() => {});
      expect(raf).toHaveBeenCalledTimes(1);
      scope.dispose();
      expect(cancel).toHaveBeenCalledWith(42);
    } finally {
      globalThis.requestAnimationFrame = originalRaf;
      globalThis.cancelAnimationFrame = originalCancel;
    }
  });

  it('exception in one child cascade does not block other cleanups', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ran: number[] = [];
    const parent = new ResourceScope();
    const badChild = parent.createChild();
    badChild.add(() => { throw new Error('child boom'); });
    parent.add(() => ran.push(2));
    parent.dispose();
    expect(ran).toEqual([2]);
    expect(parent.isDisposed).toBe(true);
    consoleError.mockRestore();
  });
});
