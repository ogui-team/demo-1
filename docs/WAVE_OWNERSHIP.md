# The wave's file ownership

**The contract for the production-readiness wave.** From
`.kilo/plans/1792435295531-engine-production-readiness-plan.md` §5 (M2.3).

Two rules, and they are not the same rule:

- **LEAD-ONLY** — nobody but a lead edits these. A worker that needs a change
  files a one-line request; the leads batch them during the merge pass.
- **WAVE-ADDED LEAD-ONLY** — the same, but called out separately because these
  are the files that MOST of the wave's tasks want to touch. They are the
  contention.

---

## 1. Lead-only (from AGENTS.md §9)

| File | Why it is lead-only |
|---|---|
| `client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator*.ts` | the world-runtime coordinator family; the composition root for the client runtime |
| `client/src/4-runtime/runtime/bootstrap/phase5-ui.ts` | the UI composition phase |
| `client/src/4-runtime/runtime/bootstrap/UICompositionCoordinator.ts` | the UI composition root |
| `client/src/2-systems/assets/PrefabSystem.ts` | **owns the prefab→renderData mapping** — see §3 |
| `client/src/2-systems/assets/PrefabVisualSource.ts` | **owns the "which body does this prefab draw" decision** — see §3 |
| `packages/shared-contracts/**` | the ONE definition of the wire and the game data |
| `AGENTS.md` | the constitution |
| `docs/AGENT_DOCTRINE.md` | the long-form doctrine |
| `scripts/validate-agent-doctrine.mjs` | the executable gate |

## 2. Wave-added lead-only

| File | Owner | Why it is called out |
|---|---|---|
| `server/src/core/GameSession.ts` | the server lead | three Team-B tasks want it: the tick protocol, the input epoch, the snapshot cap |
| `client/src/4-runtime/runtime/foundation/EngineBootstrapCore.ts` | the client lead | **M0.0's** — the walking fix lands there, so any worker touching it later merges on top of a fixed base |
| `client/src/4-runtime/runtime/foundation/GameLoop.ts` | the client lead | the fixed-step backbone (A1) rewrites the accumulator; everything that ticks depends on it |
| `client/src/4-runtime/runtime/bootstrap/bootstrapInputStack.ts` | the client lead | **M0.0's** — the `playController` registration lands there, and the input routing is shared by most of the client's tasks |

## 3. The two mappings that caused the last outage

A worker touching either of these is not "making a change to a shared file" —
they are creating a SECOND OWNER of a mapping, and the second owner is where
the next drift starts.

**The prefab→renderData mapping.** A prefab describes its appearance TWICE: an
`assetKey` naming a registered model, and a `compositeMesh` of hand-placed
primitives. Both fields have carried data since 2026-10-05 and nobody
compared them, because nothing forces a comparison. `PrefabSystem` rendered one
of them and the frontier pack rendered the other, so the SAME
`enemy_jungle_stalker` was a 22-mesh tiki witchdoctor in singleplayer and a
six-box stick figure online. Both renderers were believed finished. Each had
a passing test suite. There was no test comparing them.

`resolvePrefabVisualSource` is the single decision point, and nothing else may
ask "which body does this prefab draw".

**The shared-contracts wire.** `packages/shared-contracts/src/network/` is
where the handshake, the snapshot schema version and the runtime caps live. A
cap that is duplicated as an env var on both sides is two caps that will
disagree — so `MAX_FRONTIER_PACK_ACTORS` is transported in the handshake
rather than read from each side's own environment.

---

## 4. How a worker asks for a lead-only change

One line, in the task's own notes:

```
REQUEST: client/src/4-runtime/runtime/foundation/GameLoop.ts
  The fixed-step accumulator needs the render alpha clamped to 2 frames.
  The change is 3 lines and does not alter the onUpdate contract.
```

The leads batch these during the merge pass. A worker that edits a lead-only
file directly does not get its change merged — it gets a revert, and the
revert cost the wave more than the request would have.

## 5. Per-merge validation

Every merge, from every branch:

```
npm run type-check
npm run validate:architecture
npm run validate:authority
npx vitest run --config test/vitest.config.ts <touched suites>
```

And before a branch or worktree is deleted:
`git merge-base --is-ancestor <branch> main`.
