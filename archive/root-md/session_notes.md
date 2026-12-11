# Playtest Fixes - 2026-10-31

Issues found and being fixed:

1. **Graveborn tome of summoning missing**: `packages/shared-contracts/src/gameplay/frontier-archetypes.ts` defines `graveborn.startItems` with `tome_necromancy`, but `client/src/2-systems/gameplay/systems/inventory/InventoryGridManager.ts` catalog is missing `tome_necromancy`. Also `initOfflineInventoryGrid` in `createGameLaunchCoordinator.ts` transforms item IDs incorrectly.

2. **Gold bag not thrown on left click**: `ToolbarSystem` has pointer event handlers (`pointerdown`, `pointerup`, `click`) for gold bag toss. Need to verify mouse input routing through `InputRouter` / `PlayController`.

3. **Buggy red cubed enemy at sunwell camp**: Need to inspect `DummyEnemySystem` / spawn points.

4. **Performance lag**: Need to check `CullingSystem`, `AureliaInstancedProps`, shadow rendering.

5. **Aurelia hub gamemode integration audit**: Check which engine integrations are wired in `bootstrapClientRuntime`.
