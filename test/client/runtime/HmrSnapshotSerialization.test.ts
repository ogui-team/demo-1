import { describe, expect, it } from 'vitest';
import { safeSerializeHotReloadSnapshot } from '../../../client/src/4-runtime/runtime/hmrHelpers';

class SerializableClass {
  public x = 42;
  public toJSON() {
    return { x: this.x };
  }
}

class NonSerializableClass {
  public x = 42;
  public hello() {
    return 'world';
  }
}

describe('HMR snapshot boundary', () => {
  it('serializes complex runtime snapshots into plain JS objects', () => {
    const snapshot = {
      frameIndex: 123,
      players: new Map([['p1', { score: 10 }]]),
      flags: new Set(['ready', 'hot']),
      meta: new SerializableClass(),
      nested: {
        arr: [1, 2, { foo: 'bar' }],
        missing: undefined,
      },
      method: () => 'nope',
    } as unknown;

    const result = safeSerializeHotReloadSnapshot(snapshot);

    expect(result).toBeTypeOf('object');
    expect(result).not.toBeNull();
    expect(Array.isArray(result)).toBe(false);
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
    expect(result).toHaveProperty('frameIndex', 123);
    expect(result).toHaveProperty('meta');
    expect((result as any).meta).toEqual({ x: 42 });
    expect((result as any).nested).toEqual({ arr: [1, 2, { foo: 'bar' }] });
    expect((result as any).method).toBeUndefined();
  });

  it('wraps array snapshots into a plain object container', () => {
    const input = [1, 2, 3];
    const result = safeSerializeHotReloadSnapshot(input);

    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
    expect(result).toHaveProperty('snapshot');
    expect(result.snapshot).toEqual([1, 2, 3]);
  });

  it('does not preserve prototype chains for custom class instances', () => {
    const snapshot = { value: new NonSerializableClass() };
    const result = safeSerializeHotReloadSnapshot(snapshot);

    expect(result.value).toEqual({ x: 42 });
    expect(Object.getPrototypeOf(result.value)).toBe(Object.prototype);
  });
});
