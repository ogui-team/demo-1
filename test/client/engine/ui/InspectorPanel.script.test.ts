// @vitest-environment happy-dom
//
// The inspector's Scripts section: a per-entity view of the `editorScript`
// component. It must be VISIBLE (previously every `editor*` component was
// hidden from the inspector, so scripting was only reachable through the global
// SCRIPTING menu button), list the attached scripts, and drive enable/disable
// and detach through EDITOR_UPDATE_COMPONENT so the ScriptRuntimeBinding (the
// single owner of attach/restore) re-attaches from the update.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Entity, gameBus } from '@engine/1-kernel/core/public-api';

const state = vi.hoisted(() => ({
  entity: null as Entity | null,
  openScriptEditor: vi.fn(),
  listInstances: vi.fn((): Array<{ name: string }> => []),
  getEntityManager: vi.fn(() => ({ getEntity: () => state.entity })),
  getGizmoSystem: vi.fn(() => ({})),
  getSystemContext: vi.fn(() => ({
    systems: { scriptingSystem: { listInstances: state.listInstances } },
  })),
  getEditorMenu: vi.fn(() => ({ openScriptEditor: state.openScriptEditor })),
}));

vi.mock('@engine/4-runtime/runtime/foundation/Engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@engine/4-runtime/runtime/foundation/Engine')>()),
  getEntityManager: state.getEntityManager,
  getGizmoSystem: state.getGizmoSystem,
  getSystemContext: state.getSystemContext,
  getEditorMenu: state.getEditorMenu,
}));

import { InspectorPanel } from '@engine/4-runtime/ui/docking/InspectorPanel';
import { EditorSelectionStore } from '@engine/4-runtime/ui/docking/EditorSelectionStore';
import { EDITOR_SCRIPT_COMPONENT } from '@engine/2-systems/gameplay/game/components/EditorScriptComponent';

const SCRIPTS = [
  { name: 'spin', source: 'return { onUpdate() {} };', enabled: true },
  { name: 'glow', source: 'return { onSpawn() {} };', enabled: false },
];

function scriptPayload(): unknown {
  return {
    entityId: 'e1',
    entityType: 'Prefab_Prop',
    transform: {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    },
    components: [
      { name: EDITOR_SCRIPT_COMPONENT, data: { type: 'editorScript', scripts: SCRIPTS } },
    ],
  };
}

function rowFor(root: HTMLElement, scriptName: string): HTMLElement {
  const label = Array.from(root.querySelectorAll('span')).find((span) => span.textContent === scriptName);
  if (!label) throw new Error(`no label for script "${scriptName}"`);
  return label.parentElement as HTMLElement;
}

function makePanel(): { panel: InspectorPanel; selectionStore: EditorSelectionStore } {
  const selectionStore = new EditorSelectionStore();
  const panel = new InspectorPanel({ selectionStore, toggleFeature: vi.fn(), requestTool: vi.fn() });
  selectionStore.selectEntity('e1', 'Prefab_Prop');
  gameBus.emit('EDITOR_ENTITY_SELECTED', scriptPayload() as never);
  return { panel, selectionStore };
}

describe('InspectorPanel scripts section', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    state.openScriptEditor.mockClear();
    state.listInstances.mockReset();
    state.listInstances.mockReturnValue([]);
    state.entity = new Entity('e1', 'Prefab_Prop', {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    });
    state.entity.addComponent({
      name: EDITOR_SCRIPT_COMPONENT,
      data: { type: 'editorScript', scripts: SCRIPTS.map((entry) => ({ ...entry })) },
    });
  });

  it('shows a Scripts section listing every attached script', () => {
    const { panel } = makePanel();
    const root = panel.getElement();

    const headers = Array.from(root.querySelectorAll('.studio-foldout__header'));
    expect(headers.some((header) => header.textContent?.includes('Scripts'))).toBe(true);

    const text = root.textContent ?? '';
    expect(text).toContain('spin');
    expect(text).toContain('glow');

    panel.destroy();
  });

  it('emits a component update that disables a script', () => {
    const { panel } = makePanel();
    const update = vi.fn();
    const off = gameBus.on('EDITOR_UPDATE_COMPONENT', update);

    const toggle = rowFor(panel.getElement(), 'spin').querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change', { bubbles: true }));

    expect(update).toHaveBeenCalledTimes(1);
    const payload = update.mock.calls[0][0] as { componentName: string; path: unknown[]; value: { scripts: Array<{ name: string; enabled: boolean }> } };
    expect(payload.componentName).toBe(EDITOR_SCRIPT_COMPONENT);
    expect(payload.path).toEqual([]);
    expect(payload.value.scripts.find((entry) => entry.name === 'spin')?.enabled).toBe(false);

    off();
    panel.destroy();
  });

  it('emits a component update that detaches a script', () => {
    const { panel } = makePanel();
    const update = vi.fn();
    const off = gameBus.on('EDITOR_UPDATE_COMPONENT', update);

    const detach = rowFor(panel.getElement(), 'glow').querySelector('button') as HTMLButtonElement;
    detach.click();

    expect(update).toHaveBeenCalledTimes(1);
    const payload = update.mock.calls[0][0] as { componentName: string; value: { scripts: Array<{ name: string }> } };
    expect(payload.componentName).toBe(EDITOR_SCRIPT_COMPONENT);
    expect(payload.value.scripts.map((entry) => entry.name)).toEqual(['spin']);

    off();
    panel.destroy();
  });

  it('opens the full scripting editor from the section', () => {
    const { panel } = makePanel();
    const button = Array.from(panel.getElement().querySelectorAll('button'))
      .find((candidate) => candidate.textContent?.includes('Open Scripting Editor'));
    expect(button).toBeTruthy();
    button!.click();

    expect(state.openScriptEditor).toHaveBeenCalledTimes(1);
    panel.destroy();
  });

  it('renders a control per declared param and writes the override on change', () => {
    const paramSource = 'const params = { speed: 2.5 };\nreturn { params, onUpdate(api, dt) {} };';
    state.entity = new Entity('e1', 'Prefab_Prop', {
      position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 },
    });
    state.entity.addComponent({
      name: EDITOR_SCRIPT_COMPONENT,
      data: { type: 'editorScript', scripts: [{ name: 'spin', source: paramSource, enabled: true }] },
    });

    const selectionStore = new EditorSelectionStore();
    const panel = new InspectorPanel({ selectionStore, toggleFeature: vi.fn(), requestTool: vi.fn() });
    selectionStore.selectEntity('e1', 'Prefab_Prop');
    gameBus.emit('EDITOR_ENTITY_SELECTED', {
      entityId: 'e1', entityType: 'Prefab_Prop',
      transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      components: [{ name: EDITOR_SCRIPT_COMPONENT, data: { type: 'editorScript', scripts: [{ name: 'spin', source: paramSource, enabled: true }] } }],
    } as never);

    // Scope to the param row (the transform section also renders number inputs).
    const speedLabel = Array.from(panel.getElement().querySelectorAll('span'))
      .find((span) => span.textContent === 'speed');
    expect(speedLabel).toBeTruthy();
    const number = speedLabel!.parentElement!.querySelector('input[type="number"]') as HTMLInputElement;
    expect(number).toBeTruthy();

    const update = vi.fn();
    const off = gameBus.on('EDITOR_UPDATE_COMPONENT', update);
    number!.value = '5';
    number!.dispatchEvent(new Event('change', { bubbles: true }));

    expect(update).toHaveBeenCalledTimes(1);
    const payload = update.mock.calls[0][0] as { componentName: string; value: { scripts: Array<{ params?: { speed?: number } }> } };
    expect(payload.componentName).toBe(EDITOR_SCRIPT_COMPONENT);
    expect(payload.value.scripts[0].params?.speed).toBe(5);

    off();
    panel.destroy();
  });
});