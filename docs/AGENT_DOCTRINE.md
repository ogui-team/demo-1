# Agent Doctrine

**Purpose:** the failures in this engine that cost real debugging time, written
down so they cannot be paid for twice — and, where a machine can hold the line,
executable so they cannot be reintroduced by accident.

The short contract every session is bound by is [`AGENTS.md`](../AGENTS.md) at
the repo root. This file is the reasoning behind it: what happened, why the
static check is shaped the way it is, and how to add the next rule.

---

## 1. The one shape

Three of the most expensive bugs in this engine were the same bug:

> **A builder produced the right per-child or per-frame value, and a later pass
> silently undid it. No error. No warning. Not even a wrong number in the
> entity data.**

| Symptom | The correct builder | The pass that undid it |
|---|---|---|
| Every enemy rendered as one flat monochrome blob | `createCompositeObject` authored six part colours for `enemy_bloodspawn` | `EntityRenderer.applyMaterialSettings` (`client/src/2-systems/render/EntityRenderer.ts:1352`) stamped the prefab's top-level preview swatch onto every mesh it traversed |
| Selection outline stopped following the selected object | selection tracked the object and asked for fresh bounds each frame | `THREE.BoxHelper.update()` is a no-op in this three build because `helper.box` is undefined — the call succeeded and changed nothing (`client/src/4-runtime/editor/tools/SelectionSystem.ts:599` documents the replacement) |
| Rotate gizmo handle slipped off the object while dragging | the drag produced a **cumulative** angle from drag start | the cumulative delta was `premultiply`-ed onto the live quaternion every frame, compounding it (`client/src/4-runtime/editor/tools/GizmoSystem.ts:1076`) |
| Object turned, but the gizmo **arrows stretched and shrank** while rotating | the drag axis was a unit `THREE.Vector3` | `THREE.Vector3.cross()` mutates its receiver, so reading the rotation sign with `axisDir.cross(worldDelta)` rewrote `axisDir` into the cross product — a 0.5-length vector. `setFromAxisAngle` then produced a quaternion with `lengthSq() = 0.8276`, and three.js turns a non-unit quaternion on a node into an implicit scale of `\|q\|²` (`GizmoSystem.ts:1095`) |

### The three.js corollary

The vector API is **half in-place**. `cross()`, `add()`, `normalize()` and
friends overwrite their receiver; `crossVectors()`, `addVectors()` and
`clone()` write somewhere else. A `const` vector can therefore be silently
rewritten *through an operator* while reading as immutable at every call site —
which is exactly how a `const axisDir` became a 0.5-length vector one line
before it was used as a rotation axis. The rotation stayed "correct-looking"
because the object still turned; only the handle's geometry was wrong.

**Any time a vector is used for two different purposes, use the copying form.**
The cost of the clone is zero next to the cost of debugging a node that
silently scales itself.

**The diagnostic tell, identical in all three:** entity/component data was
provably **correct** while the scene graph was uniformly **wrong**. If you are
staring at correct data and a wrong result, stop auditing the data. Go find the
later pass that collapses it.

### A local-space bake cannot represent an instance

In the 2026-10-21 Aurelia playtest, tree instances shared unit primitive
geometry and carried their authored scale only in `instanceMatrix`.
`applyVertexAOToGroup` baked ground proximity onto that shared local geometry,
so a tall tree received the unit primitive's ground gradient and was darkened
before its material reached the renderer. The cards looked bright by comparison
because their material did not consume vertex colours.

**A per-geometry bake must skip `InstancedMesh` unless it explicitly evaluates
each instance transform.** `VertexAO.ts` now returns before baking that shared
geometry. The regression is guarded by
`test/client/engine/render/VertexAO.test.ts`; the narrow
`instanced-geometry-world-bake` doctrine rule and its reduced failure/fix cases
are in `validate-agent-doctrine.mjs` and `AgentDoctrineValidator.test.ts`.

### Two corollaries

- **A catch-all `return` is a black hole, not a fallback.**
  `GridSpawnLibrary.normalizeCategory` returned `'whitebox'` for every category
  it did not recognise, which filed 24 enemy assets and 23 FX assets as
  throwaway blockout. The function did not crash; it quietly reclassified the
  library. A default is only a fallback if unknown input stays *observable* —
  propagate it, count it, or log it.
- **A field whose docblock promises a guarantee is worse than no field.**
  `rotationBase` / `dragStartRotation` were captured on every drag, never read,
  and the comment claimed "rotation delta is stable across all frames". During
  review that comment read as evidence. A promise in a comment must be
  traceable to the code that keeps it, or it must be deleted.

### The same shape in the identity path

Three bugs from 2026-10-04, found while moving character identity onto the
server. None is a later pass undoing a builder. All three are **a correct
answer to a question nobody asked.**

| Symptom | What looked right | What was actually wrong |
|---|---|---|
| Every player came back to an empty inventory after each deploy | the inventory write was correct, and the build succeeded | `usr_…` ids were minted into a `Map` and read back from the same `Map`. The data was written correctly **somewhere the server then forgot.** |
| Signed-in players locked out after exactly fifteen minutes | TTL 900s, one rejection code, clean reconnect logic | `verifyGameApiJwt` returned `null` for **every** failure, so `expired` and `bad_signature` produced the same hard socket close. |
| A green security test that asserted nothing | seven cases asserting a spoofed id was ignored | the parameter had been **removed from the signature**; vitest does not type-check, so the extra argument was silently discarded. |

The first is the `dist/` deletion from the other end. `DataPaths` fixed "written
somewhere that gets deleted". This is "written correctly and not read back" —
and the second one is `black-hole-classifier-default` again, in a validator:
six distinct failures collapsed into one opaque `null`, so the caller had no way
to respond differently and therefore did not try.

Four rules fall out of these, and all four are about **whether a thing can
change**:

- **A parameter kept after the trust was removed is a hole, not a transition.**
  "Retained in the signature only, so the change is visible in the diff" was
  right while callers were migrating and wrong the moment they had. Anyone
  reading the signature has to open the implementation to learn the obvious
  argument is dead.
- **A test can only fail if the thing it names can change.** When the
  capability goes, the guarding test has to be rewritten to assert the
  capability is *gone*. `resolvePlayerIdForConnection.length === 3` is worth
  more than seven cases passing a fourth argument.
- **A helper bound to a module-level singleton cannot be tested honestly.**
  `resolveOwnedCharacterForJoin` read through the exported `characterStore`, so
  a test that built its own store and asserted *ownership* was silently
  asserting against an empty one — the lookup returned `null`, the assertions
  that compared names passed vacuously, and the suite was green while proving
  nothing. It is now a method, so the receiver under test is the receiver the
  test built. **Ask what a test is actually reading.**
- **A negative check must assert its own scope.** A source-scanning rule whose
  region extraction silently matched nothing passes on any input, including the
  bug. Mine scanned half the file because the terminator regex did not match.
  Both failure directions are real: too narrow and the assertion is vacuous,
  too broad and it fails on unrelated code while the real signal is buried.
  Assert the extracted region is non-empty *and* bounded.

These are **not** in `validate-agent-doctrine.mjs`, deliberately. A rule for
"a test calls a function with more arguments than it declares" needs to resolve
imports and parse signatures — a mini type-checker that will produce false
positives, and a gate that cries wolf gets ignored. The "payload-keyed store
lookup" rule is the same story: it would be precise to write and it has never
fired on this codebase, because `player-id.ts` and `character-store.ts` both got
it right. Rules here encode shapes that have **already cost a session**.

### The divisor that deletes the feature (2026-10-06)

Reported as a rendering bug: *"the trees disappear when I turn my camera."*
The cull path was measured first and was **completely correct** — walker
consistent, zero contradictions between the tested sphere and the object's real
world position, `space: 'render'` translation right, three's own frustum test
right. There was nothing to find there, because **there was nothing to draw.**

| Symptom | What looked right | What was actually wrong |
|---|---|---|
| Trees, ferns and the deep-forest thicket do not exist anywhere on the map | the tree loop, the density function, and every cull entry — all individually correct | `AURELIA_TERRAIN_CONFIG.worldHalf` was `5000` while `AURELIA_WORLD_HALF` is `512`. `nx = x / worldHalf` therefore never exceeds `0.1024`, so every `smoothstep(0.3, 0.95, nx)` band evaluates to `0` on the entire map: forest density ≡ 0, all 5200 tree candidates rejected at `density < 0.08`, no `tree-trunk` batch ever created. |
| …and the same edit flattened the whole world | the heightfield still returned finite numbers, and the server returned the same ones | the spine, downs, forest band, ocean basin and edge rampart are the *same* normalised bands, so all of them vanished too: terrain relief collapsed from `98.8 m` to `7.0 m` — a plane with no ocean, no mountains and no rampart. |

Measured on the exact module webpack bundles (the alias points at **src**, not
`dist`, and so does the server's `tsconfig`), not inferred:

```
worldHalf 5000 -> density max 0.0000 | 0.0% of the map >= 0.08 | 0.0% > 0.35 | relief 7.0 m | no ocean
worldHalf 512  -> density max 1.0000 | 25.1% >= 0.08           | 17.7% > 0.35 | relief 98.8 m | ocean present
```

Three rules, and the middle one is the reason no authority check caught it:

- **A normalisation denominator is a fact about the world, not a tuning knob.**
  Band edges authored as `±1`, `-0.7..-0.88`, `0.9..1.0` are only reachable if
  the divisor equals the extent the coordinates actually live in. The moment it
  does not, the `smoothstep` calls stop being curves and become the constant `0`
  — and a constant is not an error state, so nothing throws.
- **"Consistent on client and server" is not evidence of correctness.** Both
  sides alias `@shared/contracts` to the same source, so both carried the wrong
  premise *identically*. Agreement proves there is one premise; it says nothing
  about whether the premise describes the world.
- **Attribute the stage, not the symptom.** The report named the camera, and the
  camera was innocent. Before debugging a pass, check that the thing it is
  supposed to process **exists** — count the instances, the batches, the
  entries. A build that produces zero of X and a render that hides all of X are
  indistinguishable from the player's seat, and only one of them has a fix in
  the render path.

**Guard:** `test/shared/aurelia-terrain.test.ts` — four assertions over a fixed
96×96 sweep (deterministic, so a failure reproduces), including one that asserts
the sweep itself sampled `GRID²` points so the other three cannot pass
vacuously. Mutation-checked: reintroducing `worldHalf: 5000` fails three of the
four, reporting `expected 0 to be greater than 0.35` and
`expected 6.999998782222495 to be greater than 40`.

This shape **is** automated, unlike the ones above, because it does not need a
type-checker: a sweep of two exported pure functions against one constant is
precise, has no false-positive mode, and cannot cry wolf.

### Two clocks, one fingerprint (2026-10-06)

One playtest, two reports, one shape: *"hosting a map gets me back to the server
browser"* and *"the other player renders but never moves."* Both were
comparisons that **type-check** — a `number` against a `number`, a hash against a
hash — where the two sides are not the same *kind* of thing.

| Symptom | What looked right | What was actually wrong |
|---|---|---|
| Hosting any map other than the frontier was refused and dropped back to the server browser | `_validateServerProtocol` compared the server's `colliderChecksum` with the local claim, refused on mismatch and closed the socket: the check itself was working | `getLocalColliderChecksum()` answered **the frontier's 219-box table for every map**, while `colliderChecksum` hashes the layout of the map this room actually runs — `212627f8` (1 box) for `default`, `027984d5` for `map_default`, `cd721f33` for `forest_arena`. `43c647f8 ≠ 212627f8` → `ERR_COLLIDER_SCHEMA_MISMATCH` at `JOIN_ACK`, which carries no map, so there was no map the claim could have been right about. |
| The remote avatar stood still while the wire moved | replication was correct and measured: over one window the join client's snapshot carried the host **4.20 m** across, and `syncFromPayload` queued it | `flushDelayedSnapshot` compared the SERVER's `Date.now()` stamp (~`1.79e12`) against `Engine.time.now()` — pinned to `0` by the determinism shim — so `targetTime = 0 - 50 = -50`, **no snapshot was ever eligible**, the buffer sat pinned at its cap of `8` and the queue counter never advanced. |

Measured, not inferred:

```
host map=default  -> server 212627f8 (1 box)   client 43c647f8 (219 boxes)   REFUSED
join client over 4.99 s:  engine=0ms   date=0ms   perf=4986ms
wire (host entity): 5.50 m     rendered avatar: 0.00 m     buffer: pending 8, queued 0
```

Four rules:

- **Type-compatible is not domain-compatible.** A timestamp minted on another
  machine and one minted on yours are not comparable; neither is a hash of one
  map's boxes beside a hash of another's. Before a subtraction or `!==`, name
  both sides out loud — *same clock? same layout?* If you cannot say it in one
  breath, the comparison is the bug, and it will not throw, because both operands
  are ordinary `number`s.
- **A frozen clock is not a slow clock.** `Engine.time.now()` and `Date.now()`
  both read `0` here (the shim patches the second to the first, and the first has
  no anchor and no tick source), so everything measuring elapsed time against
  them does not drift — it *stops*. A stopped feature is indistinguishable from
  an unwired one. Measure elapsed local time on `performance.now()` (unpatched,
  monotonic) and keep server stamps for ordering only.
- **A claim must be keyed by its subject.** The fix was not "make the check
  pass" — deleting or widening it would have been the easy wrong answer. The
  local claim became `getLocalColliderChecksum(mapId, sessionId)`, built from the
  same layout the server hashed, and the one handshake that cannot know its
  subject (`JOIN_ACK`) now **defers and says so** rather than answering with the
  wrong map's boxes.
- **A check that cannot fail is not a check.** Both halves are asserted in both
  directions: a drifted fingerprint must still close the socket, and a
  non-frontier room must still open one.

**Guards** (both mutation-checked):

- `test/client/ColliderHandshakePerMap.test.ts` — 14 cross-implementation parity
  cases (7 maps × 2 session ids, asserting the client's claim equals the server's
  own layout hash) plus 4 handshake behaviours. Ignoring `mapId` fails 13 of 19;
  removing the deferral fails 2.
- `test/client/PlayerModelSystemDelayedFlush.test.ts` — 6 cases over the real
  methods with an injected clock: drains after the delay, holds before it,
  ignores a server stamp of `0`, applies the newest eligible snapshot, refuses a
  stale one, keeps the cap. Restoring the stamp-vs-local deadline fails 6 of 6;
  dropping the ordering guard fails 1.

Evidence in `.artifacts/probe/mp-avatar.mjs`, which samples the wire snapshot and
the rendered avatar **in the same window** — before the fix `5.50 m / 0.00 m`,
after it `5.50 m / 5.50 m`. The standing version of that measurement is
scorecard stage **`m12_rendered_avatar_movement`**: `m11` had read
`getLastAuthoritativeSnapshot()` for its whole life and stayed green while every
remote avatar in the game stood frozen, because replication and presentation are
separate passes and a defect in the second is invisible to the first. Two
stages, two layers — a harness that samples only the source data cannot see a
defect in the pass that consumes it. `m12` reports `skipped` rather than `pass`
when no avatar group can be observed, so a stage that cannot see its subject
cannot report success either.

**Not automated as a validator rule, deliberately.** The detectable pattern
(`Engine.time.now()` or `Date.now()` compared with something called
`timestamp`/`stamp`) fires immediately on `PlayerModelSystem`'s own
`Math.max(snapshotTimestamp, Engine.time.now())`, which is a documented and
correct floor. A rule that cries wolf on the correct code beside the broken code
teaches readers to ignore it, which is the failure §2 exists to avoid. The guard
is the tests above; the standing hazard is listed in §6.

### Three Y's, one player (2026-10-06)

**Symptom:** every character hovers exactly 1.00 m above the ground, and the
camera floats with them — reported as "the characters are too high in the air"
and "the camera not knowing where to actually stand". Nothing errors, and every
number involved is individually correct.

**Three conventions meet on one player, and no type says which one a number is:**

| number | what it actually means | how you know |
|---|---|---|
| `player.position.y` — server authority, client prediction, the wire | the capsule **centre** | `PLAYER_STANDING_HALF_HEIGHT` documents "centre convention" outright; arena spawns sit at `y = 1` on a slab whose top is `y = 0`; Aurelia's spawn is `surface(2.9) + 1.0 = 3.9` |
| `getAureliaWalkableSurfaceHeightAt(x, z)` | the ground **surface** | the Sunwell anchor measures 2.9 |
| the avatar model root built by `createAvatarGroup` | the model's **feet** | the legs span y ≈ 0.005…0.555, the torso sits at 0.9, the head at 1.55 |

**Two consumers each added a "height above the feet" to the centre.** Both are
silent: the entity, the wire, the interpolation buffer and the terrain agreed in
the broken build *and* in the fixed one — only the drawn model and the camera
were wrong.

- `AvatarBuilder.AVATAR_ROOT_OFFSET_Y` was `0.925` (the model's own mid-height,
  which lands the feet ~7 cm high) and became `0` in commit `c5d1ca7` — a
  1200-file refactor whose entire commit message is "yes". At `0` the model's
  feet are drawn at the capsule centre: a 1.00 m hover.
- `syncCameraToLocalPlayerEntity` adds the standing eye height (1.65) and the
  third-person boom (1.8, documented as "boom height above the player's feet")
  to the centre as well, under a docblock that asserted "the player entity's
  origin is at the feet". The eye landed at `surface + 2.65`.

Measured live, two clients on `aurelia_frontier`, all three numbers sampled in
one window: `wire y 3.9 / avatar root y 3.9 / surface 2.9` before, and
`wire y 3.9 / avatar root y 2.9` after.

**Rules:**

- **A convention is part of the data.** When two subsystems exchange a Y, "centre,
  feet, or surface?" must be answered where the number is *created*. Reading it
  back out and guessing is how both of these happened.
- **The unit conversion belongs at the boundary, derived from the shared
  constant.** `AVATAR_ROOT_OFFSET_Y` is the centre→feet conversion and is now
  `PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT`; the camera subtracts the same
  constant once before adding an eye height. A third consumer will need it again —
  derive it, don't re-tune it against the model's dimensions.
- **A docblock that names the convention is load-bearing.** The camera's comment
  asserted the origin was at the feet, read as evidence during review, and
  stopped anyone checking. When a comment states which convention a number is in,
  it is part of the type system; when it lies, every consumer inherits the lie
  with no complaint.

**Mutation-checked:** `AVATAR_ROOT_OFFSET_Y = 0` fails 4 of 5 tests in
`test/client/AvatarGrounding.test.ts`, each off by exactly 1.0; removing the
`playerFeetY` subtraction fails 5 of 6 tests in
`test/client/CameraEyeHeight.test.ts`, "difference is 1" in every case.

**Not automated as a validator rule, deliberately** — for the reason §2 gives
for the other unautomated doctrines: which end of a capsule `3.9` sits on is not
visible in the syntax, and the grep that would fire (`position.y +`) hits
correct code in the same tree (`MinecraftSliceRuntime` adds its own eye height
to its own voxel player). A rule that cries wolf on the code beside the broken
code teaches readers to skip it. The guards are the two test files above; this
entry is what makes the next person adding a height offset ask which end of the
capsule it is measured from.

### The half-height that was the radius (2026-10-09)

**Symptom:** on `aurelia_frontier`, standing still on the spawn meadow, the
character visibly sinks into the ground every couple of seconds;
`[INPUT_REPLAY] Correction Applied` fires at that same cadence with
`correctionDistance ≈ 0.11…0.2` against a 0.05 threshold. The live log carried
the proof the whole time: `DOD_STATUS … Pos: 181.000,3.900,128.000` — `3.9` is
the SERVER's stance (`surface 2.9 + PLAYER_STANDING_HALF_HEIGHT 1.0`).

**Mechanism — the fourth Y of the same family:** the server clamps the
authoritative position to `surface + PLAYER_STANDING_HALF_HEIGHT` every tick
(`GameSession.sampleGroundHeight` → `MovementRuntime`), the avatar draws its
feet at `entity.y − PLAYER_STANDING_HALF_HEIGHT`, the camera subtracts the same
constant, and spawn ground-correction adds it. Client prediction alone passed a
literal total height of `1.6` (`height: crouchRequested ? 0.9 : 1.6`), which the
collision authority halves to **0.8**. So at rest the entity settled at
`surface + 0.8`: the drawn feet stood 0.2 m *inside* the terrain, every
reconciliation correction snapped the entity back to `3.9`, gravity sank it
again — a 0.2 m sawtooth whose period is the correction cadence. Crouch was
worse: the literal `0.9` was used as a total (half 0.45) against the server's
crouch half-height of `0.9`.

**Why it hid for years:**

- `PLAYER_COLLISION_RADIUS` (0.8) equals `1.6 / 2` **to the digit**. The client
  was internally self-consistent — radius-as-half-height and literal-total
  agreed with each other — and wrong only against the server. Two wrongs that
  agree numerically cover for each other; a coincidence of digits is not an
  invariant.
- The constant's docblock *asserted* the wrongness was deliberate: "It is the
  collision radius … the server carries its own copy in `MovementRuntimeConfig`,
  which is a separate number on purpose." It is not separate — both sides read
  the same `PHYSICS_CONSTANTS`, and a parity test (`test/core/PhysicsConstants.test.ts`)
  compares the key sets. The docblock was the guard, and it lied.
- `PhysicsConstants` promised that `isPositionValid` defaults its
  `playerHalfHeight` to `PLAYER_STANDING_HALF_HEIGHT`; the code said
  `(options.height ?? 1.6) * 0.5`. The promise is now code.
- `test/client/engine/runtime/EditorGravity.test.ts` pinned the bug outright:
  `expect(position.y).toBeCloseTo(0.8, 5)` — a regression test that can only
  fail if the *wrong* thing changes.

**Rules:**

- **A predicted body must be derived from the authority's constants, not
  re-specified.** Client prediction and server resolution must be two reads of
  one definition (`CLIENT_STANDING_CAPSULE_HEIGHT = PLAYER_STANDING_HALF_HEIGHT
  * 2`), or the gap between them is a standing desync waiting for gravity.
- **When two independently wrong numbers agree, neither can catch the other.**
  Check a capsule dimension against the SHARED constant, not against the other
  local number it happens to match.
- **"Separate on purpose" is a claim that must name the reason.** If a docblock
  says two copies of a number diverge deliberately, the next reader is entitled
  to ask where the parity lives; here it did not exist.

**Mutation-checked:** reintroducing `height: crouchRequested ? 0.9 : 1.6` fails
3 of 3 tests in `test/network/StandingCapsuleParity.test.ts` (settle at exactly
`surface + 0.8`, difference 0.2 every time) and 1 of 1 in `EditorGravity.test.ts`.

**Not a validator rule, deliberately** — same reason as the entry above: which
half-height a literal encodes is not visible in the syntax. The guard is the
parity test, which pins BOTH ends of the contract — what prediction passes down
and where it settles.

---

### The texture the material owned (2026-10-09)

**Symptom:** every world label on `aurelia_frontier` leaked its GPU
texture on every editor/play cycle — ~20 authored labels, each a
`CanvasTexture` (512×96), never released, while the rebuild after each
P-toggle allocated a fresh set. No error, no warning: the teardown ran,
and its comment claimed it disposed "every geometry and material under"
the level group.

**Mechanism:** `clearActiveLevelHelper`'s traverse keys on the presence
of a `geometry` to catch line-ish primitives (`Line`/`LineLoop`/`Points`
extend `Object3D`, not `Mesh`). A `THREE.Sprite` also has a `geometry` —
but it is the **same module-level quad for every sprite in the process**
(`_geometry` in three's `Sprite.js`). So per label the traverse did two
wrong things:

1. `sprite.geometry.dispose()` — released the shared quad ~20 times per
   teardown: a resource the level does not own, forcing a re-upload for
   every sprite still alive (enemy health bars, the pickup prompt).
2. `sprite.material.dispose()` — released the `SpriteMaterial` but not
   its `map`. **Disposing a material does not dispose its texture.** The
   level-owned `CanvasTexture` survived every cycle.

The fix handles sprites BEFORE the geometry-keyed rule: skip the shared
geometry, dispose the material, and dispose the map when it is a
`CanvasTexture` — the exact type `createLabelSprite` draws. The
`instanceof` guard is an ownership statement, not a type detail: a
sprite material carrying a cached `Texture` (not a label canvas drawn
for this level) must have its material released without releasing a
texture someone else still holds.

**Why it hid:** the teardown comment was true for everything it named —
meshes and lines WERE disposed — and the sprite case read as covered by
the same rule ("it has a geometry"). The defect was in what the rule did
not say: whose geometry, and what the material still referenced. Same
family as the `frustumCulled` row: a dispose call is owned by every
reader of the resource, and "disposed" was asserted one level short of
the GPU resource.

**Rules:**

- **Disposal ownership runs one level deeper than the object graph.**
  `material.dispose()` releases the material, not the `map`. Whoever
  creates a GPU resource owns its `dispose()`; before calling a teardown
  complete, check the references the disposed objects still hold.
- **A shared module resource is nobody's to release.** A traverse that
  keys on "has a geometry" must ask whether that geometry is THIS
  tree's before disposing it.

**Mutation-checked:** `test/client/engine/runtime/
ClientWorldRuntimeCoordinator.levelTeardown.test.ts` — deleting the
sprite branch fails the first suite (texture `dispose` called 0 times),
disposing the shared geometry fails its "not called at all" assertion,
dropping the `instanceof` guard fails the non-canvas-map case. Three
mutations, three distinct failures.

**Not a validator rule, deliberately** — whether a texture is
level-owned or cache-owned is semantic (a label canvas vs a
`GltfModelCache` texture), which is the "static detection lies"
category of §2. The guard is the test above.

---

### The answer that arrived late (2026-10-06)

**Symptom:** two-browser playtest on `aurelia_frontier`. The join client logged

```
[SpawnSystem] findSpawnPosition called with no preferredPosition and no installed
player spawn resolver; falling back to the world origin. On Aurelia that is inside
the citadel keep.
[DESYNC_CRITICAL] Adopting the authoritative position ... correctionDistance: 221.01
```

three times in the first minute (probe ticks 46, 927, 47; the user's own session
saw 51 and 5491), plus `[PERF_WARNING] Physics Desync Detected ≈ 2.9`. The player
stood inside the Crownspire keep and teleported.

**Why it looked like netcode:** `correctionDistance` is a reconciliation metric and
everything around it speaks of prediction error. But 221.01 is not a prediction
error, it is a coordinate — `|Sunwell ring (178, 3.9, 128) − world origin (0,1,0)|`.
The first question for any desync report is *which known landmark is that
distance*, because the report is telling you where the client thinks it is.

**The chain, all of it local:**

1. `game_start` → `handleMultiplayerGameStart` → `clearActiveLevel()` (clears the
   spawn resolver by design) → `buildMatchLevel(sessionId, 'aurelia_frontier')`.
2. That method's aurelia branch sets the collision layout and starts
   `buildAureliaFrontierAsync` as a **floating promise** — "the real group is
   produced later" — then returns a detached placeholder.
3. The handler calls `ensureLocalPlayerEntity()` synchronously: no registered
   point (installed when the promise *lands*), resolver answers null → base =
   `{x:0,y:1,z:0}` → warning → player at the keep.
4. The promise lands a world-build later and `registerAureliaSpawnPoints()`
   installs the meadow point and the resolver — for a player already spawned.
   `lastKnownPlayerPosition` deliberately survives clears, so the origin is
   never forgotten and re-enters the base chain on later spawns.
5. The server spawns at the Sunwell ring; every reconciliation thereafter sees
   ~220 m of disagreement.

**The fix:** call `registerAureliaSpawnPoints()` inside the async-placeholder
branch, *before* the floating promise starts. Nothing in it needs the world —
the point and the resolver are `AURELIA_STARTING_SPAWN` plus the **analytic**
surface height (`getAureliaWalkableSurfaceHeight` is a pure function of (x,z),
a wrapper over shared-contracts). The async build still calls it when it lands,
which is idempotent (clear + register the same point) and keeps the resolver
following the terrain across rebuilds.

**Measured, two clients, same probe:**

| tell | before | after |
|---|---|---|
| `[SpawnSystem] …falling back to the world origin` | 1 (join) | **0** (both) |
| `DESYNC_CRITICAL correctionDistance` | 221.01 ×3 | **0** |
| `Massive position correction` / `Physics Desync` / `Adopting the authoritative` | present | **0** |
| worst `correctionDistance` | **221.01** | **3.0** (`INPUT_REPLAY`) |

The residual 3.0 is the client's meadow anchor against the server's randomly
chosen point on the radius-3 ring around it: server authority doing its job,
bounded by the ring radius instead of by the map diagonal.

**Mutation-checked:** deleting the `registerAureliaSpawnPoints()` line from the
branch fails all 3 tests in
`test/client/engine/runtime/ClientWorldRuntimeCoordinator.frontierSpawnAnswer.test.ts`
(resolver null at build kickoff, origin spawn, origin warning) — "difference is 3".

**Why a test and not a validator rule:** "a branch that returns before its work
is done, consumed synchronously by its caller" is only wrong *given the caller*,
and `buildMatchLevel` also has callers that await. A static rule on the branch
would fire on correct code. The guard asserts the call site and the timing by
running the real branch against a `buildAureliaFrontierAsync` whose promise never
settles — the window production was wrong in, held open.

---

### The sky the backdrop did not own (2026-10-11)

**Symptom:** the main menu's backdrop reads as "the camera doesn't know
what to show" — a lit, fogged valley under a **flat grey void**. Every
subsystem reports success: the vista builds, lights, fogs and frames; the
terrain is lit and fogged; the camera is on its documented 260 m / 95 m /
52° pose; the pose is verified by a test that asserts the horizon lands in
the upper third.

**What was right:** all of `LoginVista.start()` — `buildWorld`,
`buildLights`, `applyFog`, `applyPose`.

**What was wrong:** `scene.background`. `initScene()` leaves it as
`new THREE.Color(0x909098)` — a placeholder clear colour — and the vista,
which owns fog, the camera, the lights *and* the scene graph, never claimed
it. The sky was inherited from whichever module happened to create the
scene first.

**Why it hid:** nothing asserts on `scene.background`, and the missing
piece is ABOVE the horizon — outside the region every measurement looks
at. The camera was legally placed, so "fix the framing" sends you to the
one thing that was right. Three render-specific traps stack on that:

- `scene.background` and `scene.fog` are the **same class of scene
  global**. A backdrop that saves and restores one and not the other will
  eventually leak the other into a live match.
- The sky's horizon stop should equal the fog colour. Anywhere else and
  the rim shows a seam, which is the tell of a backdrop nobody finished.
- A `CanvasTexture` used as a background is stretched, not tiled — so an
  8×256 canvas is a complete gradient and costs one small upload, and a
  skybox or re-centred sphere is pure ceremony.

**Rules:**

- **A backdrop has three halves — the geometry, the light, and the sky.**
  Owning two of them and inheriting the third from whoever created the
  scene is how a correct valley ends up under a grey void.
- **Save by reference, replace on start, put back verbatim on stop** —
  for every scene global the backdrop touches, not just the ones it was
  first written to own.
- **When a screenshot reads as unfinished, look at what is NOT in the
  frame** before re-tuning what is. The camera, the fog and the framing
  were all measured and all correct; the defect was the sky.

**Mutation-checked:** `test/render/LoginVista.test.ts` — the two `sky`
cases (restores the previous background on stop; shares one texture and
keeps it across a composition change). Removing the `applySky()` call
fails both; removing the `scene.background` restore fails the first.

### The panel that moved because its parent changed (2026-10-11)

**Symptom:** the latest-updates panel sat in a different place depending
on how the player got to the root screen, and read as a tall slab pasted
over the 3D scene.

**What was right:** the panel's content, its fetch and every fallback in
it — all covered and green.

**What was wrong:** it was re-parented into the accessory column on every
show, while its CSS was `position: absolute` with a `left: 50%` +
`transform: translateX(-50%)` pair. That recipe centres an element against
its **containing block**, so the same three lines put it in a different
place depending on which parent it sat in at that moment.

**Rules:**

- **`left: 50%` + `translateX(-50%)` is a centring rule about the PARENT,
  not the viewport.** An element that moves between parents cannot use it.
  `position: fixed` with `left: 0; right: 0` and auto margins centres
  against the viewport on every path.
- **A second writer of one number is a live bug, not a tidiness
  problem.** The menu column was 380 px and the list clamped itself to
  `clamp(320px, 50vw, 460px)` — on a wide screen the list asked for 460
  inside a 380 column and the 460 max silently did nothing, while the
  item descriptions wrapped to three lines in a 356 px box.
- **A write-only field is a dead field.** The `updatesBelowVisible`
  boolean I introduced stored a fact nothing read; the doctrine's
  "fields that lie" section covers comments that claim guarantees the
  code never provides, and this is the same shape with no comment at all.

**Mutation-checked:** the two `placement` cases in
`test/client/engine/ui/MainMenuRenderer.newsFeed.test.ts` — moving the
panel back into the accessory host fails both.

---

### The sphere the renderer tested (2026-10-10)

**Symptom:** the frontier mode runs at a fraction of the frame rate the rest of
the engine manages. No error, no warning, no diagnostic. The per-system profiles
are green because the cost is not in a system — it is in the render graph the
systems hand to three.js.

**The report was "shadows, or colliders, or something called often"** — three
symptoms of one cause, and the one that names the cause is the instancing.

**What was right:** `AureliaInstancedProps` bakes 63,342 props into 111
`InstancedMesh` batches. One draw call per batch, a scratch matrix per instance,
shadow casters limited by name — every one of those is correct and measured.

**What was wrong:** the batch key was `${regionId}:${name}:…` over a 3×3 sector
grid on a 10 km map, so one batch spanned **3.33 km** and its bounding sphere
covered the whole sector. three.js tests a *sphere*, not a batch:

```
WebGLShadowMap.renderObject: !object.frustumCulled || _frustum.intersectsObject(object)
```

A sector-sized sphere intersects the sun's ±48 m ortho box no matter where the
player stands, so the entire sector was rendered into the 2048² shadow map.
Measured on the real build, around a player standing in the Verdant Deep:
**15,636 tree and rock instances submitted, for a handful inside 48 m that can
land in the map at all.** The main pass paid the same shape — the distance
budget is `cullMaxDistance + cullRadius`, and the radius was the sector's, so
the effective cull distance was ~3.5 km and ~30,000 instances drew per frame.

**The fix:** key the batches by a 256 m spatial chunk instead of a sector, so the
sphere the renderer tests is the sphere you can afford to submit. The `regionId`
parameter was removed from the `add*` methods rather than left as decoration —
the caller's opinion about where a prop is is exactly what a second owner looks
like.

| measured on the real build | sector 3,333 m | chunk 256 m |
|---|---|---|
| shadow instances, spawn meadow | 2,501 | **76** |
| shadow instances, Verdant Deep | 15,636 | **167** |
| main-pass instances, either | 30,485 / 32,982 | **5,369 / 7,882** |
| cull entries | 665 | 8,169 |
| `CullingSystem` pass | 0.21 ms | **1.65 ms** |

The last row is the honest cost, and it is why the chunk is 256 m rather than
160 m: 15,512 entries measured 6.4 ms a pass, over
`PerformanceBudgets.cullPassWarnMs` (2.5). Skipping the compose for entries
whose centre comes from `cullCenter` brought that to 2.9 ms, and 256 m brings
the pass to 1.65 ms — inside the budget, with the shadow geometry down 97 %.

**Three rules:**

- **An instanced batch's bounding sphere is its culling granularity.**
  Instancing is a draw-call optimisation whose cost is a coarser frustum test;
  past a certain batch size it stops being one and starts being a culling
  disable. The lever is the size of the tested thing, not the number of draw
  calls, and three.js has no per-instance frustum test to hold on to.
- **A sphere test is only as good as the sphere.** "The per-light frustum test
  stops far objects entering the shadow map" was true and useless at the same
  time: the test ran, it just always passed. Check what the test is *against*,
  not that it exists — the §3 `frustumCulled` lesson with the sphere as the
  reader.
- **The fix buys CPU with GPU; spend both budgets on purpose.** Chunking moves
  cost from the shadow map into the cull pass, so the chunk size is chosen
  against `cullPassWarnMs` rather than against taste, and the measurement that
  picked it is in the constant's own docblock.

**Guards:** `test/client/engine/render/AureliaInstancedProps.chunking.test.ts`
builds the real world and asserts the shadow-pass submission and the largest
batch sphere — restoring the sector key (3,333 m) fails both cases (6,735
instances at the meadow). `test/client/gameplay/CullingSystem.cullCenterMatrix.test.ts`
spies on `updateWorldMatrix` per entry so the compose cannot come back silently.
`test/client/frontier/PackPresenterSinglePerFrame.test.ts` locks the presenter to
one presentation site — it was being presented **twice** per frame, measured at
0.16 ms once / 0.27 ms twice at 64 mobs, scaling with the server's population.

**Why tests and not a validator rule:** "this batch's bounding sphere is too big
to cull" is a runtime property of a geometry the builder produced. A regex for a
chunk size literal is a guard on the *choice*, and it is in the test — but the
*bug* is only observable by building the world and testing the sphere, which is
what the behavioural case does. §2, "static detection lies".

### The settings menu full of controls that read nothing

And the last one, from 2026-10-14, found by opening the settings menu as a
player rather than as the author — the whole panel was one instance of the
shape, and it had been sitting in the tree since the HUD sprint:

| Symptom | What looked right | What was actually wrong |
|---|---|---|
| "Invert Touchscreen Y-Axis" sat under a **touch** heading in a game whose primary input is mouse and keyboard; the mouse had no invert and no sensitivity at all, and a full audit of the keymap found the keyboard had no rebindable bindings anywhere | the panel renders, tabs switch, values persist | `graphicsQuality`, `frameRateLimit`, `motionBlur`, `bloom` and `vSync` were written to `localStorage` and read by **nothing**. `joystickStyle` was offered, stored, and consumed by nothing until the sticks were rebuilt that same week. The invert flag itself was real and wired — for **touch only**, via `calculateTouchInputDelta` — while the mouse look path, `applyLookDelta`, read a hardcoded `this.rotationSpeed` with no invert sign and no multiplier anywhere in the file |

Four rules, and the first is the one this whole file exists to say:

- **A control that reads nothing is a field that lies.** This is the §4
  "fields that lie" rule with a UI on it: a switch in a settings panel is a
  *promise* that the engine honours the value, and a promise nothing keeps
  reads exactly like a working preference. Five of them shipped in one panel.
  Before removing them wholesale the audit grepped every consumer of each
  field (`graphicsQuality`, `frameRateLimit`, `motionBlur`, `bloom`, `vSync`
  → zero readers), and the removal is recorded in the panel's own docblock so
  the next person does not "restore" them as a regression. What remains is
  only what the render pipeline really reads: the visual style, and the
  pixel/colour/dither tuning — and the tuning rows now go dim and disabled
  while the selected style ignores them, because a control that visibly
  changes nothing is worse than no control.
- **The invert belongs where the sign is, derived once.** The mouse invert
  did not exist, and the place to add it was not the handler that had the
  literal: `applyLookDelta` now delegates to the pure
  `applyLookDeltaToRotation` in `virtualStickMath.ts`, which is where the
  `invertY` / `invertX` signs and the `mouseSensitivity` multiplier live, next
  to the existing `touchSensitivity` and `MAX_LOOK_PITCH` clamp. Two knobs,
  one function, one clamp to protect — and the tests pin the look math rather
  than the panel.
- **A keymap is a mapping, so it has exactly one owner.** Five copies of
  "which key does what" existed: `e` in `PickupSystem`, `KeyR` + `Digit[1-9]`
  in the combat assembly, `['w','W']`-style arrays in `PlayController`, the
  touch action bar's descriptor list, and the `o`/`m`/`Tab`/`i`/`t`/`p`
  literals in six UI panels. All of them now read
  `KeybindingStore` (0-foundation, below every consumer), the settings panel
  is its editor, and the touch bar derives its buttons from it — so a rebind
  is one write that every consumer and every prompt follows. The prompts too:
  `PickupSystem`'s "[ E ]" DOM bar, its world-space billboard, and
  `FrontierLootPanel`'s hint used to be hardcoded and would have started lying
  the moment a player moved the key. And the store's conflict handling returns
  `conflict` to the caller instead of silently stealing the other action's
  key — the same `black-hole-classifier-default` shape wearing a keymap.
- **A capture listener must swallow the key it is capturing.** The rebind UI
  listens on `window` in the capture phase and calls `stopPropagation()`.
  Without it, the key being bound also fires the game behind the panel: the
  Escape the player presses to cancel closes the menu, the Space they bind
  re-triggers the focused button, and the F they wanted for "interact" opens
  the admin panel on its way in.

Guards: `test/client/foundation/KeybindingStore.test.ts` (23 tests: the
registry's defaults, the merge onto an older store, the observable unknown id,
the conflict outcome, the swap, the matcher's exact-modifier rule — plain
E must not fire on Ctrl+E, and the one shared key-cap rule the prompts read),
`test/client/engine/ui/SettingsPanel.test.ts` (19 tests over the real DOM:
the capture binds, Escape cancels, the captured key does not leak to the game,
a conflicting key produces a decision, the capture is stood down on rebuild
and on destroy, and the video tuning disables under every style that ignores
it), `test/client/engine/foundation/PlayController.mouseSettings.test.ts`
(9 tests: the invert flips the sign, the sensitivity scales the rate, the pitch
clamp survives both, the editor toggle answers to the binding, and a
chord-bound hold action fires), plus 9 look-math cases in
`test/client/engine/runtime/virtualStickMath.test.ts` and two touch-bar cases.
All were mutation-checked: ignoring `invertY` fails 3, deleting the conflict
outcome fails 3, never disabling the tuning sliders fails 1, dropping
`stopPropagation()` from the capture fails 1, leaving the literal P branch
fails 1, keeping the modifier-skip in the held state fails 1, restoring the
skill-tree literal fails 2, applying the mouse knobs to a touch delta fails 1,
restoring the slot-digit fallback fails 1, and removing the render/destroy
cancel fails 1 each. Two of those earned their place the hard way: the
duplicate-ids case caught a real duplicated registry entry inside the session
that wrote it, and the touch-path guard initially drove the private
`applyLookDelta` while the call site it pinned was two frames away inside
`update()` — it now runs the real frame loop.

**Why tests and not a validator rule:** "this setting is read by nothing" is a
call-graph question about a field whose readers may be in any layer — §2,
"static detection lies". The honest cheap version is the audit that produced
the removals (grep each persisted field, keep what has a consumer, delete what
does not, record the reason), and the guard is that what SURVIVES is pinned by
a test through the real consumer: the invert through the look math, the keys
through the store's matcher, the prompt through `describeBinding`.

---

### Two builders of one mapping (2026-10-14)

**The report:** "In the online frontier the pack mobs are blocky, and some are
placeholders." Asked as "why is online different to singleplayer" — which is the
question that found it, because the online zone was never the one with the
articulated enemies.

**What each half was.** `FrontierPackPresenter` read a prefab's `compositeMesh`
and built the 6-part rig. `PrefabSystem.toSpawnDef` read the same prefab's
`assetKey` and built the 22-mesh model. Both were correct against their own
code. Both had a passing test suite. Nothing compared them, because the two
fields had carried data on every tropical enemy prefab since 2026-10-05 and
neither reader knew the other existed.

**Why the whole catalogue was ambiguous.** A tropical enemy prefab describes its
appearance twice: `assetKey` naming a registered model, `compositeMesh` a
hand-placed rig. `PrefabSystem` had documented the ORDER it wanted
(`assetKey` wins when it resolves) in a comment above a ternary. The presenter
answered a different question — "is there a composite?" — and never asked
about the model at all.

**The rule that came out of it.**

1. **One rule, one module, called by both.** `resolvePrefabVisualSource` in
   `client/src/2-systems/gameplay/systems/assets/PrefabVisualSource.ts` is the
   only place that may answer "which body does this prefab draw". The module
   declares its input structurally — the two fields the decision reads, nothing
   more — so a caller wanting a third has to come here.
2. **"Resolves", not "is present".** `hasAsset(key)` is the question.
   `assetKey !== undefined` is a weaker one that resolves through
   `EntityRenderer`'s `custom` branch into the grey wireframe box: one broken
   export silently removes an archetype instead of degrading one model.
3. **A fit is a statement about a body, and it does not transfer.** The rig was
   authored at 1.19 m against a 1.8 m collider, so scaling to the collider was
   correct and the tier ordering fell out of it. A model is authored at final
   size on a rig nobody chose, and the SAME fit that served the rig turned a
   0.73 m quadruped into a 4.4 m lorry. `wrapPackModel` measures the body and
   touches nothing.

**The consumers nobody knew existed.** `MobVisual.bodyHeight` was added in the
same session because the health-bar anchor and scale were both derived from the
archetype collider: the bar anchor was `halfExtents.y * 2` and the scale was
`mesh.scale.y`, which for a model is 1 — so a 1.39 m crocodile under a 3.0 m
collider got a 3.0 m bar floating 1.6 m above its head, at 1x width. Two numbers
derived from a shape, both wrong once the shape changed, and neither had a test.

**The guards, and the one that was lying.** `FrontierPackMobVisuals.test.ts`
asserts the drawn body IS the model the prefab names — part count AND part
colours, compared against the registry's own instance of that key. Its old
catalogue check asserted `compositeMesh` parts, the field the BUGGY code read,
so it could never fail; it now asserts the field the fixed code reads, and
`compositeMesh` staying populated is asserted separately so the fallback stays
honest. `FrontierPackCompositeFallback.test.ts` forces the composite branch by
mocking the module, and flips the same mock back to prove the model branch
returns — a suite that can only ever produce the fallback cannot tell the
fallback from the fix. `FrontierPackMobMotion.test.ts` forces the composite
branch too, because a model has no `compositeAnimation` parts and the motion
machinery is real but has no subject there — stated in the file header rather
than left to look like a passing idle animation.

**Not automated, deliberately.** "reads only `compositeMesh`" is not detectably
wrong — both fields exist, both are legitimate, and a flag reader index cannot
tell an owner from a browser. The old rule was correct in isolation; the defect
was that there were two of them. A grep-based gate would have to know which
reader is the owner, which is exactly the question being answered. The executable
half that DID get automated is the re-fetch: `createBestAvailableInstance`
guarded `!cache.has(key)`, and `cache` holds only successes, so every caller
after a 404 paid the full round trip again — one 404 per caller, forever,
invisible while the only caller spawned a single entity at a time and a storm of
hundreds once the pack called it. §2, "static detection lies".

### The frame the loop read (2026-10-21)

The adaptive-resolution wave shipped a feedback loop that HUNTED: the internal
scale moved up and down and never settled, and every per-system profile was
green while it happened.

The loop had all three of the parts a feedback loop needs — a deadband, a
median window, a settle window — and all three were documented, and all three
were wrong by a factor:

- the deadband compared the **MEDIAN** against the target, so the window
  itself decided whether the loop was allowed to act;
- the median window was **one frame wide**, so one slow frame moved the scale;
- the settle window counted **frames** where it had to count **milliseconds**,
  so on a machine that was not hitting the target the window elapsed before
  the measurement it was supposed to stabilise.

The shape is the fourth hat of the shape this document is about: the mechanism
is right and the **MEASUREMENT it is built on is about the machine rather than
the code**, and nothing in the code says so. A loop that can change the thing
it measures will eventually measure its own change.

Three rules, all about a measurement's SCOPE:

- **A frame-time measurement is a measurement of a MACHINE.** It belongs in
  the render path, never in the update path — AGENTS.md §5's determinism rule
  is about simulation paths, and a frame-time sample in one of those paths
  makes the simulation depend on how busy the host is. And a number compared
  against a constant is meaningless without saying which host produced it.
- **`renderer.info` is owned by every reader of it.** three.js resets those
  counters at the start of each `render()`, the PS1 pipeline issues several
  renders per frame, and the cinematic flythrough benchmark reads the same
  object. Borrow it, restore what you changed, and never reset the counters —
  a reset wipes the benchmark's accumulated totals and turns a measurement of
  the machine into a measurement of your own reset.
- **A feedback loop needs three parts, and each of them must be proven by a
  test that fails when the part is removed.** A deadband, a median window, a
  settle window: each is load-bearing, and the settle window is the easiest to
  set to zero because zero looks like "no delay".

And the fourth, from the same wave: an **auto-downgrade of a player-facing
setting is the silent shape.** `QualityTierController.applyAdaptive()` was a
fully built mechanism with no call site, and the wave DELETED it rather than
wiring it, because the thing it would have changed belongs to the player. The
deletion guard first proves the REST of the class is still there — a negative
check that passes because the class had disappeared would pass on any input
whatsoever.

Guards: `test/client/render/AdaptiveQuality.test.ts` (19 tests),
`test/client/render/RenderBudgets.test.ts` (11),
`test/client/render/QualityTier.test.ts` (4). All mutation-checked: removing
the deadband, zeroing the settle window, zeroing the warm-up, removing the band
clamp, turning the throw into a warning, un-wiring the loop and un-reading the
tier each fail the suite.

### The tree the rebind never re-read (2026-10-29)

Reported as: *"models from the spawn library cannot be added visually after
the first P cycle session — I see them in the scene hierarchy and not in the
viewport."* One player, one keypress, and no test in the repo was failing,
because every test about this mechanism tested the mechanism — not the tree
it ran against.

`Scene.replaceSceneRoot` (`2-systems/render/Scene.ts:56-64`) swaps the live
scene's children for **clones of a captured scene root** on every editor→play
transition (`WorldBuildService.applyActiveWorldBuffer` → `setSceneRoot`) and
again on the way back (`restoreEditorWorldFromBuffer`). The mounted clone of
the entity root keeps the name `entityRoot`; the boot-time group
`EntityRenderer` has held since its constructor (assigned once, in the
constructor only) does not survive the swap — it is detached, still intact,
still holding every mesh, and simply no longer part of the scene graph.

`rebindSceneMeshes` was written *for exactly this moment*. It cleared
`meshMap` and traversed — **the stale held reference**. So after one P cycle:

- `meshMap` bound objects of the detached group. Updating them, hiding them,
  destroying them: real work, real CPU, zero visible effect. The profiler
  says everything is fine; the viewport says nothing is there.
- Every entity created afterwards was `this.scene.add`-ed into the detached
  group — present in the ECS, present in the hierarchy panel, absent from the
  viewport. The hierarchy is the trap: it reads from the data, not from the
  graph, so it *corroborated* the wrong story.
- Spawn-library placements read as "cannot be added visually", which invites
  the reader to debug the spawn library. The spawn library was fine. This is
  the §3 corollary in its purest form: **the data is provably correct while
  the scene graph is provably wrong** — stop debugging the data.

The evidence the primary path was broken had been sitting in the tree,
written independently, three times: `PrefabPlacementSystem.
ensurePlacedPrefabMeshAttachment`, the sky dome's re-attach and the Minecraft
slice all carried their own local recovery for this exact detachment, and
`EntityRootOriginOffset` — the per-frame render-window module — had long
since adopted the only strategy that survives a swap by construction:
**resolve the group by name, every frame**. A held reference is a bet that
the tree will never move. The name is not.

The fix joins the primary path to that convention instead of inventing a
fourth one. `EntityRootOriginOffset` now owns the `'entityRoot'` name and
exports `resolveEntityRoot(scene)`; `rebindSceneMeshes(liveScene)` takes the
live scene as a **required** parameter and re-points `this.scene` *before*
binding (a required parameter is the cheapest way to make a call site unable
to forget); the three `WorldBuildService` rebind sites and the level-load
rebind route through one `rebindEntityRendererToLiveScene(reason)` helper, so
the reason string survives into logs; the two uncovered placement branches in
`PrefabPlacementSystem` (procedural primitives, duplicates) run the same
idempotent attachment guard the prefab branch already ran.

Two subtleties the fix carries that are easy to lose in a future refactor:

- **The fallback must not leak.** `resolveEntityRoot`'s fallback is the scene
  itself, for roots that legitimately carry no named group. The per-frame
  window offset must NOT use it: writing `entityRoot.position` onto the scene
  root displaces every top-level child at once. Its lookup keeps
  absence-as-absence, and the reason is now written at the lookup — "handles
  the absence, NOT the fallback". One function, two consumers, an explicit
  asymmetry: a shared helper with a friendly default is the black-hole
  classifier wearing a utility's clothes.
- **`meshRenderDataSources` must be cleared with `meshMap`.** After a swap
  the bound mesh may be a fallback (an authored model whose `.glb` was still
  loading). A stale `meshRenderDataSources[id] === renderData` makes
  `syncEntity` call `updateMeshForEntity` on the fallback instead of
  rebuilding, so the real model never replaces the wireframe box — a second,
  quieter version of the same bug, one function downstream.

Side effects that come out right *by construction*, not by three extra fixes:
a restored entity's updates land on the bound live clone; destroying it
removes it from the live tree (no clone ghosts); deserialize no longer
materializes duplicates beside the mounted clones (a `meshMap` hit replaces
the clone in place).

Guards: `test/client/render/EntityRenderer.rebindSceneRoot.test.ts` (5 tests
through the real binding path — `mesh.name = 'entity_<id>'` is how both the
constructor path and the rebind identify meshes; a live group named
`entityRoot` inside a new scene stands in for the mounted clone) plus the
ripple set (`WorldBuildService.playTransition`, `LevelPersistenceService`
×2, `createGameLaunchCoordinator`, `ModeTransitionManager`,
`EngineController`). Mutation-checked: reintroducing "rebind ignores
`liveScene`" fails **3 of 5** — both mesh-destination cases and the
bind-in-place case; the two resolver cases correctly stay green, since they
never depended on the retarget.

NOT a validator rule, deliberately, in the same exclusion family as the
floating origin: no static analysis can know which reference a scene-root
swap detached, and the defect's signature — *a correct traversal of the wrong
tree* — is indistinguishable from correct code at the line that makes it.

Deliberately out of scope, and the same shape still living in the tree: the
boot-root references held by `PlayerModelSystem`, `WeaponPresentationSystem`
and `ScriptedLevelSystem` are the next three instances. Session record:
`docs/SESSION_HANDOFF_2026-10-29_editorPcycle_rebind.md`. Committed
`01212f74`.

---

## 2. What is executable, and what cannot be

```
npm run validate:doctrine          # errors block, warnings report
npm run validate:doctrine:strict   # warnings block too
```

`scripts/validate-agent-doctrine.mjs` is wired into
`npm run validate:architecture`, so it runs with the layer-boundary gate.

| Rule | Severity | The regression it exists to stop |
|---|---|---|
| `child-appearance-collapse` | error | a top-level colour/tint scalar stamped onto per-child appearance inside a traversal, with no composite guard |
| `instanced-geometry-world-bake` | error | `applyVertexAOToGroup` applies a local-space bake to shared geometry without first excluding `InstancedMesh` |
| `cumulative-delta-compound` | error / warn | `quaternion.premultiply(delta)` (error) and `position.add(cumulativeDelta)` (warn) |
| `silent-noop-helper-refresh` | error | `BoxHelper.update()` — the API that succeeds and does nothing here |
| `in-place-vector-mutation` | warn | an in-place three.js operator (`cross`, `applyQuaternion`, …) applied to a `const` binding |
| `duplicate-mapping-ownership` | warn | a prefab→renderData mapping rebuilt inline instead of via the single-owner visual-source resolver |
| `black-hole-classifier-default` | warn | a classifier catch-all that hides unknown input |
| `type-discriminating-catch-all-else` | warn | an `if (x.type === 'literal')` whose `else` constructs a **different** type, so any value outside the enumerated set silently gets the last branch's semantics |

`type-discriminating-catch-all-else` is the `if/else` sibling of
`black-hole-classifier-default`, and it exists because the second one missed a real
bug. `LightingSystem.createLightEntry` branched `if (data.type === 'spot') { … }
else { new PointLight }` with `LightComponentType = 'point' | 'spot'`, so the
`else` was exhaustive *on the type* and not on the *data* — component data is not
validated on the way in, and `WorldBuildService` wrote `type: 'directional'`. The
unrecognised string became an infinite-range shadow-casting `PointLight`, which is
six cube faces per frame for a light authored as a sun. `black-hole-classifier-default`
could not see it: that rule requires a `default:` inside a function *named* like a
classifier, and neither condition held.

Three deliberate narrowings, because a gate that cries wolf gets ignored:

- It only fires when the two branches construct **different** types. An `else` that
  builds the same type is a threshold or a default value, and flagging those would
  be noise — the suite pins that case as clean.
- It only fires when the branch discriminates on `.type` / `.kind` / `.tag` /
  `.variant` / `.mode` against a string literal, not on any `if`.
- An `else` that already logs, throws, or names the unknown case is clean, which is
  what the fix for the bug itself looks like.

The distinguishing detail is that the constructor regex must accept **dotted**
names: `new THREE.SpotLight(…)` is the common case, and a character class that
stops at `.` captures `THREE`, then fails to find the `(` — which yields a rule that
silently never fires. That is the worst shape a static check can have, and it is
why the failure case in `test/runtime/AgentDoctrineValidator.test.ts` uses the real
`THREE.` prefix rather than a bare name.

The duplicate-mapping-ownership rule was refined after it began firing on code that had
already been routed through the single owner. The rule originally keyed on the
emission of a composite mapping (the meshType literal plus compositeParts), which is
indistinguishable from a second construction site until the enclosing builder is known
to consult the prefab visual source resolver. The two standing-open hits from 2026-10-05
(EditorAuthorityCoordinator, TitanContentPipelineUtils) had both been fixed by
delegation; the two warnings were stale ghosts. The refined rule keys on the decision
- does the enclosing declaration consult the resolver? - instead of the output, so the
gate can no longer be talked into crying wolf.

### Flags that other subsystems also read

There is no validator rule for the biggest rendering bug of 2026-10-05, and the
reason is worth recording. `CullingSystem.registerForCulling` set
`object.frustumCulled = false` on every mesh it adopted, so it could apply a
distance limit a camera frustum cannot express. The premise was half true — and
`frustumCulled` is read by `WebGLRenderer.projectObject` **and** by
`WebGLShadowMap.renderObject`, where it guards a per-**light** frustum test
(`! object.frustumCulled || _frustum.intersectsObject( object )`). Clearing it
therefore disabled per-light shadow rejection as a side effect, so every adopted
mesh entered every shadow map whether or not the light could see it. Shadow cost
scaled with total scene size instead of visible geometry, and none of it appeared in
a per-system profile because it all happened inside `renderer.render()`.

No honest static rule exists for this. A rule would have to know every reader of a
boolean, in three.js, in every future version — and "which subsystems read this
flag" is exactly the question the writer had not asked. The guards are instead
`test/client/gameplay/CullingSystem.selftest.test.ts` (which asserts the flag is
never written, and exists partly because that self-test is a boot-path instrument
CI never ran) and the docblock on `registerForCulling` naming the second reader.

`in-place-vector-mutation` is deliberately narrow and deliberately a warning.
Deliberate in-place use on a locally constructed vector is normal
(`const v = new Vector3(); v.applyQuaternion(q)`), so a hit is a "look here"
prompt, not a verdict — `// doctrine-allow` with a reason is the expected
answer for an intentional scratch vector. The arithmetic operators (`add`,
`sub`, `multiplyScalar`, `normalize`) are excluded from the mutator set
entirely: including them produced 701 findings on a clean tree and no signal at
all. The load-bearing protection for the gizmo bug is the regression test that
asserts the quaternion stays unit-length, not this rule.

Suppression is deliberate and costly: `// doctrine-allow` **plus a reason** on
the line, or a standing entry in `scripts/agent-doctrine-allow.json` (shape
`{ "ignore": [{ "rule": "...", "file": "...", "line": 123? }] }`; the loader
returns an empty list when the file is absent or malformed, so absence means
no standing exceptions). An
unexplained suppression is a regression with extra paperwork.

### Why two doctrines are deliberately *not* automated

- **Fields that lie.** A candidate rule ("private field never read") was built
  and deleted. It reported 586 findings on a clean tree, and a spot check of the
  first six (`EventBus._listeners`, `TeardownRegistry.teardowns`,
  `EntityManager.entityPools`, …) showed they are all live. The failure is
  structural: a `Map` field used only through `.get()`/`.set()` is textually
  indistinguishable from a dead field, and treating a method call as a "write"
  to stay conservative turns every container field into a false positive. A gate
  that cries wolf 586 times does not get read, and an unread gate is worse than
  no gate because it looks like coverage.
- **Docblock guarantees.** Whether a comment describes the code is a question
  only review can answer.

The obligation survives as a review checklist item: *a field whose comment
claims a guarantee must be shown to be read somewhere, or deleted.* Verify by
hand — `grep -n "<name>" <file>` and read the hits.

### The unreachable system: a third doctrine that is *not* automated

Added 2026-10-05, and it is the third entry in this section, for the same reason
as the other two: the honest rule is false-positive-prone.

`InteractionManager` and `PickupSystem` were complete, correct, and covered by a
passing test. They were also connected to nothing, in three independent ways that
each reproduced the identical symptom — "E does not pick anything up":

1. `bootstrapCoreEngine` bound `interactionManager: null, pickupSystem: null`. The
   only construction was in `EngineBootstrapper`, reachable solely through
   `Engine.init()`, which has no call site in the app.
2. Neither `update()` had a call site *anywhere*. A proximity target is a
   per-frame answer; a system nobody ticks has none.
3. `InputRouter.interactionSystem` was constructor-only, so the live boot route —
   which builds the router before the interaction stack exists — could not fill it,
   and `handleKeyDown`'s `physGun → interactionSystem → …` chain short-circuited
   on `undefined`.

Two rules were written for this and **both were wrong**:

- *"A routed slot with no setter is unreachable."* Fires on four slots that are
  fine: `editorTool`, `editorSelection`, `editorGizmo` and `editorController` are
  all legitimately bound from the constructor config (`InputRouter.ts:128-131`).
  Four false positives in a file other agents are editing.
- *"A routed slot that no `new InputRouter({…})` call site passes."* Structurally
  closer, but answering it requires deciding *is that call site reachable* — which
  is precisely the question whose wrong answer caused the bug. Encoding it
  re-encodes the mistake.

So the guard is
`test/client/gameplay/InteractionWiring.guard.test.ts`: it asserts against the
**actual live bootstrap call sites and their relative order**. The interaction
stack must be constructed *before* the inventory stack, because
`bootstrapGameplayInventoryStack` resolves `Engine.getPickupSystem()` to attach
the E-press grant and warns "Loot cannot be collected this session" otherwise —
and that warning was the corroborating string sitting unread in the source the
whole time.

The generalisable lesson, and the reason a unit test could not have found this:
**a test written about a system's own behaviour passes no matter what the wiring
does.** Constructing the system, ticking it and pressing the key are three
separate claims, and only the first is observable from inside the system.

### A tick is not a render

The minigame harness had its own `requestAnimationFrame` and advanced correctly,
but the front-end menu had stopped the engine render loop. The minigame scene
and camera existed; no engine frame submitted them, so the player saw a blank
screen. Starting the engine loop for the minigame session while setting the
gameplay time scale to zero keeps the game paused without stopping rendering.
Teardown stops only a loop started by the minigame and restores the previous
time scale.

`minigame-launch-without-render-loop` in
`scripts/validate-agent-doctrine.mjs` guards the launch path, and
`test/client/engine/ui/MainMenu.minigames.test.ts` verifies the loop starts and
the prior runtime state is restored on exit.

### A ratchet born red protects nothing

The "unread gate" argument above was demonstrated for real by
`scripts/validate-domain-leakage.mjs`, and the shape is worth recognising
because it looks like ordinary tech debt and is not.

The guard landed in commit `022fdb1` — a 703-file squash that took
`client/src` from 525 to 705 `.ts` files, introduced all 1069 domain tokens in
the same commit, and shipped a baseline claiming **854**. Its parent commit has
zero tokens. So the guard was **215 tokens in the hole on its first-ever run**
and reported 27 violations immediately. That baseline was not a ratchet
position; it was an incorrect constant.

The consequence is mechanical and predictable:

- every run printed 34 violations, of which ~215 tokens were pre-existing noise
  and the signal was one new file or one new token buried inside them;
- `validate:architecture` was therefore permanently red, and CI ran the gate
  `continue-on-error`;
- a session "fixed" it the only way a permanently red gate invites, by
  `--write-baseline --force-up` (854 → 861), which made it *weaker* without
  making it *true*.

**The rule: a ratchet's first baseline must be a measurement of the tree that
introduced it. If the number was never true, it is not a ceiling — it is a
mistake, and it converts a check into decoration.** Adopting the true count is
not raising a ceiling to dodge a red build; it is the only step that makes the
guard capable of failing at all. Verified both directions: armed at the real
value, the gate then correctly rejects a new leaking file *and* a single extra
token in an existing one.

The distinction that matters when you find yourself reaching for `--force-up`:

| Situation | Correct response |
|---|---|
| Total rose while a *green* guard was running | extraction. The guard was working and the debt is new. |
| Total was never under the baseline | arm it at the true value, document the provenance, then ratchet down |
| You are rewriting a baseline to silence a failure | stop; you are deleting the check |

Provenance for the current number lives in the `_comment` of
`scripts/domain-leakage-baseline.json`, which is where the next person looks
after the gate trips.

---

## 3. The gate is itself tested

`test/runtime/AgentDoctrineValidator.test.ts` feeds every rule a reduced
version of the bug it was written from, plus the legitimate case that must stay
clean (a guarded composite traversal, an absolute composition against a
drag-start snapshot, a classifier that logs unknown values). If a rule is ever
"simplified" into uselessness, that test fails before the next regression does.

```
npx vitest run --config test/vitest.config.ts test/runtime/AgentDoctrineValidator.test.ts
```

When you add a rule, add both halves of that pair to that file.

---

## 4. Fixing a silent bug: the four-step loop

1. **Reproduce the shape**, not just the symptom. Reduce it to the smallest
   input that still shows per-child collapse / cumulative compounding / silent
   no-op.
2. **Add the rule to `scripts/validate-agent-doctrine.mjs`**, with the real
   file and line as provenance inside the finding text — a future reader must be
   able to go look at the original.
3. **Add the failing case and the clean case to the validator self-test.**
4. **Add a regression test in the layer's own suite** for the specific fix, so
   the behaviour is locked independently of the lint rule.

A fix with only a comment attached has not been finished.

---

## 5. Resident roles

The engine is divided into residents. Each owns a layer slice, knows the single
source of truth it must not duplicate, and carries the doctrine traps nearest to
it. `AGENTS.md` §2 is binding for all of them.

| Resident | Owns | Never duplicates | Sharpest trap |
|---|---|---|---|
| **Kernel** | `client/src/0-foundation`, `client/src/1-kernel` | `EngineBootstrapCore.createSystemContext()`, `SystemContract`, `PublicSystemRegistry` | hot paths must allocate nothing; no system-access globals |
| **Runtime bootstrap** | `client/src/4-runtime/runtime`, `bootstrap/`, `systemRegistration.ts` | system inventory and category metadata | phase order and idempotency; every new runtime-owned component must be disposed |
| **Gameplay** | `client/src/2-systems/gameplay` | system IDs, save/load handlers | authority boundaries; refresh derived state without resetting it (`trackEntity` must preserve `runtime`) |
| **Network / authority** | `client/src/3-network`, `server/src` | server-authoritative state, protocol shapes | never let a client write authoritative state; preserve protocol compatibility and diagnostics |
| **SDK / platform** | `packages/shared-contracts/src/sdk`, `PublicSystemRegistry`, `PublicEventBus`, `GameEngineSdk`, `test/sdk` | the public plugin surface | public API first, zero internal leakage; keep external smoke tests green |
| **Render / editor** | `client/src/2-systems/render`, `client/src/assets`, `client/src/4-runtime/editor` | `PrefabSystem` as prefab→renderData owner | **every bug in §1 lives here** — per-child collapse, no-op helper refresh, cumulative gizmo deltas |

Material style for this resident: `MeshLambertMaterial` + `flatShading` for
structural geometry (`client/src/assets/models/shared.ts`). Enemies are the
deliberate exception (`MeshPhongMaterial`) because hit-flash needs per-variant
emissive. Most models are built `THREE.Group`s; shipped `.glb` assets also
exist under `client/public/assets/models/` (328 files as of 2026-12-14).

---

## 6. Resolved gate warnings + resolved clock hazard

The doctrine gate is CLEAN as of 2026-12-14 (`validate:doctrine` and
`--strict` both report zero findings). The warnings this section used to list
are resolved; they are kept here as provenance so nobody re-opens them from
stale memory:

- ~~Inline prefab→renderData composite mapping in
  `EditorAuthorityCoordinator.ts`~~ — resolved: the editor authority path
  reads through prefab visual resolution (`assetKey` / visual), not an inline
  composite clone bypassing `PrefabSystem.toSpawnDef`.
- ~~Second composite mapping in `TitanContentPipelineUtils.ts`~~ — resolved:
  no composite mapping remains in the content pipeline.
- ~~11 × `black-hole-classifier-default`~~ — resolved: the gate's strict run
  is clean; remaining classifier fallbacks carry explicit handling or a
  reasoned `// doctrine-allow`.
- **The frozen client clock — RESOLVED 2026-12-14.** `bootstrapClientRuntime`
  called `injectDeterminismShim({ time, random, timer })`, whose
  single-argument shape matches `isEngineProxy`, so it took the **legacy**
  path and installed `DeterministicTimeImpl` with no gameLoop and no anchor:
  `now()` was `anchorMs + tickIndex * 16` = `0` forever, and `Date.now` was
  patched to match — every elapsed-time measurement (ping RTT, TTL/expiry,
  `_lastWorldDeltaAt`) measured a stopped clock. The bootstrap now feeds the
  impl the LIVE simulation tick count (`GameLoop`'s `fixedStepClock` via
  `getSimulationTick()`), sizes its step to `FIXED_TIMESTEP_SECONDS`, and
  anchors at the real epoch before injection. Caveats that remain true by
  design: `now()`/`Date.now` are SIMULATION time — they freeze while the sim
  is paused (correct for sim consumers; wall-time needs, like raw RTT, belong
  on `performance.now()`, as `PlayerModelSystem` already does) — and
  `resetSimulationClock()` rewinds the tick to 0 at session resets, taking
  `now()` back to the anchor (coincides with a full world reset). Guard:
  `test/client/gameplay/FrozenClockWiring.guard.test.ts`. Still separate and
  unfixed: the exported `tickManager` singleton and `SimulationKernel`'s
  instance never advance their `simulationTime` (see `AnimationClock.ts`).

---

## 7. Verification recipes that actually work

- **In the live editor**, re-select and re-place inside the *same* evaluation
  block as the measurement. The page hot-reloads and clears scene state, so a
  split probe measures nothing and reads as "the fix failed".
- **Never measure a saturated frame loop with `requestAnimationFrame`.** It
  stops firing, the probe times out, and the timeout reads as a hang. Call the
  update function directly in a loop.
- **A clean type-check is not evidence.** It cannot see a duplicate `const`, a
  bundler parse error, or a wrong scene graph. Only a test or a live
  measurement is.
- **A wall-clock assertion in a unit test is a load-dependent flake.** The
  corollary of the line above, and it has a clean fix. See below.
- **Canvas-rendered menus ignore synthetic clicks.** `dispatchEvent('click')`
  and Playwright `.click()` do nothing; only real pointer input on a measured
  bounding box works.
- **Never assert on elapsed time when the property is *which path ran*.**
  `HiddenTabFrameGuard` asserted `elapsed < 200 ms` to prove that a real frame
  beat a 250 ms fallback guard. It passed 5/5 in isolation and failed under full
  parallel-suite load, because two `setTimeout` hops can exceed 200 ms on a busy
  event loop — a flake asserting nothing, since no plausible amount of correct
  code fails it and no incorrect amount reliably passes it.

  Fake timers turn the timing question into a structural one, because *fake
  timers never fire unless advanced*:

  ```ts
  vi.useFakeTimers();
  const settled = vi.fn();
  void yieldToFrame().then(settled);

  await flushMicrotasks();
  expect(settled).not.toHaveBeenCalled();   // nothing painted yet
  expect(vi.getTimerCount()).toBe(1);      // the 250 ms guard, armed and un-run

  queue.shift()!(0);                        // deliver frame 1
  expect(settled).not.toHaveBeenCalled();

  queue.shift()!(16);                       // deliver frame 2
  expect(settled).toHaveBeenCalledTimes(1); // resolved with the clock unmoved
  expect(vi.getTimerCount()).toBe(0);      // guard cleared, not leaked
  ```

  The clock never advanced, so the 250 ms guard provably did not decide the
  outcome — the frame did. That is deterministic under any load, and it asserts
  *strictly more* than the wall-clock version did: it pins the two-frame nesting
  contract and the timer cleanup, neither of which any time bound could see.
  Each was verified to fire by breaking it (single frame / `clearTimeout`
  removed / guard shortened to 5 ms).

- **A static probe for a data SHAPE cannot tell an authored copy from a
  legitimate use. Probe the DECLARATION instead.** This was learned twice in one
  day, by writing the same mistake twice.

  The anchor guard grepped for the id `'willowmere-gate'` and reported three
  duplicates on a tree that had none — the compass and the mode registry
  legitimately compare against that id. Widening the pattern to also accept
  `type AureliaAnchor = {…}` then flagged the project's own
  `export { type AureliaAnchor }` re-export. The fix in both cases was the same:
  stop guessing at shapes and match the thing that is unambiguous — a second
  `const GOLD_ITEM_IDS` / `function isGoldItemId`, or `interface X`/`type X =`
  **with** its declaration punctuation, never a bare name.

  For the gold vocabulary no shape worked at all: `ITEM_CATALOG` legitimately
  contains a row for every denomination, and the client's drain ORDER is
  deliberately a four-id list because a membership list cannot express an order.
  Six "duplicates", zero real. A probe with false positives does not get
  tolerated, it gets deleted — and then it protects nothing, which is worse than
  never having written it.

  Three rules that came out of it:
  - **Assert `toBe`, not `toEqual`, for "these must be the same thing".** A copy
    passes `toEqual` and fails `toBe`. The failure output is the proof:
    `expected [ …(12) ] to be [ …(12) ]`.
  - **Prove a scanning probe is not vacuous** by asserting it visited a plausible
    number of files. A probe pointed at the wrong path reads nothing, finds no
    offenders, and reports success — which is how two suites in this repo once
    passed while asserting nothing.
  - **Check the regex against bracket nesting.** `\[[^\]]*\]` happily matched
    from `ITEM_CATALOG = [` across four hundred lines to the first `]` later on,
    and in JavaScript `[^][]` is not even the class you meant — write
    `[^\[\]]`.


## 10. Multi-Agent Worktree Workflow (Solo Dev, Many Agents)

Full playbook: docs/WORKTREE_MULTI_AGENT_WORKFLOW.md
Personalized playbook (your rhythm, delegation style, engine non-negotiables): docs/WORKTREE_MULTI_AGENT_WORKFLOW.md §11.
Archetype catalog (the "double plot" — implicit patterns): docs/WORKTREE_MULTI_AGENT_WORKFLOW.md §12.

Short version (rules):

- Short-lived worktrees only (1-3 day wave); merge + delete same day.
- Stash is shared across all worktrees (common .git). Never git stash in a multi-agent session; commit WIP.
- Shared coordinator files are lead-only; workers request changes.
- One integration branch per team; never two waves on main.
- Validate per merge: type-check, validate:architecture, validate:authority, touched tests.
- Verify before deleting: git merge-base --is-ancestor <branch> main.

### Team shape for 20 agents

Two teams of 10 = 8 workers + 2 leads per team. Leads do no feature code; they review, merge, resolve conflicts, write handover notes. Two leads per team so one merges while the other unblocks workers.

### Multi-session per worktree

Agent Manager supports multiple sessions in one worktree via mode=local with a worktreeID. A single feature branch can host several sessions (implement, test, review). This is the super-cool-dev-team setup: several agents per branch, all sharing one codebase.

### All-hands playtest (agents talking to each other)

No true broadcast primitive, but approximable:

1. Prompt every session in parallel with the same playtest instruction (agent_manager action=prompt, one call per session, issued in one message).
2. Coordinate via the shared board (board_post/board_read) - that is the agents-talking-to-each-other channel.
3. Lead sessions synthesize the board into one playtest report filed under docs/.

Cost: N prompt calls for N agents; doable in one batched message. Board is shared memory; sessions are otherwise isolated.

### Recovery

- Worktree dir deleted but git lists it -> git worktree prune.
- Branch not fully merged but you know it is -> git branch -D only after merge-base check.
- Stash applied to wrong worktree -> git checkout -- . in polluted worktree, re-apply in right one after git stash show.
- Lost uncommitted edits -> check git stash list (shared), git reflog, editor local history. Commit WIP next time.
- 1000+ deleted files in status -> worktree removal cascade emptied client/. git restore . restores tracked files but discards uncommitted edits.

---

## 11. Organic Growth & Delegation

### The premise

An agent is **not** a static role file. It starts generalist and accumulates competence: which files it has touched, which traps it has sprung, which tests it has written, which verify commands pass. Competence is per-session and per-domain — `.kilo/agents/<role>.md` is the *contract*, not a lifetime appointment.

When a task's boundary crosses an agent's competence, the agent **delegates** rather than improvises in a domain it does not own. Improvising outside your domain is how the silent-regression shapes in §3 ship: a correct builder in one domain colliding with a correct-but-different builder in another ("two builders of one mapping", §3).

### Rules

**1. Declare competence before starting.** Each session opens with a boundary statement: the domains it can touch, the files it owns, and the files it must not touch. AGENTS.md §9 shared coordinator files (`ClientWorldRuntimeCoordinator*`, `phase5-ui.ts`, `UICompositionCoordinator`, `PrefabSystem`/`PrefabVisualSource`, `packages/shared-contracts/**`) are lead-only — workers file a one-line request to the lead, who batches them in the merge pass. If the task crosses your boundary, delegate instead of guessing.

**2. Decompose into disjoint slices, then delegate.** Split the task into independent slices that touch no common file. Each slice → one parallel session. Never delegate a slice that touches a file another session is editing — two writers of one file is the multi-agent duplicate-mapping bug (§10 archetypes). Free credits: do not spin all sessions at once; parallelize within a milestone on disjoint files, otherwise run sequential.

**3. Hand off with context, not intent.** A delegation carries: the task, the acceptance test (command + result), the files in scope, the known traps for that slice, and where the previous session stopped. Send via `agent_manager` action=prompt and post the hand-off to the board (`board_post`). A delegate that must re-discover the context is a wasted session.

**4. Growth is recorded, not assumed.** When a session finishes work in a new domain, it updates `.kilo/agents/<role>.md` (traps it caught, verify commands) and posts to the board. An agent's competence is what it has demonstrably shipped — a test or live measurement proving it (AGENTS.md §6) — not what its role file claims.

**5. The lead owns the merge, never the feature code.** Leads (organizer + QC) review diffs, run the validation gate (`npm run type-check && npm run validate:architecture && npm run validate:doctrine` + touched vitest), resolve conflicts, merge into the team integration branch, and write the handover note. Two leads per team: one merges while the other unblocks workers. A worker never merges; a delegated session never merges into `main`.

**6. Verify before claiming a delegated slice done.** A slice is done when its acceptance test proves it (command + result stated) and the lead has merged it. A clean type-check alone is not done — see AGENTS.md §6.

**7. Stop sessions the moment their work is merged.** Do not leave idle sessions. `.kilo/agent-manager.json` is persisted state, not the API — use the `agent_manager` tool, never hand-edit it.

### Delegation vs. asking the user

Delegate to another agent/session when the sub-task is a slice of *your* current work and you can define its acceptance test. Ask the user (via `question`) only when you need a real decision — a scope change, a file-ownership conflict you cannot resolve, or a choice between two designs the user must own. "Can you do this?" is not a decision; defining the slice and its gate is your job.

---

## 12. Co-Lead Meta-Orchestration & Pairing Protocol

The Human Executive Lead is the sovereign decision-maker; the Supervisory Co-Lead Agent is the architectural driver. Delegation is asymmetric: the Co-Lead reduces the Lead's cognitive overhead to pure executive intent while enforcing mechanical perfection.

### 12.1 Sovereignty vs. Algorithm Boundary

- **Never ask what can be computed.** If an answer is deterministically derivable from doctrine, dependency graphs, type-check logs, or failing test needles, the Co-Lead makes the decision and presents the execution script.
- **Interrupt the Human Lead only for Sovereignty Checkpoints:**
  - Merge sign-offs into protected targets (`main`, release branches).
  - Scope pivots (expanding/abandoning features, or unresolvable domain priority conflicts).
  - Doctrine revisions (modifying structural boundaries or ratchets).
  - Physical playtesting (runtime sensory verification — feel, gameplay, visual inspection).

### 12.2 Mandatory 3-Phase Ingestion Loop

Every incoming agent report, pull request, or audit handover passes through:

**[Incoming Report] → [1. Forensic Audit] → [2. Disjoint Dispatch] → [3. Sovereignty Gate (if needed)]**

#### Phase 1: Forensic Audit (§11 verification)

Before proposing next steps, systematically verify:
- **Rule 1 (Competence & Isolation):** Did the worker touch shared coordinator files outside their declared domain?
- **Rule 2 (Disjoint Scope):** Are modified files strictly disjoint from parallel sessions?
- **Rule 6 (Proof over Claim):** Did the worker provide deterministic proof (command + exact string output), or just assert "type-check passes"?
- **Rule 7 (Clean Working Tree):** Are there untracked crash dumps, dirty edits, or orphaned stashes? Dirty files must be committed or stashed before dispatch.

#### Phase 2: The Structured Dispatch Payload

Every work order must be immediately copy-pasteable and adhere to the 4-element contract:
1. **Target:** Single, unambiguous goal for the slice.
2. **In-Scope Whitelist:** Explicit list of files permitted to be created or modified. Touching anything outside is an immediate rejection.
3. **Traps & Guardrails:** Specific architectural failure modes, anti-patterns (`*2` suffixes, raw string unions, upward layer imports), and EOL/CRLF hazards.
4. **Deterministic Acceptance Test:** Exact command and expected exit code/output string required before the slice is candidate for merge.

#### Phase 3: Sovereignty Gate

If the step is purely algorithmic, emit the dispatch payload and execute. If a sovereignty checkpoint is reached, present the Human Lead with a **1-sentence binary choice** with explicit trade-offs.

### 12.3 Stash & Dirty Tree Non-Proliferation

1. **No feature starts on a dirty workspace.** Uncommitted WIP must be branched or named-stashed (`git stash push -u -m "<scope>"`) before new slices begin.
2. **Redundant stashes must be audited and dropped.** When upstream commits subsume stashed fixes (e.g. bugfixes committed to `main`), the Co-Lead instructs the worker to audit and drop the stale stash.
