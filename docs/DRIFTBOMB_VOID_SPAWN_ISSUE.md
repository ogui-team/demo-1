# DriftBomb Mode: "Spawned in the Void" - Map Not Loading

## User Report
> "so when i start with the link, i get spawned in the void, with a blue sky and dark blue empty space, so the map doesnt load with the debug link"

This is a **map/level loading issue** that occurs when starting the driftbomb debug mode. The player spawns in an empty void instead of the actual game map.

## Root Cause Analysis

When a player spawns "in the void," it typically means one of the following:

1. **Level/map not loaded** - The game map/level hasn't been loaded before player spawn
2. **Spawn position invalid** - Player is spawned at coordinates with no geometry (usually origin or y=0)
3. **Scene not initialized** - The scene/graph hasn't been set up properly
4. **Level loading async** - Player spawns before asynchronous level loading completes

## Common Causes and Fixes

### Cause 1: Level Not Loaded Before Player Spawn

**Problem:** The DriftBombMode starts game logic before the map/level is loaded.

**Fix:** Ensure level/map loads before any player spawn logic.

```typescript
// In DriftBombMode.onInit() - load map first
protected onInit(ctx: GameModeContext): void {
  this.contextRef = ctx;
  
  // CRITICAL: Load the map BEFORE match start
  ctx.broadcastEvent('load_driftbomb_map', {
    mapName: 'driftbomb_default_map', // Your actual map name
    async: true,
    onLoadComplete: () => {
      debugDriftBombMode('[DriftBombMode] Map loaded, proceeding with player spawn.');
      // Now proceed with match initialization
      this.startMatch(ctx);
    }
  });
  
  // Don't proceed with onStart until map is loaded
  // OR use a flag to wait for map load event
}
```

**Listen for the map load event** in your game loop or level system:

```typescript
// Somewhere in your initialization
gameBus.on('map_loaded', () => {
  debugDriftBombMode('[DriftBombMode] Received map_loaded event');
  // Now safe to spawn players
});
```

### Cause 2: Invalid Spawn Position

**Problem:** Player is spawned at position {x: 0, y: 1, z: 0} or similar, which has no geometry underneath, resulting in the player falling into the void.

**Check the spawn position** - look at where players are being spawned:

```typescript
// In DriftBombMode or PlayerSpawnSystem
private getSpawnPosition(playerId: string): { x: number; y: number; z: number } {
  // Check if there's a level-specific spawn point
  const levelSpawnPoints = this.levelSystem.getSpawnPoints('driftbomb');
  
  if (levelSpawnPoints && levelSpawnPoints.length > 0) {
    // Use a random or specific spawn point from the level
    const randomIndex = Math.floor(Math.random() * levelSpawnPoints.length);
    return levelSpawnPoints[randomIndex];
  }
  
  // Fallback - but make sure it's a valid position
  // NOT: { x: 0, y: 1, z: 0 } if that's in empty space
  // Instead, find a position with ground
  return this.findValidGroundPosition();
}
```

**Debug the spawn position** using F10 dump snapshot:
- Open driftbomb debug URL
- Press F10 to dump snapshot
- Check `player.position.y` - should be > 0.5 for ground level
- If y is 0 or very low, the spawn position is invalid

**Fix:** Use level-appropriate spawn points instead of default origin positions.

### Cause 3: PlayerModelSystem Not Initialized

**Problem:** The player model/entity hasn't been created yet, so the player appears invisible/in the void even though the position might be correct.

**Fix:** Ensure PlayerModelSystem is initialized before spawning players.

```typescript
// In mode initialization
init(ctx: SystemContext): void {
  // Initialize player model system first
  playerModelSystem.init(ctx);
  
  // Then spawn the player
  // The model system will create the visual representation
}
```

**Checklist:**
- [ ] PlayerModelSystem initialized before spawn
- [ ] Avatar group created and visible
- [ ] Player entity has mesh/visuals attached

### Cause 4: Scene Graph Not Set Up

**Problem:** The scene graph/level hierarchy hasn't been constructed, so there's no world geometry for the player to exist in.

**Fix:** Ensure level/scene is fully loaded before player spawn.

```typescript
// Check level loading state
if (!levelSystem.isLevelLoaded('driftbomb')) {
  debugDriftBombMode('[DriftBombMode] Level not loaded yet, waiting...');
  return; // Wait for level to load
}

// Only spawn players after level is confirmed loaded
ctx.spawnPlayer(playerId);
```

### Cause 5: Camera Positioned Before Player Exists

**Problem:** Camera is set to a position before the player entity exists, resulting in the camera looking at empty space.

**Fix:** Set camera position AFTER player is spawned.

```typescript
// Correct order:
// 1. Load level
// 2. Spawn player  
// 3. Set camera to follow player
// 4. Enable game mode

await modeManager.syncFromController('play', { cameraAuthority: 'game' });

// After player spawn
const playerEntity = getPlayerEntity(playerId);
const camera = getCamera();
if (camera && playerEntity) {
  camera.setTarget(playerEntity);
  camera.enableFollowMode();
}
```

## Debugging Steps

### Step 1: Check Player Position
1. Open driftbomb debug URL: `http://localhost:3000/?autostart=driftbomb_debug&driftBombDebug=1`
2. Press **F10** to dump snapshot
3. Look for player position in the output:
   - `player.position.y` should be > 0.5 (ground level)
   - If y is 0 or negative, spawn position is invalid

### Step 2: Check Map Load Events
1. Open browser console (F12)
2. Look for these events:
   - `map_loaded`
   - `load_driftbomb_map`
   - `level_ready`
3. If these aren't firing, the map isn't loading properly

### Step 3: Verify Level Assets
1. Check that level/map assets are included in the build
2. Verify the map name in `load_driftbomb_map` event matches your actual map
3. Ensure level files are not excluded from the build

### Step 4: Test with Different Scenarios
1. **Single player**: Does the void issue still occur?
2. **Multiple players**: Does it happen with 2+ players?
3. **Different debug parameters**: Try with/without `driftBombDebug=1`
4. **Different seeds**: Try with different seed values

## Recommended Fix Priority

### High Priority (Most Likely)
1. **Ensure map loads before player spawn** - Add `load_driftbomb_map` event before match initialization
2. **Use valid spawn positions** - Don't spawn at origin {0, 1, 0}; use level-specific spawn points
3. **Initialize PlayerModelSystem before spawn** - Ensure player visuals are created

### Medium Priority
4. **Set camera after player spawn** - Move camera setup to after player exists
5. **Check level loading state** - Verify level is fully loaded before spawning players

### Low Priority
6. **Verify scene graph construction** - Ensure all level geometry is loaded
7. **Check for async loading race conditions** - Ensure player spawn waits for level complete

## Quick Test Checklist

Before each playtest, verify:
- [ ] Level/map assets compile/include in build
- [ ] `load_driftbomb_map` event fires before player spawn
- [ ] Player spawn position has y > 0.5
- [ ] PlayerModelSystem initialized before spawn
- [ ] Camera set to follow player AFTER spawn
- [ ] F10 dump snapshot shows player at correct position
- [ ] No "undefined" or "null" in player position output

## Related Documentation

- `DRIFTBOMB_MODE_DEBUGGING.md` - General DriftBomb debugging
- `CAMERA_MOVEMENT_DEBUGGING.md` - Camera and movement setup
- `SYSTEMS_OVERVIEW.md` - Project structure overview

## Next Steps

1. **Implement map load before spawn** - Add the `load_driftbomb_map` event pattern
2. **Fix spawn positions** - Use level-appropriate spawn points instead of default origin
3. **Test with F10 dump** - Verify player position is valid before considering it fixed
4. **Run full playtest** - Confirm the "void" issue is resolved
5. **If still issues** - Check level loading sequence and async completion handling