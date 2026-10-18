# AAA Browser + Native Cross-Play Roadmap

Goal: deliver Elden-Ring-class visual fidelity and scope while keeping browser players and .exe players in the same multiplayer sessions.

## Delivery target
- Cross-platform: web client + native wrapper (Tauri preferred over Electron for size/memory), single shared protocol/server.
- Server remains authority (existing rule); native client is just another transport peer.

## Broad strokes

1. Render backend abstraction
   - Introduce `IRenderBackend` with WebGL2 (fallback) and WebGPU (primary) implementations behind one interface.
   - Move three.js-specific calls behind adapter; keep scene graph shared.

2. Asset pipeline (the real blocker)
   - Replace procedural-only geometry with a streaming asset system: glTF/KTX2, LOD chains, texture streaming, async chunk loading.
   - Content-addressed cache (IndexedDB web, filesystem native) with delta updates.
   - Budget: per-zone streaming, never full 60GB load; target <2GB working set.

3. Animation & physics
   - Skeletal animation system with blending, IK, root motion.
   - Replace/augment physicsSystem with a real engine (Rapier WASM) shared by both targets.

4. AI & gameplay depth
   - Behavior trees / GOAP, navmesh (Recast), encounter scripting.

5. Audio
   - Spatial audio, streaming banks, compression (Opus).

6. Native wrapper (Tauri)
   - Thin shell around the same web build; expose filesystem + raw sockets via commands; keep protocol identical.

7. Multiplayer parity
   - Versioned protocol with capability negotiation; server authoritative; clients differ only in asset quality tier.

8. Performance
   - Web Workers for physics/AI, OffscreenCanvas render, GPU-driven instancing, occlusion culling.

## Risks
- WebGPU adoption/feature gaps; keep WebGL2 fallback.
- Asset licensing/budget.
- Sync between two runtimes; protocol contract in shared-contracts must be the single source.

## Validation
- Cross-play integration test (web + native client vs server).
- Memory/perf budgets per tier.
- Determinism replay parity.

## Open questions
- Tauri vs Electron final choice.
- Asset authoring toolchain (Blender export pipeline).
