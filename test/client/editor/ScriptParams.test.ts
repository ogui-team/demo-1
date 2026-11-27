// @vitest-environment happy-dom
//
// Per-instance script params: a script declares `const params = {...}` and
// returns it; the host reads the defaults (inspector), merges per-instance
// overrides on attach, and live-updates via setParam (the hooks close over the
// same object, so no re-attach / no onSpawn re-run).

import { describe, expect, it } from 'vitest';
import { EntityManager, ScriptingSystem, gameBus, readScriptParamDefaults } from '@engine/1-kernel/core/public-api';
import { bindScriptRuntime } from '@engine/4-runtime/editor/ScriptRuntimeBinding';
import { EDITOR_SCRIPT_COMPONENT } from '@engine/2-systems/gameplay/game/components/EditorScriptComponent';

const SRC = `const params = { speed: 2.5, enabled: true, targetId: '' };
return { params, onUpdate(api, dt) { api.rotate(0, params.speed * dt, 0); } };`;

describe('script params', () => {
  it('reads declared defaults, and null when none are declared', () => {
    expect(readScriptParamDefaults(SRC)).toEqual({ speed: 2.5, enabled: true, targetId: '' });
    expect(readScriptParamDefaults('return { onUpdate() {} };')).toBeNull();
    expect(readScriptParamDefaults('this is not valid js')).toBeNull();
  });

  it('merges overrides on attach and live-updates via setParam', () => {
    gameBus.clear();
    const scripting = new ScriptingSystem();
    const result = scripting.attachSource('obj', SRC, 'spin', { speed: 9 });
    expect(result.ok).toBe(true);
    expect(scripting.getParams('obj', 'spin')).toEqual({ speed: 9, enabled: true, targetId: '' });

    // Live update: the running instance sees it without re-attaching.
    expect(scripting.setParam('obj', 'spin', 'speed', 1)).toBe(true);
    expect((scripting.getParams('obj', 'spin')?.speed as number)).toBe(1);
    // Unknown key is rejected, not silently added.
    expect(scripting.setParam('obj', 'spin', 'nope', 1)).toBe(false);
    expect(scripting.getParams('obj', 'spin')?.nope).toBeUndefined();
    scripting.dispose();
  });

  it('binding applies an entry.params override on restore', () => {
    gameBus.clear();
    const manager = new EntityManager();
    const scripting = new ScriptingSystem();
    const entity = manager.createEntity('box');
    entity.addComponent({
      name: EDITOR_SCRIPT_COMPONENT,
      data: { type: 'editorScript', scripts: [{ name: 'spin', source: SRC, enabled: true, params: { speed: 7 } }] },
    });

    const binding = bindScriptRuntime({ scriptingSystem: scripting, entityManager: manager });
    binding.restoreEntity(entity.id, true);
    expect((scripting.getParams(entity.id, 'spin')?.speed as number)).toBe(7);
    binding.dispose();
    scripting.dispose();
  });
});