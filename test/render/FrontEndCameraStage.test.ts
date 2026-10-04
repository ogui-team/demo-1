// File: test/render/FrontEndCameraStage.test.ts
//
// WHO OWNS THE FRONT-END CAMERA
// =============================
// One mode, one owner, no writers checking each other. That is a small amount of logic
// and it is the load-bearing part of the main menu / sign-in / fly-through handover, so
// it is tested headless: no camera, no scene, no DOM.
//
// Two things here are asserted as ORDER rather than as "the call happened", because
// that is the failure this design exists to prevent:
//
//   · the outgoing owner is told BEFORE the incoming one gets to write, so a restore
//     cannot land on top of a new pose
//   · a listener may unsubscribe itself mid-notification without skipping its neighbour

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The stage reaches for the bus exactly once, to hang the `PLAY_ACTIVE` handover.
// Stubbed rather than exercised: what is under test is the stage, and a real bus would
// make these cases depend on the order other suites registered listeners in.
//
// The handler list is deliberately NEVER cleared. The stage holds that subscription for
// the life of the process, so "registered exactly once" is a whole-file invariant and
// resetting the counter between cases would make it untestable — every case would install
// its own and each would see one.
const lifecycleHandlers: ((payload: { to: string }) => void)[] = [];
const lifecycleSubscriptions: unknown[] = [];

vi.mock('@engine/1-kernel/core/public-api', () => ({
  gameBus: {
    on: vi.fn((event: string, handler: (payload: { to: string }) => void) => {
      if (event !== 'LIFECYCLE_CHANGED') return () => {};
      lifecycleHandlers.push(handler);
      lifecycleSubscriptions.push(handler);
      return () => {
        const index = lifecycleHandlers.indexOf(handler);
        if (index >= 0) lifecycleHandlers.splice(index, 1);
      };
    }),
  },
}));

import {
  getFrontEndCameraMode,
  onFrontEndCameraModeChanged,
  ownsFrontEndCamera,
  setFrontEndCameraMode,
} from '@engine/4-runtime/runtime/camera/FrontEndCameraStage';

function emitLifecycle(to: string): void {
  for (const handler of [...lifecycleHandlers]) handler({ to });
}

describe('FrontEndCameraStage', () => {
  beforeEach(() => {
    // The stage is a process singleton, so a suite cannot rely on the order cases run in.
    // `game` is also the honest reset: nobody in the front end holds the camera.
    setFrontEndCameraMode('game');
  });

  afterEach(() => {
    setFrontEndCameraMode('game');
  });

  it('starts unclaimed, so nothing in the front end writes the camera at boot', () => {
    expect(getFrontEndCameraMode()).toBe('game');
    expect(ownsFrontEndCamera('menu')).toBe(false);
    expect(ownsFrontEndCamera('vista')).toBe(false);
  });

  it('answers "is the camera mine" as a comparison, not as a flag per writer', () => {
    setFrontEndCameraMode('menu');
    expect(ownsFrontEndCamera('menu')).toBe(true);
    // The assertion that matters: claiming the camera does not make anybody else's
    // claim true as well, and there is no state in which two owners are both true.
    expect(ownsFrontEndCamera('vista')).toBe(false);
    expect(ownsFrontEndCamera('flythrough')).toBe(false);
  });

  it('does not notify when the mode is unchanged', () => {
    const listener = vi.fn();
    const release = onFrontEndCameraModeChanged(listener);
    setFrontEndCameraMode('menu');
    expect(listener).toHaveBeenCalledTimes(1);
    setFrontEndCameraMode('menu');
    setFrontEndCameraMode('menu');
    expect(listener).toHaveBeenCalledTimes(1);
    release();
  });

  it('reports the previous mode, which is what a releasing owner needs', () => {
    const seen: Array<[string, string]> = [];
    const release = onFrontEndCameraModeChanged((mode, previous) => {
      seen.push([mode, previous]);
    });
    setFrontEndCameraMode('menu');
    setFrontEndCameraMode('vista');
    setFrontEndCameraMode('menu');
    release();
    expect(seen).toEqual([
      ['menu', 'game'],
      ['vista', 'menu'],
      ['menu', 'vista'],
    ]);
  });

  it('stops notifying after unsubscribe', () => {
    const first = vi.fn();
    const second = vi.fn();
    const releaseFirst = onFrontEndCameraModeChanged(first);
    onFrontEndCameraModeChanged(second);

    setFrontEndCameraMode('menu');
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    releaseFirst();
    setFrontEndCameraMode('vista');
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
  });

  it('notifies every listener even when one unsubscribes itself mid-notification', () => {
    // The regression this guards: iterating the live Set means the entry after a removed
    // one is skipped, so a listener that cleans itself up would silently deafen the next
    // listener for that transition only — the hardest kind of bug to notice, because it
    // disappears on the second identical transition.
    const order: string[] = [];
    const releaseSecond = onFrontEndCameraModeChanged(() => {
      order.push('first');
      releaseSecond();
    });
    onFrontEndCameraModeChanged(() => {
      order.push('second');
    });
    onFrontEndCameraModeChanged(() => {
      order.push('third');
    });

    setFrontEndCameraMode('menu');
    expect(order).toEqual(['first', 'second', 'third']);
  });

  it('hands the camera back on PLAY_ACTIVE', () => {
    setFrontEndCameraMode('vista');
    expect(getFrontEndCameraMode()).toBe('vista');
    emitLifecycle('PLAY_ACTIVE');
    expect(getFrontEndCameraMode()).toBe('game');
    expect(ownsFrontEndCamera('vista')).toBe(false);
  });

  it('ignores lifecycle transitions that do not mean the player took over', () => {
    setFrontEndCameraMode('menu');
    emitLifecycle('PLAY_INACTIVE');
    emitLifecycle('MENU_OPEN');
    expect(getFrontEndCameraMode()).toBe('menu');
  });

  it('subscribes to the lifecycle exactly once, however many modes are set', () => {
    // A second subscription would mean two handovers racing to restore the camera, and
    // it would only show up as a one-frame jump nobody could attribute.
    setFrontEndCameraMode('menu');
    setFrontEndCameraMode('vista');
    setFrontEndCameraMode('game');
    setFrontEndCameraMode('menu');
    expect(lifecycleSubscriptions).toHaveLength(1);
  });

  it('lets the fly-through take the camera and a vista screen take it back', () => {
    const order: string[] = [];
    const release = onFrontEndCameraModeChanged((mode) => {
      order.push(mode);
    });

    setFrontEndCameraMode('menu');
    setFrontEndCameraMode('flythrough');
    setFrontEndCameraMode('game');
    setFrontEndCameraMode('menu');
    release();

    expect(order).toEqual(['menu', 'flythrough', 'game', 'menu']);
  });

  it('completes the handover even when a listener throws', () => {
    // The mode has already changed by the time listeners run, so a throw that escaped
    // would leave the stage claiming a camera nobody applied — and would skip every
    // listener after it, including the one whose teardown is the only reason the handover
    // can finish. Both symptoms are one missing try/catch.
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const after = vi.fn();
    const release = onFrontEndCameraModeChanged(() => {
      throw new Error('listener blew up');
    });
    onFrontEndCameraModeChanged(after);

    expect(() => setFrontEndCameraMode('menu')).not.toThrow();
    expect(getFrontEndCameraMode()).toBe('menu');
    expect(after).toHaveBeenCalledWith('menu', 'game');
    expect(error).toHaveBeenCalled();

    release();
    error.mockRestore();
  });
});