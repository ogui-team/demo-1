/**
 * ModelBuilderPanel -- dockable editor panel for editing procedural models
 * (a flat disc base + individual mesh parts) live.
 *
 * Prototype scope: renders a selected model on a disc, lists its mesh parts,
 * allows per-part selection + transform + colour editing, and exports an
 * override JSON describing the edited parts. Persistence merges overrides at
 * boot (see ModelOverrideLoader). No TS regeneration required.
 */
import * as THREE from 'three';
import { listRegisteredAssets, createInstance } from '@engine/2-systems/gameplay/systems/assets/AssetRegistry';
import { saveModelOverride } from './ModelOverrideStore';

export interface ModelPartOverride {
  name: string;
  type: 'box' | 'sphere' | 'cone' | 'cylinder' | 'other';
  color: number;
  emissive: number;
  position: { x: number; y: number; z: number };
  rotation: { x: number; y: number; z: number };
  scale: { x: number; y: number; z: number };
}

export interface ModelOverride {
  modelKey: string;
  parts: ModelPartOverride[];
}

export interface ModelBuilderPanelConfig {
  initialModelKey?: string;
  onSaveOverride?: (override: ModelOverride) => void;
  notify?: (message: string) => void;
}

const PANEL_ID = 'model-builder';
const PANEL_LABEL = 'Model Builder';

/** Material with optional color/emissive properties, as used by MeshLambertMaterial etc. */
type ColoredMaterial = THREE.Material & { color?: THREE.Color; emissive?: THREE.Color };

function colorToHex(c: number): string {
  return '#' + c.toString(16).padStart(6, '0');
}

export class ModelBuilderPanel {
  private readonly config: ModelBuilderPanelConfig;
  private readonly abortController = new AbortController();
  private readonly ownedNodes: HTMLElement[] = [];
  private readonly notify: (message: string) => void;

  private root!: HTMLDivElement;
  private modelSelect!: HTMLSelectElement;
  private canvas!: HTMLCanvasElement;
  private partsList!: HTMLDivElement;
  private transformPanel!: HTMLDivElement;
  private colorInput!: HTMLInputElement;
  private emissiveInput!: HTMLInputElement;
  private posX!: HTMLInputElement;
  private posY!: HTMLInputElement;
  private posZ!: HTMLInputElement;
  private rotX!: HTMLInputElement;
  private rotY!: HTMLInputElement;
  private rotZ!: HTMLInputElement;
  private scaleX!: HTMLInputElement;
  private scaleY!: HTMLInputElement;
  private scaleZ!: HTMLInputElement;
  private saveButton!: HTMLButtonElement;
  private statusDiv!: HTMLDivElement;

  private modelKey: string;
  private scene: THREE.Scene | null = null;
  private camera: THREE.PerspectiveCamera | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private disc: THREE.Mesh | null = null;
  private modelRoot: THREE.Group | null = null;
  private parts: THREE.Mesh[] = [];
  private selectedPart: THREE.Mesh | null = null;
  private animHandle: number | null = null;
  private disposed = false;

  constructor(config: ModelBuilderPanelConfig = {}) {
    this.config = config;
    this.notify = config.notify ?? ((msg: string) => console.log('[ModelBuilderPanel]', msg));
    this.modelKey = config.initialModelKey ?? 'model_tome_dark';
    this.buildUI();
    this.loadModel(this.modelKey);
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
    title.style.cssText = 'font-weight:bold;font-size:14px;color:var(--suite-accent);margin-bottom:4px;';
    title.textContent = PANEL_LABEL;
    this.root.appendChild(title);

    // Model selector
    const modelRow = document.createElement('div');
    modelRow.style.cssText = 'display:flex;gap:6px;align-items:center;';
    const modelLabel = document.createElement('label');
    modelLabel.textContent = 'Model:';
    modelLabel.style.cssText = 'min-width:50px;';
    this.modelSelect = document.createElement('select');
    this.modelSelect.style.cssText = 'flex:1;padding:4px;border:1px solid var(--suite-border);background:var(--suite-bg-0);color:var(--suite-fg-0);';
    const keys = listRegisteredAssets()
      .map((a) => a.key)
      .filter((k) => k.startsWith('model_'))
      .sort();
    // ensure initial present
    if (!keys.includes(this.modelKey)) keys.unshift(this.modelKey);
    for (const k of keys) {
      const opt = document.createElement('option');
      opt.value = k;
      opt.textContent = k;
      if (k === this.modelKey) opt.selected = true;
      this.modelSelect.appendChild(opt);
    }
    this.modelSelect.addEventListener('change', () => {
      this.loadModel(this.modelSelect.value);
    }, { signal: this.abortController.signal });
    modelRow.appendChild(modelLabel);
    modelRow.appendChild(this.modelSelect);
    this.root.appendChild(modelRow);

    // Canvas
    this.canvas = document.createElement('canvas');
    this.canvas.width = 320;
    this.canvas.height = 240;
    this.canvas.style.cssText = 'width:100%;max-width:400px;border:1px solid var(--suite-border);background:#111;';
    this.root.appendChild(this.canvas);

    this.initRenderer();

    // Parts list
    const partsLabel = document.createElement('div');
    partsLabel.textContent = 'Parts (click to select):';
    partsLabel.style.cssText = 'font-weight:bold;margin-top:4px;';
    this.root.appendChild(partsLabel);
    this.partsList = document.createElement('div');
    this.partsList.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;';
    this.root.appendChild(this.partsList);

    // Transform panel
    this.transformPanel = document.createElement('div');
    this.transformPanel.style.cssText = 'display:grid;grid-template-columns:repeat(3,1fr);gap:4px;margin-top:4px;';
    const mk = (label: string, ref: (e: HTMLInputElement) => void) => {
      const wrap = document.createElement('div');
      const l = document.createElement('label');
      l.textContent = label;
      l.style.cssText = 'font-size:10px;';
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.step = '0.01';
      inp.style.cssText = 'width:100%;box-sizing:border-box;padding:2px;border:1px solid var(--suite-border);background:var(--suite-bg-0);color:var(--suite-fg-0);';
      inp.addEventListener('change', () => this.applyTransformFromInputs(), { signal: this.abortController.signal });
      ref(inp);
      wrap.appendChild(l);
      wrap.appendChild(inp);
      return wrap;
    };
    this.transformPanel.appendChild(mk('posX', (e) => (this.posX = e)));
    this.transformPanel.appendChild(mk('posY', (e) => (this.posY = e)));
    this.transformPanel.appendChild(mk('posZ', (e) => (this.posZ = e)));
    this.transformPanel.appendChild(mk('rotX', (e) => (this.rotX = e)));
    this.transformPanel.appendChild(mk('rotY', (e) => (this.rotY = e)));
    this.transformPanel.appendChild(mk('rotZ', (e) => (this.rotZ = e)));
    this.transformPanel.appendChild(mk('scX', (e) => (this.scaleX = e)));
    this.transformPanel.appendChild(mk('scY', (e) => (this.scaleY = e)));
    this.transformPanel.appendChild(mk('scZ', (e) => (this.scaleZ = e)));
    this.root.appendChild(this.transformPanel);

    // Color pickers
    const colorRow = document.createElement('div');
    colorRow.style.cssText = 'display:flex;gap:8px;align-items:center;margin-top:4px;';
    const cLabel = document.createElement('label');
    cLabel.textContent = 'Color';
    this.colorInput = document.createElement('input');
    this.colorInput.type = 'color';
    this.colorInput.addEventListener('change', () => this.applyColor(), { signal: this.abortController.signal });
    const eLabel = document.createElement('label');
    eLabel.textContent = 'Emissive';
    this.emissiveInput = document.createElement('input');
    this.emissiveInput.type = 'color';
    this.emissiveInput.addEventListener('change', () => this.applyEmissive(), { signal: this.abortController.signal });
    colorRow.appendChild(cLabel);
    colorRow.appendChild(this.colorInput);
    colorRow.appendChild(eLabel);
    colorRow.appendChild(this.emissiveInput);
    this.root.appendChild(colorRow);

    // Save / export
    const btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex;gap:6px;margin-top:8px;';
    this.saveButton = document.createElement('button');
    this.saveButton.textContent = 'Save to engine (override JSON)';
    this.saveButton.style.cssText = 'padding:6px 10px;cursor:pointer;';
    this.saveButton.addEventListener('click', () => this.save(), { signal: this.abortController.signal });
    const exportBtn = document.createElement('button');
    exportBtn.textContent = 'Export GLB';
    exportBtn.style.cssText = 'padding:6px 10px;cursor:pointer;';
    exportBtn.addEventListener('click', () => this.exportGlb(), { signal: this.abortController.signal });
    btnRow.appendChild(this.saveButton);
    btnRow.appendChild(exportBtn);
    this.root.appendChild(btnRow);

    this.statusDiv = document.createElement('div');
    this.statusDiv.style.cssText = 'font-size:11px;color:var(--suite-fg-1);margin-top:4px;';
    this.root.appendChild(this.statusDiv);
  }

  private initRenderer(): void {
    try {
      this.scene = new THREE.Scene();
      this.scene.background = new THREE.Color(0x222222);
      this.camera = new THREE.PerspectiveCamera(45, this.canvas.width / this.canvas.height, 0.1, 100);
      this.camera.position.set(2, 2, 2);
      this.camera.lookAt(0, 0.5, 0);
      this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true });
      this.renderer.setSize(this.canvas.width, this.canvas.height, false);

      // flat disc base
      const discGeo = new THREE.CircleGeometry(1.2, 32);
      const discMat = new THREE.MeshLambertMaterial({ color: 0x888888, flatShading: true, side: THREE.DoubleSide });
      this.disc = new THREE.Mesh(discGeo, discMat);
      this.disc.rotation.x = -Math.PI / 2;
      this.scene.add(this.disc);

      const ambient = new THREE.AmbientLight(0xffffff, 0.6);
      this.scene.add(ambient);
      const dir = new THREE.DirectionalLight(0xffffff, 0.8);
      dir.position.set(3, 5, 2);
      this.scene.add(dir);

      this.startRenderLoop();
    } catch (err) {
      this.notify('WebGL unavailable: ' + String(err));
    }
  }

  private startRenderLoop(): void {
    const loop = () => {
      if (this.disposed) return;
      this.animHandle = requestAnimationFrame(loop);
      if (this.renderer && this.scene && this.camera) {
        this.renderer.render(this.scene, this.camera);
      }
    };
    loop();
  }

  private loadModel(key: string): void {
    this.modelKey = key;
    // remove previous model
    if (this.modelRoot && this.scene) {
      this.scene.remove(this.modelRoot);
      this.modelRoot = null;
    }
    this.parts = [];
    this.selectedPart = null;
    this.partsList.innerHTML = '';

    const instance = createInstance(key);
    if (!instance) {
      this.statusDiv.textContent = 'Model not found: ' + key;
      return;
    }
    const group = instance instanceof THREE.Group ? instance : new THREE.Group();
    if (!(instance instanceof THREE.Group)) group.add(instance);
    this.modelRoot = group;
    // collect meshes
    group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) this.parts.push(obj);
    });
    if (this.scene) this.scene.add(group);

    // parts buttons
    this.parts.forEach((mesh, i) => {
      const btn = document.createElement('button');
      btn.textContent = mesh.name || ('part_' + i);
      btn.style.cssText = 'padding:4px 6px;cursor:pointer;font-size:11px;';
      btn.addEventListener('click', () => this.selectPart(mesh), { signal: this.abortController.signal });
      this.partsList.appendChild(btn);
      this.ownedNodes.push(btn);
    });

    this.statusDiv.textContent = 'Loaded ' + key + ' (' + this.parts.length + ' parts)';
  }

  private selectPart(mesh: THREE.Mesh): void {
    this.selectedPart = mesh;
    // populate inputs
    this.posX.value = String(mesh.position.x);
    this.posY.value = String(mesh.position.y);
    this.posZ.value = String(mesh.position.z);
    this.rotX.value = String(mesh.rotation.x);
    this.rotY.value = String(mesh.rotation.y);
    this.rotZ.value = String(mesh.rotation.z);
    this.scaleX.value = String(mesh.scale.x);
    this.scaleY.value = String(mesh.scale.y);
    this.scaleZ.value = String(mesh.scale.z);
    const mat = mesh.material as ColoredMaterial;
    if (mat && mat.color) {
      this.colorInput.value = colorToHex(mat.color.getHex());
    }
    if (mat && mat.emissive) {
      this.emissiveInput.value = colorToHex(mat.emissive.getHex());
    }
  }

  private applyTransformFromInputs(): void {
    const m = this.selectedPart;
    if (!m) return;
    m.position.set(parseFloat(this.posX.value) || 0, parseFloat(this.posY.value) || 0, parseFloat(this.posZ.value) || 0);
    m.rotation.set(parseFloat(this.rotX.value) || 0, parseFloat(this.rotY.value) || 0, parseFloat(this.rotZ.value) || 0);
    m.scale.set(parseFloat(this.scaleX.value) || 1, parseFloat(this.scaleY.value) || 1, parseFloat(this.scaleZ.value) || 1);
  }

  private applyColor(): void {
    const m = this.selectedPart;
    if (!m) return;
    const mat = m.material as ColoredMaterial;
    if (mat && mat.color) mat.color.set(this.colorInput.value);
  }

  private applyEmissive(): void {
    const m = this.selectedPart;
    if (!m) return;
    const mat = m.material as ColoredMaterial;
    if (mat && mat.emissive) mat.emissive.set(this.emissiveInput.value);
  }

  private buildOverride(): ModelOverride {
    const parts: ModelPartOverride[] = this.parts.map((mesh, i) => {
      const mat = mesh.material as ColoredMaterial;
      let type: ModelPartOverride['type'] = 'other';
      const geo = mesh.geometry;
      if (geo instanceof THREE.BoxGeometry) type = 'box';
      else if (geo instanceof THREE.SphereGeometry) type = 'sphere';
      else if (geo instanceof THREE.ConeGeometry) type = 'cone';
      else if (geo instanceof THREE.CylinderGeometry) type = 'cylinder';
      return {
        name: mesh.name || ('part_' + i),
        type,
        color: mat && mat.color ? mat.color.getHex() : 0xffffff,
        emissive: mat && mat.emissive ? mat.emissive.getHex() : 0,
        position: { x: mesh.position.x, y: mesh.position.y, z: mesh.position.z },
        rotation: { x: mesh.rotation.x, y: mesh.rotation.y, z: mesh.rotation.z },
        scale: { x: mesh.scale.x, y: mesh.scale.y, z: mesh.scale.z },
      };
    });
    return { modelKey: this.modelKey, parts };
  }

  private save(): void {
    const override = this.buildOverride();
    this.config.onSaveOverride?.(override);
    saveModelOverride(override);
    // download JSON
    try {
      const blob = new Blob([JSON.stringify(override, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = this.modelKey + '.override.json';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      this.statusDiv.textContent = 'Saved override JSON for ' + this.modelKey;
      this.notify('Saved override for ' + this.modelKey);
    } catch (err) {
      this.statusDiv.textContent = 'Save failed: ' + String(err);
    }
  }

  private async exportGlb(): Promise<void> {
    if (!this.modelRoot) {
      this.statusDiv.textContent = 'No model loaded';
      return;
    }
    try {
      const mod: Record<string, unknown> = await import('three/examples/jsm/exporters/GLTFExporter.js');
      const GLTFExporter = (mod.GLTFExporter ?? mod.default) as new () => { parse: (root: unknown, onComplete: (result: unknown) => void, onError?: (err: unknown) => void, options?: unknown) => void };
      const exporter = new GLTFExporter();
      exporter.parse(
        this.modelRoot,
        (result: unknown) => {
          try {
            const blob = new Blob([result as BlobPart], { type: 'model/gltf-binary' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = this.modelKey + '.glb';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            this.statusDiv.textContent = 'Exported GLB for ' + this.modelKey;
          } catch (err) {
            this.statusDiv.textContent = 'GLB save failed: ' + String(err);
          }
        },
        (err: unknown) => { this.statusDiv.textContent = 'GLB export failed: ' + String(err); },
        { binary: true },
      );
    } catch (err) {
      this.statusDiv.textContent = 'GLB export unavailable: ' + String(err);
    }
  }

  public getElement(): HTMLElement {
    return this.root;
  }

  public getModelKey(): string {
    return this.modelKey;
  }

  public getOverride(): ModelOverride {
    return this.buildOverride();
  }

  public destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.animHandle !== null) {
      cancelAnimationFrame(this.animHandle);
      this.animHandle = null;
    }
    this.abortController.abort();
    // dispose three.js
    if (this.renderer) {
      try { this.renderer.forceContextLoss(); } catch { /* ignore */ }
      try { this.renderer.dispose(); } catch { /* ignore */ }
      this.renderer = null;
    }
    // Only the panel-owned disc is disposed here. Model instances come from
    // the asset registry (shared geometry/materials) and must not be
    // disposed by this panel.
    if (this.disc) {
      try { this.disc.geometry?.dispose(); } catch { /* ignore */ }
      const dm = this.disc.material as ColoredMaterial;
      if (dm) { try { (Array.isArray(dm) ? dm : [dm]).forEach((m: ColoredMaterial) => m.dispose?.()); } catch { /* ignore */ } }
      this.disc = null;
    }
    this.scene = null;
    this.disc = null;
    this.modelRoot = null;
    this.parts = [];
    // remove DOM
    for (const node of this.ownedNodes) {
      try { node.parentNode?.removeChild(node); } catch { /* ignore */ }
    }
    this.ownedNodes.length = 0;
    if (this.root && this.root.parentNode) {
      this.root.parentNode.removeChild(this.root);
    }
  }
}

