import { applyPlayerMovementStep, type MovementRuntimeConfig, type MovementRuntimePlayer } from '../movement/MovementRuntime';
import { type Vec3 } from '../sessionContracts';

interface TickRuntimePlayer extends MovementRuntimePlayer {
  id: string;
  dead: boolean;
}

interface ApplyActivePlayerMovementOptions<TPlayer extends TickRuntimePlayer> {
  players: Iterable<TPlayer>;
  step: number;
  now: number;
  tick: number;
  config: MovementRuntimeConfig;
  resolveMovement: (playerId: string, position: Vec3, desiredMovement: Vec3, radius: number, playerHalfHeight: number) => Vec3;
  /** See `ApplyPlayerMovementStepOptions.sampleGroundHeight` — terrain maps only. */
  sampleGroundHeight?: (position: Vec3) => number | null;
  refreshPlayerStatusMovementModifier: (player: TPlayer, now: number) => void;
  syncPlayerEntity: (playerId: string) => void;
}

interface ActorRuntimeDriver {
  ensureSingleton: (profileId: string) => void;
  update: (step: number) => void;
  destroyActor: (profileId: string) => void;
  /**
   * Phase 2: how many actors a profile should keep alive this round.
   *
   * Optional, and optional in a second sense: a driver that does not implement
   * it is treated as a pure singleton runtime, so the existing caller and its
   * test keep their exact behaviour. That matters because the singleton path
   * is not dead code — it is what the non-Frontier modes use.
   */
  ensureInstanceCount?: (profileId: string, targetCount: number) => number;
  destroyProfile?: (profileId: string) => number;
  /** The desired live count for a profile, or null for "use the request's". */
  resolveTargetInstanceCount?: (profileId: string) => number | null;
}

/**
 * One profile's spawn policy for a round.
 *
 * The count is a *target*, not a command: it is re-evaluated every tick so a
 * profile that stops asking for spawns begins despawning without anyone having
 * to remember to call something. That is what makes it safe for a world to say
 * "keep eight of these alive" and mean it continuously.
 */
export interface ActorPopulationRequest {
  profileId: string;
  /** Desired live instances. Negative is nonsense and is clamped to 0. */
  targetCount: number;
}

export function applyActivePlayerMovement<TPlayer extends TickRuntimePlayer>(options: ApplyActivePlayerMovementOptions<TPlayer>): void {
  for (const player of options.players) {
    if (player.dead) continue;
    applyPlayerMovementStep({
      player,
      step: options.step,
      now: options.now,
      tick: options.tick,
      config: options.config,
      resolveMovement: options.resolveMovement,
      sampleGroundHeight: options.sampleGroundHeight,
      refreshPlayerStatusMovementModifier: options.refreshPlayerStatusMovementModifier,
      syncPlayerEntity: options.syncPlayerEntity,
    });
  }
}

export function updateActorRuntimeForRound(
  actorRuntime: ActorRuntimeDriver,
  roundStatus: 'warmup' | 'active' | 'ended',
  profileId: string,
  step: number,
): void {
  updateActorRuntimeForPopulations(actorRuntime, roundStatus, [{ profileId, targetCount: 1 }], step);
}

/**
 * The multi-profile tick driver.
 *
 * WHY THIS EXISTS
 * ---------------
 * `updateActorRuntimeForRound` took ONE `profileId` and ran
 * `ensureSingleton(profileId)`, so a session simulated exactly one actor of one
 * kind. A frontier pack is many actors of the same profile. This function is
 * the same contract widened: it takes a list, and the singleton case is just
 * the list of length one — which is why the old function is now a thin wrapper
 * rather than a parallel implementation that could drift.
 *
 * The teardown branch is worth noting. On `ended` it calls `destroyProfile`
 * (ALL instances) rather than `destroyActor` (the singleton). Using the old
 * call here would leave every instance alive and walking after the round
 * ended, consuming ticks with nothing left to attribute them to.
 */
export function updateActorRuntimeForPopulations(
  actorRuntime: ActorRuntimeDriver,
  roundStatus: 'warmup' | 'active' | 'ended',
  requests: readonly ActorPopulationRequest[],
  step: number,
): void {
  if (roundStatus === 'active') {
    // Captured ONCE, and held in a LOCAL.
    //
    // The hoisted `typeof` check this replaces was correct at runtime and still
    // did not compile: a `typeof` test on a property does not narrow that
    // property in TypeScript, so the boolean was the guard while the compiler
    // kept seeing `ensureInstanceCount` as possibly undefined. A local const is
    // narrowed by the `if` below, and `.call` keeps the receiver so the runtime
    // does not lose its own state.
    const ensureInstanceCount = actorRuntime.ensureInstanceCount;

    for (const request of requests) {
      if (!request.profileId) continue;

      if (!ensureInstanceCount) {
        // Legacy driver: honour the original contract exactly, including the
        // "no players means despawn" behaviour that lives inside the runtime.
        actorRuntime.ensureSingleton(request.profileId);
        continue;
      }

      const requested = actorRuntime.resolveTargetInstanceCount?.(request.profileId) ?? request.targetCount;
      const target = Math.max(0, Math.floor(requested));
      ensureInstanceCount.call(actorRuntime, request.profileId, target);
    }

    actorRuntime.update(step);
    return;
  }

  for (const request of requests) {
    if (!request.profileId) continue;
    if (typeof actorRuntime.destroyProfile === 'function') {
      actorRuntime.destroyProfile(request.profileId);
      continue;
    }
    actorRuntime.destroyActor(request.profileId);
  }
}