# Session handover — 2026-10-29 — editor spawn-library placement after the first P cycle

Scope: one bug, reported as "models from the spawn library cannot be added visually after
the first P cycle session — I see them in the scene hierarchy and not in the viewport".
`AGENTS.md` / `docs/AGENT_DOCTRINE.md` are lead-only, so this file is the session-visible
record and the §3 doctrine entry is left to the lead (shape: *the later pass silently undid
the builder's recovery*; long-form guard is the header of
`test/client/render/EntityRenderer.rebindSceneRoot.test.ts`).

---

## 1. Root cause — the recovery builder never re-targeted the root it rebuilt against

`replaceSceneRoot` (`client/src/2-systems/render/Scene.ts:56-64`) swaps the live scene's
children for **clones of a captured scene root** on every editor→play transition
(`WorldBuildService.applyActiveWorldBuffer` → `setSceneRoot` at `:281`) and again on the way
back (`restoreEditorWorldFromBuffer` at `:232`). That detaches the `entityRoot` group the
renderer has held since bootstrap (`EntityRenderer.ts:155` — assigned once, in the
constructor only).

`rebindSceneMeshes` — which exists *to* rebind meshes after that swap — ran
`this.meshMap.clear()` and traversed **the stale held reference**, so after the first P
cycle:

- `meshMap` bound objects outside the scene graph (updates/hides/destroys were invisible
  work while the viewport showed the mounted clones),
- every entity created afterwards was `this.scene.add`-ed into the detached group —
  present in the ECS and the hierarchy panel, absent from the viewport,
- spawn-library placements read as "cannot be added visually".

The codebase already had three local recoveries for children of exactly this detachment
(`PrefabPlacementSystem.ensurePlacedPrefabMeshAttachment`, the sky dome, the Minecraft
slice) and the surviving convention is **resolve the entity root by name, every time**
(`EntityRootOriginOffset` does it per frame). The rebind simply never did.

## 2. What changed (5 files, 90 insertions / 10 deletions)

| File | Change |
|---|---|
| `client/src/2-systems/render/world/EntityRootOriginOffset.ts` | exports `resolveEntityRoot(scene)` — one owner of the `'entityRoot'` name; `offsetEntityRootForRenderWindow` keeps absence-as-absence (its lookup must NOT fall back to the scene root) |
| `client/src/2-systems/render/EntityRenderer.ts` | `rebindSceneMeshes(liveScene)` — re-points `this.scene = resolveEntityRoot(liveScene)` BEFORE binding; required param, so no call site can silently forget |
| `client/src/4-runtime/runtime/WorldBuildService.ts` | all three rebind call sites (apply / restore / rebindWorldVisuals) route through `rebindEntityRendererToLiveScene(reason)` passing `Engine.getEngineScene()` |
| `client/src/4-runtime/runtime/LevelPersistenceService.ts` | same on the level-load rebind |
| `client/src/4-runtime/editor/tools/PrefabPlacementSystem.ts` | the two uncovered placement branches (procedural primitives, duplicates) now run the same attachment guard the prefab branch already ran (idempotent: no-op when the mesh is already in the scene) |

Side effects that come out right by construction: a restored entity's updates land on the
bound live clone instead of an invisible detached copy, destroying a restored entity removes
it from the live tree (no clone ghosts), and deserialize no longer materializes
duplicates beside the mounted clones (a meshMap hit replaces the clone in place, staying
in the live tree).

Deliberately out of scope: the boot-root references held by `PlayerModelSystem`,
`WeaponPresentationSystem`, `ScriptedLevelSystem` (§H4) are a separate instance of the same
shape and were not touched.

## 3. Evidence

```
npx vitest run --config test/vitest.config.ts \
  test/client/render/EntityRenderer.rebindSceneRoot.test.ts \
  test/client/render/EntityRendererAuthoredColour.test.ts
```

| Command | Result |
|---|---|
| `npx vitest run …` (rebind suite + ripple set, 9 files) | 54 passed |
| `npx vitest run …` (launch coordinator + world-build set, 6 files) | 48 passed |
| `npm run type-check` | clean except the pre-known foreign voice-WIP error (`RuntimeMixerPlugin` / `IStatePersistenceService`), already open before this session |
| `npm run validate:architecture` | 0 violations; doctrine OK; zero-alloc OK; ratchet 1142/1149 |
| `npm run validate:authority` | clean |

Mutation check (reintroducing the bug — rebind ignores `liveScene` — fails **3 of 5** tests:
both mesh-destination cases and the bind-in-place case; the two resolver cases correctly
stay green, since they never depended on the retarget). Restored afterwards; the 9-file
ripple run above ran against the restored fix.

**NOT measured live:** a physical P press inside a running editor. A headless page cannot
drive editor→play without a loaded session (same harness limit the ADS handoff that same
morning documented) — the mechanism is pinned instead at unit level through the real
binding path (`mesh.name = 'entity_<id>'` is how both the constructor path and the rebind
identify meshes).

## 4. For the lead (doctrine §3 entry)

> **A recovery builder must re-target what it recovers against.** `rebindSceneMeshes` was
> the *right* builder — the codebase-owned answer to "rebind after a scene-root mount" —
> and it silently re-read a reference the mount had detached, because nothing told it the
> tree had moved. Same family as "constructed is not wired": a rebind is not a rebind
> against the detached tree, and the fallback recovery in three other subsystems was the
> evidence the primary one was broken. Provenance: `WorldBuildService.ts:281/:232`,
> `Scene.ts:56-64`, `EntityRenderer.ts:2647`.
