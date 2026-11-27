// @vitest-environment happy-dom
//
// Deferred item from docs/SESSION_HANDOFF_2026-11-27_editor-marathon-m24.md:
// the M24 EditorShell/DockLayout DOM adapter. Proves the headless view-model
// renders panels, drives the inspector from the live EditorSelectionStore, and
// exposes the viewport body the InfiniteGrid render path attaches to.

import { describe, expect, it, vi } from 'vitest';
import {
  EditorPluginRegistry,
  EditorShell,
  WORKSPACE_PRESETS,
  flattenPanels,
} from '@engine/1-kernel/core/public-api';
import type { ComponentMeta } from '@engine/1-kernel/core/public-api';
import { EditorSelectionStore } from '@engine/4-runtime/ui/docking/EditorSelectionStore';
import { EditorShellMount } from '@engine/4-runtime/editor/shell/EditorShellMount';

const COMPONENTS: ComponentMeta = { speed: { key: 'speed', type: 'number' } };

describe('EditorShellMount', () => {
  it('renders a panel container for every panel in the layout', () => {
    const shell = new EditorShell(new EditorPluginRegistry(), 'level');
    const host = document.createElement('div');
    const mount = new EditorShellMount({ shell, layout: WORKSPACE_PRESETS.level });
    mount.mount(host);

    const rendered = Array.from(host.querySelectorAll('[data-panel-id]')).map(
      (el) => (el as HTMLElement).dataset.panelId,
    );
    expect(rendered.sort()).toEqual(flattenPanels(WORKSPACE_PRESETS.level!).sort());
    mount.destroy();
  });

  it('mounts a toolbar button per registered action and executes it on click', () => {
    const registry = new EditorPluginRegistry();
    const execute = vi.fn();
    registry.registerToolbarAction({ id: 'explode', tooltip: 'Explode', execute });
    const shell = new EditorShell(registry, 'level');
    const host = document.createElement('div');
    new EditorShellMount({ shell, toolbarContext: { seed: 7 } }).mount(host);

    const button = host.querySelector('.editor-shell-tool') as HTMLButtonElement;
    expect(button).not.toBeNull();
    button.click();
    expect(execute).toHaveBeenCalledWith({ seed: 7 });
  });

  it('feeds the inspector from the live selection store', () => {
    const shell = new EditorShell(new EditorPluginRegistry(), 'level');
    const selectionStore = new EditorSelectionStore();
    const host = document.createElement('div');
    const mount = new EditorShellMount({
      shell,
      selectionStore,
      resolveComponents: (state) => (state.type === 'entity' ? [COMPONENTS] : []),
    });
    mount.mount(host);

    const inspector = mount.getPanelBody('inspector')!;
    expect(inspector.querySelector('.editor-shell-empty')).not.toBeNull();

    selectionStore.selectEntity('e1', 'Speedy');
    const input = inspector.querySelector('input[data-field-key="speed"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.type).toBe('number');
    mount.destroy();
  });

  it('invokes a custom renderer for the viewport panel and exposes its body', () => {
    const shell = new EditorShell(new EditorPluginRegistry(), 'level');
    const host = document.createElement('div');
    const renderViewport = vi.fn((body: HTMLElement) => {
      body.dataset.gridMounted = 'yes';
    });
    const mount = new EditorShellMount({
      shell,
      renderers: { viewport: renderViewport },
    });
    mount.mount(host);

    expect(renderViewport).toHaveBeenCalledTimes(1);
    const viewport = mount.getViewportBody();
    expect(viewport).not.toBeNull();
    expect((viewport as HTMLElement).dataset.gridMounted).toBe('yes');
    mount.destroy();
  });

  it('removes its DOM and unsubscribes on destroy', () => {
    const shell = new EditorShell(new EditorPluginRegistry(), 'level');
    const selectionStore = new EditorSelectionStore();
    const host = document.createElement('div');
    const mount = new EditorShellMount({ shell, selectionStore });
    mount.mount(host);
    expect(host.querySelector('.editor-shell-mount')).not.toBeNull();

    mount.destroy();
    expect(host.querySelector('.editor-shell-mount')).toBeNull();
    // A selection after destroy must not throw or resurrect the DOM.
    expect(() => selectionStore.selectEntity('e1')).not.toThrow();
    expect(host.querySelector('.editor-shell-mount')).toBeNull();
  });
});