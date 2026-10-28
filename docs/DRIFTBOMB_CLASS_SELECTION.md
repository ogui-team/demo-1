# DriftBomb Mode: Class Selection Before Team Choice

**Document Status:** v0.3.2 — the proposed class-selection flow is IMPLEMENTED in `DriftBombMode.ts` (this document originally proposed it; the code now follows this design).

## Design Summary

Based on `client/src/2-systems/gameplay/modes/DriftBombMode.ts` and `DriftBombRoundManager.ts`:

### Team Assignment Logic

**In `DriftBombRoundManager.initializeMatch()`** (50/50 split by join order):
```typescript
const mid = Math.ceil(playerIds.length / 2);
const attackerIds = playerIds.slice(0, mid);
const defenderIds = playerIds.slice(mid);
```

**In `DriftBombMode`:** assignments are tracked in `playerAssignments` (`PlayerTeamAssignment`: playerId, team `'attacker' | 'defender'`, spawned flag). Team finalization is deferred until all players have chosen a class.

### Why Class Selection First

1. **Class Determines Role** — classes carry different equipment/abilities (attacker/defender/sniper/support/assault)
2. **Player Preference** — players choose their preferred role
3. **Balanced Teams** — late joiners are assigned to the smaller team
4. **UI/UX** — class selection provides player onboarding

### Implemented Flow (v0.3.1)

`DriftBombMode` state:

```typescript
export type DriftBombClass = 'attacker' | 'defender' | 'sniper' | 'support' | 'assault';

private playerClassChoices = new Map<string, DriftBombClass>(); // playerId -> class
private awaitingClassSelection = false;
private awaitingLocalSetup = false;
```

`onInit(ctx)`:
1. Broadcasts `match_start`, then `load_driftbomb_map` (async) — map must load BEFORE spawn (void-spawn fix).
2. On map load, clears choices/assignments.
3. **Solo (≤ 1 player):** `awaitingClassSelection = true; awaitingLocalSetup = true` — round stays `idle` until the class choice arrives.
4. **Multi-player:** `roundManager.initializeMatch(playerIds)` then `broadcastClassSelectionUI()` for all players.

`onClassChoice(ctx, playerId, chosenClass)`:
- Records the choice; once every player has chosen, calls `finalizeTeamAssignmentBasedOnClasses()` which assigns teams based on the collected class choices, then proceeds to spawn.

`onPlayerJoin(ctx, playerId)`:
- During class selection: shows the class selection UI to the new player (`class_selection_available` event with `classOptions` and `currentChoices`).
- After selection (late join): assigns to the smaller team and spawns immediately.

### Events

- `class_selection_available` — payload: `{ playerId, mode, classOptions, currentChoices }`
- `load_driftbomb_map` — payload: `{ mapName: 'drift_bomb', async: true, onLoadComplete }`

### Interactions with Camera and Spawn

- Camera authority is handled by EngineController/ModeManager automatically when entering play mode (`'game'` authority) — no mode-level camera setup required.
- Players spawn only after map load AND team assignment (`ctx.spawnPlayer(playerId)`).

## Related Documentation

- `DRIFTBOMB_MODE_DEBUGGING.md` — Full mode debugging guide
- `DRIFTBOMB_VOID_SPAWN_ISSUE.md` — Map-before-spawn pattern
- `SYSTEMS_OVERVIEW.md` — Project structure and architecture
