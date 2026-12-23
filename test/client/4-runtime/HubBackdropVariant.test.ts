import { describe, expect, it } from 'vitest';

import {
  HubBackdropVariantTracker,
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
});