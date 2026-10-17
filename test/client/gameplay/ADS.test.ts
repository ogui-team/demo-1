/**
 * ADS.test.ts
 *
 * Guards aim-down-sights: setAds toggles the internal flag and, when a camera
 * adapter is present, calls setFovOffset/clearFovOffset on the 'ads' channel.
 */
import { describe, expect, it, vi } from 'vitest';

import { getCameraStateAdapter } from '@engine/2-systems/camera/CameraStateAdapter';
import { WeaponPresentationSystem } from '@engine/2-systems/gameplay/game/WeaponPresentationSystem';

vi.mock('@engine/2-systems/camera/CameraStateAdapter', () => ({
  getCameraStateAdapter: vi.fn(),
}));

const makeConfig = () => ({
  scene: { add: vi.fn(), remove: vi.fn() } as never,
  getCamera: () => null as never,
  getLocalPlayerId: () => 'player_1',
  weaponSystem: {
    getChargeFraction: () => 0,
    getEquippedEnhancementLevel: () => 0,
  } as never,
  playerModels: { getGroup: () => null } as never,
  vfxMaker: { triggerPreset: vi.fn() } as never,
});

describe('ADS — aim down sights', () => {
  it('setAds(true) sets the FOV offset channel, false clears it', () => {
    const adapter = { setFovOffset: vi.fn(), clearFovOffset: vi.fn() };
    (getCameraStateAdapter as unknown as ReturnType<typeof vi.fn>).mockReturnValue(adapter as never);

    const wp = new WeaponPresentationSystem(makeConfig());
    wp.setAds(true);
    expect(adapter.setFovOffset).toHaveBeenCalledWith('ads', -14);
    expect(wp.isAdsActive()).toBe(true);

    wp.setAds(false);
    expect(adapter.clearFovOffset).toHaveBeenCalledWith('ads');
    expect(wp.isAdsActive()).toBe(false);
  });

  it('setAds(true) twice is idempotent', () => {
    const adapter = { setFovOffset: vi.fn(), clearFovOffset: vi.fn() };
    (getCameraStateAdapter as unknown as ReturnType<typeof vi.fn>).mockReturnValue(adapter as never);

    const wp = new WeaponPresentationSystem(makeConfig());
    wp.setAds(true);
    wp.setAds(true);
    expect(adapter.setFovOffset).toHaveBeenCalledTimes(1);
  });

  it('getCameraStateAdapter null is safe', () => {
    (getCameraStateAdapter as unknown as ReturnType<typeof vi.fn>).mockReturnValue(null);

    const wp = new WeaponPresentationSystem(makeConfig());
    expect(() => wp.setAds(true)).not.toThrow();
    expect(wp.isAdsActive()).toBe(true);
  });
});
