# Plan: Fix Aurelia Hub Launch — Terrain Worker Stuck

## Symptom
Loading screen stuck on "computing terrain chunks (worker)". Game transitions
menu -> in_game -> menu. Terrain chunks are computed by the worker but never
applied because the app state is 'menu', not 'in_game'.

## Root Cause
The code-split flow (bootloader.menu.ts) loads the full runtime via
`bootstrapExtendedRuntime()`, then calls `gameLaunchCoordinator.startLaunchMode()`.
But `startRuntimeUi` (called during bootstrap) sets `Engine.setAppState('menu')`,
and async SDK plugin init (not awaited) fires AFTER bootstrap returns, triggering
a state change back to 'menu' that kills the in-progress launch.

## What Has Been Tried
1. Moved launch from during-bootstrap to after-bootstrap — still races with
   async plugin init.
2. Added 100ms delay — insufficient; plugin init timing is nondeterministic.
3. Wired join/host to solo launch — works but user still sees menu.

## Recommended Fix (next session)

### Option A: Prevent state regression (preferred)
In `RuntimeOverlayCoordinator.startRuntimeUi()`, guard the `Engine.setAppState('menu')`
call: only set it if there is NO pending launch. Store a flag
`__pendingAureliaLaunch` before bootstrap; check it in `startRuntimeUi`.

In `bootstrapRuntime()`, after all phases complete (including the async plugin
init via `.then()`), check the flag and launch. To make this work, make the
plugin init synchronous or chain the launch off the plugin init promise.

### Option B: Defer bootstrap completion
Make `bootstrapRuntime` truly await SDK plugin init before returning. Change
`void pluginRegistry.initializeAll(pluginContext).then(...)` to
`await pluginRegistry.initializeAll(pluginContext)` and move the
`console.log` after it. Then launch in `startGame` after `bootstrapExtendedRuntime`
returns — no race.

### Option C: Skip menu state entirely for Aurelia
In `startGame`, after loading runtime, set `Engine.setAppState('in_game')`
directly before launching. The launch's own `transitionState('in_game', ...)`
will be a no-op (already in_game). Ensure no subsequent operation resets to 'menu'.

## Files to Touch
- `client/src/4-runtime/runtime/bootstrapClientRuntime.ts` — await plugin init
- `client/src/4-runtime/runtime/coordinators/RuntimeOverlayCoordinator.ts` — guard setAppState('menu')
- `client/src/bootloader.menu.ts` — remove delay, launch directly after bootstrap
- `client/src/workers/TerrainWorkerClient.ts` — revert debug (already done)

## Validation
- Load menu, click AURELIA HUB, select character, click ENTER AURELIA HUB
- Loading screen should progress past "computing terrain chunks (worker)"
- State should stay in_game, terrain should render
- No "in_game -> menu" transition in console
PLAN
filePath">
C:\Projekte\demo\SPRINT_AURELIA_LAUNCH_FIX.md