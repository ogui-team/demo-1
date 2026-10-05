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
| Every enemy rendered as one flat monochrome blob | `createCompositeObject` authored six part colours for `enemy_bloodspawn` | `EntityRenderer.applyMaterialSettings` (`client/src/2-systems/render/EntityRenderer.ts:1156`) stamped the prefab's top-level preview swatch onto every mesh it traversed |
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
| `cumulative-delta-compound` | error / warn | `quaternion.premultiply(delta)` (error) and `position.add(cumulativeDelta)` (warn) |
| `silent-noop-helper-refresh` | error | `BoxHelper.update()` — the API that succeeds and does nothing here |
| `in-place-vector-mutation` | warn | an in-place three.js operator (`cross`, `applyQuaternion`, …) applied to a `const` binding |
| `duplicate-mapping-ownership` | warn | a prefab→renderData mapping rebuilt inline instead of via `PrefabSystem` |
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
the line, or a standing entry in `scripts/agent-doctrine-allow.json`. An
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
emissive. There are no model files — every model is a built `THREE.Group`.

---

## 6. Standing open items the gate keeps visible

These are the warnings the doctrine gate currently reports. They are not
regressions; they are places where the known shape still exists and nobody has
made the call yet.

- `client/src/4-runtime/runtime/EditorAuthorityCoordinator.ts:185` — inline
  prefab→renderData composite mapping, bypassing `PrefabSystem.toSpawnDef`.
  Every fix made in `toSpawnDef` (surface textures, colour) silently fails to
  reach the editor because of this. Blocked on undo/serialization implications.
- `client/src/4-runtime/content/TitanContentPipelineUtils.ts:178` — a second
  composite mapping in the content pipeline. Same ownership question.
- 11 × `black-hole-classifier-default` across gameplay, runtime, UI and server.
  Each one is either a legitimate fallback or an `AssetLoader`-style
  misclassification waiting to happen; the gate cannot tell which, and a human
  has to look.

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
