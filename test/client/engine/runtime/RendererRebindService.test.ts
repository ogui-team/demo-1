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
import type * as THREE from 'three';
import { DEFAULT_SCENE_ROOT_ID, EDITOR_VIEWPORT_ID, PLAY_VIEWPORT_ID, RendererRebindService } from '@engine/4-runtime/runtime/RendererRebindService';

describe('RendererRebindService viewport resizing', () => {
  let notify: () => void;
  let host: HTMLElement;
  let width: number;
  let height: number;
  let service: RendererRebindService;
  const observe = vi.fn();
  const disconnect = vi.fn();
  const setSize = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    width = 620;
    height = 580;
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { notify = callback; }
      observe = observe;
      disconnect = disconnect;
    });
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
      callback(0);
      return 0;
    });
    host = document.createElement('div');
    host.id = EDITOR_VIEWPORT_ID;
    document.body.appendChild(host);
    vi.spyOn(host, 'getBoundingClientRect').mockImplementation(() => ({ width, height }) as DOMRect);
    service = new RendererRebindService({
      getScene: () => ({ name: DEFAULT_SCENE_ROOT_ID }) as THREE.Scene,
      getRenderer: () => renderer,
    });
    const renderer = { domElement: document.createElement('canvas'), setSize } as unknown as THREE.WebGLRenderer;
  });

  afterEach(() => {
    service.dispose();
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('updates the backbuffer when the dock host changes size', async () => {
    await service.bindSceneRootToViewport(DEFAULT_SCENE_ROOT_ID, EDITOR_VIEWPORT_ID);
    expect(observe).toHaveBeenCalledWith(host);
    expect(setSize).toHaveBeenLastCalledWith(620, 580, false);
    width = 810;
    height = 640;
    notify();
    expect(setSize).toHaveBeenLastCalledWith(810, 640, false);
  });

  it('clamps a collapsed host and recovers when it expands', async () => {
    await service.bindSceneRootToViewport(DEFAULT_SCENE_ROOT_ID, EDITOR_VIEWPORT_ID);
    width = 0;
    height = 0;
    notify();
    expect(setSize).toHaveBeenLastCalledWith(1, 1, false);
    width = 500;
    height = 400;
    notify();
    expect(setSize).toHaveBeenLastCalledWith(500, 400, false);
  });

  it('disconnects in play mode and observes again on returning to editor', async () => {
    await service.bindSceneRootToViewport(DEFAULT_SCENE_ROOT_ID, EDITOR_VIEWPORT_ID);
    disconnect.mockClear();
    await service.bindSceneRootToViewport(DEFAULT_SCENE_ROOT_ID, PLAY_VIEWPORT_ID);
    expect(disconnect).toHaveBeenCalledOnce();
    expect(setSize).toHaveBeenLastCalledWith(window.innerWidth, window.innerHeight, false);
    await service.bindSceneRootToViewport(DEFAULT_SCENE_ROOT_ID, EDITOR_VIEWPORT_ID);
    expect(observe).toHaveBeenCalledTimes(2);
  });

  it('disconnects on disposal and ignores late observer callbacks', async () => {
    await service.bindSceneRootToViewport(DEFAULT_SCENE_ROOT_ID, EDITOR_VIEWPORT_ID);
    disconnect.mockClear();
    service.dispose();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(service.getActiveBinding()).toBeNull();
    setSize.mockClear();
    notify();
    expect(setSize).not.toHaveBeenCalled();
  });

  it('still binds when ResizeObserver is unavailable', async () => {
    vi.stubGlobal('ResizeObserver', undefined);
    await expect(service.bindSceneRootToViewport(DEFAULT_SCENE_ROOT_ID, EDITOR_VIEWPORT_ID)).resolves.toBe(true);
    expect(setSize).toHaveBeenLastCalledWith(620, 580, false);
    expect(observe).not.toHaveBeenCalled();
  });
});
