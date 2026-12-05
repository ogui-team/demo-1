// @vitest-environment happy-dom
//
// The inspector's Enemy section: editor-placed enemies (a `gameplay`
// component) expose their AI type, HP and speed per entity — the fields
// `DummyEnemySystem.seedFromEditorEntities` reads on the first play cycle.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Entity, gameBus } from '@engine/1-kernel/core/public-api';
import { DummyEnemySystem } from '@engine/2-systems/gameplay/systems/spawning/DummyEnemySystem';

const state = vi.hoisted(() => ({
  entity: null as Entity | null,
  getEntityManager: vi.fn(() => ({ getEntity: () => state.entity })),
  getGizmoSystem: vi.fn(() => ({})),
}));

vi.mock('@engine/4-runtime/runtime/foundation/Engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@engine/4-runtime/runtime/foundation/Engine')>()),
  getEntityManager: state.getEntityManager,
  getGizmoSystem: state.getGizmoSystem,
}));

import { InspectorPanel } from '@engine/4-runtime/ui/docking/InspectorPanel';
import { EditorSelectionStore } from '@engine/4-runtime/ui/docking/EditorSelectionStore';

function enemyPayload(): unknown {
  return {
    entityId: 'e9',
    entityType: 'Prefab_Enemy',
    transform: {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    },
    components: [
      { name: 'gameplay', data: { aiType: 'bloodspawn', hp: 160, speed: 3.6 } },
    ],
  };
}

describe('InspectorPanel enemy editor', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    state.entity = new Entity('e9', 'Prefab_Enemy', {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    });
  });

  it('renders the enemy settings with the authored values', () => {
    const selectionStore = new EditorSelectionStore();
    const panel = new InspectorPanel({ selectionStore, toggleFeature: vi.fn(), requestTool: vi.fn() });
    selectionStore.selectEntity('e9', 'Prefab_Enemy');
    gameBus.emit('EDITOR_ENTITY_SELECTED', enemyPayload() as never);

    const root = panel.getElement();
    const selects = Array.from(root.querySelectorAll('select'));
    const aiTypeSelect = selects.find((select) => select.value === 'bloodspawn');
    expect(aiTypeSelect).toBeTruthy();
    expect(aiTypeSelect!.options.length).toBeGreaterThan(1);
    for (const name of DummyEnemySystem.editorAiTypeNames()) {
      expect(Array.from(aiTypeSelect!.options).some((option) => option.value === name)).toBe(true);
    }
    const hp = Array.from(root.querySelectorAll<HTMLInputElement>('input[type="number"]')).find(
      (input) => input.value === '160',
    );
    expect(hp).toBeTruthy();

    panel.destroy();
  });

  it('emits component updates for AI type, HP and speed', () => {
    const selectionStore = new EditorSelectionStore();
    const panel = new InspectorPanel({ selectionStore, toggleFeature: vi.fn(), requestTool: vi.fn() });
    selectionStore.selectEntity('e9', 'Prefab_Enemy');
    gameBus.emit('EDITOR_ENTITY_SELECTED', enemyPayload() as never);

    const update = vi.fn();
    const off = gameBus.on('EDITOR_UPDATE_COMPONENT', update);

    const otherAiType = DummyEnemySystem.editorAiTypeNames().find((name) => name !== 'bloodspawn');
    expect(otherAiType).toBeTruthy();
    const aiTypeSelect = Array.from(panel.getElement().querySelectorAll('select'))
      .find((select) => select.value === 'bloodspawn');
    aiTypeSelect!.value = otherAiType!;
    aiTypeSelect!.dispatchEvent(new Event('change', { bubbles: true }));
    expect(update).toHaveBeenCalledWith(expect.objectContaining({
      entityId: 'e9',
      componentName: 'gameplay',
      path: ['aiType'],
      value: otherAiType,
    }));

    const hpInput = Array.from(panel.getElement().querySelectorAll<HTMLInputElement>('input[type="number"]'))
      .find((input) => input.value === '160');
    hpInput!.value = '200';
    hpInput!.dispatchEvent(new Event('change', { bubbles: true }));
    expect(update).toHaveBeenCalledWith(expect.objectContaining({
      componentName: 'gameplay',
      path: ['hp'],
      value: 200,
    }));

    off();
    panel.destroy();
  });
});
