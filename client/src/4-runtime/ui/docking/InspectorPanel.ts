import { EditorSelectionStore } from './EditorSelectionStore';
import { getGlobalSelectionStore } from './GlobalSelectionStore';
import { gameBus } from '@engine/1-kernel/core/public-api';
import * as Engine from '../../../0-foundation/foundation/Engine';
import { BiomeSelectorUI } from '../../../4-runtime/editor/tools/BiomeSelectorUI';

interface InspectorPanelOptions {
  selectionStore: EditorSelectionStore;
  toggleFeature: (feature: 'fog' | 'audio' | 'debugTools') => void;
  requestTool: (tool: 'SELECT' | 'PAINT' | 'WHITEBOX' | 'TERRAIN' | 'SPLINE') => void;
}

export class InspectorPanel {
  private readonly root: HTMLDivElement;
  private readonly selectionLine: HTMLDivElement;
  private readonly componentSection: HTMLDivElement;
  private readonly toolOptionsSection: HTMLDivElement;
  private readonly destroyFns: Array<() => void> = [];
  private readonly selectToolButton: HTMLButtonElement;
  private readonly paintToolButton: HTMLButtonElement;
  private readonly terrainToolButton: HTMLButtonElement;
  private readonly whiteboxToolButton: HTMLButtonElement;
  private readonly splineToolButton: HTMLButtonElement;
  private currentSelectionType: 'none' | 'map-node' | 'entity' | 'entities' = 'none';
  private lastEntitySelectionPayload: any = null;
  private selectionPullFrame: number | null = null;
  private lastSelectionVersion = -1;
  private currentEditorMode: string = 'OBJECT_SELECT';
  private currentEditorTool: 'SELECT' | 'PAINT' | 'WHITEBOX' | 'TERRAIN' | 'SPLINE' = 'SELECT';
  private currentWhiteboxBehavior: 'solid' | 'trigger' | 'hazard' = 'solid';
  private whiteboxOptionsSection: HTMLDivElement;
  private whiteboxBehaviorButtons!: Record<'solid' | 'trigger' | 'hazard', HTMLButtonElement>;
  private painterConfig = {
    selectedPrefabId: null as string | null,
    spacing: 1.5,
    randomRotation: 360,
    randomScaleMin: 0.8,
    randomScaleMax: 1.2,
  };
  private splineConfig = {
    selectedPrefabId: null as string | null,
    segmentSpacing: 4.0,
    curveResolution: 12,
    placeAsPrefabs: true,
  };
  private biomeSelectorUI: any = null;

  private readonly handleEditorToolChanged = (payload: any): void => {
    this.currentEditorTool = payload.tool ?? 'SELECT';
    this.updateToolButtons();
    this.updateToolOptions();
  };

  private readonly handleEditorModeChanged = (payload: any): void => {
    this.currentEditorMode = payload.mode ?? 'OBJECT_SELECT';
    this.updateToolButtons();
    this.updateToolOptions();
  };

  constructor(private readonly options: InspectorPanelOptions) {
    this.root = document.createElement('div');
    this.root.dataset.uiInteractive = 'true';
    this.root.style.cssText = [
      'height:100%',
      'display:flex',
      'flex-direction:column',
      'gap:10px',
      'padding:10px',
      'box-sizing:border-box',
      'overflow:auto',
      'font-size:12px',
      'color:var(--suite-fg-0)',
    ].join(';');

    this.selectionLine = document.createElement('div');
    this.selectionLine.style.cssText = 'font-size:12px;color:var(--suite-fg-1);';
    this.selectionLine.textContent = 'Selection: none';

    const toolSection = this.createSection('Tools');
    this.selectToolButton = this.createActionButton('Select', () => this.options.requestTool('SELECT'));
    this.paintToolButton = this.createActionButton('Foliage Paint', () => this.options.requestTool('PAINT'));
    this.terrainToolButton = this.createActionButton('Terrain Pen', () => this.options.requestTool('TERRAIN'));
    this.whiteboxToolButton = this.createActionButton('Whitebox', () => this.options.requestTool('WHITEBOX'));
    this.splineToolButton = this.createActionButton('Spline Draft', () => this.options.requestTool('SPLINE'));
    toolSection.append(
      this.selectToolButton,
      this.paintToolButton,
      this.terrainToolButton,
      this.whiteboxToolButton,
      this.splineToolButton,
    );

    this.toolOptionsSection = document.createElement('div');
    this.toolOptionsSection.style.cssText = 'display:none;flex-direction:column;gap:6px;padding-top:8px;';
    this.whiteboxOptionsSection = this.createWhiteboxOptionsSection();
    this.toolOptionsSection.appendChild(this.whiteboxOptionsSection);

    const featureSection = this.createSection('World Toggles');
    featureSection.append(
      this.createActionButton('Toggle Fog', () => this.options.toggleFeature('fog')),
      this.createActionButton('Toggle Audio', () => this.options.toggleFeature('audio')),
      this.createActionButton('Toggle Debug Tools', () => this.options.toggleFeature('debugTools')),
    );

    this.componentSection = document.createElement('div');
    this.componentSection.style.cssText = 'padding:8px;';
    this.root.append(this.selectionLine, this.componentSection, toolSection, this.toolOptionsSection, featureSection);

    const unsub = this.options.selectionStore.subscribe((state) => {
      const next = state.label ?? state.nodeId ?? 'none';
      this.selectionLine.textContent = `Selection: ${next}`;
      this.currentSelectionType = state.type;
      if (state.type === 'entity' && this.lastEntitySelectionPayload?.entityId === state.nodeId) {
        this.renderComponents(this.lastEntitySelectionPayload);
      } else if (state.type === 'entities') {
        this.renderMultiSelectionSummary(state.selectedIds ?? []);
      } else if (state.type === 'none') {
        this.safeReplaceChildren(this.componentSection);
      }
    });
    this.destroyFns.push(unsub);

    this.destroyFns.push(gameBus.on('EDITOR_ENTITY_SELECTED', (payload) => {
      this.lastEntitySelectionPayload = payload;
      const selectionState = this.options.selectionStore.getState();
      if (selectionState.type !== 'entity' && selectionState.nodeId !== payload.entityId) return;
      this.renderComponents(payload);
    }));
    this.destroyFns.push(gameBus.on('EDITOR_ENTITY_DESELECTED', () => {
      this.lastEntitySelectionPayload = null;
      this.safeReplaceChildren(this.componentSection);
    }));

    // Listen for editor mode changes to update tool options
    this.destroyFns.push(gameBus.on('EDITOR_TOOL_CHANGED', this.handleEditorToolChanged));
    this.destroyFns.push(gameBus.on('EDITOR_MODE_CHANGED', this.handleEditorModeChanged));
    this.destroyFns.push(gameBus.on('EDITOR_WHITEBOX_BEHAVIOR_CHANGED', ({ behavior }) => {
      if (behavior === 'solid' || behavior === 'trigger' || behavior === 'hazard') {
        this.currentWhiteboxBehavior = behavior;
        this.updateWhiteboxBehaviorButtons();
      }
    }));

    this.updateToolButtons();
    this.updateToolOptions();
    this.startSelectionPullLoop();
  }

  getElement(): HTMLElement {
    return this.root;
  }

  destroy(): void {
    if (this.selectionPullFrame !== null) {
      window.cancelAnimationFrame(this.selectionPullFrame);
      this.selectionPullFrame = null;
    }
    while (this.destroyFns.length > 0) {
      this.destroyFns.pop()?.();
    }
    this.root.remove();
  }

  private createSection(label: string): HTMLDivElement {
    const section = document.createElement('div');
    section.style.cssText = [
      'display:flex',
      'flex-direction:column',
      'gap:6px',
      'padding-top:4px',
      'border-top:1px solid var(--suite-border-soft)',
    ].join(';');

    const title = document.createElement('div');
    title.textContent = label;
    title.style.cssText = [
      'font-size:10px',
      'letter-spacing:0.08em',
      'text-transform:uppercase',
      'color:var(--suite-fg-2)',
    ].join(';');

    section.appendChild(title);
    return section;
  }

  private createActionButton(label: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.style.cssText = [
      'width:100%',
      'min-height:34px',
      'border:1px solid var(--suite-border)',
      'background:var(--suite-bg-2)',
      'color:var(--suite-fg-0)',
      'text-align:left',
      'padding:0 12px',
      'cursor:pointer',
      'font-size:12px',
      'display:inline-flex',
      'align-items:center',
      'justify-content:flex-start',
      'border-radius:4px',
      'transition:background 120ms ease, border-color 120ms ease, transform 80ms ease',
      'user-select:none',
    ].join(';');
    button.addEventListener('mouseenter', () => {
      button.style.background = 'rgba(255,255,255,0.04)';
    });
    button.addEventListener('mouseleave', () => {
      button.style.background = 'var(--suite-bg-2)';
    });
    button.addEventListener('click', onClick);
    return button;
  }

  private startSelectionPullLoop(): void {
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      return;
    }

    const tick = () => {
      const snapshot = getGlobalSelectionStore().getSnapshot();
      if (snapshot.version !== this.lastSelectionVersion) {
        this.lastSelectionVersion = snapshot.version;
        this.pullSelectionSnapshot(snapshot);
      }
      this.selectionPullFrame = window.requestAnimationFrame(tick);
    };

    this.selectionPullFrame = window.requestAnimationFrame(tick);
  }

  private pullSelectionSnapshot(snapshot: { selectedId: string | null; payload: unknown | null }): void {
    const selectionState = this.options.selectionStore.getState();
    if (!snapshot.selectedId) {
      if (selectionState.type === 'none') {
        this.lastEntitySelectionPayload = null;
        this.safeReplaceChildren(this.componentSection);
      }
      return;
    }

    if (selectionState.type !== 'entity' || selectionState.nodeId !== snapshot.selectedId) {
      return;
    }

    if (!snapshot.payload) {
      return;
    }

    this.lastEntitySelectionPayload = snapshot.payload;
    this.renderComponents(snapshot.payload as any);
  }

  private readonly hiddenInspectorComponents = new Set(['render', 'collider', 'prefab', 'editorPlacement']);

  private isHiddenComponent(name: string): boolean {
    return this.hiddenInspectorComponents.has(name) || name.startsWith('editor');
  }

  private renderComponents(payload: any): void {
    this.safeReplaceChildren(this.componentSection);

    const typeLabel = document.createElement('div');
    typeLabel.textContent = `Type: ${payload.entityType}`;
    typeLabel.style.cssText = 'font-size:11px;color:var(--suite-fg-2);padding:4px 0;';
    this.componentSection.appendChild(typeLabel);

    if (payload.transform) {
      this.componentSection.appendChild(this.renderTransformSection(payload.entityId, payload.transform));
    }

    for (const component of payload.components ?? []) {
      if (this.isHiddenComponent(component.name)) continue;
      const section = this.renderComponentSection(payload.entityId, component);
      if (section) {
        this.componentSection.appendChild(section);
      }
    }
  }

  private renderMultiSelectionSummary(selectedIds: string[]): void {
    this.safeReplaceChildren(this.componentSection);

    const summary = document.createElement('div');
    summary.style.cssText = 'display:flex;flex-direction:column;gap:6px;font-size:11px;color:var(--suite-fg-2);';

    const title = document.createElement('div');
    title.textContent = `${selectedIds.length} entities selected`;
    title.style.cssText = 'font-size:12px;color:var(--suite-fg-0);';

    const hint = document.createElement('div');
    hint.textContent = 'Use the gizmo to move the current selection as a group.';

    const list = document.createElement('div');
    list.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;';
    for (const entityId of selectedIds.slice(0, 12)) {
      const badge = document.createElement('span');
      badge.textContent = entityId;
      badge.style.cssText = 'padding:3px 6px;border:1px solid var(--suite-border);background:var(--suite-bg-0);color:var(--suite-fg-1);';
      list.appendChild(badge);
    }

    summary.append(title, hint, list);
    this.componentSection.appendChild(summary);
  }

  private safeReplaceChildren(target: HTMLElement, ...nodes: Node[]): void {
    try {
      target.replaceChildren(...nodes);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') {
        target.innerHTML = '';
        if (nodes.length > 0) {
          target.append(...nodes);
        }
        return;
      }
      throw error;
    }
  }

  private renderTransformSection(entityId: string, transform: any): HTMLElement {
    const section = this.createSection('Transform');

    // Position row
    const positionLabel = document.createElement('div');
    positionLabel.textContent = 'Position';
    positionLabel.style.cssText = 'font-size:10px;letter-spacing:0.08em;text-transform:uppercase;color:var(--suite-fg-2);padding-top:4px;';
    section.appendChild(positionLabel);

    const positionRow = document.createElement('div');
    positionRow.style.cssText = 'display:grid;grid-template-columns:repeat(3, 1fr);gap:4px;margin-bottom:8px;';

    for (const axis of ['x', 'y', 'z'] as const) {
      const label = document.createElement('span');
      label.textContent = axis.toUpperCase();
      label.style.cssText = 'font-size:9px;color:var(--suite-fg-2);';

      const { container: inputContainer, input } = this.createTransformNumberInput({
        value: String(transform.position[axis]?.toFixed?.(2) ?? transform.position[axis] ?? 0),
        step: '0.1',
        onChange: (value) => {
          gameBus.emit('EDITOR_UPDATE_COMPONENT', {
            entityId,
            componentName: 'transform',
            path: ['position', axis],
            value,
            source: 'editor_inspector',
            timestamp: Date.now(),
          });
        },
      });
      inputContainer.prepend(label);
      positionRow.appendChild(inputContainer);
    }
    section.appendChild(positionRow);

    // Rotation row
    const rotationLabel = document.createElement('div');
    rotationLabel.textContent = 'Rotation';
    rotationLabel.style.cssText = 'font-size:10px;letter-spacing:0.08em;text-transform:uppercase;color:var(--suite-fg-2);padding-top:4px;';
    section.appendChild(rotationLabel);

    const rotationRow = document.createElement('div');
    rotationRow.style.cssText = 'display:grid;grid-template-columns:repeat(3, 1fr);gap:4px;margin-bottom:8px;';

    for (const axis of ['x', 'y', 'z'] as const) {
      const label = document.createElement('span');
      label.textContent = axis.toUpperCase();
      label.style.cssText = 'font-size:9px;color:var(--suite-fg-2);';

      const { container: inputContainer, input } = this.createTransformNumberInput({
        value: String(transform.rotation[axis]?.toFixed?.(2) ?? transform.rotation?.[axis] ?? 0),
        step: '0.1',
        onChange: (value) => {
          gameBus.emit('EDITOR_UPDATE_COMPONENT', {
            entityId,
            componentName: 'transform',
            path: ['rotation', axis],
            value,
            source: 'editor_inspector',
            timestamp: Date.now(),
          });
        },
      });
      inputContainer.prepend(label);
      rotationRow.appendChild(inputContainer);
    }
    section.appendChild(rotationRow);

    // Scale row
    const scaleLabel = document.createElement('div');
    scaleLabel.textContent = 'Scale';
    scaleLabel.style.cssText = 'font-size:10px;letter-spacing:0.08em;text-transform:uppercase;color:var(--suite-fg-2);padding-top:4px;';
    section.appendChild(scaleLabel);

    const scaleRow = document.createElement('div');
    scaleRow.style.cssText = 'display:grid;grid-template-columns:repeat(3, 1fr);gap:4px;margin-bottom:8px;';

    for (const axis of ['x', 'y', 'z'] as const) {
      const label = document.createElement('span');
      label.textContent = axis.toUpperCase();
      label.style.cssText = 'font-size:9px;color:var(--suite-fg-2);';

      const { container: inputContainer, input } = this.createTransformNumberInput({
        value: String(transform.scale[axis]?.toFixed?.(2) ?? transform.scale?.[axis] ?? 1),
        step: '0.1',
        onChange: (value) => {
          gameBus.emit('EDITOR_UPDATE_COMPONENT', {
            entityId,
            componentName: 'transform',
            path: ['scale', axis],
            value,
            source: 'editor_inspector',
            timestamp: Date.now(),
          });
        },
      });
      inputContainer.prepend(label);
      scaleRow.appendChild(inputContainer);
    }
    section.appendChild(scaleRow);

    return section;
  }

  private createTransformNumberInput(options: { value: string; step: string; onChange: (value: number) => void }): { container: HTMLDivElement; input: HTMLInputElement } {
    const container = document.createElement('div');
    container.style.cssText = 'display:flex;flex-direction:column;gap:2px;';

    const input = document.createElement('input');
    input.type = 'number';
    input.value = options.value;
    input.step = options.step;
    input.style.cssText = 'width:100%;height:24px;background:var(--suite-bg-0);border:1px solid var(--suite-border);color:var(--suite-fg-0);padding:0 4px;box-sizing:border-box;';
    input.dataset.uiInteractive = 'true';

    const commitInputValue = (): void => {
      const value = Number.parseFloat(input.value);
      if (!Number.isFinite(value)) return;
      options.onChange(value);
    };

    input.addEventListener('input', commitInputValue);
    input.addEventListener('change', commitInputValue);

    container.append(input);
    return { container, input };
  }

  private createWhiteboxOptionsSection(): HTMLDivElement {
    const section = this.createSection('Whitebox Mode');
    const buttonGroup = document.createElement('div');
    buttonGroup.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;';

    this.whiteboxBehaviorButtons = {
      solid: this.createActionButton('Solid', () => this.requestWhiteboxBehavior('solid')),
      trigger: this.createActionButton('Trigger', () => this.requestWhiteboxBehavior('trigger')),
      hazard: this.createActionButton('Hazard', () => this.requestWhiteboxBehavior('hazard')),
    };

    buttonGroup.append(
      this.whiteboxBehaviorButtons.solid,
      this.whiteboxBehaviorButtons.trigger,
      this.whiteboxBehaviorButtons.hazard,
    );
    section.appendChild(buttonGroup);
    return section;
  }

  private requestWhiteboxBehavior(behavior: 'solid' | 'trigger' | 'hazard'): void {
    this.currentWhiteboxBehavior = behavior;
    this.updateWhiteboxBehaviorButtons();
    gameBus.emit('EDITOR_WHITEBOX_BEHAVIOR_CHANGED', {
      entityId: 'editor_whitebox',
      behavior,
      timestamp: Engine.time?.now?.() ?? Date.now(),
    });
  }

  private updateWhiteboxBehaviorButtons(): void {
    for (const behavior of ['solid', 'trigger', 'hazard'] as const) {
      const button = this.whiteboxBehaviorButtons[behavior];
      if (!button) continue;
      const isActive = this.currentWhiteboxBehavior === behavior;
      button.style.borderColor = isActive ? 'var(--suite-accent)' : 'var(--suite-border)';
      button.style.background = isActive ? 'rgba(0, 217, 255, 0.15)' : 'var(--suite-bg-2)';
      button.style.color = isActive ? 'var(--suite-accent)' : 'var(--suite-fg-0)';
    }
  }

  private renderComponentSection(entityId: string, component: { name: string; data: any }): HTMLElement {
    const section = this.createSection(component.name);

    if (component.name === 'enemySpawnPoint') {
      this.appendNumberInput(section, 'Max Alive', component.data?.maxAlive ?? 1, (value) => {
        this.emitComponentUpdate(entityId, 'enemySpawnPoint', ['maxAlive'], Math.max(1, Math.floor(value)));
      });
      this.appendNumberInput(section, 'Respawn Delay (s)', component.data?.respawnDelaySec ?? 5, (value) => {
        this.emitComponentUpdate(entityId, 'enemySpawnPoint', ['respawnDelaySec'], Math.max(0.25, value));
      });
      this.appendNumberInput(section, 'Spawn Radius', component.data?.spawnRadius ?? 0, (value) => {
        this.emitComponentUpdate(entityId, 'enemySpawnPoint', ['spawnRadius'], Math.max(0, value));
      });
      this.appendSelectInput(section, 'Enemy Type', String(component.data?.enemyType ?? 'default'), [
        { value: 'default', label: 'Zombie (default)' },
        { value: 'flyingMask', label: 'Flying Mask' },
      ], (value) => {
        this.emitComponentUpdate(entityId, 'enemySpawnPoint', ['enemyType'], value);
      });
      this.appendSelectInput(section, 'Variant', String(component.data?.variantId ?? 'decay-husk'), [
        { value: 'decay-husk', label: 'decay-husk' },
        { value: 'canopy-stalker', label: 'canopy-stalker' },
        { value: 'rot-mask', label: 'rot-mask' },
      ], (value) => {
        this.emitComponentUpdate(entityId, 'enemySpawnPoint', ['variantId'], value);
      });
      this.appendCheckbox(section, 'Hide In Play', component.data?.hideInPlay !== false, (checked) => {
        this.emitComponentUpdate(entityId, 'enemySpawnPoint', ['hideInPlay'], checked);
      });
      return section;
    }

    if (component.name === 'light') {
      const type = String(component.data?.type ?? 'spot');
      this.appendSelectInput(section, 'Light Type', type, [
        { value: 'point', label: 'Point' },
        { value: 'spot', label: 'Spot' },
      ], (value) => {
        this.emitComponentUpdate(entityId, 'light', ['type'], value);
      });
      this.appendColorInput(section, 'Color', Number(component.data?.color ?? 0xffffff), (value) => {
        this.emitComponentUpdate(entityId, 'light', ['color'], value);
      });
      this.appendNumberInput(section, 'Intensity', Number(component.data?.intensity ?? 1), (value) => {
        this.emitComponentUpdate(entityId, 'light', ['intensity'], Math.max(0, value));
      }, { step: 0.05, min: 0 });
      this.appendNumberInput(section, 'Distance', Number(component.data?.distance ?? 0), (value) => {
        this.emitComponentUpdate(entityId, 'light', ['distance'], Math.max(0, value));
      }, { step: 0.5, min: 0 });
      this.appendNumberInput(section, 'Decay', Number(component.data?.decay ?? 2), (value) => {
        this.emitComponentUpdate(entityId, 'light', ['decay'], Math.max(0, value));
      }, { step: 0.1, min: 0 });
      if (type === 'spot') {
        this.appendNumberInput(section, 'Angle', Number(component.data?.angle ?? Math.PI * 0.34), (value) => {
          this.emitComponentUpdate(entityId, 'light', ['angle'], Math.max(0, value));
        }, { step: 0.05, min: 0, max: Math.PI / 2 });
        this.appendNumberInput(section, 'Penumbra', Number(component.data?.penumbra ?? 0.2), (value) => {
          this.emitComponentUpdate(entityId, 'light', ['penumbra'], Math.max(0, Math.min(1, value)));
        }, { step: 0.05, min: 0, max: 1 });
      }
      this.appendCheckbox(section, 'Cast Shadow', component.data?.castShadow !== false, (checked) => {
        this.emitComponentUpdate(entityId, 'light', ['castShadow'], checked);
      });
      return section;
    }

    if (component.name === 'enemySpawner') {
      this.appendNumberInput(section, 'Max Alive', component.data?.maxAlive ?? 6, (value) => {
        this.emitComponentUpdate(entityId, 'enemySpawner', ['maxAlive'], Math.max(1, Math.floor(value)));
      });
      this.appendNumberInput(section, 'Spawn Interval (s)', component.data?.spawnIntervalSec ?? 3, (value) => {
        this.emitComponentUpdate(entityId, 'enemySpawner', ['spawnIntervalSec'], Math.max(0.25, value));
      });
      this.appendNumberInput(section, 'Spawn Radius', component.data?.spawnRadius ?? 8, (value) => {
        this.emitComponentUpdate(entityId, 'enemySpawner', ['spawnRadius'], Math.max(0, value));
      });

      const pool = Array.isArray(component.data?.enemyPool) ? component.data.enemyPool : [];
      const primary = (pool[0] ?? {}) as Record<string, unknown>;
      const secondary = (pool[1] ?? {}) as Record<string, unknown>;
      this.appendSelectInput(section, 'Primary Enemy', String(primary.enemyType ?? 'default'), [
        { value: 'default', label: 'Zombie (default)' },
        { value: 'flyingMask', label: 'Flying Mask' },
      ], (value) => {
        this.emitComponentUpdate(entityId, 'enemySpawner', ['enemyPool', 0, 'enemyType'], value);
      });
      this.appendSelectInput(section, 'Primary Variant', String(primary.variantId ?? 'decay-husk'), [
        { value: 'decay-husk', label: 'decay-husk' },
        { value: 'canopy-stalker', label: 'canopy-stalker' },
        { value: 'rot-mask', label: 'rot-mask' },
      ], (value) => {
        this.emitComponentUpdate(entityId, 'enemySpawner', ['enemyPool', 0, 'variantId'], value);
      });
      this.appendSelectInput(section, 'Secondary Enemy', String(secondary.enemyType ?? 'flyingMask'), [
        { value: 'default', label: 'Zombie (default)' },
        { value: 'flyingMask', label: 'Flying Mask' },
      ], (value) => {
        this.emitComponentUpdate(entityId, 'enemySpawner', ['enemyPool', 1, 'enemyType'], value);
      });
      this.appendSelectInput(section, 'Secondary Variant', String(secondary.variantId ?? 'rot-mask'), [
        { value: 'decay-husk', label: 'decay-husk' },
        { value: 'canopy-stalker', label: 'canopy-stalker' },
        { value: 'rot-mask', label: 'rot-mask' },
      ], (value) => {
        this.emitComponentUpdate(entityId, 'enemySpawner', ['enemyPool', 1, 'variantId'], value);
      });
      this.appendCheckbox(section, 'Hide In Play', component.data?.hideInPlay !== false, (checked) => {
        this.emitComponentUpdate(entityId, 'enemySpawner', ['hideInPlay'], checked);
      });
      return section;
    }

    if (component.name === 'navMeshInit') {
      this.appendCheckbox(section, 'Rebuild On Load', component.data?.rebuildOnLoad !== false, (checked) => {
        this.emitComponentUpdate(entityId, 'navMeshInit', ['rebuildOnLoad'], checked);
      });
      this.appendCheckbox(section, 'Run Once', component.data?.once !== false, (checked) => {
        this.emitComponentUpdate(entityId, 'navMeshInit', ['once'], checked);
      });
      this.appendCheckbox(section, 'Hide In Play', component.data?.hideInPlay !== false, (checked) => {
        this.emitComponentUpdate(entityId, 'navMeshInit', ['hideInPlay'], checked);
      });
      return section;
    }

    const pre = document.createElement('pre');
    pre.textContent = JSON.stringify(component.data, null, 2);
    pre.style.cssText = 'font-size:10px;color:var(--suite-fg-2);overflow:auto;max-height:120px;margin:0;';
    section.appendChild(pre);
    return section;
  }

  private emitComponentUpdate(
    entityId: string,
    componentName: string,
    path: Array<string | number>,
    value: unknown,
  ): void {
    gameBus.emit('EDITOR_UPDATE_COMPONENT', {
      entityId,
      componentName,
      path,
      value,
      source: 'editor_inspector',
      timestamp: Date.now(),
    });
  }

  private appendNumberInput(
    section: HTMLElement,
    labelText: string,
    initial: number,
    onCommit: (value: number) => void,
    options: { step?: number; min?: number; max?: number } = {},
  ): void {
    const step = options.step ?? 0.1;
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:6px;margin-bottom:4px;';

    const label = document.createElement('span');
    label.textContent = labelText;
    label.style.cssText = 'font-size:11px;color:var(--suite-fg-2);width:110px;';

    const input = document.createElement('input');
    input.type = 'number';
    input.value = String(Number.isFinite(initial) ? initial : 0);
    input.step = String(step);
    if (options.min !== undefined) input.min = String(options.min);
    if (options.max !== undefined) input.max = String(options.max);
    input.style.cssText = 'width:150px;height:24px;background:var(--suite-bg-0);border:1px solid var(--suite-border);color:var(--suite-fg-0);padding:0 18px 0 8px;box-sizing:border-box;';
    input.dataset.uiInteractive = 'true';
    input.classList.add('ep-num');

    const commitInputValue = (): void => {
      const value = Number.parseFloat(input.value);
      if (!Number.isFinite(value)) return;
      const clamped = Number.isFinite(value)
        ? Math.min(options.max ?? value, Math.max(options.min ?? value, value))
        : value;
      onCommit(clamped);
      input.value = String(clamped);
    };

    input.addEventListener('input', commitInputValue);
    input.addEventListener('change', commitInputValue);

    row.append(label, input);
    section.appendChild(row);
  }

  private appendSelectInput(
    section: HTMLElement,
    labelText: string,
    currentValue: string,
    options: Array<{ value: string; label: string }>,
    onCommit: (value: string) => void,
  ): void {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:6px;margin-bottom:4px;';

    const label = document.createElement('span');
    label.textContent = labelText;
    label.style.cssText = 'font-size:11px;color:var(--suite-fg-2);width:110px;';

    const select = document.createElement('select');
    select.style.cssText = 'width:150px;height:24px;background:var(--suite-bg-0);border:1px solid var(--suite-border);color:var(--suite-fg-0);';
    for (const option of options) {
      const node = document.createElement('option');
      node.value = option.value;
      node.textContent = option.label;
      if (option.value === currentValue) {
        node.selected = true;
      }
      select.appendChild(node);
    }
    select.addEventListener('change', () => onCommit(select.value));

    row.append(label, select);
    section.appendChild(row);
  }

  private appendColorInput(
    section: HTMLElement,
    labelText: string,
    currentValue: number,
    onCommit: (value: number) => void,
  ): void {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:6px;margin-bottom:4px;';

    const label = document.createElement('span');
    label.textContent = labelText;
    label.style.cssText = 'font-size:11px;color:var(--suite-fg-2);width:110px;';

    const input = document.createElement('input');
    input.type = 'color';
    input.value = this.formatHexColor(currentValue);
    input.style.cssText = 'width:70px;height:28px;border:1px solid var(--suite-border);padding:0;cursor:pointer;';
    input.addEventListener('change', () => {
      const value = this.parseHexColor(input.value);
      if (value !== null) {
        onCommit(value);
      }
    });

    row.append(label, input);
    section.appendChild(row);
  }

  private formatHexColor(value: number): string {
    return `#${Math.max(0, value).toString(16).padStart(6, '0').slice(-6)}`;
  }

  private parseHexColor(value: string): number | null {
    if (typeof value !== 'string' || !value.startsWith('#')) {
      return null;
    }
    const parsed = Number.parseInt(value.slice(1), 16);
    return Number.isFinite(parsed) ? parsed : null;
  }

  private appendCheckbox(
    section: HTMLElement,
    labelText: string,
    checked: boolean,
    onCommit: (value: boolean) => void,
  ): void {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:8px;margin-bottom:4px;';

    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = checked;
    input.style.cssText = 'accent-color:#67a8ff;';
    input.addEventListener('change', () => onCommit(input.checked));

    const label = document.createElement('span');
    label.textContent = labelText;
    label.style.cssText = 'font-size:11px;color:var(--suite-fg-2);';

    row.append(input, label);
    section.appendChild(row);
  }

  private updateToolButtons(): void {
    const setState = (button: HTMLButtonElement, active: boolean): void => {
      button.style.background = active ? 'var(--suite-bg-selected)' : 'var(--suite-bg-2)';
      button.style.borderColor = active ? 'var(--suite-accent)' : 'var(--suite-border)';
      button.style.color = 'var(--suite-fg-0)';
      button.style.fontWeight = active ? 'bold' : 'normal';
    };

    setState(this.selectToolButton, this.currentEditorTool === 'SELECT' && this.currentEditorMode === 'OBJECT_SELECT');
    setState(this.paintToolButton, this.currentEditorTool === 'PAINT');
    setState(this.terrainToolButton, this.currentEditorTool === 'TERRAIN');
    setState(this.whiteboxToolButton, this.currentEditorTool === 'WHITEBOX');
    setState(this.splineToolButton, this.currentEditorMode === 'SPLINE_DRAFTING');
  }

  private emitPainterConfigChanged(): void {
    gameBus.emit('EDITOR_PAINTER_CONFIG_CHANGED', {
      selectedPrefabId: this.painterConfig.selectedPrefabId,
      spacing: this.painterConfig.spacing,
      randomRotation: this.painterConfig.randomRotation,
      randomScaleMin: this.painterConfig.randomScaleMin,
      randomScaleMax: this.painterConfig.randomScaleMax,
      timestamp: Date.now(),
    });
  }

  private emitSplineConfigChanged(): void {
    gameBus.emit('SPLINE_DRAFTING_CONFIG_UPDATED', {
      prefabId: this.splineConfig.selectedPrefabId,
      segmentSpacing: this.splineConfig.segmentSpacing,
      curveResolution: this.splineConfig.curveResolution,
      placeAsPrefabs: this.splineConfig.placeAsPrefabs,
      source: 'ui',
      timestamp: Date.now(),
    });
  }

  private renderSplineDraftingOptions(): void {
    this.safeReplaceChildren(this.toolOptionsSection);

    const section = this.createSection('Spline Drafting');
    const instruction = document.createElement('div');
    instruction.textContent = 'Click to place spline control points. Press Enter to commit or C to clear the draft.';
    instruction.style.cssText = 'font-size:11px;color:var(--suite-fg-2);margin-bottom:8px;';
    section.appendChild(instruction);

    const prefabEntries = Engine.getEditorMenu()?.getSpawnLibraryEntries()?.filter((entry) => {
      const idLower = String(entry.id ?? '').toLowerCase();
      const labelLower = String(entry.label ?? '').toLowerCase();
      const categoryLower = String(entry.category ?? '').toLowerCase();
      return idLower.includes('wall') || labelLower.includes('wall') || categoryLower.includes('wall');
    }) ?? [];

    if (prefabEntries.length > 0) {
      if (!this.splineConfig.selectedPrefabId || !prefabEntries.some((entry) => entry.id === this.splineConfig.selectedPrefabId)) {
        this.splineConfig.selectedPrefabId = prefabEntries[0].id;
      }

      const prefabRow = document.createElement('div');
      prefabRow.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin-bottom:8px;';
      const prefabLabel = document.createElement('span');
      prefabLabel.textContent = 'Wall Prefab';
      prefabLabel.style.cssText = 'font-size:11px;color:var(--suite-fg-2);';
      const prefabSelect = document.createElement('select');
      prefabSelect.style.cssText = 'width:100%;height:28px;background:var(--suite-bg-0);border:1px solid var(--suite-border);color:var(--suite-fg-0);padding:0 8px;';
      for (const entry of prefabEntries) {
        const option = document.createElement('option');
        option.value = entry.id;
        option.textContent = `${entry.label ?? entry.id} (${entry.category})`;
        prefabSelect.appendChild(option);
      }
      prefabSelect.value = this.splineConfig.selectedPrefabId;
      prefabSelect.addEventListener('change', () => {
        this.splineConfig.selectedPrefabId = prefabSelect.value || null;
        this.emitSplineConfigChanged();
      });
      prefabRow.append(prefabLabel, prefabSelect);
      section.append(prefabRow);
    } else {
      const noPrefabs = document.createElement('div');
      noPrefabs.textContent = 'No wall prefabs are available in the spawn library. Spline will commit as raw spline geometry.';
      noPrefabs.style.cssText = 'font-size:11px;color:var(--suite-fg-2);margin-bottom:8px;';
      section.appendChild(noPrefabs);
      this.splineConfig.selectedPrefabId = null;
    }

    const spacingRow = document.createElement('div');
    spacingRow.style.cssText = 'display:flex;align-items:center;gap:8px;margin-bottom:8px;';
    const spacingLabel = document.createElement('span');
    spacingLabel.textContent = 'Segment Spacing';
    spacingLabel.style.cssText = 'font-size:11px;color:var(--suite-fg-2);width:100px;';
    const spacingInput = document.createElement('input');
    spacingInput.type = 'number';
    spacingInput.step = '0.1';
    spacingInput.min = '0.1';
    spacingInput.value = String(this.splineConfig.segmentSpacing);
    spacingInput.style.cssText = 'width:80px;height:24px;background:var(--suite-bg-0);border:1px solid var(--suite-border);color:var(--suite-fg-0);padding:0 6px;';
    spacingInput.addEventListener('change', () => {
      const value = Number.parseFloat(spacingInput.value);
      if (!Number.isFinite(value) || value <= 0) {
        spacingInput.value = String(this.splineConfig.segmentSpacing);
        return;
      }
      this.splineConfig.segmentSpacing = value;
      this.emitSplineConfigChanged();
    });
    spacingRow.append(spacingLabel, spacingInput);
    section.append(spacingRow);

    const resolutionRow = document.createElement('div');
    resolutionRow.style.cssText = 'display:flex;align-items:center;gap:8px;margin-bottom:8px;';
    const resolutionLabel = document.createElement('span');
    resolutionLabel.textContent = 'Curve Resolution';
    resolutionLabel.style.cssText = 'font-size:11px;color:var(--suite-fg-2);width:100px;';
    const resolutionInput = document.createElement('input');
    resolutionInput.type = 'number';
    resolutionInput.step = '1';
    resolutionInput.min = '4';
    resolutionInput.value = String(this.splineConfig.curveResolution);
    resolutionInput.style.cssText = 'width:80px;height:24px;background:var(--suite-bg-0);border:1px solid var(--suite-border);color:var(--suite-fg-0);padding:0 6px;';
    resolutionInput.addEventListener('change', () => {
      const value = Number.parseInt(resolutionInput.value, 10);
      if (!Number.isFinite(value) || value < 4) {
        resolutionInput.value = String(this.splineConfig.curveResolution);
        return;
      }
      this.splineConfig.curveResolution = value;
      this.emitSplineConfigChanged();
    });
    resolutionRow.append(resolutionLabel, resolutionInput);
    section.append(resolutionRow);

    const prefabsToggleRow = document.createElement('div');
    prefabsToggleRow.style.cssText = 'display:flex;align-items:center;gap:8px;margin-bottom:12px;';
    const prefabsToggleLabel = document.createElement('span');
    prefabsToggleLabel.textContent = 'Spawn walls from spline';
    prefabsToggleLabel.style.cssText = 'font-size:11px;color:var(--suite-fg-2);';
    const prefabsToggle = document.createElement('input');
    prefabsToggle.type = 'checkbox';
    prefabsToggle.checked = this.splineConfig.placeAsPrefabs;
    prefabsToggle.addEventListener('change', () => {
      this.splineConfig.placeAsPrefabs = prefabsToggle.checked;
      this.emitSplineConfigChanged();
    });
    prefabsToggleRow.append(prefabsToggle, prefabsToggleLabel);
    section.append(prefabsToggleRow);

    const buttonRow = document.createElement('div');
    buttonRow.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;';
    buttonRow.append(
      this.createActionButton('Commit Spline', () => {
        gameBus.emit('SPLINE_DRAFTING_COMMIT_REQUESTED', {
          source: 'ui',
          timestamp: Date.now(),
        });
      }),
      this.createActionButton('Clear Draft', () => {
        gameBus.emit('SPLINE_DRAFTING_CLEAR_REQUESTED', {
          source: 'ui',
          timestamp: Date.now(),
        });
      }),
    );

    section.appendChild(buttonRow);
    this.toolOptionsSection.appendChild(section);
    this.toolOptionsSection.style.display = 'block';
  }

  private renderPaintToolOptions(): void {
    this.safeReplaceChildren(this.toolOptionsSection);

    const section = this.createSection('Paint Tool');
    const instruction = document.createElement('div');
    instruction.textContent = 'Choose a demo foliage prefab to paint onto the ground.';
    instruction.style.cssText = 'font-size:11px;color:var(--suite-fg-2);margin-bottom:6px;';
    section.appendChild(instruction);

    const demoPaintPrefabIds = new Set([ 
      'tree_pine',
      'tree_dead',
      'vegetation_vine',
      'vegetation_grass_cluster',
      'vegetation_mushroom_cluster',
    ]);

    const paintablePrefabs = Engine.getEditorMenu()?.getSpawnLibraryEntries()?.filter((entry) => {
      return demoPaintPrefabIds.has(entry.id);
    }) ?? [];

    if (paintablePrefabs.length === 0) {
      const empty = document.createElement('div');
      empty.textContent = 'No demo foliage spawn entries are available yet.';
      empty.style.cssText = 'font-size:11px;color:var(--suite-fg-2);padding:8px 0;';
      section.appendChild(empty);
      this.toolOptionsSection.appendChild(section);
      this.toolOptionsSection.style.display = 'block';
      return;
    }

    if (!this.painterConfig.selectedPrefabId || !paintablePrefabs.some((entry) => entry.id === this.painterConfig.selectedPrefabId)) {
      this.painterConfig.selectedPrefabId = paintablePrefabs[0].id;
    }
    this.emitPainterConfigChanged();

    const prefabRow = document.createElement('div');
    prefabRow.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin-bottom:8px;';
    const prefabLabel = document.createElement('span');
    prefabLabel.textContent = 'Prefab';
    prefabLabel.style.cssText = 'font-size:11px;color:var(--suite-fg-2);';
    const prefabSelect = document.createElement('select');
    prefabSelect.style.cssText = 'width:100%;height:28px;background:var(--suite-bg-0);border:1px solid var(--suite-border);color:var(--suite-fg-0);padding:0 8px;';
    for (const entry of paintablePrefabs) {
      const option = document.createElement('option');
      option.value = entry.id;
      option.textContent = `${entry.label ?? entry.id} (${entry.category})`;
      prefabSelect.appendChild(option);
    }
    prefabSelect.value = this.painterConfig.selectedPrefabId;
    prefabSelect.addEventListener('change', () => {
      this.painterConfig.selectedPrefabId = prefabSelect.value || null;
      this.emitPainterConfigChanged();
    });
    prefabRow.append(prefabLabel, prefabSelect);
    section.appendChild(prefabRow);

    const spacingRow = document.createElement('div');
    spacingRow.style.cssText = 'display:flex;align-items:center;gap:8px;margin-bottom:8px;';
    const spacingLabel = document.createElement('span');
    spacingLabel.textContent = 'Spacing';
    spacingLabel.style.cssText = 'font-size:11px;color:var(--suite-fg-2);width:80px;';
    const spacingInput = document.createElement('input');
    spacingInput.type = 'number';
    spacingInput.step = '0.1';
    spacingInput.min = '0.1';
    spacingInput.value = String(this.painterConfig.spacing);
    spacingInput.style.cssText = 'width:80px;height:24px;background:var(--suite-bg-0);border:1px solid var(--suite-border);color:var(--suite-fg-0);padding:0 6px;';
    spacingInput.addEventListener('change', () => {
      const value = Number.parseFloat(spacingInput.value);
      if (!Number.isFinite(value) || value <= 0) return;
      this.painterConfig.spacing = value;
      this.emitPainterConfigChanged();
    });
    spacingRow.append(spacingLabel, spacingInput);
    section.appendChild(spacingRow);

    const rotationRow = document.createElement('div');
    rotationRow.style.cssText = 'display:flex;align-items:center;gap:8px;margin-bottom:8px;';
    const rotationLabel = document.createElement('span');
    rotationLabel.textContent = 'Random Rotation';
    rotationLabel.style.cssText = 'font-size:11px;color:var(--suite-fg-2);width:80px;';
    const rotationInput = document.createElement('input');
    rotationInput.type = 'number';
    rotationInput.step = '1';
    rotationInput.min = '0';
    rotationInput.max = '360';
    rotationInput.value = String(this.painterConfig.randomRotation);
    rotationInput.style.cssText = 'width:80px;height:24px;background:var(--suite-bg-0);border:1px solid var(--suite-border);color:var(--suite-fg-0);padding:0 6px;';
    rotationInput.addEventListener('change', () => {
      const value = Number.parseFloat(rotationInput.value);
      if (!Number.isFinite(value) || value < 0) return;
      this.painterConfig.randomRotation = Math.min(360, value);
      rotationInput.value = String(this.painterConfig.randomRotation);
      this.emitPainterConfigChanged();
    });
    rotationRow.append(rotationLabel, rotationInput);
    section.appendChild(rotationRow);

    const scaleRow = document.createElement('div');
    scaleRow.style.cssText = 'display:flex;align-items:center;gap:8px;margin-bottom:8px;';
    const scaleLabel = document.createElement('span');
    scaleLabel.textContent = 'Scale Range';
    scaleLabel.style.cssText = 'font-size:11px;color:var(--suite-fg-2);width:80px;';
    const minScaleInput = document.createElement('input');
    minScaleInput.type = 'number';
    minScaleInput.step = '0.05';
    minScaleInput.min = '0.01';
    minScaleInput.value = String(this.painterConfig.randomScaleMin);
    minScaleInput.style.cssText = 'width:80px;height:24px;background:var(--suite-bg-0);border:1px solid var(--suite-border);color:var(--suite-fg-0);padding:0 6px;';
    const maxScaleInput = document.createElement('input');
    maxScaleInput.type = 'number';
    maxScaleInput.step = '0.05';
    maxScaleInput.min = '0.01';
    maxScaleInput.value = String(this.painterConfig.randomScaleMax);
    maxScaleInput.style.cssText = 'width:80px;height:24px;background:var(--suite-bg-0);border:1px solid var(--suite-border);color:var(--suite-fg-0);padding:0 6px;';
    minScaleInput.addEventListener('change', () => {
      const value = Number.parseFloat(minScaleInput.value);
      if (!Number.isFinite(value) || value <= 0) return;
      this.painterConfig.randomScaleMin = Math.min(value, this.painterConfig.randomScaleMax);
      minScaleInput.value = String(this.painterConfig.randomScaleMin);
      this.emitPainterConfigChanged();
    });
    maxScaleInput.addEventListener('change', () => {
      const value = Number.parseFloat(maxScaleInput.value);
      if (!Number.isFinite(value) || value <= 0) return;
      this.painterConfig.randomScaleMax = Math.max(value, this.painterConfig.randomScaleMin);
      maxScaleInput.value = String(this.painterConfig.randomScaleMax);
      this.emitPainterConfigChanged();
    });
    const scaleInputs = document.createElement('div');
    scaleInputs.style.cssText = 'display:flex;gap:4px;';
    scaleInputs.append(minScaleInput, maxScaleInput);
    scaleRow.append(scaleLabel, scaleInputs);
    section.appendChild(scaleRow);

    this.toolOptionsSection.appendChild(section);
    this.toolOptionsSection.style.display = 'block';
    this.emitPainterConfigChanged();
  }

  private renderTerrainToolOptions(): void {
    this.safeReplaceChildren(this.toolOptionsSection);

    const section = this.createSection('Terrain Pen');
    const instruction = document.createElement('div');
    instruction.textContent = 'Click and drag on the terrain to raise or lower the ground. Hold Shift to invert the brush.';
    instruction.style.cssText = 'font-size:11px;color:var(--suite-fg-2);margin-bottom:6px;';
    section.appendChild(instruction);

    const info = document.createElement('div');
    info.textContent = 'Use the top bar or this panel to switch tools. The terrain pen is active while this tool is selected.';
    info.style.cssText = 'font-size:11px;color:var(--suite-fg-2);padding:4px 0;';
    section.appendChild(info);

    this.toolOptionsSection.appendChild(section);
    this.toolOptionsSection.style.display = 'block';
  }

  private updateToolOptions(): void {
    // Hide tool options by default
    this.toolOptionsSection.style.display = 'none';
    this.safeReplaceChildren(this.toolOptionsSection);

    if (this.currentEditorTool === 'WHITEBOX') {
      this.toolOptionsSection.appendChild(this.whiteboxOptionsSection);
      this.toolOptionsSection.style.display = 'block';
      this.updateWhiteboxBehaviorButtons();
      return;
    }

    if (this.currentEditorTool === 'PAINT') {
      this.renderPaintToolOptions();
      return;
    }

    if (this.currentEditorTool === 'TERRAIN') {
      this.renderTerrainToolOptions();
      return;
    }

    if (this.currentEditorMode === 'SPLINE_DRAFTING') {
      this.renderSplineDraftingOptions();
      return;
    }

    if (this.currentEditorMode !== 'WALL_DRAFTING') {
      if (this.biomeSelectorUI) {
        this.biomeSelectorUI.destroy?.();
        this.biomeSelectorUI = null;
      }
      return;
    }

    // Create biome selector UI for wall drafting
    try {
      const biomeSystem = Engine.getBiomeSystem();
      const wallDraftingTool = Engine.getWallDraftingTool();

      if (!biomeSystem || !wallDraftingTool) {
        if (this.biomeSelectorUI) {
          this.biomeSelectorUI.destroy?.();
          this.biomeSelectorUI = null;
        }
        this.toolOptionsSection.style.display = 'none';
        console.warn('[InspectorPanel] BiomeSystem or WallDraftingTool not available yet');
        return;
      }

      if (!this.biomeSelectorUI) {
        this.biomeSelectorUI = new BiomeSelectorUI(biomeSystem, wallDraftingTool);
      }

      if (!this.toolOptionsSection.contains(this.biomeSelectorUI.getElement())) {
        this.toolOptionsSection.appendChild(this.biomeSelectorUI.getElement());
      }
      this.toolOptionsSection.style.display = 'block';
    } catch (error) {
      console.error('[InspectorPanel] Error creating BiomeSelectorUI', error);
    }
  }
}
