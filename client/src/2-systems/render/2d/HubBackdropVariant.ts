import type { BackdropVariant } from '@engine/2-systems/render/2d/BackdropAtlasGenerator';

/**
 * Which authored hub backdrop the player is standing in front of, decided by
 * POSITION (never camera rotation): the western basin reads as sea, the
 * northern ridge as mountains, the eastern canopy as forest, and everywhere
 * else — the lowlands around spawn — as open hills.
 *
 * The regions are keyed to where those biomes actually are in the hub world
 * (west basin past x ≈ -3500, northern ridge past z ≈ -3000, eastern canopy
 * past x ≈ +1800); between them is lowland.
 * `HubBackdropVariantTracker` adds the hold period so a player straddling a
 * boundary does not flip the sky back and forth.
 */
export function resolveHubBackdropVariant(x: number, z: number): BackdropVariant {
  // Northern ridge: far north and not too far east/west of the ridge line.
  if (z < -3000 && Math.abs(x) < -z * 0.5) return 'mountains';
  // Western basin: far west, roughly level with spawn rather than up the ridge.
  if (x < -3500 && Math.abs(z) < -x * 0.35) return 'sea';
  // Eastern canopy: anywhere east of the lowland bowl.
  if (x > 1800) return 'forest';
  return 'lowlands';
}

/**
 * Commits a new variant only after the player has stayed in its region for
 * the whole hold period. The first sample commits immediately (there is no
 * previous sky to hold), and returning to the current region before the hold
 * expires cancels the pending candidate — that is what stops boundary
 * flicker. Camera rotation is never an input.
 */
export class HubBackdropVariantTracker {
  currentVariant: BackdropVariant | null = null;
  private candidate: BackdropVariant | null = null;
  private candidateSinceSeconds = 0;

  constructor(private readonly switchHoldSeconds: number = 2) {}

  update(x: number, z: number, timeSeconds: number): BackdropVariant {
    const resolved = resolveHubBackdropVariant(x, z);
    if (this.currentVariant === null) {
      this.currentVariant = resolved;
      return resolved;
    }
    if (resolved === this.currentVariant) {
      this.candidate = null;
      return this.currentVariant;
    }
    if (this.candidate !== resolved) {
      this.candidate = resolved;
      this.candidateSinceSeconds = timeSeconds;
      return this.currentVariant;
    }
    if (timeSeconds - this.candidateSinceSeconds >= this.switchHoldSeconds) {
      this.currentVariant = resolved;
      this.candidate = null;
    }
    return this.currentVariant;
  }
}
