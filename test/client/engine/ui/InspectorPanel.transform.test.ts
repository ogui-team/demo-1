// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Entity, gameBus } from '@engine/1-kernel/core/public-api';

const state = vi.hoisted(() => ({
  entity: null as Entity | null,
  refreshSelectedTransform: vi.fn(),
  getEntityManager: vi.fn(() => ({ getEntity: () => state.entity })),
  getGizmoSystem: vi.fn(() => ({ refreshSelectedTransform: state.refreshSelectedTransform })),
}));

// Partial: the closed two-getter literal this replaces left
// `InspectorPanel.renderWorldSettings` (InspectorPanel.ts:396) calling
// `Engine.getStateManagerInstance()`, which was undefined, and all three cases
// died in the constructor before reaching an assertion.
vi.mock('@engine/4-runtime/runtime/foundation/Engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@engine/4-runtime/runtime/foundation/Engine')>()),
  getEntityManager: state.getEntityManager,
  getGizmoSystem: state.getGizmoSystem,
}));

import { InspectorPanel } from '@engine/4-runtime/ui/docking/InspectorPanel';
import { EditorSelectionStore } from '@engine/4-runtime/ui/docking/EditorSelectionStore';

function payload(entity: Entity) {
  return {
    entityId: entity.id,
    entityType: entity.type,
    transform: {
      position: entity.getPosition(),
      rotation: entity.getRotation(),
      scale: entity.getScale(),
    },
    components: entity.getComponents().map((component) => ({ name: component.name, data: component.data })),
  };
}

describe('InspectorPanel numeric transform editor', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    state.refreshSelectedTransform.mockClear();
    state.entity = new Entity('inspector-1', 'Object', {
      position: { x: 1.25, y: -2.5, z: 3.75 },
      rotation: { x: Math.PI / 2, y: Math.PI, z: -Math.PI / 2 },
      scale: { x: 1, y: 2, z: 3 },
    });
  });

  it('renders position in meters and rotation in normalized degrees', () => {
    const selectionStore = new EditorSelectionStore();
    const panel = new InspectorPanel({
      selectionStore,
      toggleFeature: vi.fn(),
      requestTool: vi.fn(),
    });
    selectionStore.selectEntity('inspector-1', 'Object');
    gameBus.emit('EDITOR_ENTITY_SELECTED', payload(state.entity!) as never);

    const root = panel.getElement();
    expect(root.textContent).toContain('Position (m)');
    expect(root.textContent).toContain('Rotation (degrees)');
    const inputs = Array.from(root.querySelectorAll<HTMLInputElement>('input[type="number"]'));
    expect(inputs.slice(0, 6).map((input) => input.value)).toEqual([
      '1.25', '-2.50', '3.75',
      '90.0', '180.0', '270.0',
    ]);

    panel.destroy();
  });

  it('commits typed rotation as radians and refreshes the gizmo immediately', () => {
    const selectionStore = new EditorSelectionStore();
    const panel = new InspectorPanel({ selectionStore, toggleFeature: vi.fn(), requestTool: vi.fn() });
    selectionStore.selectEntity('inspector-1', 'Object');
    gameBus.emit('EDITOR_ENTITY_SELECTED', payload(state.entity!) as never);
    const update = vi.fn();
    const off = gameBus.on('EDITOR_UPDATE_COMPONENT', update);

    const yaw = panel.getElement().querySelectorAll<HTMLInputElement>('input[type="number"]')[4]!;
    yaw.value = '270';
    yaw.dispatchEvent(new Event('input', { bubbles: true }));

    expect(update).toHaveBeenCalledWith(expect.objectContaining({
      entityId: 'inspector-1',
      path: ['rotation', 'y'],
      value: 3 * Math.PI / 2,
      source: 'editor_inspector',
    }));
    expect(state.refreshSelectedTransform).toHaveBeenCalled();

    off();
    panel.destroy();
  });

  it('hides transform controls for immovable entities', () => {    state.entity!.addComponent({ name: 'locked', data: { immovable: true } });
    const selectionStore = new EditorSelectionStore();
    const panel = new InspectorPanel({ selectionStore, toggleFeature: vi.fn(), requestTool: vi.fn() });
    selectionStore.selectEntity('inspector-1', 'Object');
    gameBus.emit('EDITOR_ENTITY_SELECTED', payload(state.entity!) as never);

    expect(panel.getElement().textContent).not.toContain('Position (m)');
    panel.destroy();
  });

  it('keeps the field the user is typing into alive when the same selection is republished', () => {
    const selectionStore = new EditorSelectionStore();
    const panel = new InspectorPanel({ selectionStore, toggleFeature: vi.fn(), requestTool: vi.fn() });
    selectionStore.selectEntity('inspector-1', 'Object');
    gameBus.emit('EDITOR_ENTITY_SELECTED', payload(state.entity!) as never);

    // Stands in for ComponentInspector, which is what actually writes a typed
    // value back into the entity. Without it the panel would correctly re-read
    // the unchanged entity and rewrite the field.
    const off = gameBus.on('EDITOR_UPDATE_COMPONENT', (update: any) => {
      if (update.componentName !== 'transform' || update.path[0] !== 'rotation') return;
      state.entity!.setRotation({ ...state.entity!.getRotation(), [update.path[1]]: update.value });
    });

    const first = panel.getElement().querySelectorAll<HTMLInputElement>('input[type="number"]')[4]!;
    document.body.appendChild(panel.getElement());
    first.focus();
    first.value = '12';
    first.dispatchEvent(new Event('input', { bubbles: true }));

    // `EDITOR_ENTITY_SELECTED` is republished from EntityManager's per-frame
    // update tick, so this is what the panel receives ~60 times a second while
    // an object is selected. If it rebuilds, the caret and the half-typed value
    // die with the element.
    gameBus.emit('EDITOR_ENTITY_SELECTED', payload(state.entity!) as never);
    gameBus.emit('EDITOR_ENTITY_SELECTED', payload(state.entity!) as never);

    const again = panel.getElement().querySelectorAll<HTMLInputElement>('input[type="number"]')[4]!;
    expect(again).toBe(first);
    expect(Number(again.value)).toBe(12);
    expect(document.activeElement).toBe(first);

    off();
    panel.destroy();
  });

  it('still rebuilds when a component actually changes', () => {
    const selectionStore = new EditorSelectionStore();
    const panel = new InspectorPanel({ selectionStore, toggleFeature: vi.fn(), requestTool: vi.fn() });
    selectionStore.selectEntity('inspector-1', 'Object');
    gameBus.emit('EDITOR_ENTITY_SELECTED', payload(state.entity!) as never);
    const before = panel.getElement().querySelectorAll<HTMLInputElement>('input[type="number"]')[4]!;

    state.entity!.addComponent({ name: 'stats', data: { speed: 4 } });
    gameBus.emit('EDITOR_ENTITY_SELECTED', payload(state.entity!) as never);

    const after = panel.getElement().querySelectorAll<HTMLInputElement>('input[type="number"]')[4]!;
    expect(after).not.toBe(before);
    expect(panel.getElement().textContent).toContain('stats');

    panel.destroy();
  });

  it('tracks the object past the old fixed track: the position slider re-centres on the value', () => {
    const selectionStore = new EditorSelectionStore();
    const panel = new InspectorPanel({ selectionStore, toggleFeature: vi.fn(), requestTool: vi.fn() });
    selectionStore.selectEntity('inspector-1', 'Object');
    gameBus.emit('EDITOR_ENTITY_SELECTED', payload(state.entity!) as never);

    // The default world is 500 m across; the slider track was a fixed ±100 m, so
    // anything beyond that pinned the thumb to the end and stayed pinned.
    state.entity!.setPosition({ x: 181, y: -2.5, z: 128 });
    gameBus.emit('EDITOR_ENTITY_SELECTED', payload(state.entity!) as never);

    const sliders = panel.getElement().querySelectorAll<HTMLInputElement>('input[type="range"]');
    expect(Number(sliders[0]!.value)).toBe(181);
    expect(Number(sliders[0]!.min)).toBe(156);
    expect(Number(sliders[0]!.max)).toBe(206);
    expect(Number(sliders[2]!.value)).toBe(128);

    panel.destroy();
  });
});
