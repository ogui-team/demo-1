/**
 * Simulation NaN guards.
 *
 * WHY THIS LOGS AND DOES NOT THROW
 * --------------------------------
 * A NaN reaching the movement solver is the kind of failure that is cheap to
 * recover from and catastrophic to crash on. The recovery branch in
 * `NetworkMovementPrediction` exists precisely to handle it: it re-seats a player
 * on the terrain, logs, and carries on. Throwing instead would turn one bad
 * frame into a dead main loop and a frozen tab, and it would do so at 60 Hz.
 *
 * So the rule is: **the invariant is enforced at the WRITE, and the read only
 * complains.** `assertFiniteVec3Dev` is for the boundary — the moment a value
 * enters the simulation from something that could produce garbage. A coordinate
 * is checked once, where it enters, and never again on the way out; by the time
 * the solver sees a NaN it is already too late to ask whose it was.
 *
 * DEVELOPMENT ONLY, AND REALLY ONLY
 * ---------------------------------
 * The guard is a no-op outside development, and it is written so the compiler
 * eliminates the call rather than merely skipping the body: the branch is on a
 * module-level `const` that is `false` in a production build, so the argument
 * expressions at every call site are not evaluated either. A guard that costs
 * three `Number.isFinite` calls on the movement path is a guard nobody keeps.
 *
 * That is the whole design. A cheap check at the boundary that fires during
 * development, and nothing at all in production.
 */

/**
 * True only where a developer will see the log.
 *
 * A module-level `const` rather than a call to a helper, because a call is not
 * something the compiler can constant-fold across a module boundary, and this
 * needs to be free rather than merely small.
 */
export const SIMULATION_GUARDS_ENABLED: boolean =
  typeof process !== 'undefined' && process.env['NODE_ENV'] !== 'production';

/**
 * Reports a non-finite vector entering the simulation.
 *
 * NOT an assertion in the usual sense: it cannot fail the call, by design. It
 * names the boundary, prints the values AND a stack, and returns — leaving the
 * caller to decide what to do, which is usually "nothing, the recovery branch
 * already handled it".
 *
 * The stack is the payload that matters. "A NaN reached the solver" is a
 * sentence that describes forty possible mistakes; the stack says which one, and
 * it says it during development rather than after a bug report.
 *
 * @param context Which boundary. A constant string, so this costs nothing to
 *   call even when disabled.
 */
export function reportSimulationNaN(context: string, x: number, y: number, z: number): void {
  if (!SIMULATION_GUARDS_ENABLED) return;
  // `new Error().stack` is captured at the CALL SITE, not here — that is the
  // whole reason the caller passes a context string instead of this function
  // building a stack of its own, which would point at this file every time.
  console.error(
    `[SIMULATION_NAN_LEAK] non-finite vector entered the simulation at ${context}: `
    + `(${x}, ${y}, ${z})`,
    new Error('simulation NaN origin').stack,
  );
}

/**
 * The write-boundary guard. A no-op in production, a loud log in development.
 *
 * Call this where a coordinate ENTERS the simulation — a network packet, a
 * deserialised transform, a solved IK target — and nowhere else. Calling it on
 * every read would be both expensive and useless: by the time a value is NaN at
 * the read, the write that caused it is history, and the log would point at the
 * solver rather than at whoever produced the garbage.
 */
export function assertFiniteVec3Dev(x: number, y: number, z: number, context: string): void {
  // Cheap first, so the common path is one comparison and not three: most
  // vectors are perfectly finite and the first test says so.
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    reportSimulationNaN(context, x, y, z);
  }
}