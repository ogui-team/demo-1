# Session handover — 2026-11-01 — the 52 action games reach the main menu

## What "latest changes" were

`main` was four commits behind its own local tip and **twenty commits behind**
`feat/terrain-chunking-budgets`. The 52-game minigame tree, the harness and the
registry all lived on that branch only. `main` did not contain the directory at
all.

Merged `feat/terrain-chunking-budgets` into `main` as a **fast-forward**
(`bffdd167..9c53b334`, 20 commits, 375 files). `main` is now the integration
tip.

## What was actually broken

The games existed. Nothing constructed them.

| Symptom | What looked right | What was wrong |
|---|---|---|
| The menu listed "52 classic minigames" and every selection raised an alert | 52 game files, a `MinigameHarness`, a `MinigameRegistry`, four quadrant manifests, passing registry tests | `MinigameHarness` had **no construction site** and `ALL_ACTION_52_GAMES` had **no importer**. "Constructed" was not even reached; the menu owned a third, hand-written copy of the catalogue |
| Half the catalogue could never resolve by its own id | Every manifest declared `q2_*` / `q3_*` ids, and every Q2 and Q3 **instance** declared `q1_*` | 26 of 52 games were authored with the wrong quadrant prefix. Two owners of one mapping, both internally plausible, so nothing failed until a lookup |

Smaller members of the same family, fixed in the same pass:

- The menu's hand-written catalogue had **51** entries (no Cheetahmen) while the
  screen printed "52 games".
- The browser appended a fresh full-screen overlay **per page** and never removed
  the previous one, so paging left a stack of overlays and `Close` hid only the
  top. `Close` also hid the whole menu renderer instead of the overlay.
- The manifest shape itself was the defect: `Q*_GAMES[i]` beside `Q*_GAME_IDS[i]`
  is two owners of one mapping. Manifests now carry one record per game
  (`{ id, label, create }`) and **derive** their id list.

## The fix

- `MinigameCatalogueEntry` / `MinigameQuadrant` in
  `client/src/2-systems/minigames/types.ts`.
- Four manifests rewritten to one record per game; `Q*_GAME_IDS` derived.
- `ALL_ACTION_52_GAMES.ts` is the single owner: `MINIGAME_QUADRANTS` (Q1–Q4 +
  Cheetahmen flagship), the flat 52 list derived from them, and
  `createAction52Registry()`.
- `MainMenu.ts`: browser derives every card from that catalogue, paging replaces
  its own overlay, and selecting a card starts a **real ticked harness session**
  anchored to the menu pose and framed from the game's measured bounds. `ESC`,
  `hide()` and `destroy()` all stand the session down.

## Evidence

```
npm run type-check                 # server + client: clean
npm run validate:architecture      # layers 0 violations, leakage ratchet respected,
                                   # doctrine OK, zero-alloc OK
npx vitest run ... test/client/minigames \
  test/client/engine/ui/MainMenu.test.ts \
  test/client/engine/ui/MainMenu.minigames.test.ts
                                   # 5 files, 57 tests passed
```

Mutation-checked (the guards can fail):

| Mutation | Result |
|---|---|
| One Q2 game restored to its `q1_` id | `Action52Catalogue` fails 2 — `expected 'q1_chill_out' to be 'q2_chill_out'` |
| `_renderMinigameBrowserPage` stops removing the previous overlay | `MainMenu.minigames` fails the paging case |
| `hide()` stops calling `_teardownMinigame()` | `MainMenu.minigames` fails the teardown case |

`Action52Catalogue.test.ts` also sets up, ticks and disposes **all 52 games**,
asserting each container is empty afterwards — so the disposal claim is measured,
not assumed.

## Worktrees: superseded, not merged

Six worktrees sit at `9bd3a0f8` (24 behind `main`) with uncommitted work:

| Worktree | Uncommitted |
|---|---|
| `feature-minigames-q1` | its own Q1 implementation (`01_FireBreathers.ts` scheme) |
| `feature-minigames-q3` | its own Q3 implementation |
| `heady-parrotfish` | its own Q2 implementation (`q2-14-chill-out.ts` scheme) |
| `leaf-mammal` | its own Q1 + a menu launch prototype |
| `feature-minigames-q2` | one bootstrap guard (unrelated: does not clobber an active session when seeding `drift_bomb_classic`) |
| `hail-feast` | clean |

These are **parallel drafts of the same quadrants**, each with a different file
naming scheme. They were not merged: the committed tree already contains a
complete, tested Q1–Q4 + Cheetahmen set, and merging a second implementation of
one quadrant would create exactly the two-owners-of-one-mapping shape this
session removed. `leaf-mammal`'s launch prototype was the useful part and its
approach is reflected in the shipped `_launchMinigame`, rewritten against the
real harness API.

They were left in place — deleting uncommitted work is not a call this session
should make. Recommended: confirm the owners are done, then remove each worktree
and branch. The `feature-minigames-q2` bootstrap guard is a one-line candidate
worth porting separately if that bug is still live.

## Remaining

`main` is **24 commits ahead of `origin/main`** (4 pre-existing + 20 merged).
Nothing was pushed. Pushing is the only step left for the games to exist on the
remote.

---

## Follow-up: the games still did not load, and the test could not see it

The wiring above was correct and every test passed, but opening the menu in a
real browser showed the browser was not reachable. Two separate defects, both
invisible to `happy-dom`, both found by driving Chromium.

### 1. The browser rendered UNDER the menu (the blocking one)

`_renderMinigameBrowserPage` set `container.style.zIndex = '1000'`. The menu
root is `OGUI.zMenu` (9000) and paints an opaque scrim across the whole
viewport, so the entire browser - header, pager and all 52 cards - was painted
behind the menu. `elementFromPoint` at a card's centre returned the scrim, so a
pointer press never reached a card. The suite's `card.click()` dispatches
straight to the listener and cannot see stacking, which is why 5 green tests
sat on top of a feature nobody could use.

Fixed by deriving the layer from its owner instead of a literal:
`String(OGUI.zDialog)` (9500), the menu's own "modal above the menu" token.

### 2. The browser was not modal for the keyboard

`_attachKeyboard`'s handler did not know the browser existed. With the overlay
open, ArrowDown moved a selection nobody could see and Enter launched whatever
was highlighted underneath; Escape hit `goRoot()`/`hide()` rather than closing
the browser. Guarded at the top of the handler: browser open -> Escape closes
it, every other key is ignored.

### 3. The "press ESC" line was written to a hidden menu

`renderer.setFooter()` writes into `#cs-main-menu`, which is `display:none` for
the whole minigame session. A player who did not already know the key had no
visible way out. `#minigame-hint` is now a real element in `document.body`,
removed by `_teardownMinigame()`.

### Evidence (real Chromium against `npm --prefix client run dev`)

- 52/52 catalogue games: real pointer click on the card -> overlay removed, menu
  hidden, footer set, `ESC` -> menu back, stage torn down. 0 page errors.
- `hitIsCard: true` at a card's centre; overlay computed z-index `9500`.
- Three games screenshotted 900 ms apart: frames differ, so the harness is
  being ticked, not just constructed.
- `npm run type-check` clean, `validate:architecture` 0 violations, doctrine OK,
  `MainMenu.minigames.test.ts` + `Action52Catalogue.test.ts` 38 tests pass.
- The two new guards are mutation-checked: restoring `zIndex = '1000'` fails
  "sits above the menu chrome"; removing the modal guard fails "does not let the
  menu answer keys behind the open browser".

### Known, NOT fixed (pre-existing, unrelated to minigames)

The fixed `LATEST UPDATES` panel (`MainMenuRenderer.applyUpdatesBelowStyle`,
`bottom: 52px`, centred) overlaps the last two root-menu rows at 720p: it sits
on top of MINIGAMES and EXIT / RELOAD and swallows their pointer events. The
menu is still fully usable by keyboard, and the minimigames browser is above
everything, so the 52-game path is unaffected - but a mouse player cannot click
MINIGAMES until that panel and the menu column stop sharing the bottom band.
That needs a measured reservation (panel height) or an in-flow re-layout, and
`MainMenuRenderer` is a lead-only file - deliberately out of scope here.

The 780 canvases reported at boot (`776` under one classless div) are also
pre-existing and untouched by this work.
