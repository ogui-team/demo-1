# DriftBomb Mode Debugging Guide

**Document Status:** v0.3.1 — reconciled with the current code. Class selection before team assignment is implemented; camera authority works; map loads before spawn.

## Mode Overview

DriftBomb is a Counter-Strike-inspired bomb defusal mode. Key files:

- `client/src/2-systems/gameplay/modes/DriftBombMode.ts` — Mode implementation (extends `BaseGameMode` from `@engine/2-systems/gameplay/game/GameModeSystem`)
- `client/src/2-systems/gameplay/modes/DriftBombRoundManager.ts` — Round lifecycle orchestration
- `client/src/4-runtime/gameplay/modes/DriftBombLocalController.ts` — Local player controller flow
- `client/src/4-runtime/runtime/bootstrap/gameModeContextSetup.ts` — GameModeContext wiring
- `scripts/debug-driftbomb.mjs` — Debug launch script (`npm run debug:driftbomb`)

## Match Lifecycle

Phases (`DriftBombRoundManager`, frame-indexed timers for replay safety):

1. **idle** — no match active
2. **buy_phase (20s)** — players purchase weapons/utility
3. **action_phase (120s)** — attackers plant, defenders intercept
4. **planting** — bomb transitions to planted state
5. **drifting (30s)** — bomb moves along predetermined route
6. **defusing (40s max)** — defender tethered to bomb attempts defusal
7. **round_end** — winners determined (`WinReason`: `bomb_detonated`, `defenders_defused`, `attackers_defused_bomb`, `defenders_eliminated_all`, `time_expired`, `round_reset`)

Match end: best-of series complete. Match score tracked as `{ attackers, defenders }`.

## Team Assignment & Class Selection (Implemented)

`DriftBombMode.onInit()` flow:

1. Broadcasts `match_start`, then **loads the map first** (`load_driftbomb_map`, async) to prevent spawning in the void.
2. On map load: collects players, clears `playerClassChoices`/`playerAssignments`.
3. **Single player (offline/solo):** sets `awaitingClassSelection = true` and `awaitingLocalSetup = true` — waits for the local class choice before team assignment.
4. **Multiple players:** `roundManager.initializeMatch(playerIds)` (50/50 split by join order: `playerIds.slice(0, mid)` attackers, rest defenders), then `broadcastClassSelectionUI()` for all players.
5. `onClassChoice(ctx, playerId, chosenClass)` records the choice (`DriftBombClass = 'attacker' | 'defender' | 'sniper' | 'support' | 'assault'`); once all players chose, `finalizeTeamAssignmentBasedOnClasses()` runs.
6. **Late joiners** (after class selection): assigned to the smaller team (`attackerCount <= defenderCount ? 'attacker' : 'defender'`), registered, and spawned immediately via `ctx.spawnPlayer(playerId)`.

```typescript
// Solo flow gate (DriftBombMode.onInit, after map load):
if (playerIds.length <= 1) {
  this.awaitingClassSelection = true;
  this.awaitingLocalSetup = true;
  this.roundStartTime = Engine.time.now(); // determinism shim (EngineGlobals)
  return; // wait for class choice
}
```

`Engine.time.now()` resolves through the mount/unmount determinism proxy (`@engine/0-foundation/foundation/EngineGlobals`) — it is a time shim, not a system-access global.

## Camera Authority in Gameplay (Functional)

Camera switching works out of the box — no manual fix needed:

- `EngineController.setRuntimeMode('play')` applies `setCameraAuthority('game')` synchronously, then calls `modeManager.syncFromController('play', { cameraAuthority: 'game' })`.
- ModeManager applies the authority and the `'game'` input context; enter-play listeners run afterwards.
- See `CAMERA_MOVEMENT_DEBUGGING.md` for the full authority model (incl. `'snapshot'` stack and `canWriteCamera` guards).

## Round Not Progressing

Checklist:

1. `roundManager.update(dt)` is driven from the mode tick (`onTick`); `awaitingLocalSetup`/`awaitingClassSelection` must be `false` (class choices complete).
2. `initializeMatch(playerIds)` was called with actual player IDs.
3. Phase timers are frame-indexed — verify `Engine.time.now()` determinism proxy is mounted (`mountEngineGlobalProxy()` during bootstrap).
4. Debug state: `roundManager.getState().phase` — expect progression `idle → buy_phase → action_phase → ...`.

## Debug DriftBomb Configuration

```
http://localhost:3000/?autostart=driftbomb_debug&driftBombDebug=1&driftBombAutoTeam=attacker&physicsBackend=rapier&seed=driftbomb-debug-seed-001
```

**Parameters:**
- `driftBombDebug=1` — Enable debug logging
- `driftBombAutoTeam=attacker` / `defender` — Auto-assign team
- `physicsBackend=rapier` / `cannon` — Physics engine
- `seed=...` — Random seed for deterministic runs
- `autostart=driftbomb_debug` — Auto-start driftbomb mode

**Debug Hotkeys:**
- F6 - Restart round
- F7 - Route debug
- F8 - Physics toggle
- F9 - Teleport to bomb
- F10 - Dump snapshot (camera + player state)

## Quick Diagnosis Checklist

1. Open the driftbomb debug URL (above)
2. Check the browser console for runtime errors
3. Verify mode switched to 'play' (ModeManager `getMode()`, EngineController runtime mode)
4. Verify camera authority is `'game'` (`getCameraAuthority()`)
5. Verify players spawned (`ctx.getPlayers()`, spawn events)
6. Check team assignment (`playerAssignments`, attacker/defender split)
7. Confirm round phase progression (`roundManager.getState().phase`)
8. Test movement (WASD)
9. If stuck in idle: check `awaitingClassSelection` / `awaitingLocalSetup` — a class choice is pending
10. F10 dump snapshot for camera + player positions

## Related Documentation

- `DRIFTBOMB_CLASS_SELECTION.md` — Class selection design
- `DRIFTBOMB_VOID_SPAWN_ISSUE.md` — Map-before-spawn pattern (implemented)
- `CAMERA_MOVEMENT_DEBUGGING.md` — Camera authority model
- `SYSTEMS_OVERVIEW.md` — SystemContract architecture and project structure
