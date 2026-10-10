import type { GameLaunchCoordinator } from '@engine/4-runtime/runtime/GameLaunchCoordinator';

interface ModeListenerAdapter {
  registerListener(listener: { onExitPlay?: () => void }): () => void;
}

export class EditorSyncBackListener {
  private readonly unsubscribe: (() => void) | null;

  constructor(modeManager: ModeListenerAdapter | null, gameLaunchCoordinator: GameLaunchCoordinator) {
    this.unsubscribe = modeManager?.registerListener({
      onExitPlay: () => {
        gameLaunchCoordinator.onExitPlayMode();
      },
    }) ?? null;
  }

  destroy(): void {
    this.unsubscribe?.();
  }
}