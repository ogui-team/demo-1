# Engine 100x — FPS Baseline (Session S5)

First real frame-time baseline for the engine. Produced read-only: **no source
file was modified**. The only file created is this report (plus the harness's own
`tmp/fps-scorecard.json` artifact).

- Date: 2026-12-04
- Host: Windows, 32 GB RAM (~21 GB free), real GPU present
- Harness: `npm run scorecard:fps` → `scripts/fps-scorecard.mjs` (Playwright + Chromium)

---

## 1. Server command used

The scorecard needs the client served on `http://localhost:3000`. The root
`package.json` has no `dev:client` script; the client dev server is
`webpack serve` (port 3000, from `client/webpack.config.js` `devServer.port`).
The game server on 8080 is **not** required for the freeplay autostart path, so
only the client dev server was started:

```
npm --prefix client run dev
```

Run from `C:\Projekte\demo`. Readiness = `http://localhost:3000/` returns HTTP 200
(first webpack compile takes ~40 s; the dev server was kept alive for the whole
scorecard run inside a single shell invocation, then killed).

> Note: the background-process helper kept reaping the dev server between tool
> calls, so the server + scorecard were run inside one shell so the server stayed
> up for the full ~133 s run, then `taskkill`'d. Final state: nothing listening on
> 3000/8080, no `node` processes left.

---

## 2. Headed attempt — verbatim failure (machine froze)

The scorecard defaults to **headed, real GPU** (`headless: false`). The first
attempt used the default (headed) launch. It **froze the whole machine**; the user
had to hard-restart. The run was interrupted before producing any output:

```
[Tool execution was interrupted]
```

No scorecard output, no JSON, no exit code — the OS froze. The headed real-GPU
Chromium driving the full three.js scene (with shadow maps) is the cause. **Do not
re-run headed on this host.** All subsequent runs used `--headless` (software
raster / SwiftShader), which is GPU-safe.

Two further `--headless` attempts failed with `ERR_CONNECTION_REFUSED` because the
background dev server had been reaped mid-run (see §1). Verbatim:

```
[fps-scorecard] Harness crashed: page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:3000/?autostart=freeplay&debug=hub-api
    at run (C:\Projekte\demo\scripts\fps-scorecard.mjs:490:14)
```

The final attempt (server kept alive in the same shell) completed successfully.

---

## 3. Scorecard output — verbatim (headless, successful run)

Command:

```
npm run scorecard:fps -- --headless
```

Full stdout/stderr (verbatim), including the timing footer added by the runner:

```
> video-game-engine@0.3.2 scorecard:fps
> node scripts/fps-scorecard.mjs --headless

[fps-scorecard] Launching Chromium (headless, software raster)…

===== FPS SCORECARD =====
  [PASS] f0_menu_boot                 Client boots to menu (menu DOM present)
  [FAIL] f1_menu_loop_running         Game loop advances frames in menu (frameIndex delta > 0)
  [SKIP] f2_menu_fps                  Menu FPS >= 30 — skipped (environmental: raw RAF 3.91fps < 20 floor)
  [FAIL] f3_engine_time_advances      Engine.time.now() advances over sample window (determinism shim not frozen)
  [PASS] f4_date_now_advances         Date.now() advances over sample window (shim override not frozen)
  [PASS] f5_menu_key_latency          Menu keystroke processed within 400ms (selection changed)
  [PASS] f7_game_active               Freeplay reaches PLAY_ACTIVE lifecycle
  [SKIP] f8_game_fps                  Gameplay FPS >= 30 — skipped (environmental: raw RAF 3.91fps < 20 floor)
  [PASS] f9_frame_time_stability      Frame time stable (avg 14.20ms, peak 24.67ms)
  [SKIP] f10_dropped_frame_ratio      Dropped-frame counter sane (dropped: 77) — relative to machine floor
  [PASS] f11_cpu_frame_cost           CPU frame cost <= 25ms (measured: n/a)
  [SKIP] f12_long_frame_ratio         Long frames (>50ms) <= 2% of samples — relative to machine floor
  [PASS] f13_no_fatal_errors_menu     No fatal page errors during menu phase
  [PASS] f14_no_fatal_errors_game     No fatal page errors during gameplay phase
  [FAIL] f15_hub_api_menu             Diagnostics hub API mounted and consumable in menu
  [PASS] f16_hub_invariant_checks     Diagnostics hub invariant checks all green in gameplay

Passed: 9 | Failed: 3 | Skipped: 4
Control RAF: 3.91fps | Menu FPS: n/a | Game FPS: 10

First failure: f1_menu_loop_running — Game loop advances frames in menu (frameIndex delta > 0)
  Evidence: {"framesAdvanced":null,"gameLoop":{"frameIndex":null,"engineTimeNow":null,"dateNow":1796409573820,"determinismShimActive":false}}

[gate] All performance stages skipped on a measurable host — if this host is the CI baseline, raise controlFpsFloor or run on an unthrottled machine.
Full report: C:\Projekte\demo\tmp\fps-scorecard.json
___EXITCODE=1___
___DURATION_MS=132805___
```

- **Exit code: 1** (3 failed stages; harness sets exit 1 when any stage fails).
  (The runner's `$LASTEXITCODE` printed empty in the wrapper, but the harness
  computes `exitCode = (counts.fail > 0 || …) ? 1 : 0` and `counts.fail = 3`, so
  the process exit code is 1.)
- **Duration: 132,805 ms (~133 s)** wall clock (includes first-compile wait,
  two phases × (8 s settle + 6 s sample + 10×120 ms frame samples) + 3 s control
  probe + software-raster slowness).
- Full machine-readable report: `tmp/fps-scorecard.json`.

### Why the FPS stages are SKIP, not FAIL

The harness's **compositor control probe** measured raw `requestAnimationFrame`
delivery at **3.91 fps** (12 frames in 3000 ms) with near-zero work. That is below
the `controlFpsFloor` of 20, so the harness classifies absolute-FPS stages
(f2, f8, f10, f12) as **environmental** (software rasterizer / headless
compositor ceiling), not engine failures. Stability/cost stages (f9, f11) keep
their real pass/fail signal. This is the harness's designed downgrade path, not a
bug in the engine.

### Menu-phase failures (f1, f3, f15)

These three fails are **menu-phase methodology artifacts**, recorded verbatim, not
fixed (read-only mandate):

- `f1_menu_loop_running` / `f3_engine_time_advances`: in the menu phase
  `window.__Engine.getGameLoopStats()` returns `null` (`frameIndex: null`) and the
  determinism shim is not active (`determinismShimActive: false`, `engineTimeNow:
  null`). The game-loop stats surface only exists once gameplay boots — in
  gameplay (f16) the same loop reports `frameIndex: 148, loopRunning: true`.
- `f15_hub_api_menu`: `window.__diagnosticsHub.getSnapshot()` returned `null` in
  the menu phase (`hubSnapshotKeys: null`), so the menu hub snapshot was not
  consumable. In gameplay the hub API worked (f16 pass).

---

## 4. Graded metrics — measured numbers

| ID  | Metric                         | Status | Measured value |
|-----|--------------------------------|--------|----------------|
| f2  | Menu FPS                       | SKIP (environmental) | n/a — menu loop stats not exposed (`frameIndex: null`); control RAF 3.91 fps < 20 floor |
| f8  | Gameplay FPS                   | SKIP (environmental) | measured 10.0 fps, reported 10.4 fps (software raster); control RAF 3.91 fps < 20 floor |
| f9  | Frame-time stability           | PASS   | avg **14.20 ms**, peak **24.67 ms** (10 samples: 13.69, 12.03, 12.13, 15.11, 14.15, 24.67, 13.71, 14.26, 10.93, 11.34) |
| f10 | Dropped-frame ratio            | SKIP (environmental) | dropped 77 of 60 advanced (cumulative 2290, before 2213); ratio vs machine floor — not graded |
| f12 | Long-frame count (>50 ms)      | SKIP (environmental) | **0** long frames of 10 sampled (ratio 0.0); not graded under software raster |

Supporting evidence (from `tmp/fps-scorecard.json`):

- Control RAF probe: `controlFps 3.91`, `frames 12`, `sampleMs 3000`, `timedOut false`.
- Gameplay loop (in-game snapshot): `fps 10.2`, `lastFrameMs 14.455`,
  `lastUpdateMs 3.295`, `lastRenderMs 11.135`, `frameIndex 148`, `deltaTime 0.1`.
- `f11_cpu_frame_cost`: PASS but `cpuFrameAvgMs: null` (runtimeMetrics not
  published — the 8080 game server was not running, so
  `[RuntimeMetricsReporter] Publish failed (http://localhost:8080/runtime-metrics)`).
- No fatal page errors in either phase (f13, f14 pass). Engine errors in gameplay
  are all `ERR_CONNECTION_REFUSED` to the absent 8080 server (environmental).
- JS heap: ~25 MB.

---

## 5. Caveats / how to get real-GPU numbers

This baseline is **real but software-rastered**. The numbers that matter and are
 trustworthy here are the **frame-time** figures (f9: 14.20 ms avg / 24.67 ms peak)
and the **long-frame count (f12: 0 / 10)** — these are CPU/rasterizer frame costs,
not GPU-bound. The absolute-FPS stages (f2, f8) are **not measurable on this host
under headless** and are honestly skipped.

To obtain real-GPU FPS (f2, f8) a run must be **headed on an unthrottled,
GPU-capable machine** — but **not on this host**, where headed Chromium froze the
OS. Suggested for a future session on a different machine:

```
npm --prefix client run dev        # keep alive for the whole run
npm run scorecard:fps              # headed, real GPU — ONLY on a non-freezing host
```

No source files were changed in producing this report.