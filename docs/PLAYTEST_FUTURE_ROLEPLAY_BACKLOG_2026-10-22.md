# Future Playtest Notes — Roleplay and Multiplayer

**Captured:** 2026-10-22  
**Status:** Ideas and open design questions from playtest discussion; not a
commitment that these features exist or have been implemented.

## Character creation and identity

- Build a character creator for the player's character: class, appearance/body,
  height, name, and other identity choices.
- Add a character menu where a player can see and select their saved
  characters.
- Decide whether a character's role/job is chosen in the creator or acquired
  later through play. Keep combat class (for example, Arcanist) distinct from
  social occupation unless design explicitly combines them.

## Roleplay occupations and the city

Potential occupations raised in the discussion:

- Craftsman, pilgrim, miner, poacher, apprentice, peasant, merchant, thief,
  hunter, bard, and guard.
- A peasant or similar generalist role could participate in several activities
  without specializing.

Design follow-ups:

- Decide which roles are selectable at character creation and which are
  learned, earned, or changed in the world.
- Give the occupations distinct, useful activities rather than making them
  labels only.
- Design city districts, services, and spawn locations so occupations have
  relevant places to go. Avoid making the initial spawn itself a permanent
  class lock.

## Voice and dialogue

- Add spoken dialogue / voice output.
- Decide whether to build a procedural/in-house solution or use recorded or
  generated third-party audio.
- Before choosing a source, review licensing, runtime cost, localization,
  accessibility, and whether voices need to be generated at runtime or can be
  authored ahead of time.

## Night visibility and multiplayer presentation

- Add a torch/flashlight item to every character's inventory. Equipping or
  activating it should visibly illuminate the surrounding world at night.
- Verify that other players can see one another's held weapons and toolbar
  items; the playtest raised uncertainty about current remote-player
  presentation.
- Treat the light as a real inventory/equipment feature with multiplayer
  replication, rendering-budget limits, and teardown—not as a debug-only
  light.

## Mounts and passenger transport

- The current mount system is reported as nonfunctional and needs a focused
  repair.
- Extend mounts with a wagon that can transport multiple players, not only its
  driver.
- Define passenger capacity, enter/exit behavior, ownership/authority,
  replication, collision, and what happens to passengers if the wagon or
  driver disconnects.

## Safe logout

- Add a deliberate “save and log out” flow with a 60-second countdown.
- The proposal is that the character becomes invisible and invulnerable at
  their current location after the countdown, then leaves the world safely.
- Define cancellation and interruption rules before implementation, including
  movement, damage, combat, and disconnects. Ensure the temporary safe state
  cannot be used as an escape or combat exploit.
- Confirm exactly when character state and inventory are saved and when the
  character is removed from the server.

## Server-side player diagnostics

- Provide an authorized server tool to inspect a player's recent gameplay
  state for debugging suspected cheating: movement, commands/intents, and
  relevant server decisions.
- Keep the server authoritative; the tool should display server-observed
  records, not trust client-reported summaries as proof.
- Define access control, retention, audit logging, and privacy boundaries.
  Prefer a bounded, searchable timeline over unrestricted arbitrary access to
  player data.

## Inventory and action bars

- Make the inventory, toolbar, and satchel bar work reliably as one coherent
  player-facing system.
- Verify item movement, assignment, activation, persistence, and multiplayer
  state rather than treating each UI panel as a separate feature.
- Define how tools such as the torch and role-specific equipment move between
  inventory, toolbar, and satchel.

## Suggested order for future work

1. Stabilize and test inventory, toolbar, and satchel behavior.
2. Diagnose and repair mount behavior; then design multi-passenger wagons.
3. Specify character identity, character selection, and the class-versus-role
   distinction.
4. Specify the logout state machine and server-side diagnostics/access model.
5. Add the torch and verify remote held-item presentation.
6. Prototype occupation activities/city layout and choose a voice strategy.

This ordering is a starting point for discussion, not a committed roadmap.
