import { describe, expect, it } from 'vitest';
import { ReplicatedPlayerState } from '../../client/src/2-systems/gameplay/game/ReplicatedPlayerState';

describe('ReplicatedPlayerState held item', () => {
  it('uses the loadout fallback until the server reports a selected item', () => {
    const state = new ReplicatedPlayerState();
    state.equipment = ['weapon_pistol'];

    expect(state.getVisibleItemId()).toBe('weapon_pistol');

    state.activeWeaponId = 'torch';
    expect(state.getVisibleItemId()).toBe('torch');

    state.activeWeaponId = '';
    expect(state.getVisibleItemId()).toBe('');
  });
});
