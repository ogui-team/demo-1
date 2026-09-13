# DriftBomb Mode: "Spawned in the Void" - Map Not Loading

**Document Status:** v0.3.1 — RESOLVED. `DriftBombMode.onInit()` now loads the map before any player spawn. This document keeps the analysis and the implemented fix pattern.

## Original Report
> "so when i start with the link, i get spawned in the void, with a blue sky and dark blue empty space, so the map doesnt load with the debug link"

Players spawned in an empty void instead of the actual game map when starting driftbomb debug mode.

## Root Cause

The mode started game logic (player spawn) before the map/level finished loading.

## Implemented Fix (v0.3.1)

`DriftBombMode.onInit()` broadcasts `load_driftbomb_map` with an async `onLoadComplete` callback; match initialization (class selection, team assignment, spawn) only starts after the map has loaded:

```typescript
protected onInit(ctx: GameModeContext): void {
  this.contextRef = ctx;
  ctx.broadcastEvent('match_start', { mode: this.name });

  // CRITICAL: Load the map BEFORE match start to prevent spawning in the void
  ctx.broadcastEvent('load_driftbomb_map', {
    mapName: 'drift_bomb',
    async: true,
    onLoadComplete: () => {
      // ... class selection / team assignment / spawn only after load
    },
  });
}
```

The pattern to retain when writing new modes:

1. **Load level** (`load_driftbomb_map` / level events)
2. **Team assignment** (after class selection)
3. **Spawn players** (`ctx.spawnPlayer(playerId)`)
4. **Camera authority** — handled automatically by EngineController/ModeManager on entering play mode (`'game'`)

## Verification

- Open the driftbomb debug URL: `http://localhost:3000/?autostart=driftbomb_debug&driftBombDebug=1`
- Press **F10** to dump the snapshot: `player.position.y` should be > 0.5 (ground level)
- Console shows `[DriftBombMode] Map loaded, proceeding with player spawn.`

## Remaining Guidance (for new maps/modes)

- Use level-appropriate spawn points, never bare origin `{x:0, y:1, z:0}` unless ground exists there
- Editor-authored attacker/defender spawn markers exist as prefabs (`client/src/assets/prefabs/drift_bomb_attacker_spawn_point.json`, `drift_bomb_defender_spawn_point.json`)
- PlayerModelSystem must be initialized before spawn so player visuals exist
- Verify async completion actually fires (no dropped `onLoadComplete`)

## Related Documentation

- `DRIFTBOMB_MODE_DEBUGGING.md` — General DriftBomb debugging
- `DRIFTBOMB_CLASS_SELECTION.md` — Class selection flow
- `CAMERA_MOVEMENT_DEBUGGING.md` — Camera authority model
