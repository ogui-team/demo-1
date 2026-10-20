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
import { TeardownRegistry } from '../../../client/src/1-kernel/core/TeardownRegistry';

describe('Bootstrap lifecycle guardrails', () => {
  it('removes registered window listeners and disposes phase-owned systems through the teardown registry', () => {
    const registry = new TeardownRegistry();
    const removeEventListener = vi.fn();
    const addEventListener = vi.fn((event: string, handler: EventListener) => {
      registry.register(() => removeEventListener(event, handler));
    });

    const windowMock = {
      addEventListener,
      removeEventListener,
    } as unknown as Window;

    const phase3System = {
      dispose: vi.fn(),
    };
    const phase5System = {
      teardown: vi.fn(),
    };
    const onKeyDown = vi.fn();

    function bootstrapPhase3(): void {
      registry.register(phase3System);
    }

    function bootstrapPhase4(): void {
      windowMock.addEventListener('keydown', onKeyDown as unknown as EventListener);
    }

    function bootstrapPhase5(): void {
      registry.register(phase5System);
    }

    bootstrapPhase3();
    bootstrapPhase4();
    bootstrapPhase5();
    expect(registry.size).toBe(3);

    registry.dispose();

    expect(removeEventListener).toHaveBeenCalledTimes(1);
    expect(removeEventListener).toHaveBeenCalledWith('keydown', onKeyDown);
    expect(phase3System.dispose).toHaveBeenCalledTimes(1);
    expect(phase5System.teardown).toHaveBeenCalledTimes(1);
    expect(registry.size).toBe(0);
  });
});
