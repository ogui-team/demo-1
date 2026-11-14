# Session Handoff — Marathon: Logging, Asset-Streaming, MQTT-Topics, Persistenz

**Date:** 2026-11-14
**Author:** Iceman Free (OpenCode)
**Session type:** Timeboxed marathon (5 sprints). All work is client/shared-contracts vertical slices; no other agent's file was touched.

---

## What landed

### Sprint 1 — Logging hygiene (DONE)

- `client/src/0-foundation/logging/EngineLogger.ts` (new): THE one owner of the console sink. Levels TRACE…FATAL (`off` suppresses all), production default WARN, `?loglevel=` read ONCE at module load (house pattern), `logDeduped` with a 1 s window collapsing repeats into `(xN)`, 250-entry ring buffer, `getRecentLogs()` for crash reports, injectable sink/clock for tests. `log()` is the RAW path (no dedup); the level conveniences route through dedup.
- `logging/index.ts` barrel. `4-runtime/debug/Logger.ts` is now a DELEGATE (its `Logger`, `throttledWarn`, `ENGINE_VERBOSE`, `ENGINE_LOGGER` API kept; `window.ENGINE_LOG_LEVEL` added). One importer was migrated.
- `client/src/bootloader.ts`: corridor logger wired at boot entry (`setCorridorLogger` adapter over EngineLogger — the `IEngineLogger` seam keeps its shape, no 0-foundation↔1-kernel layer crossing), `TelemetryCrashDump.recentLogs` + `flushDedup()` in `handleFatalCrash`.
- `scripts/validate-console-usage.mjs` + `scripts/console-usage-allowlist.json`: direct `console.*` in `client/src` is banned EXCEPT the 271 grandfathered files (frozen debt; new usage requires an allowlist edit visible in the diff). Per-line suppression needs `// console-allow: <reason>`. Wired into `validate:architecture` as `validate:console`.

Evidence:
- `npx vitest run test/client/foundation/EngineLogger.test.ts` → 17/17.
- Mutation-checks: default level flip → 1 fail; dedup bypass (warn via raw path) → 2 fails; ring push removed → 4 fails. All reverted.
- `node scripts/validate-console-usage.mjs --strict` → OK (271 files); new console.* file → exit 1.

### Sprint 2 — Asset streaming: packed GLB (decoder + budget + sparse A/B) (DONE)

- `AssetFetchBudget`: `rejectResponse` guard (runs after `ok`, NON-retryable — the `historyApiFallback` trap: a missing file answers HTTP 200 + `text/html`; without the guard HTML bytes reach the GLB parser as a corrupt-asset error) and `skipCache` (range spans are not the file at the URL; writing them under their content hash pollutes the content-addressed store).
- `GltfModelCache`: `getLoader()` (now exported) wires `MeshoptDecoder`; packed fetch routes through `AssetLoader.getFetchBudget()` (ONE concurrency cap; RAW URL — the budget busts itself, `withCacheBust(url, null)` is a no-op so no double-bust); a null result no longer sticks for the session (retry on next request, same pattern as the loader memo). Draco/KTX2 still need decoder ASSETS served — unchanged, documented in-file.
- `SparseGlbReader.ts` (new): reads ONE model out of `all_models.glb` with 3 ranged requests (probe → JSON chunk → BIN span) and rebuilds a minimal GLB. Bails (never throws) on: no range support (200), skins, buffer-backed textures, sparse accessors, unsupported `extensionsRequired`, multi-buffer files, animations with channels outside the subtree. Two hard lessons baked in:
  - `parseGlbContainer` works from the 64-byte probe: the BIN chunk header is usually BEYOND the probe (the JSON chunk is kilobytes), so `binOffset` is DERIVED as `jsonOffset + jsonLength + 8` (spec: BIN follows JSON immediately; `binOffset` is the payload's first byte — the +8 is the BIN chunk's own header). The container test asserts read == derived.
  - `buildSparseGlb` zeroes out-of-span bufferViews AND sets the referencing accessors' `count` to 0: GLTFLoader reads `accessor.count` elements out of the view's bytes, so a zero-byte view with a nonzero count is a RangeError ("Invalid typed array length"), not an empty attribute.
- A/B switch `?glbstream=1` (default OFF, read once at module load). With it ON: sparse first, EVERY bail falls back to the full packed fetch and the reason lands in the model report ("Stream bailed: …"). A server that ignores Range hands the full file back and it is reused as `packedBytes` for the other keys.

Evidence:
- `npx vitest run test/client/assets/SparseGlbReader.test.ts` → 10/10 (synthetic GLB via real GLTFExporter; reparse via real GLTFLoader through `getLoader()`, which also proves the meshopt decoder is wired; node A geometry byte-identical, node B buffer data absent, 3 fetch calls, wire cost < full).
- Mutation-checks: no view zeroing → 2 fails (rebuild assert + the real RangeError); no accessor zeroing → 2 fails; HTML probe guard removed → 1 fail. All reverted.
- `GltfModelCache.packed.test.ts` + `PackModels.roundtrip.test.ts` → 8/8 (integration unchanged).
- Forced-ON integration check (`GLB_STREAM_ENABLED = true`, then both existing suites + reader suite) → 18/18: the 200-fallback path keeps the whole cache working without a range-capable server. Reverted.
- `global.d.ts`: ambient declaration for `three/examples/jsm/libs/meshopt_decoder.module.js` (`@types/three` does not ship one; declared in the ONE committed .d.ts — per the `.gitignore` rule no other `.d.ts` path is committed).

### Sprint 3 — MQTT spatial topics (client vertical slice DONE, server publisher deliberately deferred)

- `packages/shared-contracts/src/world/chunk-topics.ts` (new, exported from the barrel): `world/{map}/chunk/{cx}_{cz}/{channel}` — `buildChunkTopic` throws on malformed input (the builder controls the wire), `parseChunkTopic` returns null for foreign topics (per-player `game/out/…`, `$CONTROL/…` are ordinary traffic), `chunkIndexAt` is negative-safe FLOOR division (`Math.trunc` puts meter −1 in chunk 0 — that was the first mutation the test caught), `chunkNeighborhood` is the deterministic 3×3 set, `CHUNK_SIZE_METERS = 128`.
- `client/src/3-network/network/ChunkTopicSubscriber.ts` (new): commits the 3×3 interest set around the player's chunk, with border HYSTERESIS (default 16 m: the player must walk that far INTO the new chunk past the committed border before the set moves — strafing on a border costs nothing) and DELTA-ONLY swaps (a border crossing subscribes 3 and unsubscribes 3, never the whole set). Transport is an injected seam, so `MqttTransportSocket` stays untouched.

Evidence:
- `test/network/ChunkTopics.schema.test.ts` + `test/client/network/ChunkTopicSubscriber.test.ts` → 16/16.
- Mutation-checks: floor→trunc → 1 fail; hysteresis check removed → 4 fails; full-set resubscribe → 1 fail. All reverted.
- `npm run validate:authority` → OK.

**Deferred with reason:** the SERVER publisher. Wiring `world/…` publishes into the session loop means broker ACL work (per-credential `subscribeLiteral` grants updated on every chunk change through the `$CONTROL/dynamic-security/v1` control topic — the protocol `MqttGameGateway.ts` already speaks) and a hook into the snapshot broadcast in `server/src/index.ts` / `GameSession.ts` — both are other agents' in-flight files. The client side and the contract are ready; the next session should add `MqttChunkPublisher` in `server/src/mqtt/` and wire it behind an env switch, WITHOUT touching the in-flight session files until they land.

### Sprint 4 — Client persistence (DONE)

- `client/src/2-systems/gameplay/systems/persistence/AutosaveQueue.ts` (new): debounced autosave queue. `enqueue(key, payload)` collapses N changes inside the 800 ms window into ONE backend `put` carrying the LATEST payload (last-write-wins before the disk hears about it); `flushNow()` for unload/match-end; every record carries `schemaVersion` — `load()` discards foreign-version records (they stay on disk, they are never OFFERED); `drop(key)` removes pending + stored; `clearAll(prefix)` scopes to a map. Backends: `IndexedDbAutosaveBackend` (real, survives reloads) with a Memory fallback that REPORTS itself via `getBackendName()` (a silent fallback is how "my autosave didn't survive reload" gets discovered a month late). `dispose()` flushes and closes; enqueue-after-dispose throws. `LevelPersistenceService` untouched.

Evidence:
- `npx vitest run test/client/persistence/AutosaveQueue.test.ts` → 10/10.
- Mutation-checks: write-per-enqueue → 2 fails; version guard disabled → 1 fail; dispose without flush → 1 fail. All reverted.
- Client type-check fully green at session end (the two in-flight errors seen mid-session — `HealthSystem.ts`, `VerdantHollow*` — were resolved by their owner while this session worked; at the mid-session snapshot they were documented as NOT ours).

### Sprint 5 — Verification (this sprint)

- All new + touched suites: `npx vitest run <7 files> --config test/vitest.config.ts` → **61 passed (61)**.
- `npm run validate:architecture`: green EXCEPT the one pre-existing ratchet violation this session inherited at Sprint 0 and did not touch: `client/src/4-runtime/runtime/coordinators/AureliaFrontierTerrain.ts: 55 -> 56 (+1)` — another agent's in-flight edit; the layer-boundaries, template-literal, agent-doctrine, zero-allocation and console-usage steps all pass.
- `npm run validate:authority` → OK. Server + client type-checks → green.

---

## Deliberately NOT done (each with its reason)

- **DBC binary format + table list** — design decision (layout, ID space, versioning) precedes code; own session.
- **Terrain worker → Aurelia wiring** — highest single value, but a render-path rewiring with high regression risk into shared coordinators; wrong place inside a timeboxed marathon.
- **SQLite-WASM/OPFS (client), GPU state cache, GAS bitset** — follow-ups.
- **MQTT server publisher** — see Sprint 3.
- **Mass console.* migration** — the validator freezes the 271-file debt instead; migrating grandfathereed files is a slow-burn task per file with a visible diff.

## Files owned by this session (staged together)

Client: `0-foundation/logging/EngineLogger.ts`, `0-foundation/logging/index.ts`, `4-runtime/debug/Logger.ts`, `bootloader.ts`, `2-systems/gameplay/systems/assets/{SparseGlbReader.ts,GltfModelCache.ts,AssetFetchBudget.ts}`, `2-systems/gameplay/systems/persistence/AutosaveQueue.ts`, `3-network/network/ChunkTopicSubscriber.ts`, `global.d.ts`.
Shared contracts: `world/chunk-topics.ts`, `index.ts` (one export line).
Scripts/config: `scripts/validate-console-usage.mjs`, `scripts/console-usage-allowlist.json`, `package.json` (two script entries).
Tests: `test/client/foundation/EngineLogger.test.ts`, `test/client/assets/SparseGlbReader.test.ts`, `test/network/ChunkTopics.schema.test.ts`, `test/client/network/ChunkTopicSubscriber.test.ts`, `test/client/persistence/AutosaveQueue.test.ts`.

## Next move for the next session

1. **Server chunk publisher** (`server/src/mqtt/MqttChunkPublisher.ts` + gateway ACL grants on chunk change, env-gated), using `chunk-topics.ts` as-is.
2. Wire `AutosaveQueue` into the match session (enqueue on inventory/quest/progress deltas; `flushNow()` on `beforeunload`) — the queue is done, the producers are not.
3. Playtest `?glbstream=1` against the real pack + a range-capable static server; if the A/B holds, flip the default.
4. `validate:console` migration burn-down, oldest files first.
