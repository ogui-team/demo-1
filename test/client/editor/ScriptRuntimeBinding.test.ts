/**
 * ScriptRuntimeBinding
 * ====================
 * The wiring between the `editorScript` COMPONENT and the `ScriptingSystem`.
 * The properties that matter, and that a naive restore gets wrong:
 *  - a restore is IDEMPOTENT by fingerprint — the Titan load path fires both
 *    `deserialize` and `load` for the same entities, and a script that spawns
 *    something must not run twice,
 *  - an entity that goes away releases its scripts (no ticking a dead id),
 *  - a script that fails to compile is REPORTED, not swallowed,
 *  - a disabled entry is kept in the component but not attached.
 */

import { EntityManager } from '../../../client/src/1-kernel/core/EntityManager';
import { ScriptingSystem } from '../../../client/src/1-kernel/core/ScriptingSystem';
import { gameBus } from '../../../client/src/1-kernel/core/EventBus';
import {
  bindScriptRuntime,
  type ScriptRestoreFailure,
} from '../../../client/src/4-runtime/editor/ScriptRuntimeBinding';
import { EDITOR_SCRIPT_COMPONENT } from '../../../client/src/2-systems/gameplay/game/components/EditorScriptComponent';

function makeManager(): EntityManager {
  return new EntityManager();
}

describe('bindScriptRuntime', () => {
  let manager: EntityManager;
  let scripting: ScriptingSystem;

  beforeEach(() => {
    manager = makeManager();
    scripting = new ScriptingSystem();
    scripting.setAPI({
      spawnObject: () => 'x',
      getTransform: () => undefined,
      sendEvent: () => {},
    });
  });

  it('restores an entity script from its component and attaches it', () => {
    const entity = manager.createEntity('box');
    entity.addComponent({
      name: EDITOR_SCRIPT_COMPONENT,
      data: { type: 'editorScript', scripts: [{ name: 'spin', source: 'return { onUpdate() {} };', enabled: true }] },
    });

    const binding = bindScriptRuntime({ scriptingSystem: scripting, entityManager: manager });
    const count = binding.restoreEntity(entity.id);
    expect(count).toBe(1);
    expect(scripting.hasScripts(entity.id)).toBe(true);
    binding.dispose();
  });

  it('is idempotent by fingerprint — a second restore attaches nothing', () => {
    const entity = manager.createEntity('box');
    entity.addComponent({
      name: EDITOR_SCRIPT_COMPONENT,
      data: { type: 'editorScript', scripts: [{ name: 'spin', source: 'return { onUpdate() {} };', enabled: true }] },
    });

    const binding = bindScriptRuntime({ scriptingSystem: scripting, entityManager: manager });
    expect(binding.restoreEntity(entity.id)).toBe(1);
    // Same data, no force: the fingerprint matches and nothing re-attaches.
    expect(binding.restoreEntity(entity.id)).toBe(0);
    expect(scripting.listInstances(entity.id).length).toBe(1);
    binding.dispose();
  });

  it('force re-attaches even when the fingerprint matches', () => {
    const entity = manager.createEntity('box');
    entity.addComponent({
      name: EDITOR_SCRIPT_COMPONENT,
      data: { type: 'editorScript', scripts: [{ name: 'spin', source: 'return { onUpdate() {} };', enabled: true }] },
    });

    const binding = bindScriptRuntime({ scriptingSystem: scripting, entityManager: manager });
    binding.restoreEntity(entity.id);
    expect(binding.restoreEntity(entity.id, true)).toBe(1);
    // Force detached first, so still exactly one live instance.
    expect(scripting.listInstances(entity.id).length).toBe(1);
    binding.dispose();
  });

  it('does not attach a disabled entry', () => {
    const entity = manager.createEntity('box');
    entity.addComponent({
      name: EDITOR_SCRIPT_COMPONENT,
      data: { type: 'editorScript', scripts: [{ name: 'spin', source: 'return { onUpdate() {} };', enabled: false }] },
    });

    const binding = bindScriptRuntime({ scriptingSystem: scripting, entityManager: manager });
    expect(binding.restoreEntity(entity.id)).toBe(0);
    expect(scripting.hasScripts(entity.id)).toBe(false);
    binding.dispose();
  });

  it('reports a script that fails to compile instead of swallowing it', () => {
    const failures: ScriptRestoreFailure[] = [];
    const entity = manager.createEntity('box');
    entity.addComponent({
      name: EDITOR_SCRIPT_COMPONENT,
      data: { type: 'editorScript', scripts: [{ name: 'broken', source: 'const x = ;', enabled: true }] },
    });

    const binding = bindScriptRuntime({
      scriptingSystem: scripting,
      entityManager: manager,
      onRestoreFailure: (f) => failures.push(f),
    });
    expect(binding.restoreEntity(entity.id)).toBe(0);
    expect(failures.length).toBe(1);
    expect(failures[0].name).toBe('broken');
    binding.dispose();
  });

  it('releases scripts when the entity is destroyed', () => {
    const entity = manager.createEntity('box');
    entity.addComponent({
      name: EDITOR_SCRIPT_COMPONENT,
      data: { type: 'editorScript', scripts: [{ name: 'spin', source: 'return { onUpdate() {} };', enabled: true }] },
    });

    const binding = bindScriptRuntime({ scriptingSystem: scripting, entityManager: manager });
    binding.restoreEntity(entity.id);
    expect(scripting.hasScripts(entity.id)).toBe(true);

    manager.destroyEntity(entity.id);
    expect(scripting.hasScripts(entity.id)).toBe(false);
    binding.dispose();
  });

  it('restoreAll reports attached / skipped / failed counts', () => {
    const a = manager.createEntity('box');
    a.addComponent({
      name: EDITOR_SCRIPT_COMPONENT,
      data: { type: 'editorScript', scripts: [{ name: 'spin', source: 'return { onUpdate() {} };', enabled: true }] },
    });
    manager.createEntity('box'); // no component — ignored

    const binding = bindScriptRuntime({ scriptingSystem: scripting, entityManager: manager });
    const first = binding.restoreAll();
    expect(first.attached).toBe(1);
    const second = binding.restoreAll();
    expect(second.skipped).toBe(1);
    expect(second.attached).toBe(0);
    binding.dispose();
  });

  it('restores on the persistence load lifecycle event', () => {
    const entity = manager.createEntity('box');
    entity.addComponent({
      name: EDITOR_SCRIPT_COMPONENT,
      data: { type: 'editorScript', scripts: [{ name: 'spin', source: 'return { onUpdate() {} };', enabled: true }] },
    });

    const binding = bindScriptRuntime({ scriptingSystem: scripting, entityManager: manager });
    expect(scripting.hasScripts(entity.id)).toBe(false);
    gameBus.emit('persistenceLifecycle', { action: 'load' } as never);
    expect(scripting.hasScripts(entity.id)).toBe(true);
    binding.dispose();
  });

  it('re-attaches when the editor confirms an editorScript component update', () => {
    const entity = manager.createEntity('box');
    entity.addComponent({
      name: EDITOR_SCRIPT_COMPONENT,
      data: { type: 'editorScript', scripts: [{ name: 'spin', source: 'return { onUpdate() {} };', enabled: true }] },
    });

    const binding = bindScriptRuntime({ scriptingSystem: scripting, entityManager: manager });
    // Nothing has attached yet: the component is data, and data does not run.
    expect(scripting.hasScripts(entity.id)).toBe(false);

    // The inspector's edit path: ComponentInspector confirms the write with
    // EDITOR_COMPONENT_UPDATED. The binding is the single owner that turns that
    // into a live attachment.
    gameBus.emit('EDITOR_COMPONENT_UPDATED', {
      entityId: entity.id,
      componentName: EDITOR_SCRIPT_COMPONENT,
      path: [],
      previousValue: undefined,
      value: { type: 'editorScript', scripts: [] },
      source: 'editor_inspector',
      timestamp: Date.now(),
    });
    expect(scripting.hasScripts(entity.id)).toBe(true);
    expect(scripting.listInstances(entity.id).length).toBe(1);
    binding.dispose();
  });

  it('ignores component updates that are not the editorScript component', () => {
    const entity = manager.createEntity('box');
    entity.addComponent({
      name: EDITOR_SCRIPT_COMPONENT,
      data: { type: 'editorScript', scripts: [{ name: 'spin', source: 'return { onUpdate() {} };', enabled: true }] },
    });

    const binding = bindScriptRuntime({ scriptingSystem: scripting, entityManager: manager });
    gameBus.emit('EDITOR_COMPONENT_UPDATED', {
      entityId: entity.id,
      componentName: 'render',
      path: [],
      previousValue: undefined,
      value: {},
      source: 'editor_inspector',
      timestamp: Date.now(),
    });
    // A render edit must not attach the entity's scripts.
    expect(scripting.hasScripts(entity.id)).toBe(false);
    binding.dispose();
  });
});