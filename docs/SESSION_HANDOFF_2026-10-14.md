# Session Handoff — 2026-10-14 (Settings/Menu UX Sprint, part 2)

Paste everything below the line into a new session.

---

## WHAT THIS SESSION CHANGED — AND HOW TO VERIFY EACH ITEM

**Status:** type-check clean, `validate:architecture` layer boundaries **0
violations**, doctrine gate **0 errors** (24 pre-existing warnings, none from
this session), `validate:authority` OK, `build:client:prod` compiles.
Sprint suites: **158/158** (11 files). The work is **uncommitted**; the tree
carries other agents' in-flight changes (FrontierPackPresenter, boss controller,
prefab visuals, world data, starfield/atmospheric sky) — **stage only this
session's files**.

The sprint as a whole is the HUD/Menu-UX line: this session delivers the
**settings menu revamp, the keybinding system, and the mouse-invert fix** the
player report asked for ("no keyboard settings", "mouse invert doesn't work",
"unclear design styles", "clumsy").

### 1. NEW: `client/src/0-foundation/foundation/KeybindingStore.ts` — one owner for "which key does what"

25 actions (movement, actions & items including the nine slots, interface) with
defaults, descriptions, hold/tap semantics, persisted to
`localStorage['nexus-keybindings-v1']` (merge onto an older store, unknown ids
warned not silently dropped, corrupt JSON falls back to defaults), plus the
matcher `isActionBindingActive` (code-first, `key` fallback, **exact modifier
match** — plain E must not fire on Ctrl+E) and conflict handling that reports
`conflict` to the caller instead of stealing the key.

**Verify:** `npx vitest run --config test/vitest.config.ts test/client/foundation/KeybindingStore.test.ts`
(22; mutation-checked: deleting the conflict branch fails 3).

### 2. SettingsPanel fully rebuilt — Controls / Visual style / Audio

- **Controls tab** now exists at all: mouse & camera (sensitivity, invert X/Y),
  keyboard (one rebind row per action, click → press a key, conflict → swap/keep,
  per-row and group resets, capture swallows the key in the window capture
  phase), touch (invert Y, sensitivity, joystick style).
- Every change applies and persists **immediately** — the Apply button and the
  Back-does-the-same-thing ambiguity are gone; the footer is "Restore all
  defaults" + "Done".
- The video tab keeps only what the render pipeline really reads (style +
  pixel/colour/dither), each with a plain sentence about **what the player
  sees**; the pixel tuning goes dim + `disabled` while the style ignores it.
- **Removed** `graphicsQuality`, `frameRateLimit`, `motionBlur`, `bloom`,
  `vSync` — stored, shown, read by nothing (grep-verified). Reason recorded in
  the panel docblock so they are not "restored".
- `loadSettingsState`/`saveSettingsState` are now **cached** (hot-path readers:
  the look path reads them per pointer move), with `invalidateSettingsCache()`
  the documented way to drop the cache.

**Verify:** `npx vitest run --config test/vitest.config.ts test/client/engine/ui/SettingsPanel.test.ts`
(16; mutation-checked: sliders always enabled fails 1, capture without
`stopPropagation` fails 1).

### 3. The mouse invert that did not exist

`applyLookDelta` used to hardcode `rotationSpeed`; it now delegates to the new
pure `applyLookDeltaToRotation` in `virtualStickMath.ts` (invert X/Y signs,
`mouseSensitivity` multiplier, the existing `MAX_LOOK_PITCH` clamp — one clamp
for both axes).

**Verify:** `npx vitest run --config test/vitest.config.ts test/client/engine/foundation/PlayController.mouseSettings.test.ts`
(6; mutation-checked: ignoring `invertY` fails 3 across two files).

### 4. Every consumer asks the store, not a literal

`PickupSystem` (E), `ToolbarSystem` (slots), `PhysGunSystem` (Shift+G),
`MountSystem` (Z), the combat assembly (R + 1-9), `InputRouter` (P + M capture
handlers), `UICompositionCoordinator` (O + P), `Scoreboard` (Tab),
`AureliaFrontierRuntimeDirector` (M), `InventoryGridUI` (I), `MinecraftSlice` +
`AureliaVoxelTool` + `DriftBombLocalController` (E), `WaypointUI` +
`SoulstoneStationUI` + `FrontierLootPanel` (interact confirm). The touch action
bar builds its buttons **from the live bindings** (`getTouchActionButtons()`),
so a rebind changes the bar on its next build. The prompts that used to print a
hardcoded "E" (`PickupSystem`'s DOM bar + world billboard, `FrontierLootPanel`'s
hint) now read the bound key, so they cannot start lying.

**Verify:** `npx vitest run --config test/vitest.config.ts test/client/engine/runtime/touchActionBar.test.ts test/client/engine/runtime/PlayController.touchControls.test.ts`
(20 — these two are the previous session's spec for the KEYS fold toggle and the
bar's coverage; both green after the store landed).

### 5. Doctrine entries

`AGENTS.md` §3 and `docs/AGENT_DOCTRINE.md` §1 carry the shape: "a control that
reads nothing is a field that lies", "the invert belongs where the sign is,
derived once", "a keymap is a mapping, so it has exactly one owner", "a capture
listener must swallow the key it is capturing".

## REVIEW ROUND (same session) — every finding fixed, every fix pinned

An independent review of the uncommitted diff came back with warnings; all of
them in this sprint's files are fixed below, each with a test and a mutation
check (reintroducing the defect fails the named case).

1. **Capture listener leak** — the rebind capture on `window` (capture phase)
   survived `render()` and `MainMenu.destroy()`: a mouse-closed menu left one
   swallowed keypress or a binding written after teardown. Now
   `SettingsPanel.render()` cancels first, and `SettingsPanel.destroy()` (new,
   called from `MainMenu.destroy()`) stands it down.
   **Verify:** `SettingsPanel.test.ts` → "stands the capture down when the
   panel is rebuilt/destroyed" (mutation: render/destroy without the cancel
   fails 1 each).
2. **Second owners left behind** — one mapping, several literals:
   `editor_toggle` still had PlayController's literal `p`/`P` branch;
   `skill_tree` was rebindable while `SkillPanel` answered a plain-T literal
   (`DebugKeyPredicates.isSkillTreeKey` now delegates to the store, so a rebind
   moves the handler, and the torch's Shift+T stays the debug half); the
   frontier panels' OPEN paths (`AureliaFrontierRuntimeDirector` ×3) and
   `AureliaVendorHUD`'s close still read literal E while their CLOSE paths
   used the store. All now go through `isActionBindingActive`.
   **Verify:** `PlayController.mouseSettings.test.ts` → "routes the editor
   toggle through the binding store"; `DebugKeyPredicates.test.ts` → "follows
   a rebind" (mutation: literal restored fails 2).
3. **Touch look applied the mouse knobs twice** — the look stick's delta was
   touch-scaled/inverted, then re-scaled/inverted inside `applyLookDelta`.
   `applyLookDelta(dx, dy, applyMouseSettings = true)` now takes the flag and
   the touch path passes false.
   **Verify:** `PlayController.touchControls.test.ts` → "keeps the mouse
   sensitivity and invert off the touch look stick" runs two real frames and
   asserts identical pitch (mutation: pass `true` fails it — the test drives
   the real call site through `update()`, not the private method).
4. **Hold actions rebound to a chord were dead** — `isActionActive` skipped
   every combo with a modifier, so the conflict UI's Shift+G left sprint
   showing a binding that never fired. It now evaluates the modifier against
   the held sets (`Shift`/`Control`/`Meta` are recorded keys).
   **Verify:** `PlayController.mouseSettings.test.ts` → "fires a held action
   whose binding is a chord".
5. **Pixelated still had dead controls** — the tuning rows were enabled under
   `Pixelated`, whose pipeline stage hardcodes its own pixel size and reads no
   colour/dither. `styleUsesPixels` is now `=== 'Crunchy'` only, the row
   descriptions were corrected, and the test that pinned the wrong predicate
   was rewritten.
   **Verify:** `SettingsPanel.test.ts` → "keeps them disabled under Pixelated".
6. **Duplicated key-cap rule** — `keyCapForAction(actionId)` now lives in the
   store; `PickupSystem`, `FrontierLootPanel` and the vendor button (whose
   `Close  [E]` label lies after a rebind) all call it.
   **Verify:** `KeybindingStore.test.ts` → "renders the prompt key cap from
   the live binding".
7. **Unbound slots drew a live digit** — the `?? \`Digit${digit}\`` fallback
   re-hardcoded factory keys; removed, so an unbound slot renders inert like
   every other unbound button.
   **Verify:** `touchActionBar.test.ts` → "renders an unbound slot inert".

The remaining review findings live OUTSIDE this sprint's files and are listed
below for whoever owns them.

## FINAL ROUND (same session) — the review's suggestion tier, all taken

1. **Duplicate save removed + outward apply throttled.** `MainMenu.applySettings`
   used to `saveSettingsState` a second time on every change (the panel already
   persists), and ran `applyDebugGraphicsSettings` per slider `input` event —
   which rebuilds the debug menu's DOM when open. It is now a leading-edge +
   trailing-frame throttle (`SETTINGS_APPLY_INTERVAL_MS`, 16 ms) around the
   render/audio application only; persistence was never deferred.
2. **Repaint guard.** `paintBinding` compares the chip's last painted text and
   capture state, so one change no longer repaints all ~33 rows (each
   allocating a `describeBinding` string) per input event.
3. **Migration guard + a real migration.** `loadSettingsState` used to merge
   `{ ...DEFAULT, ...parsed }`, so the five DELETED fields rode along in the
   live state and round-tripped forever. The merge is now key-filtered, and
   `SettingsPanel.test.ts` seeds a pre-revamp blob asserting the survivors land
   and the dead ones are gone. *Mutation: removing the key filter fails it.*
4. **Dead `onApply` wiring deleted** (field, setter, MainMenu registration) —
   the Apply button went away with live-apply, and the callback could never fire.
5. **`isRawCode` deleted** — a speculative export with zero consumers in 750
   files (Escape/F1 handlers keep their literals).
6. **`KeybindingStore.test.ts`'s "reload of the store" case fixed** — it never
   dropped the cache nor read storage, so it tested the cache and could not
   fail on persistence. It now asserts the stored blob, and its name finally
   matches what it does (an unbound action staying unbound across a reload).

Sprint suites after this round: **160/160** (11 files).

```
npx vitest run --config test/vitest.config.ts test/client/foundation/KeybindingStore.test.ts test/client/engine/ui/SettingsPanel.test.ts test/client/engine/foundation/PlayController.mouseSettings.test.ts test/client/engine/runtime/virtualStickMath.test.ts test/client/engine/runtime/touchActionBar.test.ts test/client/engine/runtime/PlayController.touchControls.test.ts test/client/engine/ui/MainMenu.test.ts test/core/InputRouter.test.ts test/core/InputManager.test.ts test/client/engine/foundation/PlayController.test.ts test/client/engine/runtime/DebugKeyPredicates.test.ts
```

## KNOWN RED IN THE TREE THAT IS **NOT** THIS SESSION

Snapshot at the end of this session; three of these were live at some point
during it and have since been fixed by their owners:

- `src/data/itemCatalog.ts` — another agent mid-write, currently a SYNTAX
  ERROR that takes `npm run type-check` red. Not this session's files.
- `test/client/engine/runtime/ClientWorldRuntimeCoordinator.visualCorrectionDefault.test.ts`
  (1) — the snapshot/error-coupling case, not this session's area.
- `validate:architecture` **domain-leakage ratchet** fails on
  `MapCollisionData.ts`, `AureliaFrontierTerrain.ts`,
  `AureliaFrontierWorldBuilder.ts`, `MultiplayerRuntimeCoordinator.ts` — none
  of them touched by this session. Needs the baseline refreshed by whoever
  owns those files.
- Was red, now green (their owners fixed them mid-session):
  `AtmosphericSkyShader.ts` (which had taken `AtmosphericSky.test.ts` and
  `RuntimeOverlayCoordinator.test.ts` down as load failures),
  `FrontierPackPresenter.ts` + the `FrontierPack*` suites, the
  `AureliaWorldMapOverlay` work, and the starfield/self-test files.

## REVIEW FINDINGS LEFT FOR THEIR OWNERS (not this sprint's files)

- `client/src/4-runtime/runtime/foundation/TraumaShake.ts` duplicates the feel
  layer's `2-systems/gameplay/systems/feel/TraumaShake.ts` (two decay curves,
  two damage→trauma maps, two application seams). Whoever lands the new module
  should delete it or move one implementation into 0/1-foundation.
- `server/data/worlds/lobby_*.json`, `server/data/characters.json` and
  `engine/reports/ENGINE_CAPABILITY_LATEST.json` are uncommitted runtime
  regenerations; keep them out of this feature's commit.
- The boss controller's `computeBossScaling(1)` (literal player count) and its
  unused `damageMultiplier` / `BOSS_MAX_DAMAGE_SCALING` — the "party scaling"
  in its docblock has no consumer.
- Everything in the review's suggestion tier that concerned THIS session's
  files was taken; see FINAL ROUND above.


## VERIFY THE WHOLE SPRINT IN ONE COMMAND

`
npx vitest run --config test/vitest.config.ts test/client/foundation/KeybindingStore.test.ts test/client/engine/ui/SettingsPanel.test.ts test/client/engine/foundation/PlayController.mouseSettings.test.ts test/client/engine/runtime/virtualStickMath.test.ts test/client/engine/runtime/touchActionBar.test.ts test/client/engine/runtime/PlayController.touchControls.test.ts test/client/engine/ui/MainMenu.test.ts test/core/InputRouter.test.ts test/core/InputManager.test.ts test/client/engine/foundation/PlayController.test.ts test/client/engine/runtime/DebugKeyPredicates.test.ts
`
(158 tests; add 	est/client/engine/runtime/coordinators/ only once
AtmosphericSkyShader.ts parses again.)

## FOLLOW-UPS A NEXT SPRINT COULD TAKE

- Editor keymap (gizmo tools/save/undo) is still literal throughout
  `EditorMenu`/`GizmoSystem` — the store can take it, action by action.
- The physgun's rotate-while-active key and fly-mode's Q/E climb pair are still
  literals; both are internal to a tool rather than player actions.
- `invertTouchYAxis` + `touchSensitivity` are consumed (look pad); the sliders'
  live value could be fed back to a small HUD readout for the same reason.
- Do NOT resurrect the five dead video fields without wiring a consumer first.
