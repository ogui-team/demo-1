> **Path migration note (v0.3.1):** This document predates the layered layout. Any client/src/engine/... path now maps to the layered tree: engine/core/ ? client/src/1-kernel/core/, engine/kernel ? client/src/1-kernel/core/kernel/ or 1-kernel/kernel/, engine/systems|gameplay ? client/src/2-systems/gameplay/, engine/network ? client/src/3-network/, engine/runtime ? client/src/4-runtime/runtime/, engine/render ? client/src/2-systems/render/, engine/ui|editor ? client/src/4-runtime/. SystemHealthCorridor is now SystemContract (client/src/1-kernel/core/SystemContract.ts).

# Debug Menu System - F6 Toggle Guide

## 🎯 Overview

The **Debug Menu** is an F6-toggled overlay UI that allows runtime inspection and toggles for debug features during gameplay. This replaces the removed `__toggleColliders()` function with a more comprehensive system.

---

## 🎮 How to Use

### Opening/Closing the Debug Menu
Press **F6** on your keyboard at any time during gameplay to toggle the debug menu on/off.

### Debug Menu Features

The debug menu displays:
- **Toggle Buttons** (clickable or via keyboard)
  - `[✓] Colliders` - Show/hide red transparent collider boxes
  - `[✓] Performance Metrics` - Display FPS and performance data
  - `[ ] Physics Debug` - Physics-specific debugging (future)

- **Live Metrics**
  - Current FPS estimate
  - Number of colliders in scene
  - Current time

---

## 🔴 Colliders Visualization

### What You're Seeing

- **Red Semi-transparent Boxes** = Static collision geometry
- **Opacity 15%** = Visible but won't obscure gameplay
- **Real-time Updates** = Positions sync with server data

### Toggle Collider Visibility

**Method 1: Click in Debug Menu**
```
Press F6 → Click [✓] Colliders line
```

**Method 2: Console Command**
```javascript
// In browser DevTools console (F12)
window.__debugToggleColliders()
```

---

## 🔧 Technical Details

### Files Modified

> **Post-fix correction (April 18, 2026):** This guide previously described a
> `static_collider` re-addition to the snapshot filter and a restored
> `WorldObjectAuthorityService` collider-vis handling — the exact machinery
> `INVISIBLE_COLLIDERS_FIX_COMPLETE.md` deleted as the invisible-wall fix. The
> fix stands: `SNAPSHOT_ALLOWED_ENTITY_TYPES` stays `['player']` only, and the
> client never visualizes static colliders. This debug menu operates on LOCAL
> map collider data for debugging only, never on replicated static entities.

1. **client/src/4-runtime/runtime/DebugMenu.ts**
   - F6 listener and state management
   - Local collider visibility toggling (from local map data, not synced entities)
   - Menu rendering and updates

2. **client/src/4-runtime/runtime/bootstrapClientRuntime.ts**
   - Added: `initDebugMenu()` call
   - Added: `(window as any).__Engine = Engine` for debug access (lifecycle proxy only)

3. **client/src/2-systems/gameplay/game/WorldObjectAuthorityService.ts**
   - Unchanged: no static collider handling (per the complete fix)

4. **server/src/session/SnapshotFilter.ts**
   - Unchanged: `SNAPSHOT_ALLOWED_ENTITY_TYPES = new Set(['player'])`

5. **server/src/core/GameSession.ts**
   - Unchanged: no static collider entity creation

## 📊 Debug Menu Code Reference

### Opening Menu
```typescript
// Press F6 to toggle
const debugMenuVisible = true; // Shows overlay
```

### Collider Toggle Function
```typescript
export function toggleColliders(): void {
  debugState.collidersVisible = !debugState.collidersVisible;
  setColliderVisibility(debugState.collidersVisible);
  updateDebugMenuContent();
}
```

### Collider Visibility Control
```typescript
function setColliderVisibility(visible: boolean): void {
  const Engine = (window as any).__Engine;
  const scene = Engine.getEngineScene?.();
  
  scene.traverse((obj: any) => {
    if (obj.userData?.debugType === 'staticCollider') {
      obj.visible = visible;
    }
  });
}
```

---

## 🌐 Multi-Mode Testing

You can now verify colliders in all game modes:

| Mode | How to Access | What to Check |
|------|--------------|---------------|
| **Freeplay** | Press FREEPLAY → Solo Sandbox | No invisible walls, smooth movement |
| **Multiplayer** | Start server + join | Colliders consistent across clients |
| **Editor** | Press EDITOR | Collider placement relative to objects |

### Testing Procedure

1. Start game and select mode (FREEPLAY/MULTIPLAYER/EDITOR)
2. Once in-game, press **F6** to show debug menu
3. Verify red boxes appear around obstacles
4. Click `[✓] Colliders` to toggle visibility on/off
5. Move character around to test collision detection

---

## 💡 What Changed From Before

| Feature | Before | Now |
|---------|--------|-----|
| **Collider Visibility** | Hidden/no toggle option | Red boxes, F6 menu toggle |
| **Debug Access** | `window.__toggleColliders()` | Comprehensive F6 menu |
| **Multi-Mode Support** | Only Freeplay | All modes: Freeplay, Multiplayer, Editor |
| **UI Design** | Basic text | Green-on-black matrix style, clickable buttons |
| **Auto-Update** | Manual refresh | Every 100ms when visible |

---

## 🎓 Advanced Usage

### Keyboard Shortcuts (Planned)
Future versions may support:
- **F6** = Toggle menu (ACTIVE)
- **F7** = Toggle colliders only (PLANNED)
- **F8** = Performance overlay (PLANNED)

### Console Access
All debug functions exposed to window:
```javascript
// In browser console (F12)
window.__debugToggleColliders()      // Toggle colliders
window.__debugToggleMetrics()        // Toggle metrics
window.__debugTogglePhysics()        // Toggle physics debug
window.__debugMenuUpdateContent()    // Force menu refresh
```

### Checking Collider Count
```javascript
// In browser console (dev only; scene via runtime debug surface)
const scene = (window as any).__Engine?.getEngineScene?.();
let count = 0;
scene?.traverse(obj => {
  if (obj.userData?.debugType === 'staticCollider') count++;
});
console.log(`Total colliders: ${count}`);
```
> Note (v0.3.1): `__Engine` here is the lifecycle-managed determinism/debug proxy (`EngineGlobals`), not a system-access surface. Systems must use SystemContext — never this global.

---

## 🐛 Troubleshooting

### Debug Menu Not Appearing
**Issue**: F6 pressed but menu doesn't show
**Solution**: 
1. Make sure you're in the game (not just bootloader)
2. Check browser console (F12) for errors
3. Verify: `(window as any).__Engine` exists (dev builds only)

### Colliders Not Visible
**Issue**: No red boxes appearing
**Solution**:
1. Press F6 to open debug menu
2. Verify `[✓] Colliders` shows checkmark
3. Check if `[✓]` has checkmark - if not, click to enable
4. Make sure you're on a map with colliders (freeplay/sandbox has many)

### Menu Stuck/Unresponsive
**Issue**: Can't click buttons or close menu
**Solution**:
1. Press F6 again to toggle off
2. If still stuck, refresh page (F5)
3. Check browser console for JavaScript errors (F12)

---

## 📝 Next Steps

### For Gameplay Testing
1. ✅ Colliders visible in Freeplay (verify positions)
2. ✅ Colliders toggle on/off properly
3. ✅ No performance impact
4. ⏳ Test in Multiplayer mode
5. ⏳ Test in Editor mode
6. ⏳ Document any incorrect collider placements

### For Future Development
- Add collider highlighting on mouse hover
- Show collider metadata (ID, size, etc.) on inspect
- Network collider count comparison (server vs client)
- Physics force visualization
- Raycast debugging

---

## 🔐 Security Note

Debug menu is **development-only**. Before production:
- Remove debug menu import and initialization
- Remove dev-only global debug exposure (`__Engine` proxy is unmounted via `unmountEngineGlobalProxy()` at teardown)
- Disable debug console functions
- Recompile with production build

```typescript
// Production version (DO NOT ship with debug menu):
// import { initDebugMenu } from './DebugMenu'; // ← REMOVE
// initDebugMenu(); // ← REMOVE
// mountGlobalDebugTools(...) // ← REMOVE (unmountEngineGlobalProxy() handles the rest)
```

---

**Status**: Ready for multi-mode testing  
**Last Updated**: September 13, 2026 (v0.3.1 reconciliation)  
**Created By**: Agent with user guidance
