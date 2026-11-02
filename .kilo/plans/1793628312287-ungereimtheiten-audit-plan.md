# Fourth Agent Plan — "Ungereimtheiten" (claims that don't hold)

## Context

Repo is mid-refactor on authored 3D models: `GltfModelCache.ts` was switched from per-key `.glb` fetches to a single packed `all_models.glb`, but the extraction step was never implemented. This is the clearest "acts like it works but doesn't" defect found. Other agents own: (1) 52 minigames, (2) launch-time, (3) TBD. This plan keeps my file set disjoint from those.

## Decision 1 — Primary track (mine): packed GLB extraction

**Files (whitelist):** `scripts/pack-models.mjs`, `client/src/2-systems/gameplay/systems/assets/GltfModelCache.ts`, `client/public/assets/models/all_models.glb` (regenerated), new test `test/client/assets/GltfModelCache.packed.test.ts`.

**Root cause:** `fetchModelBytes` returns packed bytes for every key; `buildPrototype` sets `scene = parsed.scene` (whole packed scene) and never selects by node name. Additionally the packer is malformed:
- `sceneNodes` pushes every node index (not just roots) → malformed GLTF scene.
- `allAnimations`/`allSkins`/`allSamplers` never populated → authored clips/skins dropped, contradicting cache docblock.
- Texture/image indices never offset → wrong textures.

**Fix:**
1. Packer: scene roots = first node of each source model only; offset texture/image/sampler/skin/animation indices; merge animations/skins/samplers.
2. `buildPrototype`: after parse, `const node = parsed.scene.getObjectByName(key) ?? parsed.scene.children.find(c => c.name === key)`; normalize/clone that subgraph; report `meshCount` for that subgraph; return clips from that model's animations (or the packed root's, keyed by name).
3. Regenerate `all_models.glb`.

**Acceptance:** new test asserts, for ≥3 keys, instance mesh count equals source model mesh count, name matches, and `getAuthoredAnimationClips` non-empty for an animated key. Re-introducing "use whole scene" fails the suite.

## Decision 2 — Packer round-trip guard (Track D)

**File:** `test/client/assets/PackModels.roundtrip.test.ts` (new, Node-side parse of GLB). Asserts roots==template count, subtree mesh counts match sources, animations non-empty when sources had clips, node names==template keys. Locks the packer.

## Decision 3 — Integrity script honesty (Track B, small)

**File:** `client/src/4-runtime/runtime/EngineIntegrityScript.ts`. Either implement real duck-typing or relabel `interfacesImplemented` so the report does not claim unverified interface compliance. Add a test asserting the report's claim matches what is actually checked.

## Decision 4 — Read-only audit sweep (Track C)

**Agent:** explore-only, no source edits. Scan `client/src`, `server/src` for the AGENTS.md §3 shapes: dead persisted fields, `update()` with no call site, catch-all `else`/`default` on type discriminators, constructor `null` bindings without a bind call site, docblock guarantees with no reader. Output: findings list with file:line, claim, missing verification, proposed guard. Feeds a follow-up implementation wave.

## Out of scope (other agents own)

- 52 minigames wiring, launch-time optimization, anything in their whitelists. Do not touch `client/src/4-runtime/ui/MainMenu*`, bootloader timing paths, or minigame files.

## Validation

- `npm run type-check` (server + client) clean.
- `npm run validate:architecture` clean (boundaries + doctrine).
- Touched tests pass: `GltfModelCache.packed.test.ts`, `PackModels.roundtrip.test.ts`.
- Mutation check: re-introduce "whole scene" / missing extraction → tests fail.

## Open questions

1. Should `buildPrototype` clone the extracted subgraph's materials (as current code does) or reference shared packed materials? Recommendation: clone per key, matching existing per-key material ownership contract.
2. Regenerate `all_models.glb` in-repo or treat as build artifact? Recommendation: keep committed (deployed as static asset), regenerate via `node scripts/pack-models.mjs`.
