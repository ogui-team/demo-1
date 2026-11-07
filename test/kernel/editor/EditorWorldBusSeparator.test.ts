import { describe, expect, it, vi } from 'vitest';
import {
  EditorWorldBusSeparator,
  editorBus,
  worldBus,
  editorWorldBusSeparator,
} from '../../../client/src/1-kernel/editor/EditorWorldBusSeparator';

describe('EditorWorldBusSeparator', () => {
  const separator = new EditorWorldBusSeparator();

  beforeEach(() => {
    separator.clearAll();
  });

  it('editorBus and worldBus are distinct instances (no shared state)', () => {
    // Within one separator, the two buses are distinct objects.
    expect(separator.editorBus).not.toBe(separator.worldBus);
    // The module-level exports are the singleton's buses.
    expect(editorBus).toBe(editorWorldBusSeparator.editorBus);
    expect(worldBus).toBe(editorWorldBusSeparator.worldBus);
    // The singleton's buses are distinct from each other.
    expect(editorWorldBusSeparator.editorBus).not.toBe(
      editorWorldBusSeparator.worldBus,
    );
  });

  it('editor events do not reach world listeners', () => {
    const worldSpy = vi.fn();
    const editorSpy = vi.fn();

    separator.onWorld('world.entity.spawned', worldSpy);
    separator.onEditor('editor.tool.changed', editorSpy);

    separator.emitEditor('editor.tool.changed', {
      tool: 'SELECT',
      previousTool: 'PAINT',
      timestamp: 1,
    });

    expect(editorSpy).toHaveBeenCalledTimes(1);
    expect(worldSpy).not.toHaveBeenCalled();
  });

  it('world events do not reach editor listeners', () => {
    const worldSpy = vi.fn();
    const editorSpy = vi.fn();

    separator.onEditor('editor.entity.selected', editorSpy);
    separator.onWorld('world.entity.spawned', worldSpy);

    separator.emitWorld('world.entity.spawned', {
      entityId: 'e_1',
      entityType: 'enemy',
      position: { x: 0, y: 0, z: 0 },
      timestamp: 1,
    });

    expect(worldSpy).toHaveBeenCalledTimes(1);
    expect(worldSpy.mock.calls[0][0].entityId).toBe('e_1');
    expect(editorSpy).not.toHaveBeenCalled();
  });

  it('onEditor/onWorld return working unsubscribe functions', () => {
    const spy = vi.fn();
    const unsub = separator.onEditor('editor.entity.delete', spy);

    separator.emitEditor('editor.entity.delete', { entityId: 'e_1', timestamp: 1 });
    expect(spy).toHaveBeenCalledTimes(1);

    unsub();
    separator.emitEditor('editor.entity.delete', { entityId: 'e_1', timestamp: 1 });
    expect(spy).toHaveBeenCalledTimes(1); // no additional calls
  });

  it('listenerCount reports per-bus counts', () => {
    const a = vi.fn();
    const b = vi.fn();
    separator.onEditor('editor.tool.change', a);
    separator.onEditor('editor.tool.change', b);
    separator.onWorld('world.entity.killed', a);

    expect(separator.editorListenerCount('editor.tool.change')).toBe(2);
    expect(separator.worldListenerCount('world.entity.killed')).toBe(1);
    expect(separator.editorListenerCount('editor.entity.delete')).toBe(0);
  });

  it('clearAll removes listeners on both buses', () => {
    const spy = vi.fn();
    separator.onEditor('editor.tool.changed', spy);
    separator.onWorld('world.entity.spawned', spy);
    separator.clearAll();

    separator.emitEditor('editor.tool.changed', {
      tool: 'SELECT', previousTool: 'PAINT', timestamp: 1,
    });
    separator.emitWorld('world.entity.spawned', {
      entityId: 'e_1', entityType: 'enemy', position: { x: 0, y: 0, z: 0 }, timestamp: 1,
    });
    expect(spy).not.toHaveBeenCalled();
  });

  it('assertIsolation passes when buses are separate', () => {
    expect(() => separator.assertIsolation()).not.toThrow();
  });

  it('singleton exports point to the same instance', () => {
    expect(editorWorldBusSeparator.editorBus).toBe(editorBus);
    expect(editorWorldBusSeparator.worldBus).toBe(worldBus);
  });
});
