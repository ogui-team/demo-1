import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  gateUpdatable,
  getActiveBootstrapProfile,
  profileForGameMode,
  resolveBootstrapProfile,
  setActiveBootstrapProfile,
} from '../../../../client/src/4-runtime/runtime/bootstrap/BootstrapProfiles';

describe('BootstrapProfiles', () => {
  afterEach(() => {
    setActiveBootstrapProfile('full');
  });

  it('resolves profiles from hints with editor > voxel-slice > aurelia > full precedence', () => {
    expect(resolveBootstrapProfile({})).toBe('full');
    expect(resolveBootstrapProfile({ modeName: 'aurelia_frontier' })).toBe('hub');
    expect(resolveBootstrapProfile({ mapId: 'aurelia_frontier' })).toBe('hub');
    expect(resolveBootstrapProfile({ voxelSlice: true, mapId: 'aurelia_frontier' })).toBe('voxel-slice');
    expect(resolveBootstrapProfile({ editor: true, voxelSlice: true })).toBe('editor');
    expect(profileForGameMode('aurelia_frontier')).toBe('hub');
    expect(profileForGameMode('freeplay')).toBe('full');
    expect(profileForGameMode(undefined)).toBe('full');
  });

  it('defaults to full behaviour, so unannounced modes tick everything as before', () => {
    expect(getActiveBootstrapProfile().id).toBe('full');
    expect(getActiveBootstrapProfile().tick2DStack).toBe(true);
  });

  it('gates tick dispatch by the active profile', () => {
    const system = { update: vi.fn() };
    const gated = gateUpdatable(system, () => getActiveBootstrapProfile().tick2DStack);

    gated.update(0.016);
    expect(system.update).toHaveBeenCalledTimes(1);

    setActiveBootstrapProfile('hub');
    gated.update(0.016);
    gated.update(0.016);
    expect(system.update).toHaveBeenCalledTimes(1);

    setActiveBootstrapProfile('editor');
    gated.update(0.016);
    expect(system.update).toHaveBeenCalledTimes(2);
  });
});
