# Systems Overview - TypeScript Videogame Engine

## Project Structure

The project is organized into several key subsystems:

### 1. Foundation (0-foundation)
- Core engine systems and bootstrapping
- Kernel systems (EventBus, Entity, EntityManager)
- Input handling and context management
- State management and hydration

### 2. Kernel (1-kernel)
- Event system (gameBus, EventBus)
- Entity-component system
- Engine global and diagnostics
- Input context and routing
- Debug and diagnostics systems

### 3. Systems (2-systems)
- **Gameplay modes** - DriftBomb, FFA, Survival, etc.
- **Camera system** - CameraStateAdapter, camera management
- **Rendering** - Graphics pipeline, materials, lights
- **Network** - Replication, authority, synchronization

### 4. Gameplay (3-gameplay)
- Game mode systems and mode managers
- Player systems (spawning, modeling, state)
- Weapon and combat systems
- Level and session management

### 5. Runtime (4-runtime)
- Client-side runtime systems
- Bootstrap and initialization
- Plugin system and extensibility

### 6. Packages (packages/shared-contracts)
- Shared type definitions and contracts
- Archetype definitions
- SDK contracts and interfaces

### 7. Server (server)
- Server-side logic and authority
- Database integration (Prisma)
- Network validation

### 8. Test (test)
- Unit and integration tests
- SDK tests and verification

## Key Systems and Their Interactions

### GameModeSystem
The GameModeSystem manages different game modes (FFA, DriftBomb, etc.):

```typescript
// Usage example
const modes = new GameModeSystem();
modes.setContext({ /* context implementation */ );
modes.registerMode(new DriftBombMode());
modes.activate('drift_bomb');
```

**Key Interfaces:**
- `GameModeContext` - Provides engine operations to modes
- `GameMode` - Interface for individual modes (onStart, onUpdate, onPlayerJoin, etc.)
- `SpawnLoadout` - Player spawn equipment configuration

**Common Issues:**
- Module resolution for `@engine/1-kernel/core/public-api`
- Missing `Engine` global variable
- Context not set before activation

### DriftBombMode
The DriftBombMode is a competitive bomb defusal mode with these phases:

**Match Lifecycle:**
1. **Buy Phase (20s)**: Players purchase weapons/utility
2. **Action Phase (120s)**: Attackers plant bomb, defenders intercept
3. **Planting**: Bomb transitions to planted state
4. **Drifting (30s)**: Bomb moves along predetermined route
5. **Defusing (40s max)**: Defender tethered to bomb attempts defusal
6. **Round End**: Winners determined
7. **Match End**: Best-of series complete

**Team Assignment:**
- Players split into ATTACKERS (bomb planters) and DEFENDERS (interceptors)
- Split is roughly 50/50 based on player count
- Late joiners assigned to smaller team

**Key Classes:**
- `DriftBombMode` - Main mode class extending BaseGameMode
- `DriftBombRoundManager` - Orchestrates match lifecycle
- `PlayerTeamAssignment` - Tracks player team assignments

**Common Issues:**
- Team selection may require player class choice first
- Camera not working may prevent proper team assignment UI
- Movement not working may be related to player spawn logic

### ModeManager
The ModeManager handles switching between editor and play modes:

**Key Features:**
- Mode switching (editor ↔ play)
- Camera authority management
- Scene state save/restore
- Menu preview support

**Key Methods:**
- `setMode()` - Switch modes (forbidden directly, use EngineController)
- `syncFromController()` - Sync with EngineController
- `applyMode()` - Internal mode application
- `setMenuPreviewActive()` - Toggle menu preview

**Camera Authority:**
- `'editor'` - Editor camera mode
- `'game'` - Game camera mode
- Can be set via `setCameraAuthority()`

**Common Issues:**
- Camera not switching between modes
- Scene state not properly saved/restored
- Menu preview not functioning correctly

### Camera System
The camera system manages viewports and camera authority:

**Key Files:**
- `CameraStateAdapter.ts` - Camera state management
- `getCamera()` - Get current camera instance
- `setCameraAuthority()` - Set camera authority

**Determinism:**
- Frame-indexed timers for replay safety
- Consistent camera behavior across runs

**Common Issues:**
- Camera not following player
- Camera clipping through geometry
- Camera jitter or instability

### Movement System
The movement system handles player locomotion:

**Key Components:**
- Player motion profiles (speed, detection ranges)
- Transform state management
- Velocity and rotation handling

**Common Issues:**
- Players not moving
- Movement feeling "floaty" or unresponsive
- Collision detection problems

## Debugging Common Issues

### 1. Camera Not Working in Gameplay Modes

**Potential Causes:**
- Camera authority not set correctly
- ModeManager not syncing camera state
- GameModeContext missing camera operations

**Fixes:**
```typescript
// Ensure ModeManager is initialized
modeManager.setSystemContext(systemContext);

// Switch to play mode with correct camera authority
await modeManager.syncFromController('play', { 
  cameraAuthority: 'game' 
});

// Check camera is properly set
const camera = getCamera();
if (!camera) {
  console.error('No camera found!');
}
```

### 2. Movement Not Working in Gameplay Modes

**Potential Causes:**
- Player not spawned correctly
- Motion profile not configured
- Movement input not routed

**Fixes:**
```typescript
// Ensure player is spawned with correct loadout
ctx.spawnPlayer(playerId);

// Check spawn loadout includes movement-related items
const loadout = modeSystem.getSpawnLoadout(playerId);
if (!loadout.weapons.includes('pistol')) {
  console.warn('Player missing default weapon');
}
```

### 3. DriftBombMode Team Selection

**Potential Causes:**
- Player class not chosen before team selection
- Team assignment logic missing or broken
- Round manager not initialized properly

**Fixes:**
```typescript
// In DriftBombMode.onInit(), check player count
if (playerIds.length <= 1) {
  // Wait for local team selection before spawning
  this.awaitingLocalSetup = true;
  return;
}

// Team assignment happens automatically
for (const player of players) {
  const team = this.roundManager.getTeam(player.id);
  if (team) {
    this.playerAssignments.set(player.id, { playerId: player.id, team, spawned: false });
  }
}
```

### 4. Module Resolution Issues

**Error:** `Cannot find module '@engine/1-kernel/core/public-api'`

**Fixes:**
- Ensure proper TypeScript path mappings in tsconfig.json
- Verify module aliases are configured correctly
- Check that engine packages are built/published locally
- Use `npm run build` or `npm run pack` to prepare engine modules

### 5. Missing 'Engine' Global

**Error:** `Cannot find name 'Engine'`

**Fixes:**
- Ensure Engine is properly exported from kernel
- Check that engine bootstrap initializes the global
- Verify import paths are correct
- Run `npm run dev` to start the development server

## Recommended Next Steps

1. **Read the ENGINE_OVERVIEW.md** for high-level project architecture
2. **Check the SDK_DOCTOR_REPORT.json** for any detected issues
3. **Run typecheck** to identify remaining errors
4. **Review the driftbomb debug URL** for configuration options
5. **Examine the ModeManager** to ensure camera/movement setup is correct
6. **Verify team selection flow** in DriftBombMode requires class choice first

## Files to Review

- `client/src/2-systems/gameplay/modes/DriftBombMode.ts` - Drift bomb mode implementation
- `client/src/2-systems/gameplay/modes/ModeManager.ts` - Mode management
- `client/src/2-systems/gameplay/game/GameModeSystem.ts` - Game mode system
- `client/src/2-systems/camera/CameraStateAdapter.ts` - Camera system
- `client/src/2-systems/gameplay/game/ActorContract.ts` - Actor definitions
- `scripts/debug-driftbomb.mjs` - Drift bomb debug configuration