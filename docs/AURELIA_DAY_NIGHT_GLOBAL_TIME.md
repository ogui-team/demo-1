# Aurelia day/night — migrate to a GLOBAL (server-authoritative) world-time

**Status: OPEN — cross-agent task.** Owner split: **3-network/server** (the
authoritative world-time), **world/frontier** (route the frontier sun/sky/fog through
it), and I already shipped the reusable **lighting brain**. The sky/cloud system
being authored now should read the *same* value.

## Why this exists

The day/night cycle I shipped (`sprint/hud-menu-ux`) is a **client-local, opt-in
visual**, and it is **not** a shared world-time:

- `client/src/2-systems/render/DayNightCycle.ts` — the pure brain.
  - `sampleDayNight(timeOfDay)` → one `DayNightSample` { sun azimuth/elevation/colour/
    intensity, ambient, sky top/horizon, fog colour/density, nightFactor }.
  - `computeTimeOfDay(elapsedSeconds, cycleSeconds, startFraction)` → `[0,1)` fraction.
  - `applyDayNightToScene(scene, sample, anchor)` — **mutates** the active scene's
    dominant directional light + brightest ambient + `scene.background`/`scene.fog`.
- `client/src/4-runtime/runtime/coordinators/DayNightCycleRuntime.ts` — the driver,
  **opt-in via `?daynight=1`**, accumulating **that client's own** game-loop delta and
  applying `sampleDayNight` to the local scene. No network, no server broadcast.

So today two players who both pass `?daynight=1` run **independent clocks** and can
see different skies, and the persistent frontier has **no** authoritative world-time.
AGENTS.md §5 (server owns authoritative state; client reads snapshots) means a shared
sky must come from the **server**, not from each client's local accumulator.

## The task

Replace the client-local accumulator with a **server-authoritative `worldTime`** that
every client renders through the *same* `sampleDayNight(worldTime)`.

### 1. Server (3-network / `server/src`) — own and broadcast the world-time
- Add a per-world/per-lobby `worldTime` (seconds, deterministic — advance it from the
  **fixed simulation step**, never `Date.now()`).
- Publish it on the snapshot/lobby state the frontier already syncs (the same channel
  gold/XP/discovered-zones ride), so it lands in the client `StateManager` under a
  stable path, e.g. `world.timeOfDay` (fraction) or `aurelia.worldTime` (seconds).
- Snapshot it so **replays reproduce the exact sky** (same world-time on the same frame).

### 2. Client — read the authoritative value, stop self-accumulating
- In `DayNightCycleRuntime`, when a `world.timeOfDay`-style path exists, drive
  `applyDayNightToScene(scene, sampleDayNight(authoritativeTimeOfDay), cameraAnchor)`
  instead of accumulating local `deltaTime`. Keep the local-consumer path as the
  fallback only for **offline/solo** worlds that have no server (the pure brain already
  handles any `[0,1)` input, so both paths call the same function).
- Default the driver ON once it is server-authoritative (no query param needed), since
  it now reflects shared truth rather than a per-client effect.

### 3. Frontier (world/frontier owner) — make the sky the SOLE driver
- The frontier authors its own sun/sky/fog (`AureliaFrontierWorldBuilder` builds the
  `a_lights` / `a_sky` groups). Route that sun's azimuth/elevation/colour/intensity and
  `scene.fog` through `sampleDayNight` **only** — do not leave any other per-frame
  updater re-positioning the same directional light, or you get two writers on one
  transform (the AGENTS.md "later pass undid it" shape). `applyDayNightToScene` already
  picks the dominant directional + brightest ambient to avoid stacking a second light.

### 4. Sky + cloud system (being authored now) — read the SAME sample
- Read cloud density/wind, sky tint, star opacity, etc. from the one
  `sampleDayNight(worldTime)` result (or from `world.timeOfDay` directly) so the clouds
  and the lighting **cannot drift apart**. One input, one truth — a second independent
  read of time-of-day is a bug.

## Determinism / constraints
- World-time is advanced on the **fixed server step**, never wall clock; the client
  renders whatever the server says (never writes it).
- `sampleDayNight` is pure and allocation-free — reuse it on both sides; do not fork a
  second copy of the sun-position math.

## Done when
`sampleDayNight(serverWorldTime)` drives the frontier sun + ambient + fog + sky + clouds
on every connected client, all clients agree, a replay reproduces the sky, and
`applyDayNightToScene` is the only writer of the world sun.
