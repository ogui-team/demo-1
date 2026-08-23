import { EditorSelectionStore, type EditorSelectionState } from './EditorSelectionStore';
import { gameBus, type EditorMode } from '@engine/1-kernel/core/public-api';

interface TopActionBarOptions {
  selectionStore: EditorSelectionStore;
  onSelectTool: (tool: 'SELECT' | 'PAINT' | 'WHITEBOX' | 'TERRAIN') => void;
  getActiveTool: () => 'SELECT' | 'PAINT' | 'WHITEBOX' | 'TERRAIN';
  onUndo: () => void;
  onRedo: () => void;
  onSetGizmoMode: (mode: 'translate' | 'rotate' | 'scale') => void;
  onToggleGizmoOrientation: () => void;
  onToggleGizmoSnap: () => void;
  getGizmoState: () => {
    mode: 'translate' | 'rotate' | 'scale';
    orientation: 'world' | 'local';
    snapEnabled: boolean;
  };
  onBuildWorld: () => void;
  onSave: () => void;
  onExport: () => void;
  onImport: () => void;
  onImportModel: () => void;
  onToggleWallDraftingMode: () => void;
  onGetEditorMode: () => EditorMode;
  onClearDraft: () => void;
  onCommitDraftRoom: () => void;
}

function createActionButton(label: string, onClick: () => void, active = false): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.style.cssText = [
    'height:26px',
    'padding:0 10px',
    'border:1px solid var(--suite-border)',
    `background:${active ? 'var(--suite-bg-selected)' : 'var(--suite-bg-2)'}`,
    'color:var(--suite-fg-0)',
    'font-size:11px',
    'letter-spacing:0.03em',
    'cursor:pointer',
    `font-weight:${active ? 'bold' : 'normal'}`,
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
  private readonly unsubSelection: () => void;
  private lastSignature = '';
  private readonly options: TopActionBarOptions;

  constructor(options: TopActionBarOptions) {
    this.options = options;
    this.root = document.createElement('div');
    this.root.style.cssText = [
      'pointer-events:auto',
      'height:100%',
      'display:flex',
      'align-items:center',
      'justify-content:space-between',
      'gap:8px',
      'padding:0 10px',
      'border:1px solid var(--suite-border)',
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

    this.root.append(this.modeGroup, this.leftGroup, this.rightGroup);

    this.modeGroup.append(this.draughtButton, this.clearDraftButton, this.commitDraftButton);
    this.unsubSelection = options.selectionStore.subscribe((state) => {
      this.renderContext(state);
    });

    gameBus.on('EDITOR_MODE_CHANGED', () => {
      this.updateModeButtons();
      this.renderContext(this.options.selectionStore.getState());
    });
    gameBus.on('EDITOR_TOOL_CHANGED', () => {
      this.renderContext(this.options.selectionStore.getState());
    });

    this.updateModeButtons();
  }

  getElement(): HTMLElement {
    return this.root;
  }

  mountRight(content: HTMLElement): void {
    this.rightGroup.replaceChildren(content);
  }

  destroy(): void {
    this.unsubSelection();
    this.root.remove();
  }

  private renderContext(state: EditorSelectionState): void {
    const gizmoState = this.options.getGizmoState();
    const activeTool = this.options.getActiveTool();
    const signature = [
      state.type,
      state.nodeId ?? '',
      (state.selectedIds ?? []).join(','),
      gizmoState.mode,
      gizmoState.orientation,
      gizmoState.snapEnabled ? 'snap-on' : 'snap-off',
      activeTool,
    ].join(':');
    if (signature === this.lastSignature) {
      return;
    }
    this.lastSignature = signature;

    this.leftGroup.style.opacity = '0';
    window.setTimeout(() => {
      const fragment = document.createDocumentFragment();

      if (state.type === 'map-node') {
        fragment.appendChild(createActionButton('Pencil', () => this.options.onSelectTool('PAINT'), activeTool === 'PAINT'));
        fragment.appendChild(createActionButton('Fill', () => window.dispatchEvent(new CustomEvent('editor:map-fill-request'))));
        fragment.appendChild(createActionButton('Eraser', () => this.options.onSelectTool('SELECT'), activeTool === 'SELECT'));

        const info = document.createElement('div');
        info.style.cssText = 'margin-left:8px;font-size:11px;color:var(--suite-fg-2);letter-spacing:0.02em;';
        info.textContent = `Map node: ${state.label ?? state.nodeId}`;
        fragment.appendChild(info);
      } else {
        fragment.appendChild(createActionButton('Undo', () => this.options.onUndo()));
        fragment.appendChild(createActionButton('Redo', () => this.options.onRedo()));
        fragment.appendChild(createActionButton('Terrain Pen', () => this.options.onSelectTool('TERRAIN'), activeTool === 'TERRAIN'));

        if (state.type === 'entity' || state.type === 'entities') {
          fragment.appendChild(createActionButton('Move', () => {
            this.options.onSetGizmoMode('translate');
            this.renderContext(this.options.selectionStore.getState());
          }, gizmoState.mode === 'translate'));
          fragment.appendChild(createActionButton('Rotate', () => {
            this.options.onSetGizmoMode('rotate');
            this.renderContext(this.options.selectionStore.getState());
          }, gizmoState.mode === 'rotate'));
          fragment.appendChild(createActionButton('Scale', () => {
            this.options.onSetGizmoMode('scale');
            this.renderContext(this.options.selectionStore.getState());
          }, gizmoState.mode === 'scale'));
          fragment.appendChild(createActionButton(
            gizmoState.orientation === 'world' ? 'World' : 'Local',
            () => {
              this.options.onToggleGizmoOrientation();
              this.renderContext(this.options.selectionStore.getState());
            },
            gizmoState.orientation === 'world',
          ));
          fragment.appendChild(createActionButton(
            gizmoState.snapEnabled ? 'Snap On' : 'Snap Off',
            () => {
              this.options.onToggleGizmoSnap();
              this.renderContext(this.options.selectionStore.getState());
            },
            gizmoState.snapEnabled,
          ));
        }

        fragment.appendChild(createActionButton('Build World', () => this.options.onBuildWorld()));
        fragment.appendChild(createActionButton('Save', () => this.options.onSave()));
        fragment.appendChild(createActionButton('Export', () => this.options.onExport()));
        fragment.appendChild(createActionButton('Import Map', () => this.options.onImport()));
        fragment.appendChild(createActionButton('Import Model', () => this.options.onImportModel()));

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

  private updateModeButtons(): void {
    const mode = this.options.onGetEditorMode();
    const isDrafting = mode === 'WALL_DRAFTING';
    this.draughtButton.textContent = isDrafting ? 'Exit Draft' : 'Draw Walls';
    this.clearDraftButton.style.display = isDrafting ? 'inline-flex' : 'none';
    this.commitDraftButton.style.display = isDrafting ? 'inline-flex' : 'none';
  }
}
