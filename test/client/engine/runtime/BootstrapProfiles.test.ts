import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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

  it('resolves the persistent hub launch to the hub profile, whatever its map id', () => {
    // The hub launch activates game mode 'ffa' (a lobby must not spawn the
    // frontier director), so the gameModeStarted-driven selection alone
    // yields 'full' and the 2D stack ticks in a session with no 2D entities.
    // The coordinator therefore re-resolves by map/mode right after
    // activating 'ffa'. These pins are the two halves of that decision.
    expect(profileForGameMode('ffa')).toBe('full');
    expect(resolveBootstrapProfile({ modeName: 'aurelia_hub' })).toBe('hub');
    expect(profileForGameMode('aurelia_hub')).toBe('hub');
    expect(resolveBootstrapProfile({ mapId: 'aurelia_frontier', modeName: 'aurelia_hub' })).toBe('hub');
    setActiveBootstrapProfile('hub');
    expect(getActiveBootstrapProfile().tick2DStack).toBe(false);
  });

  it('keeps the hub coordinator selecting the profile by map/mode after activateGameMode', () => {
    // Source-scan guard (repo precedent: PoiseWiring.guard): deleting the
    // coordinator call reintroduces silent 2D ticking on the hub with no
    // functional symptom — nothing else in the suite drives startAureliaHub.
    const coordinatorPath = resolve(__dirname, '../../../../client/src/4-runtime/runtime/GameLaunchCoordinator.ts');
    const source = readFileSync(coordinatorPath, 'utf8');
    expect(source).toContain('setActiveBootstrapProfile(resolveBootstrapProfile({ mapId: launchOptions?.mapId, modeName: launchMode }))');
    const activateIndex = source.indexOf("this.config.activateGameMode('ffa')");
    const profileIndex = source.indexOf('setActiveBootstrapProfile(resolveBootstrapProfile');
    expect(activateIndex).toBeGreaterThan(-1);
    expect(profileIndex).toBeGreaterThan(activateIndex);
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

  it('gates the 2D backdrop out in the hub (the 3D quad is the hub backdrop)', () => {
    const system = { update: vi.fn() };
    const gated = gateUpdatable(system, () => getActiveBootstrapProfile().tick2DStack);

    setActiveBootstrapProfile('hub');
    gated.update(0.016);
    expect(system.update).not.toHaveBeenCalled();

    setActiveBootstrapProfile('editor');
    gated.update(0.016);
    expect(system.update).toHaveBeenCalledTimes(1);
  });
});
