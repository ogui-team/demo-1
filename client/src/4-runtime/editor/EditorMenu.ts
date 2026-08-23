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
import * as Engine from '../../0-foundation/foundation/Engine';
import { Entity, getEntityAttributes, setHitbox, setScriptGate, setInvisible } from '@engine/1-kernel/core/public-api';
import { disposePreviewRenderers, startPreviewLoop, createPreviewRenderer } from './EditorMenuPreview';
import { renderSpawnCatalog } from './EditorMenuSpawnCatalog';
import { renderEntityList } from './EditorMenuEntityList';
import { renderPropertiesPanel } from './EditorMenuPropertiesPanel';
import { initializeBuiltinSpawnEntries } from './EditorMenuSpawnDefinitions';
import { spawnPrimitive, spawnItemPickup, spawnDust2Template, buildPrimitiveSpawnRequest, spawnEditorEntry, finalizeSpawnedEditorEntity } from './EditorMenuSpawnService';
import { createEditorMenuUI, attachEditorMenuEventListeners } from './EditorMenuUI';
import type { SpawnLibraryMetadata } from '../ui/SpawnLibraryMetadata';
import { ClientWorldRuntimeCoordinator } from '../runtime/coordinators/ClientWorldRuntimeCoordinator';

export interface EditorMenuConfig {
  container?: HTMLElement;
  hotkey?: string;
  enableLogging?: boolean;
}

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
  private menuElement: HTMLElement | null = null;
  private containerElement: HTMLElement;
  private selectedEntity: Entity | null = null;
  private selectedSpawnCategory: string = 'All';
  private _keyHandler: ((event: KeyboardEvent) => void) | null = null;
  private config: Required<EditorMenuConfig>;
  private builtinSpawnEntries: EditorSpawnEntry[] = [];
  private librarySpawnEntries: EditorSpawnEntry[] = [];
  private closePanelDispose: (() => void) | null = null;
  private previewRenderers = new Map<string, {
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    objectRoot: THREE.Group;
    canvas: HTMLCanvasElement;
  }>;
  private previewRendererCanvas: HTMLCanvasElement | null = null;
  private previewRenderer: THREE.WebGLRenderer | null = null;
  private previewAnimationHandle: number | null = null;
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
  private worldRuntime: ClientWorldRuntimeCoordinator | null = null;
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

  setOnEntityPlaced(cb: (data: { id: string; entityType: string; position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number }; renderData: any }) => void): void {
    this._onEntityPlaced = cb;
  }

  setOnEntityRemoved(cb: (id: string) => void): void {
    this._onEntityRemoved = cb;
  }

  setOnTransformApplied(cb: (data: { id: string; before: { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number }; scale: { x: number; y: number; z: number } }; after: { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number }; scale: { x: number; y: number; z: number } } }) => void): void {
    this._onTransformApplied = cb;
  }

  setOnEntityRemoveRequest(cb: (entity: Entity) => boolean): void {
    this._onEntityRemoveRequest = cb;
  }

  setOnSpawnRequested(cb: (data: {
    entityType: string;
    position: { x: number; y: number; z: number };
    rotation: { x: number; y: number; z: number };
    renderData: {
      meshType: string;
      color: number;
      geometry: Record<string, unknown>;
    };
  }) => boolean): void {
    this._onSpawnRequested = cb;
  }

  setWorldRuntime(runtime: ClientWorldRuntimeCoordinator): void {
    this.worldRuntime = runtime;
  }

  setSpawnLibrary(entries: EditorSpawnEntry[]): void {
    this.librarySpawnEntries = [...entries];
    this.renderSpawnCatalog();
    window.dispatchEvent(new CustomEvent('editor:spawn-library-updated', {
      detail: { entries: this.getSpawnLibraryEntries() },
    }));
  }

  getSpawnLibraryEntries(): EditorSpawnEntry[] {
    return [...this.builtinSpawnEntries, ...this.librarySpawnEntries];
  }

  private getSpawnCatalogContext(): import('./EditorMenuSpawnCatalog').EditorMenuSpawnCatalogContext {
    const context = {
      menuElement: this.menuElement,
      selectedSpawnCategory: this.selectedSpawnCategory,
      setSelectedSpawnCategory: (value: string) => {
        this.selectedSpawnCategory = value;
        context.selectedSpawnCategory = value;
      },
      spawnButtonStyle: this.spawnButtonStyle,
      getSpawnEntries: () => this.getSpawnEntries(),
      translateSpawnCategory: (category: string) => this.translateSpawnCategory(category),
      disposePreviewRenderers: () => this.disposePreviewRenderers(),
      createPreviewRenderer: (canvas: HTMLCanvasElement, entry: EditorSpawnEntry) => this.createPreviewRenderer(canvas, entry),
      startPreviewLoop: () => this.startPreviewLoop(),
      spawnObject: (type: string) => this.spawnObject(type),
    } as import('./EditorMenuSpawnCatalog').EditorMenuSpawnCatalogContext;
    return context;
  }

  private getEntityListContext(): import('./EditorMenuEntityList').EditorMenuEntityListContext {
    return {
      menuElement: this.menuElement,
      selectedEntityId: this.selectedEntity?.id ?? null,
      getEntities: () => Engine.getEntityManager()?.getEntities() ?? [],
      getEntityById: (entityId: string) => Engine.getEntityManager()?.getEntity(entityId) ?? null,
      getEntityDisplayName: (entity: Entity) => this.getEntityDisplayName(entity),
      isEditableSceneEntity: (entity: Entity) => this.isEditableSceneEntity(entity),
      isPlayerEntity: (entity: Entity) => this.isPlayerEntity(entity),
      onSelectEntity: (entity: Entity) => this.selectEntity(entity),
    };
  }

  private getPropertiesPanelContext(): import('./EditorMenuPropertiesPanel').EditorMenuPropertiesPanelContext {
    return {
      menuElement: this.menuElement,
      selectedEntity: this.selectedEntity,
      configEnableLogging: this.config.enableLogging,
      onTransformApplied: this._onTransformApplied,
      getEntityDisplayName: (entity: Entity) => this.getEntityDisplayName(entity),
      isPlayerEntity: (entity: Entity) => this.isPlayerEntity(entity),
      refreshSelectedEntity: () => this.refreshSelectedEntity(),
    };
  }

  private renderSpawnCatalog(filterText: string = ''): void {
    renderSpawnCatalog(this.getSpawnCatalogContext(), filterText);
  }

  private disposePreviewRenderers(): void {
    disposePreviewRenderers(this.createPreviewContext());
  }

private startPreviewLoopIfNeeded(): void {
        if (!this.isOpen) {
            return;
        }
        this.startPreviewLoop();
    }

    private startPreviewLoop(): void {
    startPreviewLoop(this.createPreviewContext());
  }

  private createPreviewRenderer(canvas: HTMLCanvasElement, entry: EditorSpawnEntry): void {
    createPreviewRenderer(this.createPreviewContext(), canvas, entry);
  }

  private getSpawnEntries(): EditorSpawnEntry[] {
    return [...this.builtinSpawnEntries, ...this.librarySpawnEntries];
  }

  private refreshEntityList(): void {
    renderEntityList(this.getEntityListContext());
  }

  private updatePropertiesPanel(): void {
    renderPropertiesPanel(this.getPropertiesPanelContext());
  }

  private refreshPanels(): void {
    this.updatePropertiesPanel();
    this.refreshEntityList();
  }

  private createPreviewContext(): import('./EditorMenuPreview').EditorMenuPreviewState {
    const context = {
      previewAnimationHandle: this.previewAnimationHandle,
      previewRenderers: this.previewRenderers,
      previewRendererCanvas: this.previewRendererCanvas,
      previewRenderer: this.previewRenderer,
      setPreviewAnimationHandle: (handle: number | null) => {
        this.previewAnimationHandle = handle;
        context.previewAnimationHandle = handle;
      },
      setPreviewRendererCanvas: (canvas: HTMLCanvasElement | null) => {
        this.previewRendererCanvas = canvas;
        context.previewRendererCanvas = canvas;
      },
      setPreviewRenderer: (renderer: THREE.WebGLRenderer | null) => {
        this.previewRenderer = renderer;
        context.previewRenderer = renderer;
      },
    } as import('./EditorMenuPreview').EditorMenuPreviewState;
    return context;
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

  constructor(config: EditorMenuConfig = {}) {
    this.config = {
      container: config.container || document.body,
      hotkey: config.hotkey || 'M',
      enableLogging: config.enableLogging ?? false,
    };

    this.containerElement = this.config.container;
    this.builtinSpawnEntries = initializeBuiltinSpawnEntries({
      spawnPrimitive,
      spawnItemPickup,
      spawnDust2Template,
      buildPrimitiveSpawnRequest,
    });

    if (this.config.enableLogging) {
      console.log('[EditorMenu] Initialized');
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
    this.createMenuUI(this.config.hotkey);
  }

  /**
   * Setup hotkey toggle
   */
  private setupHotkey(): void {
    const allowedHotkeys = new Set(['q', 'm']);
    allowedHotkeys.add(this.config.hotkey.toLowerCase());

    this._keyHandler = (e: KeyboardEvent) => {
      if (e.repeat) {
        return;
      }

      const target = e.target as HTMLElement | null;
      if (target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName ?? '')) {
        return;
      }

      const pressedKey = e.key.toLowerCase();
      if (allowedHotkeys.has(pressedKey) && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        this.toggle();
      }
    };
    window.addEventListener('keydown', this._keyHandler, true);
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
      this.menuElement.style.display = 'flex';
      this.isOpen = true;
      this.startPreviewLoopIfNeeded();

      if (this.config.enableLogging) {
        console.log('[EditorMenu] Opened');
      }
    }
  }

  /**
   * Close menu
   */
  close(): void {
    if (this.menuElement) {
      this.menuElement.style.display = 'none';
      this.isOpen = false;
      if (this.previewAnimationHandle) {
        cancelAnimationFrame(this.previewAnimationHandle);
        this.previewAnimationHandle = null;
      }
      this.stopPreviewLoop();
      this.disposePreviewRenderers();

      if (this.config.enableLogging) {
        console.log('[EditorMenu] Closed');
      }
    }
  }

  /**
   * Stop the preview animation loop if it is running.
   * This prevents continued requestAnimationFrame calls after the menu is hidden.
   */
  private stopPreviewLoop(): void {
    if (this.previewAnimationHandle !== null) {
      cancelAnimationFrame(this.previewAnimationHandle);
      this.previewAnimationHandle = null;
    }
  }

  /**
   * Create menu UI
   */
  private createMenuUI(hotkey: string): void {
    const result = createEditorMenuUI(this.containerElement, hotkey);
    this.menuElement = result.menuElement;
    this.closePanelDispose = result.dispose;

    attachEditorMenuEventListeners({
      menuElement: this.menuElement!,
      onClose: () => this.close(),
      renderSpawnCatalog: (filterText?: string) => this.renderSpawnCatalog(filterText),
      deleteSelectedEntity: () => {
        if (this.selectedEntity) {
          this.deleteEntity(this.selectedEntity);
        }
      },
      clearAll: () => this.clearAll(),
      materializeEditorPlayerMarker: () => this.materializeEditorPlayerMarker(),
    });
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
   * Get spawn position in front of the camera
   */
  private getSpawnPosition(): { x: number; y: number; z: number } | null {
    const camera = Engine.getEngineCamera();
    if (!camera) return null;

    const cameraPos = camera.getWorldPosition(new THREE.Vector3());
    const forward = new THREE.Vector3(0, 0, -1);
    forward.applyQuaternion(camera.quaternion);
    forward.normalize().multiplyScalar(5);

    return {
      x: cameraPos.x + forward.x,
      y: cameraPos.y + forward.y,
      z: cameraPos.z + forward.z,
    };
  }

  /**
   * Materialize the editor player marker via the world runtime coordinator
   */
  private materializeEditorPlayerMarker(): void {
    if (!this.worldRuntime?.materializeEditorPlayerMarker) {
      console.warn('[EditorMenu] ClientWorldRuntimeCoordinator not set — cannot materialize player marker. Call setWorldRuntime() first.');
      return;
    }
    this.worldRuntime.materializeEditorPlayerMarker();
    console.log('[EditorMenu] Editor player marker materialized');
  }

  /**
   * Spawn object at camera position
   */
  spawnObject(type: string): Entity | null {
    const spawnPos = this.getSpawnPosition();
    if (!spawnPos) {
      console.warn('[EditorMenu] Camera not available for spawning');
      return null;
    }

    const entry = this.getSpawnEntries().find((item) => item.id === type || item.label.toLowerCase() === type.toLowerCase());
    if (!entry) return null;

    const spawnRequest = entry.buildSpawnRequest?.(spawnPos) ?? null;
    if (spawnRequest && this._onSpawnRequested?.(spawnRequest)) {
      this.refreshPanels();
      return null;
    }

    const entity = spawnEditorEntry(entry, spawnPos, this.config.enableLogging);
    if (!entity) return null;

    return finalizeSpawnedEditorEntity(entity, spawnPos, {
      onEntityPlaced: this._onEntityPlaced ?? undefined,
      onSelect: (selectedEntity: Entity) => this.selectEntity(selectedEntity),
      refresh: () => this.refreshPanels(),
      enableLogging: this.config.enableLogging,
    });
  }

  /**
   * Select entity for editing
   */
  selectEntity(entity: Entity): void {
    this.selectedEntity = entity;
    Engine.getSelectionSystem()?.selectEntity(entity.id);
    Engine.getGizmoSystem()?.attachEntity(entity);
    this.refreshPanels();

    if (this.config.enableLogging) {
      console.log(`[EditorMenu] Selected entity: ${entity.id}`);
    }
  }

  refreshSelectedEntity(): void {
    if (!this.selectedEntity) {
      this.refreshPanels();
      return;
    }
    const selected = Engine.getEntityManager()?.getEntity(this.selectedEntity.id) ?? null;
    if (!selected) {
      this.clearSelection();
      return;
    }
    this.selectedEntity = selected;
    this.refreshPanels();
  }

  clearSelection(): void {
    if (!this.selectedEntity) {
      this.refreshPanels();
      return;
    }

    Engine.getGizmoSystem()?.detachEntity();
    this.selectedEntity = null;
    this.refreshPanels();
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
    this.refreshPanels();

    if (this.config.enableLogging) {
      console.log(`[EditorMenu] Deleted entity: ${entity.id}`);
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
        console.warn(`[EditorMenu] Failed to remove entity during clearAll: ${entity.id}`);
      }
    });

    this.selectedEntity = null;
    this.refreshPanels();
  }

  /**
   * Destroy editor menu and clean all listeners.
   */
  destroy(): void {
    if (this._keyHandler) {
      window.removeEventListener('keydown', this._keyHandler);
      this._keyHandler = null;
    }
    this.closePanelDispose?.();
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
