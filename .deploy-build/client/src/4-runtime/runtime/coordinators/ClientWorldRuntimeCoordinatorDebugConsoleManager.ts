import {
  createDebugConsoleOverlay,
  renderDebugButtonStates,
  updateDebugConsoleStatus,
} from './ClientWorldRuntimeCoordinatorDebugOverlay';

export interface DebugConsoleManagerActionCallbacks {
  onToggleServerReconciliation: () => string;
  onToggleVisualCorrection: () => string;
  onToggleReconciliationOverride: () => string;
  onEquipFireball: () => string;
  onDropFireball: () => string;
  onSpawnFireballWeapon: () => string;
}

export interface DebugConsoleManagerStateProvider {
  isServerReconciliationEnabled(): boolean;
  isVisualCorrectionEnabled(): boolean;
  isReconciliationOverrideEnabled(): boolean;
}

export interface ClientDebugConsoleManager {
  toggle(): void;
  destroy(): void;
  setStatus(message: string): void;
  updateButtonStates(): void;
  isOpen(): boolean;
}

export function createClientDebugConsoleManager(
  callbacks: DebugConsoleManagerActionCallbacks,
  stateProvider: DebugConsoleManagerStateProvider,
  initialStatus = 'Press F to cast once equipped.',
): ClientDebugConsoleManager {
  let overlayElements:
    | {
        overlay: HTMLElement;
        reconciliationButton: HTMLButtonElement;
        correctionButton: HTMLButtonElement;
        overrideButton: HTMLButtonElement;
        statusElement: HTMLElement;
      }
    | null = null;

  const renderStates = (): void => {
    if (!overlayElements) return;
    renderDebugButtonStates(overlayElements.reconciliationButton, overlayElements.correctionButton, overlayElements.overrideButton, {
      reconciliationEnabled: stateProvider.isServerReconciliationEnabled(),
      correctionEnabled: stateProvider.isVisualCorrectionEnabled(),
      overrideEnabled: stateProvider.isReconciliationOverrideEnabled(),
    });
  };

  const open = (): void => {
    if (overlayElements) return;
    overlayElements = createDebugConsoleOverlay({
      onToggleServerReconciliation: () => {
        const status = callbacks.onToggleServerReconciliation();
        setStatus(status);
        renderStates();
      },
      onToggleVisualCorrection: () => {
        const status = callbacks.onToggleVisualCorrection();
        setStatus(status);
        renderStates();
      },
      onToggleReconciliationOverride: () => {
        const status = callbacks.onToggleReconciliationOverride();
        setStatus(status);
        renderStates();
      },
      onEquipFireball: () => {
        setStatus(callbacks.onEquipFireball());
      },
      onDropFireball: () => {
        setStatus(callbacks.onDropFireball());
      },
      onSpawnFireballWeapon: () => {
        setStatus(callbacks.onSpawnFireballWeapon());
      },
      onClose: () => {
        destroy();
      },
    }, initialStatus);

    document.body.appendChild(overlayElements.overlay);
    renderStates();
  };

  const destroy = (): void => {
    if (!overlayElements) return;
    overlayElements.overlay.remove();
    overlayElements = null;
  };

  const toggle = (): void => {
    if (overlayElements) {
      destroy();
    } else {
      open();
    }
  };

  const setStatus = (message: string): void => {
    if (!overlayElements) return;
    updateDebugConsoleStatus(overlayElements.statusElement, message);
  };

  return {
    toggle,
    destroy,
    setStatus,
    updateButtonStates: renderStates,
    isOpen: () => overlayElements !== null,
  };
}
