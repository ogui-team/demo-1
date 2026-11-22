# Combat, Camera, Feel & Biome — AP-1…AP-5

## Context

Five gaps were identified in the combat, camera, feel and terrain paths. The
first investigation pass concluded that AP-1 and AP-2 were "missing"; reading the
actual code shows something more specific and more useful:

- **AP-1 and AP-2 are largely built.** `PhysicalDamage.ts` (blunt/pierce/slash,
  flat-then-percent) is wired through `DamageCalculator` and `HealthSystem`.
  `HitLocationEffects.ts` (head 1.75×, limb 0.65× + `hit_zone_limb_slow`) is
  wired through `WeaponSystem.fireHitscan` and `EntityHitLocation.ts`. The gaps
  are the **last wiring step** in each chain, not the feature.
- **AP-3 and AP-4 are largely built.** `UnifiedCameraSystem` already implements
  the OpenMW-style continuous boom (distance, ADS blend, zoom bindings) and is
  wired into `ClientWorldRuntimeCoordinator`. `CrosshairSpread` is complete and
  publishes one gap/cone pair to HUD + weapon. The remaining gaps are a stale
  terrain provider and the reticle ignoring the weapon's authored spread.
- **AP-5's math already exists** (`BiomeInterpolation.resolveBiomeWeights`), and
  the shader already supports it (`BiomeBlendShader.setClimate`). The live
  terrain colour path is `workers/TerrainWorker.ts`, which never calls either.

This plan closes the **remaining wiring gaps**. It deliberately does not rebuild
the parts that already work.

### Corrections to the earlier analysis (load-bearing)

1. **AP-1: `damage` must NOT be zeroed.** The earlier note said "`physical`
   replaces `damage`, so set `damage: 0`". That is true only on the client
   `HealthSystem.applyDamage` path. The server reads
   `getAuthoritativeWeaponRule().damage = definition.damage * pellets`
   (`weapons.ts:1434`) and **never reads `physical`**
   (`GameplayCommands.ts:399` and `:455`). Setting `damage: 0` would make every
   server hit deal 0. The correct invariant is
   **`definition.damage === physicalTotal(definition.physical)`** per pellet.
2. **AP-2: do not resurrect `CombatSystemOrchestrator` /
   `CombatExecutionEngine`.** Both have zero construction sites outside their own
   files. The living path is `WeaponSystem.fireHitscan`. Wiring the orchestrator
   would be the "two builders of one mapping" trap from AGENTS.md §3.
3. **AP-3: continuous zoom already exists and is wired**
   (`UnifiedCameraSystem.boomDistance`/`zoomBlendRate`, `adjustCameraBoom` called
   from `RuntimeAuxiliaryAssembly.ts:1052/1056`). Do not add a second boom. The
   remaining defect is `setTerrainHeightProvider(() => 0)` and a duplicate
   hardcoded boom in the first-person helper.
4. **AP-4: burst bloom is deliberate, not a bug.** `CrosshairSpread` uses
   `max(decayed, firing)` on purpose (docblock: recoil is already an impulse;
   summing double-counts). The real defect is that the reticle ignores the
   weapon's authored `stats.spread`, so an 8-pellet shotgun shows a tight cone
   over a wide one.
5. **AP-5: `terrainVertexColoring.ts` is not the live path.** It is used only by
   `StreamedTerrain` (cinematic). The live terrain colour is computed in
   `client/src/workers/TerrainWorker.ts` and assembled by
   `AureliaFrontierWorldBuilder.terrain.ts`.

### Decisions locked with the user

- Scope: **all five** work packages.
- AP-2: **client + server** (authoritative status).
- AP-5: **live terrain colour path** (the worker), not the cinematic shader path.
- AP-1: **planned here, applied by the lead** (shared-contracts is lead-only).

---

## AP-1 — Weapon physical splits (lead-applied)

**Status: DONE.** `packages/shared-contracts/src/gameplay/weapons.ts` now derives
`physical` from a single `PHYSICAL_CLASS_BY_WEAPON` table instead of copying a
split onto each preset. `WEAPON_PRESET_DATA` is the literal; `WEAPON_PRESETS`
is the enriched export. `test/client/combat/PhysicalDamagePresets.test.ts`
(6/6), client type-check, architecture and doctrine all pass.

### Goal

Give every physical weapon a blunt/pierce/slash split so per-class armour
matters, without desyncing the server's scalar damage.

### Files

- `packages/shared-contracts/src/gameplay/weapons.ts` — `WEAPON_PRESETS`
  (`:146`). **Lead-only.**
- No client change required: `WeaponSystem.fireHitscan` already passes
  `physical: definition.physical` (`WeaponSystem.ts:2068`), and
  `HealthSystem.applyDamage` already resolves it (`HealthSystem.ts:~414`).
- `client/src/2-systems/gameplay/systems/combat/WeaponStatCalculator.ts` — no
  change; `fireHitscan` reads `definition.physical`, not `stats`.

### Implementation

`WEAPON_PRESET_DATA` is the literal preset object (unchanged). A single
`PHYSICAL_CLASS_BY_WEAPON` table classifies each physical weapon, and
`withPhysicalSplit` derives `physical` from it:

```ts
physical: {
  blunt:  cls === 'blunt'  ? def.damage : 0,
  pierce: cls === 'pierce' ? def.damage : 0,
  slash:  cls === 'slash'  ? def.damage : 0,
}
```

`damage` is left untouched, so `damage === physicalTotal(physical)` holds for
every preset and the server's scalar path is unchanged.

| Class | Keys |
|---|---|
| `pierce` | `pistol`, `shotgun`, `smg`, `rifle`, `burstRifle`, `poisonBlowgun`, `revolver`, `machinePistol`, `repeater`, `marksmanRifle`, `scatterGun`, `autoShotgun`, `nailgun`, `jungleCrossbow`, `quetzalBow`, `longbow`, `recurveBow`, `duelingPistol`, `wayfarer_reis`, `dagger`, `knife`, `jadeDagger`, `merchant_dagger` |
| `slash` | `macuahuitl`, `shortsword`, `shortswordDawn`, `longsword`, `bastardSword`, `crownsword`, `runicAxe`, `warScythe`, `glaive`, `halberdEclipse`, `cenoteScythe`, `sunDiscGlaive`, `karambit` |
| `blunt` | `club`, `boneCudgel`, `stoneHammer`, `warHammer`, `soulLanternMace`, `titan_breaker` |
| none (scalar) | `grenadeLauncher`, `debug_fireball`, `flareGun`, `spiritSwarmStaff`, `arcProjector`, `flamethrower`, `plasmaCarbine`, `spiritLantern`, `boneCaster`, `fireStaff`, `warden_stave` |

`shotgun`/`scatterGun`/`autoShotgun` are `pierce` with `pellets > 1`: the split
is **per pellet**, and `getAuthoritativeWeaponRule` scales `damage` by pellets
but leaves `physical` per-pellet because the client fires one `applyDamage` per
pellet.

### Traps

- **`damage: 0` breaks the server** (see correction 1). The server never reads
  `physical`.
- `getAuthoritativeWeaponRule` multiplies `damage` by `pellets` but does **not**
  scale `physical` (`weapons.ts:1434-1438`). A shotgun therefore relies on
  `damage` being the **per-pellet** total; the client fires 8 pellets each
  carrying the same split. Keep the split per-pellet.
- Do not add a client-side "enrichment" table. That is a second owner of the
  weapon→damage-class mapping.
- Do not touch `PhysicalDamage.ts` or `DamageCalculator.ts`; the formula is
  correct and tested.

### Test

`test/client/combat/PhysicalDamagePresets.test.ts`

- For every key in `WEAPON_PRESETS` with `physical`:
  `physicalTotal(physical) === damage` (the server-parity invariant).
- `resolvePhysicalDamage(split, { flat: {pierce: 0, ...}, percent: {...} }).final
  === physicalTotal(split)` with an empty armour profile.
- A `slash` preset against a `slash`-flat profile deals less than against a
  `pierce`-flat profile (the per-class split is real).
- A non-physical preset (e.g. `grenadeLauncher`) is asserted to have
  `physical === undefined`, so the scalar path cannot be silently shadowed.

---

## AP-2 — Hit-zone limb slow (client + server)

### Goal

A `limb` hit applies `hit_zone_limb_slow` (MoveSpeed ×0.75 for 4 s) on both the
client prediction path and the server authority, from one shared zone rule.

**Status: DONE (client + server).** `npm run type-check`,
`npm run validate:architecture`, `npm run validate:doctrine`,
`test/client/combat/HitZoneStatusWiring.test.ts` (6/6) and
`test/server/HitZoneSlow.test.ts` (9/9) all pass. The server suite's 10
failures are pre-existing (`AuthRoutes` / `ServerEndToEndLoop`) and unchanged by
this work.

### Files

**Client**

- `client/src/2-systems/gameplay/systems/gas/data/effects.ts` — add the
  `hit_zone_limb_slow` template (`MoveSpeed` `MultiplyTotal` `0.75`,
  `duration: 4`, tags `['Slowed', 'LimbCrippled']`). It must exist as a GAS
  template because `AbilitySystem.applyEffect` validates
  `registry.getEffect(effectId)` and returns `false` otherwise
  (`AbilitySystem.ts:781`).
- `client/src/2-systems/gameplay/systems/combat/WeaponSystemTypes.ts` — add a
  `ZoneStatusSink` type and a setter slot, mirroring
  `HitLocationResolver` (`WeaponSystem.ts:234/450`).
- `client/src/2-systems/gameplay/systems/combat/WeaponSystem.ts` — in
  `fireHitscan`, after `applyDamage` and before/with the `hitCallbacks`, call
  `this.zoneStatusSink?.(resolved.entityId, zone, playerId)` only when
  `zone.status` is non-null. Read `zone` from the existing
  `resolveHitLocationEffect(hitLocation)` (`:2067`); do not re-classify.
- `client/src/4-runtime/runtime/RuntimeAuxiliaryAssembly.ts` — bind the port
  next to `setHitLocationResolver` (`:952`):
  `weaponSystem.setZoneStatusSink((targetId, zone) => { if (zone.status) this.abilitySystem.applyEffect(targetId, zone.status.id, sourceId, 1); })`.
  `RuntimeAuxiliaryAssembly` is layer 4 and may import both `WeaponSystem`
  (2-systems) and `AbilitySystem` (2-systems/gas); `WeaponSystem` may not import
  `AbilitySystem` directly (layer arrow points up).

**Server** — implemented with a server-local classifier + parity test rather than
a shared-contracts move, because `packages/shared-contracts/**` is lead-only. The
client's real classifier is
`classifyHitLocation(hitY, minY, maxY)` with 0.75 / 0.25 bands (NOT
`(y, feetY, standingHeight)` with 0.8 / 0.35 — that was an earlier misread).

- `server/src/rules/hitLocation.ts` — NEW. A pure mirror of the client's
  `classifyHitLocation(hitY, minY, maxY)` with the 0.75 / 0.25 bands. The
  docblock says why the duplication exists and which test pins it.
- `server/src/rules/AbilityRules.ts` — `status_slowed` added to
  `MovementStatusId` and `MOVEMENT_STATUS_DURATIONS_MS` (4000 ms).
- `server/src/gameplay/StatusRuntime.ts` — `case 'status_slowed'` →
  `Math.min(speedMultiplier, 0.75)` (a third tier, not a reuse of
  `status_chilled`).
- `server/src/session/combatValidationRuntime.ts` — `resolveRayHitLocation()`
  re-reads the target's authoritative capsule position, finds the ray's
  closest approach to the capsule axis in XZ, and classifies the Y. Returns
  null for a dead/missing target.
- `server/src/gameplay/GameplayCommands.ts` — after `validateHitscan` returns a
  `hitId`, resolves the zone and calls `applyMovementStatus(hitId,
  'status_slowed', actor.id)` only for `limb`. Both are optional ports, so a
  session that wires neither keeps the scalar path.
- `server/src/core/GameSession.ts` — implements both ports from the same history
  frame the hit test used.

**Known remaining parity gap:** the server's scalar `rule.damage` does NOT yet
carry the client's 0.65× limb multiplier. This work wires the STATUS half only;
the damage half is a separate work package.

### Traps

- **Do not call `CombatExecutionEngine` or `CombatSystemOrchestrator`.** No
  construction site exists; adding one is the "constructed vs wired" trap.
- **Do not use `status_chilled`** (0.5, `Crowd Control`) for a limb hit. The
  kernel table specifies 0.75 and `LimbCrippled`; `status_slowed` is the
  matching template. Using `status_chilled` turns a leg shot into a CC.
- **One zone source.** The client reads `EntityHitLocation` from the rendered
  bounds; the server reads the capsule from the authoritative position. Both
  call the same `classifyHitLocation`. Do not add a second band table.
- **`applyPlayerDamage` is generic** (PvP, abilities, mobs). Apply the zone
  status from `GameplayCommands` where a hitscan hit is known, not inside
  `applyPlayerDamage`.
- **`PlayerMovementStatus.statusId` is typed**; adding `status_slowed` to the
  union is required or the server will not compile.

### Test

`test/client/combat/HitZoneStatusWiring.test.ts`

- `WeaponSystem.fireHitscan` with a `limb`-returning hit-location resolver
  produces exactly one `zoneStatusSink` call with `hit_zone_limb_slow`.
- A `head` hit produces zero calls.
- A `null` resolver (torso default) produces zero calls and does not throw.
- An unbound sink (null) is a no-op.

`test/server/HitZoneSlow.test.ts` — 9 cases, all passing:

- The server and client classifiers agree across a 101-point sweep of a
  standing capsule (the parity test that makes the duplication safe).
- Boundary assertions at `minY + height * 0.75` (head) and
  `minY + height * 0.25` (limb), plus a degenerate capsule → torso on both.
- `resolveRayHitLocation` returns `head` / `torso` / `limb` for rays at 90% /
  50% / 20% of the capsule, and `null` for a dead or missing target.
- `refreshPlayerStatusMovementModifier` reports `0.75` while `status_slowed` is
  active and clears it after expiry.
- `MOVEMENT_STATUS_DURATIONS_MS.status_slowed` equals the client template's
  `duration * 1000`.

Mutation-check: deleting the `zoneStatusSink` call fails the first test; deleting
the `status_slowed` case fails the modifier test.

---

## AP-3 — Continuous camera boom (finish the existing path)

**Status: DONE.** `npm --prefix client run type-check` and
`test/client/CameraEyeHeight.test.ts` (6/6) +
`UnifiedCameraSystem.smoothZoom.test.ts` (10/10) pass. The boom distance is now
optional on `CameraSyncContext` (defaulting to `THIRD_PERSON_BOOM_DISTANCE`), the
coordinator passes the settings value, and the camera terrain provider reads
`TerrainHeightProvider.sample` instead of a constant 0.

### Goal

Remove the last hardcoded boom and give the third-person camera the real terrain
height, so the smooth zoom does not clip the ground.

### Files

- `client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorCameraSync.ts`
  — `CameraSyncContext` add `cameraBoomDistance: number`; the third-person
  branch (`:266-271`) uses it instead of `THIRD_PERSON_BOOM_DISTANCE`. Keep
  `THIRD_PERSON_BOOM_HEIGHT`.
- `client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator.ts`
  — pass `cameraBoomDistance: loadSettingsState().cameraBoomDistance` in the
  helper call (`:1859`) and in `syncPlayControllerToLocalRotation` (`:1880`).
- `client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator.ts:~627`
  — replace `this.unifiedCameraSystem.setTerrainHeightProvider(() => 0)` with a
  provider that samples the active level's ground. Reuse the same function the
  respawn/ground code uses (`getAureliaTerrainHeight` for Aurelia,
  `editorTerrainHeight` for the editor, etc.); fall back to `() => 0` only when
  no level is loaded.
- No change to `UnifiedCameraSystem` — it already implements the smooth zoom.

### Traps

- **Do not derive `cameraMode` from the boom distance.** `cameraMode` is an
  intent (avatar visibility, viewmodel) and stays owned by settings / game mode.
- **`playerFeetY` is the only correct basis**
  (`position.y - PLAYER_STANDING_HALF_HEIGHT`). A second boom computed from
  `position.y` is the 1 m hover bug from AGENTS.md §3.
- **The terrain provider must be the same one the ground uses.** A provider that
  returns 0 on elevated terrain lets the camera sink; the existing
  `cameraTerrainClearance` (0.5 m) only helps if the height is real.
- `test/client/CameraEyeHeight.test.ts` calls the helper directly and pins the
  third-person branch. Update its context with `cameraBoomDistance`; do not
  delete the branch.

### Test

`test/client/CameraZoomBlend.test.ts` (or extend
`test/client/engine/camera/UnifiedCameraSystem.smoothZoom.test.ts`)

- With `cameraBoomDistance = 4`, the helper places the camera 4 m behind the
  pivot along the view rotation.
- With `0.5`, it places it 0.5 m behind; the position is monotonic between.
- The terrain-clearance clamp keeps the camera at or above
  `terrainHeight + 0.5` for an elevated provider in all three cases.
- The first-person branch is unchanged.

---

## AP-4 — Reticle shows the real cone (feel)

**Status: DONE.** `test/client/engine/runtime/CrosshairSpreadCone.test.ts` (10/10)
+ `HUDSystemCrosshair.spread.test.ts` (3/3) + client type-check pass. The
authored cone is added on top of the clamped dynamic gap (so `maxGap` caps the
bloom, not the weapon's authored cone), and the runtime publishes only the
remainder to `WeaponSystem`. A new `WeaponSystem.getEquippedSpread()` is the
single source for the authored value.

### Goal

The HUD reticle and the weapon cone agree for multi-pellet weapons. The dynamic
cone already matches; the authored `stats.spread` does not reach the reticle.

### Files

- `client/src/2-systems/gameplay/systems/feel/CrosshairSpread.ts` —
  `CrosshairSpreadInput` add `authoredSpreadRadians: number`. In
  `advanceCrosshairSpread`, convert it to px
  (`authoredSpreadRadians / CROSSHAIR_GAP_TO_RADIANS`) and add it to `gapPx`
  before clamping. `spreadRadians` then already includes the authored cone.
- `client/src/4-runtime/runtime/RuntimeAuxiliaryAssembly.ts` (~`:1216-1228`) —
  pass `authoredSpreadRadians: currentWeaponStats.spread`, and publish only the
  dynamic remainder:
  `weaponSystem.setDynamicSpread(Math.max(0, spread.spreadRadians - authoredSpreadRadians))`.
  This keeps the weapon adding its own `stats.spread` exactly once.
- `client/src/4-runtime/runtime/RuntimeAuxiliaryAssembly.ts` — when the game
  mode is `rts` (`getControllerGameModeHelper() === 'rts'`), publish
  `planarSpeed01: 0` and a dynamic spread of 0; the RTS camera has no local
  capsule and the crosshair is hidden.

### Traps

- **One number, two consumers.** Do not compute a second gap for the HUD and a
  second cone for the weapon. `spreadRadians` is derived from `gapPx` in one
  place.
- **Do not change `max(decayed, firing)` to a sum.** It is documented as
  deliberate; summing double-counts a single shot. Burst bloom staying high is
  correct.
- **`planarSpeed01` must be 0 in RTS.** `getLocalResolvedMovementState()` is the
  local capsule, not the RTS camera.
- `spreadRadians` is added to `stats.spread` in `WeaponSystem.fireHitscan`
  (`:1999`). If the runtime also includes `stats.spread` in the published value,
  the cone doubles. Publish the **remainder** only.

### Test

`test/client/feel/CrosshairSpread.test.ts`

- Identical input ⇒ identical `gapPx` and `spreadRadians` (determinism).
- With `authoredSpreadRadians = 0.09` (shotgun), `gapPx` is larger than with
  `0.01` (pistol) at rest, and `spreadRadians === 0.09` at rest.
- With `planarSpeed01 = 0` and `firing = 0`, `gapPx === baseGap` for a zero
  authored spread.
- `dynamicSpreadRadiansForGap(gapPx) === authoredSpreadRadians` at rest (the
  remainder published to the weapon is 0).
- `bloomDecay` is exponential: the same `dt` sequence gives the same bloom
  regardless of frame count.

Mutation-check: removing the authored term fails the shotgun-vs-pistol case;
publishing the full `spreadRadians` instead of the remainder fails the
double-count assertion.

---

## AP-5 — Biome climate in the live terrain colour (worker)

**Status: DONE.** `getAureliaClimateAt` is in shared-contracts;
`client/src/workers/terrainColor.ts` is a new pure colour module used by
`TerrainWorker.ts`; `test/client/procedural/TerrainClimateColor.test.ts`
(4/4) and client type-check pass. `type-check:worker` still reports the same
four pre-existing errors (`TerrainWorkerClient.ts` unused local, `weapons.ts`
exactOptionalPropertyTypes, two unused re-exports) — none in the new code.

### Goal

The live Aurelia terrain colour responds to temperature and moisture, not just
height/slope/forest/road. Reuse the existing `resolveBiomeWeights` math.

### Files

- `packages/shared-contracts/src/spatial/aurelia-terrain.ts` — add
  `getAureliaClimateAt(x, z): { temperature: number; moisture: number }`,
  deterministic and in the same noise family as `getAureliaSurfaceHeight`.
  **Lead-only** (new function, no existing behaviour changed).
- `packages/shared-contracts/src/gameplay/` — move the pure
  `resolveBiomeWeights` / `BiomeWeights` / `BiomeClimate` here (new file
  `biome-interpolation.ts`) and re-export from
  `client/src/1-kernel/procedural/BiomeInterpolation.ts`. **Lead-only.** This is
  what lets the worker and the main thread share one formula.
- `client/src/workers/TerrainWorker.ts` — import
  `getAureliaClimateAt` and `resolveBiomeWeights`; in the vertex loop
  (`:187-223`) replace the height-only grass/dirt/rock/snow lerps with the four
  climate weights, then keep the existing overlays (forest floor, meadow, shore
  sand, seabed, road dirt, noise jitter) on top.
- No change to `TerrainWorkerClient.ts` (it only assembles buffers).
- No change to `BiomeBlendShader.ts`, `TerrainChunkRenderer.ts` or
  `StreamedTerrain.ts`; those are the cinematic path.

### Traps

- **The worker has no DOM and a strict tsconfig**
  (`tsconfig.worker.json`, `lib: ["ES2020", "WebWorker"]`, `types: []`). Both
  imports must be pure. Verify with
  `npm --prefix client run type-check:worker`.
- **Do not import `aurelia-terrain.ts`'s height function into the worker and
  recompute a second height.** Use `getAureliaSurfaceHeight` (already imported)
  and add climate beside it.
- **Do not use `fbm` from `aurelia-terrain.ts` for climate.** The doctrine notes
  `fbm` is a different function from `WorldSeedGenerator.noise2D`; a second
  height/climate source is the drift the shared function exists to prevent.
- **Do not wire `BiomeBlendShader.setClimate` as part of this AP.** It is
  cinematic-only and would not change what a player sees in a match.
- The worker caches chunks by `(chunkX, chunkZ)`; a climate change must not
  invalidate the cache key unless the climate is part of the key. It is a pure
  function of `(x, z)`, so the existing key remains correct.

### Test

`test/client/procedural/BiomeNoiseInterpolation.test.ts` (or extend
`test/kernel/BiomeInterpolation.test.ts`)

- Two points with the same height but different `(temperature, moisture)` produce
  different `resolveBiomeWeights` outputs (the climate is not height-derived).
- A `temperature` gradient 0→1 over 100 m produces monotonically increasing
  snow weight.
- `elevation` alone (same climate) produces identical weights.
- `TerrainWorker` chunk output: a cold chunk has a higher snow-colour
  contribution than a warm chunk at the same height. (Build the chunk through
  the worker's exported pure builder if one exists; otherwise assert the shared
  function and add a worker-level integration test.)

Mutation-check: replacing `resolveBiomeWeights` with a constant fails the
gradient test; removing the climate call from the worker fails the cold-vs-warm
chunk test.

---

## AP-6 — Server-authoritative zone damage and per-class armour

**Status: DONE.** The dead half of the combat chain is wired.

### What was dead

1. **Per-class armour had no producer.** `HealthSystem.setPhysicalArmor` was
   called only from tests; `HealthConfig.physicalArmor` was never passed, so
   every entity had `emptyPhysicalArmor()` and AP-1's split was a no-op for
   mitigation.
2. **The hit-zone damage multiplier was never applied.** `HealthSystem` recorded
   `hitLocation` on the event but never multiplied; the 1.75×/0.65× table was
   read only by the unreferenced `CombatExecutionEngine`.
3. **The server did neither.** `applyPlayerDamage` used scalar `damageReduction`
   only.

### Changes

- `packages/shared-contracts/src/gameplay/physical-damage.ts` — NEW. The pure
  resolver moved out of the client kernel so both sides share one formula.
  `client/src/1-kernel/gameplay/PhysicalDamage.ts` is now a named re-export
  shell (every existing import is unchanged).
- `packages/shared-contracts/src/gameplay/entity.ts` — `PlayerState.physicalArmor?`
  (server-local, optional, absent = no armour).
- `client/.../HealthSystem.ts` — `applyDamage` scales the packet by
  `resolveHitLocationEffect(hitLocation).damageMultiplier` before resolving
  armour, on both the split and scalar paths.
- `server/src/rules/hitLocation.ts` — `hitZoneDamageMultiplier(zone)`, mirroring
  the client table.
- `server/src/session/playerLifecycleRuntime.ts` — `applyPlayerDamage` accepts
  `hitLocation` + `physical`; resolves the zone multiplier and the per-class
  split against `player.physicalArmor`.
- `server/src/gameplay/GameplayCommands.ts` — the hitscan path resolves the zone
  once and passes `{ hitLocation, physical }` to `applyDamage`; the same zone
  drives the limb slow.
- `server/src/core/GameSession.ts` — forwards the damage context.
- `server/src/gameplay/LegacySessionActions.ts` — the legacy port accepts the
  optional context.

### Tests

- `test/client/HealthSystem.physicalDamage.test.ts` — head 1.75×, limb 0.65×,
  and a split scaled by the zone.
- `test/server/HitZoneSlow.test.ts` — zone-multiplier parity with the client
  table, `applyPlayerDamage` head/limb, split × zone, and per-class armour.
- Existing `PhysicalDamage.test.ts` and `PhysicalDamagePresets.test.ts` pass
  through the re-export shell.

### Mob path

The server's mob damage now applies the zone multiplier too:
`_raycastFrontierMobs` resolves the hit point against the mob's authoritative
feet position and the archetype's `halfExtents`, and `GameplayCommands` scales
`damageFrontierMob` with the same `scaleDamageByZone` helper. The client's
prediction and the server's authority therefore agree on head/limb for mobs as
well as players.

### Armour data + client replication (AP-7)

The table is now populated end to end:

- `FRONTIER_PHYSICAL_ARMOR` in `frontier-archetypes.ts` — one profile per
  archetype, each averaged to the scalar `vitals.armor` so the split
  REDISTRIBUTES rather than rebalances.
- `applyPlayerArchetypeState` sets `player.physicalArmor` next to
  `damageReduction`; `resetPlayerRuntimeState` calls it, so respawn re-applies.
- `GameSession._toEntityState` sends `physicalArmor` on the wire.
- `MultiplayerClient` / `MultiplayerRuntimeCoordinator` receive it into
  `ReplicatedPlayerState`; the coordinator also pushes it to
  `HealthSystem.setPhysicalArmor` on the same presence test.
- `sanitizePhysicalArmor` validates the wire profile; a malformed one degrades
  to no armour (the scalar path), never to NaN.

Tests: `FrontierPhysicalArmor`, `ReplicatedPlayerState.physicalArmor`,
`PlayerPhysicalArmor`.

### Known remaining gap

- The client's `HealthSystem` receives the profile only when a snapshot carries
  it. If a component is registered after the snapshot, the next snapshot fills
  it in; the spawn-time loadout does not carry `frontierArchetypeId`, so there
  is a one-snapshot window with empty armour. Harmless, but not zero.

---

## Sequencing & dependencies

**Done:** AP-1 (lead-applied), AP-2 (client + server), AP-3, AP-4, AP-5, AP-6, AP-7 (armour data + client replication).

1. **AP-2 shared move first** (client zone classifier → shared-contracts). AP-2
   server depends on it. AP-1 is independent.
2. **AP-1 (lead) and AP-2 (client+server) in parallel** — AP-1 touches
   `weapons.ts`, AP-2 touches `AbilityRules.ts`/`StatusRuntime.ts` and the
   client combat files. Disjoint except the shared-contracts directory; the lead
   merges.
3. **AP-3 and AP-4** are independent of 1–2 and of each other. They can run in
   parallel with AP-2.
4. **AP-5** is independent; it touches the worker and (lead) shared-contracts
   `aurelia-terrain.ts`. Run last if the shared-contracts merge window is
   contended.

Suggested order for a single worker: **AP-2 client → AP-2 server → AP-4 → AP-3 →
AP-5**, with AP-1 queued for the lead. The first four are complete; AP-5 and AP-1
remain.

## Validation

Run from the repo root:

```
npm run type-check
npm run validate:architecture
npm run validate:doctrine
npm --prefix client run type-check:worker
npx vitest run --config test/vitest.config.ts test/client/combat/PhysicalDamagePresets.test.ts
npx vitest run --config test/vitest.config.ts test/client/combat/HitZoneStatusWiring.test.ts
npx vitest run --config test/vitest.config.ts test/server/HitZoneSlow.test.ts
npx vitest run --config test/vitest.config.ts test/client/CameraZoomBlend.test.ts
npx vitest run --config test/vitest.config.ts test/client/feel/CrosshairSpread.test.ts
npx vitest run --config test/vitest.config.ts test/client/procedural/BiomeNoiseInterpolation.test.ts
```

Also re-run the suites that pin the touched code:

```
npx vitest run --config test/vitest.config.ts test/client/CameraEyeHeight.test.ts
npx vitest run --config test/vitest.config.ts test/client/engine/camera/UnifiedCameraSystem.smoothZoom.test.ts
npx vitest run --config test/vitest.config.ts test/kernel/BiomeInterpolation.test.ts
npx vitest run --config test/vitest.config.ts test/client/engine/runtime/EntityHitLocation.test.ts
```

Every new suite must be mutation-checked: reintroduce the defect and confirm the
suite fails. A suite that cannot fail is worse than no suite (AGENTS.md §3).

## Out of scope

- Per-class armour on the server. AP-1 keeps the server's scalar
  `damageReduction`; making the server authoritative per-class requires a
  player `physicalArmor` profile and is a separate work package.
- `CombatSystemOrchestrator` / `CombatExecutionEngine` wiring. They remain
  unreferenced; do not "fix" them here.
- The cinematic terrain path (`BiomeBlendShader` / `TerrainChunkRenderer` /
  `StreamedTerrain`). It is a separate, explicitly unwired assembly.
- Any change to `PhysicalDamage.ts`, `DamageCalculator.ts` or
  `HitLocationEffects.ts`'s formulas — they are correct and tested.