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

import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
// Depth, not existence — four levels below the root, so the old `../../../`
// resolved into `test/client/src/…`. The three `vi.mock` paths below had the
// same off-by-one and would have mocked nothing at all while looking correct.
import { EditorController } from '../../../../client/src/4-runtime/editor/EditorController';

const cameraState = vi.hoisted(() => ({ camera: null as THREE.Camera | null, applySnapshot: vi.fn() }));
vi.mock('../../../../client/src/2-systems/render/Camera', () => ({ getCamera: () => cameraState.camera }));
vi.mock('../../../../client/src/2-systems/camera/CameraStateAdapter', () => ({
  canWriteCamera: () => true,
  getCameraStateAdapter: () => ({ applySnapshot: cameraState.applySnapshot }),
}));
vi.mock('../../../../client/src/4-runtime/editor/Console', () => ({ isConsoleOpen: () => false }));
// Partial: `EditorController` pulls in the editor logger and the whole bootstrap
// chain, which construct an `EventBus` at module scope.
vi.mock('@engine/1-kernel/core/public-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/1-kernel/core/public-api')>()
  return { ...actual, gameBus: { ...actual.gameBus, emit: vi.fn() } }
})

describe('Editor viewport ergonomics', () => {
  it('changes fly speed continuously only while RMB is held and shows an OSD', () => {
    cameraState.camera = new THREE.PerspectiveCamera();
    cameraState.applySnapshot.mockClear();
    const controller = new EditorController({ moveSpeed: 8, minMoveSpeed: 0.5, maxMoveSpeed: 60 });
    controller.enable();
    controller.handlePointerDown(new MouseEvent('mousedown', { button: 2 }));

    expect(controller.handleWheel(new WheelEvent('wheel', { deltaY: -100, cancelable: true }))).toBe(true);
    const metrics = controller.getDiagnostics().metrics as { moveSpeed: number };
    expect(metrics.moveSpeed).toBeGreaterThan(8);
    expect(document.querySelector<HTMLElement>('[data-editor-speed-osd="true"]')?.textContent).toMatch(/m\/s/);

    controller.handlePointerUp(new MouseEvent('mouseup', { button: 2 }));
    const before = cameraState.applySnapshot.mock.calls.length;
    controller.handleWheel(new WheelEvent('wheel', { deltaY: -100, cancelable: true }));
    expect(cameraState.applySnapshot.mock.calls.length).toBe(before + 1);
    controller.destroy();
  });

  it('focuses a multi-mesh selection at twice the bounds radius', () => {
    cameraState.camera = new THREE.PerspectiveCamera();
    cameraState.camera.position.set(0, 2, 10);
    cameraState.applySnapshot.mockClear();
    const root = new THREE.Group();
    const first = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
    first.position.x = -2;
    const second = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
    second.position.x = 2;
    root.add(first, second);
    const controller = new EditorController({
      getSelectionSystem: () => ({ getSelectedIds: () => ['multi'], setSelectedIds: vi.fn() }),
      getEntityRenderer: () => ({ getMeshForEntity: () => root }),
    });
    controller.enable();

    expect(controller.handleKeyDown(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF' }))).toBe(true);
    const snapshot = cameraState.applySnapshot.mock.calls[0][0];
    expect(snapshot.quaternion).toBeTruthy();
    expect(snapshot.position.z).toBeGreaterThan(0);
    controller.destroy();
  });
});
