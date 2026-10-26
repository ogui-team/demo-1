# Drift Bomb Gamemode — Level-Up Plan

Goal: integrate CS:GO-inspired defuse/tether/drift/audio/beam mechanics into the existing client-side Drift Bomb gamemode, preserving determinism and existing tests.

## Scope & constraints
- Drift Bomb is client-authoritative (offline). "Server" = EngineController/local authority; no server-side drift bomb exists. Treat EngineController as authority; keep frame-indexed determinism.
- Keep existing phase strings (`buy_phase`, `action_phase`, …) and public APIs intact; add derived mappings/helpers rather than renames.
- All new pure logic lives in `client/src/4-runtime/gameplay/modes/` and is unit-tested under `test/client/gameplay/`.
- Do not widen layer imports; pure modules have no engine imports.

## Phase A — Pure logic modules (new files, no wiring)

1. `DriftBombDefusalValidation.ts`
   - `interface DefusalContext { bombPos, playerPos, playerEyePos, playerForward, inputs, maxTetherDist, bombHeight? }`
   - `interface DefusalCollisionWorld { raycast(origin, target): {entity: string|null} | null }`
   - `validateDefusalStep(ctx, world): boolean` per user snippet (IN_USE bit 1<<5, tether dist², facing dot ≥0.5, LOS raycast).
   - LOS target uses WorldSpaceCenter: `target = bombPos + (bombHeight ?? 0.6)*0.5` on Y to avoid floor-graze false positives.
   - Raycast hit semantics: pass if `hit === null` OR `hit.entity === 'bomb'`; fail only if `hit !== null && hit.entity !== null && hit.entity !== 'bomb'`.
   - Normalize direction vectors before dot product (playerForward and toBomb).
   - Also abort if `inputs & IN_ATTACK` (left-click fires) per CS:GO.
   - Plain `{x,y,z}` objects (not THREE) to match existing pure modules.

2. `DriftBombTether.ts`
   - `calculateTetherPull(bombPos, playerPos, playerVel, tetherRestLength, stiffness=8, damping=1.5, bombVel?): {x,y,z}` per snippet.
   - Zero-distance guard: if currentDist < 1e-4 return {0,0,0}.
   - Relative damping: accept optional `bombVel` (default 0); damping uses relative velocity `playerVel - bombVel` dotted with direction.
   - Clamp `totalPullScalar` to ≥0.

3. `DriftBombDriftPhysics.ts`
   - `stepDriftingBomb(pos, vel, dt, world, radius=0.4): void` per snippet (friction 0.985 pow dt*64, sweepSphere, elastic bounce restitution 0.75).
   - Add sv_stopspeed deadband: Source-style linear friction drop; if speed magnitude < 0.05, snap vel to (0,0,0) so bomb settles.
   - `interface DriftSweepWorld { sweepSphere(pos, radius, movement): {hit, fraction, normal} }`

4. `BombAudioController.ts`
   - Class with `TOTAL_TIME=40`, `update(currentTime, blowTime)` returning `{triggeredBeep, interval, pitch, milestone?}` where milestone ∈ 'TEN_SEC_WARNING'|'FIVE_SEC_WARNING'|'IMMINENT_DETONATION' when crossing 10s/5s thresholds.
   - Milestones edge-triggered via `fired10s`/`fired5s` flags (fire once per plant cycle). Exponential beep curve per snippet.

5. `DriftBombTetherBeam.ts` (client visual helper, pure math)
   - `computeBeamPoints(playerHand, bombPos, restLength, time, segments): {x,y,z}[]` implementing sine sag formula with slack/taut modes:
     - slack (currentDist < restLength): droop subtracts along -Y: `point.y -= sin(tπ)*(restLength-currentDist)*0.4`
     - taut (currentDist >= restLength): micro-jitter `sin(tπ*4 + time*30)*min((currentDist-restLength)*0.05, 0.04)` subtracted along -Y
   - Engine up axis is +Y (gravity -Y).

Tests: add `test/client/gameplay/DriftBombDefusalValidation.test.ts`, `DriftBombTether.test.ts`, `DriftBombDriftPhysics.test.ts`, `BombAudioController.test.ts`, `DriftBombTetherBeam.test.ts` (mutation-checked).

## Phase B — Wire defusal validation
- Extend `DriftBombDefuseMechanic`:
  - Constructor accepts optional `collisionWorld?: DefusalCollisionWorld`, `defuseKit?: boolean`.
  - Kit perks: longer tether (`tetherRadiusMeters * (kit ? 1.5 : 1)`), and (via round timer) 5s vs 10s defuse handled by round manager defuse duration config.
  - `updateDefuse` gains optional trailing params `inputs`, `playerForward`, `playerEyePos`; when provided, call `validateDefusalStep`; on false → interrupt with reason `los`/`facing`/`tether`/`attack` (extend `interruptReason` union).
  - Also abort if `inputs & IN_ATTACK`.
  - Keep existing 6-arg calls working (defaults: inputs=IN_USE, forward toward bomb, eyePos=defuserPos).
- `DriftBombRoundManager`: add `getRoundStateTag()` mapping to `PRE_ROUND|ACTIVE|BOMB_ARMED|ROUND_END` for the checklist; keep `phase` strings.
- Validation: `npm run type-check`, existing DriftBomb tests still green.

## Phase C — Tether pull during defuse
- In `DriftBombLocalController.update`, when phase==='defusing' and defuser is local, compute pull via `calculateTetherPull(bombPos, playerPos, currentVel, tetherRestLength)` and apply as an external force (NOT velocity override):
  - `physicsSystem.applyForce(defuserId, pull)` each frame. PhysicsSystem accumulates into body.force and clears per step, so WASD velocity is preserved (Source m_vecBaseVelocity semantics).
  - Resting length = tetherRadius * 0.6; stiffness/damping tuned.
- Teleport/debug unaffected.

## Phase D — Drift physics integration
- `DriftBombBombController.updateDriftPosition` gains optional `world?: DriftSweepWorld` + `dt`; when provided, run `stepDriftingBomb` between waypoints instead of pure lerp; otherwise keep lerp (determinism tests pass unchanged).
- `DriftBombLocalController.syncBombPresentation` passes physics world + dt when available.

## Phase E — Audio beep curve
- `DriftBombLocalController` owns a `BombAudioController`; in `update`, when bomb planted/drifting/defusing, call `audio.update(now, blowTime)`; on beep trigger, play via AudioEngine if present (graceful no-op otherwise).

## Phase F — Tether beam visual
- In `DriftBombLocalController`, when defusing, allocate `THREE.Line` + `BufferGeometry` + `Float32Array(16*3)` once on defuse start; each frame mutate via `setXYZ` and set `needsUpdate=true`; dispose only on exit/teardown. Follow disposal ownership: dispose material+geometry; do NOT dispose shared resources.

## Phase G — Defuse kit + round state (config)
- Add `defuse_kit` utility item to `DRIFT_BOMB_BUY_ITEMS` (cost ~200, single purchase, `canMultiPurchase: false`); catalog row named `defuse_kit` (passive gear, no `weapon_` prefix).
- `defuseKit` flag flows from player loadout/utility into `DriftBombDefuseMechanic` constructor.
- `DriftBombRoundManager`: add `getRoundStateTag()` mapping to `PRE_ROUND|ACTIVE|BOMB_ARMED|ROUND_END` (buy_phase/idle→PRE_ROUND, action_phase→ACTIVE, planting/drifting/defusing→BOMB_ARMED, round_end→ROUND_END).

## Weapons / buy pool (answer to open question)
- Reuse existing `DRIFT_BOMB_BUY_ITEMS` curated pool (pistols, rifles/SMGs/shotguns, utility spells/explosives incl. debug_fireball, spiritLantern, grenadeLauncher). No new weapons required for this level-up.
- Defuse kit added as a utility item (Phase G). Spells already present cover "guns and spells".
- If additional spells desired, add to utility category following existing pattern; ensure catalog row exists.

## Validation
- `npm run type-check`
- `npm run validate:architecture`
- `npx vitest run --config test/vitest.config.ts test/client/gameplay/DriftBomb*.test.ts test/client/runtime/DriftBombDeterminism.test.ts`

## Risks
- Changing `updateDefuse` signature must keep 6-arg callers working.
- Drift physics replacing lerp could break determinism tests; keep lerp fallback.
- Beam disposal must not dispose shared sprite geometry (per doctrine).
- Audio context may be locked; guard with try/catch.

## Open questions
- Resolved: IN_USE continuous bit check + IN_ATTACK abort.
- Resolved: defuse_kit utility item.
- Remaining: confirm `defuse_kit` catalog row exists in itemCatalog.ts (passive gear naming).
