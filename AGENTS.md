# AGENTS.md — Binding Constitution

This file is loaded automatically into every Kilo session in this repository. It
is the shortest path to being *inside* this engine instead of guessing at it.
`docs/AGENT_DOCTRINE.md` is the long-form version; this file is the contract.

---

## 1. What This Is

A browser 3D game engine (three.js r0.152, webpack 5 + ts-loader, TypeScript
strict) with a multiplayer server and a shared contracts package. Version
v0.3.1. Everything procedural: **there are no model files**, every model is a
built `THREE.Group`.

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
`duplicate-mapping-ownership`, `black-hole-classifier-default`). Its own
self-test, `test/runtime/AgentDoctrineValidator.test.ts`, feeds each rule a
reduced version of the real bug — if a rule is ever refactored into uselessness,
that test fails first.

Suppress a finding with `// doctrine-allow` **plus a reason** on the line, or a
standing entry in `scripts/agent-doctrine-allow.json`. An unexplained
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
npm run audit:engine                      # engine capability audit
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

A lesson that lives only in a chat transcript has already been lost once.