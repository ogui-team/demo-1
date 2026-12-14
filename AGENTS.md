# AGENTS.md — Binding Constitution

This file is loaded automatically into every Kilo session in this repository. It
is the shortest path to being *inside* this engine instead of guessing at it.
`docs/AGENT_DOCTRINE.md` is the long-form version; this file is the contract.

---

## 1. What This Is

A browser 3D game engine (three.js ^0.187.0 per `client/package.json`, webpack 5 + ts-loader, TypeScript
strict) with a multiplayer server and a shared contracts package. Version
v0.3.2. Most geometry is procedural (built `THREE.Group` models), plus shipped
`.glb` assets under `client/public/assets/models/` (328 files as of 2026-12-14)
— check the folder before assuming a model cannot exist.

Read before your first non-trivial change:

1. `ENGINE_OVERVIEW.md` — the single root overview.
2. `docs/AGENT_DOCTRINE.md` — the failure modes that already cost us sessions.
3. The handover at the top of `docs/SESSION_HANDOFF_*.md` if one exists newer
   than the above.

---

## 2. Layer Order Is Law

```
0-foundation  <  1-kernel  <  2-systems  <  3-network  <  4-runtime
```

`client/src/assets/` is layer-null. Imports use the `@engine/*` aliases. The
order is machine-enforced:

```
npm run validate:architecture   # boundaries + domain leakage + template literals + doctrine
```

Never widen a layer's imports to make something work. If a low layer needs a
capability, the capability belongs in a lower layer or in
`packages/shared-contracts`.

Single sources of truth — if you find a second one, that is a bug:

| Concern | Owner |
|---|---|
| System context creation | `EngineBootstrapCore.createSystemContext()` |
| System metadata/health | `SystemContractStore` (via `SystemContract`, not the `SystemHealthCorridor` shim) |
| System inventory + categories | `client/src/4-runtime/runtime/bootstrap/systemRegistration.ts` |
| Prefab → renderData mapping | `PrefabSystem.toSpawnDef` / `PrefabSystem.create()` |
| Public plugin surface | `packages/shared-contracts/src/sdk/`, `PublicSystemRegistry`, `PublicEventBus` |

There are no system-access globals. If you need a system, take it from the
context you were handed.

---

## 3. The Recurring Bug Shape — Recognise It

Most expensive bugs in this repo have one shape:

> **A builder did the right thing, and a later pass silently undid it. No
> error, no warning, no type complaint.**

Three real instances, all in the editor/render path:

| Bug | Builder was right | Later pass collapsed it |
|---|---|---|
| Composite prefab colours | `createCompositeObject` authored 6 part colours | `applyMaterialSettings` stamped the top-level swatch on every mesh → 6 colours became 1 |
| Selection outline frozen | selection tracked the object | `BoxHelper.update()` is a no-op in this three build (`helper.box` is undefined) → outline silently stopped following |
| Rotate gizmo drifting off-object | drag produced a cumulative angle | the cumulative delta was `premultiply`-ed onto the live quaternion every frame → compounded rotation, handle slipped |
| Instanced Aurelia trees came out dark | each prop used a shared unit primitive scaled by `instanceMatrix` | `applyVertexAOToGroup` baked ground proximity into the shared geometry before accounting for instance scale |

And the fourth, found 2026-10-04 by following the tell from the third:

| Symptom | What was right | What broke it |
|---|---|---|
| Object turned in place, but the gizmo arrows stretched and shrank while rotating | the drag axis was a unit `THREE.Vector3` | `Vector3.cross()` mutates its receiver, so reading the rotation SIGN with `axisDir.cross(worldDelta)` rewrote `axisDir` into the cross product — a 0.5-length vector. `setFromAxisAngle` then built a quaternion with `lengthSq() = 0.8276`, and three.js turns a non-unit quaternion on a node into an implicit scale of `\|q\|²`. |

**The diagnostic tell:** entity/component data is provably **correct** while the
scene graph is uniformly **wrong**. If you are staring at correct data and a
wrong result, stop debugging the data. Find the later pass.

Three.js-specific corollary: **the vector API is half in-place.** `cross()`,
`add()`, `normalize()` and friends overwrite their receiver; `crossVectors()`,
`addVectors()` and `clone()` do not. A `const` vector can therefore be silently
rewritten through an operator while reading as immutable at every call site.

**A local-space bake cannot stand in for instance transforms.** An
`InstancedMesh` shares one geometry across every instance; its scale and world
height live in `instanceMatrix`, not in the geometry's local vertices. Skip
instanced meshes before applying per-geometry ground AO, or every instance
inherits the unit primitive's gradient.

Two corollaries that also cost real time:

- A `catch-all return` in a classifier is a **black hole**, not a fallback.
  `GridSpawnLibrary.normalizeCategory` returned `'whitebox'` for everything it
  did not recognise, filing 24 enemies and 23 FX assets as throwaway blockout.
  Unknown input must stay observable.
- A field whose docblock asserts a guarantee the code never provides is worse
  than no field. `rotationBase` claimed "rotation delta is stable across all
  frames" while never being read — it read as evidence during review.

And three found on 2026-10-04, all in the auth/identity path rather than the
scene graph. None of them is a later pass undoing a builder; they are the same
shape wearing a different hat — **a correct answer to a question nobody asked.**

| Symptom | What looked right | What was actually wrong |
|---|---|---|
| Every player came back to an empty inventory after each deploy | the inventory write was correct, and the build succeeded | `usr_…` ids were minted into a `Map` and read back from the same `Map`. The data was written correctly **somewhere the server then forgot**. Same class as the `dist/` deletion, from the other end: "written somewhere that gets deleted" vs "written correctly and not read back". |
| Signed-in players locked out after exactly fifteen minutes | TTL 900s, one rejection code, clean reconnect logic | `verifyGameApiJwt` returned `null` for **every** failure, so `expired` and `bad_signature` produced the same hard socket close, and the reconnect loop re-sent the same dead token five times. Distinct failures collapsed into one opaque value are the same defect as a black-hole classifier: the caller cannot respond differently, so it does not try. |
| A green security test that asserted nothing | `PlayerIdAuthority.test.ts` passed a 4th argument asserting a spoofed id was ignored | the parameter had been **removed from the signature**. Vitest does not type-check, so the extra argument was silently discarded and the test spent its life asserting that a function which can no longer see one ignores it. |

Two rules fall out of that third row, and both are about tests:

- **A parameter kept after the trust was removed is a hole, not a transition.**
  "Retained in the signature only, so the change is visible in the diff" was
  correct while callers were migrating and wrong the moment they had. Anyone
  reading the signature has to open the implementation to learn the obvious
  argument is dead.
- **A test can only fail if the thing it names can change.** If you remove the
  capability, the test that guards it must be rewritten to assert the capability
  is *gone* — `resolvePlayerIdForConnection.length === 3` is worth more than
  seven cases passing a fourth argument. And assert the scope of a negative
  check: a source-scanning test whose region extraction silently matched nothing
  passes on any input whatsoever, including the bug.

And one found 2026-10-05, the purest instance of the shape yet — because the code
was *correct*, and every test written about it passed.

| Symptom | What looked right | What was actually wrong |
|---|---|---|
| E does not pick anything up. Drop and inventory work. | `InteractionManager` and `PickupSystem` are complete, and `PickupSystem.grant.test.ts` passes | Three independent breaks, each reproducing the identical symptom. (1) `bootstrapCoreEngine` binds `interactionManager: null, pickupSystem: null`; the only construction was in `EngineBootstrapper`, reachable solely via `Engine.init()`, which has no call site. (2) Neither `update()` had a call site *anywhere* — a proximity target is a per-frame answer, and a system nobody ticks has none. (3) `InputRouter.interactionSystem` was constructor-ONLY, so the live route could not fill it and the `physGun → interactionSystem → …` chain short-circuited on `undefined`. |
| Drop the last weapon; it stays in the viewport and is still shootable | `resolveHeldModelKey` reads the toolbar, which is the documented source of truth for the held item | It read `?.getActiveSlot()?.itemId` and fell through to `weaponSystem.getEquipped()` on a *falsy* result — which cannot tell "no toolbar" from "empty slot". And the stale store had an answer, because nothing ever told `WeaponSystem` the weapon was gone: `_notify()` reaches the toolbar, `ToolbarSystem._activateSlot` **refuses an empty slot**, so `activeSlotCallbacks` never fired. `removeWeapon` existed for exactly this, with zero call sites. |

Five rules, and the first two are new:

- **A correct answer to a question nobody asked is still a dead feature.** The
  `||`-chain in `handleKeyDown` was right; the handler was not in it. Walk the
  chain to its leaf and prove a handler is actually bound at the end — do not
  read the dispatch logic and infer it works.
- **"Constructed" is not "wired", and "wired" is not "ticked".** Three separate
  pieces of evidence, each of which can be present alone and mean nothing.
- **A tick is not a render.** The minigame's own RAF advanced its harness while
  the engine render loop was stopped, leaving a valid scene that never reached
  the screen. Start rendering for the minigame session, freeze gameplay updates,
  and restore the prior loop and time scale on exit. The
  `minigame-launch-without-render-loop` doctrine rule and
  `MainMenu.minigames.test.ts` guard this lifecycle.
- **An optimistic local removal is not a fact.** `dropItem` removes the item and
  only then asks the server; on refusal it restores and calls `_notify()`. So
  `onChange` fires for a drop that did not happen, and any consumer that acts on
  it destructively has nothing to restore from. That is why the fix introduced
  `onDropCommitted`, fired only from the branches that *accept* the removal —
  never from the two revert branches. If you wire a listener to `onChange`, ask
  whether a revert can happen after it fires.
- **`const`-only is not a synonym for read-only, and `if (x)` is not a
  distinction.** The fourth row's resolver collapsed "absent" and "present but
  empty" into one branch. When two different states read the same way through a
  chain of optional accesses, the chain is the bug.

And two found on 2026-10-05 while chasing a frame-rate ceiling, both of which are
the *silent* half of this list again — no error, no dropped-frame warning, and in
one case the per-system profiles were all green because the cost was not in a
system at all.

| Symptom | What looked right | What was actually wrong |
|---|---|---|
| ~15 FPS; every per-system profile healthy | `CullingSystem.registerForCulling` sets `frustumCulled = false` "because we handle culling" — and it did, for the distance limit a frustum cannot express | three.js reads that SAME flag in `WebGLShadowMap.renderObject`, where it guards a **different** frustum against a **different** camera: `! object.frustumCulled \|\| _frustum.intersectsObject( object )`. Clearing it therefore switched off per-**light** shadow rejection. Every adopted mesh entered every shadow map regardless of whether the light could see it, so shadow cost scaled with *total* scene size (~31k instanced props plus every mob's ~15 meshes) instead of visible geometry. A `PointLight` shadow is six cube faces, so the second row's bug multiplied it by six. |
| A sun authored as a sun cost six full-scene depth passes per frame | `createLightEntry` was `if (data.type === 'spot') { … } else { PointLight }`, and `LightComponentType` was `'point' \| 'spot'` — so the `else` looked exhaustive | Component data is not validated on the way in, and `WorldBuildService` wrote `type: 'directional'`, a value the union did not contain. The unrecognised string fell into the catch-all and became an **infinite-range shadow-casting `PointLight`** (six cube faces at 1024², 500 m far plane). A sun, six face-renders deep. |

Three rules, and all three are about *what a flag or a branch is actually read by*:

- **A flag is owned by every reader of it, not by the writer.** `frustumCulled`
  looked like a private toggle between "three.js culls" and "we cull". It is read
  by two subsystems, one of which the writer had never heard of. Before clearing a
  boolean that hands control of something to your system, grep for the read — and
  grep *outside your own layer*. The shadow pass is a second consumer of the render
  graph that no amount of profiling the systems will ever show you.
- **Clearing a flag you were assigned is only free if you re-implement every
  reader's job.** `CullingSystem` kept running its own frustum test and writing
  `visible`, so nothing looked different in the main pass — which is precisely why
  the regression is invisible from the code that made it. Compare against the
  reader, not against your own intent.
- **`else` on a `type` field is not exhaustiveness.** The union says two members;
  the data is JSON. A branch that discriminates on `type`/`kind`/`tag` and falls
  through to a *different constructed type* is a black hole wearing a type
  signature — see `black-hole-classifier-default` in §4 for the `default:` variant.
  Enumerate every kind, and make the residual return `null` and log.

The flag shape is now guarded by a rule and by a test; the classifier shape by the
other one:

- `type-discriminating-catch-all-else` in `scripts/validate-agent-doctrine.mjs`,
  with its failure case and four legitimate cases (same-type `else`, an `else` that
  already throws, a non-discriminating `if`, and the fixed `switch`) in
  `test/runtime/AgentDoctrineValidator.test.ts`. It fires once on the real tree, at
  `VisualStyle.ts:306` — whose `_applyFog` has the identical shape, on a class
  that turns out to have no construction site outside its own file.
- `test/client/gameplay/CullingSystem.selftest.test.ts` runs
  `CullingSystem.selftest.ts` under vitest. That self-test is a **boot-path**
  instrument and was never wired into the runner, so every one of its cases could
  be wrong and the suite stayed green — the `PlayerIdAuthority` trap with the sign
  flipped. Rewriting a self-test that CI never executes is how a self-test rots.
- `test/client/gameplay/LightingSystem.lightType.test.ts` for the classifier.
  Both suites were mutation-checked: reintroducing each bug fails 3 and 5 tests
  respectively. A regression test that cannot fail is worse than no test, because it
  buys the reading.

One more lesson from the second row, which is about the *type* rather than the
value: `LightMapEntry` was `{ light: THREE.Light; target?: Object3D }`, and
assigning a target meant casting to `THREE.SpotLight`. That cast was sound only
while `spot` was the single target-bearing kind. Adding a second one made it a lie
the compiler could not catch, so the entry became a **discriminated union** and
`entry.type` is now the thing that narrows `entry.light`. When a field is load-
bearing for narrowing, it has to be in the type system, not in a comment.

One more from 2026-10-06, the same shape wearing a third hat — the data is
right, the convention is unstated, and two independent readers chose opposite
ends of the capsule:

| Symptom | What looked right | What was actually wrong |
|---|---|---|
| Every character hovers exactly 1.00 m above the ground, and the camera floats with them ("the camera doesn't know where to actually stand") | `player.position.y` is correct at every stop along the way — server authority, client prediction, the wire and the terrain all agree — and `PLAYER_STANDING_HALF_HEIGHT` documents the value as 1 | Three Y conventions meet on one player and no type says which one a number is. The entity position is the capsule **centre** (arena spawn `y = 1` on a slab whose top is `y = 0`; Aurelia spawn `surface(2.9) + 1.0`), the shared height function is the **surface**, and the avatar model root is the model's **feet** (legs span y ≈ 0.005…0.555). Two consumers each added a "height above the feet" to the centre: `AVATAR_ROOT_OFFSET_Y` was `0.925` and became `0` in commit `c5d1ca7`, whose entire commit message is "yes"; `syncCameraToLocalPlayerEntity` added the 1.65 eye height and the 1.8 boom to the centre under a docblock asserting "the player entity's origin is at the feet" |

Three rules, and all three are about *conventions* rather than values:

- **A convention is part of the data.** "Centre, feet, or surface?" has to be
  answered where the number is *created*. Every reader that guesses it will
  guess differently, and the scene graph disagrees with itself while every
  individual subsystem reports success.
- **The unit conversion belongs at the boundary, derived from the shared
  constant.** `AVATAR_ROOT_OFFSET_Y` is now
  `PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT`, and the camera subtracts the
  same constant once before adding an eye height. Derive it; do not re-tune it
  against whichever model or rig happens to be in front of you.
- **A docblock that names the convention is load-bearing.** The camera's comment
  claimed the origin was at the feet, read as evidence during review, and stopped
  anyone checking. When a comment states which convention a number is in, it is
  part of the type system — and when it lies, every consumer inherits the lie
  with no complaint anywhere.

Guards: `test/client/AvatarGrounding.test.ts` (5 tests: the constant equals the
half-height, the built model's origin really is at its feet, and the real
conversion lands every spawn point of every map on the ground it stands on) and
`test/client/CameraEyeHeight.test.ts` (6 tests over the real
`syncCameraToLocalPlayerEntity` in all four branches). Both mutation-checked:
restoring the bug fails 4 and 5 of them respectively, "difference is 1" every
time. Deliberately not a validator rule — `position.y +` fires on correct code
in the same tree, and which end of a capsule a number sits on is not visible in
the syntax. Long form: `docs/AGENT_DOCTRINE.md` §1, "Three Y's, one player".

And a fourth from 2026-10-09, same family — but here the two wrongs agreed
with *each other*, so neither could catch the other:

| Symptom | What looked right | What was actually wrong |
|---|---|---|
| On `aurelia_frontier` the character sinks into the ground every couple of seconds while standing still; `[INPUT_REPLAY] Correction Applied` fires at the same cadence with `correctionDistance ≈ 0.11…0.2`; the live log itself carried `Pos: 181.000,3.900,128.000` — the SERVER's stance | Client prediction was internally consistent: it passed a literal total `height: 1.6` whose half (0.8) equals `PLAYER_COLLISION_RADIUS` to the digit, and the docblock on `CLIENT_CAPSULE_HALF_HEIGHT` asserted the divergence was deliberate — "the server carries its own copy … on purpose" | Server, avatar, camera and spawn ground-correction all stand at `surface + PLAYER_STANDING_HALF_HEIGHT` (1.0); prediction alone seated the capsule at `surface + 0.8`. The drawn feet stood 0.2 m *inside* the terrain, each reconciliation correction snapped the entity back up, gravity sank it again — a sawtooth whose period is the correction cadence. The "separate copy on purpose" is false: both sides read the same `PHYSICS_CONSTANTS`, with a parity test to prove it. Crouch was worse — the literal `0.9` used as a total (half 0.45) against the server's crouch half-height `0.9` |

Two rules:

- **A predicted body must be two reads of one definition.**
  `CLIENT_STANDING_CAPSULE_HEIGHT = PLAYER_STANDING_HALF_HEIGHT * 2`; a capsule
  re-specified in prediction is a standing desync waiting for gravity.
- **Two independently wrong numbers that agree catch neither.**
  `radius == height / 2` is a coincidence of digits, not an invariant — and
  "separate on purpose" is a claim that owes the reader where the parity lives.

Guards: `test/network/StandingCapsuleParity.test.ts` (3 tests pinning both
ends — the height prediction passes down, and where it settles against the real
shared terrain function), mutation-checked: restoring `? 0.9 : 1.6` fails all 3
with "difference is 0.2"; `EditorGravity.test.ts` had pinned the bug itself at
`toBeCloseTo(0.8)` and now asserts the shared constant. Long form:
`docs/AGENT_DOCTRINE.md` §1, "The half-height that was the radius".

And one found 2026-10-06 from a console tell rather than a broken value — the
correct answer existed the whole time and was installed *after* the only
consumer had asked:

| Symptom | What looked right | What was wrong |
|---|---|---|
| Two-client playtest on `aurelia_frontier`: `DESYNC_CRITICAL correctionDistance: 221.01` three times in the first minute, `SpawnSystem … falling back to the world origin`, player standing inside the Crownspire keep | `registerAureliaSpawnPoints` is complete and correct — it registers the meadow point AND installs the resolver, and its docblock says "one call, invoked from every Aurelia launch path" | No Aurelia launch path made that call *synchronously on the multiplayer route*. `buildMatchLevel('aurelia_frontier')` returns a placeholder and starts the real world as a floating promise, and `handleMultiplayerGameStart` calls `ensureLocalPlayerEntity()` the moment it returns — before the promise can install anything. `findSpawnPosition` then sees no preferred position, no registered point and a null resolver, falls through its whole chain to `{x:0,y:1,z:0}` — the centre of the keep — and the server corrects the player 220 m out to the Sunwell ring on every reconciliation. The answer was never wrong; it was one world-build late. |

Three rules:

- **An async-placeholder branch owes its synchronous callers the *answer*, not
  just the artifact.** "The real group arrives via the promise" describes the
  GEOMETRY. Whatever a caller reads the moment the function returns — spawn
  resolver, spawn points, collision layout, map id — must be installed before
  the promise starts, or the caller takes the fallback. Worse, the fallback
  remembers itself: `lastKnownPlayerPosition` deliberately survives a clear, so
  once the origin has been used it re-enters the base chain on later spawns.
- **`correctionDistance` ≈ the distance from the world origin to the map's
  spawn ring is a spawn bug wearing a netcode hat.** 221.01 on
  `aurelia_frontier` is `|Sunwell ring − (0,1,0)|`. When a physics-desync
  report's magnitude equals a known landmark's distance, it is telling you
  *where the client thinks it is* — the origin — and no amount of
  reconciliation tuning will help.
- **Pure data must not be gated behind an async build.** The spawn answer is
  `AURELIA_STARTING_SPAWN` plus the analytic surface height, a pure function of
  (x, z) that does not read the terrain being generated. Anything with that
  property belongs at the moment the map id becomes known, not at the moment
  the geometry lands.

Guard: `test/client/engine/runtime/ClientWorldRuntimeCoordinator.frontierSpawnAnswer.test.ts`
— 3 tests over the real `buildMatchLevel` with a `buildAureliaFrontierAsync`
whose promise NEVER settles, so every assertion is made inside the exact window
where production was wrong. Mutation-checked: deleting the
`registerAureliaSpawnPoints()` call from the branch fails all three.

**This shape is guarded by a test, not a validator rule, and that was the
hard part.** Two candidate `validate-agent-doctrine.mjs` rules were written and
both were wrong: "a routed slot with no setter is unreachable" fires on four
slots that are legitimately bound from the constructor config
(`InputRouter.ts:128-131`), and "a routed slot no `new InputRouter({…})` passes"
has to answer *is that call site reachable* — which is the very question that
caused the bug. The guard is
`test/client/gameplay/InteractionWiring.guard.test.ts`, which asserts against the
actual live bootstrap call sites **and their relative order** (the interaction
stack must be constructed before the inventory stack, or the pickup grant attaches
to nothing). Order and call sites are facts a regex can check; reachability is
not.

And one more from 2026-10-09 — the disposal half of the same shape. The
teardown was real, ran every editor/play cycle, and still leaked:

| Symptom | What looked right | What was actually wrong |
|---|---|---|
| Every world label's `CanvasTexture` (≈20 labels, 512×96 GPU uploads) survived every P-toggle rebuild | `clearActiveLevelHelper`'s traverse "disposes every geometry and material under" the level group — true for meshes and lines | A `Sprite` carries three.js's **module-shared** quad as its `geometry`, so the geometry-keyed branch ran for sprites too: it disposed a resource the level does not own (and forced a re-upload for every sprite still alive — health bars, pickup prompt) while never reaching what WAS level-owned: the `SpriteMaterial`'s `map`. Disposing a material does not dispose its texture. |

Two rules:

- **Disposal ownership runs one level deeper than the object graph.**
  `material.dispose()` releases the material, not the `map` it
  references. Whoever creates a GPU resource owns its `dispose()` —
  check the references a disposed object still holds before calling a
  teardown complete.
- **A shared module resource is nobody's to release.** The sprite quad
  is a singleton inside three.js itself; a traverse that keys on "has a
  geometry" must ask whether that geometry is THIS tree's.

Not a validator rule, deliberately: whether a texture is level-owned or
cache-owned is semantic (a label `CanvasTexture` vs a
`GltfModelCache` texture) — the "static detection lies" category §4
excludes. The guard is
`test/client/engine/runtime/ClientWorldRuntimeCoordinator.levelTeardown.test.ts`
(3 tests: the label's canvas map and material are disposed, a non-canvas
map is left to its owner, mesh/line disposal is intact, and the shared
sprite geometry is asserted NOT to be disposed). Mutation-checked:
deleting the sprite branch fails the first suite (texture dispose 0
times), disposing the shared geometry fails its "not called at all"
assertion, dropping the `instanceof THREE.CanvasTexture` guard fails
the second. Long form: `docs/AGENT_DOCTRINE.md` §1, "The texture the
material owned".

And one from 2026-10-10 — the same shape one layer out, in the render graph
itself. No error, no warning, per-system profiles all green:

| Symptom | What looked right | What was actually wrong |
|---|---|---|
| The frontier mode runs at a fraction of the frame rate the rest of the engine manages; "shadows, or colliders, or something called often" | `AureliaInstancedProps` bakes 63,342 props into 111 `InstancedMesh` batches — one draw call per batch, a scratch matrix per instance, shadow casters limited by name | The batch key was a SECTOR (3×3 grid on 10 km, so 3.33 km per batch) and three.js tests a **bounding sphere**, not a batch: `!frustumCulled \|\| _frustum.intersectsObject(object)`. A sector-sized sphere always intersects the sun's ±48 m shadow box, so the entire sector was rendered into the 2048² map — **15,636 instances submitted around a player in the Verdant Deep, for a handful inside 48 m**. The main pass paid the same shape: the budget is `cullMaxDistance + cullRadius`, and the radius was the sector's, so ~30,000 instances drew per frame. |

Three rules:

- **An instanced batch's bounding sphere is its culling granularity.**
  Instancing is a draw-call optimisation whose cost is a *coarser sphere
  test*; past a certain batch size it stops being a win and becomes a
  culling disable. The lever is the size of the tested thing, and three.js
  has no per-instance frustum test to hold on to.
- **A sphere test is only as good as the sphere.** "The per-light frustum
  test stops far objects entering the shadow map" was true and useless at
  the same time — the test ran, it just always passed. Check what the test
  is *against*, not that it exists.
- **The fix buys CPU with GPU; spend both budgets on purpose.** Chunking
  moves cost from the shadow map into the cull pass, so the chunk size is
  chosen against `PerformanceBudgets.cullPassWarnMs`, and the measurement
  that picked it lives in the constant's own docblock.

Measured on the real build at the time (shadow instances / main-pass
instances / cull pass): sector 3,333 m → 2,501 & 15,636 / 30,485 & 32,982 /
0.21 ms; chunk 256 m → **76 & 167 / 5,369 & 7,882 / 1.65 ms**. The chunk
later moved 256 m → 1024 m (2026-12-09 re-arm: the draw-call-bound host pays
~40 ms of driver overhead for ~8,000 batches, so INSTANCES were traded for
DRAW CALLS — Castle Gate draw calls fell 385 → 335 while re-admitted
triangles rose; the fresh table lives in `PerformanceBudgets.ts`).

Guards: `test/client/engine/render/AureliaInstancedProps.chunking.test.ts`
(builds the real world, asserts shadow submission and the largest batch
sphere — restoring the sector key fails both with 6,735 instances),
`test/client/gameplay/CullingSystem.cullCenterMatrix.test.ts` (per-entry
`updateWorldMatrix` spy, so the compose cannot come back silently),
`test/client/frontier/PackPresenterSinglePerFrame.test.ts` (the presenter was
presented **twice** per frame — 0.16 ms once, 0.27 ms twice at 64 mobs,
scaling with the server population). Long form:
`docs/AGENT_DOCTRINE.md` §1, "The sphere the renderer tested".

And two from 2026-10-11, both reported as one screenshot of a menu and both
about what a backdrop does **not** own. No error, no warning, and in the first
case every measurement was green — the camera was on its documented pose, the
terrain was lit and fogged correctly, and the framing was verified by a test:

| Symptom | What looked right | What was actually wrong |
|---|---|---|
| The main-menu backdrop reads as "the camera doesn't know what to show" — a lit, fogged valley under a **flat grey void** | `LoginVista.start()` builds, lights, fogs and frames; the pose is asserted by a test that checks where the horizon lands | `scene.background`. `initScene()` leaves it as `Color(0x909090)` and the vista — which owns fog, the camera, the lights *and* the scene graph — never claimed it. The sky was inherited from whoever created the scene |
| The latest-updates panel sat somewhere different depending on how the player reached the screen, and read as a slab pasted over the scene | the panel's fetch and every fallback, all green | it was re-parented into the accessory column on every show, while its CSS was `left: 50%` + `translateX(-50%)` — a recipe that centres against the **parent**, so the same three lines put it somewhere else per parent. Plus two writers of one number: the column was 380 px and the list clamped itself to 460 px |

Three rules:

- **A backdrop has three halves — the geometry, the light, and the SKY.**
  Owning two and inheriting the third from whoever created the scene is how a
  correct valley ends up under a grey void.
- **`scene.background` is the same class of scene global as `scene.fog`:**
  save by reference, replace on start, put back verbatim on stop. A backdrop
  that saves one and not the other will eventually leak the other into a live
  match. And the sky's horizon stop should equal the fog colour, or the rim
  has a seam — the tell of a backdrop nobody finished.
- **`left: 50%` + `translateX(-50%)` is a centring rule about the PARENT, not
  the viewport.** An element that moves between parents cannot use it; use
  `position: fixed` with `left: 0; right: 0` and auto margins. And when a
  screenshot reads as unfinished, look at what is *not in the frame* before
  re-tuning what is.

Guards: the two `sky` cases in `test/render/LoginVista.test.ts` (removing the
`applySky()` call fails both; removing the background restore fails the first),
the two `placement` cases in
`test/client/engine/ui/MainMenuRenderer.newsFeed.test.ts` (moving the panel
back into the accessory column fails both), and the `root menu items` case in
`test/client/engine/ui/MainMenu.test.ts`, which pins the removed TECH DEMO —
CONTROLS entry on the **id** so it cannot come back under a relabel.

And one from 2026-10-14, found by opening the settings menu as a player rather
than as its author — the entire panel was one instance of the shape, and it had
been sitting in the tree for a week:

| Symptom | What looked right | What was actually wrong |
|---|---|---|
| "Invert Touchscreen Y-Axis" sat under a **touch** heading in a mouse-and-keyboard game; the mouse had no invert and no sensitivity at all, and no keyboard binding anywhere was rebindable | the panel renders, tabs switch, values persist, the invert demonstrably works — for touch | `graphicsQuality`, `frameRateLimit`, `motionBlur`, `bloom` and `vSync` were written to `localStorage` and read by NOTHING — a switch that changed nothing reads as a working preference. The mouse look path, `applyLookDelta`, read a hardcoded `rotationSpeed` with no invert sign and no multiplier in the file. And "which key does what" existed in five copies: `e` in `PickupSystem`, `KeyR`/`Digit[1-9]` in the combat assembly, `['w','W']` arrays in `PlayController`, the touch bar's descriptor list, and six UI panels' literals |

Four rules:

- **A control that reads nothing is a field that lies.** A settings switch is
  a promise the engine honours its value; a promise nothing keeps is
  indistinguishable from a working preference. Audit every persisted field for
  a consumer, delete the dead ones (with the reason in the docblock so they are
  not "restored"), and keep only what a reader really reads. Where a control
  only applies to some modes — the pixel tuning under `Raw`/`Passthrough` — dim
  and disable it, because a control that visibly changes nothing is worse than
  no control.
- **The invert belongs where the sign is, derived once.** `applyLookDelta` now
  delegates to the pure `applyLookDeltaToRotation` in `virtualStickMath.ts`,
  beside the existing `touchSensitivity` and `MAX_LOOK_PITCH`: one place holds
  the `invertY`/`invertX` signs, the `mouseSensitivity` multiplier, and the
  gimbal clamp both axes must survive.
- **A keymap is a mapping, so it has exactly one owner.** `KeybindingStore`
  (0-foundation, below every consumer) is that owner; the settings panel is its
  editor, the touch action bar derives its buttons from it, and every handler
  asks by action id. The prompts too — `PickupSystem`'s "[ E ]" bar and world
  billboard, and `FrontierLootPanel`'s hint, all read the live binding, because
  a hardcoded E starts lying the moment the key moves. A conflicting key is
  reported to the caller (swap vs keep), never silently stolen.
- **A capture listener must swallow the key it is capturing.** The rebind UI
  listens on `window` in the capture phase and `stopPropagation()`s: without
  it, the Escape being bound closes the menu, the Space re-triggers the focused
  button, and the F lands in the admin panel on its way in.

Guards: `test/client/foundation/KeybindingStore.test.ts` (23 tests — defaults,
merge onto an older store, observable unknown id, the conflict outcome and the
swap, the matcher's exact-modifier rule so plain E never fires on Ctrl+E, and
the one shared key-cap rule the prompts read),
`test/client/engine/ui/SettingsPanel.test.ts` (19 DOM tests — the capture
binds, Escape cancels, the captured key does not leak to the game, a conflicting
key becomes a decision, the capture is stood down on rebuild and destroy, the
tuning disables under every style that ignores it),
`test/client/engine/foundation/PlayController.mouseSettings.test.ts` (9 tests —
invert flips the sign, sensitivity scales the rate, the clamp survives both,
the editor toggle answers to the binding, and a chord-bound hold action
fires), plus 9 look-math cases and two touch-bar cases. All mutation-checked:
ignoring `invertY` fails 3, deleting the conflict outcome fails 3, never
disabling the sliders fails 1, dropping `stopPropagation()` fails 1, leaving the
literal P branch fails 1, keeping the modifier-skip fails 1, restoring the
skill-tree literal fails 2, applying the mouse knobs to a touch delta fails 1,
restoring the digit fallback fails 1, and removing the render/destroy cancel
fails 1 each. The store's duplicate-ids case caught a duplicated registry
entry inside the session that wrote it, and the review round caught a test
that passed against the private method while the call site it pinned was two
frames away — the guard now drives the real `update()`.

And one from 2026-10-29, found by a player rather than a test — every test
that existed about the mechanism was green, and the shape here is the mirror
of most entries above: the builder was not undone by a *later* pass, it was
**reading a tree an earlier pass had already moved**:

| Symptom | What looked right | What was actually wrong |
|---|---|---|
| After the first editor→play cycle ("P cycle"), models from the spawn library cannot be added visually — they show in the scene hierarchy and not in the viewport | `rebindSceneMeshes` exists *precisely* to rebind after a scene-root swap, runs from all three `WorldBuildService` sites plus the level-load path, and it did the right thing structurally: `meshMap.clear()` then traverse and bind | It traversed **the constructor-held `entityRoot` reference**, which `replaceSceneRoot` had permanently detached on that same swap (the mounted clone keeps the name; the held reference does not). So `meshMap` bound objects outside the scene graph — updating, hiding and destroying them became invisible work — and every entity created afterwards was `this.scene.add`-ed into a detached group: present in the ECS and the hierarchy, absent from the viewport |

And the tell was already in the tree: **three other subsystems had written
their own local recovery for the same detachment** (`PrefabPlacementSystem.
ensurePlacedPrefabMeshAttachment`, the sky dome, the Minecraft slice), and
the per-frame render window survived it by re-resolving the group **by name,
every frame**. The convention was there; the primary path just never joined it.

Four rules:

- **A recovery builder must re-target what it recovers against.** The rebind's
  job was to survive a swap the tree had already made; a held reference is the
  answer to the question as the tree *was*. This is the same family as
  "constructed is not wired, wired is not ticked": a rebind that re-traverses
  the detached tree is not a rebind, it is a re-traversal of a ghost — and it
  looks identical in the profile, because the work *does* happen, invisibly.
- **Three local recoveries for one detachment are a broken primary path
  wearing a coincidence.** When you find the same rescue written twice in
  other subsystems, the rescue is the evidence — go find the owner that never
  learned the trick. Here the fix was to make the primary path join the
  existing convention: one owner of the `'entityRoot'` name
  (`resolveEntityRoot` in `world/EntityRootOriginOffset.ts`, the module that
  already owned the per-frame lookup), one required `liveScene` parameter so no
  call site can silently forget to pass it.
- **A resolver's fallback must not leak into callers that need absence.** The
  same module now exports a function whose fallback is *the scene itself* —
  and the per-frame window offset must NOT use it, because writing the window
  offset onto the scene root displaces every top-level child at once. One
  function, two consumers, an explicit asymmetry recorded at the lookup:
  "handles the absence, NOT the fallback". A shared helper with a friendly
  default is the black-hole classifier wearing a utility's clothes.
- **When the fix makes side effects fall out "by construction", say which.**
  A restored entity's updates land on the bound live clone; destroying it
  removes it from the live tree (no clone ghosts); deserialize no longer
  materializes duplicates beside the mounted clones. Those are not separate
  fixes — they are what correctness of the one binding buys, and naming them
  is how the next reader knows not to re-fix them separately.

Guards: `test/client/render/EntityRenderer.rebindSceneRoot.test.ts` (5 tests
through the REAL binding path — `mesh.name = 'entity_<id>'` is how both the
constructor path and the rebind identify meshes, and a live group named
`entityRoot` inside a new scene stands in for the mounted clone), plus the
ripple set (WorldBuildService.playTransition, LevelPersistenceService ×2,
createGameLaunchCoordinator, ModeTransitionManager, EngineController).
Mutation-checked: reintroducing "rebind ignores `liveScene`" fails 3 of 5 —
both mesh-destination cases and the bind-in-place case; the two resolver
cases correctly stay green, since they never depended on the retarget. NOT a
validator rule, deliberately, in the same exclusion family as the floating
origin: a static rule cannot know which reference a scene-root swap detached,
and the defect's whole signature is *a correct traversal of the wrong tree*.
Deliberately out of scope, and the same shape again: the boot-root references
held by `PlayerModelSystem`, `WeaponPresentationSystem` and
`ScriptedLevelSystem`. Session record: `docs/SESSION_HANDOFF_2026-10-29_editorPcycle_rebind.md`;
committed `01212f74`.

---

## 4b. The Floating Origin — Two Spaces In One Scene Graph

`RenderOriginShift` moves the active level group by `-origin` and walks every
`userData.cullCenter` by the same delta, so **level geometry reports
`matrixWorld` in RENDER space while entity meshes report WORLD space**. Both are
correct. They are not the same, and before 2026-10-05 almost nothing downstream
knew which one it was holding.

Because the origin is snapped to the CAMERA, the two spaces **coincide at spawn
and diverge as you walk** — so every consumer of this data is correct in a fresh
session and wrong after a 256 m walk. That is the whole reason this took four
separate reports to pin down.

| Consumer | Symptom when it assumed one space |
|---|---|
| `CullingSystem._updateFrustumCulling` | level geometry vanishes as you walk out; binary, because the frustum test is binary and turning around puts the whole level behind the camera |
| `GameLaunchCoordinator.validateSpawnAgainstGround` | respawn **below the ground** on elevated terrain, so inside the citadel |
| `AdminVisualizer.ensureRoot` | debug overlay drawn a whole origin from the geometry it annotates — and with `depthTest: false` it covered the real world, which read as *invisible geometry* and *mobs vanishing* |
| `PlayerPossessionService.getGroundHeightAtWorldPosition` | editor→play handoff silently misses the terrain and spawns in mid-air |

The rules:

- **Declare the space where it is known, not where it is used.** `CullingSystem`
  entries carry `space: 'world' | 'render'`, set by the registrar that *knows*
  (`registerStaticLevelGeometryForCulling` knows its meshes are under the shifted
  group). A consumer cannot infer this.
- **Numeric world-space data is NOT affected by the shift.** Colliders are
  `(x,y,z,halfExtents)` tuples, not objects, and the nav grid is a `Uint8Array`
  anchored on the world origin. `PathfindingSystem`, `CollisionAuthoritySystem`,
  `findNearestWalkablePosition` and the mob spawner are therefore all correct and
  need no compensation — checking this before "fixing" them would have been four
  bugs invented. **Only `THREE.Object3D` transforms are in render space.**
- **A raycast against level geometry is a render-space operation.** The ray origin
  is in the target's space. Step in, cast, step back, and make the round trip
  visible in the code.
- **Debug overlays must be parented to what they annotate.** Parent to the level
  group and the overlay tracks every future rebase for free. Subtracting the origin
  per frame instead means being wrong the moment the parent changes.
- **`origin.y` is the reason this hid for so long.** On flat ground it is 0, so the
  vertical axis is shared and the bug is *accidentally* correct. It only appears
  somewhere elevated — which is exactly where players respawn.

Guards: `CullingSystem.originSpace.test.ts`,
`test/client/engine/runtime/RespawnAltitude.test.ts`,
`test/client/engine/editor/AdminVisualizer.overlaySpace.test.ts`. All three are
mutation-checked; reintroducing each bug fails 5, 3 and 3 tests respectively.

Two lessons from writing them, both of which cost real time:

- **A test whose fixture cannot reproduce the failure is worse than no test.** My
  first "after a rebase the probe misses" case used a 4000 m ground plane — wide
  enough that the world-space ray landed on it anyway, so the case passed against the
  bug. It also encoded a *wrong mechanism*: the X/Z is fine (the origin is the
  camera, so world−origin ≈ the right render column) and only the vertical round trip
  is broken. Pinning the real mechanism is what made the case discriminate.
- **An accidental pass is indistinguishable from a fix until you mutate.** Every one
  of these suites was re-run with the defect reintroduced. Three of my cases did not
  fail and were rewritten — including one FOV-shaped hole where the displaced mesh
  landed 44° off-axis, inside the 51° half-FOV.

---

And one from 2026-11-01, in the main menu, where the feature was complete and the
button could not be pressed:

| Symptom | What looked right | What was actually wrong |
|---|---|---|
| "the 52 games don't load from the main menu" — clicking a card did nothing at all | the catalogue, the browser, the launch path and the teardown were correct, and every test passed | The browser overlay was `zIndex: 1000` while the menu root is `OGUI.zMenu` (9000) and paints an opaque full-viewport scrim. The browser was **painted underneath the menu**: visible as a dim ghost, and every pointer press landed on the scrim instead of a card. The suite clicked with `card.click()`, which dispatches straight to the listener and never hit-tests, so it could pass on a card no player could reach. |

Three rules:

- **A synthetic click proves a listener, not a reachable control.** `el.click()`
  never asks what is on top. Anything whose whole job is "the player presses
  this" owes at least one assertion about the layer it lives on — a z-index
  compared against the chrome's own token, or a real-browser hit test. This is
  the same family as the canvas-menu note in §7: a page that ignores synthetic
  clicks is telling you the input path is the thing under test.
- **A layer is owned by the one it must sit above.** `zDialog` is the menu's
  token for "a modal over the menu"; a literal `1000` next to a `9000` root is a
  second owner that silently disagrees. When an element is appended to `body`
  and expected to cover a full-screen surface, its layer comes from that
  surface's token, not from a round number.
- **A modal must stop the thing behind it from answering.** The browser overlay
  never told the menu it existed, so ArrowDown moved a hidden selection and
  Enter launched the row underneath it; Escape hit `goRoot()` instead of
  closing the overlay. A full-screen DOM surface is not modal because it covers
  the pixels — it is modal when the keyboard owner knows it is there.

And the same shape's small cousin: `renderer.setFooter('MINIGAME — … [ ESC ] back
to menu')` wrote into `#cs-main-menu`, which is `display:none` for the whole
session. The message existed, was correct, and was rendered nowhere. The hint is
now its own `document.body` element, removed by `_teardownMinigame()`.

Guards: two cases in `test/client/engine/ui/MainMenu.minigames.test.ts`
(`Number(overlay.style.zIndex) > OGUI.zMenu`, and the modal-key case that also
proves Escape returns to the minigames screen) plus the `#minigame-hint`
existence/removal assertions in the launch case. Mutation-checked: restoring
`zIndex = '1000'` fails the first with "expected 1000 to be greater than 9000";
dropping the modal guard fails the second. The browser-level evidence - all 52
cards launched by a real pointer click, 0 page errors - lives in the handover
`docs/SESSION_HANDOFF_2026-11-01_minigames52.md`, because no CI suite has a
compositor.

---

## 4. The Doctrine Gate

The doctrine is executable, not aspirational:

```
npm run validate:doctrine          # errors block, warnings report
npm run validate:doctrine:strict   # warnings block too
```

`scripts/validate-agent-doctrine.mjs` encodes the shapes above as rules
(`child-appearance-collapse`, `cumulative-delta-compound`,
`silent-noop-helper-refresh`, `in-place-vector-mutation`,
`instanced-geometry-world-bake`,
`duplicate-mapping-ownership`, `black-hole-classifier-default`,
`type-discriminating-catch-all-else`, `minigame-launch-without-render-loop`,
`worker-main-thread-atomics-wait`, `shared-contracts-subpath-import`). Its own
self-test, `test/runtime/AgentDoctrineValidator.test.ts`, feeds each rule a
reduced version of the real bug — if a rule is ever refactored into uselessness,
that test fails first.

Suppress a finding with `// doctrine-allow` **plus a reason** on the line, or a
standing entry in `scripts/agent-doctrine-allow.json` (shape
`{ "ignore": [{ "rule": "...", "file": "...", "line": 123? }] }`; the loader
returns an empty list when the file is absent or malformed, so absence means
no standing exceptions — findings still report). An unexplained
suppression is a regression with extra paperwork.

Two doctrines are deliberately **not** automated, because static detection
lies and a gate that cries wolf gets ignored:

- *Fields that lie.* A field whose comment claims a guarantee must be shown to
  be read, or deleted. Check by hand: a `Map`/`Set` field used only through
  `.get()`/`.set()` is indistinguishable from a dead field, so no honest static
  rule exists.
- *Docblock guarantees.* Only review catches a comment that asserts something
  the code does not do.

---

## 5. Non-Negotiables

- **Authority.** Server owns authoritative state. Client reads snapshots and
  sends intents. Never let a client write authoritative state, and never
  duplicate a mapping that an owner already owns.
- **Disposal.** Every runtime-owned component registers its teardown. A new
  listener, node, subscription or DOM root must be removed on shutdown.
- **Determinism.** Preserve bootstrap phase order and idempotency. Do not
  introduce wall-clock or unseeded randomness into simulation paths; use the
  determinism shim.
- **Input context.** `InputContext = 'editor' | 'game' | 'ui'`. Reads go
  through `InputContextManager` / `InputRouter`.
- **Material style.** `MeshLambertMaterial` + `flatShading` for structural
  geometry (`client/src/assets/models/shared.ts`). Enemies are the deliberate
  exception (`MeshPhongMaterial`) because hit-flash needs per-variant emissive.
- **Public API first.** Plugin-facing behaviour goes through
  `PublicSystemRegistry` / `PublicEventBus`. No internal leakage.
- **Docs.** Root keeps exactly one overview markdown file (`ENGINE_OVERVIEW.md`).
  New detail goes to `docs/`.

---

## 6. Verify Before You Claim

Do not report a fix as working on the strength of a clean type-check. A
type-check cannot see a duplicate `const`, a bundler parse error, or a wrong
scene graph.

```
npm run type-check                        # server + client
npm run validate:architecture             # includes the doctrine gate
npm run validate:authority                # authority enforcement rules
npx vitest run --config test/vitest.config.ts test/path/to/File.test.ts
npm run validate:hardening                # full gate (architecture, authority, deletions, test-types, replay, streaming, scale, tooling, release, drift-bomb, jit)
npm run dev:client                        # webpack dev server for live checks
```

Standards:

- A change is done when a test or a live measurement proves it, and the
  evidence is stated (command + result).
- Prefer a regression test over a prose promise. If you fixed a bug from
  §3, the test that locks it is part of the fix.
- When you measure in the live editor, re-select and re-place inside the SAME
  evaluation block as the measurement — the page hot-reloads and clears scene
  state, so a split probe measures nothing and reads as "the fix failed".
- Never measure a saturated frame loop with `requestAnimationFrame`; it stops
  firing and the probe times out, which reads as a hang. Call the update
  function directly in a loop.

---

## 7. Working Here With Others

This repo is worked on by several agents at once, often in worktrees.

- `.kilo/worktrees/*` are other agents' copies. Scope every search to
  `client/src/**` or you will read their stale duplicates and reach the wrong
  conclusion.
- If a handover or another agent claims ownership of a file, do not edit it.
  Work around it; do not "fix" it.
- The tree is often dirty with unrelated in-flight work. Stage only your files.
- `historyApiFallback: true` — any unknown path returns `index.html` with HTTP
  200. Gate `fetch().json()` on `content-type.includes('application/json')` and
  do not swallow parse errors in a bare `catch {}`.
- Canvas-rendered menus ignore synthetic clicks; only real pointer input on a
  measured box works.
- **A reviewer's finding is a hypothesis, not a diff.** Verify the cited code
  before editing it. A finding on `WorldObjectStore` claimed `claim()` "checks
  only holder and range, never `serverAuthoritative`" — it does, at
  `WorldObjectStore.ts:252`, with a test already pinning it, because a
  concurrent session had added both while the review was still running.
  Applying that "fix" would have added a redundant guard to a file another agent
  was mid-edit on. Open the cited function, then decide.

---

## 8. Adding To The Doctrine

When you fix a bug whose failure mode is silent, make the lesson outlive the
session:

1. Add a rule to `scripts/validate-agent-doctrine.mjs` with the real file and
   line as provenance in the finding text.
2. Add a reduced reproduction of the bug to
   `test/runtime/AgentDoctrineValidator.test.ts` — the failure case **and** the
   legitimate case that must stay clean.
3. Add the shape to §3 of this file and to `docs/AGENT_DOCTRINE.md`.
4. If it is a whole subsystem's worth of traps, add or update the matching role
   in `.kilo/agents/`.

And two from 2026-10-14, the second time this exact shape has been found in the
mob render path, and the first time it was two owners rather than one broken
builder. Both halves were green. No test compared them.

| Symptom | What looked right | What was actually wrong |
|---|---|---|
| "In the online frontier the pack mobs are blocky, and some are placeholders."
Asked as "why is online different from singleplayer" | `FrontierPackPresenter` drew the rig, `PrefabSystem.toSpawnDef` drew the model, and both were right against their own code
| A model you just authored does not appear the size you authored it | The presenter scaled every body to the archetype collider height, which was right for the rig and destroyed the model |
| Health bars float above the mobs they belong to | The anchor came from the archetype collider, which a model no longer matches |

THE CORE SHAPE: **two builders of one mapping, each correct.

A tropical enemy prefab describes its appearance TWICE — an `assetKey` naming
a registered model, and a `compositeMesh` of hand-placed primitives. Both fields
have carried data since 2026-10-05 and nobody compared them, because nothing
forces a comparison: `PrefabSystem` renders one of them and the frontier pack
rendered the other. `WorldObjectStore.claim()` and the texture the material owned
were one owner each; this is the case where there are TWO owners of one mapping
and either can be right. The player sees it as a version difference: the same
`enemy_jungle_stalker` is a 22-mesh tiki witchdoctor in the world you can walk up
to in singleplayer, and a six-box stick figure in the zone you are currently
fighting in online. Both renderers were believed finished. Each had a passing
test suite. The composite was 6 parts against 22.

Three rules:

- **One rule, one module, called by both.** The decision is
  `resolvePrefabVisualSource` in `systems/assets/PrefabVisualSource.ts` and nothing
  else may ask "which body does this prefab draw". `PrefabSystem.toSpawnDef` now
  calls it instead of carrying its own `hasAsset()` test, and the presenter calls
  it instead of reading `compositeMesh` directly. The structural type is the two
  fields the decision reads, so a caller wanting a third has to come here and get
  reviewed. **A second reader of a mapping is not a convenience, it is a second
  owner** — and the second owner is where the next drift starts.
- **"Resolves", not "is present".** A key with nothing behind it must fall back to
  the body that IS there. `hasAsset` is the question; `assetKey !== undefined` is a
  different and weaker question that resolves through `EntityRenderer`'s `custom`
  branch into a grey wireframe box — one broken export silently removing an
  archetype instead of degrading one model.
- **A fit is a statement about a body.** The size fit belonged to the rig: it was
  authored at 1.19 m against a 1.8 m collider, so scaling to the collider was
  correct and the tier ordering fell out of it. A model is authored at final size
  on a rig nobody here chose, and the same fit that served the rig turned a
  0.73 m quadruped into a 4.4 m lorry. `wrapPackModel` now measures the body and
  touches nothing. Every number that had been derived from the archetype and was
  re-derived from the measurement in the same session — the health-bar anchor
  and its scale were a 3.0 m bar floating 1.6 m over a 1.39 m crocodile. **When a
  value is derived from a shape, changing the shape means re-deriving every
  consumer of it, and the consumers you did not know you had are the ones that
  bite.**

And the second shape in this one is the composite of two earlier lessons: the rig
was generation-one placeholder, the model is generation two, and the presenter
never moved forward because nothing marked generation one as superseded. The tell
is in the file header, which documents the 2026-10-05 work in detail and is
silently false about 2026-10-09.

Guards: `test/client/FrontierPackMobVisuals.test.ts` (19 tests: the drawn body IS
the model the prefab names, compared by part count AND part colours against the
registry's own instance of that key; drawn at authored size, scaled by nothing;
feet on the ground; the health-bar anchor and scale both from the measured body;
and the catalogue check now asserts the field the FIXED code reads, not the field
the bug read — the old assertion checked `compositeMesh` and could never
fail), `test/client/FrontierPackCompositeFallback.test.ts` (3 tests: the rig branch
keeps its tier ordering and collider agreement, and the same mock flipped restores
the model branch — a suite that can only produce the fallback cannot tell it
from the fix), `test/client/FrontierPackMobMotion.test.ts` (5 tests, now forcing
the composite branch, because a model has no `compositeAnimation` parts and the
motion machinery is real but has no subject on that branch — stated, not
hidden). All mutation-checked: reverting the presenter to the rig branch fails 2
visual tests with 6 parts against 22; deleting the model branch from the shared
rule fails the same 2; restoring the archetype anchor fails exactly 1. Long form:
`docs/AGENT_DOCTRINE.md` §1, "Two builders of one mapping".

And one found on 2026-10-21, in the render path, from the wave that shipped
the adaptive-quality work — the same shape wearing a fourth hat: the
mechanism is right, the MEASUREMENT it is built on is about the machine rather
than the code, and nothing in the code says so.

| Symptom | What looked right | What was actually wrong |
|---|---|---|
| The adaptive-resolution loop hunted: the scale moved up and down and never settled | the loop had a deadband, a median window and a settle window — all three present, all three documented | The deadband compared the MEDIAN against the target, the median window was one frame wide, and the settle window counted frames rather than milliseconds. Each was load-bearing and each was wrong by a factor: a loop that can change the thing it measures will eventually measure its own change. The same session also found a frame-time sample being taken in the UPDATE path (where §5's determinism rule lives) and a `renderer.info` counter reset that silently wiped the cinematic benchmark's accumulated totals. |

Three rules, and all three are about a measurement's SCOPE:

- **A frame-time measurement is a measurement of a MACHINE.** It belongs in
  the render path, never in the update path, and it must never be compared
  against a constant without saying which host produced it.
- **`renderer.info` is owned by every reader of it.** three.js resets those
  counters at the start of each `render()`, the PS1 pipeline issues several
  renders per frame, and the cinematic benchmark reads the same object.
  Borrow it, restore what you changed, and never reset the counters.
- **A feedback loop needs three parts, and each of them must be proven by a
  test that fails when the part is removed:** a deadband, a median window and
  a settle window. And an auto-downgrade of a PLAYER-FACING setting is the
  silent shape — the wave deleted a fully built
  `QualityTierController.applyAdaptive()` rather than wiring it, because the
  thing it would have changed belongs to the player.

Guards: `test/client/render/AdaptiveQuality.test.ts` (19 tests — bounds,
hysteresis, no-oscillation, the settle window, the warm-up, the wiring, the
tier band), `test/client/render/RenderBudgets.test.ts` (11 — the check
throws, the dev build fails through the render path, the production fold is
real), `test/client/render/QualityTier.test.ts` (4 — the deletion guard,
which first proves the REST of the class is still there, or it would pass on
any input whatsoever). All mutation-checked: removing the deadband, zeroing
the settle window, zeroing the warm-up, removing the band clamp, turning the
throw into a warning, un-wiring the loop and un-reading the tier each fail
the suite. Long form: `docs/AGENT_DOCTRINE.md` §1, "The frame the loop read".

And one from 2026-12-05, reported by a player in one line — "starting the
aurelia hub world loads into no world, just the skybox":

| Symptom | What looked right | What was actually wrong |
|---|---|---|
| AURELIA HUB loads the sky: HUD and minimap alive, camera on a sane pose, no terrain | `buildAureliaFrontierAsync` mounted the level correctly — the probe logged `BIG ADD Group:frontier_aurelia_frontier children=10593` | One frame later `finishAureliaFrontierLaunch → connectToPersistentHub → playOnline → prepareMultiplayerLobby('play_online') → hardResetRuntimeState → clearActiveLevel` ran `scene.remove(Group:frontier_aurelia_frontier, 10,611 children)`. The lobby precondition ran *after* the build, on the world the caller had just made. |

Three rules:

- **A reset is a precondition for the caller that has not built anything yet.**
  `prepareMultiplayerLobby` exists so a host/join started from the MENU begins
  clean. Both Aurelia launches build first and connect second, so for them the
  "clean slate" step was a deletion step — and it took the spawn resolver, the
  terrain sampler and the nav-mesh state with it, which is why the surviving HUD
  read a world that no longer existed. When you call a reset, ask what it assumes
  about the state *you* are in, not only what it guarantees about the next one.
- **The caller that owns the resource states the fact — and names WHICH part.**
  `preserveActiveWorld` is an explicit option threaded `connectToPersistentHub →
  playOnline → prepareMultiplayerLobby`; the coordinator does not sniff engine
  state to answer "is a world live" — and note this was a *deliberate override*
  in the first place: `hardResetRuntimeState` already refuses while `in_game`, and
  `prepareMultiplayerLobby` passes `allowInGame: true` to cross a match boundary.
  The override is right at the boundary and wrong for a caller that owns a fresh
  world; only the caller can tell the two apart. **The first fix skipped the whole
  reset and was itself the next bug:** it preserved the level group but also
  skipped the player/entity/input/network reset, so the player spawned bound to
  stale state with no control ("flying above the castle with no control"). The
  option therefore gates ONLY the world-teardown steps (`clearActiveLevel`,
  generated-map cleanup, spawn-point clear) via `preserveWorld`; everything that
  is not the world still resets. A resource-preservation flag must name the
  resource, not "the reset".
- **The hub already had this guard, and that is the tell.** `clearActiveLevel()`
  and `resetGameplayWorld()` both early-return on `persistentHubActive`, so
  `buildPersistentHub`'s world was protected and the frontier path's was not. A
  guard that one launch path needed and its twin never heard of is a missing
  option, not a missing flag in the engine.

Guards: 3 tests in
`test/client/engine/runtime/coordinators/MultiplayerRuntimeCoordinator.test.ts`
(the default resets with `preserveWorld: false`, `preserveActiveWorld` runs the
reset with `preserveWorld: true`, `playOnline` threads the option through).
Mutation-checked: forcing the reset back to a full skip fails the preserve case.
Live, through the real menu with real mouse input: the level group mounts with
10,653 children / 11,571 meshes and the camera inside it, where the same click
sequence previously ended on the skybox. Long form: `docs/AGENT_DOCTRINE.md` §1,
"The precondition that ran second".


## 9. Multi-Agent Worktree Workflow

Running many agents in parallel is how this repo moves fast, and it is also how
uncommitted work gets destroyed (see 2026-10-18 cleanup). Rules:

- **Short-lived worktrees only.** One wave = 1–3 days. Merge, delete worktree +
  branch the same day. A worktree older than one wave is a bug.
- **Stash is shared across all worktrees** (it lives in the common `.git`). Never
  `git stash` in a multi-agent session — commit WIP to the branch instead.
  `git stash pop` in worktree B can apply worktree A's stash.
- **File ownership.** Shared coordinator files
  (`ClientWorldRuntimeCoordinator*`, `phase5-ui.ts`, `UICompositionCoordinator`,
  `PrefabSystem`, `PrefabVisualSource`, `packages/shared-contracts/**`,
  `AGENTS.md`, `docs/AGENT_DOCTRINE.md`) are lead-only. Workers request changes;
  leads batch them during the merge pass.
- **One integration branch per team, never two waves on `main`.** Wave N+1 starts
  only after wave N is on `main`.
- **Validate per merge:** `npm run type-check`, `npm run validate:architecture`,
  `npm run validate:authority`, touched tests.
- **Verify before deleting:** `git merge-base --is-ancestor <branch> main`.
- Full playbook: `docs/WORKTREE_MULTI_AGENT_WORKFLOW.md`.

Team shape for 20 agents: 2 teams × (8 workers + 2 leads). Leads do no feature
code — they review, merge, resolve conflicts, write handover notes. Two leads per
team so one can merge while the other unblocks workers.

### Organic growth & delegation (see doctrine §11)

Agents grow competence with the task — files touched, traps sprung, tests
written — per session and per domain. When a task crosses an agent's domain
boundary, the agent delegates the slice to a parallel session instead of
improvising outside its domain. A hand-off carries the task, its acceptance test
(command + result), the in-scope files, known traps, and where the previous
session stopped, sent via `agent_manager` action=prompt plus a board post.
Parallel sessions only on disjoint files (two writers of one file is the
multi-agent duplicate-mapping bug); parallelize within a milestone on disjoint
files, otherwise sequential (free-credit discipline). The lead owns the merge
and the validation gate — a worker never merges.

### Co-Lead Steering & Meta-Orchestration (§12)

- **Role split:** Human Lead holds the keys (merges, scope pivots, playtesting); Co-Lead Agent holds the wheel (auditing reports, slicing disjoint scopes, generating deterministic acceptance tests).
- **Zero algorithmic interruption:** Agents must never prompt the Lead for mechanical decisions derivable from code, test runners, or dependency graph. Make the call, draft the patch, provide the verification command.
- **Dispatch format:** Every handoff work order contains: `Target`, `In-Scope Whitelist`, `Traps & Guardrails`, `Deterministic Acceptance Test`.