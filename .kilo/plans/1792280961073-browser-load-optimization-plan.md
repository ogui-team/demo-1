# Browser Load & Reload Optimization Plan

Goal: make reloads (dev iteration + prod cold start + repeat visits) fast enough
that growing the engine does not punish the user, with measurement gates so
regressions are caught. Scope: client bundle + assets + caching + (optional)
service worker. Server-side cache headers. No model files exist; all models
procedural.

## Current State (from repo)

- Entry `bootloader` (webpack) → `bootstrapMinimalRuntime` → dynamic import
  `bootstrapClientRuntime`. Runtime chunk pulled on demand.
- SplitChunks already separates `three-vendor` (initial), `three-addons`
  (async), `vendor`, `network-engine`, `physics-core`, `runtime-systems`,
  `ui-diagnostics`, `game-logic`, `app-common`. Chunk filenames
  `[name].bundle.js`.
- `PreloadingStrategy` (idle-based dynamic import of multiplayer/freeplay
  runtime) exists but only covers 2 modes and is not wired to actual menu
  selection measurement.
- No Service Worker, no Cache API usage, no `Cache-Control`/`ETag`/immutable
  headers on server (`express.static` default + SPA fallback). Dev server
  compresses; prod path relies on host (Render) defaults.
- Public assets (`.glb/.gltf/.bin/.png/.jpg/.webp`) copied verbatim into dist;
  no hashed filenames, no immutable cache.
- Storage: `localStorage`/`IndexedDB` (LevelPersistenceService) for data, not
  for JS/asset caching.
- `validate-reload-memory-gate.mjs` exists (reload leak gate, 2 MB threshold).

## Phase 0 — Measure (no code changes)

1. Add bundle-size report to CI: run `ANALYZE_BUNDLE=true npm run build:client:prod`,
   commit `bundle-report.html`/`bundle-stats.json` to `.artifacts/` (gitignored)
   and publish sizes per chunk as a markdown summary.
2. Add a Playwright "cold start" probe: time from `page.goto` to
   `window.__flythroughProbe` available (dev) and to first rendered frame
   (prod). Record TTFB, DOMContentLoaded, load, first frame.
3. Add a "repeat visit" probe: second `page.goto` with HTTP cache enabled;
   assert transferred bytes drop by ≥ X% (baseline TBD from Phase 0 run).
4. Reuse `validate-reload-memory-gate` for memory; add a "reload time" gate
   (median of N reloads ≤ threshold).

Deliverable: baseline numbers in `docs/LOAD_BASELINE.md` (new) so future
changes are compared against measured reality, not vibes.

## Phase 1 — Dev iteration (HMR / full reload)

1. Keep webpack dev `cache: memory` (already). Ensure `watchOptions.ignored`
   covers `.artifacts`, `tmp`, `coverage`, `dist` (already).
2. Reduce dev bundle parse cost: set `transpileOnly: true` in dev (already
   `!isProduction`). Verify ts-loader `compilerOptions.sourceMap` only in dev.
3. Lazy-load editor/diagnostics UI behind dynamic import so a pure gameplay
   reload does not parse editor panels. `ui-diagnostics` chunk already split;
   make import sites `import()` not static where safe.
4. Persist dev state across HMR where possible: move frequently-tuned values
   (settings) read from `localStorage` (already) and avoid full re-init of
   WebGL context on hot update (check `RendererRebindService`).
5. Add `?nocache=1` escape hatch for forcing a clean reload during debugging.

## Phase 2 — Production cold start

1. Compression: enable brotli/gzip on the Express static + SPA fallback
   (use `compression` middleware or host-level). Currently only devServer
   compresses. Render supports gzip at edge; verify + set `Cache-Control`.
2. Cache headers:
   - Hashed JS chunks (`*.bundle.js` with content hash in filename OR
     `chunkFilename` with `[contenthash]`) → `Cache-Control: public,
     max-age=31536000, immutable`.
   - `index.html` → `no-cache` (must revalidate) so new deploys land.
   - Public assets → immutable with content hash in filename (add hashing step
     or keep current + short max-age).
3. Split `three-vendor` further? Keep initial (Renderer statically imports
   three). Audit dynamic imports of GLTFLoader (already lazy) and other
   examples/jsm.
4. Defer non-critical startup: analytics consent, crash dump delivery,
   diagnostics UI, net graph — already partially deferred; audit bootloader
   for blocking awaits (`deliverCachedCrashDump` has 3s race).
5. Texture/geometry: ensure procedural models generate lazily per mode, not at
   boot. Audit `assets/prefabs/*` import graph.

## Phase 3b — Reload UX / State Restoration (persistence)

Persistence that makes a reload feel like "continue" rather than "restart".
Targets (in priority order), all client-side unless noted:

1. Audio mute flag → mixer (`localStorage` key `audio.muted`), read at
   AudioSystem init.
2. Last selected map/mode + lobby settings → ServerBrowser/MainMenu
   (`localStorage`), auto-select on menu open.
3. Player loadout / inventory slot selection → InventoryGridManager +
   ToolbarSystem (`localStorage`), restore active slot.
4. Single-player world + camera position → wire `SaveLoadManager` auto-save
   on `pagehide`/`visibilitychange` (hidden), restore on boot if present.
   Already has save/load; only wiring missing.
5. Editor preferences (grid snap, gizmo mode, panel layout) → DockManager
   storage already; extend to remaining in-memory prefs.
6. Frontier selected character → already persisted; extend to last zone/position
   if desired (server-authoritative character, client caches last zone).

Constraints:
- Keep `localStorage` for small flags/settings; `IndexedDB` for large
  (world/camera) via existing LevelPersistenceService pattern.
- All reads UNTRUSTED (validate schema, version key, fallback to defaults).
- Never block boot on restore; apply after first frame.

## Phase 3 (updated) — Repeat visit (caching)

1. HTTP cache headers (Phase 2) cover repeat JS/asset loads.
2. Service Worker (optional): hand-rolled first (full control over COOP/COEP
   caching + invalidation), Workbox as fallback if unstable. Precache shell +
   vendor chunks; runtime cache for assets stale-while-revalidate. Invalidates
   via build version + skipWaiting + clients.claim.
3. IndexedDB for large immutable data (nav grids, map collision) — extend
   LevelPersistenceService pattern.
4. `localStorage` for small settings (already). Avoid large blobs.

## Asset Caching Decision (default)

Hybrid: JS chunks get content-hash via webpack `[contenthash]`; public assets
keep current names with ETag + short max-age (1h) in Phase 2, move to hashed
names only if repeat-visit probe shows need. Revisit after Phase 0 baseline.

## Phase 4 — Scaling safeguards

1. Bundle budget: add `performance.maxAssetSize` gate in CI (already warns at
   1.2 MB). Fail build if any initial chunk > budget.
2. Per-mode chunk size tracking in `PreloadingStrategy.getStats()` exported to
   diagnostics.
3. Lazy-load game modes already via dynamic import; ensure no static import
   leaks (e.g. `games/*`).
4. Asset streaming: chunked world load already (`ChunkSeedWorker`); verify
   asset fetches are range-friendly.
5. Document "add a feature → check bundle delta" in AGENTS.md.

## Cookies & Downloadable Extensions (not leveraged)

- **Cookies:** ~4 KB limit, sent with every HTTP request (adds overhead to every
  asset/fetch), not suitable for caching bundles/assets. Auth JWT already lives
  in `localStorage`; keep it there. Cookies only if the server must receive the
  token on every request — not the case here. Out of scope for load-time caching.
- **Downloadable extensions:** the app cannot rely on user-installed extensions;
  they are not a controlled optimization lever. The app-controlled equivalent is
  HTTP cache + hand-rolled Service Worker (Phase 3). Out of scope.

## Risks / Failure Modes

- COOP/COEP + SW: SW must be served with correct headers; precached responses
  must include COEP. Test cross-origin isolation after SW install.
- Hashing filenames requires build pipeline change; alternatively keep names
  and use ETag + short max-age (less benefit but simpler). Decide in Phase 2.
- Service worker can serve stale app after deploy → must implement skipWaiting
  + clients.claim + versioned cache + reload prompt.
- `historyApiFallback` (dev) can mask 404s; keep static dir first (already).

## Reload Time Gate (new script)

`scripts/validate-reload-time-gate.mjs` (mirror of memory gate): Playwright
reloads page N times, records median time from `navigationStart` to
`window.__flythroughProbe !== undefined`. Gate fails if median > threshold
(default 4000ms dev / 8000ms prod). Output to `tmp/reload-time-gate-report.json`.

## Validation (updated)

- Phase 0 baselines recorded in `docs/LOAD_BASELINE.md`.
- Phase 1: HMR reload < 2s on dev server; no WebGL context loss; reload-time
  gate green.
- Phase 2: prod cold start transferred bytes + time recorded; Lighthouse
  performance score tracked; bundle budget gate green.
- Phase 3: repeat visit transferred bytes ≤ 10% of cold; state restoration
  verified (audio mute, last map, slot, camera pos).
- Phase 4: CI bundle budget + reload-time + memory gates green.

## Open Questions (resolved defaults)

1. Hash filenames vs ETag-only for public assets → Hybrid (chunks hashed, assets
   ETag+short TTL). Revisit after Phase 0.
2. Service Worker scope → shell + vendor first; full offline later.
3. CDN in front of Render? → No (Render direct). Cloudflared only for dev.
4. Dev source maps → keep in dev (debugging), disable in prod (already false).
   Optional `--no-sourcemap` dev flag for faster reloads if needed.

## Out of Scope

- Engine logic performance (already covered by fps-scorecard).
- Database/persistence (separate roadmap).
- Model files (none exist; procedural only).
