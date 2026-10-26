# Playtest Plan — Aurelia Hub + Editor + Modes (singleplayer, deliberate)

**Goal:** A structured, questionnaire-driven playtest you run yourself in ~45–60 minutes, covering launch → spawn → movement → inventory → combat → UI → settings → editor play-toggle → drift bomb → horde → dev console. Every step maps to a real known failure surface in this engine (see §Known Failures below), so "no" answers point at specific code rather than vague feelings.

**Build:** `npm run dev:client` → webpack dev server → browser. Singleplayer / local only. Multiplayer deferred to a follow-up session.

**Who:** You play. Record voice (think out loud) if possible; otherwise fill in the checklists as you go. No observer needed.

**Where results live:** `docs/PLAYTEST_<date>_aurelia-hub-modes.md` + screenshots in `.artifacts/`.

---

## How to use this plan

1. Open `.kilo/plans/1793034879393-aurelia-hub-playtest.md` (this file).
2. Run `npm run dev:client`. Wait for the main menu.
3. Work through **Session A** first (aurelia_hub). It is the longest and the one with the most recent bug history.
4. Then run any of Sessions B–F you care about. Each is independent.
5. For every step answer **Worked? (Y/N)**, **Confusing 1–5**, **Notes** (what happened, console error, screenshot ref).
6. Any "no" or confusion ≥ 4 = a blocker. Route it to a role (§Routing) and stop that session unless you can work around it.
7. When done, paste your completed tables back here so we can route failures.

---

## Global preconditions (check before Session A)

- [x ] `npm run dev:client` starts without errors; browser opens the game -> titan boot screen shows up, blue background sky, grey floor gets added, then login vista shown with main menu
- [x ] Main menu renders (not blank/grey void)
- [x ] You can reach "Play → Frontier → START" -> i can create a character , but i still dont see the actual identity prewview that is in the main menu under host solo and customize character.... 
- [ x] `aurelia_hub` loads and you spawn into the world (not at `{0,1,0}` origin), i click join, the blue background reappears, and it takes a long time where it seems to be stuck, then i briefly see my hud, character and a red square in front of me before being sent to the loading screen, which works fine 

If any box fails, stop — that's a blocker. Note it and continue only if you can work around it.

---

## Control reference (defaults — verify each in §Quick Controls)

| Action | Key | Notes |
|--------|-----|-------|
| Move | WASD | | i can move around yes 
| Look | Mouse | pointer lock engaged in play | i can look around, pointer lock is engaged 
| Pickup / interact | `E` | `KeybindingStore` default | e works, i can use the sunwell smith
| Toolbar slots | `1`–`9` | | toolbar goes to 5 but all 1-5 work 
| Begin horde wave | `Z` | Horde mode only | z starts, i can die but do not respawn and the mobs dont get cleared up for next attempt 
| Editor ↔ play toggle | `P` | `ui:toggle-editor-play` | pressing p during horde mode gives us the editor, but the creeps turn invisible, we also dont see them in the editor scene hierarchy.. pressing P again we land in a TOTALLY DIFFERENT MAP :D i believe the default horde mode map, i chose the forest arena as a start tho LOL and we fall through the floor there when walking around somewhere :D 
| Cinematic flythrough | `F9` | GPU tech-demo camera rig | flythru works, but the sky islands seem to to have lighting problems and no tops, and the water seems glitchy, ah and the sky island seem to mov with the camera 
| Dev console | `^` / backquote | Known DEAD — see §Known Failures | 0 opens the console and it works 
-> when starting the engine the audio is very loud for a short amount of time before becoming quiet (due to my settings) this is always very jarring.. 
---

## Known failures to convert into explicit checks

These are the silent-bug shapes from `AGENTS.md §3` that this playtest targets. Each below becomes a yes/no check in the sessions.

| # | Failure shape | Where it shows up | Playtest check |
|---|---------------|-------------------|----------------|
| K1 | Hub launch throw / wrong game mode | aurelia_hub | Hub loads, mobs visible, loadout granted, gold ≠ 0 | i can create my charactrer with my name and size and join in, mobs are visible and sliding across the floorm, loadout granted
| K2 | Foliage AO bake in local space | aurelia hub trees | Trees not pitch-black; cards not super-bright relative to trees | trees are entirely black :D, signboard, sunwell merchant too, some foliage also seems super bright 
| K3 | Night sky painted over / `?sky=1` = noon | aurelia hub sky | Stars/moon visible at midnight; not a flat grey void | yes (test with the admin debug panel)
| K4 | Ground cursor edge-on | crosshair/ring | Ring flat on ground, not a line cutting through terrain | ring doesnt appear on the path near the spawn or the rocks on the path or the trees around 
| K5 | Inventory weapon slot view | equipment panel | Weapon slot present/absent per your preference; paper doll still holds staff | yes black sort of square holds the weapon, it should be white tho as i chose the skeleton... :D ; there are two cooldown bars in each of the toolbar slots, why and can we remove one? what are they 
| K6 | Tooltip reader with no writer | item tooltip | Durability, requires-level, affix lines show real data | data gets shown, but +12 ing an item didnt update or increase the damage in the menu inventory 
| K7 | Music: sine drone only / chiptune unwired | audio | Music is not just an 8-sine drone | music in game is a slow beep sometimes changing pitch.. we had this cool chiptune once, no clue where it went.. but if we find it well make the musioc more ambient new age 
| K8 | Interaction/pickup not wired or not ticked | `E` pickup | Pressing `E` on an item actually picks it up | i cant really try because i get pushed around by server lag compensation or whater so much.. and it says a very long number like 1234919s to pick up item.. there is thiannoying red cube enemy thats unkillable and pushing me around 
| K9 | Optimistic local removal / onDropCommitted | dropping/destroying items | Dropped item stays gone; no ghost item / stale toolbar | item can be dropped and i guess also picked up, also leaves inventory 
| K10 | Settings switch that reads nothing | graphics/bloom/vsync sliders | Moving a slider changes something visible | lowering some stuff does give a different visual appearance
| K11 | Keybinding not the single owner | `E`, digits, KeyR | Pickup/toolbar respond to the live binding, not hardcoded literals | i will test that later.. 
| K12 | `scene.background` not owned by backdrop | menu sky | Main menu has a sky, not a flat grey void | yes 
| K13 | Two builders of one mapping (assetKey vs compositeMesh) | prefab visuals | Drawn body matches the prefab's named model, part count/colours | i can drag several of the models in when they are the same type, but when i try adding a different model, the others dissapear.. they also get spawned in without any color/texture, although in the lower menu they do have color.. 
| K14 | Fallback-to-origin spawn | spawning | You spawn at the map's spawn point, not `{0,1,0}` | yes ; when spawning in with lower settings (i changed from high to low and ps1 and passthrough), the trees do have green color and the sunwell merchant looks regular.. 
| K15 | Floating origin (render vs world space) | long walk | After walking ~256 m, geometry doesn't vanish; raycasts hit ground | i walk outside, enemy mobs turn invisible (i only see their healthbars, which also seem buggy, the black and green isnt aligned); i also find the verdant hollow waypoint ^^ walking past the level 12 invisible mobs.. and some pitch black rocks :D 
| K16 | Instanced batch culling / shadow sphere | many props | Frame rate doesn't collapse; shadows don't render whole sectors | its stuttering ever so often, not feeling a hundred percent good.. we would need antialiasing as some boundarie borders are kinda rough.. 
| K17 | Dev console dead (`#game-console` missing) | console key | Console key does nothing (known gap — confirm, don't file as new) | 0 is the key, the command i can open and close it, but there is no mouse appearing to click in the field to type in a command :D 
| K18 | Editor play-toggle teardown | P toggle | Re-entering play doesn't leave ghost bounds, stale players, or leaked listeners | 

-- in the editor there was this weird bug of the models spawning twice, once where i placed them and then once very very high above at the same coordinates? weird 
---

## Session A — Aurelia Hub first-contact (~20 min)

**Path:** Main Menu → Play → Frontier → START → `aurelia_hub`

### A1 Launch & spawn

| # | Step | What to do | Worked? | Confusing 1–5 | Notes |
|---|------|------------|---------|---------------|-------|
| A1.1 | Main menu | Menu renders with sky, not grey void (K12) | | | | yes 
| A1.2 | Reach hub | Play → Frontier → START | | | | yes 
| A1.3 | Spawn | You appear at the hub spawn, not `{0,1,0}` (K14) | | | | yes 
| A1.4 | Loading | Loading screen appears and dismisses; no stuck overlay | | | | yes as said, we briefly see the sky, then the player in the 0 1 0 coordinates inside the crownspire citadel with the buggy circles that show spawn points or smth.. (i see the waypoint in front of me) before going into the loading screen

### A2 Movement & camera

| # | Step | What to do | Worked? | Confusing 1–5 | Notes |
|---|------|------------|---------|---------------|-------|
| A2.1 | Move | WASD + mouse look; walk ~30 m from spawn | | | | yes 
| A2.2 | Long walk | Walk ~256 m from spawn (K15 floating origin) | | | | yes look above 
| A2.3 | Look up/down | Pitch clamp; no gimbal flip | | | | works 
| A2.4 | Pointer lock | Escape releases; click re-engages | | | | works 

### A3 World & rendering

| # | Step | What to do | Worked? | Confusing 1–5 | Notes |
|---|------|------------|---------|---------------|-------|
| A3.1 | Sky / time | Midnight sky; stars + moon visible (K3) | | | |  -> this is where i reloaded to try again, and my character skeleton dude isnt initialized properly, i have to click him in the menu again to see him updated in the righthand window.. ; day and night works looks very nice ; stormfront at night especially ^^, overcast is a little too reminiscient of the old rpg maker skies ^^ LOL 
| A3.2 | Foliage | Trees lit, not black; cards not brighter than trees (K2) | | | | only in the higher quality settings the trees are black.. we do also lack the new trees that were made recently with the random seed generator etc.. (they are already in the editor)
| A3.3 | Mobs visible | Mobs render (not an invisible horde) (K1) | | | | yes, they are floating along the floor, we did make new mobs tho (4 ones i believe), that had actual animations when derping around.. 
| A3.4 | Ground cursor | Ring flat on ground under screen centre, not edge-on line (K4) | | | | yes 
| A3.5 | Shadows | No frame collapse; shadows don't swallow whole sectors (K16) | | | | no clue, yes no huge shadows 
-> just check what ive written above ; there is a little last issue with the fog tho, it doesnt really change color depending on the daytime? hard to explain, while the ground in front is dark, the background silhouette becomes sorta greyish at 0.26 time of day with storm front or overcast mist selected ; when i then select clear night and stormfront again, the fog looks good and the horizon becomes properly shaded / fuzzed out etc.. 
### A4 Inventory & combat

| # | Step | What to do | Worked? | Confusing 1–5 | Notes |
|---|------|------------|---------|---------------|-------|
| A4.1 | Open inventory | Panel opens; equipped weapon + toolbar visible (K5) | | | |  works good, when i equiped my shotgun, my gold bag dissapeared from the inventory :D 
| A4.2 | Loadout | Staff / shotgun / frost nova tome granted (K1) | | | | yes 
| A4.3 | Gold | Gold counter shows a value, not stuck at 0 (K1) | | | | yes, goldcounter should be only in the inventory tho ^^ not in the actual hud always onscreen 
| A4.4 | Pickup | Walk over item, press `E`, item enters inventory (K8) | | | |
| A4.5 | Toolbar | Press `1`–`9`; held item changes (K11) | | | | yeah but we have the issue that left mouse button always triggers the nova skill even when its not selected in the toolbar.. 
| A4.6 | Drop item | Drop an item; it stays gone, no ghost (K9) | | | | i can drop it and its gone from the inventory 
| A4.7 | Combat | Equip weapon; hit a mob; mob takes damage / dies | | | | yes
| A4.8 | Die / respawn | If you die: respawn with loadout, not at `{0,1,0}` (K14) | | | | yes yes
| A4.9 | Tooltip | Hover item: durability, requires-level, affixes show real data (K6) | | | | _> hovering over an item shows some stuff in the inventory at the bottom left, but not in an overlay that pops up above the item that the user hovers over 

### A5 UI & settings

| # | Step | What to do | Worked? | Confusing 1–5 | Notes |
|---|------|------------|---------|---------------|-------|
| A5.1 | Settings | Open settings; Escape closes; no key leaks into game | | | | i have to press escape twice to once deactivate pointer lock and then to open the menu 
| A5.2 | Settings switches | Move graphics/bloom/vsync/invert-mouse sliders; something visible changes (K10) | | | | yes 
| A5.3 | Invert mouse | Toggle invert Y; look direction flips | | | | i will test mobile later 
| A5.4 | Mouse sensitivity | Change sensitivity; look rate scales | | | | yes works 

### A6 Audio

| # | Step | What to do | Worked? | Confusing 1–5 | Notes |
|---|------|------------|---------|---------------|-------|
| A6.1 | Music | Plays; not just an 8-sine drone (K7) | | | | nope, the main menu is good but the actual game music is bad 
| A6.2 | Volume | Music volume slider affects playback | | | | master volume works, music doesnt.. 

### A6 Quick controls (verify defaults)

| # | Binding | Action | Worked? | Notes |
|---|---------|--------|---------|-------|
| A6.1 | `E` | Pickup | | | nope 
| A6.2 | `1`–`9` | Toolbar slots | | | yes 
| A6.3 | WASD | Move | | | yes
| A6.4 | Mouse | Look | | |
 yes 
---

## Session B — Editor play-toggle regression (~10 min)

**Path:** Open editor → place entities → press `P` to play → press `P` to return → repeat 3×. This is the highest-risk editor area (TASK_45).

### B1 Toggle cycle

| # | Step | What to do | Worked? | Confusing 1–5 | Notes |
|---|------|------------|---------|---------------|-------|
| B1.1 | Enter editor | Editor loads; viewport, inspector, hierarchy present | | | | editor loads, viewport shows, inspector works, hierarchy is shown, but only as flat_test_map_static.. so i dont see the actual ground of the map in the scene hierarchy, or the skybox, or whatever.. 
| B1.2 | Place entity | Drag a prefab/spawn into the scene | | | works with "all assets", but once i drag in a model, all previous things turn invisible etc.. very buggy
| B1.3 | Play toggle 1 | Press `P`; enter play mode; your placed entity present | | | | all turn invisible afterwars -> ive restarted here and only placed a brackish fern to continue the test, which does stay through cycles.. the first cycle it has this cool effect that i can jump inside of it but not walk, it feels good cause it reminds the user to stride through janky stuff in the jungle, its cool! first cycle start i only have a gold bag in my inventory (weirdly) then next time an aurelia frontier loadout and i can walk through the placed prefab.. then it sorta stays the same each cycle ^^ unless the otehr sort of models ruin it ^^
| B1.4 | Return to editor | Press `P`; back in editor; entity still there (no ghost/stale) | | | | i still see them in the left side ; the isolate button does work, but there is no unisolate button, etc.. 
| B1.5 | Play toggle 2 | Repeat; second cycle behaves same as first | | | | yeah depending 
| B1.6 | Play toggle 3 | Third cycle; no accumulated listeners/leaks (K18) | | | |

### B2 Editor-specific checks

| # | Step | What to do | Worked? | Confusing 1–5 | Notes |
|---|------|------------|---------|---------------|-------|
| B2.1 | Camera restore | Editor camera returns to where you left it | | | | yes 
| B2.2 | Fallback lighting | Play mode lighting doesn't turn flat/grey | | | | yes 
| B2.3 | Spawn-library drag | After re-entering editor, can still drag spawn library entries | | | | nope after some cycles everything becomes unresponsive, i click the fern but no gizmo and i delete it in the scene hierarchy and it doesnt dissapear.. maybe we need another helper here that really gives the same as we did with the gizmo controls in the viewport and in the inspector.. that sorta bus .. 
| B2.4 | Selection/inspector | Selection and inspector state correct after toggle | | | |
| B2.5 | Gizmo hover | Transform gizmo handles target correctly (K13-ish visual correctness) | | | |  yeah i guess, im in the session where then afterwards i cant drag anything in anymore

---

## Session C — Drift Bomb mode (~10 min)

**Path:** Main Menu → Play → Drift Bomb → START (or `?autostart=driftbomb`). Mode: `drift_bomb`, maps `drift_bomb` / `drift_bomb_classic` / `drift_bomb_debug_map`.

| # | Step | What to do | Worked? | Confusing 1–5 | Notes |
|---|------|------------|---------|---------------|-------|
| C1.1 | Lobby opens | Drift Bomb lobby UI shows; team + model selection available | | | | ok i start drift bomb with bots and get into the game, no character selection when i host the singleplayer ; when i host mutliplayer i only see team select.. 
| C1.2 | Team choice | Pick attacker / defender; selection sticks | | | | i have to press escape once to get the mosue cursor back.. we have this cool cursor in engine, why not show this one? 
| C1.3 | Map loads | Map loads before match start (not void spawn) | | | | yes 
| C1.4 | Buy phase | 20 s buy phase; purchase weapons/utility; credits spend | | | | i cannot click anything in the buy menu although i have money, and after the initialization i get a total loadout change? from knife and bomb to spirit staff, shotgun and frost nova.. oprobably an error with the character initialization no clue.. 
| C1.5 | Action phase | Round starts; bomb plantable by attackers | | | | cant test 
| C1.6 | Defuse | Defender can attempt defusal (tethered to bomb) | | | | cant test 
| C1.7 | Round end | Winner determined; score updates; best-of series | | | | nope 
| C1.8 | Spawn markers | Attacker vs defender spawn markers correct (not same spot) | | | |  yes 

---

## Session D — Horde mode (~10 min)

**Path:** Main Menu → Play → Horde → START. Mode: `horde`. Loadout: `debug_fireball`, `shotgun`, `pistol`. Press `Z` to begin.

| # | Step | What to do | Worked? | Confusing 1–5 | Notes |
|---|------|------------|---------|---------------|-------|
| D1.1 | Spawn | You spawn with horde loadout (shotgun/pistol ammo) | | | | nope i start on forest arena and i spawn in with the pistol frontiersword and fireball tome
| D1.2 | Begin wave | Press `Z`; wave 1 starts; enemies spawn | | | | yes 
| D1.3 | Wave loop | Waves 1–10; delay between waves 2–3 s | | | | yes, the enemies also spawn in a circle around the player, thats a little unfair.. 
| D1.4 | Combat | Enemies take damage; die; you take damage | | | | yes, the annoying flying masks need to be removed from the spawn roster
| D1.5 | Death / respawn | You die; respawn (horde respawns player on death) | | | | nope it says respawning but we just stay at our spot of death getting attacked with 0 health and no "respawn from wave 1 or main menu" choice anymore.. 
| D1.6 | Victory | Wave 10 complete; victory state; arcade score shown | | | | cant test this 
| D1.7 | Spawn fallback | You don't spawn at `{0,1,0}` / void (K14) | | | | cant test yet 

---

## Session E — Freeplay / sandbox + prefab visual source (~10 min)

**Path:** Main Menu → Play → Freeplay / Sandbox → START.

| # | Step | What to do | Worked? | Confusing 1–5 | Notes |
|---|------|------------|---------|---------------|-------|
| E1.1 | Physgun | Physgun available (freeplay/sandbox); grab + move props | | | | start freeplay screen still has timeleft bots and stuff we dont need there.. jsut a map select and then start.. 
| E1.2 | Placement | Drop a prefab into the world | | | | i fall thru the floor instantly ; pressing p then the editor opens and spawns the flat map with the hills around below where then when i press p again can walk on, seeing the trees etc again but not the floor from the forest arena map 
| E1.3 | Prefab visual (K13) | Dropped prefab draws its named `assetKey` model (not a 6-box stick figure vs 22-mesh drift); part count + colours match registry | | | |  the N menu doesnt spawn in anything 
| E1.4 | Gizmo | Transform gizmo on placed entity; hover + drag accurate | | | | i cannot drag the physgun in the toolbar slot so i cannot test 
| E1.5 | Undo/redo | Undo a placement; redo it; state coherent | | | | i dont know where in freeplay these settings would be (or in the P editor cycle during the freeplay sesssion?)
| E1.6 | Delete | Delete an entity; no ghost bounds / stale selection | | | | cant test ^1^^

---

## Session F — Dev console (~5 min)

**Known gap:** the console key (`^` / backquote) does nothing in the live route (K17) — `bootstrapEngine` binds `gameConsole: null`, no `#game-console` element, no keydown listener. Confirm rather than file as new.

| # | Step | What to do | Worked? | Confusing 1–5 | Notes |
|---|------|------------|---------|---------------|-------|
| F1.1 | Console key | Press `^` / backquote; confirm nothing opens | | | |
| F1.2 | Cheat commands | (If console opens) `giveall`, `teleport`, `spawnPrefab` — confirm gated/not shipped | | | | console is 0 

---

## Evidence to capture (every session)

- Voice recording (+ transcript if you make one)
- Completed tables above
- One screenshot of anything wrong or unfinished per session
- Console errors (F12 → Console) for any failed step, copied verbatim
- For any "no": what you expected vs what happened

---

## Routing (where to send each failure)

| Symptom cluster | Role | Likely owner |
|-----------------|------|--------------|
| Hub spawn/loadout/gold/mobs invisible | client-gameplay | GameLaunchCoordinator, AureliaFrontierRuntimeDirector |
| Trees black / cards bright / sky void / cursor edge-on | client-render | VertexAO, AtmosphericSky, GroundCursorDecal, lights |
| Inventory/toolbar/tooltip/drop | client-ui-ux | InventoryGridUI, ToolbarSystem, WeaponSystem |
| Settings switch does nothing | client-ui-ux | SettingsPanel, KeybindingStore |
| Music sine drone | audio | GameAudioManager, chiptune engine |
| Editor toggle ghosts/stale/leaks | editor | Play toggle lifecycle, teardown registry |
| Drift bomb lobby/buy/round | client-gameplay | DriftBombMode, DriftBombRoundManager |
| Horde waves/spawn | client-gameplay | HordeSystem, HordeGameMode |
| Prefab draws wrong model | client-gameplay | PrefabVisualSource, PrefabSystem |
| Console dead | client-runtime | bootstrapConsoleStack (known gap) |

---

## Go / no-go (decide after all sessions)

**Pass** = all script steps in Sessions A–E worked and no step scored 4–5 on confusion. Session F is expected to be "no" (known gap).

**Fail / blocker** = spawn failed, inventory/combat broken, mobs invisible, editor toggle leaves ghosts, or a settings switch does nothing. Route each failure to a role above.

---

## Before you start (verify against live build)

- [ ] `aurelia_hub` reachable from Main Menu → Play → Frontier → START (P1 fix path uses `hostGameModeForMap('aurelia_frontier')`, GameLaunchCoordinator.ts:1322)
- [ ] `E` = pickup, digits `1–9` = toolbar slots (KeybindingStore defaults)
- [ ] `Z` begins horde wave; `P` toggles editor↔play; `F9` = flythrough
- [ ] Decide if you also want `aurelia_frontier` (pack-mob map) in a second session

---

**Next:** Run `npm run dev:client`, work through Session A, fill in the tables, paste the answers back so we can route any failures.