import type { Entity } from '@engine/1-kernel/core/public-api';

export interface EditorMenuEntityListContext {
  menuElement: HTMLElement | null;
  selectedEntityId: string | null;
  getEntities: () => Entity[];
  getEntityById: (entityId: string) => Entity | null;
  getEntityDisplayName: (entity: Entity) => string;
  isEditableSceneEntity: (entity: Entity) => boolean;
  isPlayerEntity: (entity: Entity) => boolean;
  onSelectEntity: (entity: Entity) => void;
}

export function renderEntityList(context: EditorMenuEntityListContext): void {
  const itemsContainer = context.menuElement?.querySelector('#editor-entity-items');
  if (!itemsContainer) return;

  const sceneObjects = context.getEntities().filter((e: Entity) => context.isEditableSceneEntity(e));
  const playerEntities = context.getEntities().filter((e: Entity) => context.isPlayerEntity(e));

  if (sceneObjects.length === 0 && playerEntities.length === 0) {
    itemsContainer.innerHTML = '<div style="color:#505050;font-size:11px;">No scene objects</div>';
    return;
  }

  const renderItem = (entity: Entity, labelPrefix: string, accentColor: string): string => {
    const isSelected = context.selectedEntityId === entity.id;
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
        <div>${labelPrefix}${context.getEntityDisplayName(entity)}</div>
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
  itemsContainer.querySelectorAll('.editor-entity-item').forEach((item) => {
    item.addEventListener('click', () => {
      const entityId = (item as HTMLElement).getAttribute('data-entity-id');
      if (!entityId) return;
      const entity = context.getEntityById(entityId);
      if (entity) {
        context.onSelectEntity(entity);
      }
    });
  });
}
