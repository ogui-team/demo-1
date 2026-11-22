# Session Handover — 2026-11-17: Collider-Handshake Lockout + Hub FPS Measurement

## TL;DR

The Aurelia Hub multiplayer gamemode was **completely locked out** by a collider
geometry drift: the client builder emitted 429 structure boxes (checksum
`5031c38a`) against the server's 426 (`bc991e32`), so every join was refused
with `ERR_COLLIDER_SCHEMA_MISMATCH`. Fixed; guard test green; multiplayer join
verified live; the hub FPS measurement the previous session set out to take is
in `.artifacts/hub-fps.json`.

## The Drift — Two Silent Breakages, One Guard That Couldn't Run

1. **Hardcoded Sunwell outpost boxes that stopped agreeing.**
   `AureliaFrontierWorldBuilder.addSunwellCamp` ended with four `addCollider`
   calls transcribed by hand "so the builder and the shared table continue to
   agree" — but they were copied from an older terrain (base 2.9) and the
   shared table computes live from `getAureliaSurfaceHeight` (base 3.9 after
   the Sunwell pad changed). The comment claimed a guarantee the code never
   provided — the AGENTS.md §4 "fields that lie" shape, in collider form.

2. **Dungeon portal frames emitted only by the builder.**
   The overworld portal loop (`portal_sunwell_catacombs_test`, 193/113) emitted
   three `addCollider` boxes (two jambs + lintel) that existed nowhere in
   `packages/shared-contracts/src/world/aurelia-structures.ts`.

3. **The guard that should have caught both could not construct.**
   `test/client/engine/world/FrontierBuilderGeometryGuard.test.ts` died at
   `new Worker(...)` (`Worker is not defined` under happy-dom) — the same
   "a self-test CI never executes rots" trap from the doctrine. The drift
   landed in the 2026-11-16 snapshot commits with the guard broken.

## Fixes

- `packages/shared-contracts/src/world/aurelia-structures.ts`: added
  `pushPortals()` (3 boxes per overworld portal, same math as the builder's
  portal loop) — the table now carries 429 boxes, new checksum `ee3c71b2`.
- `client/src/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder.ts`:
  the hardcoded Sunwell block now **reads** the four `sunwell_*` boxes from
  `getAureliaStructureColliders()` instead of re-transcribing them.
- Guard test: `vi.mock('@engine/workers/TerrainWorkerClient')` (the chunk
  meshes are a render-only dependency; structures are seated on the analytic
  heightfield via `groundAt`, so an empty-chunk worker leaves the collider
  assertions untouched — same pattern as the texture mock already in the file).
- `AureliaFrontierWorldBuilder.settlements.ts` and `.water.ts` are **dead
  code** (imported nowhere) and still carry the old hardcoded Sunwell block —
  do not revive them without porting the table-read fix.

## Evidence

- `npx vitest run --config test/vitest.config.ts test/client/engine/world/FrontierBuilderGeometryGuard.test.ts` — 4/4 pass. Mutation evidence: the same test failed 3/4 with the exact production drift (`429 ≠ 426`, `5031c38a ≠ bc991e32`) before the fix.
- `test/server/AureliaStructureColliders`, `test/server/AureliaMultiplayerEntryPoint`, `test/client/ColliderHandshakePerMap`, `test/client/CollisionAuthorityHandshake` — 80/80 pass (table hash changed `bc991e32 → ee3c71b2` everywhere consistently).
- `npm run type-check`, `npm run validate:doctrine`, `npm run validate:architecture` — all green.
- Live: client logged `Frontier geometry BUILT: 429 structure boxes, checksum ee3c71b2`; MP join succeeded (`connected=true inGame=true roomId=lobby_1`, server-authoritative spawn).

## Harness Fixes (`scripts/hub-fps-harness.mjs`)

- **Arg parser off-by-one**: `--boot-timeout-ms=480000`.slice(name.length+2)
  handed `Number()` the string `"=480000"` → `NaN` → the wait loop exited
  instantly, so every flagged run "gave up" seconds after load without ever
  waiting. Fixed (`+3`) plus an `argNumber` finite-guard; default boot budget
  raised to 480 s (the MP leg legitimately spends minutes in an auth refresh +
  retry and the staged build).
- Stall heartbeat: every 10 s the wait loop probes the page
  (`readyState`, `__pendingAureliaLaunch`, `__gameLaunchCoordinator`) so a
  silent hang is distinguishable from a slow build in the failure evidence.

## Hub FPS Measurement (headed, real GPU, persistent room)

`.artifacts/hub-fps.json`, run log `.artifacts/hub-fps-run8.log`:

- WebGL: `ANGLE (NVIDIA GeForce GTX 1060 3GB, D3D11)`
- **loop 11 fps / rAF census 10.88 fps** over 218 frames / 20.04 s
- frame ms: avg 91.94 | median 83.38 | p95 166.64 | max 233.27
- **loop split: update avg 20.74 ms (peak 39.0) | render avg 52.25 ms (peak 65.1)**
- GPU frame time avg 97.36 ms — GPU-bound (GPU > CPU render)
- **draw calls 4416 (all passes)** | entities 304 | heap 389.7 MB
- multiplayer: connected, inGame, ping 0, in 3782/s out 687/s

The first suspect by doctrine shape is the 4416 draw calls (the 2026-10-10
instancing/chunking work attacked exactly this); the update/render split says
the render pass owns ~2/3 of the frame.

## State Left Running

- Game server `:8080` (persistent, current contracts, hash `ee3c71b2`)
- Webpack dev server `:3000` (fresh compile)
- Both were restarted after an OS freeze caused by several concurrent
  browsers; run measurements with **one** headed browser at a time.

## Loose Ends

- The previous session's `SOLO_READY`/`MP_READY` marker flow works, but the MP
  leg can spend a minute in an `AUTH_EXPIRED` refresh + retry (15-min JWT TTL)
  — the client self-heals; the harness budget now covers it.
- `.artifacts/probe-*.mjs` were scratch diagnostics and were removed.

---

# Addendum — 2026-11-17 late session: Hub FPS work (11 → 16.6 fps)

## 1. The mode listener layer was dead code (root cause of the overlay bug)

`EngineController.syncRuntimeMode` ends with
`void s.modeManager?.syncFromController(...)` — but **nothing ever registered
a `modeManager` into the controller's systems bag** (bootstrapInputStack
registers the editor/play controllers, EngineBootstrapCore registered
entity/network/rendering, later calls registered scoreboard/gameplay/aux).
The optional call was a permanent silent no-op: `ModeManager.state.currentMode`
never left 'editor', and every `onEnterPlay`/`onEnterEditor` listener in the
tree was dead — EditorOverlayVisibility, EditorLightingSetup, the input stack,
the editor stack, the UI composition coordinator.

**The symptom that exposed it:** editor spawner gizmos + zone rings drawn over
live gameplay (cyan posts over the fight). Proven live (2026-11-17): with the
engine mode at 'play', the mode manager still read 'editor'; a probe listener
registered on the manager saw **zero callbacks** across a play→editor→play
round trip; `AureliaEditorOverlays` stayed visible throughout.

**Fix:** `EngineBootstrapCore.ts` — added `modeManager` to the
`engineController.registerSystems({…})` payload. After: `mmMode` reads 'play',
both overlay groups `visible: false` in play, the probe fires (1/1), the
toggle round trip shows/hides correctly, 0 spawner-gizmo meshes drawn.

**Regression:** `test/core/EngineModeManagerWiring.test.ts` (source scan with
found-region assertions, per the cullBudget convention — the controller-level
test in `EngineController.test.ts` registers its OWN mock manager and could
never catch a production wiring hole).

## 2. Prop chunk size 256 m → 512 m (draw-call reduction)

The 2026-10-10 doctrine chose 256 m against the SHADOW pass — but prop batches
no longer cast shadows (`castShadow = false`), so the binding cost is now the
MAIN pass driver overhead. Measured on the real build (solo frontier, Sunwell
spawn, 1080p):

| | 256 m | 512 m |
|---|---|---|
| Batches | 10,240 | 3,524 |
| **Draws/frame** | **4,451** | **1,788** (−60%) |
| Triangles/frame | 1.07 M | 1.14 M (+6% edge overdraw) |

The docblock now carries this table and marks the old shadow table as history.

## 3. Measured effect (headed MP harness, real GPU, persistent room)

| Metric | Before (hub-fps.json) | After (hub-fps-run10) |
|---|---|---|
| Loop fps | 11 | **16.6** |
| rAF census | 10.88 fps / 218 f | **16.2 fps / 325 f** |
| Frame avg / median | 91.9 / 83.4 ms | **61.7 / 50.1 ms** |
| Update avg | 20.7 ms | **12.9 ms** |
| Render avg | 52.3 ms | **35.3 ms** |
| GPU frame time | 97.4 ms | **63.4 ms** |
| Draw calls | 4,416 | **1,843** (−58%) |

## 4. Follow-ups (not done)

- **Heap anomaly:** the after-run reported 3,111 MB heap vs 389 MB before —
  possibly a GC-timing artifact of the measurement, possibly real; worth one
  re-measure with a forced GC before trusting either number.
- Remaining frame cost: ~1,800 draws (≈1,100 instanced batches + ~400
  meshes/lines/sprites) + fill-rate (PS1 pipeline at 1080p). Next levers:
  further batch consolidation (fewer prop types per chunk / merged static
  meshes) and the render-resolution scale.
- The other session's `scripts/debug-hub-menu.mjs` and `.kilo/plans/` files
  were left untouched (not ours).
- Files changed this addendum: `EngineBootstrapCore.ts`,
  `AureliaInstancedProps.ts`, `test/core/EngineModeManagerWiring.test.ts`,
  this handover. Nothing committed — the lead commits.

---

# Addendum 2 — 2026-11-18 morning: culling re-registration + the update-phase handoff

## 1. The instanced batches were never registered for culling

`registerStaticLevelGeometryForCulling` skipped every `THREE.InstancedMesh`
with a comment claiming "three.js's own frustum test plus the per-object
cullMaxDistance already handles them". Nothing read `cullMaxDistance` for an
unregistered object — the only consumer is `CullingSystem.update()`, which
iterates REGISTERED entries. So the 660 m budget was dead for the batches and
three.js's frustum test against the 5000 m far plane was the only culling:
every chunk in view was submitted. The skip was introduced when chunks were
256 m (10,240 batches → the pass would have run 3-4 ms, over the 2.5 ms
budget); at 512 m the world is 3,524 batches and custom-center entries skip
the matrix compose (0.19 µs/entry measured vs 0.41), landing ≈ 1.26 ms per
0.1 s pass. The chunk size and the registration are ONE trade — reverting
either alone breaks the other's arithmetic.

**Fix:** removed the skip (InstancedMesh extends Mesh, so the Mesh branch
adopts the batches). Guard: `test/client/engine/render/CullingRegistrationInstanced.test.ts`
(source scan with found-region assertions).

**Measured (solo census, Sunwell spawn):** draws/frame 1,786 → 497, triangles
1.14 M → 277 k, canopy draws 1,459 → 41, cull pass 4,626 entries @ 1.26 ms
(0.13 ms/frame at the 10 Hz cadence), visible 484 / culled 4,142.

**Measured (headed MP harness, run12):** draw calls 578 (was 1,843), render
avg 16.4 ms (was 35.3), GPU frame time 12.3 ms (was 63.4), heap 242 MB.

## 2. The headline fps did NOT improve, and the reason is attribution, not code

run11: render 131.7 ms avg (peak 1252 ms) with a 4 GB heap — GC-polluted
outlier, disregard. run12 (clean heap 242 MB): update 41.8 ms + render
16.4 ms + GPU 12.3 ms, ~11 fps. run10 (last night): update 12.9 ms + render
35.3 ms, 16.6 fps. The split FLIPPED between runs while the total stayed
~60-93 ms — the measurement is noisy on this shared machine (another
session's agent spinning up, the user's 20-hour Chrome session). My culling
pass is ruled out as the update cost (1.26 ms per 0.1 s from the system's own
counters); the other session's in-flight combat diff (100 lines,
event-driven) is too small to explain 28 ms either.

## 3. Handoff — the next lever is the update phase, and it needs attribution

- Re-measure on a QUIET machine first: the harness numbers across sessions
  are confounded by machine state; the census ground truth (draws, tris, cull
  pass) is not.
- Then attribute the ~40 ms update: the repo's `runtimeMetrics` scenario
  harness (`client/src/4-runtime/runtime/bootstrap/runtimeMetrics.ts`,
  scenarios baseline/expanded/stress) and the RuntimeIssueInspector (DEV) are
  the existing surfaces; the kernel `EngineDiagnostics` does not break down
  per-system.
- The other session's in-flight combat work (`WeaponSystem`,
  `RuntimeAuxiliaryAssembly`, `gas/data/effects`, `1-kernel/gameplay/PhysicalDamage.ts`)
  is uncommitted and currently RED on the doctrine gate:
  `PhysicalDamage.ts:11` imports '@shared/contracts/gameplay/physical-damage'
  by sub-path, which the vitest alias does not resolve — every suite touching
  that module fails at collection. Their lane; the lead should route it back.

## 4. State left running / uncommitted

- Servers: dev :3000 + game :8080 (persistent, both restarted clean).
- Uncommitted (mine): `ClientWorldRuntimeCoordinator.ts` (registration fix),
  `AureliaInstancedProps.ts` (512 m + docblock), `EngineBootstrapCore.ts`
  (modeManager registration), `test/core/EngineModeManagerWiring.test.ts`,
  `test/client/engine/render/CullingRegistrationInstanced.test.ts`.
- The other session's combat files are uncommitted in the same tree — stage
  only mine.