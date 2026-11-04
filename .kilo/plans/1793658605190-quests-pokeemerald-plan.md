# Quests Integration Plan (pokeemerald-inspired)

**Goal:** Compare pokeemerald's object-event + flag/var quest model against our QuestSystem + NPCConversationSystem + AureliaQuestLog, identify gaps, and plan integration where we lack capability.

**This is a plan file only.** No source files are modified by this document.

---

## 1. What pokeemerald has (verified against source)

| Subsystem | Files | What it does |
|---|---|---|
| Object events | `src/data/object_events/*.h`, `src/object_events.c`, `src/object_event_*.c` | NPCs/mobs with movement types, graphics tables, script triggers on player approach |
| Field script interpreter | `src/field_script.c` | Bytecode script VM: NPC dialogue, movement, conditions, wait frames, flag/var reads |
| Flag/var quest state | `src/data/flags.h`, `src/vars.h` | Boolean flags + numeric variables for quest progression |
| Text box system | `src/text.c`, `src/text_box.c`, `src/menu.c` | Dialogue rendering, choice menus, yes/no prompts |
| Map warp/events | `src/map_events.c` | Per-map event list with coordinates + script triggers |

**Key patterns:**
- **Flag/var state:** Boolean flags (`FLAG_*`) + numeric variables (`VAR_*`) stored as flat arrays, read by scripts at runtime.
- **Object event script:** Each NPC has a script ID; scripts run when the player approaches/interacts.
- **Movement types:** `MOVEMENT_TYPE_*` constants — wander in place, wander around, face player, rotate, etc.
- **Script commands:** `msgbox`, `applymovement`, `waitmovement`, `setflag`, `clearflag`, `setvar`, `compare`, `special`, `release`, `end` — imperative bytecode.

---

## 2. What our engine already has

| Subsystem | Files | What it does |
|---|---|---|
| Quest system (state machine) | `client/src/2-systems/gameplay/systems/quests/QuestSystem.ts` | Per-player progress, kill/visit/gather objectives, daily rollover, chain gating, payout via ports |
| Quest contracts (shared shapes) | `packages/shared-contracts/src/gameplay/quest-contracts.ts` | QuestDefinition, QuestObjective (kill/visit/gather), QuestState, QuestReward — server-authoritative |
| Frontier quest content | `packages/shared-contracts/src/gameplay/frontier-quests.ts` | Authored quest tables: FRONTIER_QUESTS, FRONTIER_KILL_LADDER, FRONTIER_DAILY |
| Quest Log UI | `client/src/4-runtime/ui/AureliaQuestLog.ts` | WoW-style quest tracker: HUD button + panel, server state rendered, no optimistic local state |
| NPC conversation system | `client/src/2-systems/gameplay/systems/npc/NPCConversationSystem.ts` | Conversation flow with quest-giving NPCs, accept/turn-in/chitchat/leave |
| NPC conversation UI | `client/src/4-runtime/ui/NPCConversationUI.ts` | Classic RPG dialogue box rendered in the DOM, caption strip |
| Quest bootstrap wiring | `client/src/4-runtime/runtime/bootstrap/NPCIntegration.ts` | Wires NPCConversationSystem + NPCConversationUI + quest accept/turn-in |

**What we lack vs pokeemerald:**
- Object event system: no per-object script trigger on player approach; NPCs are ECS entities without a movement-type table or script ID.
- Flag/var state: no flat array of boolean flags + numeric variables for quest progression; quest state lives in QuestSystem progress maps instead.
- Field script interpreter: no bytecode script VM for NPC dialogue/movement/conditions; conversation is driven by our conversation system's own state machine.
- Movement types: no wander-in-place/wander-around/face-player/rotate movement type table for NPCs.
- Text box system: NPCConversationUI exists but is simpler; no choice menus with flag-branching dialogue.

---

## 3. Decisions (resolved)

**D1 — Scope:** Integrate **object events + flag/var state** as the transferable pattern from pokeemerald. The field script interpreter (bytecode VM) and text box system are *design references only* — our NPCConversationUI already covers dialogue rendering, and a bytecode VM in TypeScript is not a good fit for our engine.

**D2 — Layer placement:**
- Flag/var state: `packages/shared-contracts/src/gameplay/quest-flags.ts` (shared, server + client can read)
- Object event system: `client/src/2-systems/gameplay/systems/quests/ObjectEventSystem.ts` (2-systems)
- Object event UI trigger: `client/src/4-runtime/ui/ObjectEventTriggerUI.ts` (4-runtime, E key prompt overlay)
- Content: `packages/shared-contracts/src/gameplay/object-events.ts` (authored object event definitions)

**D3 — Authority:** Flag/var state is server-authoritative in multiplayer; client caches a snapshot and sends intents (`SET_FLAG`, `SET_VAR`). In singleplayer, client owns it directly. Matches our existing server-authoritative quest model.

**D4 — Disposal:** ObjectEventSystem registers disposers (event listeners, timers, subscriptions). Matches doctrine disposal rule.

**D5 — No C code is copied.** pokeemerald's C source is a *design reference* for behavior, not source to port.

---

## 4. Gap analysis: pokeemerald vs our engine

| pokeemerald feature | Our equivalent | Gap | Action |
|---|---|---|---|
| Object events (NPC script triggers on approach) | NPCConversationSystem (E key to talk) | No automatic trigger on approach; no movement-type table | Add ObjectEventSystem with per-object script triggers |
| Flag/var state arrays | QuestSystem progress maps | No flat flag/var namespace for general game state | Add QuestFlags shared type + server/client state |
| Field script bytecode VM | NPCConversationSystem state machine | Different paradigm (bytecode vs state machine) | Reference only; adopt flag/var + conditional branching pattern |
| Movement types (`MOVEMENT_TYPE_*`) | None for NPCs | NPCs don't wander or face player automatically | Add movement-type enum + simple wander behavior |
| Text box with flag-branching | NPCConversationUI | No flag-dependent dialogue branches | Add flag-conditioned dialogue lines to NPCConversationSystem |

---

## 5. Phase structure

### Phase 1 — Flag/Var state (shared contracts)

**Objective:** Add a flat flag/var namespace to shared contracts, modeled on pokeemerald's `FLAG_*`/`VAR_*` arrays. Server-authoritative; client caches snapshot.

**Files to create:**
- `packages/shared-contracts/src/gameplay/quest-flags.ts` — `QuestFlagId`, `QuestVarId`, `QuestFlagState`, `QuestVarState`, `QuestFlagsDelta`
- `packages/shared-contracts/src/gameplay/quest-flags.test.ts` — flag set/clear/get, var set/get/increment, delta encoding round-trip, unknown flag rejection

**API surface:**
```ts
export type QuestFlagId = string;
export type QuestVarId = string;
export interface QuestFlagState { [flagId: string]: boolean; }
export interface QuestVarState { [varId: string]: number; }
export interface QuestFlagsDelta {
  flagsSet?: Record<QuestFlagId, boolean>;
  flagsCleared?: QuestFlagId[];
  varsSet?: Record<QuestVarId, number>;
  varsIncremented?: Record<QuestVarId, number>;
}
export function applyQuestFlagsDelta(base: QuestFlagState | QuestVarState, delta: QuestFlagsDelta): ...;
```

**Tests:** `test/shared/quest-flags.*.test.ts`

### Phase 2 — Object Event System (client)

**Objective:** Add per-object script triggers on player approach, modeled on pokeemerald's object event system. NPCs get a movement type and an optional script ID that fires when the player enters range.

**Files to create:**
- `client/src/2-systems/gameplay/systems/quests/ObjectEventSystem.ts` — object event registry, proximity trigger, movement types, script firing
- `client/src/2-systems/gameplay/systems/quests/ObjectEventSystem.test.ts` — trigger on approach, movement type behavior, script ID resolution, disposal

**API surface:**
```ts
export type MovementType = 'none' | 'wander-in-place' | 'wander-around' | 'face-player' | 'rotate';
export interface ObjectEventDefinition {
  id: string;
  npcId: string;
  movementType: MovementType;
  scriptId: string | null;
  triggerRadius: number;
  triggerOnce: boolean;
}
export class ObjectEventSystem {
  register(definition: ObjectEventDefinition): boolean;
  unregister(id: string): void;
  update(playerPosition: {x:number,y:number,z:number}, dt: number): void;
  getTriggered(): string[]; // script IDs fired this frame
  dispose(): void;
}
```

**Tests:** `test/client/gameplay/ObjectEventSystem.*.test.ts`

### Phase 3 — Flag-conditioned dialogue (NPC conversation)

**Objective:** Add flag/var conditions to NPC dialogue lines, modeled on pokeemerald's flag-branching text boxes. A dialogue line can require a flag to be set or a var to match a value.

**Files to modify:**
- `client/src/2-systems/gameplay/systems/npc/NPCConversationSystem.ts` — add flag/var precondition checks to dialogue line selection
- `packages/shared-contracts/src/gameplay/quest-contracts.ts` — add `conditionFlagId`/`conditionVarId`/`conditionVarValue` to dialogue line shapes (if dialogue lines are contract-shared)

**Files to create:**
- `test/client/gameplay/NPCConversationSystem.flagConditions.test.ts` — dialogue line hidden when flag unset, shown when flag set

**API surface (dialogue line extension):**
```ts
export interface DialogueLine {
  id: string;
  text: string;
  conditionFlagId?: QuestFlagId;
  conditionVarId?: QuestVarId;
  conditionVarValue?: number;
  // ... existing fields
}
```

**Tests:** `test/client/gameplay/NPCConversationSystem.*.test.ts`

### Phase 4 — E-key trigger UI overlay (client)

**Objective:** Add an E-key prompt overlay when the player is in range of an object event with a script, modeled on pokeemerald's object event approach trigger.

**Files to create:**
- `client/src/4-runtime/ui/ObjectEventTriggerUI.ts` — E-key prompt overlay, shows when in range of a triggerable object event
- `client/src/4-runtime/ui/ObjectEventTriggerUI.test.ts` — prompt shows on approach, hides on exit, E key fires script

**API surface:**
```ts
export class ObjectEventTriggerUI {
  bind(objectEventSystem: ObjectEventSystem): void;
  open(): void;
  close(): void;
  isOpen(): boolean;
  dispose(): void;
}
```

**Tests:** `test/client/ui/ObjectEventTriggerUI.*.test.ts`

---

## 6. Doctrine guardrails mapped

| Doctrine shape | Phase | Guard |
|---|---|---|
| `type-discriminating-catch-all-else` | 1, 3 | QuestObjective union already exhaustive; flag/var precondition checks must enumerate all conditions, residual returns false |
| Disposal one level deeper | 2, 4 | ObjectEventSystem and ObjectEventTriggerUI register disposers; `dispose()` removes listeners, timers, subscriptions |
| Control that reads nothing is a field that lies | 1 | Every flag/var has a consumer (dialogue condition, quest objective, or script trigger); orphan flags deleted |
| Two builders of one mapping | 2, 4 | Object event trigger and NPC conversation both read the same flag/var snapshot; no duplicate state |
| Constructed ≠ wired ≠ ticked | 2 | ObjectEventSystem constructed in bootstrap, wired via gameBus/ports, ticked only while object events are registered |

---

## 7. Failure modes and mitigations

| Failure mode | Phase | Mitigation |
|---|---|---|
| Flag/var drift between client and server | 1 | Single shared-contracts module imported by both sides; delta-based sync, server authoritative |
| Object event fires every frame while in range | 2 | `triggerOnce` flag + cooldown; triggered script IDs cleared each frame |
| Dialogue line condition reads stale flag | 3 | Conditions evaluated at dialogue open time from current flag snapshot |
| E-key prompt leaks to other panels | 4 | Capture-phase keydown listener, gated on `isOpen()`, `stopImmediatePropagation` |
| Memory leak from registered object events | 2 | `unregister()` removes from map; `dispose()` clears all |

---

## 8. Open questions

**Q1 — Flag/var scope:** Should flag/var state cover general game state (doors opened, switches flipped, cutscene flags) or only quest-related state? **Recommendation: general game state** — pokeemerald uses flags for everything, and a flat namespace is more flexible.

**Q2 — Movement types:** Should object events include NPC movement (wander-in-place, face-player), or just proximity triggers? **Recommendation: proximity triggers only** — NPC movement is a separate AI concern; object events are about script triggers.

**Q3 — Dialogue conditions:** Are dialogue line shapes already in shared-contracts, or only on the client? If only client, Phase 3 modifies client files directly. **Recommendation: check whether dialogue lines are contract-shared; if not, add condition fields to client-side NPCConversationSystem only.**

**Q4 — Plan file location:** Keep at `.kilo/plans/1793658605190-quests-pokeemerald-plan.md`? **Recommendation: yes.**

---

## 9. Acceptance criteria (plan is implementation-ready when)

- [ ] Q1–Q4 answered by user
- [ ] Plan file written (this document)
- [ ] `plan_exit` called with the plan path
