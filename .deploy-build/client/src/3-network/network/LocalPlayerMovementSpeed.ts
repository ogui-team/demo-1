/**
 * LocalPlayerMovementSpeed
 * ═════════════════════════════════════════════════════════════════════════════
 * The ONE place that answers "how fast does this player's local prediction
 * run?", replacing a constant that was hard-coded at six bind sites.
 *
 * THE BUG THIS FIXES
 * ═════════════════
 * `buildBaseMovementTuning` reads `binding.movementSpeed`, and every one of the
 * six `bindLocalPlayer` call sites passed
 * `DEFAULT_MOVEMENT_TUNING_CONFIG.maxSpeed` — i.e. `PHYSICS_CONSTANTS.PLAYER_MOVE_SPEED`
 * (6). So a Ranger whose sheet derives 7.37 predicted locally at 6 while the
 * server moved them at 7.37, permanently, for the whole session. Not a jitter:
 * a constant disagreement.
 *
 * WHY A RESOLVER AND NOT A SNAPSHOT UPDATE
 * ═════════════════════════════════════════════
 * Deliberately NOT fed from the replication snapshot. In client-side
 * prediction the local loop must never be overwritten frame-by-frame from an
 * asynchronously arriving packet: at variable latency that produces visible
 * micro-stutter, and it is the reason CSP exists. The seed is chosen once, at
 * bind time, and the prediction loop keeps using it.
 *
 * The consequence is deliberate: a mid-session attribute change does not alter
 * local speed until the next bind. That is correct — changing speed under a
 * moving player is worse than being briefly stale.
 *
 * WHY IT FALLS BACK TO THE CONSTANT
 * ═══════════════════════════════════
 * Every mode that does not author a sheet (Horde, RTS, sandbox, freeplay) has
 * no derived speed, and `getSpawnLoadout` may be absent entirely. Falling back
 * to the old constant is what keeps those modes byte-identical to before.
 */
import { DEFAULT_MOVEMENT_TUNING_CONFIG } from './MovementTuningConfig';

/** The subset of `SpawnLoadout` this resolver reads. */
export interface MovementSpeedLoadoutLike {
  moveSpeed?: number;
}

/**
 * Resolves a finite, strictly positive movement speed.
 *
 * Guards three ways, because a bad seed is worse than the old constant: it
 * would make the player unable to move, and `buildBaseMovementTuning` has no
 * validation of its own — it trusts whatever it is handed.
 */
function sanitizeSpeed(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  // A zero or negative seed pins the player in place with no error anywhere.
  if (value <= 0) return null;
  return value;
}

/**
 * Reads the authored speed off the active mode's spawn loadout.
 *
 * `context.gameModes` is duck-typed rather than imported so this module stays
 * free of a hard dependency on `GameModeSystem`; the NetworkSync context
 * carries the system, and a missing one degrades to the constant.
 *
 * `override` is the caller's explicit value, not the resolution's. An explicit
 * `movementSpeed` comes from an authority or reconciliation path that already
 * knows better, so it wins — but an override that is not a usable number is
 * IGNORED rather than honoured, because those paths can pass `undefined` and a
 * silent zero-speed player is the worst possible outcome here.
 */
export function resolveAuthoritativeMovementSpeed(context: unknown, override?: number): number {
  const fallback = DEFAULT_MOVEMENT_TUNING_CONFIG.maxSpeed;

  const explicit = sanitizeSpeed(override);
  if (explicit !== null) return explicit;

  const gameModes = (context as { gameModes?: { getSpawnLoadout?: (playerId: string) => MovementSpeedLoadoutLike } } | null)
    ?.gameModes;
  const getSpawnLoadout = gameModes?.getSpawnLoadout;
  if (typeof getSpawnLoadout !== 'function') return fallback;

  const playerId = (context as { localPlayerId?: string | null }).localPlayerId
    ?? (context as { networkManager?: { getLocalPlayerId?: () => string | null } }).networkManager?.getLocalPlayerId?.();
  if (!playerId) return fallback;

  try {
    const loadout = getSpawnLoadout.call(gameModes, playerId) as MovementSpeedLoadoutLike | undefined;
    return sanitizeSpeed(loadout?.moveSpeed) ?? fallback;
  } catch {
    // A mode that throws while building its loadout must not cost the player
    // their movement; the constant is a working answer.
    return fallback;
  }
}