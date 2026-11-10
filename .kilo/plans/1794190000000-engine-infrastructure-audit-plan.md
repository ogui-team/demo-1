# Engine Infrastructure Audit Plan

**Goal:** Produce a critical, implementation-ready audit of the engine's infrastructure domains that existing validation does not cover, so a following implementation agent can encode each finding as a regression test or validator rule.

**Status:** Ready for implementation (all design decisions resolved below).

## 1. Context & doctrine alignment

Repo: browser 3D game engine (three.js r0.152, webpack 5 + ts-loader, TS strict), v0.3.2. Layer order `0-foundation < 1-kernel < 2-systems < 3-network < 4-runtime`, machine-enforced by `npm run validate:architecture`.

Existing automation already covers: layer boundaries, domain leakage, template literals, doctrine shapes (§3 of AGENTS.md), authority enforcement, silent deletions, test typecheck, replay/determinism, streaming/chunk churn, scale, tooling, release hardening, drift-bomb, V8 JIT, memory gate, reload time, import cycles, zero-allocation in system hot paths, snapshot binary codec + delta, AOI grid, entity rebind after scene-root swap, level teardown texture disposal, culling chunking, keybinding/settings/mouse settings, capsule height parity, minigame z-index/modal.

The doctrine's core lesson — "a builder did the right thing and a later pass silently undid it; entity data correct while the scene graph is wrong" — still applies to infrastructure domains that have **no encoded guard at all**. This plan targets exactly those gaps. It does NOT re-audit what `npm run validate:hardening` already covers.

## 2. Scope

**In scope (infrastructure only):**
- GPU / render device lifecycle (WebGL + WebGPU dual path)
- Audio context + spatial audio lifecycle
- WebSocket transport resilience (reconnect, ordering, heartbeat, origin)
- Snapshot binary schema evolution & round-trip integrity
- Auth / session security (JWT, rate limiter, ws origin, session fixation)
- Worker crash degradation & SAB layout drift (simulation/terrain/chunk-seed workers)
- Memory / disposal across editor↔play P-cycles (TeardownRegistry, FrameArena, localStorage quota/schema)
- Server-authoritative physics reconciliation cadence & desync correction spiral
- World streaming / chunk-boundary hitch & LOD pop
- Bootstrap / lifecycle teardown ordering & orphaned listeners
- Commerce persistence idempotency (webhooks, ledger double-write, lost updates)

**Out of scope:**
- Gameplay balance, AI behavior trees, quest/economy rules
- Content authoring tools (editor brushes, gizmos) — except where they own infrastructure (device loss, rebind)
- New feature development; this plan only audits and pins existing behavior

## 3. Audit domains (each = one implementable task)

Each task lists: files, risk/failure mode, audit method, pass/fail criterion, validation command.

### A.1 GPU device lifecycle & context loss
**Files:** `client/src/0-foundation/gpu/WebGPUDevice.ts`, `client/src/0-foundation/gpu/GpuConstants.ts`, `client/src/0-foundation/gpu/IndirectBuffer.ts`, `client/src/0-foundation/gpu/StagingRingBuffer.ts`, `client/src/2-systems/render/Renderer.ts`, `client/src/2-systems/render/RenderBackend.ts`
**Risk:** `lostcontext`/`webglcontextlost` on the canvas, WebGPU device loss, adapter/feature selection differing between dev and prod builds, shader-compile stalls on first frame, `renderer.dispose()` not releasing textures/buffers → silent black viewport after resume.
**Method:** Static scan for every `createTexture`/`createBuffer`/`createShader` paired with a `dispose()`; instrument a context-lost simulation (drop the WebGL context, re-create, assert renderer recovers or dies loudly); measure first-frame shader compile time on the showcase stage.
**Pass/fail:** Every GPU-creating call site has a matching dispose path registered in a teardown registry OR is proven short-lived; context-loss simulation either recovers to a renderable state or throws a surfaced error (never a silent black screen); first-frame compile stalls below the frame budget.
**Command:** `npm run type-check && npm run validate:architecture` (baseline) + new vitest suite `test/client/render/GpuDeviceLifecycle.test.ts` (context-lost + recovery assertions) — to be created by implementation agent.

### A.2 Audio context lifecycle & spatialization
**Files:** `client/src/1-kernel/audio/SpatialAudioEngineCore.ts`, `client/src/4-runtime/runtime/AudioPlugin.ts`
**Risk:** AudioContext starts `suspended` under browser autoplay policy and never resumes (silent audio); `AudioNode`/`GainNode` created per event without disposal → audio memory growth; HRTF panner not updated when listener moves (spatial audio lies); `audio:import` conversion script output not validated against the consumer.
**Method:** Assert AudioContext state transitions on user gesture; traverse created audio nodes vs disposed nodes across a P-cycle; assert listener position is applied to the panner each frame; round-trip one converted combat audio file through the importer and the consumer.
**Pass/fail:** AudioContext resumes on first interaction and never stays suspended after; created/disposed node counts balance to zero after teardown; listener↔panner position delta < tolerance; imported audio decodes and plays in the consumer without errors.
**Command:** New vitest suite `test/client/audio/AudioLifecycle.test.ts` + `npm run audio:import` on one fixture, assert no throw.

### A.3 WebSocket transport resilience
**Files:** `server/src/net/ServerNetcodeRelay.ts`, `server/src/socket/SocketOptimizer.ts`, `client/src/3-network/network/*`, `packages/shared-contracts/src/network/*`
**Risk:** Doctrine covers JWT identity (player-id.ts, websocket-identity.ts) but not transport: no exponential backoff with jitter on reconnect, no message-ordering guarantee across binary/text frame mixing, no heartbeat/keepalive detecting half-open sockets, no ws `origin` validation allowing cross-origin message injection, no ping/pong timeout tearing down dead sessions.
**Method:** Grep for `new WebSocket` / `ws.on('connection')` and confirm each has backoff + heartbeat + origin check; simulate a mid-message network drop and assert reconnect resumes within N ticks without duplicating inputs; fuzz binary-vs-text frame ordering on the relay.
**Pass/fail:** Every socket path has origin validation + heartbeat + bounded reconnect backoff; a dropped mid-stream message does not corrupt the input sequence; binary/text frames are never interpreted as each other's payload.
**Command:** New vitest suite `test/server/net/TransportResilience.test.ts` (relay + client socket harness with happy-dom).

### A.4 Snapshot binary schema evolution
**Files:** `packages/shared-contracts/src/snapshot/BinarySnapshotCodec.ts`, `server/src/snapshot/SnapshotBroadcast.ts`, `client/src/3-network/network/*` (snapshot consumers)
**Risk:** Codec is complete-or-fallback per message, but there is **no schema-version migration strategy**: if server emits a new field (e.g. `equipment`) the client codec doesn't know, the whole message falls back to JSON silently — bandwidth cliff with no alert; if client adds a field server doesn't decode, data is dropped silently; no round-trip property test across schema versions; float32 precision loss on position across architectures not pinned.
**Method:** Add a snapshot schema manifest (field → version → codec bit) in shared-contracts; property test: encode every field combination at v2, decode, assert exact key-set round-trip; assert unknown-field entity forces JSON fallback (never silent drop); pin float32 position round-trip error < 1e-4 m.
**Pass/fail:** `SNAPSHOT_VERSION` bump requires a manifest entry; unknown entity key ⇒ `encodeSnapshotBinary` returns null (caller falls back); round-trip preserves all encodable keys exactly; position precision bounded.
**Command:** New vitest suite `test/contracts/snapshot/BinarySnapshotCodec.schema.test.ts`; `npm run type-check` on packages/shared-contracts.

### A.5 Auth / session security hardening
**Files:** `server/src/auth/jwt.ts`, `server/src/auth/session-store.ts`, `server/src/auth/player-id.ts`, `server/src/auth/websocket-identity.ts`, `server/src/security/ServerRateLimiter.ts`, `server/src/session/sessionLifecycle.ts`
**Risk:** Doctrine pins identity writes but not transport/auth: JWT secret rotation story absent (old tokens never invalidated), refresh-token reuse not detected, rate limiter keyed on spoofable headers (X-Forwarded-For) bypassable, no ws origin validation → cross-origin message injection, no timing-safe comparison on secret checks, session fixation on re-auth, admin-guard scope not re-checked per action.
**Method:** Static audit of every `process.env.JWT_SECRET` read and rate-limit key derivation; assert rate limiter keys on connection-level identifier not header; assert ws origin checked before upgrade; assert JWT verified with `algo` pinned (no `none`); add test that a reused refresh token is rejected.
**Pass/fail:** No `alg: none` acceptance; rate-limit key not derivable from attacker-controlled headers; origin validated on every socket upgrade; refresh-token reuse rejected; secret comparison timing-safe.
**Command:** New vitest suite `test/server/auth/SecurityGuardrails.test.ts`; `npm run validate:authority` stays green.

### A.6 Worker crash degradation & SAB layout drift
**Files:** `client/src/workers/SimulationWorker.ts`, `client/src/workers/TerrainWorker.ts`, `client/src/workers/ChunkSeedWorker.ts`, `client/src/workers/TerrainWorkerClient.ts`, `client/src/4-runtime/runtime/SimulationWorkerClient.ts`, `client/src/0-foundation/memory/TransformSABLayout.ts`
**Risk:** Worker crashes silently → main thread reads identity transforms forever (stale world); SharedArrayBuffer layout built independently in client and worker can drift (different `capacity` ⇒ different byte offsets ⇒ silent transform corruption); main thread blocks on worker init (2s timeout masks missing worker bundle); transferable `buffer` ownership after `dispose()` reused → use-after-transfer.
**Method:** Assert worker `onerror` surfaces and fallback engages; assert client and worker build the SAB layout from ONE shared function (not duplicated constants); assert `dispose()` nulls state and a second `tick()` is a safe no-op; assert `start()` does not block the main thread beyond one frame.
**Pass/fail:** Worker crash ⇒ fallback mode within one frame, never silent identity transforms; SAB layout single source of truth (client + worker import identical layout builder); disposed client rejects further ticks without throwing; start completes without main-thread block.
**Command:** New vitest suite `test/client/workers/SimulationWorkerClient.test.ts` (happy-dom, mock Worker); `npm run type-check`.

### A.7 Memory / disposal across editor↔play P-cycles
**Files:** `client/src/0-foundation/foundation/TeardownRegistry.ts`, `client/src/0-foundation/memory/FrameArena.ts`, `client/src/4-runtime/runtime/StateVault.ts`, `client/src/4-app/bootstrap/*`, `client/src/4-runtime/runtime/LevelPersistenceService.ts`
**Risk:** `TeardownRegistry.dispose()` swallows per-target errors (already noted) but nothing asserts registry `size` returns to 0 after a full P-cycle → listeners/nodes/textures accumulate across cycles; `FrameArena` rollback semantics untested under nested frames; `localStorage` writes (`graphicsQuality`, etc. — doctrine notes some are dead fields) can hit quota silently; no stored-preference schema migration → old `localStorage` shape crashes a new build.
**Method:** After a simulated editor→play→editor cycle, assert `TeardownRegistry.size === 0` and every registered target disposed exactly once; assert nested FrameArena commit/rollback restores cursor; write past quota and assert the failure is surfaced, not silently ignored; read a stale `localStorage` preference shape and assert graceful degradation.
**Pass/fail:** Registry empty after full teardown; no double-dispose; FrameArena rollback exact; quota overrun throws/surfaces; stale preference shape degrades to default, never crashes.
**Command:** New vitest suite `test/client/runtime/PcycleMemoryAudit.test.ts`; `npm run validate:memory-gate` green.

### A.8 Physics reconciliation cadence & desync spiral
**Files:** `server/src/collision/CollisionAuthoritySystem.ts`, `server/src/movement/MovementRuntime.ts`, `server/src/session/combatValidationRuntime.ts`, `client/src/1-kernel/physics/*`, `test/network/StandingCapsuleParity.test.ts` (existing)
**Risk:** Doctrine pins capsule height parity but not reconciliation: server correction cadence vs client prediction rate mismatch creates a sawtooth (already seen historically); no bound on `correctionDistance` growth over consecutive corrections (spiral); fixed server timestep vs variable client render dt not reconciled; interpolation vs extrapolation boundary undocumented.
**Method:** Log every server correction with distance + tick delta; assert correction distance decays monotonically after a step input (no spiral); assert server tick interval is constant and client render dt is interpolated against it; inject a one-tick server stall and assert client does not over-correct.
**Pass/fail:** `correctionDistance` bounded by a tunable `MAX_CORRECTION_M` and decays to 0 within N ticks after input stops; server timestep constant across load; client render interpolates, never extrapolates beyond one tick.
**Command:** New vitest suite `test/server/physics/ReconciliationCadence.test.ts`; `npm run validate:replay` green.

### A.9 World streaming / chunk-boundary hitch & LOD pop
**Files:** `client/src/4-runtime/runtime/WorldBuildService.ts`, `client/src/4-runtime/runtime/MapGeneratorCleanupService.ts`, `client/src/4-runtime/runtime/LevelPersistenceService.ts`, `client/src/workers/TerrainWorker.ts`, `client/src/2-systems/render/InstancedField.ts`
**Risk:** Doctrine pinned the async-placeholder spawn race, but not streaming cost: crossing a chunk boundary hitches the frame (terrain regeneration on main thread); LOD pop at chunk seams visible; no occlusion culling (per REFERENCE_ENGINE_SCRUTINY.md axis A); instance-batch sphere culling granularity already tested but memory growth on long sessions (player walks 10 km) not bounded.
**Method:** Measure frame time across a synthetic chunk-boundary crossing (should stay within one frame budget); assert terrain generation off main thread or time-sliced; assert instance memory is bounded per walked distance (old chunks disposed); assert no visible LOD pop (delta between LODs < threshold at seam).
**Pass/fail:** Chunk crossing adds < 1 frame of frame-time; terrain gen never blocks > 1 ms on main thread; instance memory bounded by walked distance; LOD delta below threshold.
**Command:** New vitest/benchmark `test/client/runtime/StreamingHitch.test.ts` + `npm run validate:streaming` green.

### A.10 Bootstrap / lifecycle teardown ordering & orphaned listeners
**Files:** `client/src/4-runtime/runtime/bootstrap/phases.ts`, `client/src/4-runtime/runtime/bootstrap/*`, `client/src/4-runtime/runtime/ModeTransitionManager.ts`, `client/src/4-runtime/runtime/EngineIntegrityScript.ts`, `client/src/4-runtime/runtime/bootstrap/systemRegistration.ts`
**Risk:** Doctrine notes construction ≠ wiring ≠ ticked; phase re-init after P-toggle is not idempotent (listeners re-registered, old ones not removed → double updates); teardown order dependencies (interaction stack before inventory stack) encoded only in a guard test; `EngineBootstrapCore.createSystemContext()` single source of truth but runtime assemblies bypass it.
**Method:** Run phase 1→6 init then teardown then re-init; assert no listener registered twice (spy on addEventListener/EventBus.on); assert teardown order matches the guard; assert every system created via `createSystemContext()` (no `new XSystem()` outside bootstrap).
**Pass/fail:** Re-init is idempotent (listener count stable across cycles); teardown order invariant holds; zero system constructions outside `createSystemContext()`.
**Command:** New vitest suite `test/client/runtime/BootstrapLifecycleAudit.test.ts`; `npm run validate:architecture` green.

### A.11 Commerce persistence idempotency
**Files:** `server/src/persistence/CommercePersistence.ts`, `server/src/persistence/CommerceLedgerStore.ts`, `server/src/persistence/CommerceWebhookService.ts`, `server/src/persistence/CommerceRoutes.ts`
**Risk:** Webhooks lack idempotency keys → duplicate delivery double-charges; ledger writes not transactional → partial ledger on crash; lost updates on concurrent inventory mutations; no reconciliation job to detect ledger⇔store drift.
**Method:** Replay the same webhook id twice and assert ledger effects applied once; crash mid-transaction and assert ledger rolls back (or is reconciled on startup); concurrent inventory mutation test asserts last-writer-wins with a version vector or optimistic lock.
**Pass/fail:** Idempotent webhook ⇒ exactly-once effect; transaction rollback restores pre-crash state; concurrent mutation loses no update; reconciliation detects drift.
**Command:** New vitest suite `test/server/persistence/CommerceIdempotency.test.ts`; `npm run test:frontier-server` green.

## 4. Execution phases

| Phase | Work | Exit condition |
|---|---|---|
| 1 | Baseline: run `npm run validate:hardening`, `npm run type-check`, `npm test` green on a clean tree | All existing gates green (pre-condition) |
| 2 | Implement audit tasks A.1–A.11 (one vitest suite or validator rule each; see per-task command) | Each new suite passes; each new rule runs clean on the real tree |
| 3 | Wire new suites into `npm test` (or a new `validate:infrastructure` script aggregating them) | `npm test` includes infrastructure suites and fails on regression |
| 4 | Mutation-check each new suite (reintroduce the bug it pins; suite must fail) | Every suite fails on its reintroduced defect (per doctrine) |
| 5 | Report findings + add allowlist entries for any intentional deviations | Findings doc + `scripts/agent-doctrine-allow.json` / deletion-allowlist updated |

## 5. Gating & rollout

- New validator rules (where static) go into `scripts/validate-agent-doctrine.mjs` with a `doctrine-allow`-compatible suppression mechanism and a self-test case in `test/runtime/AgentDoctrineValidator.test.ts` (failure case + legitimate clean case).
- New runtime suites go under `test/` and are added to the `test` script so `npm test` fails on regression.
- No source-code changes required to write this plan; implementation agent writes only tests + validator rules, never product source, unless a finding mandates it.

## 6. Open questions (resolve with implementation agent before starting)

1. Should audit failures block `npm test` (hard gate) or report-only for the first cycle? Recommendation: hard gate for A.4 (schema), A.5 (auth), A.7 (memory leak); report-only for A.9 (streaming hitch) until a hardware baseline exists.
2. Is there an existing CI hardware profile for frame-time measurements (A.9)? If not, scope A.9 to deterministic unit assertions (main-thread blocking bounds) rather than absolute ms.
3. Preference for where new validator rules live: extend `validate-agent-doctrine.mjs` or a new `scripts/validate-infrastructure.mjs`? Recommendation: doctrine file for static-shape rules; new script for cross-domain orchestration rules.

## 7. Validation that the plan itself is sound

Every task above names concrete files, a failure mode the doctrine has already taught us to expect (silent later pass / correct data wrong scene graph / flag read by more consumers than the writer), and a command the implementation agent can run. No task requires guessing a URL, inventing a library, or changing layer order.

Plan file: `.kilo/plans/1794190000000-engine-infrastructure-audit-plan.md`
