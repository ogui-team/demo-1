# Ungereimtheiten audit findings (Track C)

Read-only sweep of client/src and server/src for AGENTS.md §3 shapes.

## Findings

1. `client/src/2-systems/gameplay/systems/assets/GltfModelCache.ts` (pre-fix): `buildPrototype` adopted the whole packed scene instead of extracting by node name; fixed in this wave.
2. `scripts/pack-models.mjs` (pre-fix): scene roots pushed every node, texture/image/sampler/skin/animation indices un-offset, animations/skins/samplers never populated; fixed in this wave.
3. `client/src/1-kernel/core/Transform.ts`: `getPosition/getRotation/getScale` spread `unknown` from StateManager (type error) — fixed cast in this wave.
4. EngineIntegrityScript: duck-typing already implemented; added test pinning claim-vs-check.

No further source edits made for Track C (explore-only).
