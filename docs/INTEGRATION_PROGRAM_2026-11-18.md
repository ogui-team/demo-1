# The Aurelia Hub — RP Social World Program

**Date:** 2026-11-18
**Supersedes:** the themepark wave plan previously in this file (Market Street →
Guild Hall → Dungeon Run → Living Frontier). Same audit input, different product.
**Input:** `docs/AUDIT_ABANDONED_WORK_2026-11-18.md` + inventory TSV (330 files,
64,438 lines).

---

## 0. What changed

The first version of this document planned a gear-treadmill MMO: loot → sockets →
raids → ladders. That is not what this world is for.

The target is a **place people hang out in** — the FiveM-RP shape: you log in, you
stand in the square in front of the castle, you talk to people, you run a stall, you
take a caravan out and come back, and the *point* is the other players. Guilds and
factions are the social structure around that; a job (trader / hunter / thief) is a
reason to leave the square and return to it. Rp vocations (pilgrim, vagabond,
hermit, guard) are identity, not a power curve.

So the flagship is not "an MMO". It is **the Crownspire square**: the one place in
the world where the engine's social systems have an audience.

Two decisions from the earlier round still stand and are assumed below:

- **Authority:** the server owns anything two players can see. A nameplate, a job, a
  stall, a caravan and a seat are all things a second player must agree about.
- **Content:** ship a small authored showcase set, not systems-only.

The wave choice ("Market Street first") is replaced by **The Square**.

---

## 1. What the player does in the first ten minutes

1. Logs in and spawns **on the square in front of Crownspire**, not at Sunwell.
2. Sees other players standing, sitting, leaning, and walking about — with names and
   titles over their heads.
3. Reads a busy local chat; sees `/me` lines and speech bubbles.
4. Sits on a bench, because sitting is a real thing they can do.
5. Walks to a stall and buys something, or takes a shift behind their own.
6. Hears the square — murmur, a smith, a fountain, distant music.
7. Watches a caravan leave through the gate, and either escorts it, robs it, or
   ignores it and keeps talking.

Everything below exists to make those seven lines true.

---

## 2. The good news: most of this is already live

This is the single most important finding of the audit follow-up, and it changes the
work order more than anything else: **the Silkroad layer is built, wired and ticked.**

| Capability | Where | State |
|---|---|---|
| Crownspire geometry, gate, terrace, throne room | `AureliaFrontierWorldBuilder.settlements.ts:170` `buildCitadel` | **live** |
| Terrace slab + collider | `CITADEL_TERRACE` in `packages/shared-contracts/src/spatial/aurelia-terrain.ts:267` (60 × 60, top at keep level) | **live** |
| Castle gate opening | `settlements.ts` — curtain wall at `z = 44`, gate posts at `x = ±9` | **live** |
| King + gate guard NPCs | `packages/shared-contracts/src/world/aurelia-npcs.ts` — `npc_castle_king` (0, 12), `npc_castle_guard` (0, 44) | **live** |
| **Silkroad job layer** (hunter / thief / neutral, cloaks, pseudonyms, bounty, disguise) | `2-systems/gameplay/systems/frontier/FrontierJobSystem.ts` (635), constructed `phase3-gameplay.ts:271`, **ticked** `AureliaFrontierRuntimeDirector.ts:2272` | **live** |
| Job HUD | `4-runtime/ui/FrontierJobHUD.ts`, constructed `AureliaFrontierRuntimeDirector.ts:1355`, updated `:2180` | **live** |
| **Caravans** (waypoint chain, wagon HP, contested, loot spill) | `2-systems/gameplay/systems/world/CaravanSystem.ts`, constructed `bootstrapClientRuntime.ts:1011`, **ticked** `:4413`, started from the castle gate `AureliaFrontierWorldBuilder.ts:3455` | **live, client-authoritative** |
| Procedural pose rig (idle / walk / crouch / airborne / aim, all blend-based) | `2-systems/gameplay/game/PlayerModelSystem.ts` `applyIdlePose` / `applyWalkPose` / `applyCrouchPose` / `applyAirbornePose` / `applyAimPose` + `avatarRig` + `avatarRestPose` | **live** |
| Vendor stalls (procedural counter, posts, awning, crates, sign) | `AureliaFrontierWorldBuilder.settlements.ts:771` `buildVendorStalls` | **live, no castle vendor** |
| Vendor UI | `4-runtime/ui/AureliaVendorHUD.ts` | **live** |
| Chat (channels, focus, pointer-lock trap, local range) | `2-systems/gameplay/systems/chat/ChatSystem.ts` + `4-runtime/ui/ChatWindow.ts` + server `chat_send` | **live** |
| NPC dialogue (chitchat / quest offer / turn-in) | `2-systems/gameplay/systems/npc/NPCConversationSystem.ts` + `4-runtime/ui/NPCConversationUI.ts` | **live** |
| Bank / direct trade / social states | server `bank_*`, `trade_*`, `social_*` — 14 of the 36 `GameplayCommand`s | **live commands, no client UI for bank** |
| Procedural prop idiom (`createAnvil`, `createWaterBarrel`, `createWoodenFence`) | `client/src/assets/**/proceduralSmithyProps.ts` | **live pattern to copy** |
| Audio library (music + combat SFX, 38 WAVs) | `assets/audio/*` — 1,203 lines, **zero consumers** | built, unwired |

The consequence is blunt: **we do not need to build a job system, a caravan system,
an animation rig, a chat system, a vendor stall mesh, or a castle.** We need to give
that set a *place* and a *presence layer*.

### The one thing the square is missing structurally

There is no market at the castle. `AURELIA_VENDORS` (`AureliaEconomyService.ts:216`)
places stalls at Willowmere (−296, 236), Emberfall (306, −288) and Sunwell (178, 116).
Crownspire — the middle of the map, radius 92, the thing the player spawns *near* —
has a King, a guard, a throne room and nothing to do.

And `AURELIA_STARTING_SPAWN` is Sunwell (178, 128), with a road from the citadel
(0, 18) running south-east to it (`aurelia-terrain.ts:314`). The player currently
spawns in a camp, not in the hub.

---

## 3. The four real gaps

### 3.1 Presence — nothing about a player is visible to another player

Grep `client/src` for `emote`, `nameplate`, `chatBubble`: there are **zero**
implementations. A second player is a grey body with no name, no title, no speech,
and no way to sit down.

This is the highest-value work in the entire program. An RP hub with no nameplates
and no `/me` is a lobby with a nicer floor.

### 3.2 Expression — the rig can pose, but nothing asks it to

`PlayerModelSystem` already blends toward a target pose in five named poses. Adding
`applyEmotePose` is the *same shape as the code beside it*: a blend target plus a
rest pose, driven by a per-avatar emote id. No skeletal animation, no model files, no
`AnimationFeatureFlag` (which is off because it has no subject — see its header).

### 3.3 The trader leg — two thirds of the Silkroad triangle are live

`FRONTIER_JOBS` (`FrontierContracts.ts:1048`) contains `neutral`, `hunter`, `thief`.
Silkroad's third leg — the **trader** who owns the cargo — does not exist. The
caravan has `cargoGold` and a route; nobody is on the profitable side of it.

### 3.4 Authority — three things claim server ownership and do not have it

| Component | What it says | What is true |
|---|---|---|
| `CaravanSystem.ts:7` | "Client-side prediction with server authority via gameplay commands" | `CARAVAN_START` / `CARAVAN_ATTACK` / `CARAVAN_LOOT` are sent through `mpClient.sendGameplayCommand` (`bootstrapClientRuntime.ts:1039`) and **no server handler exists** — `server/src` has no `caravan` reference at all |
| `FrontierJobSystem` | writes `Job.*` condition tags, exposes `trueJobId` / `disguisedAs` | state is local; **no `job_*` command** among the 36, so a client picks its own job and its own disguise |
| Player-run trade | — | `trade_*` covers direct trade; `PlayerTradeStallService` (dead, `1-kernel/economy`) covers stalls and has no wiring |

For a single-player demo these are invisible. The moment two players stand in the
same square, every one of them is a disagreement: two wagons, two jobs, two
nameplates for the same person.

**This is the pillar that decides whether the hub is a showcase or a screenshot.**

---

## 4. The loop

```
        ┌──────────────── THE SQUARE ────────────────┐
        │  stand · sit · talk · /me · emote · watch  │
        │  stall · bank · outfit · notice board      │
        └───────────────┬────────────────────────────┘
                        │ a reason to leave
        ┌───────────────▼────────────────────────────┐
        │  THE ROAD: trader hauls · hunter escorts ·  │
        │  thief ambushes · caravan arrives · bounty  │
        └───────────────┬────────────────────────────┘
                        │ return with goods, gold, a story
        ┌───────────────▼────────────────────────────┐
        │  THE HALL: guild · faction · vocation ·     │
        │  letter · event · standing                  │
        └────────────────────────────────────────────┘
```

The square is the game. The road exists so the square has news. The hall exists so
the square has regulars.

---

## 5. Waves

Each wave is playable on its own and each one is a "walk around it and it works"
deliverable, not a migration milestone.

### W1 — The Square (presence and expression)

The wave that makes the hub a place.

| # | Work | Notes |
|---|---|---|
| W1.1 | **Spawn moves to the square** — **DONE** | `AURELIA_STARTING_SPAWN` is now a dedicated anchor at (0, 58) on the square in front of the citadel gate (curtain wall z = 44, gate on x = 0), no longer derived from `AURELIA_SPAWN_ZONES[0]`. The zone table stays the mob roster (`sunwell-meadow` is still the starting/unlocked ZONE and the waypoint), so moving the spawn never again means reordering a district's worth of enemies. The server ring (`createAureliaFrontierSpawnPoints`) is 16 points on a 3 m circle around the anchor, seated on `getAureliaWalkableSurfaceHeightAt`; the client registers the same anchor. The square sits inside the `crownspire` safe-zone rim (radius 92), which is what keeps the hub mob-free even though the doubled `crownspire-approach`/`greenford-fields` discs cover it. 72 shared/server tests + the client spawn suites, mutation-checked (re-deriving from zones[0] fails 2, ring back at Sunwell fails 1) |
| W1.2 | **Nameplates** — **DONE** | `PlayerNameplates` (4-runtime/ui): pooled billboard sprites, one 512×128 `CanvasTexture` per player repainted only on change, name + dead state, distance-culled at `CHAT_LOCAL_RANGE_M`. `PlayerModelSystem.forEachRemoteNameplateTarget` is the producer: name from the replicated snapshot (fallback: player id; sparse snapshots never wipe it), feet position (avatar group world position, NOT the capsule centre), head height MEASURED from the drawn body. Wired in `AureliaFrontierRuntimeDirector` (ticks after player models, disposes with the director not the pack) and `bootstrapClientRuntime`. 18 tests, mutation-checked. **Not committed yet** |
| W1.3 | **Emote pose channel** — **DONE** | `AVATAR_EMOTE` wire message + `parseAvatarEmoteCommand` / `AVATAR_EMOTE_DURATIONS_MS` in shared (`gameplay/avatar-emote.ts`); the server resolves `/sit /kneel /wave /salute /point /dance /lean` in `ChatSystem` and rebroadcasts local-range with the authored duration (sender included); `PlayerModelSystem.applyEmotePose` blends the rig from rest, speed-gated so movement cancels the pose on **every** client (planar speed is replicated) and expiry decays it back instead of snapping. 18 tests, mutation-checked (removing the speed gate fails the cancel case) |
| W1.4 | **`/me` and text emotes** — **DONE (both halves)** | Chat half `e1d67928` (server resolve/force-local/persist-before-broadcast, three-outcome parse). Overhead half: `ChatBubbles` (4-runtime/ui) — pooled canvas sprites above the speaker, local-range `say` + `emote` lines only (global has no "here"; history has no `senderId`), fade + expiry + slot reuse. `ChatMessage.senderId` added (absent on pre-W1.4 history lines → no bubble). **Live wiring gap fixed**: the client's `MultiplayerClient` message switch had NO `CHAT_MESSAGE` case — the server had broadcast chat since e1d67928 and the client dropped every packet (`default: break`); `CHAT_MESSAGE` + `AVATAR_EMOTE` + `PLAYER_STATUS` cases added, and `ChatSystem.receive` no longer re-emits the bus event (the receive path would have looped the moment the network case existed). 9 bubble tests + 21 W1.7 tests |
| W1.5 | **Sittable props + SeatRegistry** — **DONE (v1)** | `AURELIA_SEATS` shared registry (4 axis-aligned benches around the well). **The square content lives in the LIVE world builder** (`AureliaFrontierWorldBuilder.ts`, after the citadel section) — the first attempt went into `AureliaFrontierWorldBuilder.settlements.ts`, which is dead code with **zero call sites** (the doctrine's "constructed is not wired"; caught live: the plaza stayed empty). Well + roof, 4 benches, 4 lanterns, notice board, 2 planters. E near a bench (no entity in reach) plays the `sit` pose **in place** — NO position snap: the local entity is server-authoritative, so a client-side teleport was corrected back by reconciliation and the correction's speed spike tripped the emote's movement gate ("briefly sits, then bugs"). The props are decorative for collision (the authority reads the shared structures table on both sides; client-only colliders would desync raycasts) — solid benches go in the shared table in W2. Server-arbitrated seat snap (`seat_use`) + `/sit` from E are the follow-ups. 5 + 3 tests |
| W1.6 | **Square ambience** — **DONE (v1)** | The zone-audio path was DOUBLY dead: `zone-audio.ts` profiles named 8 ambient tracks (`ambient_meadow` … `ambient_keep`) that `GameAudioManager.registerDefaults` never registered (playMusic returned at `if (!track) return`), AND the director's `audioPort` was never passed at all (bootstrap). Fixed both: 9 ambient pad tracks (incl. `ambient_default`) registered; bootstrap passes the port (stop+play crossfade for v1 + `getAudioEngine`); the hub square layers the previously-unwired `AureliaBeats` sequencer (master 0.35, positioned at the well) over the crownspire pad — started in the crownspire region, stopped on mode exit and dispose (its own RAF is nobody else's to stop). 3 tests (every profile's track exists; beds quiet/looping; hub bed is `ambient_citadel`) |
| W1.7 | **Status line** — **DONE** | `PLAYER_STATUS` wire message + `parseAvatarStatusCommand` / `formatAvatarStatus` / `AVATAR_STATUS_DURATIONS_MS` in shared (`gameplay/avatar-status.ts`); the server resolves `/afk [note] /rp [note] /ooc [note]` in `ChatSystem`, formats the line server-side (`AFK — back at six`, note HTML-escaped) and rebroadcasts local-range; `PlayerModelSystem.setStatusLine` stores it per remote record with the server's hold (expiry in `update()`), the nameplate target carries `status`, and `PlayerNameplates` renders the second row (repaint keyed on status). 21 tests |

**Acceptance:** two clients, one square. Both see the other's name, title and status;
sit on the same bench; `/me` appears in both chat logs and over the right head; the
square has sound; nobody stands in the water because the spawn moved.

### W2 — The Stalls (player commerce and identity)

| # | Work | Notes |
|---|---|---|
| W2.1 | **A real castle vendor** | Add a Crownspire entry to `AURELIA_VENDORS` *and* replace the placeholder pricing with `VendorTradingEngine` (dead `1-kernel/vendor`, 388 lines: stock, buyback, reputation). The live `AureliaVendorHUD` already renders vendor definitions |
| W2.2 | **Bank panel** | Server `bank_deposit` / `bank_withdraw` / `bank_state` already exist; the client has no panel. Persist stash tabs through the `CharacterRecord` slot |
| W2.3 | **Player stalls** | `PlayerTradeStallService` (dead, `1-kernel/economy`) becomes the stall state owner; the dead `GuildTradeStallUIBridge` contributes *behaviour only* (browse, buy, rename). Server-owned, because a stall is a second player's inventory |
| W2.4 | **Outfits** | `TransmogCosmeticEngine` (dead) over `setAvatarCosmeticProduct` (`AvatarBuilder.ts:358`). RP is bought in looks. Cheapest identity system in the repo |
| W2.5 | **Tips** | `/tip <player> <amount>` → server transfer. One command, enormous social value |
| W2.6 | **Friends list UI** | Server `social_*` (6 commands) is complete; no client panel. A hub game needs "who is on" |

**Acceptance:** buy from the castle vendor, bank the gold, reconnect and it is still
there; open a stall, have a second client buy from it, gold moves server-side only;
change outfit and the other client sees it.

### W3 — The Road (completing the Silkroad triangle)

| # | Work | Notes |
|---|---|---|
| W3.1 | **Server authority for caravans** | Add `caravan_start` / `caravan_attack` / `caravan_loot` to `GameplayCommands.ts` and a `CaravanRuntime` on the server. The client keeps predicting; the wagon that two players see becomes one wagon |
| W3.2 | **The trader job** | Fourth entry in `FRONTIER_JOBS`: buys cargo at Crownspire, sells at the far waypoint, loses it if the wagon breaks. `cargoGold` and the route already exist |
| W3.3 | **Hunter escort** | Hunters are paid by the caravan's arrival, not by kills. The existing bounty path (`FrontierJobSystem`) already tracks it |
| W3.4 | **Thief ambush** | Damage the wagon, spill loot, take the bounty. `CARAVAN_CONTESTED` and the safe-zone rules exist |
| W3.5 | **Server authority for jobs** | `job_swear` / `job_cloak` commands; `FrontierJobSystem` becomes the predictor and the tag writer it already is. Without this, a nameplate says "Hunter" because the client said so |
| W3.6 | **Fix the route's first waypoint** | `CARAVAN_ROUTE_WAYPOINTS[0]` is `castle_gate` at **(0, 0)** — the keep's centre. The wagon spawns inside the keep and drives out through a wall. It belongs at the gate (`0, 44`) or on the plaza (`0, 58`) |

**Acceptance:** two clients, one caravan. A trader loads cargo, a hunter escorts, a
thief damages the wagon; both clients see the same HP, the same contested state, and
the same loot on the ground; the gold is conserved.

### W4 — The Hall (belonging)

| # | Work | Notes |
|---|---|---|
| W4.1 | **Guilds** | `GuildEngineCore` (dead, 468 lines) + guild commands + a hall interior in the citadel's unused `inner_hall`. Guild tag on the nameplate |
| W4.2 | **Vocations** | pilgrim · vagabond · hermit · guard. Server-owned, persisted, shown on the nameplate. See §6 |
| W4.3 | **Letters** | `PlayerMailAuctionEngine` (dead, 449 lines) — use the **mail** half, not the auction half. RP is letters. Attachments, expiry, offline delivery |
| W4.4 | **Notice board** | A board prop on the square + a small UI: guilds post events, players post "looking for work". This is the auction house's social successor |
| W4.5 | **Town guard behaviour** | `TownBountyGuardEngine` (dead, `1-kernel/faction`) gives the gate guard a job: fine, chase, jail. Ties to the guard *vocation* |
| W4.6 | **Badges, not ladders** | `AchievementEngineCore` (dead, 413 lines) as visible social milestones ("first caravan arrived", "hundredth ale"). Deliberately **not** a seasonal ladder |

**Acceptance:** a guild forms, a member's tag shows on their nameplate, a letter with
an attachment survives a deploy, a vocation choice persists, and the guard reacts to a
thief in the square.

---

## 6. Vocations — the RP axis

A **job** is faction alignment (Silkroad): trader, hunter, thief. A **vocation** is
how you spend your day (RP): pilgrim, vagabond, hermit, guard.

They are orthogonal on purpose. A pilgrim can be a hunter. A guard can be a thief on
the side — which is the best story in the whole design, and it is only possible
because the axes are separate.

Each vocation is four things and nothing more:

| | pilgrim | vagabond | hermit | guard |
|---|---|---|---|---|
| **Title** (nameplate) | Pilgrim of the Spire | Vagabond | Hermit | Guard of Crownspire |
| **Place** | a shrine on the road | anywhere; sleeps rough | a cave or camp outside the wall | a post at the gate |
| **One rule** | blessing at the shrine (small buff) | can rest anywhere, no inn needed | campfire rest heals faster | can fine/ detain a wanted thief |
| **Social affordance** | leads a procession event | begs / busks for tips | trades in herbs and lore | opens and closes the gate at night |

Rules of construction, from this repo's own doctrine:

- **Server-owned and persisted.** A title another player reads cannot be a client
  field. It goes in `CharacterRecord` with a schema migration.
- **No power.** A vocation must never gate damage or health. The moment it does, it
  is a class, and the RP frame collapses into a treadmill.
- **One place each.** A vocation with no location is a menu entry. The shrine, the
  cave, the post and the road are content work, and they are what make the choice
  mean something.
- **One owner.** Vocation lives in `packages/shared-contracts/src/gameplay/vocation.ts`
  because both the client (nameplate) and the server (authority, persistence) read it.

---

## 7. Authority rules for this program

Applies to every wave; the same table as the definition of done, specialised:

| Thing | Owner | Why |
|---|---|---|
| Name, job, vocation, status | **server** | read by other players |
| Emote / sit | **server, predicted** | a seat must not be double-booked; an emote is visible |
| Chat, `/me` | **server** (already) | already authoritative |
| Vendor stock and prices | **server** | gold conservation |
| Player stall contents | **server** | it is a second player's inventory |
| Caravan position, HP, cargo | **server** | two players, one wagon |
| Guild roster, rank, tag | **server** | social truth |
| Mail, attachments | **server** | offline delivery |
| Pose blend, camera, bubble layout | **client** | presentation only |
| Ambience mix, prop placement | **client** | the world, not the state |

The negative rule that follows: **a docblock may not claim authority the code does
not have.** Three components currently do (§3.4). Fixing the claim is part of fixing
the system — a false guarantee in a header is worse than no header, and it is exactly
the shape AGENTS.md §3 calls out.

---

## 8. Content — the square itself

Coordinates are the real ones from `CITADEL_TERRACE` and the citadel builder.

```
                     z = -46  curtain wall
        ┌──────────────────────────────────────┐
        │        keep (30 × 24 at 0,0)         │
        │        inner hall (0, -32)  ← guild  │
        │                                      │
        │   tower                tower         │
        │  (-42,-26)            (42,-26)       │
        │                                      │
        │  terrace slab 60 × 60, top at keep   │
        └───────────────┬──────────────────────┘
                        │  GATE  z = 44, x ∈ [-4, 4]
   ═════════════════════╪═══════════════════════   ← curtain wall, z = 44
                        │
        ┌───────────────▼──────────────────────┐
        │        T H E   S Q U A R E           │   z ≈ 50 … 82
        │                                      │
        │  stalls ▸ ▸ ▸ ▸        ◂ ▸ ▸ ▸ stalls │   x ∈ [-38, 38]
        │        notice board                  │
        │     benches · tables · well          │
        │        ═══ fountain ═══              │
        │     stage / busking corner           │
        │                                      │
        └──────────────────────────────────────┘
                        │
                 road → Sunwell (178, 128)
```

- **Vendor row:** 4–6 stalls, two per side, leaving the gate axis clear so the
  caravan has a road out.
- **Seating:** two clusters (a quiet one north-west, a loud one near the stage), each
  with a bench ring and a table. Seats are the whole point of W1.5.
- **Notice board:** at the gate axis, the first thing you see walking out.
- **Spawn:** just outside the gate, facing the square, so the keep is behind you and
  the market is in front.
- **NPCs:** the guard at (0, 44) gains a post and a greeting; add a hermit outside
  the wall, a pilgrim at a shrine on the road, and a busker on the stage.

---

## 9. What we are deliberately not building

The audit found ~64k lines of orphaned work. A program that integrates all of it
would be a decade long. These are parked, with the reason, so a later session does
not read the audit and think they were forgotten:

| Parked | Reason |
|---|---|
| Dungeon generators (BSP, cellular caves, graph resolver, tile layout) | The product is a town, not a crawl. `enter_dungeon_portal` exists; the content does not need to |
| Boss encounter phases, elite modifiers | Combat in the hub is a nuisance, not the point. The frontier already has `FrontierBossControllerSystem` if a world boss is ever wanted |
| Seasonal ladders | A ladder is the opposite of a hangout |
| Auction house | Replaced by **letters + the notice board**. An auction house is a shop; the board is a conversation |
| Horadric cube crafting (2 duplicate implementations) | The alchemy/reinforcement loop (`FrontierAlchemySystem`) already owns upgrades |
| Gear treadmill: sockets, runewords, set bonuses | Not needed until there is a reason to chase power. Park with the dungeon content |
| Loot tables, D2 drop rules | The frontier loot path is live; the hub needs a shop, not a drop table |
| Combat execution / damage maths duplicates | `WeaponSystem` + `PhysicalDamage` are live and dirty with in-flight work. Do not touch |
| `2-gameplay/*`, `3-ui/*`, `4-app/*`, `bootloader.ts`, `client/src/engine/*`, `ServerNetcodeRelay` | Would create a second owner. Unchanged from the audit's §3.5 |

Vocations, guilds, factions, mail and the trader leg are **not** in this table — they
are the point.

---

## 10. Order and cost

| Wave | Depends on | Delivers | Rough size |
|---|---|---|---|
| **W1 The Square** | nothing | the place exists and has presence | 1.5–2 weeks |
| **W2 The Stalls** | W1 (a square to put them in) | money, looks, friends | 1.5–2 weeks |
| **W3 The Road** | W2 (goods), server authority pass | the Silkroad triangle closes | 2 weeks |
| **W4 The Hall** | W1–W3 | belonging | 2 weeks |

W1.4 (`/me`) and W1.2 (nameplates) are the two cheapest items in the whole document
and between them do more for "this is an RP world" than any other pair. If only one
day of work is available, do those two.

W3.1/W3.5 (caravan and job authority) are the highest-risk items, because they change
a live system's truth model. They are also non-negotiable once two players share a
square — which is the entire premise.

---

## 11. Next action

**W1 is complete (v1)**: spawn anchor, nameplates, emote poses, chat + overhead bubbles, seats + square content, ambience, status lines — all uncommitted, all tested (213 tests across the W1 suites), type-check + architecture + doctrine + authority green. The hub square is now a place: you arrive at the gate, the well and benches are in front of you, music plays, you can sit, wave, emote and wear a status.

Known v1 follow-ups, in value order:

- **W1.4b / W1.5b — seat E emits `/sit`:** the seat snap is client-side; remote players see the teleport but not the pose. Needs a chat-send port on the composition (or a server `seat_use` command) — the plan's "server owns sit, no double-booking" endgame.
- **W1.1b — facing: DONE (the bug half).** The pre-existing inconsistency is real
  and is now fixed. It was **not** a one-line fix: the conversion lived at one of
  **seven** sites. Five draw a group from wire space (`spawnPlayer`,
  `handleRespawn`, `syncVisualTransformsNow`, the interpolation tick, and the local
  bind — the only one that had the `+π`), and two read a *drawn* yaw back into *wire*
  space (`_queueTransformUpdate`'s `prevRot`, plus a shadowed fallback in
  `syncFromPayload`). The read-backs are the half a draw-site fix leaves behind: a
  player standing still snaps a half-turn on the first sparse packet and creeps back,
  which reads as netcode and would be debugged in the wrong layer. The offset is now
  `AVATAR_FACING_OFFSET` + `toAvatarFacingYaw` / `toEntityYawFromAvatar` in
  `AvatarBuilder.ts` — the module that authors the +Z face — with the round trip exact
  (no wrapping; shortest-arc interpolation is a separate, pre-existing bug). Fixed for
  free: `WeaponPresentationSystem.getRemoteMuzzleOrigin` is a local `+z` offset on the
  group, so remote muzzle flashes were behind the avatar's back and no longer are.
  Guard: `test/client/PlayerModelRemoteFacing.test.ts`, 9 tests — the authored face is
  proven +Z from the built geometry and the drawn face is proven to point along the
  entity's heading, so the constant is *derived*, not asserted as a magic π. One case
  pins WHERE the conversion lives by asserting the entity and the group disagree by
  exactly the offset after settling, which kills the tempting "add π to the
  interpolated value once" fix. Mutation-checked four ways: reverting the three
  `rotation.set` sites fails 6 of 9 ("difference is 3.14…"), the interpolation site
  fails 3, the read-back fails 2 ("difference is 2.72" — the half-turn times the
  un-interpolated fraction), the local site fails 1. One of my own cases did **not**
  fail and was rewritten: the sparse-snapshot test asserted the *settled* position,
  where `alpha` is 1 and `prevRot` no longer matters, so it passed against the defect.
- **W1.1c — spawn heading:** still open, and unrelated to the above. Players spawn
  with the engine-default yaw 0 (three.js yaw 0 faces -Z, which is the citadel from
  the square). Turning them around needs the initial look yaw set per map. Now that
  the avatar actually faces its entity, this is visible rather than masked.
- **W1.6b — fountain/crowd SFX:** the ambient pads and the beat sequencer cover "music"; the fountain/crowd layers need authored or procedural SFX beyond v1's scope.
- **W2 (The Stalls)** is the next wave: castle vendor + bank panel + player-stall licences + outfits + tips + friends list (§5.2). Its first task is the same audit discipline: `AURELIA_VENDORS` has no castle entry yet (§3.1).
- **Doctrine candidate for the lead** (AGENTS.md §3 / `docs/AGENT_DOCTRINE.md` are lead-owned, so this is a request, not an edit): *a unit conversion applied at one call site is not applied, it is an exception.* The local avatar was the only one of seven sites carrying the `+π`, so the one player who could check it was the one it was right for — and the same file already carried `AVATAR_ROOT_OFFSET_Y` as a second instance of the identical shape, which is what made the new one look like an established pattern. The companion rule is the read side: *a field that is drawn in one space and stored in another needs the inverse at every read-back, not just the forward at every write.* Its validator-rule attempt should be resisted: "adds PI to a rotation" fires on correct code (the dead roll is `Math.PI / 2`) and which space a `rotation.y` is in is not visible in the syntax — same exclusion family as the floating origin.

### Verified-but-unwired, found while building W1.4

Commit `bb6b9392` is titled "wire LevelPersistenceService to the AutosaveQueue" and
is accurate about the service: the seam, the three methods and 25 green tests all
exist. `new AutosaveQueue(` appears **only in two test files** — the live
construction site (`bootstrapClientRuntime.ts:1824`) never passes one, so
`scheduleAutosave()` throws in a real session. Corrected in the audit at §8. The
lesson for this program: "the seam is wired" and "the thing is constructed" are two
different facts, and a test that injects its own collaborator proves only the first.

Before W3 touches `CaravanSystem` or `FrontierJobSystem`, the authority claims in
their headers must be corrected, because a fix built on a false guarantee is a fix
aimed at the wrong file.
