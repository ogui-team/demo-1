# Camera and Movement Systems Guide

**Document Status:** v0.3.1 — camera is functional. This guide documents the working architecture and best practices (the former "camera broken" troubleshooting content is obsolete).

## Camera System Overview

### Key Files
- `client/src/2-systems/camera/CameraStateAdapter.ts` — Camera state adapter (THREE ↔ StateManager sync, authority guards)
- `client/src/1-kernel/core/CameraState.ts` — Canonical camera authority state (`'menu' | 'game' | 'editor' | 'snapshot'`)
- `client/src/2-systems/render/Camera.ts` — Camera instance management (`getCamera()`, `initCamera()`, perspective/orthographic switching)
- `client/src/1-kernel/core/EngineController.ts` — Runtime mode + camera authority owner
- `client/src/2-systems/gameplay/modes/ModeManager.ts` — Mode application incl. camera authority

### Camera Authority (Functional — v0.3.1)

The authority model is single-writer and controller-guarded:

```typescript
import {
  setCameraAuthority,
  getCameraAuthority,
  canWriteCamera,
  type CameraAuthority,
} from '@engine/2-systems/camera/CameraStateAdapter';
// Authority type: 'menu' | 'game' | 'editor' | 'snapshot'
// (canonical state lives in @engine/1-kernel/core/CameraState.ts)
```

- `setCameraAuthority(authority)` — set the active authority
- `getCameraAuthority()` — read it
- `canWriteCamera(source)` — guard: true only if `source` matches the active authority (or the installed authority controller approves)
- EngineController registers itself as `CameraAuthorityController` via `setCameraAuthorityController()` during bootstrap; it maintains a snapshot stack: switching to `'snapshot'` pushes the previous authority, `restoreCameraAuthority()` pops it.

### How Mode Switching Drives the Camera (Best Practice)

`EngineController.setRuntimeMode()` applies the camera authority **synchronously** and then delegates to ModeManager:

```text
EngineController.setRuntimeMode('play')
  → setInputContext('game')
  → this.setCameraAuthority('game')            // synchronous, authoritative
  → modeManager.syncFromController('play', { cameraAuthority: 'game' })
      → setCameraAuthority('game') + setContext('game')   // ModeManager.applyMode
      → notifyEnterPlay() listeners
```

- Entering editor: `setCameraAuthority('editor')` + `setContext('editor')`; the editor camera snapshot (position/rotation) captured on editor-exit is restored via `CameraStateAdapter.applySnapshot(snapshot, 'editor')`.
- `ModeManager.setMode()` is intentionally forbidden (throws) — always drive mode changes through `EngineController.setRuntimeMode()`; `ModeManager.syncFromController()` is the sanctioned sync entry.
- `ModeSwitchOptions.cameraAuthority` overrides the default authority for a mode switch.

### CameraStateAdapter Details

- The adapter subscribes to `camera.fov` state changes and writes base state back to StateManager; camera transform comes from `camera.position.*` / `camera.rotation.*` paths.
- **StateManager injection:** the bootstrap layer (4-runtime) calls `setStateManagerProvider(provider)` before adapter construction — the 2-systems layer never imports 4-runtime (unidirectional layering).
- **Structural capability checks (not `instanceof`):** the client bundle and the test harness can resolve two distinct `three` copies; cross-copy `instanceof` breaks even for identical versions. The adapter checks `typeof camera.fov === 'number'` / `typeof camera.updateProjectionMatrix === 'function'` instead.
- Per-system offsets: `positionOffsets`/`fovOffsets` maps are composed onto the captured base transform; all writes are guarded by `canWriteCamera(authority)`.

### Getting the Camera

```typescript
import { getCamera } from '@engine/2-systems/render/Camera';

const camera = getCamera(); // THREE.Camera | null
```

Camera instance utilities in `render/Camera.ts`: `initCamera()`, `getPerspectiveCamera()`, `createOrthographicCamera()`, `switchToOrthographicCamera()`, `switchToPerspectiveCamera()`, `setCameraPosition()`, `setCameraLookAt()`, `updateCameraAspect()`.

## Movement System Overview

### Key Files
- `client/src/2-systems/gameplay/game/ActorContract.ts` — Actor motion profiles
- `client/src/2-systems/gameplay/game/PlayerModelSystem.ts` — Player model and movement
- `client/src/1-kernel/core/InputContext.ts` / `InputContextManager.ts` — Input context management
- `client/src/1-kernel/core/InputRouter.ts` — Input routing
- `client/src/1-kernel/core/kernel/MovementIntegrateSystem.ts` — Kernel-side movement integration

### Motion Profile
Each player has a motion profile defining movement capabilities (`ActorContract.ts`):

```typescript
export interface ActorMotionProfile {
  moveSpeed: number;        // Base movement speed
  detectionRange: number;  // How far to detect other entities
  stopRange: number;        // Distance to start stopping
  returnRange: number;      // Distance to return to path
  syncInterval: number;     // How often to sync state
}
```
Values are configurable per archetype (see `packages/shared-contracts` archetype definitions).

### Input Handling

Input contexts are owned by EngineController: `setRuntimeMode()` switches the input context (`'editor'` / `'game'`) together with camera authority and mode application. The InputRouter forwards movement commands to the player movement system; spawn loadouts may carry `moveSpeed` metadata (`GameModeSystem.SpawnLoadout`).

**Determinism:** frame-indexed timers and the deterministic time/random/timer shims (`EngineGlobals`) keep movement replay-safe.

## Integration: Camera + Movement (Correct Order)

1. Bootstrap wires `setStateManagerProvider()` + `setCameraAuthorityController(engineController)`.
2. `EngineController.setRuntimeMode('play')` — switches input context, camera authority, and mode synchronously.
3. Mode/mode system spawns players via `ctx.spawnPlayer(playerId)` (GameModeContext).
4. Movement updates flow through the kernel integration systems; camera writes are guarded by `canWriteCamera('game')`.

## Debugging Tools

### Console
```typescript
const camera = getCamera();
console.log('Camera:', camera?.position);
console.log('Authority:', getCameraAuthority());
```

### DriftBomb Debug URL
```
http://localhost:3000/?autostart=driftbomb_debug&driftBombDebug=1
```
Hotkeys: F6 restart round, F7 route debug, F8 physics toggle, F9 teleport to bomb, F10 dump snapshot (camera + player state).

### Type Check
```bash
npm run type-check
```

## Related Documentation

- `SYSTEMS_OVERVIEW.md` — Project structure and SystemContract architecture
- `DRIFTBOMB_MODE_DEBUGGING.md` — DriftBomb mode lifecycle and debugging
- `02_ARCHITECTURE/MODE_SYSTEM.md` — Mode system design
