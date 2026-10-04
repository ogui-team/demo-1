# Cinematic Camera Fly-Through

A GPU tech-demo reel inside the engine: the camera flies six authored shots over a
generated mountain landscape while the HUD reports live draw calls, triangle count,
frame time and FPS. It exists to make a claim about the renderer — with numbers on
screen — and to give the main menu something worth looking at before a world has
been built.

## Getting in

| Where | How |
| --- | --- |
| Main menu | Root entry **TECH DEMO — CAMERA FLYTHROUGH [F9]** |
| Anywhere outside a live match | **F9** |

F9 is refused during a live game session: the fly-through takes the camera away
from the play controller, and a demo that silently steals control mid-match is
worse than one that needs a menu click. The menu entry always works.

## Controls while running

| Key | Action |
| --- | --- |
| `F9` / `Esc` | Exit — the main menu re-opens by itself |
| `Space` | Pause / resume the shot |
| `←` / `→` | Previous / next shot |
| `R` | Restart the current shot |
| `+` / `−` | Speed multiplier, 0.25× – 4× |
| `L` | Toggle looping |
| `W` | Cycle stage: one mesh → streamed chunks → live world |
| `↑` / `↓` | Shrink / grow the field: 4.6 → 8.2 → 12 → 18 → 24 → 37 → 49 km |
| `0` | Reset the field to the 12 km default |
| `V` / `Y` | More / fewer birds |
| `I` / `U` | More / fewer sky islands |
| `K` | More island dwellers, 128 at a time |
| `G` | Take the camera — `G` hands it back at the current shot point |
| `Shift`+`B` | Run / cancel the geometry benchmark |
| `Shift`+`J` | Run / cancel the post-processing benchmark |
| `H` | Toggle the whole HUD (clean screenshots) |
| `C` | Toggle the letterbox bars only |

The table is generated from one source: `FLYTHROUGH_KEYMAP` in
`FlythroughKeymap.ts` renders both the HUD footer and the main menu's controls
panel, so the two cannot drift. `P` appears in none of these rows — see below.

Also `?fly=24` in the URL to open at 24 km. The number is **kilometres**, because
every figure a person would type for this is in kilometres and a silent factor of
a thousand is exactly the kind of thing discovered half an hour later.

### Why the benchmarks need a letter nobody owns

**Not** a modifier. `Shift+P` was the second attempt and it failed the same way as
the first: the engine's handlers test `event.key`, which is `'P'` with Shift held
exactly as it is without, so the object editor opened on both `P` and `Shift+P`.

`preventDefault()` stops the **browser** acting on a key. It does not stop another
JavaScript listener from receiving the same event — which is why the whole
collision class cannot be defended against at runtime and has to be designed out.
`stopImmediatePropagation()` would work only if this system's listener ran first,
and it cannot: it is created by the main menu, long after the engine registers its
own.

So the rule is: a letter with **no** engine binding and **no** gameplay meaning.
`Shift+J` is negative space, not verified-free space — the honest kind, since
nobody has an inventory of the engine's hotkey table. Known engine-owned keys are
listed in `ENGINE_OWNED_KEYS` and in the controls panel.

### Why the benchmarks need Shift

Every benchmark key is Shift-qualified, and that is a correction rather than a
style choice. The first version bound `B` and `P` directly — and `P` is already
**Editor/Play** in this engine, so the benchmark fired and the game swapped render
mode underneath it, mid-measurement.

The same class of collision also hit shot navigation: `P` was bound to "previous
shot" *and* to the benchmark. A `switch` takes its first matching case, so the
benchmark became unreachable code with no error anywhere.

**`P` is now bound to nothing at all.** It is absent from the key handler rather
than rebound, because a key that starts a benchmark *and* opens the object editor
is worse than a key that does nothing. Shot navigation is on the arrow keys, and
the pipeline ladder is on `Shift+J`.

### The demo is modal: it freezes the simulation

Pushing an `ui` input context was not enough to stop gameplay. It suppresses a key
press being *read as a command*; it does not stop the player controller, the AI
and the combat systems from stepping — so a stray key still reached them and the
frame glitched.

The fly-through therefore sets the engine's simulation time scale to **zero**, the
same mechanism the admin panel's pause uses, and restores the previous value on
exit — captured, not assumed to be `1`, so it cannot silently undo a slow-motion
setting the user had chosen.

That required one subtlety, and it cost the demo a working build twice.
`GameLoop` gates **every update callback** behind `if (updateDelta > 0)`, and
`updateDelta` is `deltaTime × timeScale`. Freezing gameplay sets the time scale to
zero, which makes `updateDelta` zero, which means **the fly-through's own update
callback never ran again** — the demo appeared to start and then hung, with no
error anywhere. Render callbacks have no such gate, so the camera is driven from
`onRender()` with a **wall-clock** delta of its own rather than from `getDeltaTime()`.

`onRender` and the time scale come from `GameLoop` directly, not from the `Engine`
facade: `Engine.ts` re-exports `EngineRuntimeApi` only, and these are loop
primitives with no engine state of their own. (`onEngineUpdate` *does* re-export,
which is the asymmetry that made this look wrong for a while.)

The cost is one frame of camera latency — the callback is registered after the
pipeline's, so it runs after the draw in the same frame. For continuous motion that
is indistinguishable from a slightly longer exposure, and it is a far better trade
than the demo not running at all.

A cinematic that owns the frame owns the simulation. It also means creeps cannot
run here, which is correct: `HordeGameMode` delegates its waves to `HordeSystem`
inside a live session, and a horde is a gameplay stress mode, not scenery for a
fly-through.

## Draw distance — and why the near plane is the lever

The far plane is **not** a setting you can simply turn up. In classic depth mode
`ProjectionPolicy` caps it at `near × 100 000` to keep the far field off the
z-fighting cliff, and the engine's `near` is 0.1 m — so the ceiling is **10 km**,
and asking for more gets clamped with the reason logged.

The cap is a property of the **ratio**, so the only free way to move it is to
raise `near`. The fly-through sets it to **0.5 m**, which puts the ceiling at
50 km and clips nothing: its closest possible geometry is nine metres of terrain
clearance.

That is only safe because the fly-through has **no first-person weapon**. The
viewmodel sits 0.3–1.4 m from the eye and shares the camera's projection, so
raising `near` during gameplay would eat a rifle's muzzle. The system therefore
checks `viewModelScene` before doing it and skips the raise if anything is
mounted — a demo started from a live session gets the wider far plane at the old
near, which is the conservative outcome rather than the broken one.

The far plane then tracks the field at **2.4 ×** its size, not 1.0 — the camera
orbits outside the centre, so the far rim is nearly two radii from it, and a
factor of 1 would put the horizon exactly on the clip plane.

Restored on exit, together with the FOV. A demo that left the game with a 50 km
far plane would show z-fighting in every corridor for the rest of the session.

For the full 49 km rung (which wants ~118 km of far plane) the ceiling is still
the binding constraint. Load with **`?logdepth=1`** for an unbounded far plane —
that is a renderer-construction flag, so it is a boot decision, and it costs
early-Z rejection on every draw call plus a full material recompile.

## Why the field is 12 km and not 4.6 km

The engine's far plane is 5 000 m. At 4 608 m across, the **edge of the terrain sat
inside the far plane** and was visible from a high orbit — the world visibly
ended, and it read as a cut-off diorama rather than as a bounded set.

At 12 km the edge is beyond the far plane and behind the fog, so the horizon is
ridge after ridge and nothing announces where the geometry stops.

Two things scale together with the size, and both have to:

- **`segments`** rises to hold ~20.5 m per vertex. Growing the field without more
  subdivisions is not a bigger world, it is a blurrier one.
- **Relief (`peakMetres`)** rises from 340 m to ~900 m. This one is easy to forget
  and it matters more than it looks: 340 m of mountains spread over 12 km is a
  single gentle swell, and the whole thing reads flat and small. Proportion is
  what sells scale.

**The shot distances do not scale — deliberately.** They used to, which quietly
made the field-size knob useless: growing the terrain dragged the camera path
outward by the same factor, so every orbit always occupied the same proportion of
the field. There was never any room beside the flight, which is exactly why the sky
islands had to be stacked *above* the camera's ceiling — permanently out of reach.
Absolute shot distances let the field grow around a camera path that stays put:
more world, more room, and an edge far enough out that fog can do its job. (The
`streamed` and `world` stages still scale — see below.)

## The hard edge, and why fog is the fix and the far plane is not

The field is a finite mesh, so it has an edge, and the edge is terrain at the full
rim height. At a 4.6 km field that edge sat at 6.1 km from the origin and was
therefore *outside* the 5 km far plane — invisible, by accident. Raising the far
plane to track the field (2.4×) moved the clip to 29.5 km, which hides nothing, and
the world's silhouette appeared as a hard cut against the sky.

The far plane cannot solve it: the shots orbit at a radius comparable to the field
radius, so any clip plane far enough to matter is also far enough to expose the
edge. Fog can. The densities per shot are 0.00026 – 0.0006 (`FogExp2`, so the
attenuation is `1 − e^−(d·ρ)²`), and at the default field the far rim sits ~8.3 km
from the camera:

```
0.00035 · 8284 m → 99.98 % fogged      total invisibility
0.00026 · 8284 m → 99.04 % fogged      the clearest shot, still invisible
0.00026 · 4004 m → 66 %  fogged       the NEAR rim, a haze line, not a cut
```

So the horizon reads as haze rather than as a boundary, and **raising the far plane
again would undo that**. The shot table's comment block says the same thing, because
the next person to see a hard edge will reach for the clip plane first.

A size that would need more than 256 MB of vertex data is refused with the
estimate rather than attempted. At 49 km held to the default detail the mesh alone
wants ~500 MB, and the tab does not survive finding out the hard way. That refusal
is also the answer to "how big can the map get": **24 km is comfortable, 49 km is
where one mesh stops being an option** — which is the terrain chunk pipeline's
reason to exist, stated by measurement instead of opinion.

## Why there is a GPU timer in here

`GameLoop` measures `lastRenderMs` as the wall time around the render callbacks.
That is the time to **submit** GL commands — WebGL is asynchronous, so
`renderer.render()` returns before anything has been drawn. The number stays
around 0.4 ms no matter how much geometry is on screen.

That produces a frame budget that does not add up. A measured 2.4 ms of CPU work
with frames arriving 32 ms apart means ~30 ms per frame is being spent where the
engine cannot see it: the browser waiting for the GPU. And because `fps` is the
`requestAnimationFrame` rate, which is pinned to vsync, **"30 fps" is identical
for a GPU-bound machine, a CPU-bound one, and an idle one** — three worlds with
three opposite responses.

`GpuTimer` (`client/src/2-systems/render/GpuTimer.ts`) uses
`EXT_disjoint_timer_query_webgl2` to ask the GPU directly. It is bracketed around
the outermost render pass in both `Renderer.render()` and
`PS1RenderingPipeline.render()`, because the pipeline issues several `render()`
calls per frame and timing only the world pass would describe nothing useful.

Which of those two is live is not obvious: the running loop is `onRender()` in
`EngineBootstrapCore`, which branches internally between the two. Instrumenting
`Renderer.render()` alone measures nothing in a Crunchy-modern boot, and the
symptom is a permanently empty readout rather than an error.

`GpuTimer` also had a **deadlock** that looked exactly like a driver that returns
nothing: `beginFrame()` returned early when a query was still in flight, *before*
`harvest()` ran. The query was never polled, `inFlight` never cleared, and the
harvest path was unreachable forever. "Zero samples with a zero lost count" is the
signature of that bug and is reported separately from "zero samples, all queries
dropped", which is what a genuinely busy GPU looks like.

The HUD now reads:

```
  31 fps    frame 2.36 ms
  GPU 28.40 ms    ceiling 35 fps
  GPU-bound — 86 % of the frame is GPU
  cpu update 1.98 ms    submit 0.38 ms
```

`ceiling` is `1000 / gpuMs` — frames per second the hardware could sustain,
independent of the display. That is what a frame counter can never tell you, and
it is why no unthrottled benchmark loop was needed.

The verdict is decided by **duty cycle**, not by a ceiling comparison. Asking
"is the GPU's ceiling below the observed frame rate?" gets it exactly backwards: a
GPU-bound frame lands at `min(refresh, ceiling)`, so its ceiling sits *above* what
was observed. A measured 38.94 ms at 22 fps was reported as "vsync-bound, headroom
to spare" — the one conclusion those two numbers cannot support. So it is asked in
the time domain instead: `gpuMs / framePeriod`, with a threshold of 0.6. The zone
around 0.6 is genuinely ambiguous, and a verdict that flips between readings every
few frames is worse than one that says "close".

**31 fps on an empty menu and 31 fps at 214 000 triangles is the same number.** A
frame counter pinned to vsync cannot tell a GPU-bound machine from an idle one, and
that is the entire reason the timer is in this demo.

If the extension is missing (software renderer, headless GPU) the HUD says
`GPU n/a — <reason>` rather than inventing a number. `GPU_DISJOINT_EXT` samples
are counted and discarded rather than averaged, because they mean "the GPU was
busy with another context", not "the frame was fast".

## Sky islands — why they sit BESIDE the flight, not above it

`I` / `U` steps the island count. Each island is a flat-topped dome (`√(1−r²)`, so
the middle is genuinely standable and the edge rolls off) over a ragged stalactite
that reaches `0.92 × radius` below its placement altitude. One `InstancedMesh` for
all of them: **one draw call** while the triangle count moves freely, which is the
contrast the single-mesh terrain cannot make with itself. 2 280 triangles each at
the default 24 segments, counted exactly rather than rounded — a triangle count
that disagrees with the submission is a measurement error with a confident face on
it.

The arrangement is an **annulus outside the widest orbit**, at an altitude band the
camera crosses:

```
innerRadius = maxOrbit + islandRadiusMax + 400 m      // never relaxed
altitudeMin = lowest camera point + 60 m
altitudeMax = altitudeMin + 900 m
```

`maxOrbit` (2 140 m) is read from the shot definitions, and the altitude from the
**baked tracks** — after the terrain clamp has lifted them over ridges. So retune a
shot, add a seventh, or change the clamp, and the islands move themselves.

Three arrangements got this wrong before the current one, and the reasons are the
useful part:

- **No arrangement at all.** A fixed altitude band scaled with the world, which at
  a 12 km field put it at 1013–4000 m while the camera flew at ~1480 m — *inside*
  it. Ninety obstacles, not ninety islands.
- **A ceiling above the flight.** Guaranteed no collision, and permanently
  unreachable. That is not what a sky island is for.
- **A ceiling *fallback* for small fields.** When the annulus did not fit inside a
  4.6 km field, the inner radius was set to **zero** — which is the one thing the
  annulus exists to prevent. "Does not fit" meant "in the flight path".

There is no fallback now, on purpose. The field's edge is a **terrain** edge, hidden
by fog — not a boundary of space, so an island 500 m beyond the last ridge is a
landmark on the horizon rather than a mistake. Collision safety is not traded away
for tidiness, and `spreadMetres` is widened when needed so the annulus always has
an outer half to spread into.

Island radius grows as the **square root** of world scale, not linearly. Linear
growth turned them into 1.6 km ceilings at eye level — architecture, not scenery.

## The flock

`V` / `Y`: 0 → 1 000 → 5 000 → 12 000 → 25 000 → 60 000 birds, starting at 5 000.
One draw call, 10 triangles each, and the per-instance matrix rewrite is measured
separately as `cpu … ms` — at 25 000 birds it is several milliseconds of main-thread
work, and without its own number it just appears as an unexplained rise in
`cpu update`.

The first step after zero used to be 500, and 500 birds over a multi-kilometre disc
is a handful of specks: the mode read as broken rather than as small.

The flock is spread over a disc the size of the **widest authored orbit** — 4.3 km
across — and not over the field. Scaling that disc with the world was
self-defeating: the wider the field grew, the further the birds were spread and the
more of them sat outside the frame in every shot.

The flock flies **below** the islands, in the band the camera occupies, so it
shares the frame with the terrain instead of sitting behind it.

It is **not** boids. Real boids compare every agent to every neighbour: at 25 000
that is 400 million pair tests per frame, about four seconds of CPU, which would
measure the simulation rather than the renderer. Each agent instead flies a
deterministic Lissajous loop around a seed-derived home, and the flock looks
coherent because the loops share an altitude band and a common heading bias. A
deliberate cheat, documented rather than hidden.

## The free camera (`G`)

`G` hands the camera over. Arrow keys to move, `PageUp`/`PageDown` to climb and
descend, mouse to look under pointer lock, `Shift` to sprint, wheel from 4 to
400 m/s. `G` again hands it back **at the current point of the current shot**, and
`Esc` ends the whole demo.

The vertical keys exist because the arrows were already taken (up/down are forward
and back), which left the islands — the one thing in this scene worth flying to —
reachable only by pitching the mouse at the sky. They are `PageUp`/`PageDown`
rather than letters because they sit outside the letter namespace entirely, and
vertical motion is along **world** up: climbing while looking at the horizon
rises, and tilting up and pressing forward still flies forward.

### Why arrows and not WASD

The first version used WASD. It felt natural in isolation and was wrong in
context: `C` is the engine's collision toggle and `M` its object editor, and both
handlers still received the keystroke.

**`preventDefault()` stops the BROWSER acting on a key — quick-find, tab switching,
a stray `/`. It does not stop another JavaScript listener from receiving the same
event.** So it cannot fix a binding collision, and it cannot suppress the engine's
own hotkeys: pressing `M` with the demo running called `preventDefault()`, the
fly-through camera came up, *and* the object editor opened on top of it.

`stopImmediatePropagation()` would help, and only if the demo's listener runs
first — which depends on registration order the demo does not control, since it is
built by the main menu long after the engine registers its own.

So the only reliable fix is not to collide. Arrows stay out of the letter
namespace entirely and are never bound by an action system that wants a printable
character.

### Known engine-owned keys

Checked before adding a binding. **This list is not complete** — it is what the
engine's own footer and panel headers have been observed to advertise. Anything in
the demo's table that is not here has not been verified as free, only unchecked.

| Key | Engine action |
| --- | --- |
| `F1` | main menu |
| `F2` | control tower |
| `F3` | debug overlay |
| `P` | Editor / Play |
| `M` | object editor |

`F9` is deliberately free and belongs to this system.

### Three things it gets right

- **Key release is tracked by `event.code`, not `event.key`.** `key` is
  layout-dependent and a modifier changes the character between press and release,
  so a hold/release pair tracked by character breaks as soon as Shift is involved.
- **Releasing the pointer releases the keys.** Held flags with no way to clear them
  are how a free camera ends up flying into the ground forever after Escape.
- **Leaving hands the camera back at the current point of the current shot**, not
  wherever the user wandered. The shot list keeps advancing underneath while the
  free camera is active, so resuming does not rewind the reel.

Its delta is wall-clock, because the demo freezes the simulation and a camera
driven by the simulation's clock would freeze with it.

## Island dwellers (`K`)

Figures walking the tops of the sky islands: 2.2 m tall, default **256**.

256 is not a guess — it is the budget `FrontierCrowdSystem` is actually built
around (a 256-actor flat `Int32Array` broadphase, a 24 m vision cap, 13.8 KB of
buffers for the process lifetime). It is the one figure in this codebase that was
designed against rather than estimated, and it gives the eye a scale reference:
2 m figures on a 200 m island. `K` steps the count so the ladder above that budget
finds where *this* breaks, which is a different question from where the frontier
one does.

Each walker's position comes from `SkyIslandField.topPointAt`, which samples the
island's real height function. A fixed offset above the placement altitude would
leave them hovering over the dome on one side and buried in it on the other — the
same class of bug the frontier spawner documents about mobs seating themselves at
one spawner altitude instead of sampling terrain. Facing is derived from a point
further along the same circle, sampled from the surface, so figures stay aligned to
the island's tilt instead of standing upright on a slope.

The dweller group is a **child of the island group**, so it inherits the origin
rebase for free. A second group would have been a second place to forget the
floating-origin conversion, and the symptom of forgetting it is an archipelago that
slides away from its own inhabitants.

`?near=<metres>` wins outright over the weapon check. It has to: "is a viewmodel
occupied" is too blunt in every boot path — something is often mounted in an
editor session even with no weapon on screen, which silently pinned the far plane
at 10 km on a 12 km field. Clipping the back of a weapon's grip is cosmetic in a
tech demo; a world that ends in mid-air is structural.

## The streamed stage — and the number that justifies it

`W` cycles the terrain through three stages. The middle one is the engine's real
frontier:

| Stage | What it is |
| --- | --- |
| `showcase` | The whole field as **one** mesh. 4M triangles, 1 draw call, 38.94 ms. |
| `streamed` | A bounded window of an **unbounded** world, via `TerrainChunkScheduler`. |
| `world` | Whatever world is loaded, for comparison. |

At 49 km the single mesh needs ~530 MB of vertex data and does not fit at all.
Streaming spends a **bounded** amount, because residency is decided by the load
horizon and not by the world size:

```
streamed: 41/128 sectors resident · 118k tris · horizon 12.3 km · +3/-2
```

A 49 km world and a 500 km world have the same resident set. That inversion is the
entire point of the pipeline.

### Five things that assembly got wrong first

**The residency policy compared metres to sector indices.**
`TerrainResidencyPolicy.plan()` was handed the observer's position in **metres** and
compared it against candidate **sector indices**. At the origin the two number
systems happen to agree, so it looked correct; one metre from the origin the
comparison is meaningless, the admitted set empties, and the world goes black.

It survived so long because the **floating origin keeps the observer near render
zero** — with a bound origin the camera is re-based into the band width, so a sector
index and a metre count are the same order of magnitude and the error is
unobservable. It only bites where the origin is *not* tracking the camera: `?rebase=0`,
a debug camera at world coordinates, the first frame after a rebind. "Works whenever
the origin is working" is not "works".

The self-test could not see it for the same reason — every residency case was
written at the origin, where the missing conversion gives the right answer by
coincidence. Pinned by `TerrainChunkChurn.test.ts` (walks the observer across sector
boundaries and at 40, −25) and by a self-test case at 500 km.

**The eviction key buffer was sized from the store's current size.** The scheduler
allocates one array for the resident keys and hands it to the store every frame
without slicing — correct, and the reason there is no per-frame allocation. It was
sized `store.size + 64`, and at construction the store holds **zero** chunks, so the
buffer was sized for nothing. `residentKeysInto` truncates silently, so every key
past the end never reached the eviction pass and those chunks were never released.
The symptom would be a pool that slowly stops giving slots back — blamed on the
pool. The store now exposes `capacity` and the buffer is sized from that.

Its neighbour is the same class: the array is reused for the process's life and the
resident count goes **down** as well as up, so entries between the new count and the
old high-water mark still held keys of chunks released since. The policy's contract
is "`-1` means padding", and the padding has to actually be padding.

**The index range was fixed at the finest tier.** `TerrainChunkPool` sizes one index
array for the 32×32 tier and returns its full span for *every* LOD, because it has
no per-tier index offset. A coarse chunk therefore referenced up to 31² vertices
that belong to the **next** chunk's data in the shared buffer — garbage triangles
spilling out of every chunk in the outer ring. Fixed in `TerrainChunkRenderer` by
deriving the count from the chunk's own resolution (`count = resolution²`), the
same source `fillChunk` uses, so the two cannot disagree.

**The heightfield was normalised over the field size.** The showcase field maps its
raw noise against a min/max measured over its own window, so a window smaller than
the streamed view would clamp everything beyond it to the window's extremes — a
plateau at exactly the peak, running to the horizon. The streamed stage measures
over **24 km**, comfortably past the 12 288 m horizon.

**`near`/`far` do scale with the streamed stage — deliberately.** It was excluded
at first on the argument that an unbounded WORLD means the draw distance is none of
this system's business. That does not survive contact with the code: what has to
fit inside the clip plane is the furthest **resident sector**, and residency is a
function of the load horizon (12 288 m), not of the world. So `streamed` gets the
same field-driven widening as `showcase`, and only `world` inherits whatever
projection the loaded world already had.

### What the streamed terrain looks like

Shaded per-vertex, from **the same palette** the single-mesh showcase uses
(`terrainColor` is exported from `ShowcaseLandscape` for exactly this — two stages
that are meant to be visually comparable must not disagree about what a mountain
looks like). Getting there meant widening the pool's interleaved vertex layout from
10 floats to 13:

```
position(3) + normal(3) + uv(2) + ao(1) + material(1) + colour(3)
```

That constant lives in `TerrainChunkPool` and is mirrored in
`TerrainChunkRenderer` as `STRIDE`. They **cannot** share one — the pool is
deliberately free of three.js — so forgetting the second is not a type error. It is
every chunk silently rendering nothing, because the attributes end up interleaved
at the wrong pitch.

Its resolution is coarser than the showcase's by construction: the pool's finest
tier is 32 quads per 4096 m sector, i.e. **128 m per quad**. At 49 km that is
comparable to the single mesh's coarse detail; at 12 km it is visibly softer. The
streaming system is built for large fields, and that is its honest edge.

## The benchmark (`Shift+B` geometry, `Shift+J` post-processing)

Two ladders, one state machine. Each rung gets 45 warmup frames (the rebuild takes
seconds and must not be counted) and 150 sampled frames, and the **median** is
reported. The whole plan — which rungs will run, which will be skipped, and why —
is printed **before** the first rung, because a ladder that reveals itself one rung
at a time is indistinguishable from one that has stalled.

```
[Sweep] will run (8): floor → 12 km default → 1.5x → 2x → 3x detail → instances → 24 km coarse → 24 km default
[Sweep] will SKIP (1): 49 km default detail
```

### Generation was the limit, not the GPU

The ladder stopped at 2.9 M triangles and never reached the limit. Not because
the guard stopped it, but because the rebuild was too slow to finish: the height
field was sampled **five times per vertex** — the height plus four for the slope —
so 1 800 segments meant 16 M noise evaluations and the rung never completed in a
usable time. The comment called it "trivial next to the displacement"; it was the
dominant cost, five times over.

A height cache with one quad of slack around the grid turns five evaluations per
vertex into one. The ladder now reaches 6.5 M triangles in a single draw call,
which is the measurement the whole exercise was for.

### The camera is held still, and that is deliberate

Every rung rebuilds the geometry, and a rebuild resets the shot to its start — so
with the shot also running, the camera lurched back roughly every rung. It looked
like the level-build system yanking the view around.

Holding the camera fixes the symptom *and* improves the measurement. If the shot
keeps running, one rung is measured looking across a valley and the next looking
into a wall, and the difference between the two numbers is then partly viewpoint
and partly geometry — the one thing a benchmark must not be. Frozen, every rung
sees the same view and the deltas are attributable.

The HUD says `CAMERA HELD` and the notes line names the progress it is held at,
because a frozen camera with no explanation looks like a hang.

The interactive field-size knob still restarts the shot. There you *want* to see it
from the beginning with the new terrain.

Two ladders, one state machine. `Shift+B` walks geometry; `Shift+J` walks the
post-processing pipeline with the scene held fixed so each effect's cost is
attributable. Each rung gets 45 warmup frames (the rebuild takes hundreds of
milliseconds and must not be counted) and 150 sampled frames, and the **median** is
reported — a mean would be dragged around by the one frame where the browser did
something else entirely.

```
[B] 12 km default:            721k tris ·  6 draws · GPU  8.40 ms · ceiling 119 fps
[B] 24 km default detail:    2.88M tris ·  6 draws · GPU 26.10 ms · ceiling  38 fps
[B] 49 km default detail:                        SKIPPED — 530 MB exceeds the 256 MB budget
[P] everything off (floor):                     GPU 21.10 ms
[P] + colour quantisation:                      GPU 22.40 ms
[P] SHIPPED (live config):                      GPU 29.46 ms
```

The `draws` column never moves on the geometry ladder. That is the finding: one
submission holding four million triangles is the limit, not the triangle count.

### Measured, not estimated

Every row below is from `EXT_disjoint_timer_query_webgl2` on the demo machine, not
from the byte estimator:

| Scene | Triangles | Draws | GPU | fps |
| --- | --- | --- | --- | --- |
| Main menu, empty | — | — | — | 31 |
| Fly-through, 214 k | 214 000 | 10 | — | 31 |
| 12 km field | 1.21 M | 12 | 29.46 ms | 27 |
| 24.6 km field | 4.00 M | 10 | 38.94 ms | 22 |

**~103 M triangles per second in ONE draw call.** The empty menu and the 214 k
scene both read 31 fps, which is the 30 Hz vsync signature and not a measurement of
anything — the GPU column is the only column that moved.

What the limit *is*: the size of a single submission. 4 M triangles in one call is
38.94 ms; the same triangles spread over streamed sectors stay inside a bounded
frame. That is the terrain chunk pipeline's reason to exist, stated by measurement
instead of opinion.

Each rung gets 45 warmup frames (the rebuild takes hundreds of milliseconds and
must not be counted) and 150 sampled frames, and the **median** is reported.

Rungs that would need more than `MAX_VERTEX_BYTES` (256 MB) of vertex and index
data are **skipped before they are built, and recorded as skipped**. The 49 km
field at the default detail level needs roughly 530 MB in one mesh; applying it
would take the GPU out with it and lose every other rung's results. The skip is
reported as the finding it is — a field that size cannot be one draw call.

The sweep measures **one draw call holding a large mesh**, which is what the
showcase is. That is also the argument for the terrain chunk pipeline, stated by
measurement instead of opinion.

## What you are looking at

**The showcase stage** (default) builds its own world: a ridged-fractal
heightfield over a 12 288 m square, a lake in the basin, a rim of peaks that keeps
the camera inside the landscape, instanced boulders and conifers, a water plane,
a field of sky islands and a flock. Seeded from a constant, so it is
byte-identical on every boot — which is the only way a screenshot or a frame-time
comparison means anything.

**The world stage** flies the identical shot list over whatever world is loaded,
using `TerrainHeightProvider` for its ground height. Because the engine's
floating origin shifts the *camera* rather than the geometry, the paths are
scaled to stay inside the active re-base band; with `?rebase=0` they run at full
scale. The HUD says so when the scaling is in effect.

## The six shots

| # | Shot | Character | Light |
| --- | --- | --- | --- |
| 1 | `ridge-run` | High pass over the outer rim, 95 m/s | Golden hour |
| 2 | `valley-descent` | Spiralling into the basin, lens widening | Dusk |
| 3 | `lake-skim` | 12 m above the water, maximum bank | High noon |
| 4 | `canyon-run` | Tight radius, hard banking, 88 m/s | Early morning |
| 5 | `mountain-pass` | Climbing back out through the far ridge | Blue hour |
| 6 | `orbit-reveal` | Slow high orbit, heaviest fog | Night |

Consecutive shots deliberately change the light as well as the path. A fly-through
that holds one lighting condition for two shots reads as one long shot.

Each shot runs roughly 17–37 seconds. That range is not arbitrary: the speed
envelope has a floor of `SHOT_MIN_SPEED_FRACTION` (0.18) rather than starting at
zero, because `advance()` steps by `envelope(u) · dt / length` — an envelope that
touches zero at `u = 0` is a fixed point the shot never leaves, and the camera
hangs motionless in the first frame forever with no error thrown.

**HUD:** Letterbox, shot title, progress bar, shot list, and live FPS / frame /
update / render time, draw calls, triangles, speed, FOV and camera position, plus
diagnostic lines (terrain clamp, floating-origin rebase count and band).

The draw-call and triangle counts cover **every pass of the frame**, not just the
3D world. `WebGLRenderer.info` is reset at the start of each `render()` call, and
the PS1 pipeline issues several per frame — world, viewmodel, 2D layers, then a
fullscreen composite quad. Read naively after a frame, `info` reports
`1 draw / 2 triangles`: the composite quad alone. The system therefore turns
`info.autoReset` off for the duration of the run and resets it once per frame in
the update phase, restoring the flag on exit.

Each shot is described by parameters rather than hand-placed waypoints: start
angle, sweep, radius and altitude profiles, speed, look-ahead, clearance floor,
roll gain, FOV range and an environment preset. That is what lets the same six
shots fly over two completely different terrains without either being
special-cased.

## Architecture

```
client/src/2-systems/render/cinematic/
  ShowcaseNoise.ts           pure deterministic value noise, fBm, ridged fBm, LCG
  ShowcaseLoad.ts            load knobs and byte/triangle estimates, three-free
  ShowcaseLandscape.ts       heightfield normalisation + terrain/water/rocks/trees
  FlythroughShots.ts         shot definitions, arc-length tracks, sampling
  FlythroughOverlay.ts       letterbox, shot list, GPU readout, key hints
  FlythroughCameraSystem.ts  camera drive, environment lerp, hotkeys, lifecycle
  FlythroughSweep.ts         GPU-measured load ladder (one state machine, 2 ladders)
  FlythroughKeymap.ts        the ONE binding table; HUD and menu panel render it
  PipelinePresets.ts         post-processing ladder
  SkyIslands.ts              flat top + stalactite underside, 1 InstancedMesh
  IslandDwellers.ts          figures patrolling the island tops
  Swarm.ts                   deterministic Lissajous flock, O(n)
  FreeCamera.ts              arrow-key free camera with a ground clamp
  StreamedTerrain.ts         chunk pool + store + policy + renderer + scheduler
  index.ts                   barrel

client/src/2-systems/render/
  GpuTimer.ts                EXT_disjoint_timer_query_webgl2, bracketed in both
                             render paths

client/src/4-runtime/runtime/flythrough/
  FlythroughCameraRuntime.ts FlythroughHost implementation + engine tick hook
  FlythroughProbe.ts         window.__flythroughProbe for the external harness

client/src/4-runtime/ui/MainMenuInfoPanel.ts   the menu's infotafel
client/src/4-runtime/ui/MainMenu.ts             menu entry, F9, camera-ownership guard
client/src/2-systems/render/Lights.ts          getSunAngles() (added for restore)

scripts/browser-harness.mjs    Playwright, reads the probe from outside the page
scripts/stress-test.mjs         honest runner; ends with exit 1, unlike the old gate
```

### Why there is a `FlythroughHost`

2-systems must not import 4-runtime — the dependency graph is unidirectional, and
`CameraStateAdapter` states the same about its injected state-manager provider. So
the camera system declares the engine capabilities it needs as an interface, and
`FlythroughCameraRuntime.ts` fulfils it from the `Engine` facade plus
`Lights` / `Fog` / `OriginRebaseSystem` / `TerrainHeightProvider`.

### Why the per-frame tick lives in 4-runtime

The camera must be final *before* the render that consumes it. A private
`requestAnimationFrame` would race the engine loop's own rAF — two callbacks on
the same frame in registration order — and the camera would be a frame behind on
some frames and not others. `onEngineUpdate` runs inside the engine tick,
immediately before the render callbacks.

### The floating-origin rule

`RenderOriginShift` subtracts the origin from the **camera only**. Geometry left
at world coordinates therefore drifts away from the camera by exactly the origin
once a re-base fires. The showcase group is re-based every frame to `-origin`,
which is the same conversion `TerrainChunkRenderer.applyOrigin` performs for
streamed chunks. This is not optional bookkeeping — without it the landscape
slides off to infinity on the first shot that crosses the band.

The origin used is the one the **render** will use, not the one that is current
when the update phase runs. `beginRenderFrame()` — and the `maybeRebaseFor()`
decision inside it — happens inside the render call, one phase *after* the
fly-through has positioned the group. Reading the current origin there left the
landscape one re-base behind for exactly one frame, which at 95 m/s against the
default 256 m band arrived every ~2.7 seconds and read as a hard full-screen
lurch. `getEffectiveRenderOrigin()` re-implements the band test (squared
distance, `>=`, matching the shifter on the boundary) and hands the update phase
the origin the render is about to adopt.

### Everything it touches, and how it gives it back

Camera transform · sun angles, colour and intensity · `castShadow` · ambient
colour and intensity · fog colour and density · sky gradient (the scene
background) · the camera-authority token · the input context.

All captured on `start()` and restored on `stop()`, in an order chosen so the
camera-state adapter records the *restored* transform rather than the cinematic
one. The showcase landscape is created on start and disposed on stop; nothing
else in the scene is touched.

## Adding a shot

Append to `SHOWCASE_SHOTS` in `FlythroughShots.ts`. Nothing else needs to change:
the track builder, the HUD shot list and the shot navigation all read from that
array.

Two rules that are easy to get wrong:

- `lookAhead` must stay below `0.5`. At or above it, the camera looks at or past
  the end of its own track and the shot stops being a shot.
- `terrainClearance` is a floor, not a target. The track builder lifts the path
  when the analytic curve would otherwise put it under the terrain; it does not
  redirect it horizontally, because a camera that wanders off its orbit to dodge
  one ridge is no longer the shot anybody designed. The HUD reports how far the
  clamp had to push — a shot that is constantly clamped is a terrain-scale
  problem, and it is reported rather than hidden.

## Tests

```
npm run type-check
npx vitest run test/render/ --config test/vitest.config.ts
```

The `--config` is not optional: without it `@engine/…` resolves as a bare package
and every import fails.

| File | Covers |
| --- | --- |
| `CinematicFlythrough.test.ts` | the pure modules: noise determinism and range, the ridged fold's closed form, arc-length monotonicity (against a linear-scan reference derived from the definition), the clearance and water floors, curvature sign, shot-definition consistency |
| `FlythroughSweep.test.ts` | the benchmark's bookkeeping with a fake host: warmup/sample/record boundaries, median-versus-mean, disjointed samples discarded rather than averaged, over-budget rungs skipped *before* they are built, `cancel()` inert, and the load estimates |
| `TerrainChunkStreaming.test.ts` | pool, store, residency policy, scheduler — and it is what actually **runs** the terrain self-tests, which used to sit in plain modules no runner ever loaded |
| `TerrainChunkRender.test.ts` | the per-LOD index range |
| `TerrainChunkChurn.test.ts` | attach/detach churn: the observer's own sector at every address from (0,0) to (40,−25), the resident set following across boundaries, steady state, no leaks, buffer reuse, capacity refusal, clean dispose |

One trap in that file is worth knowing before adding to it: `scheduler.plan` is the
**last** frame's plan, and a converged plan is empty *by design*. Two of its cases
read it after `settle()` and asserted the plan still wanted a chunk — a churn report
dressed as a residency check, failing against correct code. Assert on what the plan
asked across the whole settle window, and only on a cold pass: a warm address is
usually already resident at the right detail, and then the correct answer is silence.

The landscape builder and the camera system need a WebGL context and a booted
engine; asserting on those from a unit test would mean asserting on the mock.