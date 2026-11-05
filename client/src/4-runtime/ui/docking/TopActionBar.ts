import { EditorSelectionStore, type EditorSelectionState } from './EditorSelectionStore';
import { gameBus, type EditorMode } from '@engine/1-kernel/core/public-api';

interface EditorGameModeOption {
  id: string;
  label: string;
}

interface TopActionBarOptions {
  selectionStore: EditorSelectionStore;
  onSelectTool: (tool: 'SELECT' | 'PAINT' | 'WHITEBOX' | 'TERRAIN' | 'TEXTURE' | 'SPLINE') => void;
  getGameModes: () => EditorGameModeOption[];
  getCurrentGameMode: () => string | null;
  onGameModeChange: (modeId: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onSetGizmoMode: (mode: 'select' | 'translate' | 'rotate' | 'scale') => void;
  onToggleGizmoOrientation: () => void;
  onToggleGizmoSnap: () => void;
  onSetGridSnap: (value: number) => void;
  onSetAngleSnap: (radians: number) => void;
  onSetScaleSnap: (value: number) => void;
  getGizmoState: () => {
    mode: 'select' | 'translate' | 'rotate' | 'scale';
    orientation: 'world' | 'local';
    snapEnabled: boolean;
    translateSnap: number;
    rotateSnap: number;
    scaleSnap: number;
  };
  onBuildWorld: () => void;
  onSave: () => void;
  /** Save the current level under a new name so versions accumulate. */
  onSaveAs?: () => void;
  onLoad: () => void;
  onNewLevel: () => void;
  onExport: () => void;
  onImport: () => void;
  onImportFile: (file: File) => void;
  onToggleWallDraftingMode: () => void;
  onGetEditorMode: () => EditorMode;
  onClearDraft: () => void;
  onCommitDraftRoom: () => void;
  onToggleEditorPlay: () => void;
  getPlayExitPolicy: () => 'discard' | 'keep';
  setPlayExitPolicy: (policy: 'discard' | 'keep') => void;
  /** Read current day/night state, for the toggle button label. */
  getDayNightState?: () => boolean;
  /** Toggle day <-> night scene lighting/fog. */
  onToggleDayNight?: () => void;
}

function createActionButton(label: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.style.cssText = [
    'height:26px',
    'padding:0 10px',
    'border:1px solid var(--suite-border)',
    'background:var(--suite-bg-2)',
    'color:var(--suite-fg-0)',
    'font-size:11px',
    'letter-spacing:0.03em',
    'cursor:pointer',
  ].join(';');
  button.addEventListener('click', onClick);
  return button;
}

export class TopActionBar {
  private readonly root: HTMLDivElement;
  private readonly modeGroup: HTMLDivElement;
  private readonly leftGroup: HTMLDivElement;
  private readonly rightGroup: HTMLDivElement;
  private readonly draughtButton: HTMLButtonElement;
  private readonly clearDraftButton: HTMLButtonElement;
  private readonly commitDraftButton: HTMLButtonElement;
  private readonly gameModeLabel: HTMLSpanElement;
  private readonly gameModeSelect: HTMLSelectElement;
  private readonly playStopButton: HTMLButtonElement;
  private readonly keepSimulationButton: HTMLButtonElement;
  private readonly playControlHost: HTMLDivElement;
  private readonly dayNightButton: HTMLButtonElement | null;
  private readonly unsubSelection: () => void;
  private readonly unsubModeChanged: () => void;
  private readonly unsubGizmoState: () => void;
  // Explicit `number`, not `ReturnType<typeof setTimeout>` and not
  // `ReturnType<typeof window.setTimeout>`.
  //
  // `@types/node` is installed in this project and augments the DOM
  // declarations, so BOTH the bare global and `window.setTimeout` resolve to
  // Node's signatures returning `NodeJS.Timeout`. Only the runtime value is a
  // DOM timer id. `ReturnType<typeof ...>` therefore cannot express this at all
  // here — it faithfully reports a type that is wrong for this code. The call
  // and the cancel below both go through `window.` so the two agree.
  private renderTimer: number | null = null;
  private lastSignature = '';
  private readonly options: TopActionBarOptions;

  constructor(options: TopActionBarOptions) {
    this.options = options;
    this.root = document.createElement('div');
    this.root.style.cssText = [
      'pointer-events:auto',
      'position:fixed',
      'top:0',
      'left:0',
      'right:0',
      'z-index:1300',
      'height:40px',
      'display:flex',
      'align-items:center',
      'justify-content:space-between',
      'gap:8px',
      'padding:0 10px',
      'border:1px solid var(--suite-border)',
      'border-bottom:none',
      'background:color-mix(in srgb, var(--suite-bg-0) 92%, transparent)',
      'box-sizing:border-box',
    ].join(';');

    this.modeGroup = document.createElement('div');
    this.modeGroup.style.cssText = [
      'display:flex',
      'align-items:center',
      'gap:6px',
    ].join(';');

    this.leftGroup = document.createElement('div');
    this.leftGroup.style.cssText = [
      'display:flex',
      'align-items:center',
      'gap:6px',
      'opacity:1',
      'transition:opacity 150ms ease',
    ].join(';');

    this.rightGroup = document.createElement('div');
    this.rightGroup.style.cssText = [
      'display:flex',
      'align-items:center',
      'gap:6px',
      'flex:0 0 auto',
    ].join(';');

    this.draughtButton = createActionButton('Draw Walls', () => this.options.onToggleWallDraftingMode());
    this.clearDraftButton = createActionButton('Clear Draft', () => this.options.onClearDraft());
    this.commitDraftButton = createActionButton('Create Room', () => this.options.onCommitDraftRoom());
    this.clearDraftButton.style.display = 'none';
    this.commitDraftButton.style.display = 'none';

    // One button, and it stops the simulation under the CURRENTLY SELECTED
    // policy. It used to be a discard-only button that `updatePlayControls` then
    // relabelled to "Stop & Keep Selected" while the keep policy was active —
    // so the button said it would keep the work, the click handler discarded it,
    // and a player who trusted the label lost their session's world edits with
    // no confirmation and no way to tell in advance.
    this.playStopButton = createActionButton('Stop', () => {
      this.options.setPlayExitPolicy(this.options.getPlayExitPolicy());
      this.options.onToggleEditorPlay();
      this.updatePlayControls();
    });
    this.keepSimulationButton = createActionButton('Stop & Keep Simulation Changes', () => {
      this.options.setPlayExitPolicy('keep');
      this.options.onToggleEditorPlay();
      this.updatePlayControls();
    });
    this.playStopButton.dataset.playAction = 'discard';
    this.keepSimulationButton.dataset.playAction = 'keep';
    this.playStopButton.title = 'Stop PIE and restore the editor world snapshot';
    this.keepSimulationButton.title = 'Stop PIE and keep validated runtime changes in the editor world';
    this.playControlHost = document.createElement('div');
    this.playControlHost.dataset.uiInteractive = 'true';
    // Below the HUD gutter, as its own row.
    //
    // This used to be `top:8px` and therefore underneath the ADMIN button,
    // which was pinned at `top:12px; right:12px` — for the whole duration of a
    // PIE session the stop controls and the admin toggle fought over the same
    // corner. The second row was the right answer rather than a narrower
    // offset: PIE controls only exist while a session is running, so the
    // collision was permanent during exactly the window where the stop buttons
    // matter most.
    //
    // The admin toggle has since moved left, to `right:176px`, to clear the
    // player roster (see `AdminPanelUI.bindEditorHeaderButton`) — so this row
    // no longer sits under it. It stays a second row anyway: at `top:12px` it
    // would move into the roster's own footprint (`top:14px; right:14px`, up to
    // 150px wide), which is the collision this row already escaped once.
    this.playControlHost.style.cssText = 'display:none;position:fixed;top:44px;right:12px;z-index:1205;gap:6px;align-items:center;pointer-events:auto;';
    this.playControlHost.append(this.playStopButton, this.keepSimulationButton);
    document.body.appendChild(this.playControlHost);

    // Day / night toggle for the editor toolbar (M5). Only rendered when the
    // coordinator supplies a toggle handler.
    this.dayNightButton = this.options.onToggleDayNight ? this.createDayNightButton() : null;
    if (this.dayNightButton) {
      this.updateDayNightButton();
      this.rightGroup.append(this.dayNightButton);
    }

    this.gameModeLabel = document.createElement('span');
    this.gameModeLabel.textContent = 'Gamemode';
    this.gameModeLabel.style.cssText = 'font-size:10px;color:var(--suite-fg-2);letter-spacing:0.04em;';
    this.gameModeSelect = document.createElement('select');
    this.gameModeSelect.setAttribute('aria-label', 'Editor gamemode preset');
    this.gameModeSelect.style.cssText = [
      'height:26px',
      'max-width:180px',
      'padding:0 8px',
      'border:1px solid var(--suite-border)',
      'background:var(--suite-bg-2)',
      'color:var(--suite-fg-0)',
      'font-size:11px',
      'cursor:pointer',
    ].join(';');
    this.gameModeSelect.addEventListener('change', () => {
      const modeId = this.gameModeSelect.value;
      if (modeId) {
        this.options.onGameModeChange(modeId);
      }
    });
    this.refreshGameModeOptions();

    this.root.append(this.modeGroup, this.leftGroup, this.rightGroup);
    this.root.addEventListener('dragover', (event) => {
      if (!Array.from(event.dataTransfer?.items ?? []).some((item) => item.kind === 'file')) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      this.root.style.borderColor = 'var(--suite-accent)';
    });
    this.root.addEventListener('dragleave', (event) => {
      if (event.target === this.root) this.root.style.borderColor = 'var(--suite-border)';
    });
    this.root.addEventListener('drop', (event) => {
      event.preventDefault();
      this.root.style.borderColor = 'var(--suite-border)';
      const file = event.dataTransfer?.files?.[0];
      if (file && (file.type === 'application/json' || /\.json$/i.test(file.name))) {
        this.options.onImportFile(file);
      }
    });

    // PIE stop controls live in their own host so they remain visible while
    // the editor dock is hidden during play.
    this.modeGroup.append(
      this.draughtButton,
      this.clearDraftButton,
      this.commitDraftButton,
    );
    this.rightGroup.append(this.gameModeLabel, this.gameModeSelect);
    this.unsubSelection = options.selectionStore.subscribe((state) => {
      this.renderContext(state);
    });
    this.unsubModeChanged = gameBus.on('EDITOR_MODE_CHANGED', () => {
      this.updateModeButtons();
    });
    this.unsubGizmoState = gameBus.on('stateMutation', ({ source, path }) => {
      if (source !== 'GizmoSystem' || path !== 'editor.gizmo') return;
      this.renderContext(this.options.selectionStore.getState());
    });

    this.updateModeButtons();
    this.updatePlayControls();
  }

  getElement(): HTMLElement {
    return this.root;
  }

  mountRight(content: HTMLElement): void {
    this.rightGroup.replaceChildren(this.gameModeLabel, this.gameModeSelect, content);
    this.refreshGameModeOptions();
  }

  destroy(): void {
    this.unsubSelection();
    this.unsubModeChanged();
    this.unsubGizmoState();
    if (this.renderTimer) {
      clearTimeout(this.renderTimer);
      this.renderTimer = null;
    }
    this.playControlHost.remove();
    this.root.remove();
  }

  setPlayControlsVisible(visible: boolean): void {
    this.playControlHost.style.display = visible ? 'flex' : 'none';
    this.updatePlayControls();
  }

  private renderContext(state: EditorSelectionState): void {
    const gizmoState = this.options.getGizmoState();
    const signature = [
      state.type,
      state.nodeId ?? '',
      (state.selectedIds ?? []).join(','),
      gizmoState.mode,
      gizmoState.orientation,
      gizmoState.snapEnabled ? 'snap-on' : 'snap-off',
      gizmoState.translateSnap,
      gizmoState.rotateSnap,
      gizmoState.scaleSnap,
    ].join(':');
    if (signature === this.lastSignature) {
      return;
    }
    this.lastSignature = signature;

    this.leftGroup.style.opacity = '0';
    if (this.renderTimer) window.clearTimeout(this.renderTimer);
    this.renderTimer = window.setTimeout(() => {
      this.renderTimer = null;
      const fragment = document.createDocumentFragment();

      if (state.type === 'map-node') {
        fragment.appendChild(createActionButton('Pencil', () => this.options.onSelectTool('PAINT')));
        fragment.appendChild(createActionButton('Fill', () => window.dispatchEvent(new CustomEvent('editor:map-fill-request'))));
        fragment.appendChild(createActionButton('Eraser', () => this.options.onSelectTool('SELECT')));

        const info = document.createElement('div');
        info.style.cssText = 'margin-left:8px;font-size:11px;color:var(--suite-fg-2);letter-spacing:0.02em;';
        info.textContent = `Map node: ${state.label ?? state.nodeId}`;
        fragment.appendChild(info);
      } else {
        fragment.appendChild(createActionButton('Undo', () => this.options.onUndo()));
        fragment.appendChild(createActionButton('Redo', () => this.options.onRedo()));

        if (state.type === 'entity' || state.type === 'entities') {
          const transformModes: Array<{ mode: 'select' | 'translate' | 'rotate' | 'scale'; label: string; key: string }> = [
            { mode: 'select', label: 'Select', key: 'Q' },
            { mode: 'translate', label: 'Move', key: 'W' },
            { mode: 'rotate', label: 'Rotate', key: 'E' },
            { mode: 'scale', label: 'Scale', key: 'R' },
          ];
          for (const entry of transformModes) {
            const button = createActionButton(`${entry.label} [${entry.key}]`, () => {
              this.options.onSetGizmoMode(entry.mode);
              this.renderContext(this.options.selectionStore.getState());
            });
            this.styleModeButton(button, entry.mode === gizmoState.mode);
            button.dataset.gizmoMode = entry.mode;
            fragment.appendChild(button);
          }
          const spaceButton = createActionButton(
            gizmoState.orientation === 'world' ? 'World [G]' : 'Local [G]',
            () => {
              this.options.onToggleGizmoOrientation();
              this.renderContext(this.options.selectionStore.getState());
            },
          );
          spaceButton.dataset.gizmoSpace = gizmoState.mode === 'scale' ? 'local' : gizmoState.orientation;
          this.styleModeButton(spaceButton, gizmoState.mode === 'scale' || gizmoState.orientation === 'local');
          fragment.appendChild(spaceButton);
          fragment.appendChild(this.createSnapSelect('Grid', [
            { label: 'Off', value: 0 },
            { label: '0.1m', value: 0.1 },
            { label: '0.5m', value: 0.5 },
            { label: '1.0m', value: 1 },
            { label: '5.0m', value: 5 },
          ], gizmoState.translateSnap, this.options.onSetGridSnap));
          fragment.appendChild(this.createSnapSelect('Angle', [
            { label: 'Off', value: 0 },
            { label: '5°', value: 5 * Math.PI / 180 },
            { label: '15°', value: 15 * Math.PI / 180 },
            { label: '45°', value: 45 * Math.PI / 180 },
            { label: '90°', value: 90 * Math.PI / 180 },
          ], gizmoState.rotateSnap, this.options.onSetAngleSnap));
          fragment.appendChild(this.createSnapSelect('Scale', [
            { label: 'Off', value: 0 },
            { label: '0.1', value: 0.1 },
            { label: '0.5', value: 0.5 },
            { label: '1.0', value: 1 },
          ], gizmoState.scaleSnap, this.options.onSetScaleSnap));
          fragment.appendChild(createActionButton(
            gizmoState.snapEnabled ? 'Snap Master On' : 'Snap Master Off',
            () => {
              this.options.onToggleGizmoSnap();
              this.renderContext(this.options.selectionStore.getState());
            },
          ));
        }

        fragment.appendChild(createActionButton('Build World', () => this.options.onBuildWorld()));
        fragment.appendChild(createActionButton('Save World', () => this.options.onSave()));
        if (this.options.onSaveAs) {
          fragment.appendChild(createActionButton('Save As', () => this.options.onSaveAs?.()));
        }
        fragment.appendChild(createActionButton('Load World', () => this.options.onLoad()));
        fragment.appendChild(createActionButton('New Level', () => this.options.onNewLevel()));
        fragment.appendChild(createActionButton('Export', () => this.options.onExport()));
        fragment.appendChild(createActionButton('Import', () => this.options.onImport()));

        const info = document.createElement('div');
        info.style.cssText = 'margin-left:8px;font-size:11px;color:var(--suite-fg-2);letter-spacing:0.02em;';
        info.textContent = state.type === 'entities'
          ? `Selection: ${state.selectedIds?.length ?? 0} entities`
          : `Selection: ${state.label ?? 'none'}`;
        fragment.appendChild(info);
      }

      this.leftGroup.replaceChildren(fragment);
      this.leftGroup.style.opacity = '1';
      this.updateModeButtons();
    }, 150);
  }

  private styleModeButton(button: HTMLButtonElement, active: boolean): void {
    button.dataset.active = String(active);
    button.style.background = active ? 'var(--suite-accent-soft)' : 'var(--suite-bg-2)';
    button.style.borderColor = active ? 'var(--suite-accent)' : 'var(--suite-border)';
    button.setAttribute('aria-pressed', String(active));
  }

  private createDayNightButton(): HTMLButtonElement {
    const button = createActionButton('DAY', () => {
      this.options.onToggleDayNight?.();
      this.updateDayNightButton();
    });
    button.title = 'Toggle editor day / night lighting';
    return button;
  }

  private updateDayNightButton(): void {
    if (!this.dayNightButton || !this.options.getDayNightState) return;
    const night = !!this.options.getDayNightState();
    this.dayNightButton.textContent = night ? 'NIGHT' : 'DAY';
    this.dayNightButton.style.background = night ? 'var(--suite-accent-soft)' : 'var(--suite-bg-2)';
    this.dayNightButton.style.borderColor = night ? 'var(--suite-accent)' : 'var(--suite-border)';
    this.dayNightButton.setAttribute('aria-pressed', String(night));
  }

  private createSnapSelect(
    label: string,
    options: Array<{ label: string; value: number }>,
    currentValue: number,
    onChange: (value: number) => void,
  ): HTMLLabelElement {
    const host = document.createElement('label');
    host.style.cssText = 'display:inline-flex;align-items:center;gap:3px;height:26px;padding:0 4px;border:1px solid var(--suite-border);background:var(--suite-bg-2);color:var(--suite-fg-1);font-size:10px;white-space:nowrap;';
    const caption = document.createElement('span');
    caption.textContent = label;
    const select = document.createElement('select');
    select.setAttribute('aria-label', `${label} snap increment`);
    select.style.cssText = 'height:22px;border:0;background:transparent;color:var(--suite-fg-0);font-size:10px;cursor:pointer;';
    for (const option of options) {
      const element = document.createElement('option');
      element.value = String(option.value);
      element.textContent = option.label;
      element.selected = Math.abs(currentValue - option.value) < 1e-8;
      select.appendChild(element);
    }
    select.addEventListener('change', () => {
      onChange(Number.parseFloat(select.value) || 0);
      this.renderContext(this.options.selectionStore.getState());
    });
    host.append(caption, select);
    return host;
  }

  private updateModeButtons(): void {
    const mode = this.options.onGetEditorMode();
    const isDrafting = mode === 'WALL_DRAFTING';
    this.draughtButton.textContent = isDrafting ? 'Exit Draft' : 'Draw Walls';
    this.clearDraftButton.style.display = isDrafting ? 'inline-flex' : 'none';
    this.commitDraftButton.style.display = isDrafting ? 'inline-flex' : 'none';
  }

  private updatePlayControls(): void {
    const policy = this.options.getPlayExitPolicy();
    const keep = policy === 'keep';

    // The label states which policy will run. It is a destructive action
    // either way — `keep` keeps the runtime's validated changes in the editor
    // world, `discard` restores the snapshot taken on entering PIE — so the
    // button never reads as a plain "Stop".
    this.playStopButton.textContent = keep ? 'Stop · Keep changes' : 'Stop · Discard changes';
    this.playStopButton.style.borderColor = keep ? 'var(--suite-accent)' : 'var(--suite-border)';
    this.playStopButton.setAttribute('aria-pressed', keep ? 'true' : 'false');
    this.playStopButton.title = keep
      ? 'Stop PIE and keep the validated runtime changes in the editor world'
      : 'Stop PIE and restore the editor world snapshot taken on entry';

    this.keepSimulationButton.textContent = keep
      ? 'Stop & Keep Simulation Changes ✓'
      : 'Stop & Keep Simulation Changes';
    this.keepSimulationButton.style.borderColor = keep ? 'var(--suite-accent)' : 'var(--suite-border)';
    this.keepSimulationButton.setAttribute('aria-pressed', keep ? 'true' : 'false');
  }

  private refreshGameModeOptions(): void {
    const modes = this.options.getGameModes();
    const currentMode = this.options.getCurrentGameMode();
    const selectedMode = currentMode && modes.some((mode) => mode.id === currentMode)
      ? currentMode
      : modes[0]?.id ?? '';

    this.gameModeSelect.replaceChildren(...modes.map((mode) => {
      const option = document.createElement('option');
      option.value = mode.id;
      option.textContent = mode.label;
      option.selected = mode.id === selectedMode;
      return option;
    }));
    this.gameModeSelect.value = selectedMode;
    this.gameModeSelect.disabled = modes.length < 2;
  }
}
