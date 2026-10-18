/**
 * DummyEnemyConstants.ts
 * ╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝
 *
 * All module-level constants formerly defined inline in DummyEnemySystem.ts,
 * extracted so the simulation file is not a wall of numbers. No behaviour
 * changes: every value, comment and fallback is identical.
 */

// -----------------------------------------------------------------------------
// Swing micro-cycle
// -----------------------------------------------------------------------------

/**
 * The swing cycle, per mob, on the frame clock.
 *
 * Separate from `FrontierAiState` on purpose � see {@link DummyEnemy.attackPhase}.
 * These are deliberately NOT an enum: they are module constants compared with
 * `===` on a field read once per mob per frame, and the alternative would be a
 * union type and a compiler-generated table for four integers.
 */
export const ATTACK_IDLE = 0;
export const ATTACK_WIND_UP = 1;
export const ATTACK_IMPACT = 2;
export const ATTACK_RECOVERY = 3;

/**
 * The ability cast cycle, per mob, on the frame clock.
 *
 * Identical SHAPE to the swing cycle above and deliberately a separate set of
 * constants. Reusing the swing's four values would be a false economy: the two
 * cycles are independent, and sharing the namespace would make `ATTACK_WIND_UP`
 * mean "winding up a fist" in one place and "winding up a cast" in the next.
 * See {@link DummyEnemy.castPhase} for why they cannot be one field either.
 */
export const CAST_IDLE = 0;
export const CAST_WIND_UP = 1;
export const CAST_IMPACT = 2;
export const CAST_RECOVERY = 3;

/**
 * The wind-up and recovery lengths, in seconds.
 *
 * These are FALLBACKS, not the authored values. The real numbers arrive with the
 * cast intent from the frontier content table (`FRONTIER_PACK_ABILITY`) and are
 * used whenever the pack surface is bound; these exist so a cast in a mode with
 * no pack system still has a finite, readable telegraph rather than dividing by
 * zero on an undefined duration.
 *
 * That asymmetry � content overrides, constants fall back � is why the two are
 * written as fallbacks and not removed. A single source of truth is the goal; a
 * second number that silently wins when the first is missing is not a fallback,
 * it is a race.
 */
export const CAST_WIND_UP_SECONDS = 0.55;
export const CAST_RECOVERY_SECONDS = 0.4;

/**
 * Squared reach TOLERANCE for a cast whose mob moved during the wind-up: 1.1�.
 *
 * A multiplier on the latched range rather than an absolute number, so the
 * check tightens for a point-blank cast and loosens for a long one. See
 * `isCastStillReachable`.
 */
export const CAST_REACH_TOLERANCE_SQUARED = 1.1 * 1.1;

/**
 * Statuses that cancel a cast in progress, as GAS effect tags.
 *
 * These are the `tags` declared by the effect templates in `DataRegistry`:
 * `status_rooted` and `status_electrocuted` both carry `Crowd Control`, and the
 * stun additionally carries `Stunned`. Matching on the shared tag rather than on
 * the effect ids means a new crowd-control effect is covered by being TAGGED
 * correctly, not by being added to this list � and misses here when a new effect
 * is authored, which is the failure this avoids.
 */
export const CAST_BLOCKING_TAGS: readonly string[] = ['Stunned', 'Rooted', 'Crowd Control'];

/**
 * Wind-up, in seconds. The reaction window the player is given.
 *
 * 420 ms reads as "a swing is coming" rather than "a swing is coming", and it is
 * long enough to back out of a 2.4 m reach at a normal strafe speed � which is
 * the acceptance test. Shorter and it stops being a dodge and becomes a tax.
 */
export const ATTACK_WIND_UP_SECONDS = 0.42;

/** Down-swing. One frame; the impact test runs here and the phase passes on. */
export const ATTACK_IMPACT_SECONDS = 0;

/**
 * Recovery, in seconds. Arms come back down and the mob is committed to not
 * swinging again.
 *
 * Exists so a miss is not free: a player who baits a whiff has bought the
 * recovery window, which is the difference between a mechanic and a free dodge.
 */
export const ATTACK_RECOVERY_SECONDS = 0.25;

/**
 * How wide the swing is, as the half-angle of the cone around the committed
 * facing.
 *
 * 60 degrees half-angle, i.e. a 120-degree arc. Wider and sidestepping is not a
 * dodge any more; narrower and a mob whose facing drifted a few degrees while
 * winding up whiffs against a player standing still, which reads as broken
 * rather than as narrow.
 */
export const ATTACK_CONE_COS_HALF_ANGLE = Math.cos(Math.PI / 3);

/**
 * Mobs that may be in a wind-up at the same time, player-wide.
 *
 * This is an ATTACK budget and it is not the same thing as the pack's wake-up
 * tokens, which cost aggro and not damage. Those keep a horde from noticing you
 * all at once; this keeps a horde from landing all its hits in one frame. They
 * fail in opposite directions � an empty wake-up bucket makes the game too
 * forgiving, an empty swing budget makes it toothless � so they must never be
 * the same counter.
 *
 * Two, not one: enough that a mob in a pack still feels like it participates,
 * few enough that the player is never hit by more than they can attribute to a
 * direction.
 */
export const MAX_CONCURRENT_SWINGS = 2;

/**
 * Seconds between one swing's recovery ending and the next one being allowed.
 *
 * The value the old code used, now named because it moved: it starts on RECOVERY
 * EXIT rather than on impact, so it is cooldown PLUS recovery rather than
 * cooldown instead of it.
 */
export const MELEE_COOLDOWN_SECONDS = 1.2;

/**
 * Velocity scale during a wind-up.
 *
 * 0.15 rather than 0. A mob that stops dead in a crowd of fifty reads as a
 * simulation hiccup; one that visibly leans into the swing reads as weight. The
 * number is also what makes the whiff possible � the mob has to be slow enough
 * that a backstep genuinely outlasts the 420 ms.
 */
export const SWING_WIND_UP_DAMPING = 0.15;

/** Velocity scale during recovery. Lighter than the wind-up: the follow-through. */
export const SWING_RECOVERY_DAMPING = 0.35;

/**
 * How long a mob denied a swing slot holds off, in seconds.
 *
 * Long enough to make room, short enough that it is visibly waiting rather than
 * sulking. A denial does NOT consume the cooldown � the mob has to stay
 * available for the next slot, or a large pack spends its tail in a queue.
 */
export const SWING_HOLD_SECONDS = 0.35;

/** Reach multiple inside which a holding mob backs off. */
export const SWING_HOLD_REACH_SCALE = 1.6;

/** Speed scale of that back-off, relative to the variant's own move speed. */
export const SWING_HOLD_SPEED_SCALE = 0.7;

// -----------------------------------------------------------------------------
// Circler archetype
// -----------------------------------------------------------------------------

/**
 * Distance at which a circler stops closing and starts orbiting.
 *
 * 4.5 m: outside a 1.8 m melee reach with room to sidestep in, and inside the
 * distance at which the player's own weapon reads as the answer. A circler that
 * orbits at 8 m never threatens and one that orbits at 2 m is just a husk.
 */
export const CIRCLER_RADIUS = 4.5;

/**
 * Radius band the orbit corrects toward.
 *
 * A band rather than a radius so the orbit does not degenerate into a circle of
 * exactly constant radius, which is what a naive "set velocity to tangent at
 * exactly R" produces: the mob ends up on a rail, and a rail is the same
 * predictability the archetype exists to remove.
 */
export const CIRCLER_BAND = 1.2;

/** Orbit speed as a fraction of the variant's own move speed. */
export const CIRCLER_SPEED_SCALE = 0.85;

// -----------------------------------------------------------------------------
// Death flight (corpse ballistics)
// -----------------------------------------------------------------------------

/** Seconds a corpse flies before it is released. Long enough to read, short enough to clear. */
export const DEATH_FLIGHT_SECONDS = 1.35;

/** Seconds the corpse then takes to shrink away. The visible tail of the death. */
export const DEATH_FADE_SECONDS = 0.35;

/** Total time `killDummy` hands to `updateDeathFeedback`. */
export const DEATH_TOTAL_SECONDS = DEATH_FLIGHT_SECONDS + DEATH_FADE_SECONDS;

/**
 * How hard the body is thrown, m/s per unit of the mob's own top speed.
 *
 * Scaled by `moveSpeed` rather than a constant so a fast `canopy-stalker` and a slow
 * `decay-husk` do not fly identically. `moveSpeed` is the number the player already
 * reads as "how quick is this thing", so reusing it means the throw matches the mob
 * without a second table to keep in sync.
 */
export const DEATH_LAUNCH_SCALE = 0.55;

/** Vertical pop at launch, m/s. Deliberately modest: this is a fall, not a jump. */
export const DEATH_LAUNCH_UP = 1.9;

/**
 * Cap on the planar launch speed, m/s.
 *
 * A mob that was being shoved by a crowd impulse at the instant it died would
 * otherwise inherit that as its launch velocity, and the corpse would leave the
 * arena. Six is faster than anything that walks here.
 */
export const DEATH_LAUNCH_MAX = 6;

/** Gravity for the corpse, m/s�. Kept below Earth's 9.81 so the arc reads as weightless debris. */
export const DEATH_FLIGHT_GRAVITY = 7.4;

/** Bounce on landing. Low: a body that lands and pings reads as a rubber toy. */
export const DEATH_FLIGHT_RESTITUTION = 0.18;

/** Ground friction applied to the planar velocity on every contact frame. */
export const DEATH_FLIGHT_FRICTION = 0.72;

/** Below this planar speed the corpse is treated as settled and the integrator stops. */
export const DEATH_FLIGHT_REST_SPEED = 0.25;

/** Below this vertical speed the body is treated as grounded, so gravity stops accumulating. */
export const DEATH_FLIGHT_REST_VERTICAL = 0.4;

/**
 * Ceiling on the topple rate, rad/s.
 *
 * A body that went over at this rate is face-down in about a fifth of a second, so
 * this is the cap that keeps a long flight from turning into a slow-motion dive.
 */
export const DEATH_FLIGHT_SPIN_MAX = 7.5;

/**
 * How hard the pitch is pulled toward the prone angle, per second.
 *
 * A PROPORTIONAL controller, not a constant angular velocity, and that is the whole
 * design. The body starts at zero pitch and has to arrive at a right angle, so a
 * constant rate has to be guessed and then either overshoots � a corpse spinning
 * past flat and wiggling back, which looks like a bug � or arrives so slowly that
 * the mob appears to kneel. Driving the rate off the remaining error gets both ends
 * for free: hard off the mark, easing in as it goes over, and it cannot overshoot
 * because the error itself goes to zero.
 *
 * Six is roughly a 0.17 s time constant, so a body is flat about half a second after
 * it dies: fast enough to read as a collapse, slow enough that the arc is visible.
 */
export const DEATH_FLIGHT_PITCH_STIFFNESS = 6;

/**
 * How hard the roll is pulled back to level, per second. Stiffer than the pitch, so
 * the side axis settles out of the way and the body comes to rest face down rather
 * than lying on its side with its shoulder in the dirt.
 */
export const DEATH_FLIGHT_ROLL_STIFFNESS = 10;
