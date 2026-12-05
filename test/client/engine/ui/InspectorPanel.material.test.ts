// @vitest-environment happy-dom
//
// The inspector's Material section is where the user changes a model's colour.
// Composite prefabs expose per-part colour (each part is editable, never a
// top-level swatch collapse); primitive bodies expose colour, emissive and a
// generated surface texture.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Entity, gameBus } from '@engine/1-kernel/core/public-api';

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

function compositePayload(): unknown {
  return {
    entityId: 'e1',
    entityType: 'prop',
    transform: {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    },
    components: [
      {
        name: 'render',
        data: {
          meshType: 'composite',
          color: 0xffffff,
          compositeParts: [
            { name: 'body', type: 'box', color: '#6c2e2c', scale: [1, 1, 1], position: [0, 0, 0] },
            { name: 'head', type: 'box', color: '#892b2e', scale: [0.5, 0.5, 0.5], position: [0, 1, 0] },
          ],
        },
      },
    ],
  };
}

function primitivePayload(): unknown {
  return {
    entityId: 'e2',
    entityType: 'prop',
    transform: {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    },
    components: [
      {
        name: 'render',
        data: {
          meshType: 'box',
          color: 0xffffff,
          emissive: 0,
          emissiveIntensity: 0,
          roughness: 0.8,
          metalness: 0,
          wireframe: false,
          surfaceTexture: 'none',
          surfaceRepeat: { x: 1, y: 1 },
          geometry: { width: 1, height: 1, depth: 1 },
        },
      },
    ],
  };
}

describe('InspectorPanel material editor', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    state.entity = new Entity('e1', 'prop', {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    });
  });

  it('renders a per-part colour input for each composite part', () => {
    const selectionStore = new EditorSelectionStore();
    const panel = new InspectorPanel({ selectionStore, toggleFeature: vi.fn(), requestTool: vi.fn() });
    selectionStore.selectEntity('e1', 'prop');
    gameBus.emit('EDITOR_ENTITY_SELECTED', compositePayload() as never);

    const root = panel.getElement();
    expect(root.textContent).toContain('Material');
    const colourInputs = Array.from(root.querySelectorAll<HTMLInputElement>('input[type="color"]'));
    expect(colourInputs.length).toBe(2);
    expect(colourInputs[0].value).toBe('#6c2e2c');
    expect(colourInputs[1].value).toBe('#892b2e');

    panel.destroy();
  });

  it('emits a per-part composite colour update for the named part only', () => {
    const selectionStore = new EditorSelectionStore();
    const panel = new InspectorPanel({ selectionStore, toggleFeature: vi.fn(), requestTool: vi.fn() });
    selectionStore.selectEntity('e1', 'prop');
    gameBus.emit('EDITOR_ENTITY_SELECTED', compositePayload() as never);

    const update = vi.fn();
    const off = gameBus.on('EDITOR_UPDATE_COMPONENT', update);

    const colourInputs = Array.from(
      panel.getElement().querySelectorAll<HTMLInputElement>('input[type="color"]'),
    );
    colourInputs[0].value = '#ff0000';
    colourInputs[0].dispatchEvent(new Event('change', { bubbles: true }));

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        entityId: 'e1',
        componentName: 'render',
        path: ['compositeParts', 0, 'color'],
        value: '#ff0000',
        source: 'editor_inspector',
      }),
    );
    // The sibling part is not touched.
    expect(update).not.toHaveBeenCalledWith(
      expect.objectContaining({ path: ['compositeParts', 1, 'color'] }),
    );

    off();
    panel.destroy();
  });

  it('renders colour, emissive and surface texture controls for a primitive body', () => {
    const selectionStore = new EditorSelectionStore();
    const panel = new InspectorPanel({ selectionStore, toggleFeature: vi.fn(), requestTool: vi.fn() });
    selectionStore.selectEntity('e2', 'prop');
    gameBus.emit('EDITOR_ENTITY_SELECTED', primitivePayload() as never);

    const root = panel.getElement();
    expect(root.textContent).toContain('Material');
    expect(root.textContent).toContain('Color');
    expect(root.textContent).toContain('Emissive');
    expect(root.textContent).toContain('Emissive Intensity');
    expect(root.textContent).toContain('Surface Texture');
    expect(root.textContent).toContain('Texture Tiles');
    expect(root.textContent).toContain('Roughness');
    expect(root.textContent).toContain('Metalness');

    panel.destroy();
  });

  it('emits colour, emissive and surface texture updates for a primitive body', () => {
    const selectionStore = new EditorSelectionStore();
    const panel = new InspectorPanel({ selectionStore, toggleFeature: vi.fn(), requestTool: vi.fn() });
    selectionStore.selectEntity('e2', 'prop');
    gameBus.emit('EDITOR_ENTITY_SELECTED', primitivePayload() as never);

    const update = vi.fn();
    const off = gameBus.on('EDITOR_UPDATE_COMPONENT', update);

    const root = panel.getElement();
    const colourInput = root.querySelectorAll<HTMLInputElement>('input[type="color"]')[0]!;
    colourInput.value = '#ff5500';
    colourInput.dispatchEvent(new Event('change', { bubbles: true }));

    const textureSelect = root.querySelectorAll('select')[0]!;
    textureSelect.value = 'stone';
    textureSelect.dispatchEvent(new Event('change', { bubbles: true }));

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ entityId: 'e2', componentName: 'render', path: ['color'], value: 0xff5500, source: 'editor_inspector' }),
    );
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ entityId: 'e2', componentName: 'render', path: ['surfaceTexture'], value: 'stone', source: 'editor_inspector' }),
    );

    off();
    panel.destroy();
  });
});
