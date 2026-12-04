import { describe, expect, it } from 'vitest';
import {
  CameraContextStash,
  type CameraContext,
} from '../../../client/src/1-kernel/editor/CameraContextStash';

const makeCtx = (overrides: Partial<CameraContext> = {}): CameraContext => ({
  name: 'cam',
  mode: 'gameplay',
  position: { x: 0, y: 1.6, z: 0 },
  rotation: { x: 0, y: 0, z: 0 },
  target: { x: 0, y: 1.6, z: 10 },
  fov: 60,
  near: 0.1,
  far: 1000,
  timestamp: 1000,
  ...overrides,
});

describe('CameraContextStash', () => {
  const stash = new CameraContextStash();

  beforeEach(() => {
    stash.clear();
  });

  it('stash/restore round-trip returns a deep copy', () => {
    const ctx = makeCtx({ name: 'gameplay-cam', position: { x: 5, y: 2, z: 8 } });
    stash.stash('gameplay-cam', ctx);

    expect(stash.has('gameplay-cam')).toBe(true);
    expect(stash.count).toBe(1);

    const restored = stash.restore('gameplay-cam');
    expect(restored).toBeDefined();
    expect(restored!.name).toBe('gameplay-cam');
    expect(restored!.position).toEqual({ x: 5, y: 2, z: 8 });
  });

  it('restore returns a copy: mutating it does not affect the stash', () => {
    stash.stash('fly', makeCtx({ name: 'fly', mode: 'fly' }));
    const restored = stash.restore('fly')!;
    // CameraContext is readonly, so the "mutation" is a derived copy — the
    // assertion is still that the stash keeps its own values.
    restored.position.x = 999;
    const mutated: CameraContext = { ...restored, fov: 120 };
    expect(mutated.fov).toBe(120);

    const again = stash.restore('fly')!;
    expect(again.position.x).not.toBe(999);
    expect(again.fov).toBe(60);
  });

  it('stashing the same name replaces the previous context', () => {
    stash.stash('cam', makeCtx({ name: 'cam', fov: 60 }));
    stash.stash('cam', makeCtx({ name: 'cam', fov: 90 }));
    expect(stash.count).toBe(1);
    expect(stash.restore('cam')!.fov).toBe(90);
  });

  it('pop removes and returns the context', () => {
    stash.stash('tmp', makeCtx({ name: 'tmp' }));
    expect(stash.count).toBe(1);

    const popped = stash.pop('tmp');
    expect(popped).toBeDefined();
    expect(popped!.name).toBe('tmp');
    expect(stash.count).toBe(0);
    expect(stash.has('tmp')).toBe(false);
    expect(stash.pop('tmp')).toBeUndefined(); // already gone
  });

  it('restore returns undefined for unknown name', () => {
    expect(stash.restore('missing')).toBeUndefined();
    expect(stash.pop('missing')).toBeUndefined();
  });

  it('setActive/activeContext track the active context', () => {
    stash.stash('a', makeCtx({ name: 'a' }));
    stash.stash('b', makeCtx({ name: 'b', fov: 75 }));

    expect(stash.active).toBeNull();
    expect(stash.activeContext()).toBeUndefined();

    expect(stash.setActive('b')).toBe(true);
    expect(stash.active).toBe('b');
    expect(stash.activeContext()!.fov).toBe(75);

    expect(stash.setActive('missing')).toBe(false);
    expect(stash.active).toBe('b'); // unchanged
  });

  it('pop of the active context clears the active reference', () => {
    stash.stash('a', makeCtx({ name: 'a' }));
    stash.setActive('a');
    stash.pop('a');
    expect(stash.active).toBeNull();
    expect(stash.activeContext()).toBeUndefined();
  });

  it('list returns names in insertion order', () => {
    stash.stash('first', makeCtx({ name: 'first' }));
    stash.stash('second', makeCtx({ name: 'second' }));
    stash.stash('third', makeCtx({ name: 'third' }));
    expect(stash.list()).toEqual(['first', 'second', 'third']);
  });

  it('clear drops all contexts and the active reference', () => {
    stash.stash('a', makeCtx({ name: 'a' }));
    stash.setActive('a');
    stash.clear();
    expect(stash.count).toBe(0);
    expect(stash.active).toBeNull();
    expect(stash.list()).toEqual([]);
    expect(stash.has('a')).toBe(false);
  });

  it('evicts the oldest context when over maxContexts', () => {
    const small = new CameraContextStash({ maxContexts: 2 });
    small.stash('a', makeCtx({ name: 'a' }));
    small.stash('b', makeCtx({ name: 'b' }));
    small.stash('c', makeCtx({ name: 'c' })); // evicts 'a'

    expect(small.count).toBe(2);
    expect(small.has('a')).toBe(false);
    expect(small.has('b')).toBe(true);
    expect(small.has('c')).toBe(true);
    expect(small.list()).toEqual(['b', 'c']);
  });

  it('default maxContexts is 32', () => {
    const def = new CameraContextStash();
    // stash 40 unique names; count should cap at 32
    for (let i = 0; i < 40; i += 1) {
      def.stash(`cam-${i}`, makeCtx({ name: `cam-${i}` }));
    }
    expect(def.count).toBe(32);
  });
});
