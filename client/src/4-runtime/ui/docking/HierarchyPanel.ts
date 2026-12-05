import { EditorSelectionStore } from './EditorSelectionStore';
import { editorInfo, editorError } from '../../editor/EditorLogger';

interface HierarchyEntity {
  id: string;
  type: string;
  label?: string;
  visible?: boolean;
  transformLocked?: boolean;
  isFolder?: boolean;
}

interface EntityManagerAdapter {
  getEntities(): HierarchyEntity[];
  onEntityCreated(cb: (entity: HierarchyEntity) => void): () => void;
  onEntityUpdated?(cb: (entity: HierarchyEntity) => void): () => void;
  onEntityDestroyed(cb: (entity: { id: string; type: string }) => void): () => void;
}

interface GameBusAdapter {
  emit(event: string, data?: any): void;
}

interface SceneGraphAdapter {
  getChildren(entityId: string): string[];
  getParent(entityId: string): string | undefined;
  onHierarchyChanged(cb: () => void): () => void;
}

interface HierarchyPanelOptions {
  selectionStore: EditorSelectionStore;
  entityManager: EntityManagerAdapter;
  gameBus?: GameBusAdapter;
  sceneGraph?: SceneGraphAdapter;
  groupSelected?: (entityIds: string[]) => string | null;
  reparentEntity?: (entityId: string, parentId: string | null) => boolean;
  ungroupEntity?: (entityId: string) => boolean;
  createFolder?: (parentId: string | null) => string | null;
  exportSelectionAsPrefab?: (entityIds: string[], name?: string) => Promise<string | null>;
  setVisibility?: (entityId: string, visible: boolean, recursive: boolean) => boolean;
  setTransformLocked?: (entityId: string, locked: boolean, recursive: boolean) => boolean;
  renameEntity?: (entityId: string, newName: string) => boolean;
}

export class HierarchyPanel {
  private readonly selectionStore: EditorSelectionStore;
  private readonly entityManager: EntityManagerAdapter;
  private readonly gameBus?: GameBusAdapter;
  private readonly sceneGraph?: SceneGraphAdapter;
  private readonly groupSelected?: (entityIds: string[]) => string | null;
  private readonly reparentEntity?: (entityId: string, parentId: string | null) => boolean;
  private readonly ungroupEntity?: (entityId: string) => boolean;
  private readonly createFolder?: (parentId: string | null) => string | null;
  private readonly exportSelectionAsPrefab?: (entityIds: string[], name?: string) => Promise<string | null>;
  private readonly setVisibility?: (entityId: string, visible: boolean, recursive: boolean) => boolean;
  private readonly setTransformLocked?: (entityId: string, locked: boolean, recursive: boolean) => boolean;
  private readonly renameEntity?: (entityId: string, newName: string) => boolean;
  private readonly root: HTMLDivElement;
  private readonly list: HTMLDivElement;
  private readonly rowMap = new Map<string, HTMLButtonElement>();
  private readonly collapsedIds: Set<string> = new Set();
  private selectedIds: Set<string> = new Set();
  /** Last rendered entity count. The header badge appends to this, never to the
   *  current textContent (which already holds the previous badge → the
   *  "5 · 1 selected · 1 selected …" stacking). */
  private entityCount = 0;
  private readonly headerCount: HTMLSpanElement;
  private readonly contextMenu: HTMLDivElement;
  private readonly contextMenuWindowHandlers: Array<{ type: 'click' | 'blur'; handler: () => void }> = [];
  private readonly dragEndFallbackHandler = (): void => {
    // A mid-drag rebuild can remove the source row before its own `dragend`
    // fires, which used to leak `draggedEntityId` into the next drop. The
    // document-level listener fires for the drag regardless of which node
    // started it.
    this.draggedEntityId = null;
  };
  private contextTargetId: string | null = null;
  private renameInput: HTMLInputElement | null = null;
  private draggedEntityId: string | null = null;
  private renderQueued = false;
  private destroyed = false;
  private readonly destroyFns: Array<() => void> = [];
  /** Live search filter text; rows whose label/type don't match are hidden. */
  private searchValue = '';
  /** Type filter — empty string means all types. */
  private typeFilterValue = '';

  constructor(options: HierarchyPanelOptions) {
    this.selectionStore = options.selectionStore;
    this.entityManager = options.entityManager;
    this.gameBus = options.gameBus;
    this.sceneGraph = options.sceneGraph;
    this.groupSelected = options.groupSelected;
    this.reparentEntity = options.reparentEntity;
    this.ungroupEntity = options.ungroupEntity;
    this.createFolder = options.createFolder;
    this.exportSelectionAsPrefab = options.exportSelectionAsPrefab;
    this.setVisibility = options.setVisibility;
    this.setTransformLocked = options.setTransformLocked;
    this.renameEntity = options.renameEntity;

    this.root = document.createElement('div');
    this.root.dataset.uiInteractive = 'true';
    this.root.dataset.pointerBarrier = 'true';
    this.root.style.cssText = [
      'height:100%',
      'display:flex',
      'flex-direction:column',
      'min-height:0',
      'background:transparent',
      'font-size:12px',
      'color:var(--studio-text)',
    ].join(';');
    this.root.classList.add('studio-surface-elev');

    const header = document.createElement('div');
    header.style.cssText = [
      'padding:8px 10px',
      'border-bottom:1px solid var(--studio-border)',
      'display:flex',
      'align-items:center',
      'gap:8px',
      'font-size:10px',
      'letter-spacing:0.06em',
      'text-transform:uppercase',
      'color:var(--studio-text-muted)',
      'flex:0 0 auto',
      'background:var(--studio-surface-elev)',
    ].join(';');
    header.classList.add('studio-panel__header');
    const headerTitle = document.createElement('span');
    headerTitle.textContent = 'Scene Hierarchy';
    headerTitle.style.cssText = 'font-weight:600;color:var(--studio-text);';
    this.headerCount = document.createElement('span');
    this.headerCount.dataset.hierarchyCount = 'true';
    this.headerCount.textContent = '0';
    this.headerCount.style.cssText = 'font-size:9px;color:var(--studio-text-muted);min-width:16px;text-align:center;';

    // ── Search / filter input ──────────────────────────────────────────────
    const searchWrap = document.createElement('div');
    searchWrap.style.cssText = 'position:relative;flex:0 0 auto;min-width:120px;';
    const searchInput = document.createElement('input');
    searchInput.type = 'text';
    searchInput.placeholder = 'Search…';
    searchInput.style.cssText = [
      'width:120px',
      'height:20px',
      'padding:0 8px 0 24px',
      'border:1px solid var(--studio-input-border)',
      'background:var(--studio-input-bg)',
      'color:var(--studio-text)',
      'font-size:10px',
      'border-radius:var(--studio-radius)',
      'box-sizing:border-box',
    ].join(';');
    const searchIcon = document.createElement('div');
    searchIcon.style.cssText = [
      'position:absolute',
      'left:6px',
      'top:50%',
      'transform:translateY(-50%)',
      'font-size:10px',
      'color:var(--studio-text-dim)',
      'pointer-events:none',
    ].join(';');
    searchIcon.textContent = '🔍';
    searchWrap.appendChild(searchIcon);
    searchWrap.appendChild(searchInput);

    // ── Type filter dropdown ───────────────────────────────────────────────
    const typeFilterWrap = document.createElement('div');
    typeFilterWrap.style.cssText = 'flex:0 0 auto;min-width:110px;margin-left:6px;';
    const typeFilter = document.createElement('select');
    typeFilter.className = 'studio-select';
    typeFilter.style.cssText = [
      'width:110px',
      'height:20px',
      'font-size:10px',
    ].join(';');
    const allOption = document.createElement('option');
    allOption.value = '';
    allOption.textContent = 'All types';
    typeFilter.appendChild(allOption);
    typeFilterWrap.appendChild(typeFilter);

    // ── Expand / collapse all buttons ──────────────────────────────────────
    const expandAll = document.createElement('button');
    expandAll.type = 'button';
    expandAll.textContent = 'Expand All';
    expandAll.style.cssText = [
      'height:20px',
      'padding:0 6px',
      'border:1px solid var(--studio-border)',
      'background:var(--studio-surface-input)',
      'color:var(--studio-text-muted)',
      'font-size:9px',
      'cursor:pointer',
      'border-radius:var(--studio-radius)',
      'margin-left:6px',
    ].join(';');
    const collapseAll = document.createElement('button');
    collapseAll.type = 'button';
    collapseAll.textContent = 'Collapse All';
    collapseAll.style.cssText = expandAll.style.cssText;

    const createFolderButton = document.createElement('button');
    createFolderButton.type = 'button';
    createFolderButton.textContent = 'Create Folder';
    createFolderButton.title = 'Create a logical, non-rendering folder';
    createFolderButton.style.cssText = [
      'height:22px',
      'padding:0 7px',
      'border:1px solid var(--studio-border)',
      'background:var(--studio-surface-elev)',
      'color:var(--studio-text)',
      'font-size:9px',
      'cursor:pointer',
      'border-radius:var(--studio-radius)',
      'margin-left:8px',
    ].join(';');

    header.append(headerTitle, this.headerCount, searchWrap, typeFilterWrap, expandAll, collapseAll, createFolderButton);

    this.list = document.createElement('div');
    this.list.dataset.uiInteractive = 'true';
    this.list.dataset.pointerBarrier = 'true';
    this.list.style.cssText = [
      'flex:1 1 auto',
      'min-height:0',
      'overflow:auto',
      'padding:4px 0',
    ].join(';');

    this.root.append(header, this.list);
    this.contextMenu = this.createContextMenu();
    document.body.appendChild(this.contextMenu);

    // ── Search filter wiring ──────────────────────────────────────────────
    // The field, not a local: `renderRows` reads `this.searchValue`, so a
    // shadowing local made the box accept text and filter nothing.
    searchInput.addEventListener('input', () => {
      this.searchValue = searchInput.value.trim().toLowerCase();
      this.scheduleRender();
    });

    // ── Type filter wiring ────────────────────────────────────────────────
    // Populate dropdown with all distinct entity types, then filter on change.
    const typeSet = new Set<string>();
    for (const entity of this.entityManager.getEntities()) {
      typeSet.add(entity.type);
    }
    for (const type of [...typeSet].sort()) {
      const option = document.createElement('option');
      option.value = type;
      option.textContent = type;
      typeFilter.appendChild(option);
    }
    typeFilter.addEventListener('change', () => {
      this.typeFilterValue = typeFilter.value;
      this.scheduleRender();
    });

    // Rebuild type list when entities change.
    const refreshTypes = (): void => {
      const current = typeFilter.value;
      while (typeFilter.options.length > 1) {
        typeFilter.remove(1);
      }
      const newTypes = new Set<string>();
      for (const entity of this.entityManager.getEntities()) {
        newTypes.add(entity.type);
      }
      for (const type of [...newTypes].sort()) {
        const option = document.createElement('option');
        option.value = type;
        option.textContent = type;
        typeFilter.appendChild(option);
      }
      if ([...typeFilter.options].some((o) => o.value === current)) {
        typeFilter.value = current;
        this.typeFilterValue = current;
      } else {
        typeFilter.value = '';
        this.typeFilterValue = '';
      }
      this.scheduleRender();
    };
    this.destroyFns.push(this.entityManager.onEntityCreated(refreshTypes));
    this.destroyFns.push(this.entityManager.onEntityDestroyed(refreshTypes));

    // ── Expand / collapse all wiring ──────────────────────────────────────
    expandAll.addEventListener('click', (event: MouseEvent) => {
      event.stopPropagation();
      this.collapsedIds.clear();
      this.scheduleRender();
    });
    collapseAll.addEventListener('click', (event: MouseEvent) => {
      event.stopPropagation();
      this.entityManager.getEntities().forEach((entity) => {
        const children = this.sceneGraph?.getChildren(entity.id) ?? [];
        if (children.length > 0) this.collapsedIds.add(entity.id);
      });
      this.scheduleRender();
    });

    createFolderButton.addEventListener('click', (event: MouseEvent) => {
      event.stopPropagation();
      const selectedId = this.selectionStore.getState().nodeId;
      const selected = selectedId ? this.entityManager.getEntities().find((entity) => entity.id === selectedId) : null;
      const parentId = selected?.isFolder ? selected.id : null;
      this.createFolder?.(parentId);
    });

    this.renderRows();
    this.destroyFns.push(this.entityManager.onEntityCreated(() => this.scheduleRender()));
    if (typeof this.entityManager.onEntityUpdated === 'function') {
      // `EntityManager.update()` fires `updateListeners` for EVERY active
      // entity on EVERY frame. Calling `renderRows()` per event rebuilt the
      // whole list H times per frame — O(H²) DOM churn that reset hover,
      // dropped in-flight drags and dispatched straddled clicks nowhere.
      // One coalesced rebuild per frame is the same information.
      this.destroyFns.push(this.entityManager.onEntityUpdated(() => this.scheduleRender()));
    }
    this.destroyFns.push(this.entityManager.onEntityDestroyed(() => this.scheduleRender()));
    if (this.sceneGraph) {
      this.destroyFns.push(this.sceneGraph.onHierarchyChanged(() => this.scheduleRender()));
    }
    this.destroyFns.push(this.selectionStore.subscribe((state) => {
      this.setSelected(new Set(state.selectedIds ?? (state.nodeId ? [state.nodeId] : [])));
    }));
    document.addEventListener('dragend', this.dragEndFallbackHandler);
    this.destroyFns.push(() => document.removeEventListener('dragend', this.dragEndFallbackHandler));
  }

  getElement(): HTMLElement {
    return this.root;
  }

  destroy(): void {
    this.destroyed = true;
    this.renderQueued = false;
    while (this.destroyFns.length > 0) {
      this.destroyFns.pop()?.();
    }
    for (const { type, handler } of this.contextMenuWindowHandlers) {
      window.removeEventListener(type, handler);
    }
    this.contextMenuWindowHandlers.length = 0;
    this.removeRenameOverlay();
    this.contextMenu.remove();
    this.root.remove();
  }

  /**
   * One rebuild per frame, not one per entity-update event. Entity updates
   * arrive per entity per frame, and `renderRows()` re-reads authoritative
   * state anyway, so coalescing loses nothing and stops the O(H²) churn.
   */
  private scheduleRender(): void {
    if (this.renderQueued || this.destroyed) return;
    this.renderQueued = true;
    queueMicrotask(() => {
      this.renderQueued = false;
      if (!this.destroyed) this.renderRows();
    });
  }

  renderRows(): void {
    this.list.replaceChildren();
    this.rowMap.clear();

    const entities = this.entityManager.getEntities().slice();
    // Apply live search filter before tree traversal.
    if (this.searchValue || this.typeFilterValue) {
      const filtered = entities.filter((entity) => {
        const haystack = `${entity.id} ${entity.label ?? entity.type} ${entity.type}`.toLowerCase();
        if (this.searchValue && !haystack.includes(this.searchValue)) return false;
        if (this.typeFilterValue && entity.type !== this.typeFilterValue) return false;
        return true;
      });
      entities.length = 0;
      entities.push(...filtered);
    }
    this.entityCount = entities.length;
    if (!this.sceneGraph) {
      for (const entity of this.sortEntities(entities)) {
        this.addRow(
          entity.id,
          entity.label ?? entity.type,
          0,
          false,
          false,
          {
            visible: entity.visible !== false,
            locked: entity.transformLocked === true,
            isFolder: entity.isFolder === true,
          },
        );
      }
      this.setSelected(this.selectedIds);
      return;
    }

    const entityMap = new Map(entities.map((entity) => [entity.id, entity]));
    const visited = new Set<string>();
    const renderEntity = (entity: HierarchyEntity, depth: number): void => {
      if (visited.has(entity.id)) {
        return;
      }
      visited.add(entity.id);
      const visibleChildren = this.sortEntities(
        this.sceneGraph!
          .getChildren(entity.id)
          .map((childId) => entityMap.get(childId))
          .filter((child): child is HierarchyEntity => !!child),
      );
      const isCollapsed = this.collapsedIds.has(entity.id);
      this.addRow(
        entity.id,
        entity.label ?? entity.type,
        depth,
        visibleChildren.length > 0,
        isCollapsed,
        {
          visible: entity.visible !== false,
          locked: entity.transformLocked === true,
          isFolder: entity.isFolder === true,
        },
      );
      if (!isCollapsed) {
        for (const child of visibleChildren) {
          renderEntity(child, depth + 1);
        }
      }
    };

    const roots = this.sortEntities(
      entities.filter((entity) => {
        const parentId = this.sceneGraph?.getParent(entity.id);
        return !parentId || !entityMap.has(parentId);
      }),
    );

    const isUnderCollapsedParent = (entityId: string): boolean => {
      let currentId = this.sceneGraph?.getParent(entityId);
      while (currentId) {
        if (this.collapsedIds.has(currentId)) {
          return true;
        }
        currentId = this.sceneGraph?.getParent(currentId);
      }
      return false;
    };

    for (const rootEntity of roots) {
      renderEntity(rootEntity, 0);
    }

    for (const entity of this.sortEntities(entities)) {
      if (!visited.has(entity.id) && !isUnderCollapsedParent(entity.id)) {
        renderEntity(entity, 0);
      }
    }

    this.setSelected(this.selectedIds);

    // Empty state: visible only when the list has no rows.
    const empty = this.list.querySelector('[data-hierarchy-empty]');
    if (entities.length === 0) {
      if (!empty) {
        const el = document.createElement('div');
        el.dataset.hierarchyEmpty = 'true';
        el.textContent = 'Empty — drag a prefab from the spawn library to place an entity.';
        el.style.cssText = 'padding:16px 8px;color:var(--suite-fg-2);font-size:11px;text-align:center;';
        this.list.appendChild(el);
      }
    } else if (empty) {
      empty.remove();
    }
  }

  private sortEntities<T extends HierarchyEntity>(entities: T[]): T[] {
    return entities.slice().sort((left, right) => {
      const leftLabel = left.label?.toLowerCase() ?? left.type.toLowerCase();
      const rightLabel = right.label?.toLowerCase() ?? right.type.toLowerCase();
      if (leftLabel < rightLabel) return -1;
      if (leftLabel > rightLabel) return 1;
      return left.id.localeCompare(right.id);
    });
  }

  private addRow(
    entityId: string,
    label: string,
    depth = 0,
    hasChildren = false,
    isCollapsed = false,
    state: { visible: boolean; locked: boolean; isFolder: boolean } = { visible: true, locked: false, isFolder: false },
  ): void {
    if (this.rowMap.has(entityId)) {
      return;
    }

    const row = document.createElement('button');
    row.type = 'button';
    row.style.cssText = [
      'display:flex',
      'align-items:center',
      'height:24px',
      'width:100%',
      'border:0',
      'background:transparent',
      'color:inherit',
      'text-align:left',
      'cursor:pointer',
      `padding:0 8px 0 ${8 + (depth * 16)}px`,
      'box-sizing:border-box',
      'font-size:12px',
      hasChildren ? 'font-weight:600' : 'font-weight:400',
    ].join(';');
    row.dataset.nodeId = entityId;
    row.dataset.label = label;
    row.dataset.visible = String(state.visible);
    row.dataset.locked = String(state.locked);
    row.dataset.folder = String(state.isFolder);
    row.dataset.uiInteractive = 'true';
    row.dataset.pointerBarrier = 'true';
    row.draggable = true;
    row.style.opacity = state.visible ? '1' : '0.45';

    if (hasChildren) {
      const arrow = document.createElement('span');
      arrow.textContent = isCollapsed ? '▶' : '▼';
      arrow.title = isCollapsed ? 'Expand children' : 'Collapse children';
      arrow.style.cssText = [
        'display:inline-flex',
        'align-items:center',
        'justify-content:center',
        'width:16px',
        'height:16px',
        'margin-right:6px',
        'font-size:10px',
        'color:var(--suite-fg-2)',
      ].join(';');
      arrow.addEventListener('click', (event) => {
        event.stopPropagation();
        this.toggleCollapsed(entityId);
      });
      arrow.addEventListener('dblclick', (event) => {
        event.stopPropagation();
      });
      row.appendChild(arrow);
    } else {
      const spacer = document.createElement('span');
      spacer.style.cssText = 'display:inline-block;width:22px;';
      row.appendChild(spacer);
    }

    const labelNode = document.createTextNode(state.isFolder ? `📁 ${label}` : label);
    row.appendChild(labelNode);
    // Folder-ness for ACTIONS is containership: any row with rendered children
    // cascades its eye/lock to them and accepts drops. The entity-type flag
    // alone (`EditorObject_Group` / `kind: 'group'`) missed RoomGroupingSystem
    // rooms, which are stamped `kind: 'entity'` — the eye then wrote one
    // meshless entity's flag and hid nothing, and the folder row refused drops.
    const actsAsFolder = state.isFolder || hasChildren;
    // `dataset.folder` keeps the ENTITY-TYPE meaning (a logical EditorObject_
    // Group), which is what the lock-cascade display guard reads; actions use
    // the `actsAsFolder` closure so containership alone is enough.
    const visibilityButton = this.createRowToggle('👁', 'Toggle visibility', state.visible, (event) => {
      event.stopPropagation();
      const nextVisible = !(row.dataset.visible === 'true');
      row.dataset.visible = String(nextVisible);
      visibilityButton.setAttribute('aria-pressed', String(nextVisible));
      row.style.opacity = nextVisible ? '1' : '0.45';
      this.setVisibility?.(entityId, nextVisible, actsAsFolder);
      if (actsAsFolder) this.updateRowStateRecursive(entityId, nextVisible, null);
    });
    visibilityButton.dataset.action = 'visibility';
    const lockButton = this.createRowToggle(state.locked ? '🔒' : '🔓', 'Toggle transform lock', state.locked, (event) => {
      event.stopPropagation();
      const nextLocked = !(row.dataset.locked === 'true');
      row.dataset.locked = String(nextLocked);
      lockButton.textContent = nextLocked ? '🔒' : '🔓';
      lockButton.setAttribute('aria-pressed', String(nextLocked));
      this.setTransformLocked?.(entityId, nextLocked, actsAsFolder);
      if (actsAsFolder) this.updateRowStateRecursive(entityId, null, nextLocked);
    });
    lockButton.dataset.action = 'transform-lock';
    row.append(visibilityButton, lockButton);

    row.addEventListener('click', (event) => {
      event.stopPropagation();
      if (event.shiftKey || event.ctrlKey || event.metaKey) {
        this.selectionStore.toggleEntity(entityId, label);
      } else {
        this.selectionStore.selectEntity(entityId, label);
      }
    });

    row.addEventListener('dblclick', (event) => {
      event.stopPropagation();
      this.openRenameOverlay(entityId, label, row.getBoundingClientRect());
    });

    row.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.contextTargetId = entityId;
      this.openContextMenu(event.clientX, event.clientY);
    });

    row.addEventListener('dragstart', (event) => {
      this.draggedEntityId = entityId;
      event.dataTransfer?.setData('text/x-engine-entity-id', entityId);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    });
    row.addEventListener('dragover', (event) => {
      if (!this.draggedEntityId || this.draggedEntityId === entityId) return;
      if (row.dataset.folder !== 'true' && !hasChildren) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      row.style.borderTop = '1px solid var(--suite-accent)';
    });
    row.addEventListener('dragleave', () => {
      row.style.borderTop = '0';
    });
    row.addEventListener('drop', (event) => {
      row.style.borderTop = '0';
      if (!this.draggedEntityId || this.draggedEntityId === entityId) return;
      if (row.dataset.folder !== 'true' && !hasChildren) return;
      event.preventDefault();
      event.stopPropagation();
      if (this.reparentEntity?.(this.draggedEntityId, entityId)) {
        this.draggedEntityId = null;
      }
    });
    row.addEventListener('dragend', () => {
      this.draggedEntityId = null;
      row.style.borderTop = '0';
    });

    row.addEventListener('mouseenter', () => {
      if (this.selectedIds.has(entityId)) return;
      row.style.background = 'var(--suite-accent-soft)';
    });

    row.addEventListener('mouseleave', () => {
      if (this.selectedIds.has(entityId)) return;
      row.style.background = 'transparent';
    });

    this.rowMap.set(entityId, row);
    this.list.appendChild(row);
  }

  private updateRowStateRecursive(entityId: string, visible: boolean | null, locked: boolean | null): void {
    for (const childId of this.sceneGraph?.getChildren(entityId) ?? []) {
      const row = this.rowMap.get(childId);
      if (row) {
        if (visible !== null) {
          row.dataset.visible = String(visible);
          row.style.opacity = visible ? '1' : '0.45';
          row.querySelector<HTMLElement>('[data-action="visibility"]')
            ?.setAttribute('aria-pressed', String(visible));
        }
        if (locked !== null && row.dataset.folder !== 'true') {
          row.dataset.locked = String(locked);
          const lockButton = row.querySelector<HTMLElement>('[data-action="transform-lock"]');
          if (lockButton) {
            lockButton.textContent = locked ? '🔒' : '🔓';
            lockButton.setAttribute('aria-pressed', String(locked));
          }
        }
      }
      this.updateRowStateRecursive(childId, visible, locked);
    }
  }

  private createRowToggle(
    icon: string,
    title: string,
    active: boolean,
    onToggle: (event: MouseEvent) => void,
  ): HTMLSpanElement {
    const toggle = document.createElement('span');
    toggle.role = 'button';
    toggle.tabIndex = 0;
    toggle.title = title;
    toggle.setAttribute('aria-label', title);
    toggle.setAttribute('aria-pressed', String(active));
    toggle.textContent = icon;
    toggle.style.cssText = [
      'display:inline-flex',
      'align-items:center',
      'justify-content:center',
      'min-width:20px',
      'height:20px',
      'padding:0 3px',
      'box-sizing:border-box',
      'font-size:11px',
      'cursor:pointer',
      'user-select:none',
    ].join(';');
    toggle.addEventListener('click', onToggle);
    toggle.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      onToggle(new MouseEvent('click'));
    });
    return toggle;
  }

  private toggleCollapsed(entityId: string): void {
    if (this.collapsedIds.has(entityId)) {
      this.collapsedIds.delete(entityId);
    } else {
      this.collapsedIds.add(entityId);
    }
    this.scheduleRender();
  }

  private openRenameOverlay(entityId: string, currentLabel: string, anchorRect: DOMRect): void {
    this.removeRenameOverlay();
    const input = document.createElement('input');
    input.type = 'text';
    input.value = currentLabel;
    input.dataset.uiInteractive = 'true';
    input.dataset.pointerBarrier = 'true';
    input.style.cssText = [
      'position:fixed',
      'min-width:180px',
      'max-width:320px',
      'height:24px',
      'padding:0 8px',
      'border:1px solid var(--suite-border)',
      'background:var(--suite-bg-0)',
      'color:var(--suite-fg-0)',
      'box-shadow:var(--suite-shadow)',
      'outline:none',
      'z-index:10000',
      'font:inherit',
      'box-sizing:border-box',
    ].join(';');
    const left = Math.min(window.innerWidth - 340, Math.max(8, anchorRect.left + 8));
    const top = Math.min(window.innerHeight - 40, Math.max(8, anchorRect.top));
    input.style.left = `${left}px`;
    input.style.top = `${top}px`;

    const submitRename = (): void => {
      const newName = input.value.trim();
      if (newName && newName !== currentLabel) {
        let callbackAccepted = false;
        try {
          callbackAccepted = this.renameEntity?.(entityId, newName) ?? false;
        } catch (error) {
          editorError('[HierarchyPanel] Rename callback threw', error);
        }
        if (!callbackAccepted) {
          this.gameBus?.emit('EDITOR_RENAME_ENTITY_REQUESTED', { entityId, newName });
        }
        this.updateRow(entityId, newName);
      }
      this.removeRenameOverlay();
    };

    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        submitRename();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        this.removeRenameOverlay();
      }
    });

    input.addEventListener('blur', () => {
      if (this.renameInput === input) {
        this.removeRenameOverlay();
      }
    });
    input.addEventListener('click', (event) => event.stopPropagation());

    document.body.appendChild(input);
    input.focus();
    input.select();
    this.renameInput = input;
  }

  private removeRenameOverlay(): void {
    const input = this.renameInput;
    if (!input) return;
    this.renameInput = null;
    try {
      if (input.isConnected && input.parentElement) {
        input.parentElement.removeChild(input);
      }
    } catch {
      // The input may have been detached by a concurrent blur/focus handler.
      // It is already out of the DOM, so there is nothing left to remove.
    }
  }

  updateRow(entityId: string, label: string): void {
    const row = this.rowMap.get(entityId);
    if (!row) {
      this.scheduleRender();
      return;
    }
    // The label write used to be immediately discarded by the renderRows()
    // call that followed it. `renderRows` re-reads the authoritative entity
    // adapter, so scheduling the rebuild IS the update; the write stayed as
    // dead evidence that someone had thought about the fast path.
    row.dataset.label = label;
    this.scheduleRender();
  }

  private setSelected(selectedIds: Set<string>): void {
    const nextSelectedIds = new Set(selectedIds);
    const selectionChanged = nextSelectedIds.size !== this.selectedIds.size
      || [...nextSelectedIds].some((id) => !this.selectedIds.has(id));
    this.selectedIds = nextSelectedIds;

    // Selection count badge in the header. `entityCount` is the rendered
    // row count, NOT the current textContent — reading the latter appended
    // the badge to itself ("5 · 1 selected · 1 selected · …").
    const total = String(this.entityCount);
    const selected = nextSelectedIds.size;
    this.headerCount.textContent = selected > 0 ? `${total} · ${selected} selected` : total;

    for (const [id, row] of this.rowMap.entries()) {
      if (this.selectedIds.has(id)) {
        row.style.background = 'var(--suite-accent-soft)';
        row.style.color = 'var(--suite-fg-0)';
      } else {
        row.style.background = 'transparent';
        row.style.color = 'var(--suite-fg-0)';
      }
    }

    // Keep the primary selection visible when the selection originated in the
    // viewport (or another dock), without scrolling on every hierarchy rerender.
    if (selectionChanged) {
      const primaryId = nextSelectedIds.values().next().value as string | undefined;
      const primaryRow = primaryId ? this.rowMap.get(primaryId) : undefined;
      // scrollIntoView is missing in some headless DOM implementations; the
      // optional call keeps hierarchy rendering safe in those environments.
      primaryRow?.scrollIntoView?.({ block: 'nearest' });
    }
  }

  private createContextMenu(): HTMLDivElement {
    const menu = document.createElement('div');
    menu.dataset.uiInteractive = 'true';
    menu.dataset.pointerBarrier = 'true';
    menu.style.cssText = [
      'position:fixed',
      'display:none',
      'min-width:140px',
      'border:1px solid var(--suite-border)',
      'background:color-mix(in srgb, var(--suite-bg-0) 95%, transparent)',
      'box-shadow:var(--suite-shadow)',
      'z-index:9999',
      'padding:4px',
      'box-sizing:border-box',
    ].join(';');

    menu.addEventListener('click', (event) => {
      event.stopPropagation();
    });

    // Registered AND tracked: `destroy()` previously left both listeners on
    // `window` for the page's lifetime (AGENTS.md §5 Disposal).
    const clickHandler = (): void => this.hideContextMenu();
    const blurHandler = (): void => this.hideContextMenu();
    window.addEventListener('click', clickHandler);
    window.addEventListener('blur', blurHandler);
    this.contextMenuWindowHandlers.push({ type: 'click', handler: clickHandler });
    this.contextMenuWindowHandlers.push({ type: 'blur', handler: blurHandler });
    return menu;
  }

  private renderContextMenu(): void {
    this.contextMenu.replaceChildren();

    const target = this.contextTargetId;
    const hasChildren = !!(target && this.sceneGraph && this.sceneGraph.getChildren(target).length > 0);
    const isCollapsed = !!(target && this.collapsedIds.has(target));
    const actions: Array<{ id: string; label: string; enabled: boolean }> = [
      { id: 'toggle', label: hasChildren ? (isCollapsed ? 'Expand children' : 'Collapse children') : 'Collapse/Expand', enabled: hasChildren },
      { id: 'isolate', label: 'Isolate (hide others)', enabled: !!target },
      { id: 'group', label: 'Group selected', enabled: this.selectedIds.size > 1 && !!this.groupSelected },
      { id: 'exportPrefab', label: 'Export as Prefab', enabled: this.selectedIds.size > 0 && !!this.exportSelectionAsPrefab },
      { id: 'folder', label: 'Create child folder', enabled: !!target && !!this.createFolder },
      { id: 'ungroup', label: 'Ungroup', enabled: !!target && !!this.ungroupEntity },
      { id: 'rename', label: 'Rename', enabled: !!target },
      { id: 'duplicate', label: 'Duplicate', enabled: this.selectedIds.size > 0 },
      { id: 'delete', label: 'Delete', enabled: this.selectedIds.size > 0 },
    ];

    for (const action of actions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = action.label;
      button.disabled = !action.enabled;
      button.style.cssText = [
        'display:block',
        'width:100%',
        'height:26px',
        'border:0',
        'background:transparent',
        'color:var(--suite-fg-0)',
        'opacity:' + (action.enabled ? '1' : '0.45'),
        'text-align:left',
        'padding:0 8px',
        'cursor:' + (action.enabled ? 'pointer' : 'default'),
        'font-size:12px',
      ].join(';');
      button.addEventListener('click', async () => {
        const targetId = this.contextTargetId;
        if (!targetId) {
          this.hideContextMenu();
          return;
        }
        if (action.id === 'delete') {
          const ids = this.selectedIds.size > 0 ? [...this.selectedIds] : [targetId];
          for (const id of ids) this.gameBus?.emit('EDITOR_DELETE_ENTITY_REQUESTED', { entityId: id });
        } else if (action.id === 'duplicate') {
          const ids = this.selectedIds.size > 0 ? [...this.selectedIds] : [targetId];
          for (const id of ids) this.gameBus?.emit('EDITOR_DUPLICATE_ENTITY_REQUESTED', { entityId: id });
        } else if (action.id === 'group') {
          const groupId = this.groupSelected?.([...this.selectedIds]) ?? null;
          if (groupId) {
            this.selectionStore.selectEntity(groupId, 'Group');
          }
        } else if (action.id === 'exportPrefab') {
          // Guarded: this listener is the file's only asynchronous one, and an
          // unguarded await here would surface an export failure as an
          // unhandled promise rejection with no callback context — every other
          // branch in this dispatch is synchronous and safe by construction.
          try {
            const name = await this.exportSelectionAsPrefab?.([...this.selectedIds]);
            if (name) {
              editorInfo?.('[HierarchyPanel] Exported selection as prefab:', { name });
            }
          } catch (error) {
            editorError('[HierarchyPanel] Export as prefab failed:', error);
          }
        } else if (action.id === 'ungroup') {
          this.ungroupEntity?.(targetId);
        } else if (action.id === 'folder') {
          const folderId = this.createFolder?.(targetId);
          if (folderId) {
            this.selectionStore.selectEntity(folderId, 'Folder');
            this.hideContextMenu();
          }
        } else if (action.id === 'rename') {
          const row = this.rowMap.get(targetId);
          if (row) {
            this.openRenameOverlay(targetId, row.dataset.label ?? '', row.getBoundingClientRect());
          }
        } else if (action.id === 'duplicate') {
          // Handled above via multi-select iteration; this branch is for
          // single-target backward compat when contextTargetId is set but
          // selectedIds is empty.
          if (this.selectedIds.size === 0) {
            this.gameBus?.emit('EDITOR_DUPLICATE_ENTITY_REQUESTED', { entityId: targetId });
          }
        } else if (action.id === 'toggle' && hasChildren) {
          this.toggleCollapsed(targetId);
        } else if (action.id === 'isolate') {
          const allIds = this.entityManager.getEntities().map((e) => e.id);
          const children = new Set<string>(this.sceneGraph?.getChildren(targetId) ?? []);
          children.add(targetId);
          for (const id of allIds) {
            const show = children.has(id);
            const row = this.rowMap.get(id);
            if (row) {
              row.style.opacity = show ? '1' : '0.2';
              row.dataset.visible = String(show);
            }
            this.setVisibility?.(id, show, false);
          }
        }
        this.hideContextMenu();
      });
      this.contextMenu.appendChild(button);
    }
  }

  private openContextMenu(x: number, y: number): void {
    this.renderContextMenu();
    this.contextMenu.style.display = 'block';
    this.contextMenu.style.left = `${x}px`;
    this.contextMenu.style.top = `${y}px`;
  }

  private hideContextMenu(): void {
    this.contextMenu.style.display = 'none';
  }
}
