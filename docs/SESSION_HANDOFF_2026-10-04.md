# Session Handoff — 2026-10-04 (agent doctrine infrastructure)

Paste everything below the line into a new session. This handoff only covers
what changed today; the standing rules live in `AGENTS.md` at the repo root and
`docs/AGENT_DOCTRINE.md`, both of which supersede anything below.

---

## WHAT LANDED

1. **`AGENTS.md` (repo root)** — the binding constitution, auto-loaded into every
   Kilo session in this repo: layer order, single sources of truth, the
   recurring-bug doctrine, verify-before-you-claim commands, concurrency rules,
   and the four-step loop for turning a silent bug into a gate.
2. **`scripts/validate-agent-doctrine.mjs`** — executable doctrine gate.
   `npm run validate:doctrine` (errors block) / `:strict` (warnings block too).
   Chained into `npm run validate:architecture` as its fourth stage.
   Rules: `child-appearance-collapse` (error), `cumulative-delta-compound`
   (error/warn), `silent-noop-helper-refresh` (error),
   `duplicate-mapping-ownership` (warn), `black-hole-classifier-default`
   (warn). Suppression: `// doctrine-allow` **plus a reason** on the line, or
   `scripts/agent-doctrine-allow.json`.
3. **`test/runtime/AgentDoctrineValidator.test.ts`** — 18 tests. Each rule gets
   the reduced version of the real bug **and** the legitimate case that must
   stay clean. If a rule is ever simplified into uselessness, this fails first.
4. **`docs/AGENT_DOCTRINE.md`** — the long form: what happened, why two doctrines
   are deliberately *not* automated, the resident-role table, and the standing
   open items the gate reports.
5. **`test/client/engine/editor/tools/GizmoSystem.rotationDoctrine.test.ts`** — 7
   tests locking the rotate path: the same cumulative delta applied twice must
   produce identical results, the handle quaternion must be written absolutely,
   it must stay **unit-length** (‖q‖² = 1), a Y drag must rotate about Y, a
   different delta must still change the result (so the lock is not vacuous),
   and the drag must resolve against the drag-start snapshot.

## CURRENT GATE STATE (measured, not assumed)

```
node scripts/validate-agent-doctrine.mjs
  → 0 error(s), 24 warning(s)
  → black-hole-classifier-default=11  in-place-vector-mutation=11
    duplicate-mapping-ownership=2
```

The two `duplicate-mapping-ownership` warnings are the known-open
`EditorAuthorityCoordinator` / `TitanContentPipelineUtils` composite-mapping
issue, still blocked on undo/serialization implications.

## KNOWN FAILURES THAT ARE NOT MINE

The working tree had 129 modified files from concurrent agents. At the time of
writing, `npm run validate:architecture` fails in its **first two stages**, both
pre-existing and unrelated to the doctrine gate:

- `validate-layer-boundaries.mjs` → 15 per-file ratchet violations
- `validate-domain-leakage.mjs` → 34 violations, concentrated in
  `client/src/4-runtime/**` and `client/src/2-systems/gameplay/systems/frontier/`

Because the chain short-circuits, the doctrine stage does not run inside
`validate:architecture` until those clear. Run `npm run validate:doctrine`
directly in the meantime.

## RESOLVED — the "unresolved observation" was a real bug

While writing the gizmo regression test, a synthetic harness produced a
`gizmoGroup.quaternion` that was **not unit length** (‖q‖ ≈ 0.9097). That was
flagged below as possibly a harness artifact and left alone. It was a live bug,
and the user saw it in the editor: **the gizmo arrows stretched and shrank while
the object rotated in place.**

Root cause (`client/src/4-runtime/editor/tools/GizmoSystem.ts:1095`):
`THREE.Vector3.cross()` mutates its receiver, so the rotation-sign expression
`axisDir.cross(worldDelta)` rewrote the rotation axis into the cross product — a
0.5-length vector. The next line built the quaternion with `setFromAxisAngle`,
producing `lengthSq() = 0.8276`, and three.js turns a non-unit quaternion on a
scene-graph node into an implicit scale of `|q|²`. Fix: `axisDir.clone().cross(...)`.

The tell worked exactly as documented: the entity rotation was *correct enough*
to look fine while the scene-graph node was wrong. Two regression tests now lock
it — the quaternion must stay unit-length across several drag deltas, and a Y-axis
drag must produce a rotation about Y (it previously landed on X). Both fail
against the old line (`lengthSq 0.8276`, `y = 0`).

A doctrine rule (`in-place-vector-mutation`, warn) now covers the shape, with
four self-test cases.

## SPRINT P0 — the verdict, measured

```
npx vitest run --config test/vitest.config.ts --reporter=dot
  → Test Files 1 failed | 388 passed (389)
    Tests      1 failed | 3201 passed (3202)
```

The one red test is `test/spawning/DummyEnemyShape.test.ts > DummyEnemy — one
hidden class` — an untracked file belonging to a concurrent agent's in-flight
work. Earlier in the same session the red set was 7 tests / 4 files; the owners
of `BootstrapPhaseContracts` and `GiveAllConsoleCommand` landed fixes while this
work ran. Nothing in that set was touched here.

## SPRINT P1 NACH PUNKTE — Punkt 18 (Audio Voice-Limit) ist implementiert

`docs/SPRINT_MARATHON_P0_P1.md` belongs to another agent's edit window and was
deliberately not edited; recording it here instead.

`client/src/2-systems/gameplay/systems/audio/AudioEngine.ts` now bounds the
audio graph per category and ranks voices by importance:

- `VOICE_POLICY` — per-category one-shot budget + priority (music 2/100,
  ui 6/80, weapon 12/70, enemy 14/50, footstep 10/30, ambient 6/20), plus a
  global ceiling of 32.
- Importance = priority × loudness × inverse distance to the listener. A pure
  function of its inputs — no wall-clock, no `Math.random`, so a replay drops
  the same voices (same determinism rule as the hashed footstep jitter).
- A full category is contested: the newcomer takes a slot only by replacing a
  **strictly less important** voice in the same category. Nothing stealable →
  the newcomer is refused. Looping beds (music, ambience) are exempt and can
  never be stolen.
- The gate runs **before** any `createBufferSource`/`createPanner`, because the
  cost being bounded is the node graph, not the bookkeeping.
- `getVoiceStats()` / `resetVoiceStats()` expose `{active, limit, peakActive,
  dropped, stolen, byCategory}` — the number the audit asked for, so "audio got
  expensive" stops being a story. Not yet wired into `/status`; that needs a
  server-side carrier and is deliberately left for the next slot.

Evidence (`test/gameplay/AudioVoiceBudget.test.ts`, 9 tests): an 800-play burst
allocates 14 panners. With the gate stubbed to `return true`, the same suite
reports **800** panners and 6 of 9 tests fail — the lock discriminates.

**Needs a human ear:** the budgets were chosen from the existing category table,
not from listening. A horde fight should still read as a horde at 14 enemy
voices. `VOICE_POLICY` is the single place to change that.

## TRIAGE INSTRUMENT — scene triangle census

`client/src/2-systems/render/SceneTriangleCensus.ts` (+ 9 tests in
`test/render/SceneTriangleCensus.test.ts`). `censusScene(root)` attributes
triangles per object: per-instance vs multiplied (instancing), visible vs loaded,
shadow-caster vs not (paid twice), and how many objects opted out of frustum
culling. `assertTriangleBudget` is opt-in and deliberately generous — a budget
should come from a measurement, not from a test's imagination.

Not wired to `window` on purpose: the only bootstrap surface that could host it
(`bootstrapClientRuntime.ts`) is inside another agent's edit window. It is instead
reachable through the fly-through probe, which is the surface built to be read
from outside:

```js
window.__flythroughProbe.census()   // per-object attribution, after a reload
window.__flythroughProbe.read()     // totals + terrainTriangleNote (works today)
```

`FlythroughProbe.census()` returns `{available, reason, census}` — never a bare
null, so "no census" and "zero triangles" cannot be confused. The scene comes
from `FlythroughHost.getScene()`, the same capability object the system is given,
so there is exactly one path to the graph being rendered.

**`window.__scene` does not exist.** It appears in a `declare global` block and in
one comment (`AureliaFrontierRuntimeDirector.ts:330` says so explicitly:
"nothing anywhere assigns `window.__scene`"), which is exactly how a probe gets
written against a handle that was never there. Grep for an *assignment*, not for
the name.

**Current type-check state (moving target):** other agents are mid-refactor in
`TerrainChunkScheduler.ts` / `TerrainResidencyPolicy.ts` (`worldToSector`,
`sectorOriginToWorld` unresolved) and previously in
`DummyEnemyVisualSync.ts` (duplicate `LEG_SPEED_WINDOW`, which is what served the
transient bundle parse error). Coordinate before touching terrain.

**Measured context for the next person:** a headless Chrome (Playwright
`channel: 'chrome'`, swiftshader) boots the client on `:3000` fine, but the main
menu is canvas-rendered and ignores synthetic clicks; keyboard reaches the
character screen and then stalls. Entering a session unattended is not solved.
During one attempt the dev bundle served a **transient parse error**
(`Unexpected token (277:10)`) that `tsc` does not reproduce — concurrent agents
were writing `DummyEnemyVisualSync.ts` / `WorldObjectAuthorityService.ts` at that
moment. A reload fixed it. Do not chase that one; check `tsc` first.

## MEASURED — fly-through triangle census (24 km showcase)

`node scripts/flythrough-triangle-census.mjs 24` (committed, reproducible).
Full table and interpretation in `docs/BASELINE_FLYTHROUGH_TRIANGLES.md`.

Headline: **4,067,318 loaded visible triangles, of which 2,747,168 (67.5%) are a
single mesh** — `flythrough-showcase-terrain`, one non-instanced draw that cannot
be partially culled. Next: `rocks` 34,332 × 20 = 686,640, submitted whole every
frame (`frustumCulled: false`, one 24 km bounding sphere). Outlier:
`sky-island-instances` at **2,256 triangles per instance** × 90.

`fps 1.1`, `cpu 10.47 ms`, verdict "GPU-bound — 99% of the frame is GPU" under
SwiftShader.

**The conclusion that matters more than the numbers:** the showcase stage is a
deliberate stress case that bypasses the streaming terrain path
(`TerrainChunkPool` LOD 8/16/32 + `TerrainChunkRenderer`), and 24 km on a software
rasteriser is not a gameplay baseline. Use the census on a gameplay session before
spending effort on points 3/4 — which needs a probe reachable outside the
fly-through, and `bootstrapClientRuntime.ts` is inside another agent's edit
window.

## GAMEPLAY CENSUS — capability landed, one session-entry gap remains

Two routes now exist, both using the same
`client/src/2-systems/render/SceneTriangleCensus.ts`:

1. **Diagnostics hub (committed).** `hubApi.sceneCensus()` on
   `window.__diagnosticsHub`, mounted by `?debug=hub-api`. This is the project's
   existing headless CI surface, and it reads the scene through the Engine
   facade (`getEngineScene()`), so it stays inside that module's own contract:
   facade-only reads, plain-data results, no engine reference escaping. Tests in
   `test/client/engine/runtime/DiagnosticsHubSceneCensus.test.ts` assert those
   constraints rather than assuming them.
2. **`window.__Engine.getEngineScene()` — verified live, no query parameter.**
   Checked in a real browser, not assumed: `__Engine` is the Engine module
   namespace, `getEngineScene` is a function, and it returned a real
   `THREE.Scene` (7 meshes / 26,287 tris at boot). This is the route to use in an
   already-running session.

`scripts/gameplay-triangle-census.mjs` drives route 1 unattended via
`window.__multiplayerRuntime.hostLobby(...)` (the scorecard's public path, which
bypasses the canvas menu). **It measures an empty scene today:** a lone host
connects and then sits in the lobby — `inGame: null`, `players: null`, 2 objects
/ 32 triangles after 30 s. A playable session needs a second participant, which
is `scripts/multiplayer-scorecard.mjs`'s two-tab job, not this script's. The
script now polls and reports the world as empty rather than printing a confident
number about nothing — the "census of an empty landscape is a lie" rule, applied
to gameplay.

## FIRST ACTIONS FOR THE NEXT SESSION

1. Read `AGENTS.md` and `docs/AGENT_DOCTRINE.md` — they are the contract.
2. `npm run validate:doctrine` — expect 0 errors. Do not "fix" the 13 warnings
   blindly; each one is a place where the known shape still exists and a human
   has to decide.
3. If you fix a bug whose failure mode is silent, complete the four-step loop in
   `AGENTS.md` §8. A fix with only a comment attached is not finished.
4. `in-place-vector-mutation` has 11 open warnings in `1-kernel`,
   `2-systems`, `4-runtime/editor` and `4-runtime/content`. Triage them with the
   same question each one asks: does anything read this vector *after* the
   in-place call, expecting its original value?
