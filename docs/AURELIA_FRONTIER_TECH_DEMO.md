# Aurelia Frontier Tech Demo

Aurelia Frontier is a dedicated, local-first open-world game mode for the browser engine. It demonstrates a large explorable world using the existing renderer, physics, collision authority, pathfinding, entity/component runtime, enemy kernel, weapon, inventory, health, ability, VFX, audio, and UI systems.

## Launch

1. Start the client normally.
2. Open **Play**.
3. Select **Aurelia Frontier**.
4. Keep the **aurelia_frontier** map selected.
5. Choose **START**.
6. Pick a character at the Diablo-style gate. The selection is written to
   `lobby.localPlayer.archetype` and the resolved loadout follows it.
7. Click the canvas once if pointer lock is not acquired immediately.

The URL query `?autostart=aurelia_frontier` also launches the mode directly.

### Character select

Clicking **START** opens `AureliaCharacterSelect` before any world geometry is
built. It reuses the existing render canvas (moved into the gate on open and
handed back on finish, so there is never a second WebGL context), and records
the chosen archetype and appearance in the state tree plus
`localStorage['aurelia.selected-character']`. The player then spawns at
Crownspire in the middle of the map rather than at a random edge.

### Loading screen

World generation takes a moment (terrain, ~5,200 trees, ~900 rocks, buildings),
so the launch shows a full-screen overlay with a progress bar and a stage
caption. Progress is driven by **real completed build stages**, not a timer, so
the bar never overstates how far along the build is.

Observed stage captions include: *Carving the coastline*, *Raising the
Stonecrag Spine*, *Laying the Old Road*, *Building Crownspire Citadel*, *Growing
the Verdant Deep*, *Waking the frontier*.

This only works because the builder is staged and yields a frame between stages.
A single synchronous build would freeze the main thread and the overlay would
never paint at all. If a build fails, the overlay is dismissed rather than
stranding the player behind it.

## World Features

- A 1024 × 1024 meter world with a 2 m navigation grid.
- Playable bounds are ±496 m inside a 1024 m world, with an ocean basin from
  the edge to roughly −430 m and impassable deep forest beyond ~430 m. A
  ~340-rock rampart seals the frontier so the boundary is visible from inside.
- Willowmere and Emberfall settlements plus Greenford, with houses, walls,
  wells, roads, and labels.
- Crownspire Citadel with a keep, curtain walls, battlements, gate, four towers, and banners.
- Five roadside outposts and three river bridges.
- Forest belts, fields, a river, rocks, the Shattered Grove, and unique world landmarks.
- Cross-quad 3D foliage: ~9,000 grass, fern, and reed cards placed by biome,
  alpha-tested (not blended) so they sort correctly against the terrain.
- Twelve persistent enemy population zones, each maintaining up to three living enemies from the kernel-backed enemy system.
- Pathfinding, enemy chasing, melee damage, projectile enemies, and staggered population respawning.
- A visible world boundary, so the player can see where the frontier ends.
- Melee and ranged loadouts, gold, vendors, and skills.
- Terrain-consistent walk collision: ground height is resolved from a single
  shared heightfield (`TerrainHeightProvider`), so authoring, movement
  collision, and the editor terrain pen all agree and nothing floats or sinks.

### Navigation is terrain-aware

The nav grid is built from **two** sources, in this order:

1. **Terrain.** Ocean, impassable thicket, the level barrier, and any slope
   steeper than `NAV_MAX_TERRAIN_STEP` (0.9 m per cell) are stamped blocked
   first.
2. **Entity colliders.** Static box, sphere, and capsule colliders are stamped
   on top.

Terrain is stamped first deliberately: a building standing in a lake must not
make the surrounding shore walkable again.

The same `TerrainHeightSampler` object is installed on both the collision
authority (the movement floor) and `PathfindingSystem` (agent routing), via
`ClientWorldRuntimeCoordinator.setTerrainHeightSampler()`. That shared choke
point is what keeps the player and the AI from disagreeing about where the
world ends. Both are cleared on level teardown, so a non-terrain map never
inherits Aurelia's ground or ocean gate.

The slope test is one-sided — a cell is blocked when a neighbour *rises* more
than the step limit above it. That guarantees any two adjacent walkable cells
are mutually climbable, so A* can never emit a path containing a ledge the
agent physically cannot cross. It also keeps the cell under your feet walkable,
so an agent on a slope does not invalidate its own ground.

## Scene Hierarchy

Static level geometry is authored as plain Three.js meshes inside the level
group rather than ECS entities, so it would otherwise be invisible in the
editor. `StaticLevelHierarchyMarkers` projects those mesh categories into
locked, read-only marker entities. The markers nest under a single level row,
so the panel reads as a collapsible tree:

```
Aurelia Frontier (Static Geometry)
├── Terrain
├── Ocean
├── Roads
├── Willowmere
├── Emberfall
├── Greenford
├── Crownspire Citadel
├── Verdant Hollow
├── Vendor Stalls
├── River
├── Bridges
├── Farmland
├── Buildings
├── Ruins
├── Trees
├── Rocks
├── Foliage
├── Boundary Rampart
└── Structures
```

Categories come from `userData.staticLevelCategory`. Instanced props are
classified from their batch name by `classifyPropBatch()` in
`AureliaInstancedProps`, because raw names like `tree-trunk` and `fern-card`
are meaningless as folder labels. Town, citadel, fort, outpost, and stall
groups are tagged **after** their geometry is attached — `traverse()` only
sees children that already exist, so tagging at construction time would mark
an empty group.

These markers are never transformable or serializable content: they carry
`editorPlacement.serialize = false` and a `locked` component, so transform,
delete, undo/redo, and map serialization all leave them alone. Toggling a
marker's eye icon drives the underlying level-group meshes.

### Debug overlays (Admin panel → RENDER)

The admin panel's RENDER tab draws real geometry rather than only logging:

- **COLLISION / HITBOX** — wireframe boxes from the collision authority,
  capped at 2,000 so a large stress test cannot melt the GPU.
- **NAVMESH** — one instanced draw call per state (green walkable, red
  blocked) over the 2 m grid.
- **SPATIAL GRID** — the collision broadphase partition.
- **LIGHT GIZMOS** and **CAMERA FRUSTUM**.

The nav and grid overlays are **draped over the heightfield** via an optional
`getGroundHeight` dep backed by `TerrainHeightProvider`, lifted 0.35 m to beat
z-fighting. This matters: they were previously pinned to a flat `y = 0.05`,
which was correct for the old flat 384 m world but buried every cell inside
the 1024 m terrain, making the NAVMESH toggle look broken. Because the overlay
now samples the same ground the movement floor uses, a cell shown green really
is reachable by the player.

The nav grid is down-sampled by a stride (capped at 40,000 cells) and its
rebuild signature includes the walkable/blocked split, not just the grid
dimensions — hashing dimensions alone meant the overlay could never repaint
after the first draw.

## Rules Slice

The `aurelia_frontier` game mode provides:

- No round timer.
- An explorer-oriented pistol, shotgun, and fireball loadout.
- 160 health, 25 shield, armor, and movement/damage profile metadata.
- Open-world mode state and broadcast metadata for future quests, POIs, and discovery services.

## Manual Verification Checklist

Run these in order after a client build; the first four are the ones most likely
to regress because they cross module boundaries.

- [ ] **Play → Aurelia Frontier** appears in the main menu.
- [ ] The launch screen defaults to `aurelia_frontier`.
- [ ] The duration row displays `Duration: Open World`.
- [ ] The character gate appears after **START** and a choice can be made.
- [ ] The player spawns at Crownspire, in the middle of the map.
- [ ] The loading overlay appears on launch, shows a rising bar with stage
      captions, and disappears once the world is ready.
- [ ] The world actually renders after the overlay clears (no black screen).
- [ ] The player spawns in/near Crownspire and does not fall through the terrain.
- [ ] Roads connect Willowmere and Crownspire toward Emberfall.
- [ ] Buildings, citadel walls, trees, and large rocks have collision.
- [ ] The world boundary is visible from inside the world.
- [ ] Foliage cards (grass / fern / reed) are visible on the ground.
- [ ] Melee and ranged weapons both fire; gold, vendors, and skills work.
- [ ] Enemies appear in distant population zones and approach the player.
- [ ] **Enemies never path into the ocean, the deep thicket, or off cliffs.**
      Toggle **Admin → RENDER → NAVMESH** and confirm the coast and the
      steepest slopes are red, not green.
- [ ] Enemies remain active after dying and respawn without exceeding each zone's cap.
- [ ] POI markers, compass, and respawn agree with where the player actually is.
- [ ] In the editor, the Scene Hierarchy shows the level as a collapsible tree
      with per-location rows (Willowmere, Crownspire Citadel, Trees, Foliage,
      Boundary Rampart, …), not a flat list and not a single bare row.
- [ ] Toggling a marker category's eye icon hides and shows those meshes.
- [ ] **OPEN IN EDITOR** from play mode hands off without a black screen.
- [ ] ESC, inventory, health, weapon, ability, audio, and VFX systems remain available.
- [ ] Leaving play clears the frontier, enemies, colliders, population zones, and navigation state.
- [ ] After leaving play, loading a flat test map gives **no** Aurelia ground:
      the player stands at y = 0 and the nav grid has no water stamped.

## Visual (PS2 era)

Aurelia can opt into the `ps2` render look (Settings → Visual style → Graphics look), which is the default for new installs. Surfaces use the environment material factory and may carry procedural vertex AO (`meshAO`) and weathered surface textures (`detail: true`). Settlement accents use the 4-light `AccentLightPool`; contact shadows are anchored to entity roots. See `docs/PS2_ERA_UPGRADE.md`.

## Current Scope

This is a persistent-world tech-demo slice, not a production MMORPG. The frontier is local-first. Existing multiplayer transport, rooms, and player replication can reuse the `aurelia_frontier` map, but a public dedicated-server mode, account persistence, quest databases, loot ownership, server-driven enemy AI, zoning, and interest management are future work.

## Primary Files

- `client/src/2-systems/gameplay/modes/AureliaFrontierMode.ts`
- `client/src/4-runtime/runtime/coordinators/AureliaFrontierTerrain.ts` — the
  single source of truth for world bounds, heights, roads, and anchors
- `client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder.ts`
- `client/src/4-runtime/runtime/coordinators/AureliaInstancedProps.ts`
- `client/src/4-runtime/runtime/coordinators/AureliaEconomyService.ts`
- `client/src/4-runtime/runtime/GameLaunchCoordinator.ts`
- `client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator.ts`
- `client/src/4-runtime/ui/AureliaLoadingScreen.ts`
- `client/src/4-runtime/ui/AureliaCharacterSelect.ts`
- `client/src/4-runtime/runtime/StaticLevelHierarchyMarkers.ts`
- `client/src/2-systems/editor/admin/AdminVisualizer.ts`
- `client/src/2-systems/gameplay/systems/ai/PathfindingSystem.ts`
- `client/src/0-foundation/foundation/TerrainHeightProvider.ts`
- `client/src/2-systems/render/world/FoliageCards3D.ts`
- `client/src/4-runtime/ui/docking/HierarchyPanel.ts`
- `client/src/4-runtime/ui/MainMenu.ts`

## Architecture Notes

**Staged async world build.** `buildAureliaFrontierWorld` is
`async (context, sessionId) => Promise<Group>`. It reports progress through
`context.reportBuildProgress` and awaits a frame at each stage boundary.

The synchronous `buildMatchLevel` / `buildAureliaFrontier` contracts still have
to return a `Group`, so they return a **detached placeholder** and let the
promise adopt the real group via `setActiveLevelGroup` once generation finishes.
The placeholder is deliberately not mounted — mounting an empty group would
make it the active level and cause the finished level to be torn down on the
next `clearActiveLevel()`.

> Caution: `await` on a non-promise is legal TypeScript, so changing this
> function to async compiles silently even at call sites that still expect a
> synchronous `Group`. Verify the call sites, not just the typecheck.
