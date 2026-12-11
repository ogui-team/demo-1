# Browser Load & Reload Baselines

Baseline measurements for the browser load optimization plan
(`.kilo/plans/1792280961073-browser-load-optimization-plan.md`).

These numbers are the reference point every future change is compared against.
Update this file after each Phase 0 measurement run. A number marked `TBD` has
not yet been measured on the current build.

## Measurement method

- **Bundle sizes:** `ANALYZE_BUNDLE=true npm run build:client:prod` emits
  `client/dist/bundle-report.html` and `client/dist/bundle-stats.json` (webpack
  bundle-analyzer, gated behind `ANALYZE_BUNDLE=true` so it never runs in a
  normal build). Per-chunk gzipped/brotli sizes are published as a markdown
  summary in CI.
- **Cold start:** Playwright navigates to `http://localhost:3000/` (dev) or the
  production URL and times `page.goto` → `window.__flythroughProbe !== undefined`
  (first rendered / boot-complete signal). Records TTFB, DOMContentLoaded,
  load, and first frame.
- **Repeat visit:** second `page.goto` with HTTP cache enabled; assert
  transferred bytes drop by ≥ the threshold below versus cold start.
- **Reload time:** `npm run validate:reload-time` (Playwright, N reloads,
  median `navigationStart` → `__flythroughProbe`).
- **Reload memory:** `npm run validate:memory-gate` (2 MB threshold).

## Baseline (Phase 0 — to be filled in from the first measured run)

| Metric | Dev | Prod | Notes |
|---|---|---|---|
| Boot time (navigationStart → `__flythroughProbe`) | TBD ms | TBD ms | Cold start probe |
| TTFB | TBD ms | TBD ms | |
| DOMContentLoaded | TBD ms | TBD ms | |
| load event | TBD ms | TBD ms | |
| First rendered frame | TBD ms | TBD ms | |
| Total transferred (cold) | TBD KB | TBD KB | |
| Total transferred (repeat visit) | TBD KB | TBD KB | |
| Repeat visit vs cold | TBD % | TBD % | Target ≤ 10% of cold |
| Median reload time (N=5) | 4538–4726 ms (2 runs, 2026-12-09) | TBD ms | Gate: 6000 ms dev (re-armed from the plan's 4000 — measured over it twice) / 8000 ms prod (plan guess, unmeasured) |
| Reload memory delta | 0 MB (5× phase3 reloads, forced GC, 2026-12-09) | TBD MB | Gate: 2 MB. Run `validate:memory-gate` against `?autostart=aurelia_frontier` — the menu page never installs the hook |

## Bundle budget (webpack `performance`)

| Budget | Value | Enforcement |
|---|---|---|
| maxAssetSize | 1,200,000 bytes | `hints: 'error'` — build fails if exceeded |
| maxEntrypointSize | 1,220,000 bytes | `hints: 'error'` — build fails if exceeded |

Per-chunk initial size targets are tracked in CI from `bundle-stats.json`.

## Repeat-visit targets

| Target | Threshold |
|---|---|
| Repeat-visit transferred bytes | ≤ 10% of cold start |
| Cache hit rate on hashed JS chunks | 100% (immutable) |
| `index.html` revalidates every load | `no-cache` |

## State restoration (Phase 3b)

Verified after a reload: audio mute flag, last selected map/mode, inventory
active slot, single-player world/camera position, editor preferences. Each is
read UNTRUSTED (schema + version validated, fallback to defaults) and applied
after the first frame, never blocking boot.
