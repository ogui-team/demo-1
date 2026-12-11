// Shared world-object (physgun / replicated prop) range and speed contracts.
//
// ONE definition, read by both sides. The server's `WorldObjectStore` used to
// own private copies (grab 8 m, hold 12 m, max hold speed 25 m/s) while the
// client physgun kept its own numbers (34 m raycast reach, 22 m hold) — so a
// grab could succeed locally and be refused silently by the server, and a
// held object could be pulled past the server's hold radius into an invisible
// wall. Both sides now read these, and the client derives its camera-relative
// numbers from them below.

/** How close a player must stand to a world object to take the holder lock, in meters. */
export const WORLD_OBJECT_GRAB_RANGE_METERS = 8;

/** How far a held world object may sit from its holder, in meters. */
export const WORLD_OBJECT_HOLD_RANGE_METERS = 12;

/** Upper bound on how fast a held object may travel, meters per second. */
export const WORLD_OBJECT_MAX_HOLD_SPEED_METERS_PER_SEC = 25;

/**
 * Client physgun raycast reach, in meters.
 *
 * Derived, not tuned: the server measures grab range from the PLAYER entity,
 * the client raycasts from the CAMERA, and the third-person boom sits roughly
 * 4–6 m behind the player. Grab range plus a boom allowance keeps every
 * locally-grabbable hit inside the server's claim radius along the aim axis,
 * instead of the old free-floating 34 m that mostly produced silent refusals.
 */
export const WORLD_OBJECT_CLIENT_GRAB_REACH_METERS = WORLD_OBJECT_GRAB_RANGE_METERS + 6;
