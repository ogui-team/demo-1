/**
 * Priority ladder for `InteractionManager`'s candidates.
 *
 * There is deliberately no RAYCAST rung. `RaycastInteraction` still runs every
 * frame — the physgun reads it, and it tie-breaks between things already inside
 * the proximity radius — but a priority is a claim that the winner of this
 * contest is what the player is interacting with. The crosshair cannot make that
 * claim: `PickupSystem` reads the proximity target and nothing else, so a rung
 * above it would let the outline name an object the key press never touches.
 * Keeping the constant would have left a number no call site can assign.
 */
export const INTERACTION_PRIORITY = {
  PHYSGUN_HELD: 100,
  PHYSGUN_HOVER: 50,
  PROXIMITY: 10,
} as const;