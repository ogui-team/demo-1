# Camera and Movement Systems Debugging Guide

## Camera System Overview

### Key Files
- `client/src/2-systems/camera/CameraStateAdapter.ts` - Camera state management
- `client/src/2-systems/gameplay/game/GameModeSystem.ts` - Mode context provides camera ops
- `client/src/2-systems/systems/camera/` - Camera-related systems

### Camera Authority
The ModeManager controls camera authority with these values:
- `'editor'` - Editor camera mode
- `'game'` - Game camera mode

**Setting Camera Authority:**
```typescript
// In ModeManager.applyMode()
setCameraAuthority(options.cameraAuthority ?? 'editor');
```

**Switching Modes with Camera:**
```typescript
await modeManager.syncFromController('play', { 
  cameraAuthority: 'game' 
});
```

### Getting the Camera
```typescript
import { getCamera } from '@engine/2-systems/camera/Camera';

// Get current camera instance
const camera = getCamera();
if (camera) {
  // Access camera properties
  const position = camera.position; // { x, y, z }
  const rotation = camera.rotation; // { x, y, z }
}
```

### Common Camera Issues

#### 1. Camera Not Following Player
**Cause:** Camera not attached to player entity or wrong target set.

**Fix:**
```typescript
// Ensure player has camera attached
const playerEntity = getPlayerEntity(playerId);
if (playerEntity) {
  camera.setTarget(playerEntity);
  camera.enableFollowMode();
}
```

#### 2. Camera Clipping Through Geometry
**Cause:** Camera frustum not configured or collision detection disabled.

**Fix:**
```typescript
// Configure camera clipping planes
camera.near = 0.1;
camera.far = 1000;
camera.fov = 75;

// Enable collision detection
camera.setCollisionFlags({
  enabled: true,
  mask: 'player',
});
```

#### 3. Camera Jitter or Instability
**Cause:** Frame timing issues or conflicting camera updates.

**Fix:**
```typescript
// Ensure camera updates are deterministic
camera.setUpdateMode('fixed-step', 1/60); // 60 FPS fixed step

// Avoid camera updates in every frame if not needed
if (cameraNeedsUpdate) {
  camera.update();
}
```

#### 4. Camera Not Switching Between Editor/Play
**Cause:** ModeManager not setting camera authority on mode switch.

**Fix:**
```typescript
// In ModeManager.syncFromController()
if (mode === 'play') {
  setCameraAuthority('game');
  setContext('game');
}
if (mode === 'editor') {
  setCameraAuthority('editor');
  setContext('editor');
}
```

## Movement System Overview

### Key Files
- `client/src/2-systems/gameplay/game/ActorContract.ts` - Actor motion profiles
- `client/src/2-systems/gameplay/game/PlayerModelSystem.ts` - Player model and movement
- `client/src/1-kernel/core/InputContext.ts` - Input handling
- `client/src/1-kernel/core/InputRouter.ts` - Input routing

### Motion Profile
Each player has a motion profile defining movement capabilities:

```typescript
export interface ActorMotionProfile {
  moveSpeed: number;        // Base movement speed
  detectionRange: number;   // How far to detect other entities
  stopRange: number;        // Distance to start stopping
  returnRange: number;      // Distance to return to path
  syncInterval: number;     // How often to sync state
}
```

**Default Values (from ActorContract):**
- moveSpeed: Configurable per archetype
- detectionRange: Configurable
- stopRange: Configurable
- returnRange: Configurable
- syncInterval: Configurable

### Input Handling

#### Input Context
```typescript
// Set up input context for gameplay
inputContextManager.setContext(systemContext);

// Enable movement input for player
inputContext.enableMovement(playerId, {
  forwardKey: 'KeyW',
  backwardKey: 'KeyS',
  leftKey: 'KeyA',
  rightKey: 'KeyD',
});
```

#### Input Router
The input router forwards movement commands to the player movement system:

```typescript
// In InputRouter.ts, ensure movement is routed
routeInput('movement', {
  playerId,
  direction: { x, y, z },
  speed: moveSpeed,
});
```

### Common Movement Issues

#### 1. Player Can't Move
**Cause:** 
- Player not spawned
- Movement input not enabled
- Motion profile has zero speed

**Fixes:**
```typescript
// Ensure player is spawned
ctx.spawnPlayer(playerId);

// Enable movement input
inputContext.enableMovement(playerId);

// Check motion profile has valid speed
const loadout = modeSystem.getSpawnLoadout(playerId);
if (loadout.moveSpeed <= 0) {
  console.warn('Invalid moveSpeed, using default');
  // Set default or request update
}
```

#### 2. Movement Feels "Floaty" or Unresponsive
**Cause:**
- Input deadzone not configured
- Acceleration/deceleration not smoothed
- Frame rate dependent movement

**Fixes:**
```typescript
// Configure input deadzone
inputContext.setDeadzone(0.1); // 10% deadzone

// Apply acceleration smoothing
movementSystem.setAcceleration(0.5); // 50% acceleration rate
movementSystem.setDeceleration(0.8); // 80% deceleration rate

// Use time-based movement
movementSystem.setSpeedPerSecond(moveSpeed);
```

#### 3. Player Sliding or No Friction
**Cause:**
- Physics collision not configured
- Friction not applied
- Movement not respecting collision geometry

**Fixes:**
```typescript
// Enable physics collision
playerEntity.setCollisionEnabled(true);

// Apply friction
movementSystem.setFriction(0.8); // 80% friction rate

// Check collision layers
playerEntity.setCollisionLayer('player');
playerEntity.setCollisionMask(['world', 'static']);
```

#### 4. Movement Input Not Responding
**Cause:**
- Input router not configured for gameplay mode
- Input context not set up
- Wrong key mappings

**Fixes:**
```typescript
// Set up input context in game mode initialization
ctx.broadcastEvent('input_context_ready', {
  playerId,
  mappings: {
    moveForward: 'KeyW',
    moveBackward: 'KeyS',
    moveLeft: 'KeyA',
    moveRight: 'KeyD',
    sprint: 'ShiftLeft',
    jump: 'Space',
  }
});

// Verify input router has gameplay mode registered
if (!inputRouter.hasMode('gameplay')) {
  inputRouter.registerMode('gameplay', movementSystem);
}
```

#### 5. Multiplayer Movement Desync
**Cause:**
- Movement not deterministic
- Input not replicated correctly
- Latency not compensated

**Fixes:**
```typescript
// Use deterministic movement
movementSystem.setDeterministicMode(true);

// Frame-indexed timers for replay safety
movementSystem.setFrameCounter(frameCounter);

// Apply latency compensation
movementSystem.setLagCompensation(true);
movementSystem.setLagWindow(100); // 100ms lag window
```

## Integration: Camera + Movement

### Proper Setup Sequence

1. **Initialize ModeManager**
```typescript
modeManager.setSystemContext(systemContext);
```

2. **Switch to Play Mode**
```typescript
await modeManager.syncFromController('play', { 
  cameraAuthority: 'game' 
});
```

3. **Spawn Players**
```typescript
const players = ctx.getPlayers();
for (const player of players) {
  ctx.spawnPlayer(player.id);
}
```

4. **Enable Input**
```typescript
inputContext.enableMovement(playerId);
```

5. **Verify Camera Follows Player**
```typescript
const camera = getCamera();
const playerEntity = getPlayerEntity(playerId);
if (camera && playerEntity) {
  camera.setTarget(playerEntity);
  camera.enableFollowMode();
}
```

6. **Check Movement Works**
```typescript
// Test with input
if (input.isKeyDown('KeyW')) {
  player.moveForward(dt);
}
if (input.isKeyDown('KeyS')) {
  player.moveBackward(dt);
}
if (input.isKeyDown('KeyA')) {
  player.moveLeft(dt);
}
if (input.isKeyDown('KeyD')) {
  player.moveRight(dt);
}
```

### Troubleshooting Flow

```
Camera Not Working?
    ↓
Check ModeManager.cameraAuthority set?
    ↓
Yes → Check camera entity created?
    ↓
Yes → Check camera setTarget(player)?
    ↓
Yes → Check camera follow mode enabled?
    ↓
No → Enable follow mode
    ↓
No → Set camera authority to 'game'
    ↓
No → SetModeManager.cameraAuthority

Movement Not Working?
    ↓
Check player spawned?
    ↓
Yes → Check input enabled?
    ↓
Yes → Check motion profile speed > 0?
    ↓
Yes → Check input router configured?
    ↓
Yes → Check collision enabled?
    ↓
No → Apply fixes at each step
```

## Debugging Tools

### 1. Console Commands
```typescript
// Check camera state
console.log('Camera:', getCamera());
console.log('Camera position:', getCamera()?.position);

// Check player state
const players = ctx.getPlayers();
console.log('Players:', players.length);
players.forEach(p => console.log(`Player ${p.id}: position=${p.position}, health=${p.health}`));

// Check mode state
console.log('Mode:', modeManager.getMode());
console.log('Is play mode:', modeManager.isPlayMode());
console.log('Debug state:', modeManager.getDebugState());
```

### 2. Debug URL Parameters
Use the driftbomb debug URL with parameters:
```
http://localhost:3000/?autostart=driftbomb_debug&driftBombDebug=1
```

**Debug Hotkeys:**
- F6 - Restart round
- F7 - Route debug
- F8 - Physics toggle (shows collision boundaries)
- F9 - Teleport to bomb
- F10 - Dump snapshot (camera and player state)

### 3. TypeScript Check
Run typecheck to find compilation errors:
```bash
npm run build
# or
npx tsc --noEmit
```

Check `tsc-editor-errors.txt` for common errors:
- Missing module resolutions
- Unknown global 'Engine'
- Type mismatches in camera/movement APIs

## Quick Fix Priorities

### High Priority (Fix First)
1. [ ] ModeManager initialized with system context
2. [ ] Camera authority set when switching to play mode
3. [ ] Players spawned with `ctx.spawnPlayer()`
4. [ ] Motion profile has valid moveSpeed > 0
5. [ ] Input context enabled for movement

### Medium Priority (Fix Second)
6. [ ] Camera setTarget(playerEntity) called
7. [ ] Camera follow mode enabled
8. [ ] Input router configured for gameplay
9. [ ] Collision detection enabled for movement
10. [ ] Input deadzone configured

### Low Priority (Fix Last)
11. [ ] Advanced movement features (acceleration, friction)
12. [ ] Multiplayer replication of movement
13. [ ] Latency compensation
14. [ ] Deterministic movement for replay