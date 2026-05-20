import { EditorSelectionStore } from './EditorSelectionStore';
import { getGlobalSelectionStore } from './GlobalSelectionStore';
import { gameBus } from '@engine/1-kernel/core/public-api';

interface InspectorPanelOptions {
  selectionStore: EditorSelectionStore;
  toggleFeature: (feature: 'fog' | 'audio' | 'debugTools') => void;
  requestTool: (tool: 'SELECT' | 'PAINT' | 'WHITEBOX') => void;
}

export class InspectorPanel {
  private readonly root: HTMLDivElement;
  private readonly selectionLine: HTMLDivElement;
  private readonly componentSection: HTMLDivElement;
  private readonly destroyFns: Array<() => void> = [];
  private currentSelectionType: 'none' | 'map-node' | 'entity' | 'entities' = 'none';
  private lastEntitySelectionPayload: any = null;
  private selectionPullFrame: number | null = null;
  private lastSelectionVersion = -1;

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
    toolSection.append(
      this.createActionButton('Select', () => this.options.requestTool('SELECT')),
      this.createActionButton('Paint', () => this.options.requestTool('PAINT')),
      this.createActionButton('Whitebox', () => this.options.requestTool('WHITEBOX')),
    );

    const featureSection = this.createSection('World Toggles');
    featureSection.append(
      this.createActionButton('Toggle Fog', () => this.options.toggleFeature('fog')),
      this.createActionButton('Toggle Audio', () => this.options.toggleFeature('audio')),
      this.createActionButton('Toggle Debug Tools', () => this.options.toggleFeature('debugTools')),
    );

    this.componentSection = document.createElement('div');
    this.componentSection.style.cssText = 'padding:8px;';
    this.root.append(this.selectionLine, this.componentSection, toolSection, featureSection);

    const unsub = this.options.selectionStore.subscribe((state) => {
      const next = state.label ?? state.nodeId ?? 'none';
      this.selectionLine.textContent = `Selection: ${next}`;
      this.currentSelectionType = state.type;
      if (state.type === 'entity' && this.lastEntitySelectionPayload?.entityId === state.nodeId) {
        this.renderComponents(this.lastEntitySelectionPayload);
      } else if (state.type === 'entities') {
        this.renderMultiSelectionSummary(state.selectedIds ?? []);
      } else if (state.type === 'none') {
        this.componentSection.replaceChildren();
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
      'height:28px',
      'border:1px solid var(--suite-border)',
      'background:var(--suite-bg-2)',
      'color:var(--suite-fg-0)',
      'text-align:left',
      'padding:0 8px',
      'cursor:pointer',
      'font-size:12px',
    ].join(';');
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
      this.componentSection.appendChild(this.renderComponentSection(payload.entityId, component));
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
      const inputContainer = document.createElement('div');
      inputContainer.style.cssText = 'display:flex;flex-direction:column;gap:2px;';

      const label = document.createElement('span');
      label.textContent = axis.toUpperCase();
      label.style.cssText = 'font-size:9px;color:var(--suite-fg-2);';

      const input = document.createElement('input');
      input.type = 'number';
      input.value = String(transform.position[axis]?.toFixed?.(2) ?? transform.position[axis] ?? 0);
      input.step = '0.1';
      input.style.cssText = 'width:100%;height:24px;background:var(--suite-bg-0);border:1px solid var(--suite-border);color:var(--suite-fg-0);padding:0 4px;box-sizing:border-box;';
      input.dataset.uiInteractive = 'true';

      input.addEventListener('change', () => {
        gameBus.emit('EDITOR_UPDATE_COMPONENT', {
          entityId,
          componentName: 'transform',
          path: ['position', axis],
          value: parseFloat(input.value),
          source: 'editor_inspector',
          timestamp: Date.now(),
        });
      });

      input.addEventListener('input', () => {
        // Real-time update on input
        gameBus.emit('EDITOR_UPDATE_COMPONENT', {
          entityId,
          componentName: 'transform',
          path: ['position', axis],
          value: parseFloat(input.value) || 0,
          source: 'editor_inspector',
          timestamp: Date.now(),
        });
      });

      inputContainer.append(label, input);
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
      const inputContainer = document.createElement('div');
      inputContainer.style.cssText = 'display:flex;flex-direction:column;gap:2px;';

      const label = document.createElement('span');
      label.textContent = axis.toUpperCase();
      label.style.cssText = 'font-size:9px;color:var(--suite-fg-2);';

      const input = document.createElement('input');
      input.type = 'number';
      input.value = String(transform.rotation[axis]?.toFixed?.(2) ?? transform.rotation?.[axis] ?? 0);
      input.step = '0.1';
      input.style.cssText = 'width:100%;height:24px;background:var(--suite-bg-0);border:1px solid var(--suite-border);color:var(--suite-fg-0);padding:0 4px;box-sizing:border-box;';
      input.dataset.uiInteractive = 'true';

      input.addEventListener('change', () => {
        gameBus.emit('EDITOR_UPDATE_COMPONENT', {
          entityId,
          componentName: 'transform',
          path: ['rotation', axis],
          value: parseFloat(input.value),
          source: 'editor_inspector',
          timestamp: Date.now(),
        });
      });

      input.addEventListener('input', () => {
        // Real-time update on input
        gameBus.emit('EDITOR_UPDATE_COMPONENT', {
          entityId,
          componentName: 'transform',
          path: ['rotation', axis],
          value: parseFloat(input.value) || 0,
          source: 'editor_inspector',
          timestamp: Date.now(),
        });
      });

      inputContainer.append(label, input);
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
      const inputContainer = document.createElement('div');
      inputContainer.style.cssText = 'display:flex;flex-direction:column;gap:2px;';

      const label = document.createElement('span');
      label.textContent = axis.toUpperCase();
      label.style.cssText = 'font-size:9px;color:var(--suite-fg-2);';

      const input = document.createElement('input');
      input.type = 'number';
      input.value = String(transform.scale[axis]?.toFixed?.(2) ?? transform.scale?.[axis] ?? 1);
      input.step = '0.1';
      input.style.cssText = 'width:100%;height:24px;background:var(--suite-bg-0);border:1px solid var(--suite-border);color:var(--suite-fg-0);padding:0 4px;box-sizing:border-box;';
      input.dataset.uiInteractive = 'true';

      input.addEventListener('change', () => {
        gameBus.emit('EDITOR_UPDATE_COMPONENT', {
          entityId,
          componentName: 'transform',
          path: ['scale', axis],
          value: parseFloat(input.value),
          source: 'editor_inspector',
          timestamp: Date.now(),
        });
      });

      input.addEventListener('input', () => {
        // Real-time update on input
        gameBus.emit('EDITOR_UPDATE_COMPONENT', {
          entityId,
          componentName: 'transform',
          path: ['scale', axis],
          value: parseFloat(input.value) || 1,
          source: 'editor_inspector',
          timestamp: Date.now(),
        });
      });

      inputContainer.append(label, input);
      scaleRow.appendChild(inputContainer);
    }
    section.appendChild(scaleRow);

    return section;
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
  ): void {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:6px;margin-bottom:4px;';

    const label = document.createElement('span');
    label.textContent = labelText;
    label.style.cssText = 'font-size:11px;color:var(--suite-fg-2);width:110px;';

    const input = document.createElement('input');
    input.type = 'number';
    input.value = String(Number.isFinite(initial) ? initial : 0);
    input.step = '0.1';
    input.style.cssText = 'width:90px;height:22px;background:var(--suite-bg-0);border:1px solid var(--suite-border);color:var(--suite-fg-0);padding:0 4px;';
    input.addEventListener('change', () => {
      const value = Number.parseFloat(input.value);
      if (!Number.isFinite(value)) return;
      onCommit(value);
    });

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
}
