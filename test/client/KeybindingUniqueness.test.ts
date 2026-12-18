import { describe, expect, it } from 'vitest';
import { KEYBINDING_ACTIONS } from '../../client/src/0-foundation/foundation/KeybindingStore';

interface ActionLike {
  readonly id: string;
  readonly defaults: readonly { code: string }[];
}

const actions = KEYBINDING_ACTIONS as unknown as ActionLike[];

describe('keybinding uniqueness (P6)', () => {
  it('has no default-code collisions between actions', () => {
    const seen = new Map<string, string>(); // code -> actionId
    const collisions: string[] = [];
    for (const a of actions) {
      for (const d of a.defaults) {
        const prev = seen.get(d.code);
        if (prev !== undefined && prev !== a.id) collisions.push(`${d.code} in ${prev} and ${a.id}`);
        seen.set(d.code, a.id);
      }
    }
    expect(collisions).toEqual([]);
  });

  it('mount is KeyZ and fly_up is KeyV (no collision)', () => {
    const mount = actions.find((a) => a.id === 'mount');
    const flyUp = actions.find((a) => a.id === 'fly_up');
    expect(mount?.defaults.map((d) => d.code)).toContain('KeyZ');
    expect(flyUp?.defaults.map((d) => d.code)).toContain('KeyV');
    // The two actions must not share a default code.
    expect(mount!.defaults.map((d) => d.code)).not.toContain('KeyV');
  });

  it('map is KeyM', () => {
    const map = actions.find((a) => a.id === 'map');
    expect(map?.defaults.map((d) => d.code)).toContain('KeyM');
  });
});
