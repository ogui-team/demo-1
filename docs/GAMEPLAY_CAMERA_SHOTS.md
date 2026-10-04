# Gameplay camera shots — and the login vista

Two things built on one idea: **a shot is data, and the camera is a consumer of data.**

The fly-through demo (`docs/CINEMATIC_FLYTHROUGH.md`) proved the idea and then hid
it inside a frame owner. This is the part that survives contact with a game.

---

## The problem the demo could not solve

The demo **owns the frame**:

| Demo | A gameplay camera needs |
|---|---|
| drives the camera from `onRender()` | driven by the game loop |
| advances on a **wall clock** | advances on the **game clock** |
| freezes the simulation (`setEngineTimeScale(0)`) | simulation keeps running |
| takes the camera **exclusively** | yields the instant the player presses a key |
| owns the HUD, the letterbox and the input | owns nothing the player can miss |

Every one of those is correct for a demo and wrong for a dialogue shot. A camera
driven from a wall clock keeps moving while the game is paused and runs at the wrong
speed under `setEngineTimeScale(0.5)` — which is most of why "the cutscene feels
off" is so hard to fix.

So none of it is reused. What is reused is underneath it.

---

## What already existed (and why it is the right seam)

`client/src/2-systems/camera/CameraStateAdapter.ts` already had the mechanism:

```ts
setPositionOffset(channel, {x,y,z})   // additive, metres, world space
setRotationOffset(channel, {x,y,z})   // additive radians: x=pitch y=yaw z=roll
setFovOffset(channel, degrees)        // additive
clearPositionOffset / clearRotationOffset / clearFovOffset
```

Several channels coexist and are summed. Screen shake is one today. Every setter
applies with `applyCamera(false)` — **which does not write the state store.**

That last detail is the whole reason this design:

* An **absolute** write (`applySnapshot`) publishes `camera.position.x` into the
  shared, replicated state. A dialogue camera doing that would be publishing a local
  presentation decision into the multiplayer authority — the exact bug class this
  codebase has already paid for twice (the frontier pack ran a *local* mob
  simulation next to the authoritative one; the local quest runtime credited kills
  the server was already counting).
* Offsets never touch it. So offsets are the mechanism for anything that decorates a
  player-driven camera, and the director below is only bookkeeping.

---

## The three new modules

```
client/src/2-systems/camera/shots/
  CinematicShot.ts   shot model, per-channel sampling, easing, blend weight
  ShotPlayer.ts      one shot, advanced by a delta the CALLER supplies
  CameraDirector.ts  shots → channels; clears every channel it writes
```

**Zero imports.** Not "few" — zero. It costs three typed numbers instead of
`THREE.Vector3`, and it buys three things:

* it runs in vitest with no DOM, no camera and no GL context, so the sampling maths
  is covered by real tests instead of by a console call;
* it cannot be tempted to touch the engine — every temptation this codebase has a
  name for lives in the file that imports things;
* nothing in it decides **when** it is sampled. The caller owns time, which is what
  makes the determinism inversion impossible to get wrong by accident.

### The one non-trivial decision: per-channel bracketing

A keyframe names only the channels it changes:

```ts
{ at: 0, positionOffset: POS(4) },
{ at: 2, fovOffset: -8 },        // says NOTHING about position
{ at: 4, positionOffset: POS(8) },
```

Sampling is therefore bracketed **per channel**, by the last key at or before `t`
that *specifies* that channel. Bracketing by keyframe pair — the obvious
implementation — snaps position to whatever the neighbouring key happens to say, so
a shot that animates only the FOV flings the camera somewhere nobody authored, and
it reads as a bug in the shot rather than in the sampler.

It also makes partial shots composable, which is what the director needs: a dialogue
shot can own framing while a separate channel owns a shockwave's roll, and neither
knows about the other.

### The invariant the director enforces

`CameraStateAdapter` re-applies **only when a setter is called**. Write an offset
once and it stays there. So:

> **Every channel the director writes, it clears.**

Not on finish — on stop, and on a shot that throws away its own player. Two bugs
found while writing the tests, both of which broke exactly that invariant:

1. `advance()` wrote each shot's sample *after* `player.advance()`, whose `onFinish`
   clears the channel — so the camera kept the last offset of a shot that had already
   ended. The same failure as a leak, reached from the other direction.
2. `onFinish ?? (() => this.stop(channel))` let a caller who supplied a callback
   silently take over the cleanup as well. It is now: clear first, then notify.

---

## The login vista

`client/src/4-runtime/runtime/login/LoginVista.ts`

A WoW-style login needs a world to look at. At that point in the boot there is
none: no terrain, no sky, no sun, a scene that renders as a flat clear colour behind
an opaque menu. So the backdrop cannot be "the game world, seen from far away" — it
has to be built, lit and fogged, and then **taken away again**.

It owns, and puts back:

* `scene.fog` — the game's own atmosphere (restored by object reference, because
  `initFog` creates a new `FogExp2` rather than mutating the existing one)
* the camera transform and FOV
* its own light rig
* six meshes that must not survive into gameplay

A vista that leaks any of them does not crash. It leaves the player with a slightly
wrong camera, slightly purple fog, or one stray hessian that follows them into the
frontier — the kind of bug reported as "the game feels off" and never traced back.

**It owns the camera directly**, rather than through a channel, because there is no
player-driven camera at a login screen: the offset base is whatever the state manager
last held, and a vista framed as "that, plus a bit" is not a vista.

**Size on purpose**: 1600 m, 96 segments (~18k triangles), 14 islands. It builds in
a few milliseconds. The demo's 900 m peaks at 12 km are cliffs at this scale, and a
login screen wants the *landmark* to be the tallest thing in frame.

**The shot** is six keys over 48 seconds, not a circle: low and far for the first
third so terrain fills the lower frame, rising and closing through the middle so the
landmark grows, wide again at the end. A constant-radius circle reads as a turntable
— technically a shot, visually a product photo. The loop is closed on purpose
(`0 === 48`); a shot whose last key does not match its first snaps once per cycle,
and a login screen that snaps once a minute is the one thing every visitor notices
and nobody can name.

**It stops itself** on `LIFECYCLE_CHANGED → PLAY_ACTIVE`. A backdrop whose teardown
the caller has to remember is a backdrop that eventually follows the player into the
game; making the failure mode "the vista never appears" rather than "the vista never
goes away" is the whole point.

### The landmark is a callback

```ts
readonly buildLandmark?: () => THREE.Object3D | null;
```

The engine has authored landmarks — an altar among them — and this deliberately does
not hardcode one: built-in prefabs are registered by the bootstrap, this module is
constructed independently of that, and a guessed prefab id couples the login screen
to content that can be renamed. Left unset, a procedural monolith with an emissive
core is used, so the screen is composed out of the box. Swapping the real altar in is
passing a different callback.

Emissive because the vista is dark and fogged: a self-lit shape is the cheapest
possible focal point, and it stops the anchor being a dark shape against a dark hill.

---

## The menu scrim

`MainMenuRenderer.applyRootStyle()` set `backgroundColor: rgba(6,11,22,0.88)` — 88%
opaque across the viewport. That is the right call only while there is nothing behind
the menu; with a real vista it hides 88% of it.

It is now a left-to-right gradient: opaque under the text column, thinning to a haze
on the right where the vista is the content. **It never reaches zero** — a gradient
ending fully transparent makes text on the right unreadable over a bright vista, and
legibility outranks maximal vista for a screen someone types a password into.

### It does NOT own the camera alone

This is the part that nearly shipped broken.

`MainMenu.startMenuCameraMotion()` already runs a camera loop from its own
`requestAnimationFrame`, and it saves and restores the camera, the background
colour and the fog around it. Its own comment names the hazard:

> Camera ownership is exclusive … two writers on one transform is not a blend — it
> is whichever one ran last, which flickers once per frame.

So the vista is a **third** writer, and `MainMenu.show()` now checks it exactly the
way it already checked the fly-through:

```ts
if (!isFlythroughCameraActive() && !isLoginVistaDriving()) {
  this.startMenuCameraMotion();
}
```

The two cameras are also at opposite ends of the scale, which is what makes the
collision obvious once seen. The menu's orbit is **3.8 m from the player at chest
height** — a character showcase, correct for a menu with a character in it. The
vista is at 300 m and 62° FOV looking at a landmark. Two of those per frame is not a
blend, it is a strobe between a character portrait and a mountain.

`isLoginVistaDriving()` is a module-level flag rather than an instance method
because the menu holds no handle on the vista: it is constructed in the bootstrap
and lives as scenery. The flag is set **before** the first camera write and cleared
**after** the restore, so a menu that asks mid-teardown cannot start an orbit that
`restoreState()` then overwrites.

Consequence, and it is the intended one: from boot until the first `PLAY_ACTIVE`
the vista owns the camera, and the menu's orbit takes over again afterwards — for
the menus where there actually is a character to look at.

---

## PLAY ONLINE → sign in

`MainMenu.buildRootMenu()` previously did `hide(); _onOpenMultiplayer?.()` in one
line. That left the sign-in step nowhere to live: any panel it mounted would be
torn down by the very `hide()` that opened it.

Now it goes to a `login` screen which mounts the existing `AuthHudPanel`
(Google / Discord / Guest / Logout) as its accessory panel, with `CONTINUE` and
`← Back`. The panel is built on first visit and cached — it starts a 1 s auth
binding poll in its constructor, so rebuilding per visit would leak a timer per
visit.

**CONTINUE is a button, not a reaction to auth succeeding.** The panel binds its
auth service lazily by polling, so "the moment sign-in completed" is not observable
from the menu without a second subscription to the same manager. Guessing at that
moment is how you launch a multiplayer session as an anonymous guest because a
snapshot arrived one frame after the click. One extra key press, and no coupling to
when the OAuth round trip lands.

### The panel sits at the bottom, not in the accessory column

`MainMenuRenderer` has **three** mounting points: the right-hand accessory column,
and — new — a bottom-centre host.

The accessory column was the wrong place and it showed. That column is a 480px
vertical stack sized for reference panels, so a sign-in form mounted there read as a
debug panel: four chunky buttons in a 2x2 grid, in a box, in the corner. Account
controls belong under the art, centred, in one row, which is where the eye lands
after reading the logo.

So the panel moves to the bottom host and switches to `setWideLayout(true)` — one row
of four, the panel sized to its content, the title hidden because the screen already
says SIGN IN. `setWideLayout` is reversible rather than a second code path: one flag,
two column counts, because the same panel is also mounted outside the login screen.

Two details that are not cosmetic:

* The bottom host is `pointerEvents: none` and `setBottomPanel` re-enables them on
  the mounted element. An invisible 920px band across the bottom of the screen would
  otherwise swallow clicks aimed at the menu behind it.
* `renderCurrent()` calls `clearBottomPanel()` **first, unconditionally**, and the
  login screen re-sets it. Clearing it per branch would be four more places to
  forget, and the failure is sticky and silent: a login panel floating under the
  settings screen with nobody owning it.

---

## Tests

```
npx vitest run test/render/CameraShots.test.ts --config test/vitest.config.ts
npm run type-check
```

31 cases, all headless. The ones that look excessive are excessive on purpose: each
is a bug the design admits, and each was found by writing the design down.

Two worth knowing before adding to them:

* **`scheduler.plan`-style traps don't exist here, but the equivalent does:** assert
  the *order* of the sink calls, not that a call happened. A "contains" assertion
  passes happily when the cleanup ran and then something re-dirtied the channel.
* **Signed zero is not cosmetic.** `-8 * 0` is `-0`, and `-0` travels into the
  adapter's Euler composition where `Math.atan2(-0, x)` is `-0` and out into anything
  comparing with `Object.is`. Zeros are normalised where the weight is applied.

---

## Next: the dialogue shot

Everything it needs now exists. What it adds:

1. a shot whose position is computed from two live positions (player, NPC) per frame
   rather than from static keyframes — the shot model already supports this, the
   *builder* does not;
2. subtitles and dialogue state, which the camera must **not** own;
3. interruption: `director.release(channel)` hands the camera back mid-shot and the
   player resumes where it was, which is the case `release()` was written for;
4. the ViewModel: a close two-shot plus a mounted weapon clips. Lower the viewmodel
   and re-project through `ProjectionPolicy` rather than poking `camera.fov`.