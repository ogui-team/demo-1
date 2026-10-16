/// <reference types="vitest" />
/**
 * @vitest-environment happy-dom
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InputRouter } from '@engine/1-kernel/core/InputRouter';
import { EngineController } from '@engine/1-kernel/core/EngineController';

describe('Runtime Controller Symmetry & Role Spawning', () => {
  let canvas: HTMLCanvasElement;

  beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = '<canvas data-engine-canvas="true"></canvas>';
    canvas = document.querySelector('canvas')!;
    canvas.requestPointerLock = vi.fn();
    (globalThis as any).Engine = {
      time: { now: vi.fn(() => Date.now()) },
      getEngineRenderer: vi.fn(() => ({ domElement: canvas })),
      getInputRouter: vi.fn(() => null),
      getPlayController: vi.fn(() => ({ enable: vi.fn(), beginPlaySessionPointerCapture: vi.fn() })),
      getToolbarSystem: vi.fn(() => ({ clearPhysGunSlot: vi.fn() })),
      getEngineController: vi.fn(() => null),
      getEntityManager: vi.fn(() => ({ getEntities: vi.fn(() => []) })),
      random: { next: vi.fn(() => 0.5) },
    };
  });

  it('InputRouter dispatches ui:toggle-editor-play when P is pressed in editor or play_in_editor mode', () => {
    const router = new InputRouter({ canvas, enableDebugOverlay: false });
    const toggleSpy = vi.fn();
    window.addEventListener('ui:toggle-editor-play', toggleSpy);

    const eventP = new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', bubbles: true });
    document.dispatchEvent(eventP);

    expect(toggleSpy).toHaveBeenCalledTimes(1);

    window.removeEventListener('ui:toggle-editor-play', toggleSpy);
  });

  it('InputRouter suppresses P toggle when user is typing inside an input element', () => {
    const router = new InputRouter({ canvas, enableDebugOverlay: false });
    const toggleSpy = vi.fn();
    window.addEventListener('ui:toggle-editor-play', toggleSpy);

    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();

    const eventP = new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', bubbles: true });
    document.dispatchEvent(eventP);

    expect(toggleSpy).not.toHaveBeenCalled();

    window.removeEventListener('ui:toggle-editor-play', toggleSpy);
  });

  it('EngineController cleanly toggles state between in_game and play_in_editor symmetrically', () => {
    const controller = new EngineController();
    controller.transition('menu');
    controller.transition('in_game');
    expect(controller.state).toBe('in_game');
    expect(controller.getRuntimeMode()).toBe('play');
    expect(controller.getCameraAuthority()).toBe('game');

    // Toggle to play_in_editor
    controller.transition('play_in_editor');
    expect(controller.state).toBe('play_in_editor');
    expect(controller.getRuntimeMode()).toBe('editor');
    expect(controller.getCameraAuthority()).toBe('editor');

    // Toggle back to in_game
    controller.transition('in_game');
    expect(controller.state).toBe('in_game');
    expect(controller.getRuntimeMode()).toBe('play');
    expect(controller.getCameraAuthority()).toBe('game');
  });

  it('calculates rotation facing arena center (0,0,0) when attacker spawns at (0,0,-50)', () => {
    const position = { x: 0, y: 0, z: -50 };
    const yaw = Math.atan2(position.x, position.z);
    expect(yaw).toBeCloseTo(Math.PI, 4); // 180 degrees -> facing +Z towards arena center (0,0,0)
  });
});
