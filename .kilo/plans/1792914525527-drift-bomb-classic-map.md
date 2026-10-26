# Plan: Drift Bomb — Pure-Module Traps, Creature ("Dog") Bomb, and Classic Map

**Goal:** Harden the drift-bomb pure modules against five CS:GO-derived edge-case traps, add a sitting/trotting "Dog" bomb behavior, and ship a classic bomb-defusal map (Sites Spot 1 / Spot 2, CT/T spawns, Mid, Clash) that is entirely re-editable in the editor later.

## Core decisions (resolved)

| # | Decision | Rationale |
|---|---|---|
| 1 | **Hybrid persistence** — author in editor → export `client/src/assets/maps/drift_bomb_classic.json` → seed into `LevelPersistenceService` slot `drift_bomb_classic` on boot if missing. Also add `drift_bomb_classic` to `builtInMaps`. | Map lives in Git AND works in fresh checkout/CI/headless vitest; stays editor-editable via `loadCurrentSlot()`. |
| 2 | **Spawn mapping fixed** — `drift_bomb_attacker_spawn_point` → T Spawn (red, attackers plant); `drift_bomb_defender_spawn_point` → CT Spawn (blue, defenders defuse). | Matches CS:GO/Dust II roles; previous plan had it backwards. |
| 3 | **Waypoint circuits ping-pong** — linear lanes reverse direction (+1/−1) instead of modulo-wrap, so the bomb never bee-lines through walls back to site. | Keeps drifting bomb on plateaus/enclosures (Site A circuit: Site→Goose→Barrels/Car→Ramp→Site; Site B: Back Plat→Big Box→Close Doors→Window→Back Plat). |
| 4 | **`mapColliders.json` minimal** — `bounds` + `ground_floor` box (top at `y=0`). All cover/crates/ramps/walls come from editor prefabs with static collision. | `ensureWalkableFloor` no-op; physics picks up prefab colliders from scene graph. |
| 5 | **`resolveModeObjectives(mapId)`** pure, map-id parameter. | Unit-testable without session mocking. |
| 6 | **Five trap fixes** — collision deadlock (ignore defuserId in sweep), 3D pitch (2D yaw facing), waypoint teleporting (ping-pong), defusal mutex + progress wipe, live explosion epicenter. | Prevents silent physics/gameplay deadlocks described by user. |

## Approach

- Pure logic stays in `client/src/4-runtime/gameplay/modes/` (plain `{x,y,z}` objects, unit-testable, deterministic).
- Map = editor-built saved map (NOT scripted level), so it's editable later in the editor.
- Creature bomb = new pure module `DriftBombPetBehavior.ts` (SITTING ↔ TROTTING) wired into `DriftBombBombController.update` via `wishVel` → `stepDriftingBomb(wishVel)`.

## Files / systems (read-only reference)

| Concern | Owner |
|---|---|
| Defusal validation + facing | `client/src/4-runtime/gameplay/modes/DriftBombDefusalValidation.ts` |
| Drift physics + sweep | `client/src/4-runtime/gameplay/modes/DriftBombDriftPhysics.ts` |
| Bomb controller + tether + waypoints | `client/src/4-runtime/gameplay/modes/DriftBombBombController.ts` |
| Defuse mechanic + mutex + progress | `client/src/4-runtime/gameplay/modes/DriftBombDefuseMechanic.ts` |
| Round manager + detonation + bombPosition | `client/src/2-systems/gameplay/modes/DriftBombRoundManager.ts` |
| Objectives preset | `client/src/4-runtime/gameplay/modes/DriftBombObjectiveSystem.ts` |
| Objectives selection | `client/src/4-runtime/gameplay/modes/DriftBombLocalController.ts:1059` (`resolveModeObjectives`) |
| Map list / built-ins | `client/src/4-runtime/runtime/bootstrap/createRuntimeUiCompositionCoordinator.ts:2051-2062` |
| Default launch map | `client/src/4-runtime/ui/MainMenu.ts:959-977` |
| Drift bomb launch | `client/src/4-runtime/runtime/GameLaunchCoordinator.ts:1675-1745` |
| Collider layout | `client/src/assets/mapColliders.json` (`{ version, maps: { ... } }`) |
| Spawn marker prefabs | `client/src/assets/prefabs/drift_bomb_*_spawn_point.json` |
| Editor save/load slot | `LevelPersistenceService` (`save`/`load`/`listSlotsSync`); UI `saveCurrentMapAs`/`loadCurrentSlot` |

## Ordered implementation tasks

### Phase A — Pure-module trap fixes (code)

A.1. **Collision deadlock — ignore defuser in sweep** (`DriftBombDriftPhysics.ts`)
- `DriftSweepWorld.sweepSphere(pos, radius, movement, ignoreEntityId?)`: add optional 4th param.
- `stepDriftingBomb(pos, vel, dt, world, radius=0.4, ignoreEntityId?)`: pass `ignoreEntityId` into `world.sweepSphere(pos, radius, movement, ignoreEntityId)`.
- Caller `DriftBombBombController.updateDriftPosition` world branch passes `defuseTether?.defuserEntityId` as `ignoreEntityId`.
- Default `undefined` keeps existing calls unchanged.

A.2. **3D pitch trap — 2D yaw facing** (`DriftBombDefusalValidation.ts`)
- Replace 3D dot facing check with 2D yaw-plane check: `normalize2D` on `{x,z}` of `playerForward` and `bombPos - playerPos`; `yawDot >= 0.5` → pass (look up/down freely).
- Keep `playerEyePos` only for LOS target (unchanged).

A.3. **Waypoint teleporting — ping-pong direction** (`DriftBombBombController.ts`)
- Add `direction: 1 | -1` to `BombDriftState`; `startDrift` sets `direction = 1`, `currentWaypointIndex = 0`.
- Waypoint advance: `nextIndex = currentWaypointIndex + direction`; if `nextIndex >= length` → `nextIndex = length - 2`, `direction = -1`; if `nextIndex < 0` → `nextIndex = 1`, `direction = 1`. Never modulo-wrap.
- Apply in both `updateDriftPosition` branches (world sweep + lerp fallback).

A.4. **Defusal mutex + progress wipe** (`DriftBombDefuseMechanic.ts`)
- Add `activeDefuserId?: string` to session. `startDefuse(defuserId, ...)`: if `session` exists and `session.defuserId !== defuserId` → return false (someone already defusing); else set `activeDefuserId = defuserId`.
- On any interrupt (tether break / distance / damage / movement / LOS / facing / attack / manual): `session.progress = 0` (wipe) before marking interrupted. `interruptDefuse` wipes progress.
- `updateDefuse` aborts on `IN_ATTACK` (already). Reason `tether` for distance break.

A.5. **Live explosion epicenter** (`DriftBombRoundManager.ts`)
- Add `getBombPosition(): DriftBombPosition | null` accessor returning `this._state.bombPosition` (live, already updated by `setBombPosition`).
- Locate the detonation blast-damage call site and ensure it reads live `bombPosition` via `getBombPosition()` at detonation tick, not a stored plant-site coordinate. (No dedicated radius-damage call site found for drift bomb; implement agent locates it.)

### Phase B — Creature ("Dog") bomb behavior (code + test)

B.1. New pure module `DriftBombPetBehavior.ts`: `PetState = 'SITTING' | 'TROTTING'`, `PetContext`, `PetConfig`, `updatePetBehavior(ctx, currentPos, waypoints, dt, config, randomFloat) → { nextCtx, wishVel }`. Implements sit→trot→sit, short trots (2–4 m), ping-pong waypoint advance, `randomFloat` injected for determinism.
B.2. Unit test `test/client/gameplay/DriftBombPetBehavior.test.ts`: SITTING→TROTTING transition, step distance clamp, arrival → SITTING, ping-pong at lane ends, deterministic with seeded `randomFloat`.
B.3. Wire into `DriftBombBombController.update`: when pet behavior active, `wishVel` from `updatePetBehavior` feeds `stepDriftingBomb(pos, wishVel, dt, world, radius, ignoreEntityId)`; `wishVel = 0` lets Source friction stop the bomb crisply.
B.4. Tether beam (Phase F existing): deep slack while SITTING; slack snaps straight + taut vibration while TROTTING. Audio chirps on sit/settle and trot-start; breathe bob (sine on Y) while sitting.

### Phase C — Classic map seed + colliders (code, git-tracked)

C.1. Create `client/src/assets/maps/drift_bomb_classic.json` placeholder/exported slot JSON (flat `static_level_ground` footprint; replaced by real editor export in Phase D).
C.2. `client/src/assets/mapColliders.json`: add `drift_bomb_classic`:
```json
"drift_bomb_classic": {
  "bounds": { "halfWidth": 60, "halfDepth": 60 },
  "ground_floor": { "position": { "x": 0, "y": -0.5, "z": 0 }, "size": { "x": 120, "y": 1, "z": 120 } }
}
```
(top at `y=0`).
C.3. `createRuntimeUiCompositionCoordinator.ts:2058`: add `'drift_bomb_classic'` to `builtInMaps`.
C.4. Bootstrap seed: on boot, if `drift_bomb_classic` slot missing in IndexedDB/localStorage, load `client/src/assets/maps/drift_bomb_classic.json` into the persistence slot (`LevelPersistenceService.importJson`/`save`).

### Phase D — Author map in editor (interactive, one-time)

D.1. Open editor; build classic layout from user images: Spot 1 (Site A, elevated ledge), Spot 2 (Site B), T Spawn (red), CT Spawn (blue), Mid, Clash, yellow fighting areas, cover/crates/walls/ramps. Dust II proportions (T→Long A ~35–40m; CT→A ramp ~10–12m; Mid ~8m; B site ~20×20m enclosed).
D.2. Place `drift_bomb_attacker_spawn_point` prefabs at T Spawn; `drift_bomb_defender_spawn_point` at CT Spawn.
D.3. Save as slot `drift_bomb_classic` (Save As). Export slot JSON to `client/src/assets/maps/drift_bomb_classic.json` and commit (replaces Phase C placeholder).

### Phase E — Objectives + launch wiring (code)

E.1. `DriftBombObjectiveSystem.ts`: add `createClassicMap()` preset — bomb sites Spot 1 / Spot 2 (plant radius ~10), attacker spawn zone (T/red), defender spawn zone (CT/blue), buy zones, two site drift circuits (Core Decision #3).
E.2. `DriftBombLocalController.ts:1059` `resolveModeObjectives(mapId)`: select `createClassicMap()` when `mapId === 'drift_bomb_classic'`; else debug/default. Thread map id through caller.
E.3. `MainMenu.ts:962-964`: drift_bomb default map id = `drift_bomb_classic`, fallback `drift_bomb_debug_map`.
E.4. Confirm `registerPlacedSpawnMarkers` picks up editor-placed markers tagged `drift_bomb_attacker_spawn` / `drift_bomb_defender_spawn` (verify tags match).

## Validation criteria (definition of done)

- `npm run type-check` clean.
- `npm run validate:architecture` clean.
- `drift_bomb_classic.json` committed; map loads in fresh checkout/CI (seeded slot present).
- Main menu → Host Game → Drift Bomb → default map `drift_bomb_classic`.
- Spawn on `drift_bomb_classic` does not fall through floor.
- Team picker shows Attacker / Defender / Spectator.
- Buy menu opens in buy_phase; HUD shows economy/money.
- Bomb plantable at Spot 1 and Spot 2; drift circuits keep bomb on plateaus (no slide into spawn).
- T Spawn → attacker_spawn_point; CT Spawn → defender_spawn_point.
- Defusal facing works while looking up (2D yaw); two CTs can't defuse simultaneously (mutex); progress wipes to 0 if tether breaks; detonation damage centered at live bomb position.
- Pet behavior unit tests pass; Dog sit/trot integrates without physics deadlock (defuser ignored in sweep).

## Out of scope

- Multiplayer/server authority (drift bomb is client-only/offline).
- Code-only/scripted-level geometry (contradicts editor-editability).
- Editor UI changes beyond save/load of the named slot.
