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
