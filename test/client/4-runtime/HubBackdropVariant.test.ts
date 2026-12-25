import { describe, expect, it } from 'vitest';

import {
  HubBackdropVariantTracker,
  createHubBackdropVariantSelector,
  resolveHubBackdropOrigin,
  resolveHubBackdropVariant,
} from '../../../client/src/2-systems/render/2d/HubBackdropVariant';

describe('HubBackdropVariant', () => {
  it('maps the western basin, northern ridge, eastern canopy and lowlands', () => {
    expect(resolveHubBackdropVariant(-4000, 0)).toBe('sea');
    expect(resolveHubBackdropVariant(-3000, -1000)).toBe('lowlands');
    expect(resolveHubBackdropVariant(0, -3200)).toBe('mountains');
    expect(resolveHubBackdropVariant(0, -2900)).toBe('lowlands');
    expect(resolveHubBackdropVariant(4000, 0)).toBe('forest');
    expect(resolveHubBackdropVariant(2000, 2000)).toBe('forest');
    expect(resolveHubBackdropVariant(0, 0)).toBe('lowlands');
    expect(resolveHubBackdropVariant(178, 128)).toBe('lowlands');
  });

  it('commits immediately on the first frame', () => {
    const tracker = new HubBackdropVariantTracker(2);
    expect(tracker.update(-4000, 0, 0)).toBe('sea');
  });

  it('holds a variant until the new one has been stable for the switch hold', () => {
    const tracker = new HubBackdropVariantTracker(2);
    expect(tracker.update(0, 0, 0)).toBe('lowlands'); // spawn lowland

    // Enter the eastern canopy: held for the first two seconds, then committed.
    expect(tracker.update(4000, 0, 1)).toBe('lowlands');
    expect(tracker.update(4000, 0, 2.5)).toBe('lowlands');
    expect(tracker.update(4000, 0, 3)).toBe('forest');

    // Looking around is not an input: the same position keeps the same variant.
    expect(tracker.update(4000, 0, 4)).toBe('forest');
    expect(tracker.currentVariant).toBe('forest');
  });

  it('does not flicker when the player oscillates around a boundary', () => {
    const tracker = new HubBackdropVariantTracker(2);
    expect(tracker.update(0, 0, 0)).toBe('lowlands');

    // Nudge into the forest and back before the hold expires: the candidate
    // resets, so the lowland stays.
    expect(tracker.update(4000, 0, 1)).toBe('lowlands');
    expect(tracker.update(0, 0, 1.5)).toBe('lowlands');
    expect(tracker.update(4000, 0, 2)).toBe('lowlands');
    expect(tracker.update(0, 0, 2.5)).toBe('lowlands');
  });

  it('keys the backdrop to the player, not a camera that can orbit', () => {
    // The camera is standing in the northern ridge while the player is at
    // spawn. Keying to the camera would paint mountains for a player who has
    // not moved; the player origin must win.
    expect(
      resolveHubBackdropOrigin({
        getLocalPlayerPosition: () => ({ x: 0, y: 10, z: 0 }),
        getCameraPosition: () => ({ x: 0, y: 10, z: -4000 }),
      }),
    ).toEqual({ x: 0, z: 0 });
  });

  it('falls back to the camera only when no player position exists', () => {
    expect(
      resolveHubBackdropOrigin({
        getCameraPosition: () => ({ x: 4000, y: 20, z: 0 }),
      }),
    ).toEqual({ x: 4000, z: 0 });

    expect(
      resolveHubBackdropOrigin({
        getLocalPlayerPosition: () => null,
        getCameraPosition: () => ({ x: 4000, y: 20, z: 0 }),
      }),
    ).toEqual({ x: 4000, z: 0 });
  });

  it('returns null when neither the player nor the camera has a finite position', () => {
    expect(resolveHubBackdropOrigin({})).toBeNull();
    expect(
      resolveHubBackdropOrigin({
        getLocalPlayerPosition: () => ({ x: Number.NaN, y: 0, z: Number.POSITIVE_INFINITY }),
        getCameraPosition: () => null,
      }),
    ).toBeNull();
  });

  it('live selector keys to the player, not an orbiting camera', () => {
    // The camera is in the northern ridge while the player stands at spawn.
    // The selector must stay on the player's lowland rather than painting
    // mountains because the camera looks that way.
    const select = createHubBackdropVariantSelector({
      getLocalPlayerPosition: () => ({ x: 0, y: 10, z: 0 }),
      getCameraPosition: () => ({ x: 0, y: 10, z: -4000 }),
      tracker: new HubBackdropVariantTracker(2),
    });
    expect(select(0)).toBe('lowlands');
    expect(select(3)).toBe('lowlands');
  });

  it('live selector follows the player across a region boundary', () => {
    let player = { x: 0, y: 10, z: 0 };
    const select = createHubBackdropVariantSelector({
      getLocalPlayerPosition: () => player,
      // The camera sits in the forest the whole time; only the player moves.
      getCameraPosition: () => ({ x: 4000, y: 20, z: 0 }),
      tracker: new HubBackdropVariantTracker(2),
    });
    expect(select(0)).toBe('lowlands');
    expect(select(1)).toBe('lowlands'); // candidate, still held

    player = { x: 4000, y: 10, z: 0 };
    expect(select(2)).toBe('lowlands'); // candidate, still held
    expect(select(4)).toBe('forest'); // committed from the player, not the camera
  });

  it('live selector falls back to the camera only when no player position exists', () => {
    const select = createHubBackdropVariantSelector({
      getCameraPosition: () => ({ x: 4000, y: 20, z: 0 }),
      tracker: new HubBackdropVariantTracker(0),
    });
    expect(select(0)).toBe('forest');
  });
});