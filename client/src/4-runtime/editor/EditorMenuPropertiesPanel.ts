import * as Engine from '../../0-foundation/foundation/Engine';
import type { Entity } from '@engine/1-kernel/core/public-api';
import { getEntityAttributes, setHitbox, setScriptGate, setInvisible } from '@engine/1-kernel/core/public-api';

export interface EditorMenuPropertiesPanelContext {
  menuElement: HTMLElement | null;
  selectedEntity: Entity | null;
  configEnableLogging: boolean;
  onTransformApplied: ((data: {
    id: string;
    before: { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number }; scale: { x: number; y: number; z: number } };
    after: { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number }; scale: { x: number; y: number; z: number } };
  }) => void) | null;
  getEntityDisplayName: (entity: Entity) => string;
  isPlayerEntity: (entity: Entity) => boolean;
  refreshSelectedEntity: () => void;
}

export function renderPropertiesPanel(context: EditorMenuPropertiesPanelContext): void {
  const propertiesContent = context.menuElement?.querySelector('#editor-properties-content');
  const transformSystem = Engine.getTransformSystem();
  const stateManager = Engine.getStateManagerInstance();

  if (!propertiesContent || !context.selectedEntity || !transformSystem || !stateManager) {
    if (propertiesContent) {
      propertiesContent.innerHTML = '<div style="color:#505050;font-size:11px;">Select an entity</div>';
    }
    return;
  }

  const entity = context.selectedEntity;
  const transform = transformSystem.getTransform(entity);
  const isPlayer = context.isPlayerEntity(entity);
  const prefabName = entity.getComponent('prefab')?.data?.prefabName as string | undefined;
  const prefabTags = entity.getComponent('prefab')?.data?.tags as string[] | undefined;
  const renderData = entity.getComponent('render')?.data as { meshType?: string; color?: number } | undefined;
  const currentMeshType = renderData?.meshType ?? 'capsule';
  const currentColorHex = renderData?.color != null
    ? '#' + renderData.color.toString(16).padStart(6, '0')
    : (isPlayer ? '#ffff00' : '#ffffff');
  const sceneGraph = Engine.getSceneGraph();
  const hierarchyPath = sceneGraph ? sceneGraph.getHierarchyPath(entity.id) : [entity.id];
  const parentId = sceneGraph?.getParent(entity.id) ?? null;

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

  const inputStyle = `
    width:100%;box-sizing:border-box;padding:4px 6px;
    background:#111111;color:#c0c0c0;
    border:1px solid rgba(80,80,80,0.45);
    font-family:'Courier New',Courier,monospace;font-size:11px;
    outline:none;
    -moz-appearance:textfield;
  `;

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
        <div style="color:#c0c0c0;letter-spacing:1px;">${context.getEntityDisplayName(entity)}</div>
        <div style="color:#727272;font-size:9px;margin-top:3px;letter-spacing:1px;">${isPlayer ? 'RUNTIME PLAYER' : prefabName ? 'PREFAB INSTANCE' : 'EDITOR OBJECT'}</div>
        <div style="color:#484848;font-size:9px;margin-top:2px;word-break:break-all;">${entity.id}</div>
      </div>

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
    </div>
  `;

  propertiesContent.querySelectorAll<HTMLInputElement>('input[type=number]').forEach(inp => inp.classList.add('ep-num'));

  const applyTransform = (): void => {
    const before = {
      position: { ...entity.getPosition() },
      rotation: { ...entity.getRotation() },
      scale: { ...entity.getScale() },
    };
    const px = parseFloat((propertiesContent.querySelector('#ep_pos_x') as HTMLInputElement).value) || 0;
    const py = parseFloat((propertiesContent.querySelector('#ep_pos_y') as HTMLInputElement).value) || 0;
    const pz = parseFloat((propertiesContent.querySelector('#ep_pos_z') as HTMLInputElement).value) || 0;
    const rx = parseFloat((propertiesContent.querySelector('#ep_rot_x') as HTMLInputElement).value) || 0;
    const ry = parseFloat((propertiesContent.querySelector('#ep_rot_y') as HTMLInputElement).value) || 0;
    const rz = parseFloat((propertiesContent.querySelector('#ep_rot_z') as HTMLInputElement).value) || 0;
    const sx = parseFloat((propertiesContent.querySelector('#ep_scl_x') as HTMLInputElement).value) || 1;
    const sy = parseFloat((propertiesContent.querySelector('#ep_scl_y') as HTMLInputElement).value) || 1;
    const sz = parseFloat((propertiesContent.querySelector('#ep_scl_z') as HTMLInputElement).value) || 1;
    entity.setPosition({ x: px, y: py, z: pz });
    entity.setRotation({ x: rx, y: ry, z: rz });
    entity.setScale({ x: sx, y: sy, z: sz });

    const er = Engine.getEntityRenderer();
    const mesh = er?.getMeshForEntity(entity.id) as any;
    if (mesh) {
      mesh.position.set(px, py, pz);
      mesh.rotation.set(rx, ry, rz);
      mesh.scale.set(sx, sy, sz);
    }
    if (context.selectedEntity?.id === entity.id) {
      Engine.getGizmoSystem()?.attachEntity(entity);
    }

    context.onTransformApplied?.({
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

  if (!isPlayer) {
    const hitboxCheckbox = propertiesContent.querySelector('.editor-attr-hitbox') as HTMLInputElement;
    const gateCheckbox = propertiesContent.querySelector('.editor-attr-gate') as HTMLInputElement;
    const invisibleCheckbox = propertiesContent.querySelector('.editor-attr-invisible') as HTMLInputElement;

    hitboxCheckbox?.addEventListener('change', () => {
      setHitbox(entity, stateManager, hitboxCheckbox.checked);
    });

    gateCheckbox?.addEventListener('change', () => {
      setScriptGate(entity, stateManager, gateCheckbox.checked);
    });

    invisibleCheckbox?.addEventListener('change', () => {
      setInvisible(entity, stateManager, invisibleCheckbox.checked);
      const entityRenderer = Engine.getEntityRenderer();
      if (entityRenderer) {
        entityRenderer.syncEntity(entity);
      }
    });
  }

  if (isPlayer) {
    const applyBtn = propertiesContent.querySelector('#editor-apply-appearance') as HTMLButtonElement;
    applyBtn?.addEventListener('click', () => {
      const colorInput = propertiesContent.querySelector('#editor-player-color') as HTMLInputElement;
      const colorHex = colorInput?.value ?? '#ffff00';
      const colorNum = parseInt(colorHex.replace('#', ''), 16);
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
    context.refreshSelectedEntity();
    Engine.getGizmoSystem()?.attachEntity(entity);
  });
}
