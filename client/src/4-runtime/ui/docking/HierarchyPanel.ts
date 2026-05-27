import { EditorSelectionStore } from './EditorSelectionStore';

interface EntityManagerAdapter {
  getEntities(): Array<{ id: string; type: string; label?: string }>;
  onEntityCreated(cb: (entity: { id: string; type: string; label?: string }) => void): () => void;
  onEntityUpdated?(cb: (entity: { id: string; type: string; label?: string }) => void): () => void;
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
}

export class HierarchyPanel {
  private readonly selectionStore: EditorSelectionStore;
  private readonly entityManager: EntityManagerAdapter;
  private readonly gameBus?: GameBusAdapter;
  private readonly sceneGraph?: SceneGraphAdapter;
  private readonly root: HTMLDivElement;
  private readonly list: HTMLDivElement;
  private readonly rowMap = new Map<string, HTMLButtonElement>();
  private readonly collapsedIds: Set<string> = new Set();
  private selectedIds: Set<string> = new Set();
  private readonly contextMenu: HTMLDivElement;
  private contextTargetId: string | null = null;
  private renameInput: HTMLInputElement | null = null;
  private readonly destroyFns: Array<() => void> = [];

  constructor(options: HierarchyPanelOptions) {
    this.selectionStore = options.selectionStore;
    this.entityManager = options.entityManager;
    this.gameBus = options.gameBus;
    this.sceneGraph = options.sceneGraph;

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
      'color:var(--suite-fg-0)',
    ].join(';');

    const header = document.createElement('div');
    header.style.cssText = [
      'padding:8px 10px',
      'border-bottom:1px solid var(--suite-border-soft)',
      'font-size:10px',
      'letter-spacing:0.08em',
      'text-transform:uppercase',
      'color:var(--suite-fg-2)',
    ].join(';');
    header.textContent = 'Scene Hierarchy';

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

    this.renderRows();
    this.destroyFns.push(this.entityManager.onEntityCreated(() => this.renderRows()));
    if (typeof this.entityManager.onEntityUpdated === 'function') {
      this.destroyFns.push(this.entityManager.onEntityUpdated((entity) => this.updateRow(entity.id, entity.label ?? entity.type)));
    }
    this.destroyFns.push(this.entityManager.onEntityDestroyed(() => this.renderRows()));
    if (this.sceneGraph) {
      this.destroyFns.push(this.sceneGraph.onHierarchyChanged(() => this.renderRows()));
    }
    this.destroyFns.push(this.selectionStore.subscribe((state) => {
      this.setSelected(new Set(state.selectedIds ?? (state.nodeId ? [state.nodeId] : [])));
    }));
  }

  getElement(): HTMLElement {
    return this.root;
  }

  destroy(): void {
    while (this.destroyFns.length > 0) {
      this.destroyFns.pop()?.();
    }
    this.contextMenu.remove();
    this.root.remove();
  }

  renderRows(): void {
    this.list.replaceChildren();
    this.rowMap.clear();

    const entities = this.entityManager.getEntities().slice();
    if (!this.sceneGraph) {
      for (const entity of this.sortEntities(entities)) {
        this.addRow(entity.id, entity.label ?? entity.type);
      }
      this.setSelected(this.selectedIds);
      return;
    }

    const entityMap = new Map(entities.map((entity) => [entity.id, entity]));
    const visited = new Set<string>();
    const renderEntity = (entity: { id: string; type: string; label?: string }, depth: number): void => {
      if (visited.has(entity.id)) {
        return;
      }
      visited.add(entity.id);
      const visibleChildren = this.sortEntities(
        this.sceneGraph!
          .getChildren(entity.id)
          .map((childId) => entityMap.get(childId))
          .filter((child): child is { id: string; type: string; label?: string } => !!child),
      );
      const isCollapsed = this.collapsedIds.has(entity.id);
      this.addRow(entity.id, entity.label ?? entity.type, depth, visibleChildren.length > 0, isCollapsed);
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
  }

  private sortEntities<T extends { id: string; type: string; label?: string }>(entities: T[]): T[] {
    return entities.slice().sort((left, right) => {
      const leftLabel = left.label?.toLowerCase() ?? left.type.toLowerCase();
      const rightLabel = right.label?.toLowerCase() ?? right.type.toLowerCase();
      if (leftLabel < rightLabel) return -1;
      if (leftLabel > rightLabel) return 1;
      return left.id.localeCompare(right.id);
    });
  }

  private addRow(entityId: string, label: string, depth = 0, hasChildren = false, isCollapsed = false): void {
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
    row.dataset.uiInteractive = 'true';
    row.dataset.pointerBarrier = 'true';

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

    const labelNode = document.createTextNode(label);
    row.appendChild(labelNode);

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

  private removeRow(entityId: string): void {
    const row = this.rowMap.get(entityId);
    if (!row) return;
    row.remove();
    this.rowMap.delete(entityId);
    this.selectedIds.delete(entityId);
    this.collapsedIds.delete(entityId);
  }

  private toggleCollapsed(entityId: string): void {
    if (this.collapsedIds.has(entityId)) {
      this.collapsedIds.delete(entityId);
    } else {
      this.collapsedIds.add(entityId);
    }
    this.renderRows();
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
        this.gameBus?.emit('EDITOR_RENAME_ENTITY_REQUESTED', { entityId, newName });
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
    if (!this.renameInput) return;
    if (this.renameInput.parentElement) {
      this.renameInput.parentElement.removeChild(this.renameInput);
    }
    this.renameInput = null;
  }

  updateRow(entityId: string, label: string): void {
    const row = this.rowMap.get(entityId);
    if (!row) {
      this.renderRows();
      return;
    }

    row.dataset.label = label;
    const firstChild = row.firstChild;
    if (firstChild && firstChild.nodeType === Node.ELEMENT_NODE) {
      row.replaceChildren(firstChild, document.createTextNode(label));
    } else {
      row.replaceChildren(document.createTextNode(label));
    }
  }

  private setSelected(selectedIds: Set<string>): void {
    this.selectedIds = new Set(selectedIds);
    for (const [id, row] of this.rowMap.entries()) {
      if (this.selectedIds.has(id)) {
        row.style.background = 'var(--suite-accent-soft)';
        row.style.color = 'var(--suite-fg-0)';
      } else {
        row.style.background = 'transparent';
        row.style.color = 'var(--suite-fg-0)';
      }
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

    window.addEventListener('click', () => this.hideContextMenu());
    window.addEventListener('blur', () => this.hideContextMenu());
    return menu;
  }

  private renderContextMenu(): void {
    this.contextMenu.replaceChildren();

    const target = this.contextTargetId;
    const hasChildren = !!(target && this.sceneGraph && this.sceneGraph.getChildren(target).length > 0);
    const isCollapsed = !!(target && this.collapsedIds.has(target));
    const actions: Array<{ id: string; label: string; enabled: boolean }> = [
      { id: 'toggle', label: hasChildren ? (isCollapsed ? 'Expand children' : 'Collapse children') : 'Collapse/Expand', enabled: hasChildren },
      { id: 'rename', label: 'Rename', enabled: !!target },
      { id: 'duplicate', label: 'Duplicate', enabled: !!target },
      { id: 'delete', label: 'Delete', enabled: !!target },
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
      button.addEventListener('click', () => {
        const targetId = this.contextTargetId;
        if (!targetId) {
          this.hideContextMenu();
          return;
        }
        if (action.id === 'delete') {
          this.gameBus?.emit('EDITOR_DELETE_ENTITY_REQUESTED', { entityId: targetId });
        } else if (action.id === 'rename') {
          const row = this.rowMap.get(targetId);
          if (row) {
            this.openRenameOverlay(targetId, row.dataset.label ?? '', row.getBoundingClientRect());
          }
        } else if (action.id === 'duplicate') {
          this.gameBus?.emit('EDITOR_DUPLICATE_ENTITY_REQUESTED', { entityId: targetId });
        } else if (action.id === 'toggle' && hasChildren) {
          this.toggleCollapsed(targetId);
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
