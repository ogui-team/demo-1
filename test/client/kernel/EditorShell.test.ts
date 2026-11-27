// @vitest-environment happy-dom
//
// UI shell mount foundation — dock layout model + shell view-model.

import { describe, expect, it, vi } from 'vitest';
import {
  EditorPluginRegistry, EditorShell, flattenPanels, findPanel, replacePanel,
  serializeLayout, deserializeLayout, panel, split, tabs, WORKSPACE_PRESETS,
} from '@engine/1-kernel/core/public-api';

describe('DockLayout', () => {
  it('flattens panels and finds/replaces them', () => {
    const tree = split('row', [panel('outliner'), tabs([panel('viewport'), panel('assets')])]);
    expect(flattenPanels(tree)).toEqual(['outliner', 'viewport', 'assets']);
    expect(findPanel(tree, 'assets')).toMatchObject({ type: 'panel', id: 'assets' });
    const replaced = replacePanel(tree, 'assets', 'material-graph');
    expect(flattenPanels(replaced)).toContain('material-graph');
  });

  it('round-trips through serialize/deserialize and falls back on garbage', () => {
    const tree = WORKSPACE_PRESETS.level!;
    const restored = deserializeLayout(serializeLayout(tree), tree);
    expect(flattenPanels(restored)).toEqual(flattenPanels(tree));
    expect(deserializeLayout('not json', tree)).toBe(tree);
  });
});

describe('EditorShell', () => {
  it('composes registry toolbar/overlays and schema fields for a selection', () => {
    const registry = new EditorPluginRegistry();
    const exec = vi.fn();
    registry.registerToolbarAction({ id: 'explode', execute: exec });
    registry.registerViewportOverlay({ id: 'grid', renderPass: vi.fn() });
    registry.registerCustomInspector({ componentType: 'health', render: vi.fn() });

    const shell = new EditorShell(registry, 'level');
    expect(shell.toolbar().map((a) => a.id)).toContain('explode');
    expect(shell.overlays().length).toBe(1);
    expect(shell.customDrawer('health')).not.toBeNull();

    const fields = shell.inspectorFields({
      entityId: 'e1',
      components: [{ speed: { key: 'speed', type: 'number' } }],
    });
    expect(fields.map((f) => f.key)).toEqual(['speed']);
  });

  it('intersects fields for a heterogeneous multi-selection', () => {
    const shell = new EditorShell();
    const fields = shell.inspectorFields({
      entityId: 'e1',
      components: [
        { speed: { key: 'speed', type: 'number' } },
        { damage: { key: 'damage', type: 'number' } },
      ],
    });
    expect(fields).toEqual([]); // no common field
  });
});