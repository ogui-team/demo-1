import { type Vec3 } from '../sessionContracts';
import { getMountedSpeedMultiplier, GALLOP_SPEED_MULT } from '@shared/contracts';
import {
  type PlayerDebugStatusOverride,
  type PlayerMovementStatus,
  type PlayerStatusMovementModifier,
} from '../rules/AbilityRules';

const DEFAULT_DEBUG_CHILLED_SPEED_MULTIPLIER = 0.5;

export interface StatusTrackedPlayer {
  rotation: Vec3;
  activeMovementStatuses?: PlayerMovementStatus[];
  statusMovementModifier?: PlayerStatusMovementModifier | null;
  debugStatusOverride?: PlayerDebugStatusOverride | null;
  /**
   * The mount this player is riding, or null.
   *
   * The variant id, not the multiplier: `getMountedSpeedMultiplier` reads the
   * variant table, so the table can be rebalanced without a second copy of the
   * number on the player. Set by the session each tick from the player's stored
   * mount state, which is the same source the `MOUNT_STATE` broadcast reads.
   */
  mountVariantId?: string | null;
  /**
   * Whether this player's mount is galloping right now. Set by the session
   * each tick from `playerMountStates[].isGalloping`; composed below like
   * the mount multiplier itself.
   */
  mountGalloping?: boolean;
}

export function refreshPlayerStatusMovementModifier(player: StatusTrackedPlayer, now: number): boolean {
  const activeStatuses = (player.activeMovementStatuses ?? []).filter((status) => status.expiresAt > now);
  const statusesChanged = activeStatuses.length !== (player.activeMovementStatuses ?? []).length;
  player.activeMovementStatuses = activeStatuses;

  const nextModifier = buildStatusMovementModifier(player);
  if (!statusesChanged && statusMovementModifiersEqual(player.statusMovementModifier ?? null, nextModifier)) {
    return false;
  }

  player.statusMovementModifier = nextModifier;
  return true;
}

export function buildStatusMovementModifier(
  player: Pick<StatusTrackedPlayer, 'activeMovementStatuses' | 'debugStatusOverride' | 'rotation' | 'mountVariantId' | 'mountGalloping'>,
): PlayerStatusMovementModifier | null {
  let blockMovement = false;
  let speedMultiplier = 1;
  let impulseOverride: Vec3 | undefined;
  for (const status of player.activeMovementStatuses ?? []) {
    switch (status.statusId) {
      case 'status_rooted':
        blockMovement = true;
        speedMultiplier = 0;
        break;
      case 'status_chilled':
        speedMultiplier = Math.min(speedMultiplier, 0.5);
        break;
      // The limb-hit slow. Deliberately a THIRD tier rather than a reuse of
      // `status_chilled`: chilled is 0.5 and carries the CC meaning, while a
      // leg hit is 0.75 and must not become a crowd-control effect.
      case 'status_slowed':
        speedMultiplier = Math.min(speedMultiplier, 0.75);
        break;
      case 'status_electrocuted':
        blockMovement = true;
        speedMultiplier = 0;
        break;
      // Campfire warmth: a travel buff, MULTIPLIED like the mount (it makes
      // a chilled traveller less chilled, not immune). Refreshed per tick
      // by the session aura while inside a campfire's radius.
      case 'status_campfire_warmth':
        speedMultiplier *= 1.15;
        break;
      // Torch warmth (E2): holding a torch at night keeps the traveller warm
      // and moving — the same magnitude as campfire warmth, a distinct id so
      // the two aurae are refreshed (and expire) independently.
      case 'status_torch_warmth':
        speedMultiplier *= 1.15;
        break;
      default:
        break;
    }
  }

  const debugOverride = player.debugStatusOverride;
  if (debugOverride) {
    if (debugOverride.rooted) {
      blockMovement = true;
      speedMultiplier = 0;
    }
    if (debugOverride.chilled) {
      const chilledSpeedMultiplier = Number.isFinite(debugOverride.speedMultiplier)
        ? debugOverride.speedMultiplier
        : DEFAULT_DEBUG_CHILLED_SPEED_MULTIPLIER;
      speedMultiplier = Math.min(speedMultiplier, chilledSpeedMultiplier);
    }
    if (debugOverride.electrocuted) {
      blockMovement = true;
      speedMultiplier = 0;
      if (debugOverride.impulseMagnitude > 0) {
        impulseOverride = {
          x: Math.sin(player.rotation.y) * debugOverride.impulseMagnitude,
          y: 0,
          z: Math.cos(player.rotation.y) * debugOverride.impulseMagnitude,
        };
      }
    }
  }

  // ── The mount multiplier, composed LAST ────────────────────────────────
  //
  // MULTIPLIED, not `min`-ed. The statuses and the debug override above are
  // reductions and the mount is a multiplier, and the two compose differently:
  // a chilled strider at 0.5 × 2.5 = 1.25 is faster than a chilled pedestrian
  // and slower than a warm strider, which is what "chilled" and "riding" each
  // mean. `min(0.5, 2.5)` would make a mount irrelevant the moment anyone
  // chilled you.
  //
  // Composed AFTER the override on purpose. An earlier revision of this change
  // composed it BEFORE the override ran, which made a mounted player immune to a
  // debug root — a root that does not root because someone is riding a horse.
  //
  // Read through the shared helper so the client prediction multiplies by the
  // same number from the same table — see `getMountedSpeedMultiplier`.
  //
  // Gallop joins here (E4): `mount_gallop` now exists as a command, so the
  // server applies the same multiplier the client predicts from its own mount
  // snapshot — one read of `GALLOP_SPEED_MULT`, composed after status
  // reductions like the mount multiplier itself.
  const mounted = getMountedSpeedMultiplier(player.mountVariantId);
  const galloping = player.mountGalloping ? GALLOP_SPEED_MULT : 1;
  const finalSpeedMultiplier = speedMultiplier * mounted * galloping;

  // "Did anything change" is now a band AROUND 1, not a floor.
  //
  // This was `finalSpeedMultiplier >= 0.999`, which read correctly while the
  // only numbers this function could produce were reductions: anything close to
  // 1 meant "no status". A mount is a multiplier ABOVE 1, so that test made every
  // mounted player resolve to `null` — the mount contributed nothing, silently,
  // and the client's prediction was the only thing that moved them.
  const speedUnchanged = Math.abs(finalSpeedMultiplier - 1) < 0.001;
  if (!blockMovement && speedUnchanged && !impulseOverride) {
    return null;
  }

  return {
    blockMovement: blockMovement || undefined,
    speedMultiplier: finalSpeedMultiplier,
    impulseOverride,
  };
}

export function buildDebugStatusOverride(
  data: Record<string, unknown>,
  readFiniteNumber: (value: unknown) => number | undefined,
  clamp01: (value: number) => number,
): PlayerDebugStatusOverride | null {
  const rooted = !!data.rooted;
  const chilled = !!data.chilled;
  const electrocuted = !!data.electrocuted;
  if (!rooted && !chilled && !electrocuted) {
    return null;
  }

  return {
    rooted,
    chilled,
    electrocuted,
    speedMultiplier: clamp01(readFiniteNumber(data.speedMultiplier) ?? DEFAULT_DEBUG_CHILLED_SPEED_MULTIPLIER),
    impulseMagnitude: Math.max(0, readFiniteNumber(data.impulseMagnitude) ?? 0),
  };
}

export function cloneStatusMovementModifier(modifier: PlayerStatusMovementModifier): PlayerStatusMovementModifier {
  return {
    speedMultiplier: modifier.speedMultiplier,
    blockMovement: modifier.blockMovement,
    impulseOverride: modifier.impulseOverride ? { ...modifier.impulseOverride } : undefined,
  };
}

export function statusMovementModifiersEqual(
  left: PlayerStatusMovementModifier | null,
  right: PlayerStatusMovementModifier | null,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  const leftImpulse = left.impulseOverride;
  const rightImpulse = right.impulseOverride;
  return left.speedMultiplier === right.speedMultiplier
    && left.blockMovement === right.blockMovement
    && ((!leftImpulse && !rightImpulse)
      || (!!leftImpulse && !!rightImpulse
        && leftImpulse.x === rightImpulse.x
        && leftImpulse.y === rightImpulse.y
        && leftImpulse.z === rightImpulse.z));
}