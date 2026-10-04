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

**The shot is a HELD FRAME, not a tour.** It used to be six keys over 48 seconds
around the landmark — a screensaver. A sign-in form wants a held picture the way a
WoW login screen holds one, so the 48-second `LOGIN_SHOT` is gone and what is left is
a fixed pose in `LOGIN_POSE`: four numbers, ten lines above the write that uses them.
The camera sits 62 m out and 9 m up looking at the landmark's shaft at 24 m, FOV 44 —
low enough to read the shaft as tall, narrow enough to read as a portrait. One writer,
one transform, no clock. `update()` re-applies the *same* transform every tick, which
is idempotent and therefore cannot drift and cannot fight anybody.

**It follows the camera stage**, not the bootstrap. It builds itself when a menu screen
that wants the monolith takes the camera and tears itself down when anything else
does; see `FrontEndCameraStage` below.

### Who owns the camera: one mode, not a flag per writer

Three things wanted the one perspective camera before a match exists — the menu, the
vista, and the fly-through — and two of them also wanted `scene.fog` and
`scene.background`. It used to be solved with a flag per writer and every writer
testing every other writer:

```ts
// GONE. Three flags over one camera is three save/restore stacks racing over the
// same two globals, and the winner was whichever guard ran last.
if (!isFlythroughCameraActive() && !isLoginVistaDriving()) {
  this.startMenuCameraMotion();
}
```

That shape cannot express the request the screens actually make ("the main menu is a
static forward camera; the sign-in and host-match screens want a pillar"), because a
boolean can only answer *is somebody else already holding it*.

The replacement is `client/src/4-runtime/runtime/camera/FrontEndCameraStage.ts`: one
mode, `'menu' | 'vista' | 'flythrough' | 'game'`, and exactly one owner at a time.

* `wantsVistaBackdrop()` in `MainMenu` is the only place that answers "which picture
  does this screen want", and `renderCurrent()` calls it first, on every screen.
* `setFrontEndCameraMode()` notifies listeners **before** it returns, so an owner that
  is losing the camera has already restored what it took by the time the incoming
  owner writes. That ordering is why `applyScreenBackdrop()` is a method rather than
  an assignment scattered through the screens.
* `'game'` means "the player owns it". It is a real value, not `null`, because
  `if (owner === null) takeIt()` is exactly how a menu grabs the camera back during a
  live match.
* The menu's own shot is the orbit it always ran, **frozen at angle zero** — 3.8 m
  from the local player at chest height, looking at their chest — written once. No rAF
  loop, no wall clock, and no per-frame re-check of whether it is still allowed to
  exist.
* The fly-through claims the stage from its *start hook*, which the menu registers, so
  the lower-layer `FlythroughCameraSystem` never imports a `4-runtime` module.
* `PLAY_ACTIVE` hands the camera back, and that subscription lives in the stage rather
  than in the vista, so there is one thing driving front-end ownership.

Consequence, and it is the intended one: the vista is a backdrop for the sign-in
screen and for host match, and for nothing else.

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

It is a left-to-right gradient: opaque under the text column, thinning to a haze
on the right where the vista is the content. **It never reaches zero** — a gradient
ending fully transparent makes text on the right unreadable over a bright vista, and
legibility outranks maximal vista for a screen someone types a password into.

There are now **two** scrims and they switch in `setVistaBackdrop()`. The gradient is
for the screens that have the monolith behind them; the rest get a flat 93% fill,
because with no vista to reveal there is nothing for a gradient to do and the
character shot only ever lived in the left third anyway.

---

## The menu column is centred

The root style was `padding: 60px 0 60px 8vw` with `alignItems: flex-start`, which
looks deliberate and is not: it put the entire menu in the left eighth of a 16:9
window, with the sign-in controls nowhere near the monolith behind them. `alignItems`
on a column flex container is the cross axis, so centring the block is that one
property plus symmetric padding, and `justifyContent: center` on the content row
centres the primary column and the accessory panel as one group rather than letting
the column drift away from it.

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

## CONTINUE → the character sheet, and then hosting

The sign-in screen's `CONTINUE` used to be `hide(); _onOpenMultiplayer?.()` — straight
into the lobby browser. That is the wrong first question. A player who has not made a
character yet cannot meaningfully pick a server, because the character is what they
are bringing to it.

So `CONTINUE` opens a `character` screen, and the flow ends in a host attempt with no
server list in between.

### It is a panel, and it reuses the sheet that already exists

The engine already has a character gate: `AureliaCharacterSelect`, opened by
`GameLaunchCoordinator` through the `openCharacterSelect` seam on the frontier launch
path. It is a good screen and it is the right gate for "I picked Aurelia Frontier from
the play menu". It is the wrong *shape* here, for one reason: it is a modal that owns
the whole viewport, and this screen is one screen of a menu that is still navigable.

`CharacterSheetPanel` is a mount point and two buttons. Everything else —
name, class, gender, the fifteen points, hardcore, the derived-stat preview,
persistence, validation — is `AureliaAttributeAllocator`, reused. A second sheet
would mean two writers of one storage key and two cancel paths, which is the
duplication that file's own header warns about.

(`AureliaCharacterCreationScreen.ts` — a second, 722-line, never-constructed
duplicate of the same form — was deleted rather than wired up.)

### The sheet commits BEFORE the host is called

Not as bookkeeping. `hostLobby` reads the stored sheet at join time and puts it in the
`HOST_GAME` payload, so hosting before the write sends the **previous** character and
drops the player into a frontier they did not pick. `hostCharacterFrontier()` commits,
applies the profile, hides the menu, and only then calls `onHostCharacter`.

`playerName` is `profile.name`. That was a real gap: the sheet's name was written to
storage and read by nothing, so a hosted frontier listed its host as `Host_a3f1`
beside a character called Vaelen.

### Gender is profile state with a visible consequence

`ICharacterProfile` gained `gender`, and the save format went to **v2**. A v1 sheet is
*migrated*, not discarded: everything the player chose is carried across and the one
new field gets `neutral`, which is the silhouette the avatar already draws. Refusing
to migrate would cost a player's name, class and fifteen spent points over a field
they never had.

`CHARACTER_GENDER_SILHOUETTE` is proportion only — `scaleX`/`scaleY` inside the clamps
`AvatarBuilder` already enforces, and already on the server's
`sanitizePlayerAppearancePayload` allow-list. Nothing new is drawn and nothing new has
to be whitelisted. A gender you cannot see is not a choice.

The archetype half is deliberately **not** written to appearance state here:
`MenuIdentitySystem.applyArchetypeSelection()` owns the appearance that class implies,
and two writers of one path is the exact "last one ran wins" bug the camera work just
removed.

---

## Tests

```
npx vitest run test/render/CameraShots.test.ts test/render/FrontEndCameraStage.test.ts \
             test/render/CharacterProfile.test.ts test/client/engine/ui/MainMenu.test.ts \
             --config test/vitest.config.ts
npm run type-check
```

All headless. The ones that look excessive are excessive on purpose: each is a bug the
design admits, and each was found by writing the design down.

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