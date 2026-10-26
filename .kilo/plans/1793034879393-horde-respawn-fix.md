# Fix Plan — Horde Death Does Not Respawn

**Goal:** When the player dies in Horde mode, they should respawn (as `HordeGameMode.onPlayerDeath` intends) with a choice to respawn from wave 1 or return to main menu. Currently the player stays at their death spot at 0 health, getting attacked, with no respawn path.

**Agent:** client-gameplay

**Evidence from playtest (Session D):**
- `D1.5 Death / respawn` — "nope it says respawning but we just stay at our spot of death getting attacked with 0 health and no 'respawn from wave 1 or main menu' choice anymore."
- `D1.1 Spawn` — spawns with pistol, frontiersword, fireball tome (not the documented horde loadout of debug_fireball, shotgun, pistol).

**Code to inspect:**
- `client/src/2-systems/gameplay/game/HordeGameMode.ts` — `onPlayerDeath` calls `ctx.spawnPlayer(playerId)`; verify `spawnPlayer` actually constructs a player entity and gives it health > 0.
- `client/src/2-systems/gameplay/systems/spawning/HordeSystem.ts` — wave loop, `active` state, enemy spawn on death.
- `client/src/2-systems/gameplay/game/GameModeSystem.ts` — `GameModeContext.spawnPlayer` implementation; what it does with health/loadout.
- `client/src/4-runtime/runtime/GameLaunchCoordinator.ts` — horde launch path, loadout grant.

**Steps:**
1. Reproduce: Start horde, press Z to begin wave 1, let enemies kill you. Observe: player stays at 0 health, no respawn UI.
2. Trace `HordeGameMode.onPlayerDeath` → `ctx.spawnPlayer(playerId)`. Confirm `spawnPlayer` is implemented and actually spawns a living entity.
3. Confirm the horde loadout is applied on respawn (currently wrong loadout on initial spawn).
4. Add a respawn choice UI (wave 1 vs main menu) if `spawnPlayer` doesn't already offer one.
5. Fix: dead player should not continue taking damage at 0 health.

**Verification:**
- Start horde, die, confirm respawn choice appears, choosing respawn returns player alive with horde loadout.
- `npm run type-check`
- `npm run validate:architecture`
- Re-run Session D1.5 from the playtest plan: Worked? = Y

**Playtest reference:** `.kilo/plans/1793034879393-aurelia-hub-playtest.md` (Session D, D1.1–D1.7)