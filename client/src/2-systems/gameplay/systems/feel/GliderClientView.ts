/**
 * E11 (client): what the player SEES from the glide.
 *
 * The glide is server-authoritative (GlideService); the client receives the
 * resulting GlideState and this view turns it into the two things the player
 * must perceive: a start hint before takeoff and an in-flight status while
 * gliding. Pure so it is testable without a renderer; the runtime wires it to
 * the HUD/avatar on each state update.
 */

import type { GlideState } from '@shared/contracts';

export interface GliderViewOptions {
  /** True while the player holds the launch key/space in the air (pre-flight hint). */
  readonly holdingLaunchKey: boolean;
}

export interface GliderViewState {
  /** True while the local player is gliding (drives the avatar/visual). */
  readonly isGliding: boolean;
  /** HUD text for the current frame ('' = hidden). */
  readonly hudText: string;
  /** Show the launch hint (before takeoff, holding the key). */
  readonly showLaunchHint: boolean;
  /** Seconds remaining of stamina, formatted for the HUD (or null). */
  readonly staminaText: string | null;
}

export const GLIDER_LAUNCH_HINT = '[SPACE] Gleiter öffnen';

const STAMINA_FULL = 100;

/** Formats stamina 0..100 as an integer percent string (or null when not gliding). */
export function formatStamina(staminaRemaining: number): string {
  const pct = Math.max(0, Math.min(100, Math.round(staminaRemaining)));
  return `${pct}%`;
}

/**
 * Reduces a server GlideState (+ local input) to what the client renders.
 * Does not mutate the state; a pure function of (state, input).
 */
export function reduceGliderView(state: GlideState | null, options: GliderViewOptions): GliderViewState {
  if (!state || !state.isGliding) {
    return {
      isGliding: false,
      hudText: options.holdingLaunchKey ? GLIDER_LAUNCH_HINT : '',
      showLaunchHint: options.holdingLaunchKey,
      staminaText: null,
    };
  }
  return {
    isGliding: true,
    hudText: GLIDER_LAUNCH_HINT, // keep the hint visible until takeoff input releases
    showLaunchHint: false,
    staminaText: formatStamina(state.staminaRemaining),
  };
}

/** True when the player should be allowed to open the glider (ground/air rules live server-side). */
export function canOpenGlider(state: GlideState | null, heightAboveGround: number, releaseKey: boolean): boolean {
  // Client-side affordance only: opening is validated authoritatively server-side.
  if (!releaseKey) return false;
  if (state?.isGliding) return false; // already flying
  return heightAboveGround >= 2.0; // E11: 2.0 m threshold for the double-jump/space start
}
