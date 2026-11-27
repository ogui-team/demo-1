// @vitest-environment happy-dom
//
// Milestone 24 — plugin/extension registries.

import { describe, expect, it, vi } from 'vitest';
import { EditorPluginRegistry } from '@engine/1-kernel/core/public-api';

describe('EditorPluginRegistry', () => {
  it('registers and resolves inspectors, asset types, toolbar actions and overlays', () => {
    const reg = new EditorPluginRegistry();
    const render = vi.fn();
    reg.registerCustomInspector({ componentType: 'health', render });
    reg.registerAssetType({ extension: 'GLB', icon: 'cube' });
    const exec = vi.fn();
    reg.registerToolbarAction({ id: 'explode', tooltip: 'Explode', execute: exec });
    reg.registerViewportOverlay({ id: 'grid', renderPass: render });

    expect(reg.getInspector('health')?.render).toBe(render);
    expect(reg.getAssetType('glb')?.icon).toBe('cube'); // case-insensitive
    expect(reg.getToolbarAction('explode')?.tooltip).toBe('Explode');
    expect(reg.listOverlays().length).toBe(1);

    reg.getToolbarAction('explode')!.execute({});
    expect(exec).toHaveBeenCalledTimes(1);
  });
});