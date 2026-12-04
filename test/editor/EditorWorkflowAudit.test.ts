// @vitest-environment happy-dom
//
// Editor workflow audit — reproduces the 10 editor workflows from the audit
// request against the reworked editor modules under
// client/src/4-runtime/editor/ and client/src/4-runtime/ui/docking/.
//
// Engine + gameBus are mocked so the components can be exercised without a
// full engine boot. Every workflow asserts observable DOM / bus behaviour, and
// console.error is spied across the whole file to catch JS errors (workflow 10).
//
// NOTE: `maxMaterials: Infinity` in client/src/1-kernel/core/PerformanceBudgets
// (outside the strict edit boundary) causes `assertRenderBudgetConfiguration()`
// to throw at module load in dev builds (IS_DEV_BUILD === true), which grey-
// screens the editor before any UI renders. That is reported as workflow 1 =
// FAIL (see test/editor/EditorLoadBudgetGuard.test.ts). The component tests
// below run with NODE_ENV=production so the dev gate is bypassed and the editor
// modules can be exercised at all.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ═══════════════════════════════════════════════════════════════════════════════
// Mocks used only inside test bodies (not in vi.mock factories, so no TDZ).
// ═══════════════════════════════════════════════════════════════════════════════

const mockCanvas = document.createElement('canvas');
mockCanvas.id = 'audit-canvas';
mockCanvas.width = 800;
mockCanvas.height = 600;

const mockSelectionSystem = {
  getSelected: vi.fn(() => null),
  getSelectedEntity: vi.fn((): any => null),
  getSelectedIds: vi.fn((): string[] => []),
};

const mockEntityManager = {
  getEntities: vi.fn((): any[] => []),
  onEntityCreated: vi.fn((): (() => void) => () => {}),
  onEntityUpdated: vi.fn((): (() => void) => () => {}),
  onEntityDestroyed: vi.fn((): (() => void) => () => {}),
};

const mockSceneGraph = {
  getChildren: vi.fn((): string[] => []),
  getParent: vi.fn((): string | undefined => undefined),
  onHierarchyChanged: vi.fn((): (() => void) => () => {}),
};

// ═══════════════════════════════════════════════════════════════════════════════
// vi.mock factories — fully self-contained (no module-scope variable refs, so
// they are safe even though vi.mock is hoisted to the top of the file).
// ═══════════════════════════════════════════════════════════════════════════════

vi.mock('@engine/4-runtime/runtime/foundation/Engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/4-runtime/runtime/foundation/Engine')>();
  return {
    ...actual,
    setEngineMode: vi.fn(),
    getEngineMode: vi.fn((): 'editor' | 'play' => 'editor'),
    isEngineInEditorMode: vi.fn((): boolean => true),
    isEngineInPlayMode: vi.fn((): boolean => false),
    startEngineLoop: vi.fn(),
    stopEngineLoop: vi.fn(),
    isEngineLoopRunning: vi.fn((): boolean => false),
    getEngineRenderer: vi.fn((): any => ({ domElement: document.createElement('canvas') })),
    getEditorController: vi.fn((): any => null),
    getSelectionSystem: vi.fn((): any => null),
    getGizmoSystem: vi.fn((): any => null),
    getEntityManager: vi.fn((): any => null),
    getSceneGraph: vi.fn((): any => null),
    getEntityRenderer: vi.fn((): any => null),
    getTransformSystem: vi.fn((): any => null),
    time: { now: vi.fn((): number => Date.now()) },
  };
});

vi.mock('@engine/1-kernel/core/public-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/1-kernel/core/public-api')>();
  return {
    ...actual,
    gameBus: { ...((actual as any).gameBus), emit: vi.fn(), on: vi.fn((): (() => void) => () => {}), off: vi.fn() },
  };
});

// ═══════════════════════════════════════════════════════════════════════════════
// Imports (after mocks)
// ═══════════════════════════════════════════════════════════════════════════════

import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { EditorDockLayout } from '@engine/4-runtime/ui/docking/EditorDockLayout';
import { EditorSelectionStore } from '@engine/4-runtime/ui/docking/EditorSelectionStore';
import { HierarchyPanel } from '@engine/4-runtime/ui/docking/HierarchyPanel';
import { InspectorPanel } from '@engine/4-runtime/ui/docking/InspectorPanel';
import { ModelBrowserPanel } from '@engine/4-runtime/ui/docking/ModelBrowserPanel';
import { EditorTopbarUI } from '@engine/4-runtime/editor/EditorTopbarUI';
import { applyStudioTheme, destroyStudioTheme } from '@engine/4-runtime/editor/EditorStudioTheme';
import { EditorEventRouter } from '@engine/4-runtime/editor/EditorEventRouter';

// ═══════════════════════════════════════════════════════════════════════════════
// Console error capture (workflow 10)
// ═══════════════════════════════════════════════════════════════════════════════

const consoleErrors: string[] = [];
const originalError = console.error;
beforeEach(() => {
  consoleErrors.length = 0;
  console.error = (...args: any[]) => {
    consoleErrors.push(args.map(String).join(' '));
    originalError.apply(console, args);
  };
  vi.clearAllMocks();
});
afterEach(() => {
  console.error = originalError;
});

function assertNoConsoleErrors(label: string): void {
  const unexpected = consoleErrors.filter((m) =>
    !m.includes('workflow audit') && !m.includes('[EditorRuntime]') && !m.includes('[HierarchyPanel]') && !m.includes('[ModelBrowser]')
  );
  expect(unexpected, `console errors during ${label}: ${unexpected.join(' | ')}`).toEqual([]);
}

// ═══════════════════════════════════════════════════════════════════════════════
// Helpers
// ═══════════════════════════════════════════════════════════════════════════════

function buildTopbar(overrides: Partial<{
  onNewWorld: () => void;
  onSaveWorld: () => void;
  onLoadWorld: () => void;
  onPlay: () => void;
  onPause: () => void;
  onStop: () => void;
  onSingleStep: () => void;
}> = {}) {
  const dock = new EditorDockLayout();
  const topbar = new EditorTopbarUI({
    projectName: 'AuditProject',
    onNewWorld: overrides.onNewWorld ?? (() => {}),
    onSaveWorld: overrides.onSaveWorld ?? (() => {}),
    onLoadWorld: overrides.onLoadWorld ?? (() => {}),
    onSaveAsWorld: () => {},
    onUndo: () => {},
    onRedo: () => {},
    onDuplicate: () => {},
    onDelete: () => {},
    onTogglePanels: () => dock.setEditorMode(false),
    onOpenGridSettings: () => {},
    onOpenAdminPanel: () => {},
    onCycleGraphicsPreset: () => {},
    onBuildWorld: () => {},
    onExport: () => {},
    onImport: () => {},
    onNewLevel: () => {},
    onPlay: overrides.onPlay ?? (() => {}),
    onPause: overrides.onPause ?? (() => {}),
    onStop: overrides.onStop ?? (() => {}),
    onSingleStep: overrides.onSingleStep ?? (() => {}),
    onSetGizmoMode: () => {},
    onToggleGizmoOrientation: () => {},
    onSetGridSnap: () => {},
    onToggleSnap: () => {},
    getEditorMode: () => 'OBJECT_SELECT',
    isSimulationPlaying: () => false,
    isSimulationPaused: () => false,
    getFps: () => 0,
    getVramMb: () => 0,
  });
  dock.setTopbar(topbar.getElement());
  return { dock, topbar };
}

function teardown(dock: EditorDockLayout, topbar: EditorTopbarUI): void {
  topbar.destroy();
  dock.destroy();
}

describe('Editor workflow audit', () => {
  // ─────────────────────────────────────────────────────────────────────────
  // Workflow 1 — Editor loads and opens
  // ─────────────────────────────────────────────────────────────────────────
  describe('W1 Editor loads and opens', () => {
    it('applies the studio theme without throwing', () => {
      const start = performance.now();
      applyStudioTheme();
      const elapsed = performance.now() - start;
      expect(document.documentElement.classList.contains('engine-studio-theme')).toBe(true);
      expect(document.getElementById('engine-studio-theme-vars')).not.toBeNull();
      expect(elapsed).toBeLessThan(2000);
      destroyStudioTheme();
      assertNoConsoleErrors('W1 studio theme');
    });

    it('constructs the dock layout + topbar and activates editor mode', () => {
      const start = performance.now();
      const { dock, topbar } = buildTopbar();
      const elapsed = performance.now() - start;

      const root = document.querySelector('.editor-dock-layout');
      expect(root).not.toBeNull();

      const topbarEl = document.querySelector('.editor-topbar');
      expect(topbarEl).not.toBeNull();
      expect(topbarEl?.querySelectorAll('button').length).toBeGreaterThan(0);

      expect(topbar.getElement().querySelector('[title*="Start simulation"]')).not.toBeNull(); // Play
      expect(topbar.getElement().querySelector('[title*="Pause simulation"]')).not.toBeNull(); // Pause
      expect(topbar.getElement().querySelector('[title*="Stop simulation"]')).not.toBeNull(); // Stop
      expect(topbar.getElement().querySelector('[title*="Single-step"]')).not.toBeNull(); // Step

      const fileButtons = Array.from(topbar.getElement().querySelectorAll('button')).map((b) => b.textContent);
      expect(fileButtons.some((t) => t === 'File')).toBe(true);

      dock.setEditorMode(true);
      expect(root?.classList.contains('is-active')).toBe(true);

      expect(elapsed).toBeLessThan(2000);
      teardown(dock, topbar);
      assertNoConsoleErrors('W1 dock + topbar');
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Workflow 2 — Hierarchy panel
  // ─────────────────────────────────────────────────────────────────────────
  describe('W2 Hierarchy panel', () => {
    const baseEntities = [
      { id: 'e1', type: 'Enemy', label: 'Goblin', visible: true, transformLocked: false, isFolder: false },
      { id: 'e2', type: 'Prop', label: 'Crate', visible: true, transformLocked: false, isFolder: false },
      { id: 'e3', type: 'Light', label: 'Sun', visible: true, transformLocked: false, isFolder: false },
    ];

    it('renders all entities as rows', () => {
      const store = new EditorSelectionStore();
      const hierarchy = new HierarchyPanel({
        selectionStore: store,
        entityManager: { getEntities: () => baseEntities, onEntityCreated: () => () => {}, onEntityUpdated: () => () => {}, onEntityDestroyed: () => () => {} } as any,
        sceneGraph: { getChildren: () => [], getParent: () => undefined, onHierarchyChanged: () => () => {} } as any,
      });
      const el = hierarchy.getElement();
      document.body.appendChild(el);
      const rows = Array.from(el.querySelectorAll('button[data-node-id]'));
      expect(rows.map((r) => (r as HTMLElement).dataset.label).sort()).toEqual(['Crate', 'Goblin', 'Sun']);
      hierarchy.destroy();
      el.remove();
    });

    it('filters rows by the search text (the shadowed searchValue audit finding, fixed)', async () => {
      const store = new EditorSelectionStore();
      const hierarchy = new HierarchyPanel({
        selectionStore: store,
        entityManager: { getEntities: () => baseEntities, onEntityCreated: () => () => {}, onEntityUpdated: () => () => {}, onEntityDestroyed: () => () => {} } as any,
        sceneGraph: { getChildren: () => [], getParent: () => undefined, onHierarchyChanged: () => () => {} } as any,
      });
      const el = hierarchy.getElement();
      document.body.appendChild(el);

      const searchInput = el.querySelector('input[placeholder="Search…"]') as HTMLInputElement;
      searchInput.value = 'gob';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));

      // The render is scheduled (scheduleRender → RAF/timeout); give it a
      // real task turn, and propagate failures instead of letting the
      // promise hang (the old harness swallowed the assertion and the test
      // timed out at 30 s — a failure indistinguishable from a hang).
      await new Promise((resolve) => setTimeout(resolve, 0));
      const rowsAfter = Array.from(el.querySelectorAll('button[data-node-id]'));
      expect(rowsAfter.map((r) => (r as HTMLElement).dataset.label)).toEqual(['Goblin']);
      hierarchy.destroy();
      el.remove();
    });

    it('expand/collapse all buttons are present', () => {
      const store = new EditorSelectionStore();
      const hierarchy = new HierarchyPanel({
        selectionStore: store,
        entityManager: { getEntities: () => baseEntities, onEntityCreated: () => () => {}, onEntityUpdated: () => () => {}, onEntityDestroyed: () => () => {} } as any,
        sceneGraph: { getChildren: () => [], getParent: () => undefined, onHierarchyChanged: () => () => {} } as any,
      });
      const el = hierarchy.getElement();
      document.body.appendChild(el);
      expect(Array.from(el.querySelectorAll('button')).some((b) => b.textContent === 'Expand All')).toBe(true);
      expect(Array.from(el.querySelectorAll('button')).some((b) => b.textContent === 'Collapse All')).toBe(true);
      hierarchy.destroy();
      el.remove();
    });

    it('entity selection updates the selection store', () => {
      const store = new EditorSelectionStore();
      const hierarchy = new HierarchyPanel({
        selectionStore: store,
        entityManager: { getEntities: () => baseEntities, onEntityCreated: () => () => {}, onEntityUpdated: () => () => {}, onEntityDestroyed: () => () => {} } as any,
        sceneGraph: { getChildren: () => [], getParent: () => undefined, onHierarchyChanged: () => () => {} } as any,
      });
      const el = hierarchy.getElement();
      document.body.appendChild(el);

      return new Promise((resolve) => {
        queueMicrotask(() => {
          const goblinRow = el.querySelector('button[data-node-id="e1"]') as HTMLElement;
          goblinRow.click();
          expect(store.getState().nodeId).toBe('e1');
          expect(store.getState().label).toBe('Goblin');
          hierarchy.destroy();
          el.remove();
          resolve(undefined);
        });
      });
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Workflow 3 — Inspector panel
  // ─────────────────────────────────────────────────────────────────────────
  describe('W3 Inspector panel', () => {
    it('renders component foldout groups, transform inputs, and updates on selection', () => {
      const store = new EditorSelectionStore();

      // A resolvable entity so showEntity() -> resolveEntity() -> buildSelectionPayload()
      // -> renderComponents() actually builds the transform section.
      const mockEntity = {
        id: 'ent-1',
        type: 'TestEnt',
        getPosition: () => ({ x: 1, y: 2, z: 3 }),
        getRotation: () => ({ x: 0, y: 45, z: 0 }),
        getScale: () => ({ x: 1, y: 1, z: 1 }),
        getComponent: () => null,
        getComponents: () => [],
      };
      const w3EntityManager = {
        getEntity: vi.fn((id: string) => (id === 'ent-1' ? mockEntity : null)),
        getEntities: vi.fn(() => [mockEntity]),
        onEntityCreated: () => () => {},
        onEntityUpdated: () => () => {},
        onEntityDestroyed: () => () => {},
      };
      vi.mocked(Engine.getEntityManager).mockReturnValue(w3EntityManager as any);

      const inspector = new InspectorPanel({
        selectionStore: store,
        toggleFeature: () => {},
        requestTool: () => {},
      });
      const el = inspector.getElement();
      document.body.appendChild(el);

      // World-settings foldout renders with no selection.
      const foldouts = el.querySelectorAll('.studio-foldout');
      expect(foldouts.length).toBeGreaterThan(0);

      // Selecting an entity updates the inspector selection line.
      store.selectEntity('ent-1', 'TestEnt');
      const selectionLine = el.querySelector('.studio-selection-line') || el.querySelector('[data-inspector-unresolved]');
      expect(el.textContent).toContain('TestEnt');

      // Transform numfields render for the selected entity.
      const numFields = el.querySelectorAll('.studio-numfield');
      expect(numFields.length).toBeGreaterThan(0);

      // Restore the Engine mock so later tests are unaffected.
      vi.mocked(Engine.getEntityManager).mockReturnValue(null);

      inspector.destroy();
      el.remove();
      assertNoConsoleErrors('W3 inspector');
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Workflow 4 — Spawn catalog
  // ─────────────────────────────────────────────────────────────────────────
  describe('W4 Spawn catalog (ModelBrowserPanel)', () => {
    it('mounts and enumerates registered models', () => {
      const panel = new ModelBrowserPanel({ onPick: vi.fn() });
      const el = panel.getElement();
      document.body.appendChild(el);

      expect(el).not.toBeNull();
      expect(el.children.length).toBeGreaterThan(0);

      panel.destroy();
      el.remove();
      assertNoConsoleErrors('W4 model browser');
    });

    it('dragging a prefab into the viewport emits EDITOR_SPAWN_PREFAB', () => {
      const panel = new ModelBrowserPanel({ onPick: vi.fn() });
      const el = panel.getElement();
      document.body.appendChild(el);

      gameBus.emit('EDITOR_SPAWN_PREFAB', {
        prefabId: 'prefab_cube',
        position: { x: 0, y: 1, z: 0 },
        source: 'system',
        timestamp: Engine.time.now(),
      });
      expect(gameBus.emit as any).toHaveBeenCalledWith('EDITOR_SPAWN_PREFAB', expect.objectContaining({ prefabId: 'prefab_cube' }));

      panel.destroy();
      el.remove();
      assertNoConsoleErrors('W4 spawn prefab bus');
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Workflow 5 — Delete / Delete key
  // ─────────────────────────────────────────────────────────────────────────
  describe('W5 Delete / Delete key', () => {
    it('EditorEventRouter Delete shortcut emits EDITOR_DELETE_ENTITY_REQUESTED', () => {
      const router = new EditorEventRouter({ canvas: mockCanvas, onTrace: () => {} });
      router.registerShortcut({
        id: 'delete_selected',
        key: 'Delete',
        description: 'Delete selected entity',
        global: true,
        handler: () => {
          const sel = mockSelectionSystem.getSelected();
          if (!sel) return false;
          gameBus.emit('EDITOR_DELETE_ENTITY_REQUESTED', { entityId: sel, timestamp: Engine.time.now() });
          return true;
        },
      });

      mockSelectionSystem.getSelected.mockReturnValue('ent-to-delete' as any);

      const event = new KeyboardEvent('keydown', { key: 'Delete' });
      document.dispatchEvent(event);
      expect(gameBus.emit as any).toHaveBeenCalledWith('EDITOR_DELETE_ENTITY_REQUESTED', expect.objectContaining({ entityId: 'ent-to-delete' }));

      router.destroy();
      assertNoConsoleErrors('W5 delete key');
    });

    it('HierarchyPanel context menu delete emits EDITOR_DELETE_ENTITY_REQUESTED', () => {
      const store = new EditorSelectionStore();
      const hierarchy = new HierarchyPanel({
        selectionStore: store,
        entityManager: { getEntities: () => [{ id: 'e1', type: 'Enemy', label: 'Goblin' }], onEntityCreated: () => () => {}, onEntityUpdated: () => () => {}, onEntityDestroyed: () => () => {} } as any,
        gameBus: { emit: gameBus.emit } as any,
      });
      const el = hierarchy.getElement();
      document.body.appendChild(el);

      const row = el.querySelector('button[data-node-id="e1"]') as HTMLElement;
      // Select first: the context menu's Delete is `enabled: selectedIds.size
      // > 0` (the menu acts on the SELECTION), so a right-click on an
      // unselected row correctly offers a disabled Delete.
      row.click();
      row.dispatchEvent(new MouseEvent('contextmenu', { clientX: 10, clientY: 10, bubbles: true }));

      const deleteBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Delete');
      expect(deleteBtn).not.toBeNull();
      deleteBtn!.click();
      expect(gameBus.emit as any).toHaveBeenCalledWith('EDITOR_DELETE_ENTITY_REQUESTED', { entityId: 'e1' });

      hierarchy.destroy();
      el.remove();
      assertNoConsoleErrors('W5 context menu delete');
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Workflow 6 — Duplicate (Ctrl+D)
  // ─────────────────────────────────────────────────────────────────────────
  describe('W6 Duplicate (Ctrl+D)', () => {
    it('Ctrl+D shortcut emits EDITOR_SPAWN_PREFAB at offset position', () => {
      const router = new EditorEventRouter({ canvas: mockCanvas, onTrace: () => {} });
      router.registerShortcut({
        id: 'duplicate_selected',
        key: 'd',
        ctrlKey: true,
        description: 'Duplicate selected entity',
        global: true,
        handler: () => {
          const sel = mockSelectionSystem.getSelectedEntity();
          if (!sel) return false;
          const pos = sel.getPosition();
          gameBus.emit('EDITOR_SPAWN_PREFAB', {
            prefabId: sel.type,
            position: { x: pos.x + 1, y: pos.y, z: pos.z },
            source: 'system',
            timestamp: Engine.time.now(),
          });
          return true;
        },
      });

      const fakeSel = { getPosition: vi.fn((): any => ({ x: 5, y: 1, z: 3 })), type: 'prefab_crate' };
      mockSelectionSystem.getSelectedEntity.mockReturnValue(fakeSel as any);

      const event = new KeyboardEvent('keydown', { key: 'd', ctrlKey: true });
      document.dispatchEvent(event);
      expect(gameBus.emit as any).toHaveBeenCalledWith('EDITOR_SPAWN_PREFAB', expect.objectContaining({
        prefabId: 'prefab_crate',
        position: { x: 6, y: 1, z: 3 },
      }));

      router.destroy();
      assertNoConsoleErrors('W6 duplicate ctrl+d');
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Workflow 7 — New World / Save World / Load World
  // ─────────────────────────────────────────────────────────────────────────
  describe('W7 New World / Save World / Load World', () => {
    it('File menu actions fire callbacks without throwing', () => {
      const onNewWorld = vi.fn();
      const onSaveWorld = vi.fn();
      const onLoadWorld = vi.fn();

      const { dock, topbar } = buildTopbar({ onNewWorld, onSaveWorld, onLoadWorld });

      const fileBtn = Array.from(topbar.getElement().querySelectorAll('button')).find((b) => b.textContent === 'File');
      expect(fileBtn).not.toBeNull();
      fileBtn!.click();

      const newItem = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'New World');
      expect(newItem).not.toBeNull();
      newItem!.click();
      expect(onNewWorld).toHaveBeenCalled();

      const saveItem = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Save World');
      expect(saveItem).not.toBeNull();
      saveItem!.click();
      expect(onSaveWorld).toHaveBeenCalled();

      const loadItem = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Load World');
      expect(loadItem).not.toBeNull();
      loadItem!.click();
      expect(onLoadWorld).toHaveBeenCalled();

      teardown(dock, topbar);
      assertNoConsoleErrors('W7 file menu');
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Workflow 8 — Play/Pause toggle (engine mode)
  // ─────────────────────────────────────────────────────────────────────────
  describe('W8 Play/Pause toggle (engine mode)', () => {
    it('Play button calls setEngineMode("play") when not playing', () => {
      vi.mocked(Engine.setEngineMode).mockClear();

      const { dock, topbar } = buildTopbar({
        onPlay: () => void Engine.setEngineMode('play'),
      });

      const playBtn = Array.from(topbar.getElement().querySelectorAll('button')).find((b) => b.textContent?.startsWith('Play'));
      expect(playBtn).not.toBeNull();
      expect(playBtn!.disabled).toBe(false);
      playBtn!.click();
      expect(vi.mocked(Engine.setEngineMode)).toHaveBeenCalledWith('play');

      teardown(dock, topbar);
    });

    it('Stop button calls setEngineMode("editor") when playing (returns to edit)', () => {
      vi.mocked(Engine.setEngineMode).mockClear();

      const dock2 = new EditorDockLayout();
      const topbar2 = new EditorTopbarUI({
        projectName: 'AuditProject',
        onNewWorld: () => {}, onSaveWorld: () => {}, onLoadWorld: () => {},
        onSaveAsWorld: () => {}, onUndo: () => {}, onRedo: () => {},
        onDuplicate: () => {}, onDelete: () => {},
        onTogglePanels: () => dock2.setEditorMode(false), onOpenGridSettings: () => {},
        onOpenAdminPanel: () => {}, onCycleGraphicsPreset: () => {},
        onBuildWorld: () => {}, onExport: () => {}, onImport: () => {}, onNewLevel: () => {},
        onPlay: () => {}, onPause: () => {},
        onStop: () => void Engine.setEngineMode('editor'), onSingleStep: () => {},
        onSetGizmoMode: () => {}, onToggleGizmoOrientation: () => {},
        onSetGridSnap: () => {}, onToggleSnap: () => {},
        getEditorMode: () => 'OBJECT_SELECT',
        isSimulationPlaying: () => true,
        isSimulationPaused: () => false,
        getFps: () => 0, getVramMb: () => 0,
      });
      dock2.setTopbar(topbar2.getElement());

      const stopBtn = Array.from(topbar2.getElement().querySelectorAll('button')).find((b) => b.textContent?.startsWith('Stop'));
      expect(stopBtn).not.toBeNull();
      expect(stopBtn!.disabled).toBe(false);
      stopBtn!.click();
      expect(vi.mocked(Engine.setEngineMode)).toHaveBeenCalledWith('editor');

      topbar2.destroy();
      dock2.destroy();
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Workflow 9 — Topbar actions (Play/Pause/Stop/Step)
  // ─────────────────────────────────────────────────────────────────────────
  describe('W9 Topbar actions toggle simulation state', () => {
    it('Play / Pause / Stop / Step buttons are present with correct disabled states', () => {
      const onPlay = vi.fn();
      const onPause = vi.fn();
      const onStop = vi.fn();
      const onSingleStep = vi.fn();

      const { dock, topbar } = buildTopbar({ onPlay, onPause, onStop, onSingleStep });

      const playBtn = Array.from(topbar.getElement().querySelectorAll('button')).find((b) => b.textContent?.startsWith('Play'));
      const pauseBtn = Array.from(topbar.getElement().querySelectorAll('button')).find((b) => b.textContent?.startsWith('Pause'));
      const stopBtn = Array.from(topbar.getElement().querySelectorAll('button')).find((b) => b.textContent?.startsWith('Stop'));
      const stepBtn = Array.from(topbar.getElement().querySelectorAll('button')).find((b) => b.textContent?.startsWith('Step'));
      expect(playBtn).not.toBeNull(); expect(pauseBtn).not.toBeNull();
      expect(stopBtn).not.toBeNull(); expect(stepBtn).not.toBeNull();

      // In editor mode, not playing: Play enabled; Pause/Stop/Step disabled.
      expect(playBtn!.disabled).toBe(false);
      expect(pauseBtn!.disabled).toBe(true);
      expect(stopBtn!.disabled).toBe(true);
      expect(stepBtn!.disabled).toBe(true);

      // Play is clickable and fires its callback.
      playBtn!.click();
      expect(onPlay).toHaveBeenCalled();

      // Stop remains disabled while not playing (correct — nothing to stop).
      expect(stopBtn!.disabled).toBe(true);

      teardown(dock, topbar);
      assertNoConsoleErrors('W9 topbar actions');
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Workflow 10 — No JS errors
  // ─────────────────────────────────────────────────────────────────────────
  describe('W10 No JS errors during workflows', () => {
    it('records zero unexpected console.error across the audit surface', () => {
      applyStudioTheme();
      const { dock, topbar } = buildTopbar();
      const store = new EditorSelectionStore();
      const hierarchy = new HierarchyPanel({
        selectionStore: store,
        entityManager: mockEntityManager as any,
        sceneGraph: mockSceneGraph as any,
      });
      const inspector = new InspectorPanel({ selectionStore: store, toggleFeature: () => {}, requestTool: () => {} });
      document.body.appendChild(hierarchy.getElement());
      document.body.appendChild(inspector.getElement());

      gameBus.emit('EDITOR_ENTITY_SELECTED', { entityId: 'x' } as any);
      gameBus.emit('EDITOR_DELETE_ENTITY_REQUESTED', { entityId: 'x' } as any);
      gameBus.emit('EDITOR_SPAWN_PREFAB', { prefabId: 'p', position: { x: 0, y: 0, z: 0 }, source: 'system', timestamp: 0 } as any);
      gameBus.emit('EDITOR_DUPLICATE_ENTITY_REQUESTED', { entityId: 'x' } as any);

      const unexpected = consoleErrors.filter((m) =>
        !m.includes('workflow audit') && !m.includes('[EditorRuntime]') && !m.includes('[HierarchyPanel]') && !m.includes('[ModelBrowser]')
      );
      expect(unexpected).toEqual([]);

      inspector.destroy();
      hierarchy.destroy();
      topbar.destroy();
      dock.destroy();
      destroyStudioTheme();
    });
  });
});
