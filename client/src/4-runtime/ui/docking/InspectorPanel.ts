import * as THREE from 'three';
import { EditorSelectionStore } from './EditorSelectionStore';
import { getGlobalSelectionStore } from './GlobalSelectionStore';
import { gameBus, type Entity, type EditorEntitySelectionPayload, type EditorEntityTransformSnapshot, type EditorComponentSnapshot, type GameEvents } from '@engine/1-kernel/core/public-api';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { BiomeSelectorUI } from '../../../4-runtime/editor/tools/BiomeSelectorUI';
import { resolveFoliagePaintPrefabs } from '../../../4-runtime/editor/tools/FoliagePaintPrefabs';
import { emitGroundTexturePaintConfig, type GroundTextureKind } from '../../../4-runtime/editor/tools/TexturePaintTool';
import {
  addPreviewGround,
  addStandardPreviewLights,
  buildRenderDataPreview,
  createPreviewCamera,
  pendingPreviewAssetKey,
} from '../preview/RenderDataPreview';
import {
  SPAWN_TEAM_OPTIONS,
  createSpawnPointComponent,
  readSpawnTeamFromEntity,
  type SpawnTeam,
} from '../../../2-systems/gameplay/game/components/SpawnPointComponent';
import {
  EDITOR_SCRIPT_COMPONENT,
  normalizeEditorScripts,
  type EditorScriptEntry,
} from '@engine/2-systems/gameplay/game/components/EditorScriptComponent';
import { readScriptParamDefaults } from '@engine/1-kernel/core/public-api';
import { isAuthoredModelBody, loadGltfModel } from '../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { DummyEnemySystem } from '../../../2-systems/gameplay/systems/spawning/DummyEnemySystem';
import { FOG_DEFAULTS, FOG_DENSITY_MAX } from '../../../2-systems/render/fogDefaults';
import {
  SURFACE_TEXTURE_FAMILIES,
  type SurfaceTextureFamily,
} from '../../../2-systems/render/textures/SurfaceTextureLibrary';
import { materialVariantLibrary, type MaterialVariant } from '../../../2-systems/render/textures/MaterialVariantLibrary';
import {
  NEUTRAL_PROP_VARIATION,
  randomPropVariation,
  variationFromTransform,
  variationToScale,
  variationToYawRadians,
  type PropVariation,
} from '../../../assets/props/propVariation';

interface InspectorPanelOptions {
  selectionStore: EditorSelectionStore;
  toggleFeature: (feature: 'fog' | 'audio' | 'debugTools') => void;
  requestTool: (tool: 'SELECT' | 'PAINT' | 'WHITEBOX' | 'TERRAIN' | 'TEXTURE' | 'SPLINE') => void;
}

/** Display precision per transform field, used by inputs and scrub labels alike. */
const FIELD_DECIMALS: Record<string, number> = { position: 2, scale: 2, rotation: 1 };

/** Shape of the render component data the inspector reads and writes. */
interface InspectorRenderData {
  meshType?: string;
  color?: number;
  emissive?: number;
  emissiveIntensity?: number;
  geometry?: InspectorGeometry;
  compositeParts?: unknown[];
  textureMode?: string;
  surfaceTexture?: string;
  surfaceRepeat?: { x: number; y: number };
  surfaceTextureSize?: number;
  roughness?: number;
  metalness?: number;
  wireframe?: boolean;
  authoredAssetKey?: string;
}

interface InspectorGeometry {
  assetKey?: string;
  radius?: number;
  capsuleRadius?: number;
  capsuleHeight?: number;
  segments?: number;
  width?: number;
  depth?: number;
  height?: number;
  radiusTop?: number;
  radiusBottom?: number;
}

/** One authored behaviour effect, as stored on the objectBehavior component. */
interface InspectorEffect {
  kind: string;
  axis?: string;
  speedDegPerSec?: number;
  enabled?: boolean;
  damagePerSecond?: number;
  radius?: number;
  durationSec?: number;
  glowIntensity?: number;
  affect?: string;
}

export class InspectorPanel {
  private readonly root: HTMLDivElement;
  private readonly selectionLine: HTMLDivElement;
  private readonly componentSection: HTMLDivElement;
  private readonly toolOptionsSection: HTMLDivElement;
  private readonly destroyFns: Array<() => void> = [];
  private readonly selectToolButton: HTMLButtonElement;
  private readonly paintToolButton: HTMLButtonElement;
  private readonly whiteboxToolButton: HTMLButtonElement;
  private readonly splineToolButton: HTMLButtonElement;
  private readonly terrainToolButton: HTMLButtonElement;
  private readonly textureToolButton: HTMLButtonElement;
  private texturePaintConfig = {
    selectedTexture: 'grass' as GroundTextureKind,
    brushRadius: 3,
    strength: 0.65,
    paintMode: 'brushed' as 'brushed' | 'material',
  };
  private currentSelectionType: 'none' | 'map-node' | 'entity' | 'entities' = 'none';
  private lastEntitySelectionPayload: EditorEntitySelectionPayload | null = null;
  private selectionPullFrame: number | null = null;
  private lastSelectionVersion = -1;
  private readonly transformInputs = new Map<string, HTMLInputElement>();
  private readonly transformSliders = new Map<string, HTMLInputElement>();
  private uniformScaleLocked = false;
  // ─ INSPECTION PREVIEW ─
  // One offscreen WebGL context is shared by every preview thumbnail; a second
  // context per card would exhaust the browser's context limit.
  private previewRenderer: THREE.WebGLRenderer | null = null;
  private previewRendererCanvas: HTMLCanvasElement | null = null;
  private previewFrame: number | null = null;
  private previewScene: THREE.Scene | null = null;
  private previewCamera: THREE.PerspectiveCamera | null = null;
  private previewObject: THREE.Object3D | null = null;
  private previewCanvas: HTMLCanvasElement | null = null;
  private previewBoundsLabel: HTMLDivElement | null = null;
  /**
   * Last written W|H|D triple, so `updateBoundsLabel` can skip the rebuild.
   *
   * That method runs once per frame from `syncLiveTransformFields`; without this
   * it rebuilt three DOM chips sixty times a second.
   */
  private previewBoundsText: string | null = null;
  private previewEntityId: string | null = null;
  /** The render data the current one-shot preview was built from. */
  private previewRenderData: InspectorRenderData | null = null;
  private previewSpinHandle: number | null = null;
  /** Entry ids whose one-shot preview is waiting on a model to land. */
  private readonly pendingPreviewRefreshes = new Set<string>();
  /**
   * What the component section currently shows, minus the transform.
   *
   * THE BUG THIS PREVENTS
   * ---------------------
   * `EDITOR_ENTITY_SELECTED` arrives from `EntityManager.onEntityUpdated`, which
   * fires for every entity on every FRAME. Falling back to a full rebuild meant
   * the inspector destroyed and recreated its DOM ~60 times a second while
   * anything was selected: the number field lost the caret between two
   * keystrokes (so an exact value could not be typed), and a slider was replaced
   * mid-drag. Selecting an object and typing into it are the two things an
   * inspector exists for, and both were impossible.
   *
   * The payload's `transform` is deliberately not part of the signature: it
   * changes on every drag frame, and the live transform is tracked by
   * `syncLiveTransformFields` — one entity read per frame, no DOM rebuild.
   */
  private renderedSignature: string | null = null;
  private currentEditorMode: string = 'OBJECT_SELECT';
  private currentEditorTool: 'SELECT' | 'PAINT' | 'WHITEBOX' | 'TERRAIN' | 'TEXTURE' = 'SELECT';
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
  private biomeSelectorUI: BiomeSelectorUI | null = null;

  private readonly handleEditorToolChanged = (payload: GameEvents['EDITOR_TOOL_CHANGED']): void => {
    this.currentEditorTool = payload.tool ?? 'SELECT';
    this.updateToolButtons();
    this.updateToolOptions();
  };

  private readonly handleEditorModeChanged = (payload: GameEvents['EDITOR_MODE_CHANGED']): void => {
    this.currentEditorMode = payload.mode ?? 'OBJECT_SELECT';
    this.updateToolButtons();
    this.updateToolOptions();
  };

  private readonly handleWorldSettingsRefresh = (): void => {
    if (this.options.selectionStore.getState().type === 'none') this.renderWorldSettings();
  };

  constructor(private readonly options: InspectorPanelOptions) {
    this.root = document.createElement('div');
    this.root.dataset.uiInteractive = 'true';
    this.root.className = 'studio-panel';
    this.root.style.cssText = [
      'height:100%',
      'display:flex',
      'flex-direction:column',
      'gap:10px',
      'padding:10px',
      'box-sizing:border-box',
      'overflow:auto',
    ].join(';');

    this.selectionLine = document.createElement('div');
    this.selectionLine.style.cssText = 'font-size:12px;color:var(--studio-text-muted);';
    this.selectionLine.textContent = 'Selection: none';

    const toolSection = this.createSection('Tools');
    this.selectToolButton = this.createActionButton('Select', () => this.options.requestTool('SELECT'), true);
    this.paintToolButton = this.createActionButton('Foliage Paint', () => this.options.requestTool('PAINT'));
    this.whiteboxToolButton = this.createActionButton('Whitebox', () => this.options.requestTool('WHITEBOX'));
    this.splineToolButton = this.createActionButton('Spline Draft', () => this.options.requestTool('SPLINE'));
    this.terrainToolButton = this.createActionButton('Terrain Sculpt', () => this.options.requestTool('TERRAIN'));
    this.textureToolButton = this.createActionButton('Texture Paint', () => this.options.requestTool('TEXTURE'));
    this.selectToolButton.style.display = 'inline-flex';
    this.paintToolButton.style.display = 'inline-flex';
    this.whiteboxToolButton.style.display = 'inline-flex';
    this.splineToolButton.style.display = 'inline-flex';

    toolSection.append(
      this.selectToolButton,
      this.paintToolButton,
      this.whiteboxToolButton,
      this.splineToolButton,
      this.terrainToolButton,
      this.textureToolButton,
    );

    this.toolOptionsSection = document.createElement('div');
    this.toolOptionsSection.style.cssText = 'display:none;';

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
      if (state.type === 'entity') {
        // Resolve the payload from the live entity rather than from a cached
        // selection payload. The selection store fires BEFORE the selection
        // system publishes EDITOR_ENTITY_SELECTED, so a cached payload is
        // always one step behind — and null on a viewport click, because the
        // viewport path never published one at all. Reading the entity here is
        // what actually closes the loop.
        this.showEntity(state.nodeId);
        this.resumePullLoop();
      } else if (state.type === 'entities') {
        this.renderMultiSelectionSummary(state.selectedIds ?? []);
        this.resumePullLoop();
      } else if (state.type === 'none') {
        this.lastEntitySelectionPayload = null;
        this.renderWorldSettings();
      } else {
        this.safeReplaceChildren(this.componentSection);
      }
    });
    this.destroyFns.push(unsub);

    this.destroyFns.push(gameBus.on('EDITOR_ENTITY_SELECTED', (payload) => {
      this.lastEntitySelectionPayload = payload;
      // Render from the EVENT directly. The selection store can be advanced by a
      // different owner (ComponentInspector publishes to the global store), so
      // gating on the panel's local store used to skip the render — the gizmo
      // appeared but the inspector stayed on world settings. Always render the
      // event's entity, and advance the local store so the hierarchy/selection
      // line agree.
      const selectionState = this.options.selectionStore.getState();
      if (selectionState.type !== 'entity' || selectionState.nodeId !== payload.entityId) {
        this.options.selectionStore.selectEntity(payload.entityId, payload.entityId);
      }
      this.renderComponents(payload);
      this.resumePullLoop();
    }));
    this.destroyFns.push(gameBus.on('EDITOR_ENTITY_DESELECTED', () => {
      this.lastEntitySelectionPayload = null;
      if (this.options.selectionStore.getState().type === 'none') this.renderWorldSettings();
      else this.safeReplaceChildren(this.componentSection);
    }));
    this.destroyFns.push(() => window.removeEventListener('editor:world-settings-refresh', this.handleWorldSettingsRefresh));
    window.addEventListener('editor:world-settings-refresh', this.handleWorldSettingsRefresh);

    // Listen for editor mode changes to update tool options
    this.destroyFns.push(gameBus.on('EDITOR_TOOL_CHANGED', this.handleEditorToolChanged));
    this.destroyFns.push(gameBus.on('EDITOR_MODE_CHANGED', this.handleEditorModeChanged));
    const spawnLibraryUpdated = (): void => {
      if (this.currentEditorTool === 'PAINT') {
        this.renderPaintToolOptions();
      }
    };
    window.addEventListener('editor:spawn-library-updated', spawnLibraryUpdated);
    this.destroyFns.push(() => window.removeEventListener('editor:spawn-library-updated', spawnLibraryUpdated));

    this.updateToolButtons();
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
    this.disposePreview();
    this.previewRenderer?.dispose();
    this.previewRenderer = null;
    this.previewRendererCanvas = null;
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
      'border-top:1px solid var(--studio-border)',
    ].join(';');
    section.className = 'studio-foldout';

    const header = document.createElement('div');
    header.className = 'studio-foldout__header';
    header.style.cssText = [
      'height:24px',
      'padding:0 10px',
      'display:flex',
      'align-items:center',
      'justify-content:space-between',
      'background:var(--studio-foldout-bg)',
      'cursor:pointer',
      'user-select:none',
      'font-size:11px',
      'font-weight:600',
      'color:var(--studio-text)',
    ].join(';');

    const title = document.createElement('span');
    title.textContent = label;
    title.style.cssText = 'color:var(--studio-text);';

    const arrow = document.createElement('span');
    arrow.className = 'studio-foldout__header__arrow studio-foldout__header__arrow--open';
    arrow.textContent = '▼';

    let open = true;
    header.addEventListener('click', (event) => {
      event.stopPropagation();
      open = !open;
      body.style.display = open ? '' : 'none';
      arrow.classList.toggle('studio-foldout__header__arrow--open', open);
      arrow.textContent = open ? '▼' : '▶';
    });

    const body = document.createElement('div');
    body.className = 'studio-foldout__body';
    body.style.cssText = 'padding:8px 10px;font-size:11px;';

    header.appendChild(title);
    header.appendChild(arrow);
    section.appendChild(header);
    section.appendChild(body);

    // Expose body as a property so callers can append to it.
    (section as HTMLDivElement & { _body?: HTMLDivElement })._body = body;

    // Proxy appendChild/append to the foldout body so existing call sites
    // that do `section.appendChild(child)` automatically land inside the
    // collapsible body (under the header).
    section.appendChild = (((child: Node): Node => body.appendChild(child)) as any);
    section.append = (((...nodes: Array<Node | string>): void => {
      for (const node of nodes) {
        if (typeof node === 'string') {
          body.appendChild(document.createTextNode(node));
        } else {
          body.appendChild(node);
        }
      }
    }) as any);

    return section;
  }

  private createActionButton(label: string, onClick: () => void, isPrimary = false): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.setAttribute('aria-pressed', 'false');
    button.dataset.active = 'false';
    button.className = 'studio-btn';
    if (isPrimary) button.classList.add('studio-btn--primary');
    button.style.cssText = [
      'height:28px',
      'border:1px solid var(--studio-border)',
      'background:var(--studio-surface-elev)',
      'color:var(--studio-text)',
      'text-align:left',
      'padding:0 8px',
      'cursor:pointer',
      'font-size:11px',
    ].join(';');
    button.addEventListener('click', onClick);
    return button;
  }

  private startSelectionPullLoop(): void {
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      return;
    }
    if (this.selectionPullFrame !== null) return; // already running

    const tick = () => {
      this.selectionPullFrame = null;
      if (!this.isPanelVisible()) {
        // Panel hidden: stop requesting frames. Resumed by resumePullLoop()
        // when the selection store or dock shows the panel again.
        return;
      }
      this.syncSelectionFromRuntime();

      const snapshot = getGlobalSelectionStore().getSnapshot();
      if (snapshot.version !== this.lastSelectionVersion) {
        this.lastSelectionVersion = snapshot.version;
        this.pullSelectionSnapshot({ ...snapshot, payload: snapshot.payload as EditorEntitySelectionPayload | null });
      }
      this.syncLiveTransformFields();

      // Re-request only while visible — hidden panels cost zero frames.
      this.selectionPullFrame = window.requestAnimationFrame(tick);
    };

    this.selectionPullFrame = window.requestAnimationFrame(tick);
  }

  /** Restart the rAF pull loop (called when the panel becomes visible again). */
  resumePullLoop(): void {
    if (this.selectionPullFrame === null) {
      this.startSelectionPullLoop();
    }
  }

  /**
   * True when the panel is actually on screen.
   *
   * The dock hides collapsed panels with `visibility`/`opacity` rather than
   * unmounting them, so a hidden Inspector still had its rAF loop running: a
   * selection read, nine `toFixed` calls and a bounds measurement every frame,
   * for a panel nobody could see. That is the cost of the inspector on every
   * frame of every session, whether or not the inspector is open.
   *
   * `checkVisibility()` is the browser's own answer and stays correct when the
   * dock changes how it hides a panel, so this does not have to know about the
   * dock's styling.
   */
  private isPanelVisible(): boolean {
    if (typeof document === 'undefined') return false;
    if (document.hidden) return false;
    return this.root.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  }

  private pullSelectionSnapshot(snapshot: { selectedId: string | null; payload: EditorEntitySelectionPayload | null }): void {
    const selectionState = this.options.selectionStore.getState();
    if (!snapshot.selectedId) {
      if (selectionState.type === 'none') {
        this.lastEntitySelectionPayload = null;
        this.renderWorldSettings();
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
    this.renderComponents(snapshot.payload);
  }

  /**
   * Second, independent selection source.
   *
   * The global selection store is only written by the legacy ComponentInspector,
   * which is never constructed on the live bootstrap path. Relying on it alone
   * meant the inspector stayed blank. Reading the runtime SelectionSystem
   * directly means a viewport click reaches this panel even with no publisher
   * event at all, and it also repairs the store's payload cache as a side
   * effect so the pull loop and the Hierarchy stay in sync.
   */
  private syncSelectionFromRuntime(): void {
    const selectionSystem = Engine.getSelectionSystem();
    if (!selectionSystem) return;

    const selectedIds = selectionSystem.getSelectedIds();
    const state = this.options.selectionStore.getState();

    if (selectedIds.length === 0) {
      if (state.type !== 'none') return;
      return;
    }

    const primaryId = selectedIds[0];
    if (state.type === 'entity' && state.nodeId === primaryId) {
      // Already showing this entity; keep the live bounds readout fresh.
      this.updateBoundsLabel(primaryId);
      return;
    }

    const entity = this.resolveEntity(primaryId);
    if (!entity) {
      this.renderUnresolvedEntity(primaryId);
      return;
    }
    // Advance the store so the selection line, Hierarchy and this panel agree.
    this.options.selectionStore.selectEntity(primaryId, this.getEntityDisplayName(primaryId, entity.type));
  }

  private readonly hiddenInspectorComponents = new Set(['render', 'collider', 'triggerVolume', 'prefab', 'editorPlacement']);

  private renderWorldSettings(): void {
    this.disposePreview();
    this.safeReplaceChildren(this.componentSection);
    this.transformInputs.clear();
    this.transformSliders.clear();
    const state = Engine.getStateManagerInstance();
    const getNumber = (path: string, fallback: number): number => {
      const value = state?.get(path);
      return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
    };
    const getBoolean = (path: string, fallback: boolean): boolean => {
      const value = state?.get(path);
      return typeof value === 'boolean' ? value : fallback;
    };
    const section = this.createSection('World & Environment Settings');
    const update = (updates: Record<string, string | number | boolean>): void => {
      Engine.updateEngineState(updates);
    };
    this.appendSliderInput(section, 'Sun Azimuth', getNumber('lighting.sunAzimuth', 45), 0, 360, 1, (value) => {
      update({ 'lighting.sunAzimuth': value });
    });
    this.appendSliderInput(section, 'Sun Elevation', getNumber('lighting.sunElevation', 55), 10, 85, 1, (value) => {
      update({ 'lighting.sunElevation': value });
    });
    this.appendSliderInput(section, 'Sun Intensity', getNumber('lighting.directionalIntensity', 0.8), 0, 5, 0.05, (value) => {
      update({ 'lighting.directionalIntensity': value });
    });
    this.appendSliderInput(section, 'Ambient / Sky', getNumber('lighting.ambientIntensity', 0.4), 0, 2, 0.05, (value) => {
      update({ 'lighting.ambientIntensity': value });
    });
    this.appendColorInput(section, 'Sun Color', getNumber('lighting.sunColor', 0xfff1d6), (value) => {
      update({ 'lighting.sunColor': value });
    });
    this.appendCheckbox(section, 'Fog Enabled', getBoolean('fog.enabled', true), (checked) => {
      update({ 'fog.enabled': checked });
    });
    this.appendColorInput(section, 'Fog Color', getNumber('fog.color', FOG_DEFAULTS.color), (value) => {
      update({ 'fog.color': value });
    });
    this.appendSliderInput(section, 'Fog Density', getNumber('fog.density', FOG_DEFAULTS.density), 0, FOG_DENSITY_MAX, 0.001, (value) => {
      update({ 'fog.density': value });
    });
    this.appendNumberInput(section, 'Gravity (m/s²)', getNumber('physics.gravity', -9.81), (value) => {
      if (Number.isFinite(value) && value <= 0) update({ 'physics.gravity': value });
    }, { step: 0.1, max: 0 });
    this.appendCheckbox(section, 'Show Colliders (Alt+C)', getBoolean('debug.showColliders', false), (checked) => {
      update({ 'debug.showColliders': checked });
    });
    this.componentSection.appendChild(section);
  }

  private isHiddenComponent(name: string): boolean {
    // `objectBehavior` and `spawnPoint` are intentionally NOT hidden: they get
    // purpose-built editor sections below. Hiding them here would duplicate
    // them as raw JSON dumps.
    //
    // `editorScript` (and every other `editor*` component) IS kept out of the
    // generic dump — it has a purpose-built section too (`renderScriptSection`),
    // so it must not ALSO appear as raw JSON. The `startsWith('editor')` guard
    // is what keeps it out of the loop; the dedicated section is what makes it
    // visible in the inspector at all (previously the only way to reach
    // scripting was the global SCRIPTING menu button, with no per-object view).
    if (name === 'objectBehavior' || name === 'spawnPoint') return false;
    return this.hiddenInspectorComponents.has(name) || name.startsWith('editor');
  }

  /**
   * Resolve an entity id from the viewport click and render its inspector.
   *
   * Ids reach us from two very different producers: the ECS (bare `entity.id`)
   * and Three.js scene nodes (`entity_<id>` userData/names, or a visual-only
   * child id). A strict `getEntity(id)` therefore misses perfectly valid
   * targets, so resolution is tolerant: exact, then prefix-stripped, then a
   * suffix match on the numeric/hex tail.
   */
  private resolveEntity(entityId: string | null | undefined): Entity | null {
    if (!entityId) return null;
    const entityManager = Engine.getEntityManager();
    if (!entityManager) return null;

    const direct = entityManager.getEntity(entityId);
    if (direct) return direct;

    const trimmed = entityId.startsWith('entity_') ? entityId.slice('entity_'.length) : entityId;
    if (trimmed !== entityId) {
      const withoutPrefix = entityManager.getEntity(trimmed);
      if (withoutPrefix) return withoutPrefix;
    }

    // Sub-mesh ids are often suffixed (mesh_12, entity_7_part_2). Match the
    // longest entity id that prefixes the value so a child still resolves to
    // its owning entity instead of showing "not found".
    const candidates = entityManager.getEntities()
      .filter((entity) => entityId === entity.id || trimmed === entity.id || entityId.startsWith(`${entity.id}_`));
    if (candidates.length === 0) return null;
    return candidates.reduce((longest, entity) => (entity.id.length > longest.id.length ? entity : longest));
  }

  /** Render the inspector for a resolved entity, or explain why it cannot. */
  private showEntity(entityId: string | null | undefined): void {
    const entity = this.resolveEntity(entityId);
    // Was two unconditional `console.log` calls on the selection path. Clicking
    // through a scene filled the developer console with inspector chatter, in an
    // editor that ships its OWN console panel — so the two users of the tool had
    // completely different logs for the same session, and the noisy one was the
    // engine's.
    //
    // The failure case keeps its message: an id that did not resolve is the one
    // thing here worth knowing about, and the visible `renderUnresolvedEntity`
    // state already names it too.
    if (entity) {
      this.lastEntitySelectionPayload = this.buildSelectionPayload(entity) as EditorEntitySelectionPayload;
      if (this.lastEntitySelectionPayload) {
        this.renderComponents(this.lastEntitySelectionPayload);
      }
      return;
    }
    console.warn('[InspectorPanel] Selection did not resolve to an entity:', entityId);
    this.renderUnresolvedEntity(entityId);
  }

  /**
   * Visible failure state. An empty panel is indistinguishable from "the click
   * never arrived"; naming the unresolved id makes the break point obvious in
   * the UI and not just in the console.
   */
  private renderUnresolvedEntity(entityId: string | null | undefined): void {
    this.disposePreview();
    this.safeReplaceChildren(this.componentSection);
    const message = document.createElement('div');
    message.style.cssText = 'font-size:11px;color:var(--suite-fg-1);padding:8px;line-height:1.5;';
    // Was German, in an interface that is English everywhere else. It is also
    // the one message that appears precisely when something has gone wrong, so
    // it is the worst possible place to switch language on the reader.
    message.textContent = `No entity with ID "${entityId ?? 'null'}" found in the EntityManager`;
    message.dataset.inspectorUnresolved = 'true';
    this.componentSection.appendChild(message);
  }

  /** Build the same selection payload shape the legacy ComponentInspector emitted. */
  private buildSelectionPayload(entity: Entity): unknown {
    return {
      entityId: entity.id,
      entityType: entity.type,
      transform: {
        position: entity.getPosition(),
        rotation: entity.getRotation(),
        scale: entity.getScale(),
      },
      components: entity.getComponents().map((component) => ({
        name: component.name,
        data: component.data,
      })),
      selectedAt: Date.now(),
    };
  }

  /**
   * Identity of what the component section would draw for this payload.
   *
   * Null means "cannot tell" and therefore means REBUILD, never "unchanged": an
   * unserializable payload is a reason to refresh, and treating it as equal
   * would freeze the panel on stale data.
   */
  private selectionRenderSignature(payload: EditorEntitySelectionPayload): string | null {
    if (!payload || typeof payload.entityId !== 'string') return null;
    try {
      return JSON.stringify({
        entityId: payload.entityId,
        entityType: payload.entityType ?? null,
        name: this.getEntityDisplayName(payload.entityId, payload.entityType),
        // See `renderedSignature`: the transform is tracked live, not by rebuild.
        components: (payload.components ?? []).filter((component: { name?: string }) => component?.name !== 'transform'),
      });
    } catch {
      return null;
    }
  }

  private renderComponents(payload: EditorEntitySelectionPayload): void {
    const signature = this.selectionRenderSignature(payload);
    if (signature !== null && signature === this.renderedSignature) {
      // Same entity, same authored data, already on screen. Only the transform
      // can differ, and rebuilding for that would throw away the control the
      // user has focus in.
      this.lastEntitySelectionPayload = payload;
      this.syncLiveTransformFields();
      return;
    }

    this.disposePreview();
    this.safeReplaceChildren(this.componentSection);
    this.renderedSignature = signature;
    this.transformInputs.clear();
    this.transformSliders.clear();

    const typeLabel = document.createElement('div');
    typeLabel.textContent = `Type: ${payload.entityType}`;
    typeLabel.style.cssText = 'font-size:11px;color:var(--suite-fg-2);padding:4px 0;';
    const nameRow = document.createElement('div');
    nameRow.style.cssText = 'display:flex;align-items:center;gap:6px;margin:4px 0 8px;';
    const nameLabel = document.createElement('span');
    nameLabel.textContent = 'Name';
    nameLabel.style.cssText = 'font-size:11px;color:var(--suite-fg-2);width:46px;';
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.value = this.getEntityDisplayName(payload.entityId, payload.entityType);
    nameInput.style.cssText = 'flex:1;min-width:0;height:24px;background:var(--suite-bg-0);border:1px solid var(--suite-border);color:var(--suite-fg-0);padding:0 6px;box-sizing:border-box;';
    const commitName = (): void => {
      const value = nameInput.value.trim();
      if (!value) {
        nameInput.value = this.getEntityDisplayName(payload.entityId, payload.entityType);
        return;
      }
      gameBus.emit('EDITOR_RENAME_ENTITY_REQUESTED', {
        entityId: payload.entityId,
        newName: value,
        timestamp: Date.now(),
      });
    };
    nameInput.addEventListener('change', commitName);
    nameInput.addEventListener('blur', commitName);
    nameRow.append(nameLabel, nameInput);
    this.componentSection.append(typeLabel, nameRow);

    const components = payload.components ?? [];
    const renderComponent = components.find((component: { name: string }) => component.name === 'render');
    const triggerComponent = components.find((component: { name: string }) => component.name === 'triggerVolume');

    // Prefab-backed entities report their mesh as `renderMesh` (and composite
    // prefabs carry a `compositeParts` array instead of a geometry). Both used
    // to fall through to the raw-JSON branch, which is why a placed rock showed
    // no size controls at all. Normalize onto a single shape first.
    const renderMeshComponent = components.find((component: { name: string }) => component.name === 'renderMesh');
    const effectiveRenderData = renderComponent?.data
      ?? renderMeshComponent?.data
      ?? (renderMeshComponent ? {} : undefined);

    if (effectiveRenderData) {
      // Preview first: it establishes the bounds readout the geometry section
      // then explains, so the panel reads top-down like an engine editor.
      this.componentSection.appendChild(this.renderPreviewSection(payload, effectiveRenderData));
      if (this.isBlockoutEntity(payload, effectiveRenderData, Boolean(triggerComponent))) {
        this.componentSection.appendChild(this.renderBlockoutSection(payload, effectiveRenderData, triggerComponent?.data as Record<string, unknown> | undefined));
      }
      this.componentSection.appendChild(this.renderMaterialSection(payload.entityId, effectiveRenderData));
      this.componentSection.appendChild(this.renderGeometrySection(payload.entityId, effectiveRenderData));
    }
    if (payload.transform && this.isTransformEditable(payload)) {
      this.componentSection.appendChild(this.renderTransformSection(payload.entityId, payload.transform));
    }

    // Shape & Variations sits immediately under Transform on purpose: it is a
    // second view of the SAME data (`transform.scale` / `transform.rotation.y`),
    // not an extra component. Putting it elsewhere in the panel would invite the
    // reading that it is separate state which could disagree with the Transform
    // section above it.
    if (payload.transform) {
      this.componentSection.appendChild(this.renderVariationSection(payload));
    }

    for (const component of payload.components ?? []) {
      if (this.isHiddenComponent(component.name)) continue;
      const section = this.renderComponentSection(payload.entityId, component);
      if (section) {
        this.componentSection.appendChild(section);
      }
    }

    // Behaviour/effects are always offered, even when the entity has no
    // `objectBehavior` component yet, so any object can be given effects.
    this.componentSection.appendChild(this.renderBehaviorSection(payload));

    // Scripts are always offered too: a per-entity view of what is attached,
    // with enable/disable and detach. The full authoring surface stays the
    // SCRIPTING menu panel; this is the "does this object run anything?" view.
    this.componentSection.appendChild(this.renderScriptSection(payload));

    // Spawn markers (player spawn points) expose their team assignment here so
    // one prefab can serve every mode instead of needing a prefab per team.
    if (this.isSpawnMarkerEntity(payload)) {
      this.componentSection.appendChild(this.renderSpawnPointSection(payload));
    }
  }

  private isSpawnMarkerEntity(payload: EditorEntitySelectionPayload): boolean {
    const typeLower = String(payload.entityType ?? '').toLowerCase();
    if (typeLower.includes('spawnpoint') || typeLower.includes('spawn_point')) return true;
    const components = payload.components ?? [];
    if (components.some((component: { name: string }) => component.name === 'spawnPoint')) return true;
    const prefab = components.find((component: { name: string }) => component.name === 'prefab')?.data as Record<string, unknown> | undefined;
    const tags = Array.isArray(prefab?.tags) ? prefab.tags.map((tag: unknown) => String(tag).toLowerCase()) : [];
    return tags.includes('spawn') || ((prefab?.metadata as Record<string, unknown> | undefined)?.gameplay as Record<string, unknown> | undefined)?.markerType != null;
  }

  private renderSpawnPointSection(payload: EditorEntitySelectionPayload): HTMLElement {
    const section = this.createSection('Spawn Point');
    const entityId = payload.entityId;
    const existing = (payload.components ?? [])
      .find((component: { name: string }) => component.name === 'spawnPoint');
    const data = existing?.data
      ? createSpawnPointComponent(existing.data as Partial<Parameters<typeof createSpawnPointComponent>[0]>)
      : createSpawnPointComponent();

    // Show the team baked into the prefab until the author overrides it, so
    // team-specific prefabs do not look like "Neutral" by default.
    const entity = Engine.getEntityManager()?.getEntity(entityId);
    const resolvedTeam: SpawnTeam = entity ? readSpawnTeamFromEntity(entity) : (data.team ?? 'neutral');
    if (!existing && resolvedTeam !== 'neutral') {
      data.team = resolvedTeam;
    }

    this.appendSelectInput(section, 'Team', data.team, SPAWN_TEAM_OPTIONS.map((option) => ({
      value: option.value,
      label: option.label,
    })), (value) => {
      this.emitComponentUpdate(entityId, 'spawnPoint', ['team'], value);
    });
    this.appendSliderInput(section, 'Weight', data.weight, 0.1, 20, 0.1, (value) => {
      this.emitComponentUpdate(entityId, 'spawnPoint', ['weight'], value);
    });
    this.appendSliderInput(section, 'Search Radius', data.radius, 0.25, 12, 0.25, (value) => {
      this.emitComponentUpdate(entityId, 'spawnPoint', ['radius'], value);
    });
    this.appendCheckbox(section, 'Enabled', data.enabled, (checked) => {
      this.emitComponentUpdate(entityId, 'spawnPoint', ['enabled'], checked);
    });

    const modeFilter = Array.isArray(data.modeFilter) ? data.modeFilter : [];
    this.appendTextInput(section, 'Mode Filter', modeFilter.join(', '), (value) => {
      const modes = value
        .split(',')
        .map((entry) => entry.trim().toLowerCase())
        .filter((entry) => entry.length > 0);
      this.emitComponentUpdate(entityId, 'spawnPoint', ['modeFilter'], modes);
    });
    const hint = document.createElement('div');
    hint.textContent = modeFilter.length === 0
      ? 'Empty filter: this spawn is used in every game mode.'
      : `Only used in: ${modeFilter.join(', ')}`;
    hint.style.cssText = 'font-size:10px;color:var(--suite-fg-2);margin-top:2px;';
    section.appendChild(hint);

    return section;
  }

  /**
   * Data-driven effects for a world object: continuous rotation, burning with
   * area damage, and a plain damage zone. The whole effect list is emitted as
   * one payload so the component stays a coherent snapshot (and undo-able).
   */
  private renderBehaviorSection(payload: EditorEntitySelectionPayload): HTMLElement {
    const section = this.createSection('Behavior / Effects');
    const entityId = payload.entityId;
    const existing = (payload.components ?? [])
      .find((component: { name: string }) => component.name === 'objectBehavior') as { data?: Record<string, unknown> } | undefined;
    const effects: InspectorEffect[] = Array.isArray(existing?.data?.effects) ? existing.data.effects : [];

    const commit = (nextEffects: InspectorEffect[]): void => {
      this.emitComponentUpdate(entityId, 'objectBehavior', ['effects'], nextEffects);
    };
    const updateAt = (index: number, patch: Record<string, unknown>): void => {
      commit(effects.map((effect, effectIndex) => (
        effectIndex === index ? ({ ...effect, ...patch } as InspectorEffect) : effect
      )));
    };
    const addEffect = (effect: InspectorEffect): void => {
      commit([...effects, effect]);
    };
    const removeAt = (index: number): void => {
      commit(effects.filter((_, effectIndex) => effectIndex !== index));
    };

    if (effects.length === 0) {
      const hint = document.createElement('div');
      hint.textContent = 'No effects. Add rotation, fire or a damage zone below.';
      hint.style.cssText = 'font-size:10px;color:var(--suite-fg-2);margin-bottom:5px;';
      section.appendChild(hint);
    }

    effects.forEach((effect, index) => {
      const kind = String(effect?.kind ?? 'rotate');
      const block = this.createSection(kind === 'rotate' ? `Rotate #${index + 1}`
        : kind === 'burn' ? `Fire / Burn #${index + 1}`
          : `Damage Zone #${index + 1}`);

      if (kind === 'rotate') {
        this.appendSelectInput(block, 'Axis', String(effect.axis ?? 'y'), [
          { value: 'x', label: 'X' },
          { value: 'y', label: 'Y' },
          { value: 'z', label: 'Z' },
        ], (value) => updateAt(index, { axis: value }));
        this.appendNumberInput(block, 'Speed (°/s)', Number(effect.speedDegPerSec ?? 30), (value) => {
          updateAt(index, { speedDegPerSec: value });
        }, { step: 5, min: -720, max: 720 });
        this.appendCheckbox(block, 'Enabled', effect.enabled !== false, (checked) => {
          updateAt(index, { enabled: checked });
        });
      } else if (kind === 'burn') {
        this.appendNumberInput(block, 'Damage / s', Number(effect.damagePerSecond ?? 8), (value) => {
          updateAt(index, { damagePerSecond: Math.max(0, value) });
        }, { step: 1, min: 0, max: 200 });
        this.appendNumberInput(block, 'Radius (m)', Number(effect.radius ?? 3), (value) => {
          updateAt(index, { radius: Math.max(0.1, value) });
        }, { step: 0.25, min: 0.1, max: 60 });
        this.appendNumberInput(block, 'Duration (s, 0 = ∞)', Number(effect.durationSec ?? 10), (value) => {
          updateAt(index, { durationSec: Math.max(0, value) });
        }, { step: 1, min: 0, max: 3600 });
        this.appendSliderInput(block, 'Glow', Number(effect.glowIntensity ?? 1.6), 0, 8, 0.1, (value) => {
          updateAt(index, { glowIntensity: value });
        });
        this.appendCheckbox(block, 'Enabled', effect.enabled !== false, (checked) => {
          updateAt(index, { enabled: checked });
        });
      } else {
        this.appendNumberInput(block, 'Damage / s', Number(effect.damagePerSecond ?? 5), (value) => {
          updateAt(index, { damagePerSecond: Math.max(0, value) });
        }, { step: 1, min: 0, max: 200 });
        this.appendNumberInput(block, 'Radius (m)', Number(effect.radius ?? 3), (value) => {
          updateAt(index, { radius: Math.max(0.1, value) });
        }, { step: 0.25, min: 0.1, max: 60 });
        this.appendSelectInput(block, 'Affects', String(effect.affect ?? 'all'), [
          { value: 'all', label: 'Everything' },
          { value: 'player', label: 'Player only' },
          { value: 'enemies', label: 'Enemies only' },
        ], (value) => updateAt(index, { affect: value }));
        this.appendCheckbox(block, 'Enabled', effect.enabled !== false, (checked) => {
          updateAt(index, { enabled: checked });
        });
      }

      const removeButton = document.createElement('button');
      removeButton.type = 'button';
      removeButton.textContent = 'Remove effect';
      removeButton.style.cssText = 'height:22px;margin-top:4px;border:1px solid var(--suite-border);background:var(--suite-bg-0);color:var(--suite-fg-1);font-size:10px;cursor:pointer;';
      removeButton.addEventListener('click', () => removeAt(index));
      block.appendChild(removeButton);
      section.appendChild(block);
    });

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-top:4px;';
    actions.append(
      this.createSmallButton('+ Rotate', () => addEffect({
        kind: 'rotate', axis: 'y', speedDegPerSec: 30, enabled: true,
      })),
      this.createSmallButton('+ Fire', () => addEffect({
        kind: 'burn', damagePerSecond: 8, radius: 3, durationSec: 10, glowIntensity: 1.6, enabled: true,
      })),
      this.createSmallButton('+ Damage Zone', () => addEffect({
        kind: 'damageZone', damagePerSecond: 5, radius: 3, affect: 'all', enabled: true,
      })),
    );
    section.appendChild(actions);
    return section;
  }

  private createSmallButton(label: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.style.cssText = 'height:24px;padding:0 8px;border:1px solid var(--suite-border);background:var(--suite-bg-2);color:var(--suite-fg-0);font-size:10px;cursor:pointer;';
    button.addEventListener('click', onClick);
    return button;
  }

  /**
   * Per-entity scripts: the attached `editorScript` entries with enable/disable
   * and detach, plus a jump into the full scripting editor.
   *
   * WHY A DEDICATED SECTION
   * ----------------------
   * `editorScript` is hidden from the raw component dump (its name starts with
   * `editor`), and the only way to reach scripting was the SCRIPTING button in
   * the editor menu — a global surface with no per-object presence, so a player
   * looking at an entity could not tell whether it ran a script at all. This is
   * the per-entity view; the menu panel stays the authoring surface.
   *
   * Edits go through `EDITOR_UPDATE_COMPONENT` like every other inspector
   * field, so they are undo-able and the `ScriptRuntimeBinding` re-attaches from
   * the `EDITOR_COMPONENT_UPDATED` that follows — one owner of attach/restore,
   * never a second caller into the scripting system.
   */
  private renderScriptSection(payload: EditorEntitySelectionPayload): HTMLElement {
    const section = this.createSection('Scripts');
    const entityId = payload.entityId;

    const component = (payload.components ?? []).find((entry) => entry.name === EDITOR_SCRIPT_COMPONENT);
    const componentData = component?.data as { scripts?: unknown } | undefined;
    const scripts = normalizeEditorScripts(componentData?.scripts);
    const liveNames = new Set((this.getScriptingSystem()?.listInstances(entityId) ?? []).map((instance) => instance.name));

    // Rewrite the whole list and let the binding re-attach. A list change (a
    // detached row must disappear) is why this rebuilds the panel afterwards.
    const commit = (next: EditorScriptEntry[]): void => {
      this.emitComponentUpdate(entityId, EDITOR_SCRIPT_COMPONENT, [], { type: 'editorScript', scripts: next });
      this.refreshEntityInspector(entityId);
    };

    if (scripts.length === 0) {
      const hint = document.createElement('div');
      hint.textContent = 'No scripts attached. Open the scripting editor to write and attach one.';
      hint.style.cssText = 'font-size:10px;color:var(--suite-fg-2);margin-bottom:5px;line-height:1.35;';
      section.appendChild(hint);
    }

    scripts.forEach((entry, index) => {
      const isLive = entry.enabled && liveNames.has(entry.name);

      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:6px;margin-bottom:4px;';

      const toggle = document.createElement('input');
      toggle.type = 'checkbox';
      toggle.checked = entry.enabled;
      toggle.style.cssText = 'accent-color:#67a8ff;';
      toggle.title = entry.enabled ? 'Disable this script' : 'Enable this script';
      toggle.addEventListener('change', () => {
        commit(scripts.map((item, itemIndex) => (
          itemIndex === index ? { ...item, enabled: toggle.checked } : item
        )));
      });

      const label = document.createElement('span');
      label.textContent = entry.name;
      label.title = !entry.enabled
        ? 'disabled'
        : isLive
          ? 'attached and running'
          : 'enabled but NOT running';
      label.style.cssText = `flex:1 1 auto;font-size:11px;color:${entry.enabled ? 'var(--suite-fg-0)' : 'var(--suite-fg-2)'};word-break:break-all;`;

      const detach = document.createElement('button');
      detach.type = 'button';
      detach.textContent = '✕';
      detach.title = 'Detach';
      detach.style.cssText = 'height:20px;padding:0 6px;border:1px solid var(--suite-border);background:var(--suite-bg-0);color:var(--suite-fg-1);font-size:10px;cursor:pointer;';
      detach.addEventListener('click', () => {
        commit(scripts.filter((_, itemIndex) => itemIndex !== index));
      });

      row.append(toggle, label, detach);
      section.appendChild(row);

      // Per-instance tunables (speed, damage, rise, targetId, …). Rendered only
      // for scripts that declare a `params` object; stored as `entry.params`.
      const paramBox = this.renderScriptParamControls(entry, scripts, index, commit);
      if (paramBox) section.appendChild(paramBox);
    });

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;';
    actions.appendChild(this.createSmallButton('Open Scripting Editor…', () => this.openScriptEditor()));
    section.appendChild(actions);

    return section;
  }

  /**
   * Per-instance parameter controls for one attached script.
   *
   * The script declares `const params = { speed: 2.5, targetId: '' }` and
   * returns it; `readScriptParamDefaults` runs the (side-effect-free) body to
   * learn the defaults, merged with the instance's stored overrides. A control
   * is generated per key by type — number → number input, boolean → checkbox,
   * string → text (entity-id for keys ending in `Id`/`targetId`). Changing one
   * rewrites `entry.params` and commits, so the binding re-attaches with the new
   * value and the change persists/undoes like any other inspector field.
   */
  private renderScriptParamControls(
    entry: EditorScriptEntry,
    scripts: EditorScriptEntry[],
    index: number,
    commit: (next: EditorScriptEntry[]) => void,
  ): HTMLElement | null {
    const defaults = readScriptParamDefaults(entry.source);
    if (!defaults) return null;
    const effective: Record<string, unknown> = { ...defaults, ...(entry.params ?? {}) };
    const keys = Object.keys(effective);
    if (keys.length === 0) return null;

    const box = document.createElement('div');
    box.style.cssText = 'margin:2px 0 6px 18px;padding-left:8px;border-left:1px solid var(--suite-border);';

    for (const key of keys) {
      const value = effective[key];

      const apply = (nextValue: unknown): void => {
        const nextParams = { ...(entry.params ?? {}), [key]: nextValue };
        commit(scripts.map((item, itemIndex) => (
          itemIndex === index ? { ...item, params: nextParams } : item
        )));
      };

      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:6px;margin-bottom:3px;';

      const label = document.createElement('span');
      label.textContent = key;
      label.style.cssText = 'flex:0 0 96px;font-size:10px;color:var(--suite-fg-2);word-break:break-all;';

      if (typeof value === 'boolean') {
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = value;
        checkbox.style.cssText = 'accent-color:#67a8ff;';
        checkbox.addEventListener('change', () => apply(checkbox.checked));
        row.append(label, checkbox);
      } else if (typeof value === 'number') {
        const number = document.createElement('input');
        number.type = 'number';
        number.value = String(value);
        number.step = Number.isInteger(value) ? '1' : '0.1';
        number.style.cssText = 'width:84px;font-size:11px;';
        number.addEventListener('change', () => {
          const parsed = Number(number.value);
          if (Number.isFinite(parsed)) apply(parsed);
        });
        row.append(label, number);
      } else if (typeof value === 'string') {
        const text = document.createElement('input');
        text.type = 'text';
        text.value = value;
        if (/target|id$/i.test(key)) text.placeholder = 'entity id';
        text.style.cssText = 'flex:1 1 auto;min-width:0;font-size:11px;';
        text.addEventListener('change', () => apply(text.value));
        row.append(label, text);
      } else {
        continue; // unsupported param type (object/array/null) — not editable here
      }

      box.appendChild(row);
    }

    return box.children.length > 0 ? box : null;
  }

  /** Live scripting system, or null before the runtime binds it. */
  private getScriptingSystem(): { listInstances(entityId: string): Array<{ name: string }> } | null {
    const systems = Engine.getSystemContext()?.systems as Record<string, unknown> | undefined;
    return (systems?.['scriptingSystem'] as { listInstances(entityId: string): Array<{ name: string }> } | undefined) ?? null;
  }

  /** Open the full authoring panel; the selected entity is already in its list. */
  private openScriptEditor(): void {
    Engine.getEditorMenu()?.openScriptEditor();
  }

  /**
   * Rebuild the inspector from the live entity after an edit that changes the
   * component LIST (a script attach/detach/enable), not just a field value.
   *
   * The panel deliberately does not re-render on its own `editor_inspector`
   * updates — the control the user is editing already shows the new value. A
   * list change is different: a detached row must disappear, so the panel is
   * rebuilt from the entity that now holds the new data. `renderedSignature` is
   * cleared first so the dedupe in `renderComponents` cannot skip the rebuild.
   */
  private refreshEntityInspector(entityId: string): void {
    const entity = Engine.getEntityManager()?.getEntity(entityId);
    if (!entity) return;
    const payload = this.buildSelectionPayload(entity) as EditorEntitySelectionPayload;
    this.lastEntitySelectionPayload = payload;
    this.renderedSignature = null;
    this.renderComponents(payload);
  }

  private renderMultiSelectionSummary(selectedIds: string[]): void {
    this.disposePreview();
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
    // `renderedSignature` describes what is IN the component section, so the one
    // function that empties it is the one place that invalidates the
    // description. Every escape hatch (world settings, multi-selection,
    // unresolved id) goes through here, so none of them can leave a stale
    // signature claiming the section still shows an entity.
    if (target === this.componentSection) this.renderedSignature = null;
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

  private isTransformEditable(payload: EditorEntitySelectionPayload): boolean {
    const locked = (payload.components ?? []).find((component: { name: string }) => component.name === 'locked') as { data?: Record<string, unknown> } | undefined;
    return locked?.data?.immovable !== true;
  }

  private getEntityDisplayName(entityId: string, fallback: string): string {
    const entity = Engine.getEntityManager()?.getEntity(entityId);
    const label = entity?.getComponent('editorPlacement')?.data?.label;
    return typeof label === 'string' && label.trim() ? label : fallback;
  }

  private isBlockoutEntity(payload: EditorEntitySelectionPayload, renderData: InspectorRenderData, hasTriggerVolume: boolean): boolean {
    if (hasTriggerVolume) return true;
    // Every primitive-style entity benefits from the width/height/depth
    // controls, prefab-backed or not. Composite prefabs are handled by the
    // dedicated geometry section instead.
    const components = payload.components ?? [];
    if (components.some((component: { name: string }) => component.name === 'prefab')) {
      return renderData?.meshType !== 'composite' && !renderData?.compositeParts;
    }
    const placement = components.find((component: { name: string }) => component.name === 'editorPlacement')?.data as Record<string, unknown> | undefined;
    const authoringKind = String(placement?.kind ?? '').toLowerCase();
    const entityType = String(payload.entityType ?? '').toLowerCase();
    if (authoringKind === 'primitive' || authoringKind === 'blockout' || authoringKind === 'whitebox') {
      return true;
    }
    return /(?:primitive|blockout|whitebox)/.test(entityType)
      && ['box', 'cylinder', 'wedge'].includes(String(renderData?.meshType ?? ''));
  }

  /**
   * Size controls for the underlying mesh. Composite prefabs scale as a whole
   * via the transform section, so only a uniform "Model Scale" is offered
   * there instead of misleading per-part dimensions.
   */
  private renderGeometrySection(entityId: string, data: InspectorRenderData): HTMLElement {
    // "Mesh Geometry", not "Geometry".
    //
    // The blockout section right below it used to be headed "Geometry /
    // Blockout" and showed the same three numbers, so the two read as one
    // section duplicated. They are not: this one writes `render.geometry` (the
    // mesh the renderer draws) and the other writes the `blockout` component
    // (the volume used for collision and gameplay). Naming the owner is what
    // makes the distinction obvious instead of looking like a mistake.
    const section = this.createSection('Mesh Geometry');
    const meshType = String(data?.meshType ?? 'box');
    const isComposite = meshType === 'composite' || Array.isArray(data?.compositeParts);

    if (isComposite) {
      const partCount = Array.isArray(data?.compositeParts) ? data.compositeParts.length : 0;
      const info = document.createElement('div');
      info.textContent = partCount > 0
        ? `Composite prefab (${partCount} parts) — use Scale below to resize.`
        : 'Composite prefab — use Scale below to resize.';
      info.style.cssText = 'font-size:10px;color:var(--suite-fg-2);margin-bottom:5px;';
      section.appendChild(info);
      return section;
    }

    if (meshType === 'sphere' || meshType === 'capsule') {
      const geometry = data?.geometry ?? {};
      const radius = Number(geometry.radius ?? (meshType === 'capsule' ? geometry.capsuleRadius : 1));
      this.appendNumberInput(section, 'Radius', Number.isFinite(radius) ? radius : 1, (value) => {
        this.emitComponentUpdate(entityId, 'render', ['geometry', 'radius'], Math.max(0.01, value));
      }, { step: 0.05, min: 0.01 });
      if (meshType === 'capsule') {
        this.appendNumberInput(section, 'Height', Number(geometry.capsuleHeight ?? 1.2), (value) => {
          this.emitComponentUpdate(entityId, 'render', ['geometry', 'capsuleHeight'], Math.max(0.01, value));
        }, { step: 0.05, min: 0.01 });
      } else {
        this.appendNumberInput(section, 'Segments', Number(geometry.segments ?? 16), (value) => {
          this.emitComponentUpdate(entityId, 'render', ['geometry', 'segments'], Math.max(3, Math.floor(value)));
        }, { step: 1, min: 3, max: 64 });
      }
      return section;
    }

    if (meshType === 'plane') {
      const geometry = data?.geometry ?? {};
      this.appendNumberInput(section, 'Width', Number(geometry.width ?? 160), (value) => {
        this.emitComponentUpdate(entityId, 'render', ['geometry', 'width'], Math.max(0.01, value));
      }, { step: 1, min: 0.01 });
      this.appendNumberInput(section, 'Depth', Number(geometry.depth ?? 160), (value) => {
        this.emitComponentUpdate(entityId, 'render', ['geometry', 'depth'], Math.max(0.01, value));
      }, { step: 1, min: 0.01 });
      return section;
    }

    // box / cylinder / cone / wedge and everything else with a sized footprint
    const geometry = data?.geometry ?? {};
    const isCylinderLike = meshType === 'cylinder' || meshType === 'cone';
    if (isCylinderLike) {
      this.appendNumberInput(section, 'Radius Top', Number(geometry.radiusTop ?? 0.5), (value) => {
        this.emitComponentUpdate(entityId, 'render', ['geometry', 'radiusTop'], Math.max(0.01, value));
      }, { step: 0.05, min: 0.01 });
      this.appendNumberInput(section, 'Radius Bottom', Number(geometry.radiusBottom ?? geometry.radiusTop ?? 0.5), (value) => {
        this.emitComponentUpdate(entityId, 'render', ['geometry', 'radiusBottom'], Math.max(0.01, value));
      }, { step: 0.05, min: 0.01 });
      this.appendNumberInput(section, 'Height', Number(geometry.height ?? 2), (value) => {
        this.emitComponentUpdate(entityId, 'render', ['geometry', 'height'], Math.max(0.01, value));
      }, { step: 0.05, min: 0.01 });
      return section;
    }

    this.appendNumberInput(section, 'Width', Number(geometry.width ?? 1), (value) => {
      this.emitComponentUpdate(entityId, 'render', ['geometry', 'width'], Math.max(0.01, value));
    }, { step: 0.05, min: 0.01 });
    this.appendNumberInput(section, 'Height', Number(geometry.height ?? 1), (value) => {
      this.emitComponentUpdate(entityId, 'render', ['geometry', 'height'], Math.max(0.01, value));
    }, { step: 0.05, min: 0.01 });
    this.appendNumberInput(section, 'Depth', Number(geometry.depth ?? 1), (value) => {
      this.emitComponentUpdate(entityId, 'render', ['geometry', 'depth'], Math.max(0.01, value));
    }, { step: 0.05, min: 0.01 });
    return section;
  }

  private renderBlockoutSection(payload: EditorEntitySelectionPayload, renderData: InspectorRenderData, triggerData: Record<string, unknown> | undefined): HTMLElement {
    const section = this.createSection('Blockout Volume');
    const colliderData = (payload.components ?? []).find((component: { name: string }) => component.name === 'collider')?.data as Record<string, unknown> | undefined;

    // Read the dimensions from the BLOCKOUT component, because that is what
    // `commit` writes them to.
    //
    // The state object was built from `renderData.geometry` — the mesh
    // component — while every commit below wrote the whole object into
    // `blockout`. So the fields displayed one component's numbers and saved
    // them into another: editing a value emitted a `blockout` update, the panel
    // re-rendered from `render.geometry`, and the number snapped back to what
    // the mesh said. Two sections, two sources, and the edit appeared to do
    // nothing at all.
    //
    // `renderGeometrySection` above owns the mesh component and shows the same
    // three numbers for it. Both sections are legitimate — a blockout volume
    // and a mesh are different things — but each must read what it writes.
    const blockout = ((payload.components ?? []).find((component: { name: string }) => component.name === 'blockout')?.data as Record<string, unknown> | undefined)
      ?? {};
    // Same rule for the form. `renderData.meshType` stays the fallback, because
    // it is the right seed for an entity that has never had a blockout
    // component at all.
    const currentForm = ['box', 'cylinder', 'wedge'].includes(String(blockout.form))
      ? String(blockout.form)
      : ['box', 'cylinder', 'wedge'].includes(String(renderData?.meshType))
        ? String(renderData.meshType)
        : 'box';
    const state = {
      form: currentForm,
      width: Math.max(0.01, Number(blockout.width ?? 1)),
      height: Math.max(0.01, Number(blockout.height ?? 1)),
      depth: Math.max(0.01, Number(blockout.depth ?? 1)),
      collisionMode: colliderData ? (colliderData.isTrigger ? 'trigger' : 'solid') : 'none',
      triggerType: String(triggerData?.triggerType ?? 'CustomEvent'),
      customEvent: String(triggerData?.customEvent ?? 'trigger.custom'),
      impulse: Math.max(0.01, Number(triggerData?.impulse ?? 12)),
      enabled: triggerData?.enabled !== false,
    };
    const commit = (): void => {
      this.emitComponentUpdate(payload.entityId, 'blockout', [], { ...state });
    };

    this.appendSelectInput(section, 'Form', state.form, [
      { value: 'box', label: 'Box' },
      { value: 'cylinder', label: 'Cylinder' },
      { value: 'wedge', label: 'Ramp / Wedge' },
    ], (value) => {
      state.form = value as typeof state.form;
      commit();
    });
    this.appendNumberInput(section, 'Width (X)', state.width, (value) => {
      state.width = Math.max(0.01, value);
      commit();
    }, { step: 0.1, min: 0.01 });
    this.appendNumberInput(section, 'Height (Y)', state.height, (value) => {
      state.height = Math.max(0.01, value);
      commit();
    }, { step: 0.1, min: 0.01 });
    this.appendNumberInput(section, 'Depth (Z)', state.depth, (value) => {
      state.depth = Math.max(0.01, value);
      commit();
    }, { step: 0.1, min: 0.01 });
    this.appendSelectInput(section, 'Collision', state.collisionMode, [
      { value: 'solid', label: 'Solid Collision' },
      { value: 'trigger', label: 'Trigger Volume' },
      { value: 'none', label: 'No Collision' },
    ], (value) => {
      state.collisionMode = value as typeof state.collisionMode;
      commit();
    });

    if (state.collisionMode === 'trigger') {
      this.appendSelectInput(section, 'Trigger Type', state.triggerType, [
        { value: 'Checkpoint', label: 'Checkpoint' },
        { value: 'KillZone', label: 'KillZone' },
        { value: 'JumpPad', label: 'JumpPad' },
        { value: 'CustomEvent', label: 'CustomEvent' },
      ], (value) => {
        state.triggerType = value as typeof state.triggerType;
        commit();
      });
      if (state.triggerType === 'CustomEvent') {
        this.appendTextInput(section, 'Event Name', state.customEvent, (value) => {
          const eventName = value.trim();
          if (!eventName) return;
          state.customEvent = eventName;
          commit();
        });
      }
      if (state.triggerType === 'JumpPad') {
        this.appendNumberInput(section, 'Upward Impulse', state.impulse, (value) => {
          state.impulse = Math.max(0.01, value);
          commit();
        }, { step: 0.5, min: 0.01 });
      }
      this.appendCheckbox(section, 'Enabled', state.enabled, (checked) => {
        state.enabled = checked;
        commit();
      });
    }
    return section;
  }

  /**
   * Selected-object preview plus its world-space bounds readout.
   *
   * Answers the two questions that arise the moment an object is selected:
   * "what am I looking at?" and "how big is it?". The thumbnail is a real
   * offscreen Three.js render of the actual render component, so a prefab
   * composite and a whitebox box are both shown faithfully, and hovering spins
   * the model so the silhouette is readable from any angle.
   */
  private renderPreviewSection(payload: EditorEntitySelectionPayload, renderData: InspectorRenderData): HTMLElement {
    const section = this.createSection('Preview');
    const entityId = String(payload.entityId);

    const stage = document.createElement('div');
    stage.style.cssText = [
      'position:relative',
      'width:100%',
      'height:150px',
      'border:1px solid var(--suite-border)',
      'background:linear-gradient(180deg, #12161f 0%, #0a0d14 100%)',
      'overflow:hidden',
      'box-sizing:border-box',
    ].join(';');

    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 150;
    canvas.style.cssText = 'display:block;width:100%;height:100%;';
    canvas.dataset.uiInteractive = 'true';
    stage.appendChild(canvas);

    const hint = document.createElement('div');
    hint.textContent = 'Hover to rotate';
    hint.style.cssText = [
      'position:absolute',
      'left:6px',
      'bottom:4px',
      'font-size:9px',
      'color:var(--suite-fg-2)',
      'pointer-events:none',
      'user-select:none',
    ].join(';');
    stage.appendChild(hint);

    section.appendChild(stage);

    // World-space bounds readout, mirroring the Unreal "Dimensions" block.
    const boundsLabel = document.createElement('div');
    boundsLabel.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;margin-top:6px;font-size:10px;color:var(--suite-fg-2);';
    section.appendChild(boundsLabel);

    this.previewCanvas = canvas;
    this.previewBoundsLabel = boundsLabel;
    this.previewEntityId = entityId;
    this.updateBoundsLabel(entityId);

    this.startPreview(entityId, renderData, canvas);
    return section;
  }

  /** Spin the preview model while the pointer is over the thumbnail. */
  private startPreview(entityId: string, renderData: InspectorRenderData, canvas: HTMLCanvasElement): void {
    this.stopPreviewSpin();
    if (!this.ensurePreviewRenderer(canvas.width, canvas.height)) return;

    const scene = new THREE.Scene();
    addStandardPreviewLights(scene);
    addPreviewGround(scene);

    const object = buildRenderDataPreview({
      meshType: String(renderData?.meshType ?? 'box'),
      color: Number(renderData?.color ?? 0x888888),
      geometry: (renderData?.geometry ?? {}) as Record<string, unknown>,
    });
    if (!object) {
      this.drawPreviewFallback(canvas, String(renderData?.meshType ?? 'mesh'));
      return;
    }
    object.rotation.set(-0.18, 0.4, 0);
    scene.add(object);

    this.previewScene = scene;
    this.previewObject = object;
    this.previewCamera = createPreviewCamera(canvas);
    this.previewRenderData = renderData ?? null;

    this.renderPreviewFrame();

    // WAIT PATH: a `custom` body whose `.glb` is still on its way —
    // `buildRenderDataPreview` returned the red 404 placeholder. Subscribe so
    // the one-shot preview rebuilds from the real model when it lands.
    this.refreshPreviewWhenModelLands(entityId);

    // Hover-to-spin: driven by pointer enter/leave rather than a permanent
    // rAF loop so an idle inspector costs nothing.
    const onEnter = (): void => {
      if (this.previewSpinHandle !== null) return;
      let last = performance.now();
      const tick = (timestamp: number): void => {
        if (!this.previewObject || !this.previewCanvas) {
          this.previewSpinHandle = null;
          return;
        }
        const dt = Math.max(0, Math.min(0.1, (timestamp - last) / 1000));
        last = timestamp;
        this.previewObject.rotation.y += dt * 0.6;
        this.previewObject.rotation.y %= Math.PI * 2;
        this.renderPreviewFrame();
        this.previewSpinHandle = requestAnimationFrame(tick);
      };
      this.previewSpinHandle = requestAnimationFrame(tick);
    };
    const onLeave = (): void => this.stopPreviewSpin();
    canvas.addEventListener('pointerenter', onEnter);
    canvas.addEventListener('pointerleave', onLeave);
  }

  /** Blits the shared preview renderer's current frame onto the preview canvas. */
  private renderPreviewFrame(): void {
    if (!this.previewRenderer || !this.previewScene || !this.previewCamera || !this.previewCanvas) return;
    this.previewRenderer.render(this.previewScene, this.previewCamera);
    const ctx = this.previewCanvas.getContext('2d');
    if (ctx && this.previewRendererCanvas) {
      ctx.clearRect(0, 0, this.previewCanvas.width, this.previewCanvas.height);
      ctx.drawImage(this.previewRendererCanvas, 0, 0, this.previewCanvas.width, this.previewCanvas.height);
    }
  }

  /**
   * Rebuilds the one-shot preview when the model it is waiting on lands.
   *
   * The object drawn while the `.glb` was still loading is the 404
   * placeholder; the subscriber swaps it for the real body from
   * `GltfModelCache` — the same resolver the world draws from. One
   * subscription per entity id, released on settle; `disposePreview()` drops
   * the rest.
   */
  private refreshPreviewWhenModelLands(entityId: string): void {
    const renderData = this.previewRenderData;
    if (!renderData) return;
    const assetKey = pendingPreviewAssetKey({
      meshType: String(renderData.meshType ?? 'box'),
      color: renderData.color ?? 0x888888,
      geometry: (renderData.geometry ?? {}) as Record<string, unknown>,
    });
    if (!assetKey) return;
    if (this.pendingPreviewRefreshes.has(entityId)) return;
    this.pendingPreviewRefreshes.add(entityId);
    void loadGltfModel(assetKey).then(() => {
      this.pendingPreviewRefreshes.delete(entityId);
      if (this.previewEntityId !== entityId || !this.previewScene || !this.previewObject) return;
      this.rebuildPreviewObject();
      this.renderPreviewFrame();
    });
  }

  /** Disposes a preview object's GPU resources — geometry, materials AND their maps. */
  private disposePreviewObject(object: THREE.Object3D | null): void {
    object?.traverse((node) => {
      if (!(node instanceof THREE.Mesh)) return;
      node.geometry?.dispose();
      const material = node.material as THREE.Material | THREE.Material[] | undefined;
      const materials = Array.isArray(material) ? material : [material];
      for (const m of materials) {
        if (!m) continue;
        // material.dispose() does NOT dispose its map (the CanvasTexture trap).
        const map = (m as unknown as { map?: THREE.Texture | null }).map;
        map?.dispose();
        m.dispose();
      }
    });
  }

  /** Replaces the current preview object; the caller owns `previewScene`. */
  private rebuildPreviewObject(): void {
    const scene = this.previewScene;
    const oldObject = this.previewObject;
    const renderData = this.previewRenderData;
    if (!scene || !oldObject || !renderData) return;
    scene.remove(oldObject);
    this.disposePreviewObject(oldObject);
    // Same shape as `startPreview`: the rebuilt object replaces the placeholder.
    const fresh = buildRenderDataPreview({
      meshType: String(renderData.meshType ?? 'box'),
      color: Number(renderData.color ?? 0x888888),
      geometry: (renderData.geometry ?? {}) as Record<string, unknown>,
    });
    if (!fresh) return;
    fresh.rotation.set(-0.18, 0.4, 0);
    scene.add(fresh);
    this.previewObject = fresh;
  }

  private stopPreviewSpin(): void {
    if (this.previewSpinHandle === null) return;
    cancelAnimationFrame(this.previewSpinHandle);
    this.previewSpinHandle = null;
  }

  private drawPreviewFallback(canvas: HTMLCanvasElement, label: string): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.font = '12px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`no preview: ${label}`, canvas.width / 2, canvas.height / 2);
  }

  /**
   * Measure the selected entity from its live collider or render geometry and
   * report the world-space size. Falls back to the render geometry when the
   * entity has no collider, and to the transform scale for prefabs whose mesh
   * size is not expressed in the render component.
   */
  private updateBoundsLabel(entityId: string): void {
    const label = this.previewBoundsLabel;
    if (!label) return;

    const size = this.measureEntitySize(entityId);
    if (!size) {
      if (this.previewBoundsText !== '—') {
        label.textContent = 'Dimensions: —';
        this.previewBoundsText = '—';
      }
      return;
    }

    const format = (value: number): string => value.toFixed(2);
    const w = `W ${format(size.x)}`;
    const h = `H ${format(size.y)}`;
    const d = `D ${format(size.z)}`;

    // Recreated only when the numbers actually changed.
    //
    // This is called from `syncLiveTransformFields`, which runs once per frame
    // from the panel's rAF loop. It used to clear the label and build three
    // fresh `<span>` chips every time — 180 element allocations a second, for
    // a readout that changes only while the gizmo is moving or a value is
    // typed. The text compare is the whole fix: when nothing moved, nothing is
    // touched, and the loop costs three string builds.
    if (this.previewBoundsText === `${w}|${h}|${d}`) return;
    this.previewBoundsText = `${w}|${h}|${d}`;

    label.textContent = '';
    const add = (text: string, title: string): void => {
      const chip = document.createElement('span');
      chip.textContent = text;
      chip.title = title;
      chip.style.cssText = 'padding:2px 5px;border:1px solid var(--suite-border);background:var(--suite-bg-0);color:var(--suite-fg-1);';
      label.appendChild(chip);
    };
    add(w, 'Width (world X)');
    add(h, 'Height (world Y)');
    add(d, 'Depth (world Z)');
  }

  /** World-space size of an entity, or null when it cannot be determined. */
  private measureEntitySize(entityId: string): { x: number; y: number; z: number } | null {
    const entity = Engine.getEntityManager()?.getEntity(entityId);
    if (!entity) return null;

    const collider = entity.getComponent('collider')?.data as Record<string, any> | undefined;
    if (collider) {
      const halfExtents = collider.halfExtents ?? collider.size;
      const scale = entity.getScale?.() ?? { x: 1, y: 1, z: 1 };
      const readAxis = (value: unknown, axis: 'x' | 'y' | 'z'): number => {
        const raw = Array.isArray(value) ? Number(value['xyz'.indexOf(axis)]) : Number((value as any)?.[axis]);
        return Number.isFinite(raw) && raw !== 0 ? Math.abs(raw) : 1;
      };
      return {
        x: readAxis(halfExtents, 'x') * 2 * Math.abs(Number(scale.x) || 1),
        y: readAxis(halfExtents, 'y') * 2 * Math.abs(Number(scale.y) || 1),
        z: readAxis(halfExtents, 'z') * 2 * Math.abs(Number(scale.z) || 1),
      };
    }

    const renderData = (entity.getComponent('render')?.data ?? entity.getComponent('renderMesh')?.data) as Record<string, any> | undefined;
    const geometry = renderData?.geometry as Record<string, any> | undefined;
    if (renderData && geometry) {
      const scale = entity.getScale?.() ?? { x: 1, y: 1, z: 1 };
      const sx = Math.abs(Number(scale.x) || 1);
      const sy = Math.abs(Number(scale.y) || 1);
      const sz = Math.abs(Number(scale.z) || 1);
      const raw = {
        x: Number(geometry.width ?? NaN),
        y: Number(geometry.height ?? NaN),
        z: Number(geometry.depth ?? NaN),
      };
      if (Number.isFinite(raw.x) && Number.isFinite(raw.y) && Number.isFinite(raw.z)) {
        return { x: raw.x * sx, y: raw.y * sy, z: raw.z * sz };
      }
      const radius = Number(geometry.radius ?? NaN);
      if (Number.isFinite(radius)) {
        const diameter = radius * 2;
        return { x: diameter * sx, y: diameter * sy, z: diameter * sz };
      }
    }
    return null;
  }

  private ensurePreviewRenderer(width: number, height: number): boolean {
    if (typeof document === 'undefined') return false;
    if (!this.previewRenderer || !this.previewRendererCanvas) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.style.display = 'none';
      try {
        this.previewRenderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
        this.previewRenderer.setClearColor(0x000000, 0);
        this.previewRenderer.setPixelRatio(1);
      } catch (error) {
        // A preview is a nicety: never let a missing WebGL context break the
        // inspector.
        console.warn('[InspectorPanel] Preview renderer unavailable', error);
        this.previewRenderer = null;
        this.previewRendererCanvas = null;
        return false;
      }
      this.previewRendererCanvas = canvas;
    } else {
      if (this.previewRendererCanvas.width !== width || this.previewRendererCanvas.height !== height) {
        this.previewRendererCanvas.width = width;
        this.previewRendererCanvas.height = height;
      }
      this.previewRenderer.setSize(width, height, false);
    }
    return this.previewRenderer !== null;
  }

  private disposePreview(): void {
    this.stopPreviewSpin();
    // Dispose the preview object's GPU resources BEFORE dropping the scene —
    // scene.clear() alone leaks every geometry/material/texture (the
    // CanvasTexture 404 placeholder included).
    this.disposePreviewObject(this.previewObject);
    this.previewScene?.clear();
    this.previewScene = null;
    this.previewObject = null;
    this.previewCamera = null;
    this.previewCanvas = null;
    this.previewBoundsLabel = null;
    this.previewEntityId = null;
    this.previewRenderData = null;
    this.pendingPreviewRefreshes.clear();
  }

  private renderMaterialSection(entityId: string, data: InspectorRenderData): HTMLElement {
    const section = this.createSection('Material');

    // Composite prefabs: colour lives PER PART, and each part is editable here.
    // The top-level swatch is only the library chip; it must not stamp over the
    // parts (that was the composite-colour collapse). Offering per-part controls
    // is what makes changing a composite prefab's colour actually work.
    if (data?.meshType === 'composite' || Array.isArray(data?.compositeParts)) {
      this.renderCompositePartSection(section, entityId, data);
      return section;
    }

    // An authored `.glb` owns its materials: the pack's props carry 1–6 authored
    // materials each, so a single top-level swatch would repaint them all to one
    // colour. Roughness, metalness, wireframe and emissive still apply as
    // inspector-level overlays on top of the artwork.
    const authoredKey = data?.geometry?.assetKey ?? data?.authoredAssetKey;
    if (isAuthoredModelBody(authoredKey)) {
      const info = document.createElement('div');
      info.textContent = `Authored model (${authoredKey}) — colours and maps come from the .glb. Roughness, metalness, emissive and wireframe still apply.`;
      info.style.cssText = 'font-size:10px;color:var(--suite-fg-2);margin-bottom:5px;line-height:1.35;';
      section.appendChild(info);
    } else {
      this.appendColorInput(section, 'Color', Number(data?.color ?? 0xffffff), (value) => {
        this.emitComponentUpdate(entityId, 'render', ['color'], value);
      });
      this.appendEmissiveControls(section, entityId, data);
      this.appendSurfaceTextureControls(section, entityId, data);
      // Surface finish: the texture-mode select is the per-object counterpart to
      // the Texture Paint tool, which brushes the flag onto whatever is under the
      // cursor. Picking it here re-projects the object so the user can see which
      // surfaces are actually paintable before switching tools.
      this.appendSelectInput(section, 'Surface Finish', String(data?.textureMode ?? 'none'), [
        { value: 'none', label: 'Default' },
        { value: 'prototypeGrid', label: 'Prototype Grid' },
        { value: 'painter', label: 'Painted' },
      ], (value) => {
        this.emitComponentUpdate(entityId, 'render', ['textureMode'], value === 'none' ? undefined : value);
      });
    }
    this.appendSliderInput(section, 'Roughness', Number(data?.roughness ?? 0.8), 0, 1, 0.01, (value) => {
      this.emitComponentUpdate(entityId, 'render', ['roughness'], value);
    });
    this.appendSliderInput(section, 'Metalness', Number(data?.metalness ?? 0), 0, 1, 0.01, (value) => {
      this.emitComponentUpdate(entityId, 'render', ['metalness'], value);
    });
    this.appendCheckbox(section, 'Wireframe', data?.wireframe === true, (checked) => {
      this.emitComponentUpdate(entityId, 'render', ['wireframe'], checked);
    });

    // ── Material presets ─────────────────────────────────────────
    // One-click palettes for bodies without an authored material set. Clicking
    // a chip writes colour + surface texture + roughness + metalness in a
    // single event, so a crate becomes "metal" or "wood" without four separate
    // edits.
    if (!isAuthoredModelBody(authoredKey)) {
      const presetHint = document.createElement('div');
      presetHint.textContent = 'Quick presets';
      presetHint.style.cssText = 'font-size:10px;color:var(--suite-fg-2);margin-top:8px;margin-bottom:4px;';
      section.appendChild(presetHint);

      const presetRow = document.createElement('div');
      presetRow.style.cssText = 'display:flex;gap:4px;flex-wrap:wrap;margin-bottom:8px;';

      const presets: Array<{ label: string; color: string; surface: string | undefined; roughness: number; metalness: number }> = [
        { label: 'Default', color: '#ffffff', surface: 'none', roughness: 0.8, metalness: 0 },
        { label: 'Metal', color: '#a0a8b0', surface: 'metal', roughness: 0.35, metalness: 0.85 },
        { label: 'Wood', color: '#8a6a45', surface: 'wood', roughness: 0.85, metalness: 0 },
        { label: 'Stone', color: '#7d7a72', surface: 'stone', roughness: 0.9, metalness: 0.05 },
        { label: 'Brick', color: '#8a4a38', surface: 'brick', roughness: 0.95, metalness: 0 },
        { label: 'Plaster', color: '#b9b3a4', surface: 'plaster', roughness: 0.9, metalness: 0 },
        { label: 'Glow', color: '#ffaa00', surface: undefined, roughness: 0.5, metalness: 0 },
      ];

      presets.forEach((preset) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.textContent = preset.label;
        chip.style.cssText =
          'padding:3px 8px;font-size:10px;border:1px solid var(--suite-border);background:var(--suite-bg-0);color:var(--suite-fg-0);border-radius:3px;cursor:pointer;';
        chip.addEventListener('click', () => {
          // Batch every preset field into ONE atomic component update so the
          // entity's render data never lands in a half-applied state. An empty
          // path replaces component.data wholesale in applyComponentValue,
          // then applyEntityMaterialSettings re-syncs the mesh from the merged
          // record in one pass.
          const merged: Record<string, unknown> = { ...(data as Record<string, unknown>) };
          merged.color = parseInt(preset.color, 16);
          merged.surfaceTexture = preset.surface === 'none' ? undefined : preset.surface ?? merged.surfaceTexture;
          merged.roughness = preset.roughness;
          merged.metalness = preset.metalness;
          this.emitComponentUpdate(entityId, 'render', [], merged);
        });
        presetRow.appendChild(chip);
      });
      section.appendChild(presetRow);
    }

    // ── Material variant library ─────────────────────────────────────
    // Named, persistent material presets. Users can save their own
    // combinations (e.g. "Rusted Iron", "Glowing Crystal") and reuse them
    // across entities and sessions. Built-ins (Default, Metal, Wood …) are
    // read-only; user variants can be overwritten or deleted.
    const variantHint = document.createElement('div');
    variantHint.textContent = 'Material variants';
    variantHint.style.cssText = 'font-size:10px;color:var(--suite-fg-2);margin-top:10px;margin-bottom:4px;';
    section.appendChild(variantHint);

    const variantRow = document.createElement('div');
    variantRow.style.cssText = 'display:flex;gap:4px;align-items:center;flex-wrap:wrap;margin-bottom:8px;';

    const variantSelect = document.createElement('select');
    variantSelect.style.cssText = 'flex:1;min-width:140px;height:28px;background:var(--suite-bg-0);border:1px solid var(--suite-border);color:var(--suite-fg-0);padding:0 8px;';
    const defaultOption = document.createElement('option');
    defaultOption.value = '';
    defaultOption.textContent = '— select variant —';
    variantSelect.appendChild(defaultOption);
    for (const variant of materialVariantLibrary.list()) {
      const option = document.createElement('option');
      option.value = variant.name;
      option.textContent = variant.label ?? variant.name;
      if (variant.name === 'default' || variant.name === 'metal' || variant.name === 'wood' || variant.name === 'stone' || variant.name === 'brick' || variant.name === 'plaster' || variant.name === 'glow') {
        option.textContent += ' (built-in)';
      }
      variantSelect.appendChild(option);
    }
    variantSelect.value = '';
    variantRow.appendChild(variantSelect);

    const applyVariantBtn = document.createElement('button');
    applyVariantBtn.type = 'button';
    applyVariantBtn.textContent = 'Apply';
    applyVariantBtn.style.cssText =
      'padding:2px 8px;font-size:10px;border:1px solid var(--suite-border);background:var(--suite-bg-0);color:var(--suite-fg-0);border-radius:3px;cursor:pointer;';
    applyVariantBtn.disabled = true;
    applyVariantBtn.addEventListener('click', () => {
      const name = variantSelect.value;
      if (!name) return;
      const merged = materialVariantLibrary.applyToData(
        name,
        data as Record<string, unknown>,
      );
      this.emitComponentUpdate(entityId, 'render', [], merged);
      variantSelect.value = '';
    });
    variantRow.appendChild(applyVariantBtn);

    variantSelect.addEventListener('change', () => {
      applyVariantBtn.disabled = variantSelect.value === '';
    });

    const saveVariantBtn = document.createElement('button');
    saveVariantBtn.type = 'button';
    saveVariantBtn.textContent = 'Save current as…';
    saveVariantBtn.style.cssText =
      'padding:2px 8px;font-size:10px;border:1px solid var(--suite-border);background:var(--suite-bg-0);color:var(--suite-fg-0);border-radius:3px;cursor:pointer;';
    saveVariantBtn.addEventListener('click', () => {
      const name = window.prompt('Variant name:', '');
      if (!name || !name.trim()) return;
      try {
        materialVariantLibrary.save({
          name: name.trim(),
          label: name.trim(),
          color: data?.color !== undefined ? Number(data.color) : undefined,
          surfaceTexture: data?.surfaceTexture ?? undefined,
          surfaceTextureSize: data?.surfaceTextureSize ?? undefined,
          surfaceRepeat: data?.surfaceRepeat ?? undefined,
          roughness: data?.roughness !== undefined ? Number(data.roughness) : undefined,
          metalness: data?.metalness !== undefined ? Number(data.metalness) : undefined,
          emissive: data?.emissive !== undefined ? Number(data.emissive) : undefined,
          emissiveIntensity: data?.emissiveIntensity !== undefined ? Number(data.emissiveIntensity) : undefined,
          wireframe: data?.wireframe !== undefined ? Boolean(data.wireframe) : undefined,
        });
        // Rebuild the variant list.
        while (variantSelect.options.length > 1) variantSelect.remove(1);
        for (const variant of materialVariantLibrary.list()) {
          const option = document.createElement('option');
          option.value = variant.name;
          option.textContent = variant.label ?? variant.name;
          variantSelect.appendChild(option);
        }
      } catch (error) {
        window.alert(`Failed to save variant: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
    variantRow.appendChild(saveVariantBtn);

    section.appendChild(variantRow);

    // ── Glow toggle ──────────────────────────────────────────────
    // Emissive-driven glow for bodies that should read as self-lit (neon signs,
    // portal rims, energy cores). Written as emissive + emissiveIntensity so the
    // same inspector surface drives both flat colour and glow.
    const glowRow = document.createElement('div');
    glowRow.style.cssText = 'display:flex;align-items:center;gap:8px;margin-top:6px;';
    const glowCheckbox = document.createElement('input');
    glowCheckbox.type = 'checkbox';
    glowCheckbox.checked = Number(data?.emissiveIntensity ?? 0) > 0;
    glowCheckbox.style.cssText = 'accent-color:var(--suite-accent);';
    const glowLabel = document.createElement('span');
    glowLabel.textContent = 'Glow (self-lit)';
    glowLabel.style.cssText = 'font-size:11px;color:var(--suite-fg-0);cursor:pointer;';
    glowLabel.style.userSelect = 'none';
    glowCheckbox.addEventListener('change', () => {
      if (glowCheckbox.checked) {
        this.emitComponentUpdate(entityId, 'render', ['emissive'], data?.emissive ?? 0xffaa00);
        this.emitComponentUpdate(entityId, 'render', ['emissiveIntensity'], 2);
      } else {
        this.emitComponentUpdate(entityId, 'render', ['emissiveIntensity'], 0);
      }
    });
    glowRow.append(glowCheckbox, glowLabel);
    section.appendChild(glowRow);

    return section;
  }

  /**
   * Per-part colour editor for a composite prefab. Each part gets its own
   * colour chip plus surface texture, roughness and metalness, because a
   * composite's appearance is the sum of its parts and there is no single
   * colour that represents it.
   */
  private renderCompositePartSection(section: HTMLElement, entityId: string, data: InspectorRenderData): void {
    const parts = Array.isArray(data?.compositeParts) ? data.compositeParts : [];
    const hint = document.createElement('div');
    hint.textContent = `${parts.length} part(s) — edit each part's colour below. The prefab's top-level swatch is only the library chip.`;
    hint.style.cssText = 'font-size:10px;color:var(--suite-fg-2);margin-bottom:8px;line-height:1.35;';
    section.appendChild(hint);

    parts.forEach((part, index) => {
      const p = part as Record<string, unknown>;
      const name = typeof p.name === 'string' && p.name.trim().length > 0 ? String(p.name) : `Part ${index + 1}`;

      const block = document.createElement('div');
      block.style.cssText =
        'display:flex;flex-direction:column;gap:5px;padding:7px 9px;border:1px solid var(--suite-border-soft);border-radius:4px;background:var(--suite-bg-0);margin-bottom:7px;';

      const title = document.createElement('div');
      title.textContent = name;
      title.style.cssText = 'font-size:11px;font-weight:600;color:var(--suite-fg-0);';
      block.appendChild(title);

      // Colour.
      const colorRow = document.createElement('div');
      colorRow.style.cssText = 'display:flex;align-items:center;gap:6px;margin-bottom:3px;';
      const colorLabel = document.createElement('span');
      colorLabel.textContent = 'Color';
      colorLabel.style.cssText = 'font-size:11px;color:var(--suite-fg-2);width:110px;';
      const colorInput = document.createElement('input');
      colorInput.type = 'color';
      colorInput.value = this.formatPartColor(p.color);
      colorInput.style.cssText = 'width:70px;height:28px;border:1px solid var(--suite-border);padding:0;cursor:pointer;';
      colorInput.addEventListener('change', () => {
        const next = this.parsePartColor(colorInput.value);
        if (next !== null) {
          this.emitComponentUpdate(entityId, 'render', ['compositeParts', index, 'color'], next);
        }
      });
      colorRow.append(colorLabel, colorInput);
      block.appendChild(colorRow);

      // Surface texture (generated pattern, shared with primitive bodies).
      const textureRow = document.createElement('div');
      textureRow.style.cssText = 'display:flex;align-items:center;gap:6px;margin-bottom:3px;';
      const textureLabel = document.createElement('span');
      textureLabel.textContent = 'Surface';
      textureLabel.style.cssText = 'font-size:11px;color:var(--suite-fg-2);width:110px;';
      const textureSelect = document.createElement('select');
      textureSelect.style.cssText = 'flex:1;height:28px;background:var(--suite-bg-0);border:1px solid var(--suite-border);color:var(--suite-fg-0);padding:0 8px;';
      const noneOption = document.createElement('option');
      noneOption.value = 'none';
      noneOption.textContent = 'Default';
      textureSelect.appendChild(noneOption);
      for (const family of SURFACE_TEXTURE_FAMILIES) {
        const option = document.createElement('option');
        option.value = family;
        option.textContent = family;
        textureSelect.appendChild(option);
      }
      textureSelect.value = (p.surfaceTexture ?? 'none') as string;
      textureSelect.addEventListener('change', () => {
        this.emitComponentUpdate(
          entityId,
          'render',
          ['compositeParts', index, 'surfaceTexture'],
          textureSelect.value === 'none' ? undefined : textureSelect.value,
        );
      });
      textureRow.append(textureLabel, textureSelect);
      block.appendChild(textureRow);

      // Roughness slider (inline: block is a plain div, not a section with _body).
      const roughRow = document.createElement('div');
      roughRow.style.cssText = 'display:flex;align-items:center;gap:6px;margin-bottom:4px;';
      const roughLabel = document.createElement('span');
      roughLabel.textContent = 'Roughness';
      roughLabel.style.cssText = 'font-size:10px;color:var(--suite-fg-2);width:110px;';
      const roughInput = document.createElement('input');
      roughInput.type = 'range';
      roughInput.min = '0';
      roughInput.max = '1';
      roughInput.step = '0.01';
      roughInput.value = String(Number(p.roughness ?? 0.82));
      roughInput.style.cssText = 'width:100%;accent-color:var(--suite-accent);';
      const roughValue = document.createElement('span');
      roughValue.textContent = Number(p.roughness ?? 0.82).toFixed(2);
      roughValue.style.cssText = 'font-size:10px;color:var(--suite-fg-1);text-align:right;';
      const roughCommit = (): void => {
        const next = Math.min(1, Math.max(0, Number.parseFloat(roughInput.value)));
        if (!Number.isFinite(next)) return;
        roughValue.textContent = next.toFixed(2);
        this.emitComponentUpdate(entityId, 'render', ['compositeParts', index, 'roughness'], next);
      };
      roughInput.addEventListener('input', roughCommit);
      roughRow.append(roughLabel, roughInput, roughValue);
      block.appendChild(roughRow);

      // Metalness slider.
      const metalRow = document.createElement('div');
      metalRow.style.cssText = 'display:flex;align-items:center;gap:6px;margin-bottom:4px;';
      const metalLabel = document.createElement('span');
      metalLabel.textContent = 'Metalness';
      metalLabel.style.cssText = 'font-size:10px;color:var(--suite-fg-2);width:110px;';
      const metalInput = document.createElement('input');
      metalInput.type = 'range';
      metalInput.min = '0';
      metalInput.max = '1';
      metalInput.step = '0.01';
      metalInput.value = String(Number(p.metalness ?? 0.04));
      metalInput.style.cssText = 'width:100%;accent-color:var(--suite-accent);';
      const metalValue = document.createElement('span');
      metalValue.textContent = Number(p.metalness ?? 0.04).toFixed(2);
      metalValue.style.cssText = 'font-size:10px;color:var(--suite-fg-1);text-align:right;';
      const metalCommit = (): void => {
        const next = Math.min(1, Math.max(0, Number.parseFloat(metalInput.value)));
        if (!Number.isFinite(next)) return;
        metalValue.textContent = next.toFixed(2);
        this.emitComponentUpdate(entityId, 'render', ['compositeParts', index, 'metalness'], next);
      };
      metalInput.addEventListener('input', metalCommit);
      metalRow.append(metalLabel, metalInput, metalValue);
      block.appendChild(metalRow);

      section.appendChild(block);
    });
  }

  private appendEmissiveControls(
    section: HTMLElement,
    entityId: string,
    data: InspectorRenderData,
  ): void {
    this.appendColorInput(section, 'Emissive', Number(data?.emissive ?? 0), (value) => {
      this.emitComponentUpdate(entityId, 'render', ['emissive'], value);
    });
    this.appendSliderInput(section, 'Emissive Intensity', Number(data?.emissiveIntensity ?? 0), 0, 8, 0.1, (value) => {
      this.emitComponentUpdate(entityId, 'render', ['emissiveIntensity'], value);
    });
  }

  private appendSurfaceTextureControls(
    section: HTMLElement,
    entityId: string,
    data: InspectorRenderData,
  ): void {
    this.appendSelectInput(section, 'Surface Texture', String(data?.surfaceTexture ?? 'none'), [
      { value: 'none', label: 'Default (flat colour)' },
      ...SURFACE_TEXTURE_FAMILIES.map((family) => ({ value: family, label: family })),
    ], (value) => {
      this.emitComponentUpdate(entityId, 'render', ['surfaceTexture'], value === 'none' ? undefined : value);
    });
    this.appendNumberInput(section, 'Texture Tiles', Number(data?.surfaceRepeat?.x ?? 1), (value) => {
      this.emitComponentUpdate(entityId, 'render', ['surfaceRepeat'], { x: value, y: value });
    }, { step: 1, min: 1, max: 64 });
    this.appendSelectInput(section, 'Texture Size', String(data?.surfaceTextureSize ?? 256), [
      { value: '128', label: '128 px' },
      { value: '256', label: '256 px' },
      { value: '512', label: '512 px' },
    ], (value) => {
      this.emitComponentUpdate(entityId, 'render', ['surfaceTextureSize'], Number(value));
    });
  }

  private formatPartColor(value: unknown): string {
    if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) return value;
    if (typeof value === 'number') {
      return `#${Math.max(0, value).toString(16).padStart(6, '0').slice(-6)}`;
    }
    return '#ffffff';
  }

  private parsePartColor(value: string): string | null {
    if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value)) return null;
    return value;
  }

  /**
   * The `.glb` key behind this entity's body, or null when it is generated.
   *
   * Prefab-backed entities report their mesh as `renderMesh`, plain ones as
   * `render`; composite prefabs have neither key and correctly answer null.
   * Resolving through the cache (`isAuthoredModelBody`) rather than checking
   * that a key is present matters: a declared-but-unbuilt key renders a
   * procedural stand-in whose materials ARE ours to tint.
   */
  private authoredAssetKeyOf(payload: EditorEntitySelectionPayload): string | null {
    const components = payload.components ?? [];
    const renderData = (components.find((component: { name: string }) => component.name === 'render')?.data
      ?? components.find((component: { name: string }) => component.name === 'renderMesh')?.data) as InspectorRenderData | undefined;
    const key = renderData?.geometry?.assetKey ?? renderData?.authoredAssetKey;
    return isAuthoredModelBody(key) ? String(key) : null;
  }

  /**
   * Shape and variation of one placed prop: girth, height, yaw — plus a
   * deterministic re-roll.
   *
   * NO COLOUR CONTROL, deliberately. An authored `.glb` shares one material set
   * per model key across every instance of that key, so a tint applied here
   * would repaint every other copy of the same prop in the scene, and the
   * prefab's own swatch must not overwrite the artist's palette either. Until
   * per-instance material cloning exists, a colour slider would be a control
   * that silently edits things the user is not looking at.
   */
  private renderVariationSection(payload: EditorEntitySelectionPayload): HTMLElement {
    const section = this.createSection('Shape & Variations');
    const entityId = String(payload.entityId);
    const transform = payload.transform ?? {};
    const rotation = transform.rotation ?? { x: 0, y: 0, z: 0 };
    const startScale = {
      x: Number(transform.scale?.x ?? 1),
      y: Number(transform.scale?.y ?? 1),
      z: Number(transform.scale?.z ?? 1),
    };

    // MUTABLE on purpose. The slider callbacks are built once and live for the
    // life of this section; capturing the starting variation in a `const` would
    // make the second slider write the FIRST slider's old value back (the
    // inspector emits `source: 'editor_inspector'`, which does not re-render the
    // panel, so the closure is never rebuilt). That reads as "the sliders fight
    // each other" and is a one-line stale-closure bug.
    let current: PropVariation = variationFromTransform(startScale, Number(rotation.y ?? 0));

    const commit = (patch: Partial<PropVariation>): void => {
      current = { ...current, ...patch };
      this.emitComponentUpdate(entityId, 'transform', ['scale'], variationToScale(current));
      this.emitComponentUpdate(entityId, 'transform', ['rotation'], {
        x: Number(rotation.x ?? 0),
        y: variationToYawRadians(current),
        z: Number(rotation.z ?? 0),
      });
    };

    this.appendSliderInput(section, 'Girth (X/Z)', current.girth, 0.2, 3, 0.01, (value) => {
      commit({ girth: value });
    });
    this.appendSliderInput(section, 'Height (Y)', current.height, 0.2, 3, 0.01, (value) => {
      commit({ height: value });
    });
    this.appendSliderInput(section, 'Yaw', current.yawDeg, 0, 360, 1, (value) => {
      commit({ yawDeg: value });
    });

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:6px;margin-top:4px;';
    actions.appendChild(this.createSmallButton('Randomise', () => {
      // Wall clock as the seed source: this is authoring, not simulation, so
      // each click must give a DIFFERENT prop. The variation itself is still a
      // pure function of the seed, which is what makes it testable.
      commit(randomPropVariation(Date.now() >>> 0));
    }));
    actions.appendChild(this.createSmallButton('Reset', () => {
      commit(NEUTRAL_PROP_VARIATION);
    }));
    section.appendChild(actions);

    const authoredKey = this.authoredAssetKeyOf(payload);
    const hint = document.createElement('div');
    hint.textContent = authoredKey
      ? `Writes this object's transform. "${authoredKey}" owns its own colours — its materials are shared per model key, so a tint here would repaint every copy of it.`
      : "Writes this object's transform, so the scene saves it.";
    hint.style.cssText = 'font-size:10px;color:var(--suite-fg-2);margin-top:2px;line-height:1.35;';
    section.appendChild(hint);

    return section;
  }

  private renderTransformSection(entityId: string, transform: EditorEntityTransformSnapshot): HTMLElement {
    const section = this.createSection('Transform');

    // Position row
    const positionLabel = document.createElement('div');
    positionLabel.textContent = 'Position (m)';
    positionLabel.style.cssText = 'font-size:10px;letter-spacing:0.08em;text-transform:uppercase;color:var(--suite-fg-2);padding-top:4px;';
    section.appendChild(positionLabel);

    const positionRow = document.createElement('div');
    positionRow.style.cssText = 'display:grid;grid-template-columns:repeat(3, 1fr);gap:4px;margin-bottom:8px;';

    for (const axis of ['x', 'y', 'z'] as const) {
      const currentValue = Number(transform.position?.[axis] ?? 0);
      const field = 'position' as const;
      const inputOptions = {
        entityId,
        field,
        axis,
        value: currentValue.toFixed(FIELD_DECIMALS.position),
        step: '0.1',
        window: '25',
        onChange: (value: number) => this.applyTransformInput(entityId, field, axis, value),
      };
      const { container: inputContainer, input, slider } = this.createTransformNumberInput(inputOptions);
      this.transformInputs.set(this.transformInputKey(entityId, 'position', axis), input);
      this.transformSliders.set(this.transformInputKey(entityId, 'position', axis), slider);
      inputContainer.prepend(this.createScrubLabel(axis, inputOptions.value, inputOptions.step, (value) => {
        // Precision follows the FIELD (position/scale in metres, rotation in
        // whole degrees), not the axis — comparing an axis against a field name
        // never matched, so the scrub label always fell back to 0 decimals and
        // truncated every scrubbed position to an integer.
        input.value = value.toFixed(FIELD_DECIMALS[field] ?? 2);
        this.applyTransformInput(entityId, field, axis, value);
      }));
      positionRow.appendChild(inputContainer);
    }
    section.appendChild(positionRow);

    // Rotation row
    const rotationLabel = document.createElement('div');
    rotationLabel.textContent = 'Rotation (degrees)';
    rotationLabel.style.cssText = 'font-size:10px;letter-spacing:0.08em;text-transform:uppercase;color:var(--suite-fg-2);padding-top:4px;';
    section.appendChild(rotationLabel);

    const rotationRow = document.createElement('div');
    rotationRow.style.cssText = 'display:grid;grid-template-columns:repeat(3, 1fr);gap:4px;margin-bottom:8px;';

    for (const [axis, labelText] of [['x', 'Pitch'], ['y', 'Yaw'], ['z', 'Roll']] as const) {
      const degrees = this.radiansToDisplayDegrees(Number(transform.rotation?.[axis] ?? 0));
      const field = 'rotation' as const;
      const inputOptions = {
        entityId,
        field,
        axis,
        value: degrees.toFixed(FIELD_DECIMALS.rotation),
        step: '1',
        min: '-360',
        max: '360',
        onChange: (value: number) => this.applyTransformInput(entityId, field, axis, value),
      };
      const { container: inputContainer, input, slider } = this.createTransformNumberInput(inputOptions);
      this.transformInputs.set(this.transformInputKey(entityId, 'rotation', axis), input);
      this.transformSliders.set(this.transformInputKey(entityId, 'rotation', axis), slider);
      inputContainer.prepend(this.createScrubLabel(labelText, inputOptions.value, inputOptions.step, (value) => {
        input.value = value.toFixed(FIELD_DECIMALS.rotation);
        this.applyTransformInput(entityId, field, axis, value);
      }));
      rotationRow.appendChild(inputContainer);
    }
    section.appendChild(rotationRow);

    // Scale row
    const scaleHeader = document.createElement('div');
    scaleHeader.style.cssText = 'display:flex;align-items:center;gap:6px;';
    const scaleLabel = document.createElement('div');
    scaleLabel.textContent = 'Scale';
    scaleLabel.style.cssText = 'flex:1;font-size:10px;letter-spacing:0.08em;text-transform:uppercase;color:var(--suite-fg-2);padding-top:4px;';
    const uniformButton = document.createElement('button');
    uniformButton.type = 'button';
    uniformButton.title = 'Uniform Scale Lock';
    uniformButton.setAttribute('aria-pressed', String(this.uniformScaleLocked));
    uniformButton.textContent = this.uniformScaleLocked ? '🔒 Uniform' : '🔓 Uniform';
    uniformButton.style.cssText = 'height:22px;border:1px solid var(--suite-border);background:var(--suite-bg-0);color:var(--suite-fg-1);font-size:9px;cursor:pointer;';
    uniformButton.addEventListener('click', () => {
      this.uniformScaleLocked = !this.uniformScaleLocked;
      uniformButton.textContent = this.uniformScaleLocked ? '🔒 Uniform' : '🔓 Uniform';
      uniformButton.setAttribute('aria-pressed', String(this.uniformScaleLocked));
    });
    scaleHeader.append(scaleLabel, uniformButton);
    section.appendChild(scaleHeader);

    const scaleRow = document.createElement('div');
    scaleRow.style.cssText = 'display:grid;grid-template-columns:repeat(3, 1fr);gap:4px;margin-bottom:8px;';

    for (const axis of ['x', 'y', 'z'] as const) {
      const currentValue = Number(transform.scale?.[axis] ?? 1);
      const field = 'scale' as const;
      const inputOptions = {
        entityId,
        field,
        axis,
        value: currentValue.toFixed(FIELD_DECIMALS.scale),
        step: '0.1',
        min: '0.01',
        max: '100',
        onChange: (value: number) => this.applyTransformInput(entityId, field, axis, value),
      };
      const { container: inputContainer, input, slider } = this.createTransformNumberInput(inputOptions);
      this.transformInputs.set(this.transformInputKey(entityId, 'scale', axis), input);
      this.transformSliders.set(this.transformInputKey(entityId, 'scale', axis), slider);
      inputContainer.prepend(this.createScrubLabel(axis.toUpperCase(), inputOptions.value, inputOptions.step, (value) => {
        input.value = value.toFixed(FIELD_DECIMALS.scale);
        this.applyTransformInput(entityId, field, axis, value);
      }));
      scaleRow.appendChild(inputContainer);
    }
    section.appendChild(scaleRow);

    return section;
  }

  private createTransformNumberInput(options: {
    value: string;
    step: string;
    min?: string;
    max?: string;
    /**
     * Half-width of a slider track centred on the current value, in the field's
     * own units. Used by Position, whose range is unbounded.
     *
     * A fixed track cannot serve an unbounded field: the track was ±100 m, the
     * default world is 500 m across, and every prop placed past 100 m pinned the
     * thumb to the end of the slider and kept it there however far the object
     * moved — a control that said "at the edge of the world" about objects in
     * the middle of the map. Widening the track to the world instead is not a
     * fix either: 500 m across a 100 px slider is 5 m per pixel, which is a
     * guess, not a scrub. So the slider is a WINDOW that re-centres when the
     * value walks out of it, and the number field stays the precision tool.
     */
    window?: string;
    onChange: (value: number) => void;
  }): { container: HTMLDivElement; input: HTMLInputElement; slider: HTMLInputElement } {
    const container = document.createElement('div');
    container.className = 'studio-numfield';
    container.style.cssText = 'display:inline-flex;align-items:center;gap:6px;height:22px;padding:0 8px;position:relative;';

    // ── Drag slider (replaces the ▲/▼ arrow buttons) ──
    // A horizontal range input lets the user scrub the value quickly; the
    // number field below keeps exact input. The two stay in sync.
    const slider = document.createElement('input');
    slider.type = 'range';
    const windowSize = options.window !== undefined ? Number(options.window) : Number.NaN;
    if (Number.isFinite(windowSize) && windowSize > 0) {
      const centre = Number.parseFloat(options.value);
      const origin = Number.isFinite(centre) ? centre : 0;
      slider.min = String(origin - windowSize);
      slider.max = String(origin + windowSize);
      slider.dataset.window = String(windowSize);
    } else {
      slider.min = options.min ?? '-100';
      slider.max = options.max ?? '100';
    }
    slider.step = options.step;
    slider.value = options.value;
    slider.style.cssText = 'flex:1;height:6px;-webkit-appearance:none;background:var(--studio-border);border-radius:3px;outline:none;margin:0 4px;';
    slider.style.cssText += '::-webkit-slider-thumb { -webkit-appearance:none; width:14px;height:14px;background:var(--studio-accent);border-radius:50%;cursor:pointer; }';
    slider.style.cssText += '::-moz-range-thumb { width:14px;height:14px;background:var(--studio-accent);border-radius:50%;cursor:pointer; border:none; }';

    const input = document.createElement('input');
    input.type = 'number';
    input.value = options.value;
    input.step = options.step;
    if (options.min !== undefined) input.min = options.min;
    if (options.max !== undefined) input.max = options.max;
    input.style.cssText = 'width:56px;height:100%;background:transparent;border:none;color:var(--studio-text);font-family:"JetBrains Mono","Fira Code",monospace;font-size:11px;font-variant-numeric:tabular-nums;text-align:right;padding:0 4px;outline:none;';
    input.dataset.uiInteractive = 'true';

    const clamp = (value: number): number => {
      const min = options.min !== undefined ? Number(options.min) : -Infinity;
      const max = options.max !== undefined ? Number(options.max) : Infinity;
      return Math.min(Math.max(value, min), max);
    };

    const commitValue = (value: number): void => {
      const clamped = clamp(value);
      if (!Number.isFinite(clamped)) return;
      input.value = String(clamped);
      slider.value = String(clamped);
      options.onChange(clamped);
    };

    input.addEventListener('input', () => {
      const value = Number.parseFloat(input.value);
      if (!Number.isFinite(value)) return;
      slider.value = String(value);
      options.onChange(value);
    });
      input.addEventListener('change', () => commitValue(Number.parseFloat(input.value)));
      input.addEventListener('blur', () => commitValue(Number.parseFloat(input.value)));

    slider.addEventListener('input', () => {
      const value = Number.parseFloat(slider.value);
      if (!Number.isFinite(value)) return;
      input.value = String(value);
      options.onChange(value);
    });

    container.append(slider, input);
    return { container, input, slider };
  }

  private createScrubLabel(
    text: string,
    initialValue: string,
    step: string,
    onCommit: (value: number) => void,
  ): HTMLSpanElement {
    const label = document.createElement('span');
    label.textContent = text;
    label.title = 'Click and drag horizontally to scrub';
    label.style.cssText = [
      'font-size:9px',
      'font-weight:600',
      'color:var(--studio-text-muted)',
      'cursor:ew-resize',
      'user-select:none',
      'touch-action:none',
      'padding:1px 4px',
      'border-radius:var(--studio-radius)',
      'background:var(--studio-surface-input)',
      'border:1px solid var(--studio-border)',
    ].join(';');

    let startX = 0;
    let startValue = 0;
    let dragging = false;
    const sensitivity = Number(step) <= 0.1 ? 0.01 : 1;

    label.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      dragging = true;
      startX = event.clientX;
      startValue = Number.parseFloat(label.dataset.value ?? initialValue) || 0;
      label.setPointerCapture?.(event.pointerId);
    });
    label.addEventListener('pointermove', (event) => {
      if (!dragging) return;
      const multiplier = event.shiftKey ? 0.1 : 1;
      const next = Math.round((startValue + (event.clientX - startX) * sensitivity * multiplier) / sensitivity) * sensitivity;
      label.dataset.value = String(next);
      onCommit(next);
    });
    const stopScrubbing = (event: PointerEvent): void => {
      if (!dragging) return;
      dragging = false;
      label.releasePointerCapture?.(event.pointerId);
    };
    label.addEventListener('pointerup', stopScrubbing);
    label.addEventListener('pointercancel', stopScrubbing);
    return label;
  }

  private transformInputKey(entityId: string, field: 'position' | 'rotation' | 'scale', axis: 'x' | 'y' | 'z'): string {
    return `${entityId}:${field}:${axis}`;
  }

  private applyTransformInput(
    entityId: string,
    field: 'position' | 'rotation' | 'scale',
    axis: 'x' | 'y' | 'z',
    displayValue: number,
  ): void {
    if (!Number.isFinite(displayValue)) return;
    const value = field === 'rotation' ? this.displayDegreesToRadians(displayValue) : displayValue;
    if (field === 'scale' && this.uniformScaleLocked) {
      const scale = Math.max(0.01, value);
      gameBus.emit('EDITOR_UPDATE_COMPONENT', {
        entityId,
        componentName: 'transform',
        path: ['scale'],
        value: { x: scale, y: scale, z: scale },
        source: 'editor_inspector',
        timestamp: Date.now(),
      });
      Engine.getGizmoSystem()?.refreshSelectedTransform();
      return;
    }

    gameBus.emit('EDITOR_UPDATE_COMPONENT', {
      entityId,
      componentName: 'transform',
      path: [field, axis],
      value,
      source: 'editor_inspector',
      timestamp: Date.now(),
    });
    Engine.getGizmoSystem()?.refreshSelectedTransform();
  }

  private radiansToDisplayDegrees(radians: number): number {
    const degrees = radians * 180 / Math.PI;
    return ((degrees % 360) + 360) % 360;
  }

  private displayDegreesToRadians(degrees: number): number {
    // Normalize, then convert. This used to route the DEGREES value back
    // through `radiansToDisplayDegrees` first, which multiplies by 180/PI as if
    // it were radians: typing 270 produced 270 * 180/PI = 15469.86…, wrapped to
    // 349.86°, and committed 6.106 rad instead of the 3PI/2 the field was
    // showing. Every rotation edit was corrupted — the number field, the ▲/▼
    // buttons and the scrub label all feed this. Normalizing keeps the round
    // trip stable (the field displays 0..360), which is all the old call was
    // ever for.
    const normalized = ((degrees % 360) + 360) % 360;
    // Divide before multiplying. `normalized * Math.PI / 180` rounds the product
    // first, which lands whole-degree values a ULP away from the radian figure
    // the entity actually holds; this form divides exactly for them.
    return (normalized / 180) * Math.PI;
  }

  private syncLiveTransformFields(): void {
    if (this.transformInputs.size === 0) return;
    const selectedId = this.options.selectionStore.getState().nodeId;
    const entity = selectedId ? Engine.getEntityManager()?.getEntity(selectedId) : null;
    if (!entity) return;

    const position = entity.getPosition();
    const rotation = entity.getRotation();
    const scale = entity.getScale();
    const values: Record<string, string> = {
      [this.transformInputKey(entity.id, 'position', 'x')]: position.x.toFixed(2),
      [this.transformInputKey(entity.id, 'position', 'y')]: position.y.toFixed(2),
      [this.transformInputKey(entity.id, 'position', 'z')]: position.z.toFixed(2),
      [this.transformInputKey(entity.id, 'rotation', 'x')]: this.radiansToDisplayDegrees(rotation.x).toFixed(1),
      [this.transformInputKey(entity.id, 'rotation', 'y')]: this.radiansToDisplayDegrees(rotation.y).toFixed(1),
      [this.transformInputKey(entity.id, 'rotation', 'z')]: this.radiansToDisplayDegrees(rotation.z).toFixed(1),
      [this.transformInputKey(entity.id, 'scale', 'x')]: scale.x.toFixed(2),
      [this.transformInputKey(entity.id, 'scale', 'y')]: scale.y.toFixed(2),
      [this.transformInputKey(entity.id, 'scale', 'z')]: scale.z.toFixed(2),
    };
    for (const [key, input] of this.transformInputs) {
      const value = values[key];
      if (value !== undefined && document.activeElement !== input) input.value = value;
    }
    for (const [key, slider] of this.transformSliders) {
      const value = values[key];
      if (value === undefined) continue;
      const numeric = Number.parseFloat(value);
      if (Number.isFinite(numeric)) this.ensureSliderCoversValue(slider, numeric);
      if (document.activeElement !== slider) slider.value = value;
    }
    // Keep the dimensions readout in step with gizmo drags and typed scale
    // values, so W/H/D always describe the object as it currently stands.
    if (this.previewEntityId === entity.id) this.updateBoundsLabel(entity.id);
  }

  /**
   * Re-centre a windowed slider when the value walks out of its track.
   *
   * Only sliders created with a `window` (Position) carry one; the fixed-range
   * ones (rotation ±360°, scale 0.01..100) already span their domain and are
   * left alone. Re-centring happens per frame BEFORE the value is written, and
   * never while the user is dragging that slider (the write is skipped when the
   * element holds focus), so a drag cannot be yanked sideways mid-gesture.
   */
  private ensureSliderCoversValue(slider: HTMLInputElement, value: number): void {
    const windowSize = Number(slider.dataset.window);
    if (!Number.isFinite(windowSize) || windowSize <= 0) return;
    const min = Number(slider.min);
    const max = Number(slider.max);
    if (Number.isFinite(min) && Number.isFinite(max) && value >= min && value <= max) return;
    slider.min = String(value - windowSize);
    slider.max = String(value + windowSize);
  }

  private renderComponentSection(entityId: string, component: EditorComponentSnapshot): HTMLElement {
    const section = this.createSection(component.name);
    const data = component.data as Record<string, unknown>;

    if (component.name === 'gameplay') {
      // Editor-placed enemies: AI type, HP and speed are editable per entity —
      // the variant they draw and the dummy they become on play entry derive
      // from them (`DummyEnemySystem.AI_TYPE_TO_VARIANT`, `seedFromEditorEntities`).
      const aiType = String(data.aiType ?? '');
      const aiTypeNames = DummyEnemySystem.editorAiTypeNames();
      const aiTypeOptions: Array<{ value: string; label: string }> = aiType && !aiTypeNames.includes(aiType)
        ? [{ value: aiType, label: aiType }, ...aiTypeNames.map((name) => ({ value: name, label: name }))]
        : aiTypeNames.map((name) => ({ value: name, label: name }));
      this.appendSelectInput(section, 'AI Type', aiType, aiTypeOptions, (value) => {
        this.emitComponentUpdate(entityId, 'gameplay', ['aiType'], value);
      });
      this.appendNumberInput(section, 'HP', Number(data.hp ?? 0), (value) => {
        this.emitComponentUpdate(entityId, 'gameplay', ['hp'], Math.max(0, Math.round(value)));
      });
      this.appendNumberInput(section, 'Speed', Number(data.speed ?? 0), (value) => {
        this.emitComponentUpdate(entityId, 'gameplay', ['speed'], Math.max(0, value));
      });
      return section;
    }

    if (component.name === 'enemySpawnPoint') {
      this.appendNumberInput(section, 'Max Alive', Number(data.maxAlive ?? 1), (value) => {
        this.emitComponentUpdate(entityId, 'enemySpawnPoint', ['maxAlive'], Math.max(1, Math.floor(value)));
      });
      this.appendNumberInput(section, 'Respawn Delay (s)', Number(data.respawnDelaySec ?? 5), (value) => {
        this.emitComponentUpdate(entityId, 'enemySpawnPoint', ['respawnDelaySec'], Math.max(0.25, value));
      });
      this.appendNumberInput(section, 'Spawn Radius', Number(data.spawnRadius ?? 0), (value) => {
        this.emitComponentUpdate(entityId, 'enemySpawnPoint', ['spawnRadius'], Math.max(0, value));
      });
      this.appendSelectInput(section, 'Enemy Type', String(data.enemyType ?? 'default'), [
        { value: 'default', label: 'Zombie (default)' },
        { value: 'flyingMask', label: 'Flying Mask' },
      ], (value) => {
        this.emitComponentUpdate(entityId, 'enemySpawnPoint', ['enemyType'], value);
      });
      this.appendSelectInput(section, 'Variant', String(data.variantId ?? 'decay-husk'), [
        { value: 'decay-husk', label: 'decay-husk' },
        { value: 'canopy-stalker', label: 'canopy-stalker' },
        { value: 'rot-mask', label: 'rot-mask' },
      ], (value) => {
        this.emitComponentUpdate(entityId, 'enemySpawnPoint', ['variantId'], value);
      });
      this.appendCheckbox(section, 'Hide In Play', data.hideInPlay !== false, (checked) => {
        this.emitComponentUpdate(entityId, 'enemySpawnPoint', ['hideInPlay'], checked);
      });
      return section;
    }

    if (component.name === 'light') {
      const type = String(data.type ?? 'spot');
      this.appendSelectInput(section, 'Light Type', type, [
        { value: 'point', label: 'Point' },
        { value: 'spot', label: 'Spot' },
      ], (value) => {
        this.emitComponentUpdate(entityId, 'light', ['type'], value);
      });
      this.appendColorInput(section, 'Color', Number(data.color ?? 0xffffff), (value) => {
        this.emitComponentUpdate(entityId, 'light', ['color'], value);
      });
      this.appendNumberInput(section, 'Intensity', Number(data.intensity ?? 1), (value) => {
        this.emitComponentUpdate(entityId, 'light', ['intensity'], Math.max(0, value));
      }, { step: 0.05, min: 0 });
      this.appendNumberInput(section, 'Distance', Number(data.distance ?? 0), (value) => {
        this.emitComponentUpdate(entityId, 'light', ['distance'], Math.max(0, value));
      }, { step: 0.5, min: 0 });
      this.appendNumberInput(section, 'Decay', Number(data.decay ?? 2), (value) => {
        this.emitComponentUpdate(entityId, 'light', ['decay'], Math.max(0, value));
      }, { step: 0.1, min: 0 });
      if (type === 'spot') {
        this.appendNumberInput(section, 'Angle', Number(data.angle ?? Math.PI * 0.34), (value) => {
          this.emitComponentUpdate(entityId, 'light', ['angle'], Math.max(0, value));
        }, { step: 0.05, min: 0, max: Math.PI / 2 });
        this.appendNumberInput(section, 'Penumbra', Number(data.penumbra ?? 0.2), (value) => {
          this.emitComponentUpdate(entityId, 'light', ['penumbra'], Math.max(0, Math.min(1, value)));
        }, { step: 0.05, min: 0, max: 1 });
      }
      this.appendCheckbox(section, 'Cast Shadow', data.castShadow !== false, (checked) => {
        this.emitComponentUpdate(entityId, 'light', ['castShadow'], checked);
      });
      return section;
    }

    if (component.name === 'enemySpawner') {
      this.appendNumberInput(section, 'Max Alive', Number(data.maxAlive ?? 6), (value) => {
        this.emitComponentUpdate(entityId, 'enemySpawner', ['maxAlive'], Math.max(1, Math.floor(value)));
      });
      this.appendNumberInput(section, 'Spawn Interval (s)', Number(data.spawnIntervalSec ?? 3), (value) => {
        this.emitComponentUpdate(entityId, 'enemySpawner', ['spawnIntervalSec'], Math.max(0.25, value));
      });
      this.appendNumberInput(section, 'Spawn Radius', Number(data.spawnRadius ?? 8), (value) => {
        this.emitComponentUpdate(entityId, 'enemySpawner', ['spawnRadius'], Math.max(0, value));
      });

      const pool = Array.isArray(data.enemyPool) ? data.enemyPool : [];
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
      this.appendCheckbox(section, 'Hide In Play', data.hideInPlay !== false, (checked) => {
        this.emitComponentUpdate(entityId, 'enemySpawner', ['hideInPlay'], checked);
      });
      return section;
    }

    if (component.name === 'gameplay') {
      this.appendNumberInput(section, 'Health', Number(data.hp ?? 100), (value) => {
        this.emitComponentUpdate(entityId, 'gameplay', ['hp'], Math.max(1, Math.floor(value)));
      });
      this.appendNumberInput(section, 'Speed', Number(data.speed ?? 3), (value) => {
        this.emitComponentUpdate(entityId, 'gameplay', ['speed'], Math.max(0, value));
      });
      this.appendSelectInput(section, 'AI Pattern', String(data.aiType ?? 'generated'), [
        { value: 'bloodspawn', label: 'Bloodspawn' },
        { value: 'shadow_panther', label: 'Shadow Panther' },
        { value: 'mud_golem', label: 'Mud Golem' },
        { value: 'witch_doctor', label: 'Witch Doctor' },
        { value: 'swamp_banshee', label: 'Swamp Banshee' },
        { value: 'venom_spider', label: 'Venom Spider' },
        { value: 'crawler', label: 'Crawler' },
        { value: 'jungle_stalker', label: 'Jungle Stalker' },
        { value: 'leech_swarm', label: 'Leech Swarm' },
        { value: 'tusked_brute', label: 'Tusked Brute' },
        { value: 'spirit_hunter', label: 'Spirit Hunter' },
        { value: 'slug_colossus', label: 'Slug Colossus' },
        { value: 'shadow_serpent', label: 'Shadow Serpent' },
        { value: 'root_scourge', label: 'Root Scourge' },
        { value: 'cursed_hunter', label: 'Cursed Hunter' },
        { value: 'vine_walker', label: 'Vine Walker' },
        { value: 'swamp_hag', label: 'Swamp Hag' },
        { value: 'nightmare_raptor', label: 'Nightmare Raptor' },
        { value: 'chittering_fiend', label: 'Chittering Fiend' },
        { value: 'ghostly_horde', label: 'Ghostly Horde' },
        { value: 'oblivion_warden', label: 'Oblivion Warden' },
        { value: 'toxic_aspirant', label: 'Toxic Aspirant' },
        { value: 'pilgrim_husk', label: 'Pilgrim Husk' },
        { value: 'hollow_stalker', label: 'Hollow Stalker' },
        { value: 'generated', label: 'Generated' },
        { value: 'mount', label: 'Mount' },
      ], (value) => {
        this.emitComponentUpdate(entityId, 'gameplay', ['aiType'], value);
      });
      return section;
    }

    if (component.name === 'navMeshInit') {
      this.appendCheckbox(section, 'Rebuild On Load', data.rebuildOnLoad !== false, (checked) => {
        this.emitComponentUpdate(entityId, 'navMeshInit', ['rebuildOnLoad'], checked);
      });
      this.appendCheckbox(section, 'Run Once', data.once !== false, (checked) => {
        this.emitComponentUpdate(entityId, 'navMeshInit', ['once'], checked);
      });
      this.appendCheckbox(section, 'Hide In Play', data.hideInPlay !== false, (checked) => {
        this.emitComponentUpdate(entityId, 'navMeshInit', ['hideInPlay'], checked);
      });
      return section;
    }

    if (component.name === 'interactable') {
      const interactionType = String(data.interactionType ?? 'door');
      this.appendSelectInput(section, 'Interaction Type', interactionType, [
        { value: 'item', label: 'Item' },
        { value: 'physics', label: 'Physics' },
        { value: 'door', label: 'Door' },
        { value: 'npc', label: 'NPC' },
      ], (value) => {
        this.emitComponentUpdate(entityId, 'interactable', ['interactionType'], value);
      });
      this.appendCheckbox(section, 'Pickupable', data.pickupable === true, (checked) => {
        this.emitComponentUpdate(entityId, 'interactable', ['pickupable'], checked);
      });
      this.appendCheckbox(section, 'Highlightable', data.highlightable !== false, (checked) => {
        this.emitComponentUpdate(entityId, 'interactable', ['highlightable'], checked);
      });
      this.appendTextInput(section, 'Prompt', String(data.prompt ?? ''), (value) => {
        this.emitComponentUpdate(entityId, 'interactable', ['prompt'], value);
      });

      const door = (data.door && typeof data.door === 'object') ? data.door as Record<string, unknown> : {};
      const doorMode = String(door.mode ?? 'swing');
      this.appendSelectInput(section, 'Door Mode', doorMode, [
        { value: 'swing', label: 'Swing' },
        { value: 'double_swing', label: 'Double Swing' },
        { value: 'slide', label: 'Slide' },
      ], (value) => {
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'mode'], value);
      });
      this.appendSelectInput(section, 'Door Axis', String(door.axis ?? 'y'), [
        { value: 'x', label: 'X' },
        { value: 'y', label: 'Y' },
        { value: 'z', label: 'Z' },
      ], (value) => {
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'axis'], value);
      });
      this.appendCheckbox(section, 'Door Open', door.open === true, (checked) => {
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'open'], checked);
        this.emitComponentUpdate(entityId, 'interactable', ['state', 'open'], checked);
      });
      this.appendCheckbox(section, 'Locked', door.locked === true, (checked) => {
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'locked'], checked);
        this.emitComponentUpdate(entityId, 'interactable', ['state', 'locked'], checked);
      });
      this.appendNumberInput(section, 'Open Angle (deg)', Number(((Number(door.openAngle ?? (Math.PI / 2)) * 180) / Math.PI).toFixed(2)), (value) => {
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'openAngle'], (value * Math.PI) / 180);
      }, { step: 1, min: -180, max: 180 });
      this.appendNumberInput(section, 'Right Angle (deg)', Number(((Number(door.openAngleRight ?? -(Math.PI / 2)) * 180) / Math.PI).toFixed(2)), (value) => {
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'openAngleRight'], (value * Math.PI) / 180);
      }, { step: 1, min: -180, max: 180 });
      this.appendNumberInput(section, 'Slide Distance', Number(door.slideDistance ?? 1.5), (value) => {
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'slideDistance'], value);
      }, { step: 0.1 });
      this.appendNumberInput(section, 'Speed', Number(door.speed ?? 6), (value) => {
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'speed'], value);
      }, { step: 0.1, min: 0.1 });
      this.appendNumberInput(section, 'Auto Close (ms)', Number(door.autoCloseMs ?? 0), (value) => {
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'autoCloseMs'], Math.max(0, value));
      }, { step: 100, min: 0 });
      this.appendCheckbox(section, 'Toggle Collision', door.toggleCollision === true, (checked) => {
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'toggleCollision'], checked);
      });
      this.appendTextInput(section, 'Panel Name', String(door.panelName ?? ''), (value) => {
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'panelName'], value || undefined);
      });
      this.appendTextInput(section, 'Panel Parts (csv)', Array.isArray(door.panelParts) ? door.panelParts.join(', ') : '', (value) => {
        const parts = value.split(',').map((v) => v.trim()).filter(Boolean);
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'panelParts'], parts.length ? parts : undefined);
      });
      this.appendTextInput(section, 'Left Panel', String(door.leftPanelName ?? ''), (value) => {
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'leftPanelName'], value || undefined);
      });
      this.appendTextInput(section, 'Left Parts (csv)', Array.isArray(door.leftParts) ? door.leftParts.join(', ') : '', (value) => {
        const parts = value.split(',').map((v) => v.trim()).filter(Boolean);
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'leftParts'], parts.length ? parts : undefined);
      });
      this.appendTextInput(section, 'Right Panel', String(door.rightPanelName ?? ''), (value) => {
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'rightPanelName'], value || undefined);
      });
      this.appendTextInput(section, 'Right Parts (csv)', Array.isArray(door.rightParts) ? door.rightParts.join(', ') : '', (value) => {
        const parts = value.split(',').map((v) => v.trim()).filter(Boolean);
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'rightParts'], parts.length ? parts : undefined);
      });
      const hinge = (door.hinge && typeof door.hinge === 'object') ? door.hinge as Record<string, unknown> : undefined;
      this.appendNumberInput(section, 'Hinge X', Number(hinge?.x ?? 0), (value) => {
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'hinge', 'x'], value);
      }, { step: 0.05 });
      this.appendNumberInput(section, 'Hinge Y', Number(hinge?.y ?? 0), (value) => {
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'hinge', 'y'], value);
      }, { step: 0.05 });
      this.appendNumberInput(section, 'Hinge Z', Number(hinge?.z ?? 0), (value) => {
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'hinge', 'z'], value);
      }, { step: 0.05 });
      const hingeRight = (door.hingeRight && typeof door.hingeRight === 'object') ? door.hingeRight as Record<string, unknown> : undefined;
      this.appendNumberInput(section, 'Hinge R X', Number(hingeRight?.x ?? 0), (value) => {
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'hingeRight', 'x'], value);
      }, { step: 0.05 });
      this.appendNumberInput(section, 'Hinge R Y', Number(hingeRight?.y ?? 0), (value) => {
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'hingeRight', 'y'], value);
      }, { step: 0.05 });
      this.appendNumberInput(section, 'Hinge R Z', Number(hingeRight?.z ?? 0), (value) => {
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'hingeRight', 'z'], value);
      }, { step: 0.05 });
      this.appendTextInput(section, 'Prompt (Closed)', String(door.promptClosed ?? ''), (value) => {
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'promptClosed'], value || undefined);
      });
      this.appendTextInput(section, 'Prompt (Open)', String(door.promptOpen ?? ''), (value) => {
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'promptOpen'], value || undefined);
      });
      this.appendTextInput(section, 'Prompt (Locked)', String(door.lockedPrompt ?? ''), (value) => {
        this.emitComponentUpdate(entityId, 'interactable', ['door', 'lockedPrompt'], value || undefined);
      });
      return section;
    }

    const pre = document.createElement('pre');
    pre.textContent = JSON.stringify(data, null, 2);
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

  private appendSliderInput(
    section: HTMLElement,
    labelText: string,
    initial: number,
    min: number,
    max: number,
    step: number,
    onCommit: (value: number) => void,
  ): void {
    const row = document.createElement('div');
    row.style.cssText = 'display:grid;grid-template-columns:110px 1fr 42px;align-items:center;gap:6px;margin-bottom:5px;';
    const label = document.createElement('span');
    label.textContent = labelText;
    label.style.cssText = 'font-size:11px;color:var(--suite-fg-2);';
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(initial);
    input.style.cssText = 'width:100%;accent-color:var(--suite-accent);';
    const value = document.createElement('span');
    value.textContent = initial.toFixed(2);
    value.style.cssText = 'font-size:10px;color:var(--suite-fg-1);text-align:right;';
    const commit = (): void => {
      const next = Math.min(max, Math.max(min, Number.parseFloat(input.value)));
      if (!Number.isFinite(next)) return;
      value.textContent = next.toFixed(2);
      onCommit(next);
    };
    input.addEventListener('input', commit);
    row.append(label, input, value);
    (section as any)._body.appendChild(row);
  }

  private appendTextInput(
    section: HTMLElement,
    labelText: string,
    initial: string,
    onCommit: (value: string) => void,
  ): void {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:6px;margin-bottom:4px;';
    const label = document.createElement('span');
    label.textContent = labelText;
    label.style.cssText = 'font-size:11px;color:var(--suite-fg-2);width:110px;';
    const input = document.createElement('input');
    input.type = 'text';
    input.value = initial;
    input.style.cssText = 'width:150px;height:24px;background:var(--suite-bg-0);border:1px solid var(--suite-border);color:var(--suite-fg-0);padding:0 8px;box-sizing:border-box;';
    input.dataset.uiInteractive = 'true';
    input.addEventListener('change', () => onCommit(input.value));
    row.append(label, input);
    (section as any)._body.appendChild(row);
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
    (section as any)._body.appendChild(row);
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
    (section as any)._body.appendChild(row);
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
    (section as any)._body.appendChild(row);
  }

  private updateToolButtons(): void {
    const setState = (button: HTMLButtonElement, active: boolean): void => {
      button.style.background = active ? 'var(--studio-accent-soft)' : 'var(--studio-surface-elev)';
      button.style.borderColor = active ? 'var(--studio-accent)' : 'var(--studio-border)';
      button.style.color = active ? '#0b1218' : 'var(--studio-text)';
      button.style.fontWeight = active ? 'bold' : 'normal';
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
      button.dataset.active = active ? 'true' : 'false';
    };

    setState(this.selectToolButton, this.currentEditorTool === 'SELECT' && this.currentEditorMode === 'OBJECT_SELECT');
    setState(this.paintToolButton, this.currentEditorTool === 'PAINT');
    setState(this.whiteboxToolButton, this.currentEditorTool === 'WHITEBOX');
    setState(this.splineToolButton, this.currentEditorMode === 'SPLINE_DRAFTING');
    setState(this.terrainToolButton, this.currentEditorTool === 'TERRAIN');
    setState(this.textureToolButton, this.currentEditorTool === 'TEXTURE');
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

  private renderTexturePaintOptions(): void {
    this.safeReplaceChildren(this.toolOptionsSection);
    const section = this.createSection('Texture Paint');
    const instruction = document.createElement('div');
    instruction.textContent = 'Paint the ground or authored whitebox surfaces with the selected material.';
    instruction.style.cssText = 'font-size:11px;color:var(--suite-fg-2);margin-bottom:8px;';
    section.appendChild(instruction);

    const modeRow = document.createElement('div');
    modeRow.style.cssText = 'display:flex;align-items:center;gap:8px;margin-bottom:8px;';
    modeRow.append(document.createTextNode('Paint Mode'));
    const modeSelect = document.createElement('select');
    modeSelect.style.cssText = 'flex:1;height:28px;background:var(--suite-bg-0);border:1px solid var(--suite-border);color:var(--suite-fg-0);padding:0 8px;';
    for (const [value, label] of [['brushed', 'Brushed Texture'], ['material', 'Assign Material']] as const) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      modeSelect.appendChild(option);
    }
    modeSelect.value = this.texturePaintConfig.paintMode;
    modeSelect.addEventListener('change', () => {
      this.texturePaintConfig.paintMode = modeSelect.value as 'brushed' | 'material';
      this.emitTexturePaintConfigChanged();
    });
    modeRow.appendChild(modeSelect);
    section.appendChild(modeRow);

    const textureRow = document.createElement('div');
    textureRow.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin-bottom:8px;';
    const textureLabel = document.createElement('span');
    textureLabel.textContent = 'Texture';
    textureLabel.style.cssText = 'font-size:11px;color:var(--suite-fg-2);';
    const textureSelect = document.createElement('select');
    textureSelect.style.cssText = 'width:100%;height:28px;background:var(--suite-bg-0);border:1px solid var(--suite-border);color:var(--suite-fg-0);padding:0 8px;';
    for (const [value, label] of [
      ['grass', 'Grass'],
      ['dirt', 'Dirt'],
      ['brick', 'Brick'],
      ['concrete', 'Concrete'],
      ['wood', 'Wood'],
    ] as const) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      textureSelect.appendChild(option);
    }
    textureSelect.value = this.texturePaintConfig.selectedTexture;
    textureSelect.addEventListener('change', () => {
      this.texturePaintConfig.selectedTexture = textureSelect.value as GroundTextureKind;
      this.emitTexturePaintConfigChanged();
    });
    textureRow.append(textureLabel, textureSelect);
    section.appendChild(textureRow);

    const radiusInput = document.createElement('input');
    radiusInput.type = 'range';
    radiusInput.min = '0.5';
    radiusInput.max = '10';
    radiusInput.step = '0.5';
    radiusInput.value = String(this.texturePaintConfig.brushRadius);
    const radiusValue = document.createElement('span');
    radiusValue.textContent = `${this.texturePaintConfig.brushRadius.toFixed(1)} units`;
    const radiusRow = document.createElement('div');
    radiusRow.style.cssText = 'display:flex;align-items:center;gap:8px;margin-bottom:8px;';
    radiusRow.append(document.createTextNode('Brush radius'), radiusInput, radiusValue);
    radiusInput.addEventListener('input', () => {
      this.texturePaintConfig.brushRadius = Number.parseFloat(radiusInput.value);
      radiusValue.textContent = `${this.texturePaintConfig.brushRadius.toFixed(1)} units`;
      this.emitTexturePaintConfigChanged();
    });
    section.appendChild(radiusRow);

    const strengthInput = document.createElement('input');
    strengthInput.type = 'range';
    strengthInput.min = '0.1';
    strengthInput.max = '1';
    strengthInput.step = '0.05';
    strengthInput.value = String(this.texturePaintConfig.strength);
    const strengthValue = document.createElement('span');
    strengthValue.textContent = `${Math.round(this.texturePaintConfig.strength * 100)}%`;
    const strengthRow = document.createElement('div');
    strengthRow.style.cssText = 'display:flex;align-items:center;gap:8px;';
    strengthRow.append(document.createTextNode('Opacity'), strengthInput, strengthValue);
    strengthInput.addEventListener('input', () => {
      this.texturePaintConfig.strength = Number.parseFloat(strengthInput.value);
      strengthValue.textContent = `${Math.round(this.texturePaintConfig.strength * 100)}%`;
      this.emitTexturePaintConfigChanged();
    });
    section.appendChild(strengthRow);

    this.toolOptionsSection.appendChild(section);
    this.toolOptionsSection.style.display = 'block';
    this.emitTexturePaintConfigChanged();
  }

  private emitTexturePaintConfigChanged(): void {
    emitGroundTexturePaintConfig({
      ...this.texturePaintConfig,
      surfaceId: 'static_level_ground',
    });
  }

  private renderPaintToolOptions(): void {
    this.safeReplaceChildren(this.toolOptionsSection);

    const section = this.createSection('Paint Tool');
    const instruction = document.createElement('div');
    instruction.textContent = 'Choose a foliage prefab, then click and drag across the ground. Every catalog foliage prefab is paintable.';
    instruction.style.cssText = 'font-size:11px;color:var(--suite-fg-2);margin-bottom:6px;';
    section.appendChild(instruction);

    const paintablePrefabs = resolveFoliagePaintPrefabs(
      Engine.getEditorMenu()?.getSpawnLibraryEntries() ?? [],
    );

    if (paintablePrefabs.length === 0) {
      const empty = document.createElement('div');
      empty.textContent = 'No foliage prefabs are registered in the spawn library yet.';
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

  private updateToolOptions(): void {
    // Hide tool options by default
    this.toolOptionsSection.style.display = 'none';
    this.safeReplaceChildren(this.toolOptionsSection);

    if (this.currentEditorTool === 'TEXTURE') {
      this.renderTexturePaintOptions();
      return;
    }

    if (this.currentEditorTool === 'PAINT') {
      this.renderPaintToolOptions();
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
        console.warn('[InspectorPanel] BiomeSystem or WallDraftingTool not available');
        return;
      }

      // Clean up old instance if it exists
      if (this.biomeSelectorUI) {
        this.biomeSelectorUI.destroy?.();
      }

      // Create new biome selector UI
      this.biomeSelectorUI = new BiomeSelectorUI(biomeSystem, wallDraftingTool);
      this.toolOptionsSection.appendChild(this.biomeSelectorUI.getElement());
      this.toolOptionsSection.style.display = 'block';
    } catch (error) {
      console.error('[InspectorPanel] Error creating BiomeSelectorUI', error);
    }
  }
}
