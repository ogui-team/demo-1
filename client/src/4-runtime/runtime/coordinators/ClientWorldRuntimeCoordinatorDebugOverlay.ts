export interface DebugConsoleOverlayControls {
  onToggleServerReconciliation: () => void;
  onToggleVisualCorrection: () => void;
  onToggleReconciliationOverride: () => void;
  onEquipFireball: () => void;
  onDropFireball: () => void;
  onSpawnFireballWeapon: () => void;
  onClose: () => void;
}

export function createDebugConsoleOverlay(
  controls: DebugConsoleOverlayControls,
  initialStatus = 'Press F to cast once equipped.',
): {
  overlay: HTMLElement;
  reconciliationButton: HTMLButtonElement;
  correctionButton: HTMLButtonElement;
  overrideButton: HTMLButtonElement;
  statusElement: HTMLElement;
} {
  const overlay = document.createElement('div');
  overlay.style.position = 'fixed';
  overlay.style.right = '16px';
  overlay.style.top = '16px';
  overlay.style.width = '320px';
  overlay.style.background = 'rgba(16, 16, 24, 0.92)';
  overlay.style.color = '#f0f0f0';
  overlay.style.border = '1px solid #666';
  overlay.style.borderRadius = '10px';
  overlay.style.padding = '12px';
  overlay.style.zIndex = '9999';
  overlay.style.fontFamily = 'Arial, sans-serif';
  overlay.style.fontSize = '13px';
  overlay.style.pointerEvents = 'auto';

  const title = document.createElement('div');
  title.textContent = 'Client Debug Console';
  title.style.fontWeight = '700';
  title.style.marginBottom = '8px';
  overlay.appendChild(title);

  const buttons = document.createElement('div');
  buttons.style.display = 'grid';
  buttons.style.gap = '6px';

  const reconciliationButton = document.createElement('button');
  reconciliationButton.onclick = controls.onToggleServerReconciliation;
  buttons.appendChild(reconciliationButton);

  const correctionButton = document.createElement('button');
  correctionButton.onclick = controls.onToggleVisualCorrection;
  buttons.appendChild(correctionButton);

  const overrideButton = document.createElement('button');
  overrideButton.onclick = controls.onToggleReconciliationOverride;
  buttons.appendChild(overrideButton);

  const equipButton = document.createElement('button');
  equipButton.textContent = 'Equip Fireball';
  equipButton.onclick = controls.onEquipFireball;
  buttons.appendChild(equipButton);

  const dropButton = document.createElement('button');
  dropButton.textContent = 'Drop Fireball';
  dropButton.onclick = controls.onDropFireball;
  buttons.appendChild(dropButton);

  const spawnButton = document.createElement('button');
  spawnButton.textContent = 'Spawn Fireball Weapon';
  spawnButton.onclick = controls.onSpawnFireballWeapon;
  buttons.appendChild(spawnButton);

  const closeButton = document.createElement('button');
  closeButton.textContent = 'Close Console';
  closeButton.onclick = controls.onClose;
  buttons.appendChild(closeButton);

  overlay.appendChild(buttons);

  const statusElement = document.createElement('div');
  statusElement.style.marginTop = '10px';
  statusElement.style.minHeight = '1.2em';
  statusElement.style.color = '#c8c8c8';
  statusElement.textContent = initialStatus;
  overlay.appendChild(statusElement);

  return {
    overlay,
    reconciliationButton,
    correctionButton,
    overrideButton,
    statusElement,
  };
}

export function renderDebugButtonStates(
  reconciliationButton: HTMLButtonElement | null,
  correctionButton: HTMLButtonElement | null,
  overrideButton: HTMLButtonElement | null,
  states: {
    reconciliationEnabled: boolean;
    correctionEnabled: boolean;
    overrideEnabled: boolean;
  },
): void {
  if (reconciliationButton) {
    reconciliationButton.textContent = states.reconciliationEnabled
      ? 'Disable Server Reconciliation'
      : 'Enable Server Reconciliation';
  }
  if (correctionButton) {
    correctionButton.textContent = states.correctionEnabled
      ? 'Disable Correction Smoothing'
      : 'Enable Correction Smoothing';
  }
  if (overrideButton) {
    overrideButton.textContent = states.overrideEnabled
      ? 'Disable Reconciliation Override'
      : 'Enable Reconciliation Override';
  }
}

export function updateDebugConsoleStatus(statusElement: HTMLElement | null, message: string): void {
  if (statusElement) {
    statusElement.textContent = message;
  }
}
