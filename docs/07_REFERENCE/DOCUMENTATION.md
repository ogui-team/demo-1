# 📚 DOCUMENTATION GUIDE
## What to Read & When

**Last Updated**: November 9, 2026  
**Status**: Active, v0.3.2 — Layered Engine Architecture

---

# 🚀 START HERE (Your Daily Order)

## 1. ROADMAP_MYTHOS.md
**⏱️ When**: Every morning when you start work  
**📖 What**: Your master execution plan + daily sync instructions  
**🎯 Why**: One document summarizes everything + daily ritual  
**📝 Length**: 30 minutes to skim

## 2. VICTORY_LOG.md
**⏱️ When**: After each milestone completes  
**📖 What**: Your success journal + progress tracking  
**🎯 Why**: See what you've accomplished, build momentum  
**📝 Action**: Add entry each time a feature ships

---

# 🏗️ ARCHITECTURE DOCUMENTS (For Understanding HOW)

## Layer Order Is Law
```
0-foundation  <  1-kernel  <  2-systems  <  3-network  <  4-runtime
```

`client/src/assets/` is layer-null. Imports use the `@engine/*` aliases.
The order is machine-enforced: `npm run validate:architecture`

Never widen a layer's imports to make something work. If a low layer needs a
capability, the capability belongs in a lower layer or in
`packages/shared-contracts`.

---

# 📊 ROADMAP DOCUMENTS (For Understanding WHAT & WHEN)

## MASTER_ROADMAP_v0_1_4_to_v0_1_9.md
**Purpose**: Week-by-week execution breakdown  
**When to Read**: Planning each week  
**Key Sections**: Week 1-9, Features, Timeline, Success Criteria  

## MILESTONE_ROADMAP_v0_1_4_to_v0_1_9.md
**Purpose**: Gameplay features + player experience goals  
**When to Read**: Before each milestone starts  
**Key Sections**: 3 milestones, feature sketches, player moments  

---

# 🎮 ENGINE REFERENCE DOCUMENTS (For Building GAMEPLAY)

### In `/docs/`:

| File | Purpose | When Needed |
|------|---------|-------------|
| 02_ARCHITECTURE/ARCHITECTURE.md | Engine architecture overview | When designing new systems |
| EDITOR_QUICK_START.md | Level editor quick reference | When using editor |
| COMMUNICATION_PROTOCOL.md | Network message format | v0.1.8+ multiplayer work |
| 02_ARCHITECTURE/MODE_SYSTEM.md | Game mode system | Understanding game states |
| STATE_MANAGER.md | State management patterns | Gameplay system design |
| GIZMO_SYSTEM_GUIDE.md | Editor gizmo tools | Editor work |
| SELECTION_SYSTEM_GUIDE.md | Entity selection system | Selection-based features |
| EVENTS.md | Event system reference | Event-based gameplay |
| NETCODE_MEMORY_UPGRADE_PLAN.md | Multiplayer optimization ideas | v0.1.8+ planning |

---

# 🎮 NEW GAMEPLAY SYSTEMS (v0.3.2 Features)

The following systems were recently implemented and are **live in the engine**:

## NPC Conversation System
**File**: `client/src/2-systems/gameplay/systems/npc/NPCConversationSystem.ts`

Classic RPG conversation flow with quest-giving NPCs. Walk up to an NPC, press **E** to open dialogue.

**NPCs and their dialogue:**
| NPC | Location | Dialogue |
|-----|----------|----------|
| Sunwell Bounty Board | Sunwell Meadow | Kill-ladder quests (frontier_kill_50/500/1000) |
| Sunwell Smith | Sunwell Meadow | Daily quests (frontier_daily_smith) |
| Castle Guard | Crownspire Citadel gates | frontier_guard_introduction |
| King Aldric | Castle Gate (0, 12) | frontier_meet_the_king → frontier_supply_the_caravan |
| Skyclasp Warden | Skyclasp Sunspire (980, 1180) | quest_skyclasp_ascent |
| Sunwell Merchant | Sunwell Meadow | frontier_merchant_supplies + vendor trade |

**Conversation options:**
- **Chitchat** — Random flavour text, stay in conversation
- **Accept** — Accept a quest offered by this NPC
- **Claim** — Turn in a completed quest
- **Trade** (Merchant only) — Open the vendor shop
- **Leave** — Close conversation

## Vendor / Trade System
**File**: `client/src/4-runtime/ui/AureliaVendorHUD.ts`

The Sunwell Merchant is a vendor at (178, 116) in Sunwell Meadow. Press **E**, select **Trade**, and a shop opens with:

| Item | Price | Stock | Description |
|------|-------|-------|-------------|
| health_small | 25 gold | 12 | Restores 25 HP |
| stim_pack | 15 gold | 12 | Restores 10 HP |
| ammo_9mm | 30 gold | 20 | 15-round box of 9 mm ammo |
| shotgun_shells | 35 gold | 20 | 8 shotgun shells |
| frontier_elixir | 180 gold | 6 | Refinement elixir (smith needs one per +roll) |

## Quest System
**File**: `packages/shared-contracts/src/gameplay/frontier-quests.ts`

Quest chain gating the caravan:

1. **frontier_meet_the_king** — Walk to Castle Gate, talk to King Aldric (visit objective). Given by Sunwell Bounty Board.
2. **frontier_supply_the_caravan** — Kill 50 frontier beasts, return to King. Given by King Aldric.
3. **frontier_guard_introduction** — Visit Castle Guard at citadel gates.
4. **frontier_merchant_supplies** — Visit Sunwell Merchant at meadow.

**Rewards:** Gold, items, weapon tier steps, XP. Claiming `frontier_supply_the_caravan` authorises caravan departures.

## Flight Master System
**File**: `client/src/2-systems/gameplay/systems/world/FlightMasterSystem.ts`

WoW-style flight paths between regions. Unlock a path by discovering **both** origin and destination regions via waypoints. Only fly **from** your current region.

**Active path:** Sunwell Meadow → Crownspire Citadel (40s, 60 gold)

Open the Waypoint panel → "Fly" tab to see available flights from your current region.

## Crownspire Citadel Terracing
**File**: `packages/shared-contracts/src/spatial/aurelia-terrain.ts`

Three terrace levels you walk up:

| Level | Height | What's There |
|-------|--------|--------------|
| Sunwell Meadow | 3.9 m | Spawn, merchant, bounty board |
| Town Terrace | 6 m | Houses below the keep |
| Castle Keep | 10 m | King Aldric, citadel |

---

# 🗂️ CLEANED UP (What We Deleted)

## ✅ Archive Deleted (41 files)
- `/docs/archive/v0-1-2-phase1/` - v0.1.2 phase planning
- `/docs/archive/sprints-a-b-c/` - v0.1.2 sprint execution
- `/docs/archive/diagnostics/` - Old debugging guides
- Many other v0.1.2 reference docs

**Reason**: Those were from superseded development phase (v0.1.2). We moved forward.

## ✅ Legacy Files Deleted (11 files)
- `CURRENT_STATUS_v0_1_3.md` - Old version status
- `v0_1_4_ATTACK_PLAN.md` - Superseded by full roadmap
- `PHASE_2A_IMPLEMENTATION_COMPLETE.md` - v0.1.2 phase recap
- `DOMAIN_INTERFACE_CONTRACT.md` - Old architecture approach
- `CLEANUP_SUMMARY.md` - Old analysis
- `REFACTORING_2026.md` - Old refactoring plan
- `EXECUTIVE_SUMMARY.md` - Old executive summary
- `CODEBASE_STRUCTURE_ANALYSIS.json` - Outdated snapshot
- 5x `SPEC_*.md` files - Old specifications

**Why**: All superseded by v0.3.2 roadmap. Clean slate = clear thinking.

---

# 📖 CURRENT DOCUMENTATION COUNT

**Root (8 files):**
- ROADMAP_MYTHOS.md ← **MASTER REFERENCE**
- MASTER_ROADMAP_v0_1_4_to_v0_1_9.md
- MILESTONE_ROADMAP_v0_1_4_to_v0_1_9.md
- TRANSACTIONAL_KERNEL_DIRECTIVE.md
- TRANSACTIONAL_KERNEL_FINAL_SUMMARY.md
- TRANSACTIONAL_KERNEL_INTEGRATION_GUIDE.md
- VICTORY_LOG.md ← **NEW** (Your Success Journal)
- README.md

**/docs (12 files):**
- 02_ARCHITECTURE/ARCHITECTURE.md
- EDITOR_QUICK_START.md
- COMMUNICATION_PROTOCOL.md
- 02_ARCHITECTURE/MODE_SYSTEM.md
- STATE_MANAGER.md
- GIZMO_SYSTEM_GUIDE.md
- SELECTION_SYSTEM_GUIDE.md
- EVENTS.md
- NETCODE_MEMORY_UPGRADE_PLAN.md
- 01_GUIDES/LAZY_LOAD_DEBUG_SCRIPT.js
- 05_PERFORMANCE/LAZY_LOAD_INTEGRATION.md
- 05_PERFORMANCE/NETCODE_MEMORY_UPGRADE_PLAN.md

**Total**: 20 active documentation files

---

# 🎯 YOUR DOCUMENTATION WORKFLOW

## Each Morning:
1. Open **ROADMAP_MYTHOS.md**
2. Check "CURRENT SPRINT" section
3. Copy the Daily-Mythos-Sync template
4. Check in with me for today's exact tasks

## After Each Milestone:
1. Open **VICTORY_LOG.md**
2. Add new entry describing what shipped
3. Screenshot the feature
4. Celebrate your progress

## When Stuck on Code:
1. Check **STATE_MANAGER.md** or relevant system doc in `/docs/`
2. No answer? Check **02_ARCHITECTURE/ARCHITECTURE.md**

## Planning Next Milestone:
1. Read **MASTER_ROADMAP_v0_1_4_to_v0_1_9.md** (that week)
2. Read **MILESTONE_ROADMAP_v0_1_4_to_v0_1_9.md** (gameplay details)
3. Start coding

---

# ✨ RECENT FEATURES SHIPPED (v0.3.2 Sprint)

### Sunwell Merchant + Vendor Trade
- Merchant NPC at Sunwell Meadow (178, 116) interactable via **E**
- 3-option conversation: Chitchat / Trade / Leave (+ quests)
- Trade opens `AureliaVendorHUD` with stocked inventory
- Voiced via `merchant` mumble voice (pitch 165 Hz, triangle wave)

### Castle Guard + King Aldric
- Both interactable via **E** with full dialogue
- King's quest chain: meet the king → supply caravan (kill 50) → claim → caravan departs
- Guard offers `frontier_guard_introduction` visit quest

### Caravan System Actually Starts
- `QUEST_STATE` now emitted on `gameBus` (multiplayer + singleplayer)
- `startConvoy` retried when `frontier_supply_the_caravan` is claimable
- `beginMovement` wired so the wagon departs Castle Gate

### Flight Master System
- Region-based flight path unlocking (discover both ends via waypoints)
- Sunwell → Crownspire path activated
- "Fly to..." tab visible in WaypointUI

### Crownspire Citadel Terraces
- Sunwell Meadow (3.9m) → Town (6m) → Castle Keep (10m)
- Gentle ~12% slopes (walkable, not walls)

### skyclasp_warden
- Dialogue added (was showing `"..."` fallback)
- Gives `quest_skyclasp_ascent` at Skyclasp Sunspire

---

# 🏆 NEW SYSTEM: VICTORY_LOG.md

Every time you hit a milestone, add an entry:

```markdown
## ✅ v0.1.X COMPLETE: [Feature Name]

**When**: [Date]
**How Long**: [Time taken]
**What Changed**: [What's now possible]
**Next**: [What comes next]
**Screenshot**: [Link or description]
```

This becomes your **success journal**. In 9 weeks, you'll look back and see:
- 1,050 lines written (architecture)
- 20+ gameplay features shipped
- 3 milestones complete
- From concept → playable MP game

That's your **motivation fuel**. 🔥

---

**Status**: Documentation is CURRENT  
**You**: Ready to build  
**Next Step**: Tomorrow morning, open ROADMAP_MYTHOS.md and start v0.3.2 STEP 1

🚀 Let's ship!
