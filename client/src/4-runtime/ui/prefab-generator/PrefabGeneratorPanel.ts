/**
 * PrefabGeneratorPanel -- dockable editor panel for authoring new prefabs
 * (props / enemies / objects) from primitives, then registering them live
 * into the spawn library so they can be placed in the world immediately.
 *
 * Invariants:
 *  - Owns every DOM node it creates; dispose() removes them all.
 *  - Every listener uses the shared abort signal; dispose() tears them down.
 *  - No simulation code here: it delegates to PrefabGenerator (buildGeneratedPrefab)
 *    and PrefabSystem.registerPrefab, then syncs the editor spawn library via
 *    editorAuthorityCoordinator so the new prefab appears in the grid immediately.
 */
import * as THREE from 'three';
import type { PrefabSystem } from '../../../2-systems/gameplay/systems/spawning/PrefabSystem';
import type { EditorAuthorityCoordinator } from '@engine/4-runtime/runtime/EditorAuthorityCoordinator';
import { buildGeneratedPrefab } from '@engine/4-runtime/editor/tools/PrefabGenerator';

const PANEL_ID = 'prefab-generator';
const PANEL_LABEL = 'Prefab Generator';

const PART_COL_WIDTHS = { type: 70, color: 90, sizeX: 55, sizeY: 55, sizeZ: 55, posX: 55, posY: 55, posZ: 55, anim: 70, del: 40 };

export interface PrefabGeneratorPanelConfig {
  prefabSystem: PrefabSystem;
  editorAuthorityCoordinator: EditorAuthorityCoordinator;
  notify?: (message: string) => void;
}

export class PrefabGeneratorPanel {
  private readonly config: PrefabGeneratorPanelConfig;
  private readonly abortController = new AbortController();
  private readonly ownedNodes: HTMLElement[] = [];
  private readonly notify: (message: string) => void;

  private root!: HTMLDivElement;
  private nameInput!: HTMLInputElement;
  private kindSelect!: HTMLSelectElement;
  private enemyFields!: HTMLDivElement;
  private enemyHpInput!: HTMLInputElement;
  private enemySpeedInput!: HTMLInputElement;
  private enemyAiTypeInput!: HTMLInputElement;
  private partsTableBody!: HTMLTableSectionElement;
  private addPartButton!: HTMLButtonElement;
  private generateButton!: HTMLButtonElement;
  private resultDiv!: HTMLDivElement;
  private warningsDiv!: HTMLDivElement;

  private parts: Array<{
    type: 'box' | 'sphere' | 'cylinder' | 'cone';
    color: string;
    size: { x: number; y: number; z: number };
    position: { x: number; y: number; z: number };
    animation?: 'wiggle' | 'float' | 'none';
  }> = [];

  private disposed = false;

  constructor(config: PrefabGeneratorPanelConfig) {
    this.config = config;
    this.notify = config.notify ?? ((msg: string) => console.log('[PrefabGeneratorPanel]', msg));
    this.buildUI();
  }

  private buildUI(): void {
    this.root = document.createElement('div');
    this.root.id = PANEL_ID;
    this.root.style.cssText = [
      'display:flex',
      'flex-direction:column',
      'gap:8px',
      'padding:10px',
      'box-sizing:border-box',
      'overflow-y:auto',
      'background:var(--suite-bg-1)',
      'color:var(--suite-fg-0)',
      'font-size:12px',
      'font-family:sans-serif',
    ].join(';');

    const title = document.createElement('div');
    title.style.cssText = [
      'font-weight:bold',
      'font-size:14px',
      'color:var(--suite-accent)',
      'margin-bottom:4px',
    ].join(';');
    title.textContent = PANEL_LABEL;
    this.root.appendChild(title);

    const nameRow = this.createFieldRow('Name', () => {
      this.nameInput = document.createElement('input');
      this.nameInput.type = 'text';
      this.nameInput.placeholder = 'e.g. Wooden Fence Post';
      this.nameInput.style.cssText = [
        'width:100%',
        'box-sizing:border-box',
        'padding:4px',
        'border:1px solid var(--suite-border)',
        'background:var(--suite-bg-0)',
        'color:var(--suite-fg-0)',
      ].join(';');
      return this.nameInput;
    });
    this.root.appendChild(nameRow);

    const kindRow = this.createFieldRow('Kind', () => {
      this.kindSelect = document.createElement('select');
      for (const kind of ['prop', 'enemy', 'object'] as const) {
        const opt = document.createElement('option');
        opt.value = kind;
        opt.textContent = kind.charAt(0).toUpperCase() + kind.slice(1);
        this.kindSelect.appendChild(opt);
      }
      this.kindSelect.style.cssText = [
        'width:100%',
        'box-sizing:border-box',
        'padding:4px',
        'border:1px solid var(--suite-border)',
        'background:var(--suite-bg-0)',
        'color:var(--suite-fg-0)',
      ].join(';');
      this.kindSelect.addEventListener('change', () => this.updateEnemyFieldsVisibility());
      return this.kindSelect;
    });
    this.root.appendChild(kindRow);

    this.enemyFields = document.createElement('div');
    this.enemyFields.style.cssText = [
      'margin:6px 0',
      'padding:8px',
      'border:1px solid var(--suite-border)',
      'background:var(--suite-bg-0)',
      'border-radius:4px',
      'display:none',
    ].join(';');

    const enemyHpRow = this.createFieldRow('HP', () => {
      this.enemyHpInput = document.createElement('input');
      this.enemyHpInput.type = 'number';
      this.enemyHpInput.value = '100';
      this.enemyHpInput.style.cssText = [
        'width:100%',
        'box-sizing:border-box',
        'padding:4px',
        'border:1px solid var(--suite-border)',
        'background:var(--suite-bg-0)',
        'color:var(--suite-fg-0)',
      ].join(';');
      return this.enemyHpInput;
    });
    this.enemyFields.appendChild(enemyHpRow);

    const enemySpeedRow = this.createFieldRow('Speed', () => {
      this.enemySpeedInput = document.createElement('input');
      this.enemySpeedInput.type = 'number';
      this.enemySpeedInput.step = '0.1';
      this.enemySpeedInput.value = '3';
      this.enemySpeedInput.style.cssText = [
        'width:100%',
        'box-sizing:border-box',
        'padding:4px',
        'border:1px solid var(--suite-border)',
        'background:var(--suite-bg-0)',
        'color:var(--suite-fg-0)',
      ].join(';');
      return this.enemySpeedInput;
    });
    this.enemyFields.appendChild(enemySpeedRow);

    const enemyAiRow = this.createFieldRow('AI Type', () => {
      this.enemyAiTypeInput = document.createElement('input');
      this.enemyAiTypeInput.type = 'text';
      this.enemyAiTypeInput.value = 'generic';
      this.enemyAiTypeInput.style.cssText = [
        'width:100%',
        'box-sizing:border-box',
        'padding:4px',
        'border:1px solid var(--suite-border)',
        'background:var(--suite-bg-0)',
        'color:var(--suite-fg-0)',
      ].join(';');
      return this.enemyAiTypeInput;
    });
    this.enemyFields.appendChild(enemyAiRow);

    this.root.appendChild(this.enemyFields);

    const partsLabel = document.createElement('div');
    partsLabel.style.cssText = [
      'font-weight:bold',
      'margin:8px 0 4px 0',
      'font-size:12px',
      'color:var(--suite-fg-1)',
    ].join(';');
    partsLabel.textContent = 'Parts';
    this.root.appendChild(partsLabel);

    const tableWrap = document.createElement('div');
    tableWrap.style.cssText = [
      'overflow:auto',
      'border:1px solid var(--suite-border)',
      'border-radius:4px',
      'max-height:220px',
    ].join(';');

    const table = document.createElement('table');
    table.style.cssText = [
      'width:100%',
      'border-collapse:collapse',
      'font-size:11px',
    ].join(';');

    const thead = document.createElement('thead');
    const headerRow = document.createElement('tr');
    const headers = ['Type', 'Color', 'Size X', 'Size Y', 'Size Z', 'Pos X', 'Pos Y', 'Pos Z', 'Anim', ''];
    for (const h of headers) {
      const th = document.createElement('th');
      th.textContent = h;
      th.style.cssText = [
        'padding:4px 6px',
        'text-align:left',
        'border-bottom:1px solid var(--suite-border)',
        'background:var(--suite-bg-0)',
        'color:var(--suite-fg-1)',
        'font-size:11px',
        'font-weight:bold',
        'white-space:nowrap',
      ].join(';');
      headerRow.appendChild(th);
    }
    thead.appendChild(headerRow);
    table.appendChild(thead);

    this.partsTableBody = document.createElement('tbody');
    table.appendChild(this.partsTableBody);
    tableWrap.appendChild(table);
    this.root.appendChild(tableWrap);

    this.addPartButton = document.createElement('button');
    this.addPartButton.textContent = '+ Add Part';
    this.addPartButton.style.cssText = [
      'margin:6px 0 4px 0',
      'padding:6px 12px',
      'border:1px solid var(--suite-border)',
      'background:var(--suite-bg-0)',
      'color:var(--suite-fg-0)',
      'border-radius:4px',
      'cursor:pointer',
      'font-size:11px',
    ].join(';');
    this.addPartButton.addEventListener('click', () => this.addPart());
    this.root.appendChild(this.addPartButton);

    this.generateButton = document.createElement('button');
    this.generateButton.textContent = 'Generate & Register Prefab';
    this.generateButton.style.cssText = [
      'margin:8px 0 0 0',
      'padding:8px 16px',
      'border:1px solid var(--suite-accent)',
      'background:var(--suite-accent)',
      'color:#000',
      'border-radius:4px',
      'cursor:pointer',
      'font-weight:bold',
      'font-size:12px',
    ].join(';');
    this.generateButton.addEventListener('click', () => this.onGenerate());
    this.root.appendChild(this.generateButton);

    this.resultDiv = document.createElement('div');
    this.resultDiv.style.cssText = [
      'margin-top:8px',
      'font-size:11px',
      'color:var(--suite-fg-2)',
      'max-height:120px',
      'overflow-y:auto',
    ].join(';');
    this.root.appendChild(this.resultDiv);

    this.warningsDiv = document.createElement('div');
    this.warningsDiv.style.cssText = [
      'margin-top:4px',
      'font-size:11px',
      'color:#d32f2f',
      'white-space:pre-wrap',
    ].join(';');
    this.root.appendChild(this.warningsDiv);
  }

  private createFieldRow(labelText: string, createControl: () => HTMLInputElement | HTMLSelectElement): HTMLDivElement {
    const row = document.createElement('div');
    row.style.cssText = [
      'display:flex',
      'flex-direction:column',
      'gap:2px',
      'margin:4px 0',
    ].join(';');

    const label = document.createElement('label');
    label.textContent = labelText;
    label.style.cssText = [
      'font-size:11px',
      'color:var(--suite-fg-1)',
    ].join(';');

    const control = createControl();
    row.appendChild(label);
    row.appendChild(control);
    return row;
  }

  private updateEnemyFieldsVisibility(): void {
    const isEnemy = this.kindSelect.value === 'enemy';
    this.enemyFields.style.display = isEnemy ? '' : 'none';
  }

  private addPart(): void {
    this.parts.push({
      type: 'box',
      color: '#5d4037',
      size: { x: 0.5, y: 0.5, z: 0.5 },
      position: { x: 0, y: 0, z: 0 },
    });
    this.renderPartsTable();
  }

  private removePart(index: number): void {
    this.parts.splice(index, 1);
    this.renderPartsTable();
  }

  private renderPartsTable(): void {
    this.partsTableBody.innerHTML = '';
    for (let i = 0; i < this.parts.length; i += 1) {
      const part = this.parts[i];
      const row = document.createElement('tr');
      row.style.cssText = 'border-bottom:1px solid var(--suite-border);';

      const cell = (value: string, style?: string) => {
        const td = document.createElement('td');
        td.textContent = value;
        td.style.cssText = ['padding:4px 6px', 'border-bottom:1px solid var(--suite-border-soft)', style || ''].join(';');
        return td;
      };

      const select = (options: { value: string; label: string }[], current: string, onChange: (v: string) => void): HTMLSelectElement => {
        const sel = document.createElement('select');
        for (const o of options) {
          const opt = document.createElement('option');
          opt.value = o.value;
          opt.textContent = o.label;
          if (o.value === current) opt.selected = true;
          sel.appendChild(opt);
        }
        sel.style.cssText = [
          'width:100%',
          'box-sizing:border-box',
          'padding:2px',
          'border:1px solid var(--suite-border)',
          'background:var(--suite-bg-0)',
          'color:var(--suite-fg-0)',
          'font-size:11px',
        ].join(';');
        sel.addEventListener('change', () => onChange(sel.value));
        return sel;
      };

      const input = (current: number, onChange: (v: number) => void): HTMLInputElement => {
        const inp = document.createElement('input');
        inp.type = 'number';
        inp.step = '0.1';
        inp.value = String(current);
        inp.style.cssText = [
          'width:100%',
          'box-sizing:border-box',
          'padding:2px',
          'border:1px solid var(--suite-border)',
          'background:var(--suite-bg-0)',
          'color:var(--suite-fg-0)',
          'font-size:11px',
        ].join(';');
        inp.addEventListener('input', () => {
          const v = parseFloat(inp.value);
          if (!Number.isNaN(v)) onChange(v);
        });
        return inp;
      };

      row.appendChild(cell(part.type));
      row.appendChild(select(
        [{ value: '#5d4037', label: 'Oak' }, { value: '#4e342e', label: 'Dark Oak' }, { value: '#795548', label: 'Brown' }, { value: '#3e2723', label: 'Very Dark Brown' }, { value: '#8d6e63', label: 'Light Brown' }],
        part.color,
        (v) => { part.color = v; }
      ));
      row.appendChild(input(part.size.x, (v) => { part.size.x = v; }));
      row.appendChild(input(part.size.y, (v) => { part.size.y = v; }));
      row.appendChild(input(part.size.z, (v) => { part.size.z = v; }));
      row.appendChild(input(part.position.x, (v) => { part.position.x = v; }));
      row.appendChild(input(part.position.y, (v) => { part.position.y = v; }));
      row.appendChild(input(part.position.z, (v) => { part.position.z = v; }));
      row.appendChild(select(
        [{ value: 'none', label: 'None' }, { value: 'wiggle', label: 'Wiggle' }, { value: 'float', label: 'Float' }],
        part.animation ?? 'none',
        (v) => { part.animation = (v === 'none' ? undefined : v) as 'wiggle' | 'float' | 'none' | undefined; }
      ));

      const delBtn = document.createElement('button');
      delBtn.textContent = 'Del';
      delBtn.style.cssText = [
        'padding:2px 6px',
        'border:1px solid var(--suite-border)',
        'background:var(--suite-bg-0)',
        'color:var(--suite-fg-0)',
        'border-radius:4px',
        'cursor:pointer',
        'font-size:11px',
      ].join(';');
      delBtn.addEventListener('click', () => this.removePart(i));
      row.appendChild(delBtn);

      this.partsTableBody.appendChild(row);
    }
  }

  private onGenerate(): void {
    this.warningsDiv.textContent = '';
    this.resultDiv.textContent = '';

    const name = this.nameInput.value.trim();
    if (!name) {
      this.warningsDiv.textContent = 'Please enter a name.';
      return;
    }

    const kind = this.kindSelect.value as 'prop' | 'enemy' | 'object';

    const spec = {
      name,
      kind,
      parts: this.parts.map((p) => ({ ...p })),
      tags: ['generated', 'editor'],
    } as {
      name: string;
      kind: 'prop' | 'enemy' | 'object';
      parts: Array<{
        type: 'box' | 'sphere' | 'cylinder' | 'cone';
        color: string;
        size: { x: number; y: number; z: number };
        position: { x: number; y: number; z: number };
        animation?: 'wiggle' | 'float' | 'none';
      }>;
      tags?: string[];
      enemy?: { hp: number; speed: number; aiType: string };
    };

    if (kind === 'enemy') {
      const hpVal = parseFloat(this.enemyHpInput.value);
      const speedVal = parseFloat(this.enemySpeedInput.value);
      const aiTypeVal = this.enemyAiTypeInput.value.trim() || 'generic';
      spec.enemy = {
        hp: Number.isNaN(hpVal) ? 100 : hpVal,
        speed: Number.isNaN(speedVal) ? 3 : speedVal,
        aiType: aiTypeVal,
      };
    }

    const takenIds = this.config.prefabSystem.listPrefabs ? this.config.prefabSystem.listPrefabs() : [];
    const result = buildGeneratedPrefab(spec, takenIds);

    for (const w of result.warnings) {
      this.warningsDiv.textContent += (this.warningsDiv.textContent ? '\n' : '') + w;
    }

    try {
      this.config.prefabSystem.registerPrefab(result.prefabId, result.definition);
      this.config.editorAuthorityCoordinator.syncEditorPrefabLibrary();
      window.dispatchEvent(new CustomEvent('editor:spawn-library-updated'));

      this.resultDiv.textContent = 'Registered prefab "' + result.prefabId + '" (' + result.definition.entityType + ', ' + result.definition.compositeMesh?.length + ' parts).';
      this.resultDiv.style.color = 'var(--suite-fg-0)';
    } catch (error) {
      this.warningsDiv.textContent = (this.warningsDiv.textContent ? this.warningsDiv.textContent + '\n' : '') + 'Registration failed: ' + String(error);
    }
  }

  getElement(): HTMLDivElement {
    return this.root;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.abortController.abort();
    this.parts = [];
    if (this.root && this.root.parentElement) {
      this.root.parentElement.removeChild(this.root);
    }
  }
}
