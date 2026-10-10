# Session Memory — 2026-10-04

**Session goal:** eternalise agent judgement inside the engine (doctrine + gates),
then triage the "runs worse / looks dark" report with measurements instead of
claims. A later half of the session became a lighting investigation that is
**still open** — this document ends there honestly.

Everything below is either verified by a command whose result is quoted, or
explicitly marked as a hypothesis. Where I was wrong, that is recorded too,
because the wrong turns are the useful part.

---

## 1. What I built (durable, all tested)

### The doctrine, made executable
- **`AGENTS.md`** (repo root, auto-loaded into every session): layer law, single
  sources of truth, the recurring-bug doctrine, verify-before-you-claiming
  commands, concurrency rules, the "four-step loop" for turning a silent bug into
  a gate.
- **`scripts/validate-agent-doctrine.mjs`** — `npm run validate:doctrine` (errors
  block) / `:strict` (warnings block). Chained into `validate:architecture`.
  Rules: `child-appearance-collapse`, `cumulative-delta-compound`,
  `silent-noop-helper-refresh`, `in-place-vector-mutation`,
  `duplicate-mapping-ownership`, `black-hole-classifier-default`.
- **`test/runtime/AgentDoctrineValidator.test.ts`** — 18 tests; each rule gets the
  reduced real bug AND the legitimate case that must stay clean.
- **`docs/AGENT_DOCTRINE.md`** — the long form, plus what is deliberately *not*
  automated and why.

### The scene triangle census (the measurement instrument)
- **`client/src/2-systems/render/SceneTriangleCensus.ts`** — `censusScene(root)`
  attributes triangles per object: per-instance × instances, visible vs loaded,
  shadow-caster vs not, unculled count. Opt-in `assertTriangleBudget`, one-line
  `formatCensus`. 9 tests.
- **`window.__flythroughProbe.census()`** — reaches it from the fly-through (the
  only scene-reachable surface; the engine assigns no scene handle).
- **`window.__diagnosticsHub.sceneCensus()`** — same census via the headless CI
  hub, mounted by `?debug=hub-api`, reading the scene through the Engine facade
  (`getEngineScene()`). 5 tests assert it stays inside the hub's own constraints.
- **`scripts/flythrough-triangle-census.mjs`** and
  **`scripts/gameplay-triangle-census.mjs`** — reproducible, unattended
  measurements. Both documented with how to read the output.

### The voice budget (audit Punkt 18)
- **`AudioEngine.ts`**: `VOICE_POLICY` (per-category one-shot budget + priority),
  importance = priority × loudness × inverse distance (pure function, no
  wall-clock), global ceiling 32, looping beds never stolen. The gate runs
  *before* any node creation. `getVoiceStats()` / `resetVoiceStats()`.
- **`test/gameplay/AudioVoiceBudget.test.ts`** — 9 tests. Evidence: an 800-play
  burst allocates **14** panners; with the gate stubbed to `return true` the same
  suite allocates **800** and fails 6/9. 116 tests pass across audio suites.

---

## 2. Bugs found and fixed

### The rotate gizmo (fixed, verified both ways)
`GizmoSystem.ts` computed the rotation sign with `axisDir.cross(worldDelta)`.
`THREE.Vector3.cross()` mutates its receiver, so this rewrote the rotation axis
into the cross product — a 0.5-length vector — and `setFromAxisAngle` then built a
quaternion with `lengthSq() = 0.8276`. Three turns a non-unit quaternion on a node
into an implicit scale of `|q|²`, so the arrows stretched while the object turned.
Fix: `axisDir.clone().cross(...)`. Two new tests fail on the old line
(`lengthSq 0.8276`; a Y drag landed on X) and pass on the new one. This became the
`in-place-vector-mutation` doctrine rule.

---

## 3. The lighting investigation — OPEN, with the evidence chain

### What is proven (measured, quoted)
- The user's browser renderer is `ANGLE (Microsoft, Microsoft Basic Render
  Driver … D3D11)` — a **software rasteriser, no GPU**. Every fps figure this
  session is a software number.
- Gameplay frame split: `51.7 ms = update 23.4 + render 28.3`, 1288 objects /
  244k triangles. **Geometry is not the bottleneck**; the post filter is not
  either (`lastRenderMs 0.705 → 0.560` with the pipeline off/on). The bottleneck
  is software rasterisation + ~23 ms CPU.
- Fly-through showcase at 24 km: **4,067,318** loaded triangles, 67.5% in a
  single 2.75 M-tri mesh. But this is a deliberate stress stage on a software
  renderer — **not** a gameplay baseline.
- Fog-of-war "black wall" is **not implemented** (`FogOfWarSystem.ts:33` TODO;
  `FrontierVisibilitySystem` is entity targeting only, 24 m + LOS). So it is not
  the darkness.
- **Shadow casters, before/during/after a fly-through on one page:**
  `MENU 7 lights / 1 caster` → `DURING 5 lights / 0 casters` →
  `AFTER Escape 5 lights / 0 casters`. The engine is left with **no shadow-casting
  sun after a fly-through**, and it does not come back.

### Where I was wrong (recorded deliberately)
- I blamed shadows for the darkness before measuring that there were **zero
  casters**. Measurement beat reasoning.
- I claimed "three callers of `initLights()`" from a grep that had matched
  *comments*, not calls. Unfounded; retracted.
- I added a guard (`shouldRearmSunShadows`) on the theory that the fly-through's
  snapshot/restore was silently downgrading `castShadow`. Re-measuring showed the
  number unchanged — the scene already had zero casters at capture time, so the
  loss happens **upstream of the fly-through**, not in its restore. The guard is
  inert but harmless; it is not the fix.

### Leading hypothesis for the real cause (NOT yet proven)
`LightingSystem.ts:214` rewrites shadow state every frame from camera distance:
```
entry.light.castShadow = withinVisibility && withinShadowRange && entry.originalCastShadow;
```
If the world's sun is registered through this system, then moving the camera far
from the origin switches the sun's shadow **off** — a directional sun's shadow
depends on the light's own position/target, not the camera, so camera-distance
culling of a sun is wrong in principle. This would explain all three observations
(menu lit near origin; fly-through dark at `xyz 2/384/1467`; gameplay dark away
from spawn) with one cause.

### The one measurement that settles it
Run the named-light snippet (prints `name` + parent `via` per light) **in the
menu**, then **after walking ~200 m**, and compare `castShadow`. Disappearing on
movement ⇒ `LightingSystem`. Fix would be: exclude directional lights from the
shadow-range cull (keep the visibility cull) + a test asserting a directional sun
keeps `castShadow` at any camera distance.

Three coexisting light rigs exist, all in **clean** files (nobody mid-edit), which
is the ownership problem to hand over:
- `Lights.ts:25-28` — engine rig (directional `castShadow = true`).
- `EditorLightingSetup.ts:56-63` — editor rig incl. a **camera-locked headlight**.
- `AureliaFrontierWorldBuilder.ts:1638-1646` — `aurelia_sun` (`castShadow = true`).
Fix shape: **one rig per scene with exactly one shadow-casting key**, and the
camera headlight must not survive into cinematic/play.

---

## 4. Open items, in priority order
1. **The lighting root cause** (§3) — one measurement away; then the
   `LightingSystem` fix + test, or the rig-ownership fix.
2. **Gameplay census session entry** — `gameplay-triangle-census.mjs` measures an
   empty scene because a lone `hostLobby()` host waits in a lobby (`inGame: null`).
   A playable session needs a second participant (the multiplayer-scorecard's
   two-tab job).
3. **The 30-point list reality** — measured: 3 `GUT`, 7 closed this window (5 of
   them default-off switches), 10 `TEILWEISE`, 11 `FEHLT`. The two heavy rendering
   items (3 hardware instancing, 4 VAT) are untouched and, per §3, are not where
   this machine's frame time goes.
4. **Two gate warnings are open by design**: the `EditorAuthorityCoordinator`
   composite mapping (blocked on undo/serialization) and 11 black-hole
   classifiers needing a human decision.

---

## 5. How to verify this session's claims
```
node scripts/validate-agent-doctrine.mjs                 # 0 errors, 24 warnings
npx vitest run --config test/vitest.config.ts test/runtime/AgentDoctrineValidator.test.ts \
  test/render/SceneTriangleCensus.test.ts \
  test/client/engine/render/FlythroughProbe.test.ts \
  test/client/engine/render/FlythroughShadowRecovery.test.ts \
  test/gameplay/AudioVoiceBudget.test.ts                # all green
node scripts/flythrough-triangle-census.mjs 24           # 4.07M tris, reproducible
```
`docs/BASELINE_FLYTHROUGH_TRIANGLES.md` holds the full tables, including the
corrections (the "63 objects" figure was a different scene; `renderer.info` is not
readable as a frame draw count from the console).

The last live note from the user: **in the main menu a second image shows
something that should not be visible — possibly stray cameras or geometry** (a
reference rock is visible in the fly-through shot for scale). That menu artefact is
un-investigated and is the natural next thing to look at alongside the lighting.