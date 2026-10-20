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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DisplayController } from '../../../../client/src/2-systems/render/DisplayController';
import { logEvent } from '@engine/1-kernel/core/public-api';

vi.mock('@engine/1-kernel/core/public-api', () => ({ logEvent: vi.fn() }));

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('DisplayController', () => {
  it('requests fullscreen and logs the required message', async () => {
    const canvas = document.createElement('canvas');
    const request = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(canvas, 'requestFullscreen', { value: request });
    await new DisplayController(canvas).requestFullscreen();
    expect(request).toHaveBeenCalledOnce();
    expect(logEvent).toHaveBeenCalledWith('display.fullscreen_success', expect.any(String));
  });

  it('does not report success when fullscreen is unsupported', async () => {
    const canvas = document.createElement('canvas');
    Object.defineProperty(canvas, 'requestFullscreen', { value: undefined });
    await new DisplayController(canvas).requestFullscreen();
    expect(logEvent).toHaveBeenCalledWith('display.fullscreen_failed', expect.any(String), { reason: 'not_supported' });
  });

  it('preserves rejected fullscreen requests', async () => {
    const canvas = document.createElement('canvas');
    const error = new Error('User gesture required');
    Object.defineProperty(canvas, 'requestFullscreen', { value: vi.fn().mockRejectedValue(error) });
    await expect(new DisplayController(canvas).requestFullscreen()).rejects.toBe(error);
  });

  it('exits document fullscreen without requiring a canvas', async () => {
    const exit = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('document', { querySelector: () => null, exitFullscreen: exit });
    await new DisplayController().exitFullscreen();
    expect(exit).toHaveBeenCalledOnce();
  });

  it('recognizes legacy fullscreen state', () => {
    const controller = new DisplayController(document.createElement('canvas'));
    vi.stubGlobal('document', { webkitFullscreenElement: {} });
    expect(controller.isFullscreen()).toBe(true);
  });

  it('uses screen.orientation with the correct receiver and tracks lock/unlock', async () => {
    const orientation = {
      lock: vi.fn(async function (this: unknown) { expect(this).toBe(orientation); }),
      unlock: vi.fn(function (this: unknown) { expect(this).toBe(orientation); }),
    };
    vi.stubGlobal('screen', { orientation });
    const controller = new DisplayController();
    expect(controller.isOrientationLocked()).toBe(false);
    await controller.lockOrientation('landscape');
    expect(orientation.lock).toHaveBeenCalledWith('landscape');
    expect(controller.isOrientationLocked()).toBe(true);
    await controller.unlockOrientation();
    expect(orientation.unlock).toHaveBeenCalledOnce();
    expect(controller.isOrientationLocked()).toBe(false);
    await controller.lockOrientation();
    expect(orientation.lock).toHaveBeenLastCalledWith('any');
  });

  it('does not mark a rejected orientation lock as active', async () => {
    const error = new Error('Not supported');
    vi.stubGlobal('screen', { orientation: { lock: vi.fn().mockRejectedValue(error) } });
    const controller = new DisplayController();
    await expect(controller.lockOrientation('portrait')).rejects.toBe(error);
    expect(controller.isOrientationLocked()).toBe(false);
  });

  it('tolerates missing browser APIs', async () => {
    vi.stubGlobal('document', undefined);
    vi.stubGlobal('screen', undefined);
    const controller = new DisplayController();
    await controller.requestFullscreen();
    await controller.exitFullscreen();
    await controller.lockOrientation();
    await controller.unlockOrientation();
    expect(controller.isFullscreen()).toBe(false);
    expect(controller.isOrientationLocked()).toBe(false);
  });
});
