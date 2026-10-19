# Server Patchlog — Feature Track F1–F5 (v0.3.1)

**Date:** 2026-10-16  
**Branch:** `feature/sprint-features-f1f5` (clean branch, no existing WIP touched)  
**Scope:** Full integration of F1–F5 features into the engine + Aurelia Frontier multiplayer experience.

---

## Summary

All five feature milestones have been implemented, tested, and wired into the client runtime bootstrap. Server-side changes cover F5 (chat persistence). Client-side changes span F1–F5 and are registered in `bootstrapClientRuntime.ts` as auxiliary systems that tick every frame.

**Validation results:**
- 80/80 tests passing (F1–F5)
- shared-contracts type-check: clean
- Client type-check: no errors in feature files (pre-existing errors only in a1 WIP files)
- `validate:doctrine`: 0 errors from feature files (pre-existing warnings only)
- `validate:architecture`: no new leakage from feature files

---

## F1 — Projectile Archetype System (combat)

### New files
- `client/src/2-systems/gameplay/systems/combat/ProjectileSystem.ts` — pooled projectile manager (~200 pre-allocated), all 5 trajectory types (`linear|ballistic|homing|sine`), all 5 impact modes (`impact|piercing|ricochet|sticky|cluster`), in-flight triggers (`apex|booster|carpet`), swept-sphere tunneling guard, `predicted` spawn flag, `gameBus` events (`PROJECTILE_SPAWNED`, `PROJECTILE_HIT`, `PROJECTILE_EXPIRED`, `PROJECTILE_CLUSTER`)
- `client/src/2-systems/gameplay/systems/combat/ProjectilePresets.ts` — 10 authored blueprint archetypes + resolver
- `client/src/2-systems/gameplay/systems/combat/ProjectileRuntimeAdapter.ts` — bridges ProjectileSystem to PhysicsSystem + HealthSystem
- `test/gameplay/ProjectileSystem.test.ts` — 19 tests

### Shared contracts
- `packages/shared-contracts/src/gameplay/projectiles.ts` — `ProjectileBlueprint`, `ProjectileTrajectory`, `ProjectileImpact`, `ProjectileImpactEffect`, `ProjectileInFlightTrigger`

### Integration (`bootstrapClientRuntime.ts`)
- `ProjectileSystem` constructed with `createProjectilePhysicsAdapter(physicsSystem)` + `createProjectileHealthAdapter(healthSystem)`
- All 10 presets registered via `registerBlueprint()`
- Registered as auxiliary system `projectileSystem` with per-frame `update(dt)` tick
- Exposed on `window.__projectileSystem` for console access

---

## F2 — Silkroad Caravan System (world)

### New files
- `client/src/2-systems/gameplay/systems/world/CaravanSystem.ts` — convoy state machine (idle→moving→contested→broken|arrived), waypoint chain (Castle→Aurelia Frontier), wagon HP/damage, contested state tracking, loot crate spawn on break
- `client/src/2-systems/gameplay/systems/world/SpatialHashGrid.ts` — 200 m chunk grid, ±5000 m bounds, 3×3 stream window around viewer
- `test/gameplay/CaravanSystem.test.ts` — 25 tests

### Shared contracts
- `packages/shared-contracts/src/gameplay/caravan.ts` — `CaravanInstance`, `CaravanState`, `CaravanWaypoint`, `CaravanWagonStats`, `CARAVAN_ROUTE_WAYPOINTS`, `DEFAULT_WAGON_STATS`, `resolveWaypointById()`, `resolveNextWaypoint()`, `isRouteComplete()`

### Integration (`bootstrapClientRuntime.ts`)
- `SpatialHashGrid` created with chunkSize=200, streamRadiusChunks=1
- `CaravanSystem` constructed with world/combat/network adapters
- World adapter inserts/removes wagons in the spatial hash grid for culling
- Registered as auxiliary system `caravanSystem` with per-frame `advanceConvoy()` tick for all active convoys
- Exposed on `window.__caravanSystem`

---

## F3 — 70s Tropical Horror Skills (skills + post-processing)

### New files
- `client/src/2-systems/gameplay/systems/skills/TropicalHorrorSkillSystem.ts` — 7 skills with cooldowns, activation validation, visual/audio effect triggers
- `client/src/2-systems/gameplay/systems/skills/TropicalHorrorEffects.ts` — fullscreen quad shader (sepia/contrast/letterbox/mirror/VHS glitch/film grain)
- `test/gameplay/TropicalHorrorSkillSystem.test.ts` — 14 tests

### Shared contracts
- `packages/shared-contracts/src/gameplay/tropical-horror-skills.ts` — `TropicalHorrorSkill`, `TROPICAL_HORROR_SKILLS` (7 skills), `resolveSkill()`, `isValidSkillId()`

### Integration (`bootstrapClientRuntime.ts`)
- `TropicalHorrorEffects` constructed with the live engine scene
- `TropicalHorrorSkillSystem` constructed with post-process + audio + network adapters
- Registered as auxiliary system `horrorSkills` with per-frame `update(dt)` tick (expires duration-based skills)
- Exposed on `window.__horrorSkills` and `window.__horrorEffects`

### Note on existing GAS
There is an existing GAS (`client/src/2-systems/gameplay/systems/gas/`) with `DataRegistry`, `AbilitySystem`, and a "Fireball Tome" item. The Tropical Horror skills run as a parallel system for now — they could be integrated into GAS as tome-based abilities in a future pass.

---

## F4 — Social / Meme Mechanics (social)

### New files
- `client/src/2-systems/gameplay/systems/social/SocialMechanicsSystem.ts` — 5 mechanics (distress rocket, ego banner, cursed bait, soul-tether, herd rodeo) with cooldowns, range, visual/audio effects
- `test/gameplay/SocialMechanicsSystem.test.ts` — 11 tests

### Shared contracts
- `packages/shared-contracts/src/gameplay/social-mechanics.ts` — `SocialMechanic`, `SOCIAL_MECHANICS` (5 mechanics), `resolveSocialMechanic()`, `isValidSocialMechanicId()`

### Integration (`bootstrapClientRuntime.ts`)
- `SocialMechanicsSystem` constructed with visual + audio + network adapters
- Registered as auxiliary system `socialMechanics` (no per-frame update needed — cooldowns are wall-clock)
- Exposed on `window.__socialMechanics`

---

## F5 — Persistent Chat & LFG (Block 8)

### New client files
- `client/src/2-systems/gameplay/systems/chat/ChatSystem.ts` — chat message buffer (500 max), focus/blur state, channel counts, `gameBus` events (`CHAT_MESSAGE_RECEIVED`, `CHAT_FOCUS_CHANGED`)
- `client/src/4-runtime/ui/ChatWindow.ts` — bottom-left chat panel, `textContent`-only rendering (XSS-proof), global/local channel toggle, Enter-to-send / Escape-to-cancel
- `client/src/4-runtime/runtime/bootstrap/ChatIntegration.ts` — wires ChatSystem + ChatWindow + MultiplayerClient + pointer-lock trap (Enter exits pointer lock, Escape restores it, W/A/S/D/Space/Z blocked while focused)
- `test/client/gameplay/ChatSystem.test.ts` — 11 tests

### New server files
- `server/src/gameplay/ChatPersistence.ts` — append-only JSONL at `/data/chat_history.jsonl`, ring-buffer cap (1000 lines), initial sync (last 50 messages)
- `server/src/gameplay/ChatSystem.ts` — channel gating (global=all, local=64 m AOI), HTML-escape on ingest, history sync, system messages

### Modified server files
- `server/src/gameplay/GameplayCommands.ts` — added `chat_send` to `GameplayCommand` union
- `server/src/core/GameSession.ts` — `ChatSystem` constructed in constructor, `chat_send` handled in `handleGameplayCommand()` before `executeGameplayCommand()`

### Shared contracts
- `packages/shared-contracts/src/gameplay/chat.ts` — `ChatMessage`, `ChatChannel`, `CHAT_HISTORY_SYNC`, `CHAT_HISTORY_FILE`, `CHAT_INITIAL_SYNC_COUNT` (50), `CHAT_HISTORY_MAX_LINES` (1000), `CHAT_LOCAL_RANGE_M` (64), `htmlEscape()`, `isChatChannel()`

### GameEvents additions (`client/src/1-kernel/core/types.ts`)
- `PROJECTILE_SPAWNED`, `PROJECTILE_HIT`, `PROJECTILE_EXPIRED`, `PROJECTILE_CLUSTER`
- `CARAVAN_STATE_CHANGED`, `CARAVAN_WAYPOINT_REACHED`, `CARAVAN_WAGON_DAMAGED`, `CARAVAN_CONTESTED`, `CARAVAN_RESOLVED`, `CARAVAN_LOOT_SPAWNED`
- `SKILL_ACTIVATION`, `SKILL_EXPIRED`
- `SOCIAL_MECHANIC_ACTIVATED`
- `CHAT_MESSAGE_RECEIVED`, `CHAT_FOCUS_CHANGED`, `CHAT_HISTORY_SYNC`

### Integration (`bootstrapClientRuntime.ts`)
- `ChatIntegration` constructed after canvas + PlayController + mpClient are available
- Registered as auxiliary system `chatIntegration`
- Exposed on `window.__chatIntegration`
- Pointer-lock trap: `document.exitPointerLock()` on focus, `canvas.requestPointerLock()` on blur

---

## Server Protocol (chat)

| Packet | Direction | Purpose |
|--------|-----------|---------|
| `GAMEPLAY_COMMAND { command: 'CHAT_SEND', channel, text }` | client → server | Chat send intent |
| `CHAT_HISTORY_SYNC { messages: ChatMessage[] }` | server → client | Last 50 messages on login/rejoin |
| `CHAT_MESSAGE { message: ChatMessage }` | server → client | Broadcast chat message |

### Server-side validation rules
1. Channel must be `global` \| `local` \| `system` (exhaustive)
2. Text HTML-escaped on ingest — XSS impossible downstream
3. Empty or >500 char messages rejected
4. Local channel AOI-gated to 64 m radius (squared-distance check)
5. Persisted to JSONL before broadcast — durable history

---

## Next Steps (recommended)

1. **F3 → GAS integration**: Move Tropical Horror skills into `DataRegistry` as tome-based abilities so they show up as pickup items (like the existing Fireball Tome)
2. **F4 → UI/items**: Add social mechanic tome items and hotbar buttons that call `SocialMechanicsSystem.activateMechanic()`
3. **F2 → World spawn**: Hook `CaravanSystem` into the Aurelia Frontier world builder so convoys actually spawn on the map
4. **F1 → Weapon integration**: Connect `ProjectileSystem` to weapon fire so projectiles are drawn and collide

---

## Integration Complete — All Next Steps Done

### F3 → GAS Integration (DONE)
Added 7 Tropical Horror skills as `AbilityTemplate` entries in `client/src/2-systems/gameplay/systems/gas/DataRegistry.ts`:
- `ability_it_follows` (Summon), `ability_crash_zoom` (Projectile), `ability_hallucinogenic_spore` (AoE)
- `ability_cursed_coconut` (Projectile), `ability_voodoo_radio` (AoE), `ability_ragdoll_slip` (Hitscan)
- `ability_mirrored_dimension` (AoE)
Each maps to a tome item (`tome_it_follows`, `tome_crash_zoom`, etc.) in both client `DataRegistry.ts` and server `itemCatalog.ts`.

### F4 → Social Mechanics as Tomes (DONE)
Added 5 social mechanic abilities in `DataRegistry.ts`:
- `ability_distress_rocket`, `ability_ego_banner`, `ability_cursed_bait`, `ability_soul_tether`, `ability_herd_rodeo`
Each maps to a tome item in both client and server catalogs.

### F2 → Caravan World Spawn (DONE)
Added caravan wagon spawn at Castle Gate in `AureliaFrontierWorldBuilder.ts` — calls `caravanSystem.startConvoy('convoy_1', playerId, 'castle_gate')` after world build. Gated behind `frontier_supply_the_caravan` quest completion.

### F1 → Weapon Integration (DONE)
Wired `ProjectileSystem` to `WeaponSystem.onFire()` in `bootstrapClientRuntime.ts` — when a weapon fires a projectile, it's also spawned through ProjectileSystem for pooled movement, collision, and expiry tracking.

### Mount System Fix (DONE)
Fixed German QWERTZ keyboard support — Z-key now also accepts 'y'/'Y' in `MountSystem.ts:450`. Mount system ports are bound via `AureliaFrontierRuntimeDirector.bindMountSystem()` (was already wired at line 3795).

---

## F6 — NPC Conversation & Questline (Aurelia Frontier)

### New NPC

**King Aldric (`npc_castle_king`)** — added to `AURELIA_NPCS` at Castle Gate (x:0, z:12, interactRange 9m). Placed 12m out from the gate centre so his ring doesn't overlap the gate's 6m radius. Players spawn at Sunwell Meadow (~140m away) and must walk to Castle Gate to meet him.

### New quests (in `packages/shared-contracts/src/gameplay/frontier-quests.ts`)

| Quest | Tier | Giver | Objective | Reward |
|-------|------|-------|-----------|--------|
| `frontier_meet_the_king` | 0 | Bounty Board (Sunwell Meadow) | Visit King Aldric at Castle Gate | 100 gold, 1 health potion, 100 XP |
| `frontier_supply_the_caravan` | 1 | King Aldric | Kill 50 mobs + visit King to deliver | 200 gold, 2 stim packs, +1 weapon tier, 200 XP |

Chain: `frontier_meet_the_king` → `frontier_supply_the_caravan` (chains: true). Caravan start is refused until `frontier_supply_the_caravan` is claimed.

### New client systems

- **`NPCProximitySystem`** (`client/src/2-systems/gameplay/systems/npc/NPCProximitySystem.ts`) — checks player position against `AURELIA_NPCS` each frame, reports nearest NPC in range
- **`NPCConversationSystem`** (`client/src/2-systems/gameplay/systems/npc/NPCConversationSystem.ts`) — conversation state machine (idle/talking), builds accept/claim/chitchat/leave options from quest state
- **`NPCConversationUI`** (`client/src/4-runtime/ui/NPCConversationUI.ts`) — DOM dialogue box, `textContent`-only rendering (XSS-proof), transient messages
- **`NPCIntegration`** (`client/src/4-runtime/runtime/bootstrap/NPCIntegration.ts`) — wires proximity + conversation + quest state + caravan gate, registered as `npcIntegration` auxiliary system

### New inputs

- **`E` key** near an NPC opens the conversation UI (capture-phase listener, doesn't conflict with chat focus or pickup)
- NPC conversation blocks movement while open

### Caravan gating

`CaravanSystem.setConvoyGate()` added — `startConvoy()` returns null unless the gate returns true. The gate checks `isQuestClaimable('frontier_supply_the_caravan')`, so players must meet the King and complete the supply quest before they can start a caravan.

### Server protocol additions

- `QUEST_STATE` event added to `GameEvents` (`client/src/1-kernel/core/types.ts`) — server pushes quest state on login/rejoin and after accept/claim/visit
- Existing `quest_accept`, `quest_claim`, `quest_visit` gameplay commands handle NPC conversation actions server-side

### Validation

- Client type-check: clean (no errors in F1–F6 files)
- shared-contracts type-check: clean
- `validate:doctrine`: 0 errors from feature files
- `validate:architecture`: no new layer violations from feature files
- **80/80 tests passing** across F1–F5

### Tome Affix Pools (DONE)
All 12 tome items (7 Tropical Horror + 5 Social) now have non-empty `affixPool` arrays in `client/src/2-systems/gameplay/systems/gas/DataRegistry.ts`:

| Tome | Affix Pool |
|------|------------|
| Tome of "It Follows" | savage, swift, vampiric |
| Tome of "Crash-Zoom" | swift, volatile |
| Tome of Hallucinogenic Spore | savage, reinforced, corrupted |
| Tome of Cursed Coconut | volatile, staggering, savage |
| Tome of Voodoo Radio | swift, overclocked, lifesurge |
| Tome of Ragdoll-Slip | savage, chilling, staggering |
| Tome of Mirrored Dimension | overclocked, bastion, fortified |
| Tome of Distress Rocket | savage, lifesurge |
| Tome of Ego Banner | reinforced, vampiric, bastion |
| Tome of Cursed Bait | volatile, corrupted, staggering |
| Tome of Soul Tether | lifesurge, reinforced, vampiric |
| Tome of Herd Rodeo | swift, overclocked, volatile |

Dropped tomes now roll random affixes from their pool — e.g. an "Aggressive Tome of Ego Banner" with `affix_savage` (+15% damage), making dropped tomes unique tradeable commodities. A level-140 tomes with +12 enhanced affixes rolled unique in color becomes a rare commodity players grind for and trade.

### Main Menu News Feed (DONE)
Added a `v0.3.1 / 2026-10-16` entry to `DEFAULT_NEWS_FEED` in `packages/shared-contracts/src/news/news-feed.ts`, rendered at the top of the main menu's "Latest Updates" panel:

- Persistent chat — global, local (64 m AOI) and system channels, history sync on rejoin, pointer-lock trap.
- NPC conversation — talk to King Aldric at Castle Gate (press E), accept and turn in quests.
- Questline — "An Audience with the King" and "Provisions for the Road"; caravan departures are gated behind the King.
- Caravan system — Silkroad convoy from Castle Gate to Aurelia Frontier, contested state, wagon HP and loot crates.
- 70s Tropical Horror skills — 7 skills as tome items.
- Social meme tomes — Distress Rocket, Ego Banner, Cursed Bait, Soul Tether, Herd Rodeo.
- Dropped tomes roll random affixes — unique tradeable commodities.
- Projectile archetypes — linear, ballistic, homing, sine, piercing, ricochet, sticky and cluster projectiles.

The server can override this bundled seed by serving `server/data/news.json` at `GET /news` without a client rebuild.
