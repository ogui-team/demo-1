import { afterEach, describe, expect, it, vi } from 'vitest';
import { shouldSuppressRepeatedEditorCommand, UICompositionCoordinator } from '../../../../client/src/4-runtime/ui/UICompositionCoordinator';
import { DEFAULT_SCENE_ROOT_ID, PLAY_VIEWPORT_ID } from '../../../../client/src/4-runtime/runtime/RendererRebindService';

describe('UICompositionCoordinator play capture handoff', () => {
  afterEach(() => document.body.replaceChildren());

  it('classifies repeated editor commands separately from normal keypresses', () => {
    expect(shouldSuppressRepeatedEditorCommand(
      new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, repeat: true }),
    )).toBe(true)
    expect(shouldSuppressRepeatedEditorCommand(
      new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }),
    )).toBe(false)
    expect(shouldSuppressRepeatedEditorCommand(
      new KeyboardEvent('keydown', { key: 'w', repeat: true }),
    )).toBe(false)
  })

  it('captures after reparenting in the initiating turn, but waits for layout before launch', async () => {
    const host = document.createElement('div');
    const canvas = document.createElement('canvas');
    host.appendChild(canvas);
    document.body.appendChild(host);
    let finishLayout!: (ready: boolean) => void;
    const layoutReady = new Promise<boolean>((resolve) => { finishLayout = resolve; });
    const bind = vi.fn(() => {
      document.body.appendChild(canvas);
      return layoutReady;
    });
    const capture = vi.fn(() => {
      expect(canvas.parentElement).toBe(document.body);
      canvas.tabIndex = 0;
      canvas.focus();
    });
    const launch = vi.fn();
    // Exercise the transition without constructing unrelated menus and docks.
    const coordinator = Object.create(UICompositionCoordinator.prototype) as any;
    coordinator.config = {
      keyboard: { isInGame: () => false, requestPlayPointerCapture: capture },
      rendererRebind: { bindSceneRootToViewport: bind },
      mainMenu: { log: vi.fn(), onFreeplay: launch },
      dockLayout: { setEditorMode: vi.fn() },
    };
    coordinator.transitionGuard = { isActive: () => false, arm: vi.fn(), releaseInputLock: vi.fn() };
    coordinator.isMenuVisible = () => false;
    coordinator.hide = vi.fn();

    const transition = coordinator.toggleEditorPlay();
    expect(bind).toHaveBeenCalledWith(DEFAULT_SCENE_ROOT_ID, PLAY_VIEWPORT_ID);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(coordinator.hide).toHaveBeenCalledTimes(1);
    expect(coordinator.hide.mock.invocationCallOrder[0]).toBeLessThan(capture.mock.invocationCallOrder[0]);
    expect(document.activeElement).toBe(canvas);
    expect(launch).not.toHaveBeenCalled();
    expect(coordinator.transitionGuard.releaseInputLock).not.toHaveBeenCalled();

    finishLayout(true);
    await transition;
    expect(launch).toHaveBeenCalledWith(true);
    expect(coordinator.transitionGuard.releaseInputLock).toHaveBeenCalledTimes(1);
  });
});
