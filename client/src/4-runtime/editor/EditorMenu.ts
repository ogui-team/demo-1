import { editorError, editorInfo, editorLog, editorWarn } from './EditorLogger';
import { getEditorRuntimeContext } from './EditorRuntimeContext';
/**
 * Editor Menu
 * In-game UI for object placement, property editing, and entity management
 * 
 * Features:
 * - Spawn object menu with predefined types
 * - Transform controls (position, rotation, scale)
 * - Attribute toggles (hitbox, script gates, visibility)
 * - Entity selection and deletion
 * - Properties panel
 * - 3D Transform Gizmo for moving, rotating, and scaling objects
 */

import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';
import { Entity, EntityData, initializeEntityAttributes, getEntityAttributes, setHitbox, setScriptGate, setInvisible, isInvisible, EntityAttributes as EntityAttributesType, setContext, getContext } from '@engine/1-kernel/core/public-api';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { createClosablePanel } from '../ui/ClosablePanel';
import { saveLevelToStorage, loadLevelFromStorage, getSavedLevelNames } from '../ui/LevelPersistence';
import { addPreviewGround, addStandardPreviewLights, buildRenderDataPreview, createPreviewCamera, fitPreviewCameraToObject, pendingPreviewAssetKey } from '../ui/preview/RenderDataPreview';
import { loadGltfModel } from '@engine/2-systems/gameplay/systems/assets/GltfModelCache';
import type { SpawnLibraryMetadata } from '../ui/SpawnLibraryMetadata';
import type { ItemSpawnService } from '../runtime/spawn/ItemSpawnService';
import { setActivePipelineEnabled, getActivePipelineEnabled } from '@engine/2-systems/render/PS1RenderingPipeline';
import { ScriptLibrary } from './ScriptLibrary';
import type { ScriptRuntimeBinding } from './ScriptRuntimeBinding';
import { ScriptEditorPanel } from '../ui/ScriptEditorPanel';
import { EDITOR_LAYERS } from './editorLayers';
import type { ScriptingSystem } from '@engine/1-kernel/core/public-api';

export interface EditorMenuConfig {
  container?: HTMLElement;
  hotkey?: string;
  enableLogging?: boolean;
}

/**
 * The physgun's inventory id, spelled exactly as the catalog spells it
 * (`InventoryGridManager`'s definition, `ToolbarSystem.PHYSGUN_ITEM`,
 * `DriftBombLocalController`'s offline seeds). No shared constant exists to
 * import — the id itself is the contract.
 */
const PHYSGUN_TOOL_ITEM_ID = 'physgun_tool';

export interface EditorSpawnEntry extends SpawnLibraryMetadata {
  spawn: (position: { x: number; y: number; z: number }) => Entity | null;
  buildSpawnRequest?: (position: { x: number; y: number; z: number }) => {
    entityType: string;
    position: { x: number; y: number; z: number };
    rotation: { x: number; y: number; z: number };
    renderData: {
      meshType: string;
      color: number;
      geometry: Record<string, unknown>;
    };
  } | null;
}

/**
 * EditorMenu - In-game UI for editing
 */
export class EditorMenu {
  private isOpen: boolean = false;
  /**
   * Whether the PS1 pipeline was enabled before the editor menu opened.
   *
   * The editor renders at full quality so a placed model is the ACTUAL model,
   * not the 0.4-scale / 4-bit-colour / dithered PS1 composite. On close the
   * prior state is restored, so a player who disabled PS1 in settings keeps it
   * disabled and one who had it on gets it back.
   */
  private ps1EnabledBeforeOpen: boolean | null = null;
  private menuElement: HTMLElement | null = null;
  private containerElement: HTMLElement;
  private selectedEntity: Entity | null = null;
  private selectedSpawnCategory: string = 'All';
  private saveDialog: HTMLElement | null = null;
  private closeLoadDialogRef: HTMLElement | null = null;
  private closeLevelSettingsRef: HTMLElement | null = null;
  /** Snap mode: when true, the editor snaps selection transforms to the grid. */
  private snapMode = false;
  /** JSON snapshots of the last COPY selection, for PASTE. */
  private readonly copiedEntities: EntityData[] = [];
  /**
   * Script authoring surface. Created on first use — it costs a DOM tree, a
   * key-capture listener and a localStorage read, none of which a player who
   * never opens the editor should pay for.
   */
  private scriptEditorPanel: ScriptEditorPanel | null = null;
  /** Named script sources. One instance per editor menu, one localStorage key. */
  private scriptLibrary: ScriptLibrary | null = null;
  private _keyHandler: ((event: KeyboardEvent) => void) | null = null;
  private config: Required<EditorMenuConfig>;
  private builtinSpawnEntries: EditorSpawnEntry[] = [];
  private immutableBuiltinSpawnEntries: EditorSpawnEntry[] = [];
  private librarySpawnEntries: EditorSpawnEntry[] = [];
  private closePanelDispose: (() => void) | null = null;
  private destroyFns: Array<() => void> = [];
  private itemSpawnService: ItemSpawnService | null = null;
  private previewRenderers = new Map<string, {
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    objectRoot: THREE.Group;
    canvas: HTMLCanvasElement;
    hasRenderedOnce: boolean;
  }>;
  /** Entry ids whose static catalog preview is waiting on a model to land. */
  private pendingPreviewRefreshes = new Set<string>();
  private previewRendererCanvas: HTMLCanvasElement | null = null;
  private previewRenderer: THREE.WebGLRenderer | null = null;
  private previewAnimationHandle: number | null = null;
  /** Spawn entry whose preview is currently hovered (animated); null = none. */
  private hoveredSpawnEntryId: string | null = null;
  private dayNightCb: {
    setTimeOfDay: (t: number) => void;
    setNightSky?: (top: import('three').Color, horizon: import('three').Color, factor: number) => void;
    setFog?: (density: number, color: number) => void;
    getSceneFog?: () => import('three').FogExp2 | null;
  } | null = null;
  private dayNightEnabled = false;
  private zoneMode: 'rotate' | 'fire' | 'damage' | null = null;
  private entitySearchFilter = '';
  /**
   * True when `open()` took the input context away from `'game'` and `close()`
   * therefore owes it a restore. Set ONLY in that case: opening over an
   * overlay that already owns a non-`'game'` context must not steal that
   * context, and closing must not hand `'game'` to a session that never had it.
   */
  private pendingContextRestore = false;
  private readonly spawnButtonStyle = `
    padding:12px;cursor:pointer;text-align:left;
    font-family:'Courier New',Courier,monospace;font-size:11px;
    letter-spacing:0.8px;transition:transform 0.12s,background 0.12s,border-color 0.12s,box-shadow 0.12s;
    background:linear-gradient(180deg, rgba(34,34,34,0.92), rgba(20,20,20,0.98));
    color:#d2d2d2;border:1px solid rgba(90,90,90,0.45);border-radius:12px;
  `;

  private _onEntityPlaced: ((data: { id: string; entityType: string; position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number }; renderData: any }) => void) | null = null;
  private _onEntityRemoved: ((id: string) => void) | null = null;
  private _onTransformApplied: ((data: { id: string; before: { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number }; scale: { x: number; y: number; z: number } }; after: { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number }; scale: { x: number; y: number; z: number } } }) => void) | null = null;
  private _onEntityRemoveRequest: ((entity: Entity) => boolean) | null = null;
  private _onSpawnRequested: ((data: {
    entityType: string;
    position: { x: number; y: number; z: number };
    rotation: { x: number; y: number; z: number };
    renderData: {
      meshType: string;
      color: number;
      geometry: Record<string, unknown>;
    };
  }) => boolean) | null = null;

  setOnEntityPlaced(cb: ((data: { id: string; entityType: string; position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number }; renderData: any }) => void) | null): void {
    this._onEntityPlaced = cb;
  }

  setOnEntityRemoved(cb: ((id: string) => void) | null): void {
    this._onEntityRemoved = cb;
  }

  setOnTransformApplied(cb: ((data: { id: string; before: { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number }; scale: { x: number; y: number; z: number } }; after: { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number }; scale: { x: number; y: number; z: number } } }) => void) | null): void {
    this._onTransformApplied = cb;
  }

  setOnEntityRemoveRequest(cb: ((entity: Entity) => boolean) | null): void {
    this._onEntityRemoveRequest = cb;
  }

  setOnSpawnRequested(cb: ((data: {
    entityType: string;
    position: { x: number; y: number; z: number };
    rotation: { x: number; y: number; z: number };
    renderData: {
      meshType: string;
      color: number;
      geometry: Record<string, unknown>;
    };
  }) => boolean) | null): void {
    this._onSpawnRequested = cb;
  }

  setSpawnLibrary(entries: EditorSpawnEntry[]): void {
    this.librarySpawnEntries = [...entries];
    const canonicalAliases = new Set(entries.flatMap((entry) => entry.aliases ?? []));
    this.builtinSpawnEntries = this.immutableBuiltinSpawnEntries.filter((entry) => !canonicalAliases.has(entry.id));
    this.renderSpawnCatalog();
    // Typed channel, not a `window` CustomEvent: the host subscribes through
    // `EditorRuntimeContext`, so a rename is a type error and the listener set
    // has one owner.
    getEditorRuntimeContext().notifySpawnLibraryUpdated();
  }

  getSpawnLibraryEntries(): EditorSpawnEntry[] {
    return this.getSpawnEntries();
  }

  getCanonicalSpawnCatalog(): SpawnLibraryMetadata[] {
    return this.getSpawnEntries().map((entry) => ({
      id: entry.prefabId ?? entry.id,
      label: entry.label,
      category: entry.category,
      description: entry.description,
      glyph: entry.glyph,
      accentColor: entry.accentColor,
      previewRenderData: entry.previewRenderData,
      prefabId: entry.prefabId ?? entry.id,
      entityType: entry.entityType,
      assetUrl: entry.assetUrl,
      // Carried through, unlike `defaultScale`/`colliderType` before this
      // projection dropped them: the grid search tokenises `tags`, so omitting
      // it here made that search arm dead for every entry.
      tags: entry.tags,
      aliases: entry.aliases ?? [entry.id],
    }));
  }

  setItemSpawnService(service: ItemSpawnService | null): void {
    this.itemSpawnService = service;
  }

  /**
   * Wire the day/night toggle to the atmospheric sky coordinator. Callbacks are
   * supplied by the world runtime once the coordinator exists; the toggle button
   * is rendered in the tools section regardless and is a no-op until wired.
   */
  setDayNightCallbacks(opts: {
    setTimeOfDay: (t: number) => void;
    setNightSky?: (top: import('three').Color, horizon: import('three').Color, factor: number) => void;
    setFog?: (density: number, color: number) => void;
    getSceneFog?: () => import('three').FogExp2 | null;
  }): void {
    this.dayNightCb = opts;
    const btn = this.menuElement?.querySelector<HTMLElement>('#editor-daynight-btn');
    if (btn) {
      btn.style.opacity = '1';
      btn.style.pointerEvents = 'auto';
      btn.title = 'Toggle day/night lighting';
    }
  }

  constructor(config: EditorMenuConfig = {}) {
    this.config = {
      container: config.container || document.body,
      hotkey: config.hotkey || 'n',
      enableLogging: config.enableLogging ?? false,
    };

    this.containerElement = this.config.container;
    this.initializeBuiltinSpawnEntries();
    this.immutableBuiltinSpawnEntries = [...this.builtinSpawnEntries];

    if (this.config.enableLogging) {
      editorLog('[EditorMenu] Initialized');
    }

    // Connect selection system
    const selectionSystem = Engine.getSelectionSystem();
    if (selectionSystem) {
      selectionSystem.onSelect((entityId: string) => {
        const entityManager = Engine.getEntityManager();
        const entity = entityManager?.getEntity(entityId);
        if (entity) {
          this.selectEntity(entity);
        }
      });
      selectionSystem.onDeselect(() => {
        this.clearSelection();
      });
    }

    this.setupHotkey();
    this.createMenuUI();
  }

  /**
   * Setup hotkey toggle
   */
  private setupHotkey(): void {
    this._keyHandler = (e: KeyboardEvent) => {
      if ((e.key === this.config.hotkey || e.key === this.config.hotkey.toUpperCase()) && !e.ctrlKey && !e.shiftKey) {
        this.toggle();
      }
    };
    window.addEventListener('keydown', this._keyHandler);
  }

  /**
   * Toggle menu visibility
   */
  toggle(): void {
    if (this.isOpen) {
      this.close();
    } else {
      this.open();
    }
  }

  /**
   * Open menu
   */
  open(): void {
    if (this.menuElement) {
      // ─ POINTER LOCK: release the cursor while the panel is up ────────────
      //
      // `setContext` is the release — NOT a bare `document.exitPointerLock()`.
      // `InputRouter.syncPointerLockForContext` drops the lock for any
      // non-'game' context, and decisively: `InputContextManager`'s
      // click-to-relock fallback only fires while the context IS 'game'. A raw
      // exit (the DebugMenu pattern) is undone by the very next click — the
      // cursor re-captures while this panel is still open, which is the bug
      // this replaced.
      //
      // 'editor' rather than 'ui': in editor mode this is a no-op (the context
      // is already 'editor' and the gizmo keeps working exactly as before); in
      // play mode it hands canvas events to the editor tools this panel drives
      // — the GIZMO hint below is 'editor'-context behavior — while routing
      // physgun, combat and movement away, so a click on the panel cannot fire
      // a weapon. 'ui' would freeze the gizmo alongside them.
      if (getContext() === 'game') {
        this.pendingContextRestore = true;
        setContext('editor');
      }
      this.menuElement.style.display = 'flex';
      this.isOpen = true;
      // Full-quality rendering while the editor is up: the PS1 composite
      // (0.4 internal scale, 4-bit colour, dither) turns a detailed placed
      // model into a blob. Disabling the pipeline draws the world at the
      // drawing-buffer resolution with no quantiser — the actual model. The
      // prior state is restored on close.
      const ps1Now = getActivePipelineEnabled();
      if (ps1Now === true) {
        this.ps1EnabledBeforeOpen = true;
        setActivePipelineEnabled(false);
      } else {
        this.ps1EnabledBeforeOpen = null;
      }
      // Preview canvases were torn down on close; rebuild + re-arm the
      // (visibility-gated) preview loop for the newly visible panel.
      this.renderSpawnCatalog();
      this.startPreviewLoop();
      // Inventory may have changed since the last open (loot, vendors, another
      // grant) — the TOOLS strip must answer from the live grid, not its
      // construction-time state.
      this.refreshToolsStatus();

      if (this.config.enableLogging) {
        editorLog('[EditorMenu] Opened');
      }
    }
  }

  /**
   * Close menu
   */
  close(): void {
    if (this.menuElement) {
      // The script editor is a child surface of this menu: leaving it up while
      // the menu it was opened from is gone strands a modal with no owner.
      this.scriptEditorPanel?.close();
      this.menuElement.style.display = 'none';
      this.isOpen = false;
      this.hoveredSpawnEntryId = null;
      // Restore the PS1 pipeline the editor disabled on open. Only if it was
      // on before — a player who had it off keeps it off.
      if (this.ps1EnabledBeforeOpen === true) {
        this.ps1EnabledBeforeOpen = null;
        setActivePipelineEnabled(true);
      }
      // Hard teardown: the preview loop must never cost frames while the
      // panel is closed (this was the original always-on RAF leak).
      this.disposePreviewRenderers();

      // ─ Restore normal in-game input — the half `open()` took ─────────────
      // The authoritative context answers 'game' during a play session and
      // 'editor' otherwise, so a menu opened in editor mode changes nothing.
      // Back in 'game' the lock FSM is IN_GAME_PENDING_CLICK (the lock went
      // with the context at open), so the next click on the view re-captures
      // the pointer — the standard click-to-look gesture.
      if (this.pendingContextRestore) {
        this.pendingContextRestore = false;
        setContext(Engine.getAuthoritativeInputContext());
      }

      if (this.config.enableLogging) {
        editorLog('[EditorMenu] Closed');
      }
    }
  }

  /**
   * Create menu UI
   */
  private createMenuUI(): void {
    // ── Inject resize handle + scrollbar styles ────────────────────────────
    const styleTag = document.createElement('style');
    styleTag.textContent = `
      #editor-menu { box-sizing: border-box; }
      #editor-menu::-webkit-scrollbar { width: 6px; }
      #editor-menu::-webkit-scrollbar-track { background: #0e0e0e; }
      #editor-menu::-webkit-scrollbar-thumb { background: rgba(80,80,80,0.45); border-radius: 3px; }
      #editor-menu::-webkit-scrollbar-thumb:hover { background: rgba(120,120,120,0.6); }
      #editor-menu-resize-handle {
        position: absolute; right: 0; top: 0; bottom: 0; width: 5px;
        cursor: ew-resize; z-index: 1;
        background: transparent;
        transition: background 0.15s;
      }
      #editor-menu-resize-handle:hover { background: rgba(80,80,80,0.3); }
      #editor-menu .editor-spawn-btn:hover {
        transform: translateY(-1px);
        box-shadow: 0 10px 28px rgba(0,0,0,0.28);
      }
    `;
    document.head.appendChild(styleTag);

    this.menuElement = document.createElement('div');
    this.menuElement.id = 'editor-menu';
    this.menuElement.style.cssText = `
      display: none;
      position: fixed;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
      width: 760px;
      min-width: 520px;
      max-width: 90vw;
      max-height: 90vh;
      background: rgba(14, 14, 14, 0.97);
      border: 1px solid rgba(80,80,80,0.55);
      border-radius: 18px;
      color: #909090;
      font-family: 'Courier New', Courier, monospace;
      z-index: ${EDITOR_LAYERS.menu};
      overflow-y: auto;
      overflow-x: hidden;
      box-shadow: 0 0 48px rgba(0,0,0,0.7), 0 0 0 1px rgba(80,80,80,0.08);
      flex-direction: column;
    `;

    // ── Drag-to-resize handle ──────────────────────────────────────────────
    const resizeHandle = document.createElement('div');
    resizeHandle.id = 'editor-menu-resize-handle';
    let _dragging = false;
    let _startX = 0;
    let _startW = 0;
    resizeHandle.addEventListener('mousedown', (e) => {
      _dragging = true;
      _startX = e.clientX;
      _startW = this.menuElement!.offsetWidth;
      document.body.style.userSelect = 'none';
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!_dragging || !this.menuElement) return;
      const delta = e.clientX - _startX;
      const newW = Math.max(260, Math.min(window.innerWidth * 0.75, _startW + delta));
      this.menuElement.style.width = newW + 'px';
    });
    window.addEventListener('mouseup', () => {
      if (_dragging) { _dragging = false; document.body.style.userSelect = ''; }
    });

    const btnBase = `
      padding:8px 12px;cursor:pointer;
      font-family:'Courier New',Courier,monospace;font-size:11px;
      letter-spacing:1px;transition:background 0.12s,border-color 0.12s;
      text-transform:uppercase;
    `;
    const dangerBtn = `${btnBase}background:rgba(200,50,50,0.07);color:#e87070;border:1px solid rgba(200,50,50,0.32);`;
    const toolBtn = `${btnBase}background:rgba(70,110,150,0.12);color:#9dc3e8;border:1px solid rgba(70,110,150,0.45);`;
    const closeBtn = `padding:5px 12px;cursor:pointer;font-family:'Courier New',Courier,monospace;font-size:12px;letter-spacing:1px;background:transparent;color:#727272;border:1px solid rgba(80,80,80,0.4);transition:color 0.12s,border-color 0.12s;`;

    this.menuElement.innerHTML = `
      <!-- sticky header -->
      <div id="editor-header" style="
        position:sticky;top:0;z-index:2;
        display:flex;justify-content:space-between;align-items:center;
        padding:12px 16px 10px;
        background:rgba(18,18,18,0.97);
        border-bottom:1px solid rgba(80,80,80,0.55);
      ">
        <div>
          <div style="color:#c0c0c0;font-size:13px;letter-spacing:4px;font-weight:bold;">OBJECT EDITOR</div>
          <div style="color:#585858;font-size:9px;letter-spacing:2px;margin-top:2px;">[${(this.config.hotkey ?? 'm').toUpperCase()}] TOGGLE &nbsp;·&nbsp; DRAG RIGHT EDGE TO RESIZE</div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;">
          <button id="editor-load-btn" style="${closeBtn}padding:6px 12px;min-width:90px;">LOAD LEVEL</button>
          <button id="editor-save-btn" style="${closeBtn}padding:6px 12px;min-width:90px;">SAVE LEVEL</button>
          <button id="editor-level-settings-btn" style="${closeBtn}padding:6px 12px;min-width:90px;">LEVEL SETTINGS</button>
          <button id="editor-duplicate-btn" style="${closeBtn}padding:6px 12px;min-width:90px;">DUPLICATE</button>
          <button id="editor-close-btn" style="${closeBtn}">✕</button>
        </div>
      </div>

      <div id="editor-save-dialog" style="display:none;position:absolute;top:80px;left:50%;transform:translateX(-50%);z-index:${EDITOR_LAYERS.dialog};width:460px;max-width:88%;padding:14px 16px;background:rgba(15,15,15,0.98);border:1px solid rgba(110,110,110,0.35);border-radius:14px;box-shadow:0 0 32px rgba(0,0,0,0.6);">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">
          <div style="color:#e0e0e0;font-size:12px;letter-spacing:1px;">SAVE LEVEL</div>
          <button id="editor-save-dialog-close" type="button" style="background:transparent;border:none;color:#999;cursor:pointer;font-size:16px;">✕</button>
        </div>
        <input id="editor-save-dialog-input" type="text" placeholder="Level name" style="width:100%;padding:10px 12px;background:#111;border:1px solid rgba(120,120,120,0.4);border-radius:10px;color:#f0f0f0;font-family:'Courier New',monospace;font-size:11px;outline:none;">
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
          <button id="editor-save-dialog-cancel" type="button" style="padding:8px 12px;background:rgba(80,80,80,0.12);border:1px solid rgba(80,80,80,0.4);color:#b0b0b0;border-radius:10px;cursor:pointer;">CANCEL</button>
          <button id="editor-save-dialog-confirm" type="button" style="padding:8px 12px;background:rgba(90,150,90,0.16);border:1px solid rgba(90,150,90,0.4);color:#c8ffc8;border-radius:10px;cursor:pointer;">SAVE</button>
        </div>
      </div>

      <!-- interaction hint: ONE strip. The hotkey and resize facts already
           live in the header above — a second box repeating them was pure
           duplication, and two stacked boxes pushed the library down. -->
      <div id="editor-hints" style="
        margin:12px 14px 0;padding:8px 12px;
        background:rgba(40,40,40,0.5);
        border:1px solid rgba(60,60,60,0.5);
        border-left:2px solid rgba(100,100,100,0.6);
        font-size:10px;line-height:1.8;color:#606060;letter-spacing:0.5px;
      ">
        <span style="color:#a0a0a0;letter-spacing:1px;">GIZMO</span>
        &nbsp;·&nbsp; Click object to select
        &nbsp;·&nbsp; Drag axis arrows to transform
        &nbsp;·&nbsp; Click gizmo to cycle MOVE / ROTATE / SCALE
        <span style="color:#484848;">&nbsp;|&nbsp;</span>
        <span style="color:#a0a0a0;letter-spacing:1px;">MOUSE</span>
        &nbsp;·&nbsp; Free while this panel is open — click the view after closing to recapture
      </div>

      <!-- spawn section -->
      <div id="editor-object-spawn" style="margin:14px 0 0;padding:0 14px 14px;border-bottom:1px solid rgba(60,60,60,0.5);">
        <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-bottom:10px;padding-top:2px;gap:12px;">
          <div>
            <div style="font-size:9px;letter-spacing:3px;color:#606060;margin-bottom:4px;">OBJECT LIBRARY</div>
              <div style="font-size:11px;color:#9a9a9a;letter-spacing:0.6px;line-height:1.5;">Pick a category, then choose from the filtered asset inventory on the right.</div>
            </div>
          </div>
          <div style="display:flex;flex-direction:row;gap:10px;align-items:flex-start;">
            <div id="editor-spawn-categories" style="flex:0 0 250px;display:flex;flex-direction:column;gap:8px;padding:10px;background:#111111;border:1px solid rgba(80,80,80,0.35);border-radius:12px;min-height:240px;overflow-y:auto;">
            </div>
            <div style="flex:1 1 auto;display:flex;flex-direction:column;gap:10px;">
              <input id="editor-spawn-search" type="text" placeholder="Filter items in the selected category" style="
                width:100%;box-sizing:border-box;padding:10px 12px;
                background:#111111;color:#c0c0c0;border:1px solid rgba(80,80,80,0.4);border-radius:10px;
                font-family:'Courier New',Courier,monospace;font-size:11px;outline:none;
              ">
              <div id="editor-spawn-catalog" style="display:flex;flex-direction:column;gap:10px;"></div>
              <div id="editor-spawn-summary" style="font-size:9px;color:#626262;letter-spacing:0.8px;margin-top:0;">
                Loading object library... Objects spawn 5m in front of the camera.
              </div>
            </div>
          </div>
      </div>

      <!-- tools section -->
      <div id="editor-tools" style="margin:0;padding:12px 14px 14px;border-bottom:1px solid rgba(60,60,60,0.5);">
        <div style="font-size:9px;letter-spacing:3px;color:#606060;margin-bottom:8px;">TOOLS</div>
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
          <button id="editor-physgun-btn" style="${toolBtn}">GIVE PHYSGUN</button>
          <button id="editor-daynight-btn" style="${toolBtn}opacity:0.4;pointer-events:none;">DAY/NIGHT</button>
          <button id="editor-rotate-btn" style="${toolBtn}opacity:0.4;pointer-events:none;">ROTATE ZONE</button>
          <button id="editor-fire-btn" style="${toolBtn}opacity:0.4;pointer-events:none;">FIRE ZONE</button>
          <button id="editor-damage-btn" style="${toolBtn}opacity:0.4;pointer-events:none;">DAMAGE ZONE</button>
          <button id="editor-hide-toggle-btn" style="${toolBtn}opacity:0.5;">HIDE/SHOW SELECTED</button>
          <button id="editor-snap-grid-btn" style="${toolBtn}opacity:0.5;">SNAP TO GRID</button>
          <button id="editor-snap-mode-btn" style="${toolBtn}opacity:0.5;">SNAP MODE</button>
          <button id="editor-reset-position-btn" style="${toolBtn}opacity:0.5;">RESET POSITION</button>
          <button id="editor-scripting-btn" style="${toolBtn}">SCRIPTING</button>
          <div id="editor-physgun-status" style="font-size:10px;color:#626262;letter-spacing:0.5px;line-height:1.5;flex:1 1 180px;">
            Adds physgun_tool to your inventory and readies it for use.
          </div>
          <div id="editor-daynight-status" style="font-size:10px;color:#626262;letter-spacing:0.5px;line-height:1.5;flex:1 1 160px;">
            Toggle day/night lighting (requires atmospheric sky).
          </div>
          <div id="editor-zone-status" style="font-size:10px;color:#626262;letter-spacing:0.5px;line-height:1.5;flex:1 1 200px;">
            Paint rotate / fire / damage zones on the terrain.
          </div>
        </div>
      </div>

      <div id="editor-entity-list" style="margin:0;padding:12px 14px 14px;border-bottom:1px solid rgba(60,60,60,0.5);">
        <div style="font-size:9px;letter-spacing:3px;color:#606060;margin-bottom:8px;">SCENE ENTITIES</div>
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;">
          <input id="editor-entity-search" type="text" placeholder="Filter entities..." style="
            flex:1;box-sizing:border-box;padding:6px 8px;
            background:#111111;color:#c0c0c0;border:1px solid rgba(80,80,80,0.4);border-radius:8px;
            font-family:'Courier New',Courier,monospace;font-size:10px;margin-bottom:0;outline:none;
          ">
          <button id="editor-select-all-btn" style="
            white-space:nowrap;font-family:'Courier New',Courier,monospace;font-size:10px;letter-spacing:0.5px;
            background:rgba(80,80,80,0.12);color:#c0c0c0;border:1px solid rgba(100,100,100,0.35);
            border-radius:6px;padding:4px 10px;cursor:pointer;
          ">SELECT ALL</button>
        </div>
        <div id="editor-entity-items" style="
          max-height:160px;overflow-y:auto;
          background:#111111;
          border:1px solid rgba(60,60,60,0.5);
          padding:8px;font-size:11px;
        ">
          <div style="color:#505050;">No entities</div>
        </div>
      </div>

      <!-- properties section -->
      <div id="editor-properties" style="margin:0;padding:12px 14px 14px;border-bottom:1px solid rgba(60,60,60,0.5);">
        <div style="font-size:9px;letter-spacing:3px;color:#606060;margin-bottom:8px;">PROPERTIES</div>
        <div id="editor-properties-content" style="
          background:#111111;
          border:1px solid rgba(60,60,60,0.5);
          padding:12px;font-size:11px;
        ">
          <div style="color:#505050;">Select an entity</div>
        </div>
      </div>

      <!-- action strip -->
      <div id="editor-controls" style="padding:12px 14px 16px;display:grid;grid-template-columns:1fr 1fr;gap:8px;">
        <button id="editor-copy-btn" style="${dangerBtn}opacity:0.4;">COPY</button>
        <button id="editor-paste-btn" style="${dangerBtn}opacity:0.4;">PASTE</button>
        <button id="editor-delete-btn" style="${dangerBtn}opacity:0.4;pointer-events:none;">DELETE</button>
        <button id="editor-clear-all-btn" style="${dangerBtn}">CLEAR ALL</button>
      </div>
    `;

    // Append resize handle last so it renders on top
    this.menuElement.appendChild(resizeHandle);

    // Hover effects
    const addHover = (selector: string, hoverBg: string, baseBg: string): void => {
      this.menuElement!.querySelectorAll<HTMLElement>(selector).forEach((el) => {
        el.addEventListener('mouseenter', () => { el.style.background = hoverBg; });
        el.addEventListener('mouseleave', () => { el.style.background = baseBg; });
      });
    };
    addHover('#editor-delete-btn,#editor-clear-all-btn', 'rgba(200,50,50,0.18)', 'rgba(200,50,50,0.07)');
    addHover('#editor-physgun-btn', 'rgba(90,140,190,0.26)', 'rgba(70,110,150,0.12)');
    addHover('#editor-daynight-btn', 'rgba(90,140,190,0.26)', 'rgba(70,110,150,0.12)');
    addHover('#editor-rotate-btn', 'rgba(140,90,190,0.26)', 'rgba(110,70,150,0.12)');
    addHover('#editor-fire-btn', 'rgba(190,90,70,0.26)', 'rgba(150,70,50,0.12)');
    addHover('#editor-damage-btn', 'rgba(190,70,110,0.26)', 'rgba(150,50,90,0.12)');
    const cb = this.menuElement.querySelector<HTMLElement>('#editor-close-btn');
    cb?.addEventListener('mouseenter', () => { if(cb){ cb.style.color='#c0c0c0'; cb.style.borderColor='rgba(120,120,120,0.5)'; } });
    cb?.addEventListener('mouseleave', () => { if(cb){ cb.style.color='#727272'; cb.style.borderColor='rgba(80,80,80,0.4)'; } });

    this.containerElement.appendChild(this.menuElement);
    // The panel has FOUR close paths (this ✕, the ClosablePanel's button,
    // Escape, backdrop click) — all four must run `close()`, because hiding
    // without the input-context restore leaves the cursor captured behind a
    // panel that is no longer there.
    this.closePanelDispose = createClosablePanel(this.menuElement, () => this.close());
    this.attachEventListeners();
    this.attachDragAndDrop();
    this.renderSpawnCatalog();
    this.refreshEntityList();
  }

  /**
   * Attach event listeners to menu
   */
  private attachEventListeners(): void {
    const saveDialog = this.menuElement!.querySelector('#editor-save-dialog') as HTMLElement | null;
    const saveInput = this.menuElement!.querySelector('#editor-save-dialog-input') as HTMLInputElement | null;
    const saveConfirm = this.menuElement!.querySelector('#editor-save-dialog-confirm') as HTMLElement | null;
    const saveCancel = this.menuElement!.querySelector('#editor-save-dialog-cancel') as HTMLElement | null;
    const saveDialogClose = this.menuElement!.querySelector('#editor-save-dialog-close') as HTMLElement | null;
    this.saveDialog = saveDialog;

    const showSaveDialog = (): void => {
      if (!saveDialog || !saveInput) return;
      saveDialog.style.display = 'block';
      saveInput.value = '';
      saveInput.focus();
    };

    const hideSaveDialog = (): void => {
      if (!saveDialog) return;
      saveDialog.style.display = 'none';
    };

    const performSave = (): void => {
      if (!saveInput || typeof saveInput.value !== 'string') return;
      const name = (saveInput.value || '').trim();
      if (!name) return;
      if (saveLevelToStorage(name)) {
        alert(`Level saved: ${name}`);
        hideSaveDialog();
      } else {
        alert('Failed to save level.');
      }
    };

    const saveBtn = this.menuElement!.querySelector('#editor-save-btn');
    saveBtn?.addEventListener('click', showSaveDialog);

    // LOAD LEVEL: pick a saved level name, load it into the scene.
    const loadBtn = this.menuElement!.querySelector('#editor-load-btn');
    loadBtn?.addEventListener('click', () => this.openLoadDialog());

    // DUPLICATE: spawn a copy of the selected entity a few metres away.
    const duplicateBtn = this.menuElement!.querySelector('#editor-duplicate-btn');
    duplicateBtn?.addEventListener('click', () => this.duplicateSelected());

    // SELECT ALL: select every editable scene entity (visible list).
    const selectAllBtn = this.menuElement!.querySelector('#editor-select-all-btn');
    selectAllBtn?.addEventListener('click', () => {
      const entityManager = Engine.getEntityManager();
      if (!entityManager) return;
      const selectionSystem = Engine.getSelectionSystem();
      if (selectionSystem?.setSelectedIds) {
        selectionSystem.setSelectedIds(
          entityManager.getEntities().filter((e: Entity) => this.isEditableSceneEntity(e)).map((e: Entity) => e.id),
        );
      }
      const last = entityManager.getEntities()
        .filter((e: Entity) => this.isEditableSceneEntity(e)).pop();
      if (last) this.selectEntity(last);
    });

    // HIDE/SHOW SELECTED — Godot/Unity-style eye toggle on the selection.
    const hideToggleBtn = this.menuElement!.querySelector('#editor-hide-toggle-btn');
    hideToggleBtn?.addEventListener('click', () => this.toggleSelectedVisibility());

    // SNAP MODE — persistent snap: snap the selection to the grid now and on
    // every toggle; a grid on save keeps you aware of the snap unit.
    const snapModeBtn = this.menuElement!.querySelector('#editor-snap-mode-btn');
    snapModeBtn?.addEventListener('click', () => this.toggleSnapMode());

    // COPY / PASTE selected entities.
    const copyBtn = this.menuElement!.querySelector('#editor-copy-btn');
    copyBtn?.addEventListener('click', () => this.copySelected());
    const pasteBtn = this.menuElement!.querySelector('#editor-paste-btn');
    pasteBtn?.addEventListener('click', () => this.pasteSelected());

    // LEVEL SETTINGS — editor-level info dialog.
    const levelSettingsBtn = this.menuElement!.querySelector('#editor-level-settings-btn');
    levelSettingsBtn?.addEventListener('click', () => this.openLevelSettings());

    // SCRIPTING — author scripts and attach them to the selection.
    const scriptingBtn = this.menuElement!.querySelector('#editor-scripting-btn');
    scriptingBtn?.addEventListener('click', () => this.openScriptEditor());

    // SNAP TO GRID — round the selected entities' positions onto a 1 m grid.
    const snapGridBtn = this.menuElement!.querySelector('#editor-snap-grid-btn');
    snapGridBtn?.addEventListener('click', () => this.snapSelectedToGrid());

    // RESET POSITION — move the selection back to the world origin.
    const resetPosBtn = this.menuElement!.querySelector('#editor-reset-position-btn');
    resetPosBtn?.addEventListener('click', () => this.resetSelectedPosition());
    saveConfirm?.addEventListener('click', performSave);
    saveCancel?.addEventListener('click', hideSaveDialog);
    saveDialogClose?.addEventListener('click', hideSaveDialog);
    saveInput?.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        performSave();
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        hideSaveDialog();
      }
    });

    // Close button
    const closeBtn = this.menuElement!.querySelector('#editor-close-btn');
    closeBtn?.addEventListener('click', () => this.close());

    const spawnSearch = this.menuElement!.querySelector('#editor-spawn-search') as HTMLInputElement | null;
    spawnSearch?.addEventListener('input', () => this.renderSpawnCatalog(spawnSearch.value));

    // Delete button
    const deleteBtn = this.menuElement!.querySelector('#editor-delete-btn');
    deleteBtn?.addEventListener('click', () => {
      const selectedIds = this.selectedIdsForSelection();
      if (selectedIds.length === 0) return;
      const entityManager = Engine.getEntityManager();
      if (!entityManager) return;
      for (const id of selectedIds) {
        const entity = entityManager.getEntity(id);
        if (!entity) continue;
        // Notify network layer before destroying
        if (this._onEntityRemoved) {
          this._onEntityRemoved(entity.id);
        }
        const removed = this._onEntityRemoveRequest
          ? this._onEntityRemoveRequest(entity)
          : entityManager.destroyEntity(entity);
        if (!removed) continue;
      }
      // Deselect deleted entities
      const stillAlive = selectedIds.filter((id) => entityManager.getEntity(id));
      if (this.selectedEntity && !stillAlive.includes(this.selectedEntity.id)) {
        Engine.getGizmoSystem()?.detachEntity();
        this.selectedEntity = null;
        this.updatePropertiesPanel();
      }
      this.refreshEntityList();

      if (this.config.enableLogging) {
        editorLog(`[EditorMenu] Deleted ${selectedIds.length} entities`);
      }
    });

    // Clear all button
    const clearBtn = this.menuElement!.querySelector('#editor-clear-all-btn');
    clearBtn?.addEventListener('click', () => {
      if (confirm('Delete ALL entities? This cannot be undone.')) {
        this.clearAll();
      }
    });

    // TOOLS: physgun grant
    const physgunBtn = this.menuElement!.querySelector('#editor-physgun-btn');
    physgunBtn?.addEventListener('click', () => this.grantPhysgun());

    // TOOLS: day/night toggle (no-op until wired via setDayNightCallbacks)
    const daynightBtn = this.menuElement!.querySelector<HTMLElement>('#editor-daynight-btn');
    daynightBtn?.addEventListener('click', () => this.toggleDayNight());

    // TOOLS: zone paint buttons (rotate / fire / damage)
    const rotateBtn = this.menuElement!.querySelector<HTMLElement>('#editor-rotate-btn');
    const fireBtn = this.menuElement!.querySelector<HTMLElement>('#editor-fire-btn');
    const damageBtn = this.menuElement!.querySelector<HTMLElement>('#editor-damage-btn');
    rotateBtn?.addEventListener('click', () => this.setZoneMode('rotate'));
    fireBtn?.addEventListener('click', () => this.setZoneMode('fire'));
    damageBtn?.addEventListener('click', () => this.setZoneMode('damage'));

    // ENTITY LIST: search filter
    const entitySearch = this.menuElement!.querySelector('#editor-entity-search') as HTMLInputElement | null;
    entitySearch?.addEventListener('input', (event) => {
      this.entitySearchFilter = (event.target as HTMLInputElement).value;
      this.refreshEntityList();
    });
  }

  private setZoneMode(mode: 'rotate' | 'fire' | 'damage' | null): void {
    this.zoneMode = mode ?? null;
    const rotateBtn = this.menuElement?.querySelector<HTMLElement>('#editor-rotate-btn');
    const fireBtn = this.menuElement?.querySelector<HTMLElement>('#editor-fire-btn');
    const damageBtn = this.menuElement?.querySelector<HTMLElement>('#editor-damage-btn');
    const statusEl = this.menuElement?.querySelector<HTMLElement>('#editor-zone-status');
    const base = 'height:28px;border:1px solid var(--suite-border);background:var(--suite-bg-2);color:var(--suite-fg-1);font-size:9px;cursor:pointer;';
    const active = 'background:rgba(143,160,200,0.25);border-color:rgba(143,160,200,0.6);color:#cfe0ff;';
    if (rotateBtn) rotateBtn.style.cssText = (this.zoneMode === 'rotate' ? base + active : base);
    if (fireBtn) fireBtn.style.cssText = (this.zoneMode === 'fire' ? base + active.replace('143,160,200','190,90,70').replace('#cfe0ff','#ffe0d0') : base);
    if (damageBtn) damageBtn.style.cssText = (this.zoneMode === 'damage' ? base + active.replace('143,160,200','190,70,110').replace('#cfe0ff','#ffe0e8') : base);
    if (statusEl) {
      statusEl.textContent = this.zoneMode ? `${this.zoneMode.toUpperCase()} zone — click terrain to paint.` : 'Paint rotate / fire / damage zones on the terrain.';
      statusEl.style.color = this.zoneMode ? '#cfe0ff' : '#626262';
    }
    editorInfo(`[EditorMenu] Zone mode: ${this.zoneMode ?? 'none'}`);
  }

  private toggleDayNight(): void {
    if (!this.dayNightCb) {
      editorWarn('[EditorMenu] Day/night toggle not wired: atmospheric sky coordinator not available.');
      return;
    }
    this.dayNightEnabled = !this.dayNightEnabled;
    const { setTimeOfDay, setFog, getSceneFog } = this.dayNightCb;
    const setNightSky = this.dayNightCb.setNightSky;
    if (this.dayNightEnabled) {
      setTimeOfDay(0.75);
      if (setNightSky) {
        setNightSky(new THREE.Color(0x03040a), new THREE.Color(0x05070e), 1);
      }
      setFog?.(0.02, 0x05070e);
    } else {
      setTimeOfDay(0.5);
      if (setNightSky) {
        setNightSky(new THREE.Color(0x7aaed6), new THREE.Color(0xb0d4e8), 0);
      }
      const fog = getSceneFog?.();
      if (fog) {
        setFog?.(fog.density, fog.color.getHex());
      } else {
        setFog?.(0.02, 0x334444);
      }
    }
    this.refreshDayNightStatus();
  }

  private refreshDayNightStatus(): void {
    const statusEl = this.menuElement?.querySelector<HTMLElement>('#editor-daynight-status');
    const btn = this.menuElement?.querySelector<HTMLElement>('#editor-daynight-btn');
    if (!statusEl || !btn) return;
    if (this.dayNightEnabled) {
      btn.textContent = 'NIGHT';
      btn.style.background = 'rgba(143,160,200,0.15)';
      btn.style.borderColor = 'rgba(143,160,200,0.6)';
      statusEl.textContent = 'Night — cold moonlit atmosphere.';
    } else {
      btn.textContent = 'DAY';
      btn.style.background = 'rgba(70,110,150,0.12)';
      btn.style.borderColor = 'rgba(70,110,150,0.45)';
      statusEl.textContent = 'Day — authored lighting.';
    }
  }

  /**
   * Grant the physgun from the editor — all three parts of possession, because
   * each one alone is inert:
   *
   * 1. The inventory entry. The toolbar deliberately does NOT slot it (see
   *    `ToolbarSystem.isEligibleToolbarItem` — the physgun is not a keybind),
   *    but the item is what "held" means everywhere else (loot, vendor, seeds).
   * 2. `setPhysGunModeAvailable(true)` — the reversible mode policy. A launch
   *    mode that did not offer the tool must be able to gain it here, which is
   *    the exact reversibility `PhysGunSystem.setModeAvailable` documents.
   * 3. `activate()` — ready to use immediately. It self-enables outside a play
   *    session and checks the policy set just above.
   *
   * Re-clicking is idempotent: the item is only added when absent (mirroring
   * `ToolbarSystem.grantStartingTools`), and activation just re-asserts.
   */
  private grantPhysgun(): void {
    const inventory = Engine.getInventoryGridManager();
    if (!inventory) {
      editorWarn('[EditorMenu] Physgun not granted: this session has no inventory');
      this.refreshToolsStatus();
      return;
    }
    const held = (inventory.getInventory()?.items ?? []).some((item) => item.itemId === PHYSGUN_TOOL_ITEM_ID);
    if (!held) {
      const leftover = inventory.addItemLocal(PHYSGUN_TOOL_ITEM_ID, 1);
      if (leftover > 0) {
        editorWarn('[EditorMenu] Physgun not granted: inventory is full');
        this.refreshToolsStatus();
        return;
      }
    }
    Engine.setPhysGunModeAvailable(true);
    Engine.getPhysGunSystem()?.activate();
    editorInfo('[EditorMenu] Physgun ready — Shift+G toggles grab mode, click to grab, wheel to reach.');
    this.refreshToolsStatus();
  }

  /**
   * Reflect live inventory state in the TOOLS strip. Called on every open as
   * well as after a grant: the grid can change while the panel is closed
   * (loot, vendors, another grant path), and a status line computed once at
   * construction would drift into a lie.
   */
  private refreshToolsStatus(): void {
    const statusEl = this.menuElement?.querySelector<HTMLElement>('#editor-physgun-status');
    const btn = this.menuElement?.querySelector<HTMLElement>('#editor-physgun-btn');
    if (!statusEl || !btn) return;
    const items = Engine.getInventoryGridManager()?.getInventory()?.items ?? [];
    const held = items.some((item) => item.itemId === PHYSGUN_TOOL_ITEM_ID);
    if (held) {
      btn.textContent = 'PHYSGUN READY';
      statusEl.textContent = 'In your inventory — Shift+G toggles grab mode, click to grab, wheel to reach.';
    } else {
      btn.textContent = 'GIVE PHYSGUN';
      statusEl.textContent = 'Adds physgun_tool to your inventory and readies it for use.';
    }
  }

  private initializeBuiltinSpawnEntries(): void {
    this.builtinSpawnEntries = [
      { id: 'cube', label: 'Cube', category: 'Primitives', glyph: '□', accentColor: '#d68f5b', description: 'Simple blockout cube for collision and scale checks.', spawn: (position) => this.spawnPrimitive('cube', position), buildSpawnRequest: (position) => this.buildPrimitiveSpawnRequest('cube', position) },
      { id: 'sphere', label: 'Sphere', category: 'Primitives', glyph: '◉', accentColor: '#6d9cff', description: 'Round debug marker for focal points and pickups.', spawn: (position) => this.spawnPrimitive('sphere', position), buildSpawnRequest: (position) => this.buildPrimitiveSpawnRequest('sphere', position) },
      { id: 'cylinder', label: 'Cylinder', category: 'Primitives', glyph: '⬮', accentColor: '#9a7fd1', description: 'Procedural cylinder primitive for ramps, columns, and collision checks.', spawn: (position) => this.spawnPrimitive('cylinder', position), buildSpawnRequest: (position) => this.buildPrimitiveSpawnRequest('cylinder', position) },
      { id: 'wedge', label: 'Wedge', category: 'Primitives', glyph: '◢', accentColor: '#8eb56a', description: 'Procedural wedge primitive for ramps and slopes.', spawn: (position) => this.spawnPrimitive('wedge', position), buildSpawnRequest: (position) => this.buildPrimitiveSpawnRequest('wedge', position) },
      { id: 'plane', label: 'Plane', category: 'Surfaces', glyph: '▱', accentColor: '#7bcf8c', description: 'Flat surface for floor, decal, and collision experiments.', spawn: (position) => this.spawnPrimitive('plane', position), buildSpawnRequest: (position) => this.buildPrimitiveSpawnRequest('plane', position) },
      { id: 'arch', label: 'Arch', category: 'Structures', glyph: '∩', accentColor: '#b08fdf', description: 'Arched opening for paths, portals and decorative structures.', spawn: (position) => this.spawnPrimitive('arch', position), buildSpawnRequest: (position) => this.buildPrimitiveSpawnRequest('arch', position) },
      { id: 'dust2_template', label: 'Dust2 Shell', category: 'Templates', glyph: '∴', accentColor: '#d6b56c', description: 'Spawn a Dust2-inspired level shell with bombsite walls, mid connector, and walkways.', spawn: (position) => this.spawnDust2Template(position) },
      { id: 'capsule', label: 'Capsule', category: 'Primitives', glyph: '⬭', accentColor: '#ff8a76', description: 'Character-sized volume for traversal and hitbox testing.', spawn: (position) => this.spawnPrimitive('capsule', position), buildSpawnRequest: (position) => this.buildPrimitiveSpawnRequest('capsule', position) },
      { id: 'script-gate', label: 'Script Gate', category: 'Logic', glyph: '◇', accentColor: '#e5d169', description: 'Invisible trigger volume for scripted interactions.', spawn: (position) => this.spawnPrimitive('script-gate', position), buildSpawnRequest: (position) => this.buildPrimitiveSpawnRequest('script-gate', position) },
      { id: 'debug_fireball', label: 'Fireball Tome', category: 'Tomes', glyph: '🔥', accentColor: '#ff8f33', description: 'Spawn a pickup that grants the Fireball ability.', spawn: (position) => this.spawnItemPickup('debug_fireball', 'Fireball Tome', position, { meshType: 'box', color: 0xff8f33, geometry: { width: 1.4, height: 0.6, depth: 0.4 } }) },
      { id: 'weapon_assault_rifle', label: 'Assault Rifle', category: 'Weapons', glyph: '⟹', accentColor: '#4c87c3', description: 'Spawn an assault rifle pickup.', spawn: (position) => this.spawnItemPickup('weapon_assault_rifle', 'Assault Rifle', position, { meshType: 'box', color: 0x4c87c3, geometry: { width: 1.8, height: 0.4, depth: 0.5 } }) },
      { id: 'weapon_sniper_rifle', label: 'Sniper Rifle', category: 'Weapons', glyph: '⌖', accentColor: '#2f4e6d', description: 'Spawn a sniper rifle pickup.', spawn: (position) => this.spawnItemPickup('weapon_sniper_rifle', 'Sniper Rifle', position, { meshType: 'box', color: 0x2f4e6d, geometry: { width: 2.0, height: 0.35, depth: 0.35 } }) },
      { id: 'weapon_incinerator_gauntlet', label: 'Incinerator Gauntlet', category: 'Weapons', glyph: '✹', accentColor: '#d94f22', description: 'Spawn a fire gauntlet pickup.', spawn: (position) => this.spawnItemPickup('weapon_incinerator_gauntlet', 'Incinerator Gauntlet', position, { meshType: 'box', color: 0xd94f22, geometry: { width: 1.2, height: 0.8, depth: 0.5 } }) },
      { id: 'tome_necromancy', label: 'Necromancy Tome', category: 'Tomes', glyph: '☠', accentColor: '#6e3b7e', description: 'Spawn a necromancy tome pickup.', spawn: (position) => this.spawnItemPickup('tome_necromancy', 'Necromancy Tome', position, { meshType: 'box', color: 0x6e3b7e, geometry: { width: 1.2, height: 0.5, depth: 0.4 } }) },
      { id: 'offhand_arcane', label: 'Arcane Focus', category: 'Tomes', glyph: '✦', accentColor: '#4f75d4', description: 'Spawn an arcane focus pickup.', spawn: (position) => this.spawnItemPickup('offhand_arcane', 'Arcane Focus', position, { meshType: 'box', color: 0x4f75d4, geometry: { width: 1.0, height: 0.4, depth: 0.4 } }) },
      { id: 'tome_ice_lance', label: 'Ice Lance Tome', category: 'Tomes', glyph: '❄', accentColor: '#73d4ff', description: 'Spawn an ice lance tome pickup.', spawn: (position) => this.spawnItemPickup('tome_ice_lance', 'Ice Lance Tome', position, { meshType: 'box', color: 0x73d4ff, geometry: { width: 1.2, height: 0.5, depth: 0.4 } }) },
      { id: 'tome_fire_imp', label: 'Infernal Grimoire', category: 'Tomes', glyph: '☄', accentColor: '#ff5e5e', description: 'Spawn a fire imp tome pickup.', spawn: (position) => this.spawnItemPickup('tome_fire_imp', 'Infernal Grimoire', position, { meshType: 'box', color: 0xff5e5e, geometry: { width: 1.2, height: 0.5, depth: 0.4 } }) },
      { id: 'tome_ice_golem', label: 'Frostbound Grimoire', category: 'Tomes', glyph: '⛄', accentColor: '#91d8ff', description: 'Spawn an ice golem tome pickup.', spawn: (position) => this.spawnItemPickup('tome_ice_golem', 'Frostbound Grimoire', position, { meshType: 'box', color: 0x91d8ff, geometry: { width: 1.2, height: 0.5, depth: 0.4 } }) },
      { id: 'tome_arcane_advanced', label: 'Grand Arcane Tome', category: 'Tomes', glyph: '✺', accentColor: '#c8c8ff', description: 'Spawn a grand arcane tome pickup.', spawn: (position) => this.spawnItemPickup('tome_arcane_advanced', 'Grand Arcane Tome', position, { meshType: 'box', color: 0xc8c8ff, geometry: { width: 1.3, height: 0.5, depth: 0.4 } }) },
      { id: 'tome_poison', label: 'Tome of Plagues', category: 'Tomes', glyph: '☣', accentColor: '#4f8f2f', description: 'Spawn a poison tome pickup.', spawn: (position) => this.spawnItemPickup('tome_poison', 'Tome of Plagues', position, { meshType: 'box', color: 0x4f8f2f, geometry: { width: 1.3, height: 0.5, depth: 0.4 } }) },
      { id: 'tome_holy', label: 'Holy Scripture', category: 'Tomes', glyph: '✙', accentColor: '#f2e68c', description: 'Spawn a holy tome pickup.', spawn: (position) => this.spawnItemPickup('tome_holy', 'Holy Scripture', position, { meshType: 'box', color: 0xf2e68c, geometry: { width: 1.3, height: 0.5, depth: 0.4 } }) },
      { id: 'tome_storm_loop', label: 'Storm Loop Sigil', category: 'Tomes', glyph: '⟳', accentColor: '#9fd4ff', description: 'Spawn a storm loop sigil pickup.', spawn: (position) => this.spawnItemPickup('tome_storm_loop', 'Storm Loop Sigil', position, { meshType: 'box', color: 0x9fd4ff, geometry: { width: 1.1, height: 0.5, depth: 0.4 } }) },
      { id: 'ring_dash', label: 'Ring of Momentum', category: 'Accessories', glyph: '◯', accentColor: '#92edf7', description: 'Spawn a dash ring pickup.', spawn: (position) => this.spawnItemPickup('ring_dash', 'Ring of Momentum', position, { meshType: 'box', color: 0x92edf7, geometry: { width: 1.0, height: 0.3, depth: 1.0 } }) },
      { id: 'ring_summoner', label: "Necromancer's Seal", category: 'Accessories', glyph: '✪', accentColor: '#7c5ccf', description: 'Spawn a summon ring pickup.', spawn: (position) => this.spawnItemPickup('ring_summoner', "Necromancer's Seal", position, { meshType: 'box', color: 0x7c5ccf, geometry: { width: 1.0, height: 0.3, depth: 1.0 } }) },
      { id: 'prism_guardian', label: 'Guardian Prism', category: 'Accessories', glyph: '◇', accentColor: '#8aa2f5', description: 'Spawn a guardian prism pickup.', spawn: (position) => this.spawnItemPickup('prism_guardian', 'Guardian Prism', position, { meshType: 'box', color: 0x8aa2f5, geometry: { width: 1.0, height: 1.0, depth: 1.0 } }) },
    ];
  }

  private getSpawnEntries(): EditorSpawnEntry[] {
    const canonicalAliases = new Set(this.librarySpawnEntries.flatMap((entry) => entry.aliases ?? []));
    return [
      ...this.builtinSpawnEntries.filter((entry) => !canonicalAliases.has(entry.id)),
      ...this.librarySpawnEntries,
    ];
  }

  private translateSpawnCategory(category: string): string {
    if (category.endsWith('/Foliage') || category.endsWith('/Flora')) {
      return 'Tropical Horror/Flora';
    }
    switch (category) {
      case 'Primitives': return 'Geometry';
      case 'Surfaces': return 'Geometry';
      case 'Structures': return 'Worldbuilding';
      case 'Logic': return 'Logic';
      case 'Templates': return 'Templates';
      default: return category;
    }
  }

  private getSpawnCategories(): string[] {
    const categoryOrder = [
      'All',
      'Geometry',
      'Worldbuilding',
      'Logic',
      'Templates',
      'Spawnpoints',
      'Weapons',
      'Healthkits',
      'Enemy Spawners',
      'Tropical Horror',
      'Tropical Horror/Flora',
      'Misc',
    ];
    const categories = new Map<string, boolean>();
    for (const category of categoryOrder) {
      categories.set(category, true);
    }
    for (const entry of this.getSpawnEntries()) {
      const path = this.translateSpawnCategory(entry.category);
      let current = '';
      for (const segment of path.split('/').map((segment) => (typeof segment === 'string' ? segment : '').trim()).filter(Boolean)) {
        current = current ? `${current}/${segment}` : segment;
        categories.set(current, true);
      }
    }
    return [...categories.keys()];
  }

  private renderSpawnCategories(): void {
    const categoryContainer = this.menuElement?.querySelector('#editor-spawn-categories') as HTMLElement | null;
    const searchInput = this.menuElement?.querySelector('#editor-spawn-search') as HTMLInputElement | null;
    if (!categoryContainer || !searchInput) return;

    const categories = this.getSpawnCategories();
    categoryContainer.innerHTML = categories.map((category) => {
      const depth = category.split('/').length - 1;
      const label = category.split('/').slice(-1)[0];
      return `
        <button class="editor-spawn-category-btn" data-category="${category}" style="
          width:100%;text-align:left;padding:10px 12px;
          padding-left:${12 + depth * 12}px;
          border-radius:10px;border:1px solid rgba(90,90,90,0.35);
          background:${this.selectedSpawnCategory === category ? 'rgba(130,142,159,0.18)' : 'transparent'};
          color:${this.selectedSpawnCategory === category ? '#e0e0e0' : '#b0b0b0'};
          font-family:'Courier New',Courier,monospace;font-size:11px;cursor:pointer;
          letter-spacing:0.4px;
        ">
          ${label}
        </button>
      `;
    }).join('');

    categoryContainer.querySelectorAll('.editor-spawn-category-btn').forEach((button) => {
      button.addEventListener('click', () => {
        const category = (button as HTMLElement).getAttribute('data-category');
        if (!category) return;
        this.selectedSpawnCategory = category;
        this.renderSpawnCatalog(searchInput.value);
      });
    });
  }

  private renderSpawnCatalog(filterText: string = ''): void {
    const tRenderStart = performance.now();
    const catalog = this.menuElement?.querySelector('#editor-spawn-catalog') as HTMLElement | null;
    const summary = this.menuElement?.querySelector('#editor-spawn-summary') as HTMLElement | null;
    if (!catalog || !summary) return;

    this.disposePreviewRenderers();
    this.renderSpawnCategories();

    const query = (typeof filterText === 'string' ? filterText : '').trim().toLowerCase();
    const entries = this.getSpawnEntries()
      .filter((entry) => {
        const entryCategory = this.translateSpawnCategory(entry.category);
        if (this.selectedSpawnCategory !== 'All') {
          if (entryCategory === this.selectedSpawnCategory) {
            // keep exact match
          } else if (!entryCategory.startsWith(`${this.selectedSpawnCategory}/`)) {
            return false;
          }
        }
        if (!query) return true;
        const haystack = `${entry.id} ${entry.label} ${entry.category} ${entry.description ?? ''}`.toLowerCase();
        return haystack.includes(query);
      })
      .sort((left, right) => left.label.localeCompare(right.label));

    if (entries.length === 0) {
      catalog.innerHTML = '<div style="padding:12px;border:1px dashed rgba(80,80,80,0.4);color:#585858;font-size:11px;">No items found in this category.</div>';
      summary.textContent = `0 items in ${this.selectedSpawnCategory}`;
      return;
    }

    catalog.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;">
        ${entries.map((entry) => {
          const accent = entry.accentColor ?? '#5a5a5a';
          const categoryLabel = this.translateSpawnCategory(entry.category);
          return `
          <button class="editor-spawn-btn" data-type="${entry.id}" draggable="true" style="${this.spawnButtonStyle}border-color:${entry.accentColor ?? 'rgba(90,90,90,0.45)'}55;display:flex;flex-direction:column;gap:10px;min-height:210px;">
            <div style="position:relative;width:100%;height:120px;overflow:hidden;border-radius:12px;background:linear-gradient(135deg, ${accent}22 0%, rgba(9,9,9,0.98) 72%);border:1px solid ${accent}55;">
              <canvas data-spawn-preview="${entry.id}" width="260" height="120" style="width:100%;height:100%;display:block;background:transparent;"></canvas>
              <div style="position:absolute;top:8px;right:8px;color:${accent};font-size:9px;letter-spacing:1.4px;text-transform:uppercase;opacity:0.85;">
                ${categoryLabel}
              </div>
              <div style="position:absolute;left:8px;bottom:8px;right:8px;color:#f2f2f2;font-size:10px;line-height:1.2;text-shadow:0 0 10px rgba(0,0,0,0.8);">
                ${entry.label}
              </div>
            </div>
            <span style="font-size:9px;color:#b3b3b3;letter-spacing:0.35px;line-height:1.4;white-space:normal;min-height:42px;">${entry.description ?? entry.id}</span>
          </button>
        `;
        }).join('')}
      </div>
    `;

    summary.textContent = `${entries.length} item${entries.length === 1 ? '' : 's'} in ${this.selectedSpawnCategory}`;
    const tCatalogBuilt = performance.now();

    // Wire up click/drag/hover listeners synchronously (fast DOM work).
    catalog.querySelectorAll('.editor-spawn-btn').forEach((buttonEl) => {
      const button = buttonEl as HTMLElement;
      button.addEventListener('click', () => {
        const type = button.getAttribute('data-type');
        if (type) this.spawnObject(type);
      });
      // Drag-and-drop: drag the spawn entry out of the catalog onto the viewport.
      button.addEventListener('dragstart', (event) => {
        const type = (button as HTMLElement).getAttribute('data-type');
        if (!type) return;
        const dragEvent = event as DragEvent;
        dragEvent.dataTransfer?.setData('text/x-engine-spawn-type', type);
        dragEvent.dataTransfer?.setData('text/x-engine-spawn-label', (button as HTMLElement).querySelector('span')?.textContent ?? type);
        if (dragEvent.dataTransfer) dragEvent.dataTransfer.effectAllowed = 'copy';
        (button as HTMLElement).style.opacity = '0.5';
      });
      button.addEventListener('dragend', () => {
        (button as HTMLElement).style.opacity = '1';
      });
      // Hover-animated previews: LAZY-create the Three.js preview only when
      // the user hovers, and dispose it when they leave. Creating previews
      // for all entries upfront loads every GLTF model at once and OOMs the
      // tab.
      button.addEventListener('mouseenter', () => {
        const type = button.getAttribute('data-type');
        if (!type) return;
        const canvas = button.querySelector<HTMLCanvasElement>(
          `canvas[data-spawn-preview="${type}"]`
        );
        if (!canvas) return;
        const entry = entries.find((e) => e.id === type);
        if (!entry) return;
        const preview = this.previewRenderers.get(type);
        if (preview) {
          // Already created — just re-activate.
          preview.hasRenderedOnce = false;
          this.hoveredSpawnEntryId = type ?? null;
          this.startPreviewLoop();
          return;
        }
        // Defer preview renderer creation so catalog rendering doesn't block
        // the main thread. The canvas shows its placeholder until the 3D
        // preview paints on the next macrotask.
        setTimeout(() => {
          this.createPreviewRenderer(canvas, entry);
        }, 0);
        this.hoveredSpawnEntryId = type ?? null;
        this.startPreviewLoop();
      });
      button.addEventListener('mouseleave', () => {
        const type = button.getAttribute('data-type');
        if (this.hoveredSpawnEntryId === type) {
          this.hoveredSpawnEntryId = null;
        }
      });
    });

    // Do NOT pre-create all preview renderers — that loads every GLTF model
    // at once and OOMs the tab. Previews are created lazily on hover instead.
    const t1 = performance.now();
    const tEnd = performance.now();
    editorInfo(`[EditorPerf] renderSpawnCatalog: ${(tEnd - tRenderStart).toFixed(0)}ms (catalog ${(tCatalogBuilt - tRenderStart).toFixed(0)}ms)`);
  }

  /**
   * Global drop zone for drag-and-dropped spawn entries. Listens on window so
   * drops anywhere over the viewport canvas land here; the spawn position is
   * resolved from the live camera ray at the drop coordinates.
   */
  private attachDragAndDrop(): void {
    const onDragOver = (event: DragEvent): void => {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    };
    const onDrop = (event: DragEvent): void => {
      event.preventDefault();
      const type = event.dataTransfer?.getData('text/x-engine-spawn-type');
      if (!type) return;
      // Spawn at camera-forward position; a full raycast hit against terrain
      // would need the viewport raycast manager, which lives outside this
      // class — camera-forward is a sensible default for drag-and-drop.
      const spawnPos = this.itemSpawnService?.resolveGameplayCameraPosition() ?? this.getSpawnPosition();
      if (!spawnPos) {
        editorWarn('[EditorMenu] Drag-and-drop: camera not available for spawning');
        return;
      }
      this.spawnAtPosition(type, spawnPos);
    };
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    this.destroyFns.push(() => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    });
  }

  /**
   * Spawn a prefab/primitive at a given world position (used by drag-and-drop).
   */
  private spawnAtPosition(type: string, position: { x: number; y: number; z: number }): Entity | null {
    const entry = this.getSpawnEntries().find((item) => item.id === type || item.label.toLowerCase() === type.toLowerCase());
    if (!entry) return null;

    if (this.itemSpawnService?.canSpawnPrefab(entry.id)) {
      const entity = this.itemSpawnService.spawnAt(entry.id, position, 'ui');
      if (entity) {
        this.selectEntity(entity);
        this.refreshEntityList();
      }
      return entity;
    }

    const spawnRequest = entry.buildSpawnRequest?.(position) ?? null;
    if (spawnRequest && this._onSpawnRequested?.(spawnRequest)) {
      this.refreshEntityList();
      return null;
    }

    const entity = entry.spawn(position);
    if (!entity) return null;

    if (!entity.hasComponent('editorPlacement')) {
      entity.addComponent({
        name: 'editorPlacement',
        data: {
          serialize: true,
          kind: 'entity',
          prefabId: null,
          entityType: entity.type,
          authority: 'local',
          label: entry.label,
        },
      });
      const pos = entity.getPosition();
      const rot = entity.getRotation();
      gameBus.emit('EDITOR_PREFAB_PLACED', {
        prefabId: entry.id,
        entityId: entity.id,
        authority: 'local',
        position: { x: pos.x, y: pos.y, z: pos.z },
        rotation: { x: rot.x, y: rot.y, z: rot.z },
        scale: { x: 1, y: 1, z: 1 },
        timestamp: Date.now(),
      });
    }

    if (this.config.enableLogging) {
      editorLog(`[EditorMenu] Drag-and-drop spawned ${entry.id}: ${entity.id}`);
    }

    return this.finalizeSpawnedEntity(entity, position);
  }

  private disposePreviewRenderers(): void {
    if (this.previewAnimationHandle !== null) {
      cancelAnimationFrame(this.previewAnimationHandle);
      this.previewAnimationHandle = null;
    }
    this.hoveredSpawnEntryId = null;
    // Dispose three.js resources so scene contents don't leak per open/close.
    for (const preview of this.previewRenderers.values()) {
      preview.scene.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (mesh.isMesh) {
          mesh.geometry?.dispose();
          const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
          if (Array.isArray(material)) {
            material.forEach((m) => m.dispose());
          } else {
            material?.dispose();
          }
        }
      });
    }
    this.previewRenderers.clear();
    this.pendingPreviewRefreshes.clear();
    if (this.previewRenderer) {
      this.previewRenderer.dispose();
      this.previewRenderer = null;
    }
    if (this.previewRendererCanvas && this.previewRendererCanvas.parentNode) {
      this.previewRendererCanvas.parentNode.removeChild(this.previewRendererCanvas);
    }
    this.previewRendererCanvas = null;
  }

  /**
   * Preview animation loop.
   *
   * PERFORMANCE CONTRACT (fixes the long-standing "low FPS until you open
   * and close the M panel" bug): previews render ONLY while the panel is
   * open and visible. Hidden previews are never rendered; once-each previews
   * are cached on their canvases; only the hovered entry keeps animating.
   * The loop self-terminates whenever there is nothing left to animate, so
   * a closed panel costs zero frames.
   */
  private startPreviewLoop(): void {
    if (this.previewAnimationHandle !== null) return;
    if (!this.ensureSharedPreviewRenderer()) return;

    const PREVIEW_FRAME_INTERVAL_MS = 1000 / 24; // previews animate at 24fps, not per RAF tick
    let lastPreviewFrameAt = 0;

    const loop = (): void => {
      this.previewAnimationHandle = null; // re-armed below only when there is work
      if (!this.isOpen || document.hidden) {
        return; // panel closed/hidden: loop dies; reopen re-arms it
      }

      const now = performance.now();
      if (now - lastPreviewFrameAt < PREVIEW_FRAME_INTERVAL_MS) {
        this.previewAnimationHandle = requestAnimationFrame(loop);
        return;
      }
      lastPreviewFrameAt = now;

      const sharedCanvas = this.previewRendererCanvas;
      const sharedRenderer = this.previewRenderer;
      if (!sharedCanvas || !sharedRenderer) {
        return;
      }

      let renderedThisTick = 0;
      for (const preview of this.previewRenderers.values()) {
        const isHovered = this.hoveredSpawnEntryId !== null && preview.canvas.dataset.spawnPreview === this.hoveredSpawnEntryId;

        // Static previews render exactly once and keep their cached blit.
        if (!isHovered && preview.hasRenderedOnce) {
          continue;
        }
        // Off-screen previews are skipped while not hovered (they render on
        // first sight after scroll brings them into view).
        if (!isHovered && !this.isCanvasInViewport(preview.canvas)) {
          continue;
        }

        const time = now * 0.001;
        preview.objectRoot.rotation.y = time * 0.5;
        preview.camera.aspect = sharedCanvas.width / sharedCanvas.height;
        preview.camera.updateProjectionMatrix();
        sharedRenderer.render(preview.scene, preview.camera);

        const targetCtx = preview.canvas.getContext('2d');
        if (targetCtx) {
          targetCtx.clearRect(0, 0, preview.canvas.width, preview.canvas.height);
          targetCtx.drawImage(sharedCanvas, 0, 0, preview.canvas.width, preview.canvas.height);
        }
        preview.hasRenderedOnce = true;
        renderedThisTick += 1;

        // Budget cap: at most 6 preview renders per tick so a large catalog
        // (194 entries) can never monopolize a frame; the rest render on
        // subsequent ticks as they scroll into view.
        if (renderedThisTick >= 6) {
          break;
        }
      }

      // Only keep the loop alive while there is actually work to do: a hovered
      // preview that animates, or unrendered previews still waiting their turn.
      // When nothing needs rendering, the loop stops and the main thread is
      // free. It is re-armed by createPreviewRenderer (new entry), mouseenter
      // (hover starts), and scroll (new canvas enters viewport).
      if (this.hoveredSpawnEntryId !== null || renderedThisTick > 0) {
        this.previewAnimationHandle = requestAnimationFrame(loop);
      }
    };
    this.previewAnimationHandle = requestAnimationFrame(loop);
  }

  private isCanvasInViewport(canvas: HTMLCanvasElement): boolean {
    const rect = canvas.getBoundingClientRect();
    if (rect.bottom <= 0 || rect.top >= window.innerHeight) return false;
    if (rect.right <= 0 || rect.left >= window.innerWidth) return false;
    return rect.width > 0 && rect.height > 0;
  }

  private createPreviewRenderer(canvas: HTMLCanvasElement, entry: EditorSpawnEntry): void {
    const scene = new THREE.Scene();
    const camera = createPreviewCamera(canvas);
    addStandardPreviewLights(scene);
    addPreviewGround(scene);

    const objectRoot = new THREE.Group();
    objectRoot.position.y = -0.2;
    const previewObject = this.buildSpawnPreviewObject(entry);
    objectRoot.add(previewObject);
    scene.add(objectRoot);

    // Frame the WHOLE model, whatever its size. The fixed createPreviewCamera
    // pose frames a ~1.6 m prop; a 4 m battlement overflows it and the hover
    // loop's rotation swings different parts through the frame, reading as a
    // "mashed mess". Fitting to the object's bounding sphere keeps the whole
    // silhouette visible at every angle. Done after scene.add so the box is
    // computed in world space.
    fitPreviewCameraToObject(camera, objectRoot);

    this.previewRenderers.set(entry.id, { scene, camera, objectRoot, canvas, hasRenderedOnce: false });
    // WAIT PATH: a `custom` body whose `.glb` is still on its way —
    // `buildSpawnPreviewObject` returned the red 404 placeholder. Re-arm the
    // preview when the load lands so the static catalog card swaps it for the
    // real model, the same way the spawn library cards do.
    this.refreshPreviewWhenModelLands(entry);
    // Re-arm the preview loop so the new entry gets rendered even if the loop
    // had already gone idle before this deferred renderer was created.
    this.startPreviewLoop();
  }

  /**
   * Re-arms a static catalog preview when the model it is waiting on lands.
   *
   * The preview loop renders a static preview exactly once; a 404 placeholder
   * drawn before the `.glb` arrived would otherwise stay up until the next
   * hover. One subscription per entry id, released on settle, and the preview
   * is skipped if it has since been disposed.
   */
  private refreshPreviewWhenModelLands(entry: EditorSpawnEntry): void {
    const renderData = entry.buildSpawnRequest?.({ x: 0, y: 0, z: 0 })?.renderData;
    const assetKey = renderData ? pendingPreviewAssetKey(renderData) : null;
    if (!assetKey) return;
    if (this.pendingPreviewRefreshes.has(entry.id)) return;
    this.pendingPreviewRefreshes.add(entry.id);
    void loadGltfModel(assetKey).then(() => {
      this.pendingPreviewRefreshes.delete(entry.id);
      const preview = this.previewRenderers.get(entry.id);
      if (!preview) return;
      this.rebuildPreviewObject(preview, entry);
      // The static loop renders a once-rendered preview no more; re-arm it
      // so the rebuilt object lands on the catalog canvas.
      preview.hasRenderedOnce = false;
      this.startPreviewLoop();
    });
  }

  /**
   * Replaces a preview's object with a fresh `buildSpawnPreviewObject` build.
   *
   * The object drawn while the model was still loading is the 404 placeholder;
   * `refreshPreviewWhenModelLands` is its only removal.
   */
  private rebuildPreviewObject(
    preview: { scene: THREE.Scene; camera: THREE.PerspectiveCamera; objectRoot: THREE.Group },
    entry: EditorSpawnEntry,
  ): void {
    preview.objectRoot.children.slice().forEach((child) => {
      preview.objectRoot.remove(child);
      child.traverse((object) => {
        if (object instanceof THREE.Mesh) {
          object.geometry?.dispose();
          const material = object.material as THREE.Material | THREE.Material[] | undefined;
          const materials = Array.isArray(material) ? material : [material];
          materials.forEach((m) => m?.dispose());
        }
      });
    });
    const fresh = this.buildSpawnPreviewObject(entry);
    fresh.rotation.set(-0.18, 0.25, 0);
    preview.objectRoot.add(fresh);
    fitPreviewCameraToObject(preview.camera, preview.objectRoot);
  }

  private ensureSharedPreviewRenderer(): boolean {
    if (this.previewRenderer && this.previewRendererCanvas) return true;

    const canvas = document.createElement('canvas');
    canvas.width = 260;
    canvas.height = 120;
    canvas.style.display = 'none';
    document.body.appendChild(canvas);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
      renderer.setClearColor(0x090909, 1);
      renderer.setSize(canvas.width, canvas.height, false);
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio ?? 1));
    } catch (err) {
      // No WebGL context — headless test environment, blocked GPU, browser
      // policy. 3D previews are decoration on a DOM panel: failing to build
      // them must not stop the menu from opening (the exception used to
      // propagate straight out of `open()` and take the whole panel with it).
      // Orphan the canvas already attached above and report the degradation
      // rather than swallowing it silently.
      canvas.remove();
      editorWarn(`[EditorMenu] 3D previews disabled: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }

    this.previewRendererCanvas = canvas;
    this.previewRenderer = renderer;
    return true;
  }

  private buildSpawnPreviewObject(entry: EditorSpawnEntry): THREE.Object3D {
    const previewPosition = { x: 0, y: 0, z: 0 };
    const spawnRequest = entry.buildSpawnRequest?.(previewPosition);
    if (spawnRequest && spawnRequest.renderData) {
      const object = buildRenderDataPreview(spawnRequest.renderData);
      if (object) {
        object.rotation.set(-0.18, 0.25, 0);
        return object;
      }
    }
    return this.createMissingPreview();
  }

  private createMissingPreview(): THREE.Object3D {
    const group = new THREE.Group();
    const warningMaterial = new THREE.MeshPhongMaterial({ color: 0xff2f2f, flatShading: true });
    const slab = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.18, 1.2), warningMaterial);
    group.add(slab);

    const crossMaterial = new THREE.MeshPhongMaterial({ color: 0xffffff, flatShading: true });
    const crossA = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.7, 0.12), crossMaterial);
    crossA.rotation.z = Math.PI * 0.25;
    const crossB = crossA.clone();
    crossB.rotation.z = -Math.PI * 0.25;
    group.add(crossA, crossB);

    const warningDot = new THREE.Mesh(new THREE.SphereGeometry(0.08, 12, 12), new THREE.MeshPhongMaterial({ color: 0xffffff }));
    warningDot.position.set(0, 0.4, 0);
    group.add(warningDot);

    return group;
  }

  private getSpawnPosition(): { x: number; y: number; z: number } | null {
    const camera = Engine.getEngineCamera();
    if (!camera) return null;

    const cameraPos = camera.getWorldPosition(new THREE.Vector3());
    const forward = new THREE.Vector3(0, 0, -1)
      .applyQuaternion(camera.quaternion)
      .normalize()
      .multiplyScalar(5);

    // Clamp the anchor Y so a high flycam inspection pose doesn't place objects
    // up in the sky. Mirrors ItemSpawnService.resolvePlacementAnchorY.
    const MAX_EDITOR_CAMERA_ANCHOR_Y = 40;
    const anchorY = Math.min(Math.max(cameraPos.y, -20), MAX_EDITOR_CAMERA_ANCHOR_Y);

    return {
      x: cameraPos.x + forward.x,
      y: anchorY,
      z: cameraPos.z + forward.z,
    };
  }

  private spawnPrimitive(type: string, spawnPos: { x: number; y: number; z: number }): Entity | null {
    const entityManager = Engine.getEntityManager();
    const entityRenderer = Engine.getEntityRenderer();
    const stateManager = Engine.getStateManagerInstance();

    if (!entityManager || !entityRenderer || !stateManager) {
      editorWarn('[EditorMenu] Required systems not available');
      return null;
    }

    let entity: Entity | null = null;
    let renderData: any = null;
    const attributes: Partial<EntityAttributesType> = {
      hasHitbox: type !== 'script-gate',
      isScriptGate: type === 'script-gate',
      isInvisible: type === 'script-gate',
    };

    switch (type) {
      case 'cube':
        entity = entityManager.createEntity('EditorObject_Cube', { position: spawnPos, rotation: { x: 0, y: 0, z: 0 } });
        renderData = { meshType: 'box', color: 0xff6b6b, geometry: { width: 2, height: 2, depth: 2 } };
        break;
      case 'sphere':
        entity = entityManager.createEntity('EditorObject_Sphere', { position: spawnPos, rotation: { x: 0, y: 0, z: 0 } });
        renderData = { meshType: 'sphere', color: 0x6b9eff, geometry: { radius: 1, segments: 32 } };
        break;
      case 'cylinder':
        entity = entityManager.createEntity('EditorObject_Cylinder', { position: spawnPos, rotation: { x: 0, y: 0, z: 0 } });
        renderData = { meshType: 'cylinder', color: 0xaaaaaa, roughness: 0.6, metalness: 0.1, geometry: { width: 2, height: 2, depth: 2, radialSegments: 24 } };
        break;
      case 'wedge':
        entity = entityManager.createEntity('EditorObject_Wedge', { position: spawnPos, rotation: { x: 0, y: 0, z: 0 } });
        renderData = { meshType: 'wedge', color: 0xaaaaaa, roughness: 0.6, metalness: 0.1, geometry: { width: 2, height: 2, depth: 2 } };
        break;
      case 'plane':
        entity = entityManager.createEntity('EditorObject_Plane', { position: spawnPos, rotation: { x: -Math.PI / 2, y: 0, z: 0 } });
        renderData = { meshType: 'plane', color: 0x90ee90, geometry: { width: 4, height: 4 } };
        break;
      case 'script-gate':
        entity = entityManager.createEntity('EditorObject_ScriptGate', { position: spawnPos, rotation: { x: 0, y: 0, z: 0 } });
        renderData = { meshType: 'box', color: 0xffff00, geometry: { width: 2, height: 3, depth: 2 } };
        break;
      case 'wall':
        entity = entityManager.createEntity('EditorObject_Wall', { position: spawnPos, rotation: { x: 0, y: 0, z: 0 } });
        renderData = { meshType: 'box', color: 0x8fac8f, geometry: { width: 8, height: 3, depth: 0.5 } };
        break;
      case 'arch':
        entity = entityManager.createEntity('EditorObject_Arch', { position: spawnPos, rotation: { x: 0, y: 0, z: 0 } });
        renderData = { meshType: 'box', color: 0xa085c4, geometry: { width: 6, height: 4, depth: 0.5 } };
        break;
      case 'capsule':
        entity = entityManager.createEntity('EditorObject_Capsule', { position: spawnPos, rotation: { x: 0, y: 0, z: 0 } });
        renderData = { meshType: 'capsule', color: 0xff6b6b, geometry: { radius: 0.4, height: 1.2, radialSegments: 8 } };
        break;
      default:
        return null;
    }

    entity.addComponent({ name: 'render', data: renderData });
    entityRenderer.syncEntity(entity);
    initializeEntityAttributes(entity, stateManager, attributes);
    return entity;
  }

  private createTemplateEntity(
    entityManager: any,
    entityRenderer: any,
    stateManager: any,
    entityType: string,
    position: { x: number; y: number; z: number },
    renderData: { meshType: string; color: number; geometry: Record<string, unknown> },
    rotation = { x: 0, y: 0, z: 0 },
  ): Entity {
    const entity = entityManager.createEntity(entityType, { position, rotation });
    entity.addComponent({ name: 'render', data: renderData });
    entityRenderer.syncEntity(entity);
    initializeEntityAttributes(entity, stateManager, { hasHitbox: true, isScriptGate: false, isInvisible: false });
    return entity;
  }

  private spawnItemPickup(
    itemId: string,
    label: string,
    position: { x: number; y: number; z: number },
    renderData: { meshType: string; color: number; geometry: Record<string, unknown> },
  ): Entity | null {
    const entityManager = Engine.getEntityManager();
    const entityRenderer = Engine.getEntityRenderer();
    const stateManager = Engine.getStateManagerInstance();

    if (!entityManager || !entityRenderer || !stateManager) {
      editorWarn('[EditorMenu] Required systems not available for item pickup spawn');
      return null;
    }

    const entity = entityManager.createEntity('EditorObject_Cube', { position, rotation: { x: 0, y: 0, z: 0 } });
    entity.addComponent({ name: 'render', data: renderData });
    entity.addComponent({
      name: 'interactable',
      data: {
        type: 'interactable',
        interactionType: 'item',
        pickupable: true,
        highlightable: true,
        itemId,
        prompt: label,
      },
    });
    entityRenderer.syncEntity(entity);
    initializeEntityAttributes(entity, stateManager, { hasHitbox: true, isScriptGate: false, isInvisible: false });
    return entity;
  }

  private spawnDust2Template(spawnPos: { x: number; y: number; z: number }): Entity | null {
    const entityManager = Engine.getEntityManager();
    const entityRenderer = Engine.getEntityRenderer();
    const stateManager = Engine.getStateManagerInstance();
    if (!entityManager || !entityRenderer || !stateManager) {
      editorWarn('[EditorMenu] Required systems not available for Dust2 template');
      return null;
    }

    const origin = { x: spawnPos.x, y: spawnPos.y, z: spawnPos.z };
    const createdEntities: Entity[] = [];

    const addWall = (offset: { x: number; y: number; z: number }, size: { width: number; height: number; depth: number }, color = 0x7d6a52) => {
      createdEntities.push(
        this.createTemplateEntity(
          entityManager,
          entityRenderer,
          stateManager,
          'EditorObject_Wall',
          { x: origin.x + offset.x, y: origin.y + offset.y, z: origin.z + offset.z },
          { meshType: 'box', color, geometry: { width: size.width, height: size.height, depth: size.depth } },
        ),
      );
    };

    const addPlane = (offset: { x: number; y: number; z: number }, size: { width: number; height: number }, color = 0x9a8f7f) => {
      createdEntities.push(
        this.createTemplateEntity(
          entityManager,
          entityRenderer,
          stateManager,
          'EditorObject_Floor',
          { x: origin.x + offset.x, y: origin.y + offset.y, z: origin.z + offset.z },
          { meshType: 'plane', color, geometry: { width: size.width, height: size.height } },
          { x: -Math.PI / 2, y: 0, z: 0 },
        ),
      );
    };

    const addArch = (offset: { x: number; y: number; z: number }, size: { width: number; height: number; depth: number }, color = 0xb08fdf) => {
      createdEntities.push(
        this.createTemplateEntity(
          entityManager,
          entityRenderer,
          stateManager,
          'EditorObject_Arch',
          { x: origin.x + offset.x, y: origin.y + offset.y, z: origin.z + offset.z },
          { meshType: 'box', color, geometry: { width: size.width, height: size.height, depth: size.depth } },
        ),
      );
    };

    addPlane({ x: 0, y: -0.01, z: 0 }, { width: 80, height: 80 }, 0x8f826c);

    // Outside perimeter walls
    addWall({ x: 0, y: 1.75, z: 39 }, { width: 80, height: 3.5, depth: 1 });
    addWall({ x: 0, y: 1.75, z: -39 }, { width: 80, height: 3.5, depth: 1 });
    addWall({ x: 39, y: 1.75, z: 0 }, { width: 1, height: 3.5, depth: 80 });
    addWall({ x: -39, y: 1.75, z: 0 }, { width: 1, height: 3.5, depth: 80 });

    // B bombsite and A bombsite blocks
    addWall({ x: -20, y: 1.75, z: 20 }, { width: 20, height: 3.5, depth: 1 });
    addWall({ x: 20, y: 1.75, z: -20 }, { width: 20, height: 3.5, depth: 1 });
    addArch({ x: -18, y: 2, z: 0 }, { width: 10, height: 4, depth: 1 }, 0xaf8fbd);

    // Mid connector
    addWall({ x: 0, y: 1.75, z: 6 }, { width: 40, height: 3.5, depth: 1 });
    addWall({ x: -18, y: 1.75, z: 6 }, { width: 1, height: 3.5, depth: 18 });
    addWall({ x: 18, y: 1.75, z: 6 }, { width: 1, height: 3.5, depth: 18 });

    // Lower tunnels / ramps
    addWall({ x: -22, y: 1.75, z: -8 }, { width: 16, height: 3.5, depth: 1 });
    addWall({ x: 22, y: 1.75, z: 8 }, { width: 16, height: 3.5, depth: 1 });
    addWall({ x: 0, y: 1.75, z: -10 }, { width: 1, height: 3.5, depth: 24 });

    return createdEntities[0] ?? null;
  }

  private buildPrimitiveSpawnRequest(type: string, position: { x: number; y: number; z: number }): {
    entityType: string;
    position: { x: number; y: number; z: number };
    rotation: { x: number; y: number; z: number };
    renderData: {
      meshType: string;
      color: number;
      geometry: Record<string, unknown>;
    };
  } | null {
    switch (type) {
      case 'cube':
        return {
          entityType: 'EditorObject_Cube',
          position: { ...position },
          rotation: { x: 0, y: 0, z: 0 },
          renderData: { meshType: 'box', color: 0xff6b6b, geometry: { width: 2, height: 2, depth: 2 } },
        };
      case 'sphere':
        return {
          entityType: 'EditorObject_Sphere',
          position: { ...position },
          rotation: { x: 0, y: 0, z: 0 },
          renderData: { meshType: 'sphere', color: 0x6b9eff, geometry: { radius: 1, segments: 32 } },
        };
      case 'cylinder':
        return {
          entityType: 'EditorObject_Cylinder',
          position: { ...position },
          rotation: { x: 0, y: 0, z: 0 },
          renderData: { meshType: 'cylinder', color: 0xaaaaaa, geometry: { width: 2, height: 2, depth: 2, radialSegments: 24 } },
        };
      case 'wedge':
        return {
          entityType: 'EditorObject_Wedge',
          position: { ...position },
          rotation: { x: 0, y: 0, z: 0 },
          renderData: { meshType: 'wedge', color: 0xaaaaaa, geometry: { width: 2, height: 2, depth: 2 } },
        };
      case 'plane':
        return {
          entityType: 'EditorObject_Plane',
          position: { ...position },
          rotation: { x: -Math.PI / 2, y: 0, z: 0 },
          renderData: { meshType: 'plane', color: 0x90ee90, geometry: { width: 4, height: 4 } },
        };
      case 'script-gate':
        return {
          entityType: 'EditorObject_ScriptGate',
          position: { ...position },
          rotation: { x: 0, y: 0, z: 0 },
          renderData: { meshType: 'box', color: 0xffff00, geometry: { width: 2, height: 3, depth: 2 } },
        };
      case 'wall':
        return {
          entityType: 'EditorObject_Wall',
          position: { ...position },
          rotation: { x: 0, y: 0, z: 0 },
          renderData: { meshType: 'box', color: 0x8fac8f, geometry: { width: 8, height: 3, depth: 0.5 } },
        };
      case 'arch':
        return {
          entityType: 'EditorObject_Arch',
          position: { ...position },
          rotation: { x: 0, y: 0, z: 0 },
          renderData: { meshType: 'box', color: 0xa085c4, geometry: { width: 6, height: 4, depth: 0.5 } },
        };
      case 'capsule':
        return {
          entityType: 'EditorObject_Capsule',
          position: { ...position },
          rotation: { x: 0, y: 0, z: 0 },
          renderData: { meshType: 'capsule', color: 0xff6b6b, geometry: { radius: 0.4, height: 1.2, radialSegments: 8 } },
        };
      default:
        return null;
    }
  }

  private finalizeSpawnedEntity(entity: Entity, spawnPos: { x: number; y: number; z: number }): Entity {
    const renderData = entity.getComponent('render')?.data;

    if (this._onEntityPlaced && renderData) {
      this._onEntityPlaced({
        id: entity.id,
        entityType: entity.type,
        position: { ...spawnPos },
        rotation: { ...entity.getRotation() },
        renderData,
      });
    }

    this.selectEntity(entity);
    this.refreshEntityList();
    return entity;
  }

  private isPlayerEntity(entity: Entity): boolean {
    return entity.type === 'LocalPlayer' || entity.type === 'RemotePlayer';
  }

  private isEditableSceneEntity(entity: Entity): boolean {
    if (this.isPlayerEntity(entity)) return false;
    return entity.type.startsWith('EditorObject_') || entity.type.startsWith('Prefab_') || entity.hasComponent('prefab');
  }

  private getEntityDisplayName(entity: Entity): string {
    const prefabName = entity.getComponent('prefab')?.data?.prefabName as string | undefined;
    const base = prefabName ?? entity.type.replace('EditorObject_', '').replace('Prefab_', '');
    return base
      .split(/[_\s]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  }

  /**
   * Spawn object at camera position
   */
  spawnObject(type: string): Entity | null {
    const entry = this.getSpawnEntries().find((item) => item.id === type || item.label.toLowerCase() === type.toLowerCase());
    if (!entry) return null;
    const spawnPos = this.itemSpawnService?.resolveGameplayCameraPosition() ?? this.getSpawnPosition();
    if (!spawnPos) {
      editorWarn('[EditorMenu] Camera not available for spawning');
      return null;
    }

    if (this.itemSpawnService?.canSpawnPrefab(entry.id)) {
      const entity = this.itemSpawnService.spawnAt(entry.id, spawnPos, 'ui');
      if (entity) {
        this.selectEntity(entity);
        this.refreshEntityList();
      }
      return entity;
    }

    const spawnRequest = entry.buildSpawnRequest?.(spawnPos) ?? null;
    if (spawnRequest && this._onSpawnRequested?.(spawnRequest)) {
      this.refreshEntityList();
      return null;
    }

    const entity = entry.spawn(spawnPos);
    if (!entity) return null;

    // Stamp editorPlacement so the entity is visible in the hierarchy panel and
    // survives the editor serialization / play-restore cycle.
    if (!entity.hasComponent('editorPlacement')) {
      entity.addComponent({
        name: 'editorPlacement',
        data: {
          serialize: true,
          kind: 'entity',
          prefabId: null,
          entityType: entity.type,
          authority: 'local',
          label: entry.label,
        },
      });
      const pos = entity.getPosition();
      const rot = entity.getRotation();
      gameBus.emit('EDITOR_PREFAB_PLACED', {
        prefabId: entry.id,
        entityId: entity.id,
        authority: 'local',
        position: { x: pos.x, y: pos.y, z: pos.z },
        rotation: { x: rot.x, y: rot.y, z: rot.z },
        scale: { x: 1, y: 1, z: 1 },
        timestamp: Date.now(),
      });
    }

    if (this.config.enableLogging) {
      editorLog(`[EditorMenu] Spawned ${entry.id}: ${entity.id}`);
    }

    return this.finalizeSpawnedEntity(entity, spawnPos);
  }

  /**
   * Select entity for editing
   */
  selectEntity(entity: Entity): void {
    this.selectedEntity = entity;
    Engine.getGizmoSystem()?.attachEntity(entity);
    
    this.updatePropertiesPanel();
    this.refreshEntityList();

    if (this.config.enableLogging) {
      editorLog(`[EditorMenu] Selected entity: ${entity.id}`);
    }
  }

  refreshSelectedEntity(): void {
    if (!this.selectedEntity) {
      this.refreshEntityList();
      return;
    }
    const selected = Engine.getEntityManager()?.getEntity(this.selectedEntity.id) ?? null;
    if (!selected) {
      this.clearSelection();
      return;
    }
    this.selectedEntity = selected;
    this.updatePropertiesPanel();
    this.refreshEntityList();
  }

  clearSelection(): void {
    if (!this.selectedEntity) {
      this.updatePropertiesPanel();
      this.refreshEntityList();
      return;
    }

    Engine.getGizmoSystem()?.detachEntity();
    this.selectedEntity = null;
    this.updatePropertiesPanel();
    this.refreshEntityList();
  }

  /**
   * Spawn a copy of the selected entity a few metres away — the UE5-style
   * "duplicate actor": same type, fresh transform, select the new one.
   */
  private duplicateSelected(): void {
    const selectedIds = this.selectedIdsForSelection();
    if (selectedIds.length !== 1) return;
    const entityManager = Engine.getEntityManager();
    if (!entityManager) return;
    const source = entityManager.getEntity(selectedIds[0]);
    if (!source) return;
    const position = source.getPosition();
    const newEntity = this.spawnAtPosition(source.type, {
      x: position.x + 3,
      y: position.y,
      z: position.z + 3,
    });
    if (newEntity) this.selectEntity(newEntity);
  }

  /**
   * Godot/Unity-style eye toggle: hide or show every selected entity at once.
   */
  private toggleSelectedVisibility(): void {
    const selectedIds = this.selectedIdsForSelection();
    if (selectedIds.length === 0) return;
    const entityManager = Engine.getEntityManager();
    const stateManager = Engine.getStateManagerInstance();
    if (!entityManager || !stateManager) return;
    const entityRenderer = Engine.getEntityRenderer();
    for (const id of selectedIds) {
      const entity = entityManager.getEntity(id);
      if (!entity) continue;
      setInvisible(entity, stateManager, !isInvisible(entity, stateManager));
      entityRenderer?.syncEntity(entity);
    }
    this.refreshEntityList();
  }

  /**
   * UE5-style "snap all selected to grid": rounds each selected entity's
   * position onto a 1 m grid.
   */
  private snapSelectedToGrid(step = 1, entityManager: ReturnType<typeof Engine.getEntityManager> = Engine.getEntityManager()): void {
    const selectedIds = this.selectedIdsForSelection();
    if (selectedIds.length === 0) return;
    if (!entityManager) return;
    for (const id of selectedIds) {
      const entity = entityManager.getEntity(id);
      if (!entity) continue;
      const position = entity.getPosition();
      entity.setPosition({
        x: Math.round(position.x / step) * step,
        y: Math.round(position.y / step) * step,
        z: Math.round(position.z / step) * step,
      });
    }
    this.refreshEntityList();
  }

  /** Godot-style "return to origin": move every selected entity back to the world origin. */
  private resetSelectedPosition(entityManager: ReturnType<typeof Engine.getEntityManager> = Engine.getEntityManager()): void {
    const selectedIds = this.selectedIdsForSelection();
    if (selectedIds.length === 0) return;
    if (!entityManager) return;
    for (const id of selectedIds) {
      const entity = entityManager.getEntity(id);
      if (!entity) continue;
      entity.setPosition({ x: 0, y: 0, z: 0 });
    }
    this.refreshEntityList();
  }

  /** Selected ids via the selection system facade, falling back to `selectedEntity`. */
  private selectedIdsForSelection(): string[] {
    const selectionSystem = Engine.getSelectionSystem();
    return selectionSystem?.getSelectedIds?.() ?? (this.selectedEntity ? [this.selectedEntity.id] : []);
  }

  /**
   * UE5-style persistent snap: turns snap mode on (snapping the selection to
   * the grid), or off; the toggle button is the mode control.
   */
  private toggleSnapMode(entityManager: ReturnType<typeof Engine.getEntityManager> = Engine.getEntityManager()): void {
    this.snapMode = !this.snapMode;
    if (this.snapMode && entityManager) {
      this.snapSelectedToGrid(1, entityManager);
    }
    const btn = this.menuElement?.querySelector('#editor-snap-mode-btn');
    if (btn) btn.textContent = this.snapMode ? 'SNAP MODE: ON' : 'SNAP MODE';
  }

  /**
   * Unity-style COPY: snapshot the selected entities' data (via
   * `Entity.toJSON`, the same shape `PrefabPlacementSystem` uses for its
   * own duplicates) so they can be pasted again.
   */
  private copySelected(entityManager: ReturnType<typeof Engine.getEntityManager> = Engine.getEntityManager()): void {
    const selectedIds = this.selectedIdsForSelection();
    if (selectedIds.length === 0) return;
    if (!entityManager) return;
    this.copiedEntities.length = 0;
    for (const id of selectedIds) {
      const entity = entityManager.getEntity(id);
      if (!entity) continue;
      this.copiedEntities.push(entity.toJSON());
    }
  }

  /**
   * Unity-style PASTE: recreate the copied snapshots as new entities,
   * offset so the duplicates are visible rather than stacked on the
   * originals.
   */
  private pasteSelected(entityManager: ReturnType<typeof Engine.getEntityManager> = Engine.getEntityManager()): void {
    if (!entityManager || this.copiedEntities.length === 0) return;
    const newEntities: Entity[] = [];
    for (const data of this.copiedEntities) {
      const clone = entityManager.createEntityFromData(data);
      if (clone) {
        const position = clone.getPosition();
        clone.setPosition({ x: position.x + 3, y: position.y, z: position.z + 3 });
        newEntities.push(clone);
      }
    }
    this.refreshEntityList();
    if (newEntities.length > 0) this.selectEntity(newEntities[newEntities.length - 1]);
    this.copiedEntities.length = 0;
  }

  /**
   * Editor-level "Level Settings" dialog (Godot-style): readouts for the
   * scene as a whole — entity count, and the save state of the level.
   */
  private openLevelSettings(): void {
    this.closeLevelSettingsRef?.remove();
    const dialog = document.createElement('div');
    dialog.id = 'editor-level-settings';
    dialog.style.cssText =
      'position:absolute;top:80px;left:50%;transform:translateX(-50%);z-index:10003;width:420px;max-width:88%;padding:14px 16px;background:rgba(15,15,15,0.98);border:1px solid rgba(110,110,110,0.35);border-radius:14px;box-shadow:0 0 32px rgba(0,0,0,0.6);display:flex;flex-direction:column;gap:10px;';
    const title = document.createElement('div');
    title.textContent = 'LEVEL SETTINGS';
    title.style.cssText = 'color:#e0e0e0;font-size:12px;letter-spacing:1px;';
    const rows: Array<[string, string]> = [
      ['Entities', String(Engine.getEntityManager()?.getEntities().length ?? 0)],
      ['Snap Mode', this.snapMode ? 'ON' : 'OFF'],
    ];
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;flex-direction:column;gap:4px;';
    for (const [label, value] of rows) {
      const line = document.createElement('div');
      line.textContent = `${label}: ${value}`;
      line.style.cssText = 'font-size:11px;color:#9a9a9a;letter-spacing:0.5px;';
      row.appendChild(line);
    }
    const closeRow = document.createElement('div');
    closeRow.style.cssText = 'display:flex;justify-content:flex-end;';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = 'CLOSE';
    closeBtn.style.cssText =
      'padding:8px 12px;background:rgba(80,80,80,0.12);border:1px solid rgba(100,100,100,0.35);color:#b0b0b0;border-radius:8px;cursor:pointer;font-family:\'Courier New\',Courier,monospace;font-size:11px;';
    closeBtn.addEventListener('click', () => this.closeLevelSettings());
    closeRow.appendChild(closeBtn);
    dialog.append(title, row, closeRow);
    this.menuElement?.appendChild(dialog);
    this.closeLevelSettingsRef = dialog;
  }

  private closeLevelSettings(): void {
    this.closeLevelSettingsRef?.remove();
    this.closeLevelSettingsRef = null;
  }

  /**
   * Open the script authoring panel.
   *
   * Public so a per-entity surface (the inspector's Scripts section) can jump
   * into the authoring editor without duplicating the panel's construction.
   * Every dependency is resolved THROUGH THE ENGINE AT OPEN TIME rather than
   * captured in the constructor, and that is deliberate: `EditorMenu` is built
   * in `EngineBootstrapCore`, while the scripting system and its runtime
   * binding are created later in `bootstrapClientRuntime`. Capturing them here
   * would capture `null` and the panel would report "scripting unavailable"
   * forever — the "constructed is not wired" shape with the constructor as the
   * culprit.
   */
  openScriptEditor(): void {
    if (!this.scriptLibrary) this.scriptLibrary = new ScriptLibrary();

    if (!this.scriptEditorPanel) {
      this.scriptEditorPanel = new ScriptEditorPanel({
        library: this.scriptLibrary,
        getScriptingSystem: () => {
          const systems = Engine.getSystemContext()?.systems as Record<string, unknown> | undefined;
          return (systems?.['scriptingSystem'] as ScriptingSystem | undefined) ?? null;
        },
        getEntityManager: () => Engine.getEntityManager(),
        getBinding: () => {
          const systems = Engine.getSystemContext()?.systems as Record<string, unknown> | undefined;
          return (systems?.['scriptRuntimeBinding'] as ScriptRuntimeBinding | undefined) ?? null;
        },
        getSelectedIds: () => this.selectedIdsForSelection(),
        onReport: (level, message) => {
          if (level === 'error') editorError(`[ScriptEditor] ${message}`);
          else if (level === 'warn') editorWarn(`[ScriptEditor] ${message}`);
          else editorInfo(`[ScriptEditor] ${message}`);
        },
      });
    }
    this.scriptEditorPanel.open();
  }

  /** The live script panel, or null when it has never been opened. */
  getScriptEditorPanel(): ScriptEditorPanel | null {
    return this.scriptEditorPanel;
  }

  /**
   * Load dialog: one row per saved level (from `getSavedLevelNames`), load on
   * click. Destroys itself when closed; an empty list shows a hint row.
   */
  private openLoadDialog(): void {
    this.closeLoadDialog();
    const names = getSavedLevelNames();
    const dialog = document.createElement('div');
    dialog.id = 'editor-load-dialog';
    dialog.style.cssText =
      'position:absolute;top:80px;left:50%;transform:translateX(-50%);z-index:10003;width:460px;max-width:88%;padding:14px 16px;background:rgba(15,15,15,0.98);border:1px solid rgba(110,110,110,0.35);border-radius:14px;box-shadow:0 0 32px rgba(0,0,0,0.6);display:flex;flex-direction:column;gap:10px;';
    const title = document.createElement('div');
    title.textContent = 'LOAD LEVEL';
    title.style.cssText = 'color:#e0e0e0;font-size:12px;letter-spacing:1px;';
    dialog.appendChild(title);
    const list = document.createElement('div');
    list.style.cssText =
      'display:flex;flex-direction:column;gap:4px;background:#111111;border:1px solid rgba(80,80,80,0.4);border-radius:8px;padding:6px;max-height:300px;overflow-y:auto;';
    if (names.length === 0) {
      const empty = document.createElement('div');
      empty.textContent = 'No saved levels.';
      empty.style.cssText = 'color:#505050;font-size:11px;';
      list.appendChild(empty);
    } else {
      for (const name of names) {
        const row = document.createElement('button');
        row.type = 'button';
        row.textContent = name;
        row.style.cssText =
          'text-align:left;padding:6px 10px;background:transparent;color:#c0c0c0;border:1px solid rgba(80,80,80,0.25);border-radius:6px;cursor:pointer;font-family:\'Courier New\',Courier,monospace;font-size:11px;';
        row.addEventListener('click', () => {
          this.loadSavedLevel(name);
          this.closeLoadDialog();
        });
        list.appendChild(row);
      }
    }
    const closeRow = document.createElement('div');
    closeRow.style.cssText = 'display:flex;justify-content:flex-end;';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = 'CANCEL';
    closeBtn.style.cssText =
      'padding:8px 12px;background:rgba(80,80,80,0.12);border:1px solid rgba(100,100,100,0.35);color:#b0b0b0;border-radius:8px;cursor:pointer;font-family:\'Courier New\',Courier,monospace;font-size:11px;';
    closeBtn.addEventListener('click', () => this.closeLoadDialog());
    closeRow.appendChild(closeBtn);
    dialog.append(list, closeRow);
    this.menuElement?.appendChild(dialog);
    this.closeLoadDialogRef = dialog;
  }

  private closeLoadDialog(): void {
    this.closeLoadDialogRef?.remove();
    this.closeLoadDialogRef = null;
  }

  private loadSavedLevel(name: string): void {
    const ok = loadLevelFromStorage(name);
    this.selectedEntity = null;
    this.updatePropertiesPanel();
    this.refreshEntityList();
    if (ok && this.config.enableLogging) {
      editorLog(`[EditorMenu] Loaded level: ${name}`);
    }
  }

  /**
   * Delete entity
   */
  private deleteEntity(entity: Entity): void {
    const entityManager = Engine.getEntityManager();

    if (!entityManager) return;

    // Notify network layer before destroying
    if (this._onEntityRemoved) {
      this._onEntityRemoved(entity.id);
    }

    if (this.selectedEntity?.id === entity.id) {
      Engine.getGizmoSystem()?.detachEntity();
    }

    const removed = this._onEntityRemoveRequest
      ? this._onEntityRemoveRequest(entity)
      : entityManager.destroyEntity(entity);
    if (!removed) return;

    this.selectedEntity = null;
    this.updatePropertiesPanel();
    this.refreshEntityList();

    if (this.config.enableLogging) {
      editorLog(`[EditorMenu] Deleted entity: ${entity.id}`);
    }
  }

  /**
   * Clear all entities
   */
  private clearAll(): void {
    const entityManager = Engine.getEntityManager();

    if (!entityManager) return;

    Engine.getGizmoSystem()?.detachEntity();

    const entities = entityManager.getEntities().filter((entity: Entity) => this.isEditableSceneEntity(entity));
    entities.forEach((entity: Entity) => {
      this._onEntityRemoved?.(entity.id);
      const removed = this._onEntityRemoveRequest
        ? this._onEntityRemoveRequest(entity)
        : entityManager.destroyEntity(entity);
      if (!removed && this.config.enableLogging) {
        editorWarn(`[EditorMenu] Failed to remove entity during clearAll: ${entity.id}`);
      }
    });

    this.selectedEntity = null;
    this.updatePropertiesPanel();
    this.refreshEntityList();
  }

  /**
   * Refresh entity list in UI
   */
  private refreshEntityList(): void {
    const entityManager = Engine.getEntityManager();
    const itemsContainer = this.menuElement!.querySelector('#editor-entity-items');

    if (!itemsContainer || !entityManager) return;

    const query = this.entitySearchFilter.trim().toLowerCase();

    const sceneObjects = entityManager
      .getEntities()
      .filter((e: Entity) => this.isEditableSceneEntity(e))
      .filter((e: Entity) => {
        if (!query) return true;
        const haystack = `${e.id} ${e.type} ${e.getComponent('prefab')?.data?.prefabName ?? ''}`.toLowerCase();
        return haystack.includes(query);
      });

    const playerEntities = entityManager
      .getEntities()
      .filter((e: Entity) => this.isPlayerEntity(e))
      .filter((e: Entity) => {
        if (!query) return true;
        const haystack = `${e.id} ${e.type} ${e.getComponent('prefab')?.data?.prefabName ?? ''}`.toLowerCase();
        return haystack.includes(query);
      });

    if (sceneObjects.length === 0 && playerEntities.length === 0) {
      itemsContainer.innerHTML = query
        ? '<div style="color:#505050;font-size:11px;">No matching entities</div>'
        : '<div style="color:#505050;font-size:11px;">No scene objects</div>';
      return;
    }

    const renderItem = (entity: Entity, labelPrefix: string, accentColor: string): string => {
      const isSelected = this.selectedEntity?.id === entity.id;
      const bg = isSelected ? `rgba(${accentColor},0.15)` : 'transparent';
      const border = isSelected ? `rgba(${accentColor},0.5)` : `rgba(${accentColor},0.2)`;
      const color = isSelected ? '#c0c0c0' : '#909090';
      const prefabName = entity.getComponent('prefab')?.data?.prefabName as string | undefined;
      const subtitle = prefabName ? `PREFAB · ${prefabName}` : entity.type;
      return `
        <div
          class="editor-entity-item"
          data-entity-id="${entity.id}"
          style="
            background: ${bg};
            border: 1px solid ${border};
            padding: 5px 8px;
            margin-bottom: 5px;
            cursor: pointer;
            font-size: 11px;
            color: ${color};
            letter-spacing: 0.5px;
            word-break: break-all;
          "
        >
          <div>${labelPrefix}${this.getEntityDisplayName(entity)}</div>
          <div style="font-size:9px;color:#585858;margin-top:2px;letter-spacing:0.6px;">${subtitle}</div>
        </div>
      `;
    };

    let html = '';
    if (playerEntities.length > 0) {
      html += `<div style="color:#5a8a50;font-size:9px;letter-spacing:1px;margin-bottom:4px;margin-top:2px;">PLAYERS</div>`;
      html += playerEntities.map((e) => renderItem(e, '', '80,180,80')).join('');
    }
    if (sceneObjects.length > 0) {
      if (playerEntities.length > 0) {
        html += `<div style="color:#707070;font-size:9px;letter-spacing:1px;margin-bottom:4px;margin-top:8px;">SCENE OBJECTS</div>`;
      }
      html += sceneObjects.map((e) => renderItem(e, '', '100,100,100')).join('');
    }

    itemsContainer.innerHTML = html;

    // Attach click listeners
    itemsContainer.querySelectorAll('.editor-entity-item').forEach((item) => {
      item.addEventListener('click', () => {
        const entityId = (item as HTMLElement).getAttribute('data-entity-id');
        if (entityId) {
          const entity = entityManager!.getEntity(entityId);
          if (entity) {
            this.selectEntity(entity);
          }
        }
      });
    });
  }

  /**
   * Update properties panel
   */
  private updatePropertiesPanel(): void {
    const propertiesContent = this.menuElement!.querySelector('#editor-properties-content');
    const transformSystem = Engine.getTransformSystem();
    const stateManager = Engine.getStateManagerInstance();

    if (!propertiesContent || !this.selectedEntity || !transformSystem || !stateManager) {
      propertiesContent!.innerHTML = '<div style="color:#505050;font-size:11px;">Select an entity</div>';
      return;
    }

    const entity = this.selectedEntity;
    const transform = transformSystem.getTransform(entity);
    const isPlayer = entity.type === 'LocalPlayer' || entity.type === 'RemotePlayer';
    const prefabName = entity.getComponent('prefab')?.data?.prefabName as string | undefined;
    const prefabTags = entity.getComponent('prefab')?.data?.tags as string[] | undefined;

    const deleteBtn = this.menuElement!.querySelector('#editor-delete-btn') as HTMLElement;
    deleteBtn.style.opacity = isPlayer ? '0.4' : '1';
    deleteBtn.style.cursor = isPlayer ? 'default' : 'pointer';
    deleteBtn.style.pointerEvents = isPlayer ? 'none' : 'auto';

    const renderData = entity.getComponent('render')?.data as { meshType?: string; color?: number } | undefined;
    const currentMeshType = renderData?.meshType ?? 'capsule';
    const currentColorHex = renderData?.color != null
      ? '#' + renderData.color.toString(16).padStart(6, '0')
      : (isPlayer ? '#ffff00' : '#ffffff');
    const sceneGraph = Engine.getSceneGraph();
    const hierarchyPath = sceneGraph ? sceneGraph.getHierarchyPath(entity.id) : [entity.id];
    const parentId = sceneGraph?.getParent(entity.id) ?? null;

    const inputStyle = `
      width:100%;box-sizing:border-box;padding:4px 6px;
      background:#111111;color:#c0c0c0;
      border:1px solid rgba(80,80,80,0.45);
      font-family:'Courier New',Courier,monospace;font-size:11px;
      outline:none;
      -moz-appearance:textfield;
    `;

    const nameSection = isPlayer ? '' : (() => {
      const currentName = this.getEntityDisplayName(entity);
      return `
        <div style="padding-top:10px;border-top:1px solid rgba(80,80,80,0.3);">
          <div style="color:#909090;font-size:10px;letter-spacing:1px;margin-bottom:6px;">NAME</div>
          <input type="text" id="editor-entity-name" value="${currentName}" style="${inputStyle}">
        </div>
      `;
    })();

    const lockSection = isPlayer ? '' : (() => {
      const lockedComponent = entity.getComponent('locked');
      const isLocked = lockedComponent?.data?.immovable === true;
      return `
        <div style="padding-top:10px;border-top:1px solid rgba(80,80,80,0.3);">
          <div style="color:#909090;font-size:10px;letter-spacing:1px;margin-bottom:6px;">LOCK</div>
          <label style="display:flex;align-items:center;gap:8px;margin:4px 0;cursor:pointer;">
            <input type="checkbox" ${isLocked ? 'checked' : ''} class="editor-attr-locked" style="accent-color:#a0a0a0;cursor:pointer;">
            <span style="font-size:10px;color:${isLocked ? '#90e090' : '#c0c0c0'};">Transform Locked (immovable)</span>
          </label>
        </div>
      `;
    })();

    const attributesSection = isPlayer ? '' : (() => {
      const attributes = getEntityAttributes(entity, stateManager);
      return `
        <div style="padding-top:10px;border-top:1px solid rgba(80,80,80,0.3);">
          <div style="color:#909090;font-size:10px;letter-spacing:1px;margin-bottom:6px;">ATTRIBUTES</div>
          <label style="display:flex;align-items:center;gap:8px;margin:4px 0;cursor:pointer;">
            <input type="checkbox" ${attributes.hasHitbox ? 'checked' : ''} class="editor-attr-hitbox" style="accent-color:#a0a0a0;cursor:pointer;">
            <span>Hitbox</span>
          </label>
          <label style="display:flex;align-items:center;gap:8px;margin:4px 0;cursor:pointer;">
            <input type="checkbox" ${attributes.isScriptGate ? 'checked' : ''} class="editor-attr-gate" style="accent-color:#a0a0a0;cursor:pointer;">
            <span>Script Gate</span>
          </label>
          <label style="display:flex;align-items:center;gap:8px;margin:4px 0;cursor:pointer;">
            <input type="checkbox" ${attributes.isInvisible ? 'checked' : ''} class="editor-attr-invisible" style="accent-color:#a0a0a0;cursor:pointer;">
            <span>Invisible</span>
          </label>
        </div>
      `;
    })();

    const appearanceSection = isPlayer ? `
      <div style="padding-top:10px;border-top:1px solid rgba(80,80,80,0.3);">
        <div style="color:#909090;font-size:10px;letter-spacing:1px;margin-bottom:8px;">APPEARANCE</div>
        <div style="margin-bottom:8px;">
          <div style="color:#727272;font-size:10px;margin-bottom:4px;">Model</div>
          <select id="editor-player-model" style="width:100%;background:#111111;color:#c0c0c0;border:1px solid rgba(80,80,80,0.45);padding:4px 6px;font-family:'Courier New',Courier,monospace;font-size:11px;cursor:pointer;">
            <option value="capsule" ${currentMeshType === 'capsule' ? 'selected' : ''}>CAPSULE (pill)</option>
            <option value="sphere" ${currentMeshType === 'sphere' ? 'selected' : ''}>SPHERE</option>
            <option value="box" ${currentMeshType === 'box' ? 'selected' : ''}>BOX</option>
          </select>
        </div>
        <div style="margin-bottom:10px;">
          <div style="color:#727272;font-size:10px;margin-bottom:4px;">Color</div>
          <input type="color" id="editor-player-color" value="${currentColorHex}" style="width:100%;height:28px;border:1px solid rgba(80,80,80,0.45);background:#111111;cursor:pointer;padding:2px;">
        </div>
        <button id="editor-apply-appearance" style="width:100%;padding:7px;background:rgba(80,160,80,0.12);color:#90e090;border:1px solid rgba(80,160,80,0.35);font-family:'Courier New',Courier,monospace;font-size:11px;letter-spacing:1px;cursor:pointer;">APPLY</button>
      </div>
    ` : '';

    const vecRow = (label: string, x: number, y: number, z: number, idPrefix: string) => `
      <div style="margin-bottom:10px;">
        <div style="color:#606060;font-size:9px;letter-spacing:2px;margin-bottom:6px;">${label}</div>
        <div style="display:grid;grid-template-columns:16px 1fr 16px 1fr 16px 1fr;align-items:center;gap:4px;">
          <span style="color:#909090;font-size:10px;">X</span>
          <input type="number" step="0.1" id="${idPrefix}_x" value="${x.toFixed(3)}" style="${inputStyle}">
          <span style="color:#909090;font-size:10px;">Y</span>
          <input type="number" step="0.1" id="${idPrefix}_y" value="${y.toFixed(3)}" style="${inputStyle}">
          <span style="color:#909090;font-size:10px;">Z</span>
          <input type="number" step="0.1" id="${idPrefix}_z" value="${z.toFixed(3)}" style="${inputStyle}">
        </div>
      </div>
    `;

    const scaleVec = transform.scale ?? { x: 1, y: 1, z: 1 };

    propertiesContent.innerHTML = `
      <style>
        .ep-num::-webkit-inner-spin-button,.ep-num::-webkit-outer-spin-button{opacity:0.4;}
        .ep-num:focus{border-color:rgba(120,120,120,0.6)!important;}
      </style>
      <div style="font-size:11px;color:#909090;">
        <div style="margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid rgba(60,60,60,0.5);">
          <div style="color:#c0c0c0;letter-spacing:1px;">${this.getEntityDisplayName(entity)}</div>
          <div style="color:#727272;font-size:9px;margin-top:3px;letter-spacing:1px;">${isPlayer ? 'RUNTIME PLAYER' : prefabName ? 'PREFAB INSTANCE' : 'EDITOR OBJECT'}</div>
          <div style="color:#484848;font-size:9px;margin-top:2px;word-break:break-all;">${entity.id}</div>
        </div>

        ${nameSection}

        ${lockSection}

        ${prefabName ? `
          <div style="margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid rgba(60,60,60,0.5);">
            <div style="color:#909090;font-size:10px;letter-spacing:1px;margin-bottom:4px;">PREFAB</div>
            <div style="color:#c0c0c0;font-size:11px;">${prefabName}</div>
            <div style="color:#727272;font-size:9px;margin-top:4px;line-height:1.5;">${prefabTags?.length ? prefabTags.join(' · ') : 'No prefab tags'}</div>
          </div>
        ` : ''}

        ${vecRow('POSITION', transform.position.x, transform.position.y, transform.position.z, 'ep_pos')}
        ${vecRow('ROTATION  (rad)', transform.rotation.x, transform.rotation.y, transform.rotation.z, 'ep_rot')}
        ${vecRow('SCALE', scaleVec.x, scaleVec.y, scaleVec.z, 'ep_scl')}

        <div style="margin-bottom:10px;padding-top:10px;border-top:1px solid rgba(80,80,80,0.3);">
          <div style="color:#909090;font-size:10px;letter-spacing:1px;margin-bottom:6px;">HIERARCHY</div>
          <div style="color:#727272;font-size:10px;line-height:1.6;word-break:break-all;">${hierarchyPath.join(' → ')}</div>
          ${parentId ? '<button id="editor-unparent-btn" style="margin-top:8px;width:100%;padding:6px;background:rgba(110,110,180,0.1);color:#b8c8ff;border:1px solid rgba(110,110,180,0.35);font-family:\'Courier New\',Courier,monospace;font-size:11px;letter-spacing:1px;cursor:pointer;">UNPARENT</button>' : ''}
        </div>

        ${attributesSection}
        ${appearanceSection}

        <!-- trigger & script testing panel -->
        <div style="margin-bottom:10px;padding-top:10px;border-top:1px solid rgba(80,80,80,0.3);">
          <div style="color:#909090;font-size:10px;letter-spacing:1px;margin-bottom:8px;">TRIGGER &amp; SCRIPT</div>
          <div style="margin-bottom:8px;">
            <div style="color:#727272;font-size:9px;margin-bottom:4px;">Trigger Type</div>
            <select id="ep_trigger_type" style="width:100%;background:#111111;color:#c0c0c0;border:1px solid rgba(80,80,80,0.45);padding:4px 6px;font-family:'Courier New',Courier,monospace;font-size:11px;">
              <option value="none">None</option>
              <option value="KillZone">Kill Zone</option>
              <option value="Checkpoint">Checkpoint</option>
              <option value="JumpPad">Jump Pad</option>
              <option value="CustomEvent">Custom Event</option>
            </select>
          </div>
          <div style="margin-bottom:8px;">
            <div style="color:#727272;font-size:9px;margin-bottom:4px;">Custom Event</div>
            <input id="ep_trigger_event" type="text" placeholder="e.g. door.open" style="width:100%;background:#111111;color:#c0c0c0;border:1px solid rgba(80,80,80,0.45);padding:4px 6px;font-family:'Courier New',Courier,monospace;font-size:11px;">
          </div>
          <label style="display:flex;align-items:center;gap:8px;margin:4px 0;cursor:pointer;">
            <input type="checkbox" id="ep_trigger_enabled" style="accent-color:#a0a0a0;cursor:pointer;">
            <span style="font-size:10px;color:#c0c0c0;">Enabled</span>
          </label>
          <div style="display:flex;gap:6px;margin-top:8px;">
            <button id="ep_trigger_add" style="flex:1;padding:6px;background:rgba(80,160,80,0.12);color:#90e090;border:1px solid rgba(80,160,80,0.35);font-family:'Courier New',Courier,monospace;font-size:11px;cursor:pointer;">ADD TRIGGER</button>
            <button id="ep_trigger_remove" style="flex:1;padding:6px;background:rgba(160,80,80,0.12);color:#e09090;border:1px solid rgba(160,80,80,0.35);font-family:'Courier New',Courier,monospace;font-size:11px;cursor:pointer;">REMOVE</button>
          </div>
          <div style="margin-top:10px;padding-top:8px;border-top:1px solid rgba(80,80,80,0.3);">
            <div style="color:#909090;font-size:10px;letter-spacing:1px;margin-bottom:6px;">SCRIPT</div>
            <select id="ep_script_template" style="width:100%;background:#111111;color:#c0c0c0;border:1px solid rgba(80,80,80,0.45);padding:4px 6px;font-family:'Courier New',Courier,monospace;font-size:11px;">
              <option value="">-- attach script --</option>
              <option value="kill">Kill on touch</option>
              <option value="spin">Spin continuously</option>
              <option value="message">Log on enter</option>
            </select>
            <button id="ep_script_detach" style="margin-top:6px;width:100%;padding:6px;background:rgba(120,120,120,0.12);color:#b0b0b0;border:1px solid rgba(120,120,120,0.35);font-family:'Courier New',Courier,monospace;font-size:11px;cursor:pointer;">DETACH SCRIPTS</button>
            <div id="ep_script_status" style="font-size:9px;color:#727272;margin-top:4px;">No script attached</div>
          </div>
        </div>
      </div>
    `;

    // Add ep-num class to all number inputs for CSS targeting
    propertiesContent.querySelectorAll<HTMLInputElement>('input[type=number]').forEach(inp => inp.classList.add('ep-num'));

    // Helper: apply transform update and push to renderer
    const applyTransform = (): void => {
      const before = {
        position: { ...entity.getPosition() },
        rotation: { ...entity.getRotation() },
        scale: { ...entity.getScale() },
      };
      const readNum = (id: string, fallback: number): number => {
        const el = propertiesContent.querySelector(`#${id}`) as HTMLInputElement | null;
        if (!el) return fallback;
        const v = parseFloat(el.value);
        return Number.isFinite(v) ? v : fallback;
      };
      const px = readNum('ep_pos_x', entity.getPosition().x);
      const py = readNum('ep_pos_y', entity.getPosition().y);
      const pz = readNum('ep_pos_z', entity.getPosition().z);
      const rx = readNum('ep_rot_x', entity.getRotation().x);
      const ry = readNum('ep_rot_y', entity.getRotation().y);
      const rz = readNum('ep_rot_z', entity.getRotation().z);
      const sx = readNum('ep_scl_x', entity.getScale().x);
      const sy = readNum('ep_scl_y', entity.getScale().y);
      const sz = readNum('ep_scl_z', entity.getScale().z);
      entity.setPosition({ x: px, y: py, z: pz });
      entity.setRotation({ x: rx, y: ry, z: rz });
      entity.setScale({ x: sx, y: sy, z: sz });
      // Immediately update the mesh without waiting for the game loop
      const er = Engine.getEntityRenderer();
      const mesh = er?.getMeshForEntity(entity.id) as any;
      if (mesh) {
        mesh.position.set(px, py, pz);
        mesh.rotation.set(rx, ry, rz);
        mesh.scale.set(sx, sy, sz);
      }
      // Also sync gizmo position if this entity is selected
      if (this.selectedEntity?.id === entity.id) {
        Engine.getGizmoSystem()?.attachEntity(entity);
      }

      this._onTransformApplied?.({
        id: entity.id,
        before,
        after: {
          position: entity.getPosition(),
          rotation: entity.getRotation(),
          scale: entity.getScale(),
        },
      });
    };

    propertiesContent.querySelectorAll<HTMLInputElement>('input[type=number]').forEach(inp => {
      inp.addEventListener('change', applyTransform);
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') applyTransform(); });
    });

    // Attach attribute change listeners (non-player only)
    if (!isPlayer) {
      const hitboxCheckbox = propertiesContent.querySelector('.editor-attr-hitbox') as HTMLInputElement | null;
      const gateCheckbox = propertiesContent.querySelector('.editor-attr-gate') as HTMLInputElement | null;
      const invisibleCheckbox = propertiesContent.querySelector('.editor-attr-invisible') as HTMLInputElement | null;

      hitboxCheckbox?.addEventListener('change', () => {
        if (!hitboxCheckbox) return;
        setHitbox(entity, stateManager, hitboxCheckbox.checked);
      });

      gateCheckbox?.addEventListener('change', () => {
        if (!gateCheckbox) return;
        setScriptGate(entity, stateManager, gateCheckbox.checked);
      });

      invisibleCheckbox?.addEventListener('change', () => {
        if (!invisibleCheckbox) return;
        setInvisible(entity, stateManager, invisibleCheckbox.checked);
        const entityRenderer = Engine.getEntityRenderer();
        if (entityRenderer) {
          entityRenderer.syncEntity(entity);
        }
      });
    }

    // Rename input (non-player entities only)
    if (!isPlayer) {
      const nameInput = propertiesContent.querySelector('#editor-entity-name') as HTMLInputElement | null;
      if (nameInput) {
        const currentName = this.getEntityDisplayName(entity);
        const commitName = (): void => {
          const value = nameInput.value.trim();
          if (!value || value === currentName) return;
          gameBus.emit('EDITOR_RENAME_ENTITY_REQUESTED', {
            entityId: entity.id,
            newName: value,
            timestamp: Engine.time.now(),
          });
        };
        nameInput.addEventListener('change', commitName);
        nameInput.addEventListener('blur', commitName);
        nameInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); commitName(); }
          if (e.key === 'Escape') { e.preventDefault(); nameInput.value = currentName; nameInput.blur(); }
        });
      }
    }

    // Lock toggle (non-player entities only)
    if (!isPlayer) {
      const lockCheckbox = propertiesContent.querySelector('.editor-attr-locked') as HTMLInputElement | null;
      if (lockCheckbox) {
        const currentLocked = entity.getComponent('locked')?.data?.immovable === true;
        lockCheckbox.checked = currentLocked;
        lockCheckbox.addEventListener('change', () => {
          const nextLocked = lockCheckbox.checked;
          if (nextLocked) {
            entity.addComponent({ name: 'locked', data: { immovable: true } });
          } else {
            entity.removeComponent('locked');
          }
          entity.touch();
          const er = Engine.getEntityRenderer();
          if (er) er.syncEntity(entity);
          Engine.getGizmoSystem()?.updateGizmoVisuals();
        });
      }
    }

    // Attach appearance apply listener (player only)
    if (isPlayer) {
      const applyBtn = propertiesContent.querySelector('#editor-apply-appearance') as HTMLButtonElement;
      applyBtn?.addEventListener('click', () => {
        const colorInput = propertiesContent.querySelector('#editor-player-color') as HTMLInputElement;
        const colorHex = colorInput?.value ?? '#ffff00';
        const colorNum = parseInt(colorHex.replace('#', ''), 16);

        // Write to the canonical StateManager appearance path so that
        // PlayerModelSystem's subscription rebuilds the avatar and the
        // change propagates to multiplayer peers via PLAYER_APPEARANCE_CHANGED.
        // Never manipulate the render component directly for a player entity.
        const sm = Engine.getStateManagerInstance();
        if (sm) {
          const existing = (sm.get('player.local.appearance') ?? {}) as Record<string, unknown>;
          sm.set('player.local.appearance', { ...existing, bodyColor: colorNum });
        }
      });
    }

    const unparentBtn = propertiesContent.querySelector('#editor-unparent-btn') as HTMLButtonElement | null;
    unparentBtn?.addEventListener('click', () => {
      const sg = Engine.getSceneGraph();
      if (!sg) return;
      sg.reparent(entity.id, undefined);
      this.refreshSelectedEntity();
      Engine.getGizmoSystem()?.attachEntity(entity);
    });

    // ─── Trigger & Script testing panel wiring ───
    const triggerVolume = entity.getComponent('triggerVolume')?.data as {
      triggerType?: string; customEvent?: string; enabled?: boolean; impulse?: number;
    } | undefined;
    const typeSelect = propertiesContent.querySelector('#ep_trigger_type') as HTMLSelectElement | null;
    const eventInput = propertiesContent.querySelector('#ep_trigger_event') as HTMLInputElement | null;
    const enabledCheckbox = propertiesContent.querySelector('#ep_trigger_enabled') as HTMLInputElement | null;
    const addBtn = propertiesContent.querySelector('#ep_trigger_add') as HTMLButtonElement | null;
    const removeBtn = propertiesContent.querySelector('#ep_trigger_remove') as HTMLButtonElement | null;
    const scriptSelect = propertiesContent.querySelector('#ep_script_template') as HTMLSelectElement | null;
    const detachBtn = propertiesContent.querySelector('#ep_script_detach') as HTMLButtonElement | null;
    const statusEl = propertiesContent.querySelector('#ep_script_status') as HTMLDivElement | null;

    if (typeSelect) {
      typeSelect.value = triggerVolume?.triggerType ?? 'none';
      typeSelect.addEventListener('change', () => {
        gameBus.emit('EDITOR_UPDATE_COMPONENT', {
          entityId: entity.id, componentName: 'triggerVolume', path: ['triggerType'],
          value: typeSelect.value, source: 'editor_inspector', timestamp: Engine.time.now(),
        });
      });
    }
    if (eventInput) {
      eventInput.value = triggerVolume?.customEvent ?? '';
      eventInput.addEventListener('change', () => {
        gameBus.emit('EDITOR_UPDATE_COMPONENT', {
          entityId: entity.id, componentName: 'triggerVolume', path: ['customEvent'],
          value: eventInput.value, source: 'editor_inspector', timestamp: Engine.time.now(),
        });
      });
    }
    if (enabledCheckbox) {
      enabledCheckbox.checked = triggerVolume?.enabled !== false;
      enabledCheckbox.addEventListener('change', () => {
        gameBus.emit('EDITOR_UPDATE_COMPONENT', {
          entityId: entity.id, componentName: 'triggerVolume', path: ['enabled'],
          value: enabledCheckbox.checked, source: 'editor_inspector', timestamp: Engine.time.now(),
        });
      });
    }
    if (addBtn) {
      addBtn.addEventListener('click', () => {
        // Ensure a trigger collider exists so the volume actually overlaps.
        if (!entity.getComponent('collider')) {
          entity.addComponent({
            name: 'collider',
            data: {
              type: 'collider', shape: 'box',
              size: { width: 1, height: 1, depth: 1 },
              offset: { x: 0, y: 0, z: 0 },
              isTrigger: true, isStatic: true, layer: 'trigger',
            },
          });
        }
        const tvData = {
          ...(triggerVolume ?? {}),
          triggerType: typeSelect?.value ?? 'CustomEvent',
          customEvent: eventInput?.value ?? 'trigger.custom',
          enabled: enabledCheckbox?.checked !== false,
        };
        entity.addComponent({ name: 'triggerVolume', data: tvData });
        entity.touch();
        const physics = Engine.getSystemContext()?.systems?.physicsSystem as {
          addBody?: (id: string, cfg: unknown) => void;
        } | undefined;
        const colliderData = entity.getComponent('collider')?.data as {
          size?: { width?: number; height?: number; depth?: number };
        } | undefined;
        const size = colliderData?.size ?? {};
        physics?.addBody?.(entity.id, {
          shape: 'aabb',
          halfExtents: {
            x: Math.max(0.005, Number(size.width ?? 1) * 0.5),
            y: Math.max(0.005, Number(size.height ?? 1) * 0.5),
            z: Math.max(0.005, Number(size.depth ?? 1) * 0.5),
          },
          layer: 'trigger', isStatic: true, isTrigger: true, isSensor: true,
        });
        this.updatePropertiesPanel();
      });
    }
    if (removeBtn) {
      removeBtn.addEventListener('click', () => {
        entity.removeComponent('triggerVolume');
        entity.removeComponent('collider');
        entity.touch();
        const physics = Engine.getSystemContext()?.systems?.physicsSystem as {
          removeBody?: (id: string) => void;
        } | undefined;
        physics?.removeBody?.(entity.id);
        this.updatePropertiesPanel();
      });
    }
    const scripting = Engine.getSystemContext()?.systems?.scriptingSystem as {
      attach?: (id: string, script: unknown) => string;
      detachAll?: (id: string) => void;
    } | undefined;
    const templates: Record<string, unknown> = {
      kill: { onHit: (api: unknown) => { (api as { destroySelf: () => void }).destroySelf?.(); } },
      message: { onEvent: (api: unknown, event: string) => { (api as { setState: (k: string, v: unknown) => void }).setState?.('lastEvent', event); } },
      spawn: { onEvent: (api: unknown, event: string) => {
        if (event === 'trigger.enter') { (api as { spawnObject: (d: unknown) => void }).spawnObject?.({ name: 'debug_fireball' }); }
      } },
    };
    if (scriptSelect) {
      scriptSelect.addEventListener('change', () => {
        const key = scriptSelect.value;
        if (!key || !scripting?.attach) return;
        const script = templates[key];
        if (!script) return;
        scripting.attach(entity.id, script as never);
        entity.addComponent({ name: 'objectBehavior', data: { type: 'objectBehavior', effects: [] } });
        entity.touch();
        if (statusEl) statusEl.textContent = `Script attached: ${key}`;
        scriptSelect.value = '';
        this.updatePropertiesPanel();
      });
    }
    if (detachBtn) {
      detachBtn.addEventListener('click', () => {
        scripting?.detachAll?.(entity.id);
        entity.removeComponent('objectBehavior');
        entity.touch();
        if (statusEl) statusEl.textContent = 'No script attached';
        this.updatePropertiesPanel();
      });
    }
    if (statusEl) {
      statusEl.textContent = entity.getComponent('objectBehavior') ? 'Script attached' : 'No script attached';
    }
  }

  /**
   * Destroy editor menu and clean all listeners.
   */
  destroy(): void {
    if (this._keyHandler) {
      window.removeEventListener('keydown', this._keyHandler);
      this._keyHandler = null;
    }
    // Release every deferred teardown registered during setup (drag/drop
    // window listeners, preview subscriptions, etc.).
    this.destroyFns.forEach((fn) => fn());
    this.destroyFns = [];
    // Dispose shared preview renderer + per-entry three.js resources so a
    // destroy cannot leak geometries, materials, the renderer canvas, or the
    // animation frame across panel open/close cycles.
    this.disposePreviewRenderers();
    this.closePanelDispose?.();
    // The script editor owns a document-level key capture; a destroy that skips
    // it leaves a listener swallowing every keystroke in the game.
    this.scriptEditorPanel?.destroy();
    this.scriptEditorPanel = null;
    if (this.menuElement && this.menuElement.parentElement) {
      this.menuElement.parentElement.removeChild(this.menuElement);
      this.menuElement = null;
    }
  }

  /**
   * Log current selected entity info
   */
  getSelectedEntity(): Entity | null {
    return this.selectedEntity;
  }
}
