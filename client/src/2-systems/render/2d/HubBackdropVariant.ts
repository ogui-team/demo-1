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

export interface HubBackdropOriginSource {
  /** The local player's world position. Preferred over the camera: the camera can orbit, sit on a boom, or be a spectator/editor view while the player stands elsewhere. */
  getLocalPlayerPosition?: () => { x: number; y: number; z: number } | null | undefined;
  /** Fallback for headless/editor flows that have no spawned player yet. */
  getCameraPosition?: () => { x: number; y: number; z: number } | null | undefined;
}

export interface HubBackdropOrigin {
  x: number;
  z: number;
}

/**
 * The world XZ the hub backdrop should describe.
 *
 * The painted region belongs to the PLAYER, not the camera. Keying it to the
 * camera makes a turn in a third-person/fly/spectator view swap the whole sky
 * behind a stationary player, which reads as the backdrop moving with the
 * camera. The player entity is authoritative; the camera is only a fallback
 * until a player exists.
 */
export function resolveHubBackdropOrigin(source: HubBackdropOriginSource): HubBackdropOrigin | null {
  const player = source.getLocalPlayerPosition?.();
  if (player && Number.isFinite(player.x) && Number.isFinite(player.z)) {
    return { x: player.x, z: player.z };
  }
  const camera = source.getCameraPosition?.();
  if (camera && Number.isFinite(camera.x) && Number.isFinite(camera.z)) {
    return { x: camera.x, z: camera.z };
  }
  return null;
}

export interface HubBackdropVariantSelectorDeps {
  getLocalPlayerPosition?: () => { x: number; y: number; z: number } | null | undefined;
  getCameraPosition?: () => { x: number; y: number; z: number } | null | undefined;
  tracker?: HubBackdropVariantTracker;
  fallbackVariant?: BackdropVariant;
}

/**
 * Builds the per-frame backdrop variant selector used by the runtime.
 *
 * The selector is the wiring between the runtime's player/camera accessors and
 * the tracker. Keeping it here (rather than an inline closure) lets a test prove
 * that the live selector follows the player and not an orbiting camera.
 */
export function createHubBackdropVariantSelector(deps: HubBackdropVariantSelectorDeps): (timeSeconds: number) => BackdropVariant {
  const tracker = deps.tracker ?? new HubBackdropVariantTracker();
  const fallbackVariant = deps.fallbackVariant ?? 'mountains';
  return (timeSeconds: number): BackdropVariant => {
    const origin = resolveHubBackdropOrigin({
      getLocalPlayerPosition: deps.getLocalPlayerPosition,
      getCameraPosition: deps.getCameraPosition,
    });
    return origin ? tracker.update(origin.x, origin.z, timeSeconds) : fallbackVariant;
  };
}
