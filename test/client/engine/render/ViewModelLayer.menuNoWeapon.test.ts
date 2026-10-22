// @vitest-environment happy-dom
//
// Guard: the main menu must never draw the player's held weapon.
//
// The engine keeps rendering while the menu is up (the menu is a DOM overlay
// over a live 3D frame), and the first-person pass runs on every one of those
// frames. The weapon's own `visible` flag is re-asserted every frame by the
// weapon system from the toolbar's active slot, and the toolbar keeps its slots
// when a session ends — so without this gate a player who had a pistol in the
// hotbar came back to the main menu and found the pistol in the bottom-left.
//
// The assertion is on the DRAW (whether `renderer.render` is called with the
// viewmodel scene), not on a flag: a pass that reports "the weapon is visible"
// while the menu is up is exactly the bug.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

import { addToViewModelLayer, renderViewModelLayer, viewModelScene } from '@engine/2-systems/render/ViewModelLayer';
import { setContext } from '@engine/1-kernel/core/public-api';

function fakeRenderer() {
  return {
    autoClear: true,
    clearDepth: vi.fn(),
    render: vi.fn(),
  } as unknown as THREE.WebGLRenderer & { autoClear: boolean; render: ReturnType<typeof vi.fn> };
}

describe('viewmodel layer draws nothing while the front end owns the screen', () => {
  beforeEach(() => {
    for (const child of [...viewModelScene.children]) {
      if (!(child as any).isLight) viewModelScene.remove(child);
    }
    vi.clearAllMocks();
  });

  it('does NOT render the weapon when the input context is "ui" (main menu)', () => {
    setContext('ui');
    const renderer = fakeRenderer();
    addToViewModelLayer(new THREE.Object3D());
    const root = viewModelScene.children[viewModelScene.children.length - 1];
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1));
    mesh.visible = true;
    root.add(mesh);

    renderViewModelLayer(renderer, new THREE.PerspectiveCamera(70, 1.6, 0.1, 5000), null);

    expect(renderer.render).not.toHaveBeenCalled();
  });

  it('DOES render the weapon when the input context is "game"', () => {
    setContext('game');
    const renderer = fakeRenderer();
    addToViewModelLayer(new THREE.Object3D());
    const root = viewModelScene.children[viewModelScene.children.length - 1];
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1));
    mesh.visible = true;
    root.add(mesh);

    renderViewModelLayer(renderer, new THREE.PerspectiveCamera(70, 1.6, 0.1, 5000), null);

    expect(renderer.render).toHaveBeenCalled();
  });
});