# In-Flight Cluster & Ownership Map

**Date:** 2026-11-12  
**Source:** `git status --short` snapshot (84 entries: 80 modified, 4 untracked) captured during this session.  
**Purpose:** Help multiple agents avoid collisions by making current dirty/untracked clusters explicit. **Do not edit paths listed here without owner/lead coordination.**

> Snapshot caveat: the working tree can change at any time. Re-run `git status --short` before starting any slice and treat this map as advisory.

## 0. This session's artifacts (safe/new)

Created by this session (untracked at capture): `docs/ENGINE_IMPROVEMENT_PLAN_2026-11-12.md`, `docs/ENGINE_BASELINE_SNAPSHOT_2026-11-12.md`, and this file once written. These are not "in-flight by others" unless another agent later modifies them.

## 1. Cluster summary

| Cluster | Count (approx) | Paths (examples) | Conflict | Suggested owner/handling |
|---|---:|---|---|---|
| Runtime bootstrap & coordinators (lead-only) | 5 | `client/src/4-runtime/runtime/bootstrapClientRuntime.ts`, `bootstrap/bootstrapEditorStack.ts`, `bootstrap/createRuntimeUiCompositionCoordinator.ts`, `coordinators/AureliaFrontierTerrain.ts`, `coordinators/AureliaFrontierWorldBuilder.ts` | **Very high** | **Lead-only batch.** Workers file requests; no direct edits. |
| Gameplay systems (interaction/spawn/world/feel) | 7 | `ObjectCreatorSystem.ts`, `InteractableComponent.ts`, `HitFlash.ts`, `PhysGunSystem.ts`, `PickupSystem.ts`, `PrefabSystem.ts`, `DoorRuntimeSystem.ts` | **Very high** | Owner-assigned only. `PrefabSystem` touches single-owner mapping concerns; coordinate carefully. |
| Render & assets wiring | 4+ | `CompositeMeshBuilder.ts`, `EntityRenderer.ts`, `EntityRendererTypes.ts`, `assets/prefabs/index.ts`; untracked `2-systems/render/textures/SurfaceTextureAtlas.ts` (other agent) | **High** | Treat as owned/in-flight. Untracked new files in render path must not be modified. |
| Editor tools/UI runtime | 8 | `EditorMenu.ts`, `SceneSerializationSystem.ts`, `tools/GizmoSystem.ts`, `tools/PrefabPlacementSystem.ts`, `foundation/PlayController.ts`, `ui/AureliaFrontierRuntimeDirector.ts`, `ui/MainMenu.ts`, `ui/docking/HierarchyPanel.ts`, `ui/docking/InspectorPanel.ts` | **Very high** | Owner-assigned; includes shared UX/coordinator-adjacent surfaces. |
| Minigames & visual helpers | 36+ | many `client/src/games/minigames/quadrants/**`, `minigameHelpers.ts`, `visuals.ts` | **Medium–High** | Likely one minigame/content pass; avoid unless you own that pass. |
| Workers/client infra | 1 | `client/src/workers/TerrainWorkerClient.ts` | **Medium** | Owner-assigned. |
| Server core/actor | 3 | `server/src/index.ts`, `server/src/core/GameSession.ts`, `server/src/actor/FrontierPackRuntime.ts` | **High** | Coordinate before any server edits; protocol/session/authority impact possible. |
| Shared contracts | 1 | `packages/shared-contracts/src/world/dungeon-portals.ts` | **High** | **Lead/cross-team coordination** (public/shared contract surface). |
| Tests (modified) | 7 | `test/client/engine/editor/*`, `test/client/engine/runtime/WorldBuildService.playTransition.test.ts`, `test/client/gameplay/PhysGunSystem.test.ts`, `test/client/render/EntityRendererAuthoredColour.test.ts`, `test/shared/dungeon-portals.test.ts` | **Medium** | Do not edit; may be coupled to in-flight source changes. |
| Untracked by other agents (do not touch) | 4 | `client/src/2-systems/render/textures/SurfaceTextureAtlas.ts`, `client/src/assets/prefabs/prop_door_double.json`, `test/client/render/SurfaceTextureAtlas.test.ts`, `test/client/render/TextureOptimisation.test.ts` | **High** | Owned/in-progress; unknown intent. Leave untouched. |

## 2. Lead-only / coordination-required reminders

Even if clean later, treat these categories as coordination-required per repo policy:
- `client/src/4-runtime/runtime/bootstrap/**`, runtime coordinators, `ClientWorldRuntimeCoordinator*`
- `client/src/4-runtime/runtime/bootstrapClientRuntime.ts`, `phase5-ui.ts` / UI composition wiring
- `client/src/2-systems/gameplay/systems/spawning/PrefabSystem.ts`, `PrefabVisualSource.ts`
- `packages/shared-contracts/**`
- `AGENTS.md`, `docs/AGENT_DOCTRINE.md`, `scripts/validate-agent-doctrine.mjs`, validation/baseline scripts

## 3. Recommended safe lanes right now

- **New docs under `docs/`** (new filenames only), e.g. audits, baselines, handoff verification, wave notes.
- **New tests in new files** only after confirming target source files and any related fixtures are clean and ownership is clear.
- **Read-only analysis** and evidence capture (commands + results) recorded in docs.
- **Avoid:** all paths in §1 clusters, any file with non-empty `git status --short -- <path>`, and broad refactors.

## 4. Pre-slice checklist (for any agent)

1. `git status --short -- <whitelisted paths>` is empty.
2. Slice does not cross cluster ownership boundaries.
3. Acceptance commands defined (at minimum relevant `vitest` + required gates for merge).
4. Evidence recorded (command + result) in PR/handoff/doc.
5. If a shared/lead-only file becomes necessary, escalate to lead instead of editing.

## 5. Suggested follow-up (Wave 0)

- Leads publish explicit owner names per cluster/wave.
- Capture full gates in a coordinated window: `npm run type-check`, `npm run validate:architecture`, `npm run validate:authority`.
- Reconcile untracked-by-others additions (e.g. surface texture atlas/tests) with intended owners before integration.