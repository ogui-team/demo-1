# DriftBomb Mode Debugging Guide

## Common Issues and Fixes

### 1. Team Selection Requires Class Choice First

**Problem:** The driftbomb mode may require players to choose their class before selecting their team (attacker/defender).

**Evidence from Code:**
Looking at `DriftBombMode.ts`, the team assignment happens in `onInit()`:
```typescript
// Assign teams and create assignment map
for (const player of players) {
  const team = this.roundManager.getTeam(player.id);
  if (team) {
    this.playerAssignments.set(player.id, {
      playerId: player.id,
      team,
      spawned: false,
    });
  }
}
```

The `roundManager.getTeam(player.id)` splits players 50/50 based on arrival order:
```typescript
// In DriftBombRoundManager.initializeMatch():
const mid = Math.ceil(playerIds.length / 2);
const attackerIds = playerIds.slice(0, mid);
const defenderIds = playerIds.slice(mid);
```

**Solution:** Add a class selection phase before team assignment.

**Implementation Steps:**

1. **Add Class Selection UI** - Before team assignment, show class selection
2. **Store Class Choice** - Remember player's class selection
3. **Apply Class to Team** - Use class choice in team assignment logic
4. **Pass Class to RoundManager** - Include class info when initializing match

**Example Code Modification:**

```typescript
// In DriftBombMode - add class selection state
private playerClassChoices = new Map<string, string>(); // playerId -> className

onPlayerJoin(ctx: GameModeContext, playerId: string): void {
  // Show class selection UI for new players
  if (this.awaitingLocalSetup) {
    this.showClassSelectionUI(playerId);
    return;
  }
  // ... existing team assignment logic
}

// Add class selection handler
chooseClass(playerId: string, className: string): void {
  this.playerClassChoices.set(playerId, className);
  
  // If all players have chosen classes, proceed with team assignment
  const allChosen = Array.from(this.playerAssignments.keys()).every(
    pid => this.playerClassChoices.has(pid)
  );
  
  if (allChosen && this.awaitingLocalSetup) {
    this.finalizeTeamAssignment();
  }
}
```

### 2. Camera Not Working in Gameplay Modes

**Problem:** Camera doesn't follow player or behaves incorrectly during gameplay.

**Potential Causes:**

1. **Camera Authority Not Set**
   - ModeManager must set camera authority when switching modes
   - Check `syncFromController('play', { cameraAuthority: 'game' })`

2. **Camera Not Initialized in Mode**
   - Game modes should request camera setup in `onStart()`
   - Ensure camera is created and attached to player

3. **ModeManager Not Properly Initialized**
   - ModeManager needs system context
   - `modeManager.setSystemContext(systemContext)` must be called

**Fixes:**

```typescript
// In EngineController or initialization
await modeManager.setSystemContext(systemContext);

// Switch to play mode with camera
await modeManager.syncFromController('play', { 
  cameraAuthority: 'game' 
});

// Verify camera is set
const camera = getCamera();
if (camera) {
  console.log('Camera ready:', camera.position);
} else {
  console.error('No camera available!');
}
```

**Checklist:**
- [ ] ModeManager initialized with system context
- [ ] Mode switched to 'play' with camera authority
- [ ] Camera entity created and attached to player
- [ ] Camera component has correct target/look-at setup
- [ ] No conflicting camera systems active

### 3. Movement Not Working in Gameplay Modes

**Problem:** Players can't move or movement feels broken.

**Potential Causes:**

1. **Player Not Spawned**
   - Ensure `ctx.spawnPlayer(playerId)` is called
   - Check spawn loadout includes movement-related items

2. **Motion Profile Not Configured**
   - Player motion profile needs speed, detection ranges, etc.
   - Check `ActorMotionProfile` configuration

3. **Input Not Routed**
   - Input context must be set up for gameplay mode
   - Input router must forward movement commands

4. **Movement System Not Active**
   - Check if movement system is registered and enabled
   - Verify motion profile is applied to player

**Fixes:**

```typescript
// Ensure player spawned with correct loadout
ctx.spawnPlayer(playerId);

// Check spawn loadout
const loadout = modeSystem.getSpawnLoadout(playerId);
console.log('Player loadout:', loadout);

// Verify motion profile has valid settings
if (loadout.moveSpeed <= 0) {
  console.warn('Invalid moveSpeed in spawn loadout');
}

// Enable movement input
inputRouter.enableMovement(playerId);

// Check player has required components
const playerEntity = ctx.getPlayers().find(p => p.id === playerId);
if (!playerEntity?.hasComponent('MovementComponent')) {
  console.error('Player missing MovementComponent');
}
```

**Checklist:**
- [ ] Player spawned via `ctx.spawnPlayer()`
- [ ] Spawn loadout includes movement-related items
- [ ] Motion profile has valid speed settings
- [ ] Input router enabled for movement
- [ ] Player has MovementComponent or equivalent
- [ ] No conflicting movement systems

### 4. Round Not Starting Properly

**Problem:** DriftBomb round doesn't transition from buy phase to action phase.

**Potential Causes:**

1. **Phase Timer Not Advancing**
   - `DriftBombRoundManager.update()` must be called each frame
   - Check that `onTick()` is being called with delta time

2. **Awaiting Local Setup**
   - If `awaitingLocalSetup` is true, round stays in idle
   - Ensure all players have joined and chosen classes

3. **Team Assignment Missing**
   - Round manager needs player IDs to assign teams
   - `initializeMatch(playerIds)` must be called with actual players

**Fixes:**

```typescript
// In DriftBombMode.onTick()
onTick(ctx: GameModeContext, dt: number): void {
  if (this.awaitingLocalSetup) {
    this.broadcastRoundState(ctx);
    return;
  }

  // Update round manager each frame
  this.roundManager.update(dt);

  // ... rest of tick logic
}

// Ensure update is called from game loop
engine.onEngineUpdate((dt) => {
  modeSystem.update(dt);
  modeManager.update(dt);
});
```

**Checklist:**
- [ ] `onTick(dt)` called each frame with correct delta time
- [ ] `roundManager.update(dt)` advancing timers
- [ ] All players have joined (`playerIds.length > 1`)
- [ ] Team assignments complete (`awaitingLocalSetup = false`)
- [ ] Phase timer reaching threshold to transition phases

### 5. Debug DriftBomb Configuration

**Use the debug URL** with various query parameters:

```
http://localhost:3000/?autostart=driftbomb_debug&driftBombDebug=1&driftBombAutoTeam=attacker&physicsBackend=rapier&seed=driftbomb-debug-seed-001
```

**Available Parameters:**
- `driftBombDebug=1` - Enable debug logging
- `driftBombAutoTeam=attacker` / `defender` - Auto-assign team
- `physicsBackend=rapier` / `cannon` - Physics engine
- `seed=...` - Random seed for deterministic runs
- `autostart=driftbomb_debug` - Auto-start driftbomb mode

**Debug Hotkeys (F6-F10):**
- F6 - Restart round
- F7 - Route debug
- F8 - Physics toggle
- F9 - Teleport to bomb
- F10 - Dump snapshot

## Quick Diagnosis Checklist

Run these checks to identify the root cause:

1. **Open browser** to driftbomb debug URL
2. **Check console** for errors (TS errors, runtime errors)
3. **Verify mode switched** to 'play' in ModeManager
4. **Check camera** is set with correct authority
5. **Verify player spawned** with `ctx.spawnPlayer()`
6. **Check team assignment** - are players assigned to attacker/defender?
7. **Confirm round phase** - is it progressing from buy_phase to action_phase?
8. **Test movement** - can player move with WASD/arrow keys?
9. **Look for** `awaitingLocalSetup` - if true, wait for class selection
10. **Check** `roundManager.getState().phase` - what phase is current?

## Next Steps

1. Add class selection UI before team assignment in DriftBombMode
2. Ensure ModeManager sets camera authority when switching to play mode
3. Verify player spawn logic includes movement configuration
4. Test with debug URL and hotkeys to isolate issues
5. Review tsc-editor-errors.txt for TypeScript compilation errors
6. Run `npm run build` to check for module resolution issues