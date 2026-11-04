# d2decomped → Engine Integration Plan

**Goal:** Integrate portable systems and patterns from `psi29a/d2decomped` (Diablo II: Lord of Destruction engine reimplementation, C++26) into this browser 3D engine (three.js/webpack/TypeScript strict), in ordered phases, with tests and doctrine guardrails for every phase.

**This is a plan file only.** No source files are modified by this document. An implementation-capable agent executes against it.

---

## 1. What d2decomped actually is (verified against source)

| Concern | d2decomped reality | Our equivalent |
|---|---|---|
| Language / target | C++26, CMake/Ninja, SDL3, OpenAL, Qt6 launcher | TypeScript, webpack 5, three.js, browser |
| Renderer | DirectDraw-style 2D (CEL frames, palettes, COF/DCC animation) | three.js 3D |
| Assets | MPQ archives (`d2data.mpq`), user-provided game data | webpack asset bundles (`assets/`, `@engine/*` aliases) |
| Networking | Client→server commands (opcode bytes), server→client View replication (delta sections + keyframes) | WebSocket, `MultiplayerClient`, `NetworkSyncSystem`, snapshots (`SNAPSHOT_DELTA_MODE = 'sparse-entity-delta-v1'`) |
| Game data | TBL text tables, MonStats, TreasureClasses, Skills.txt, Items.txt | `@shared/contracts`, `prefabs/`, `assets/` |
| Save format | D2S character save files (binary, BitWriter/BitReader) | Server-authoritative state, client snapshots |
| UI | None built-in (original game.exe UI); d2d is a headless engine | OGUI-themed DOM panels (`4-runtime/ui/`) |
| Dungeon gen | DRLG maze/outdoor/preset-object generation | Procedural terrain (`AureliaVoxelLayer`, `MinecraftSliceRuntime`) |
| Loot | TreasureClass drops, magic/gold find, ground items with flippy + sound | `FrontierLootService`, `FrontierLootContract`, `ClientItemDropCoordinator` |
| Inventory | Grid + belt + equipped slots + cursor + store | `InventoryGridUI`, `InventoryGridManager`, `AureliaEconomyService` |
| AI | Monster AI state machine (`components/game/ai.cpp`) | `FrontierPackPresenter`, mob systems |
| Tests | C++ `assert`-based `test_*.cpp` executables + ctest, Python co-op tests | Vitest |

**Bottom line:** d2decomped is a game *engine* for Diablo II. Our engine is a generic 3D engine. Most of d2decomped is game-specific (MPQ, COF/DCC, D2S, TBL, CEL rendering) and not portable. The transferable value is in **systems patterns**: command protocol design, replication/delta encoding, loot/drop rules, inventory grid semantics, and dungeon generation structure.

---

## 2. Full sift matrix (every d2decomped subsystem)

### Skip — Diablo-II-specific, not applicable

| d2decomped feature | Why skip |
|---|---|
| MPQ archive reading (`components/mpq`) | webpack bundles assets |
| COF/DCC/CEL animation formats (`components/dcc`, `components/ds1`, `components/dt1`) | three.js handles animation |
| D2S character save binary format (`components/d2s`) | Server-authoritative state |
| TBL text table parsing (`components/tbl`) | JSON/shared contracts |
| Native C++ SDL3/OpenAL/Qt6 | Browser engine |
| D2GS joined-game packet codec (`components/net/d2gs`) | Our own WebSocket protocol |
| Whisper (ijl11.dll injection into game.exe) | Not applicable |
| Steam shortcuts VDF (`components/steam`) | Not applicable |
| ISO 9660 disc reading (`components/iso9660`) | Not applicable |

### Reference / pattern only — borrow ideas, no code port

| d2decomped feature | Pattern to adopt | Where it lives in our tree |
|---|---|---|
| `protocol.hpp` — typed `std::variant<Command>` with wire encode/decode + opcode bytes | Structured client→server commands with explicit wire form | `packages/shared-contracts/src/network/commands.ts` |
| `replication.hpp` — View-based delta encoding with per-section dirty flags + keyframes | Section-based delta replication | `client/src/3-network/network/NetworkSyncSystemImpl.ts` |
| `loot.hpp` — TreasureClass drops, magic/gold find, quality rolls, ground item lifecycle | Drop rules with rarity/find modifiers | `client/src/2-systems/gameplay/systems/frontier/FrontierLootService.ts` |
| `inventory.hpp` — grid + belt + equipped + cursor + store + stow_held | Grid inventory with cursor/belt concepts | `client/src/2-systems/gameplay/systems/inventory/InventoryGridManager.ts` |
| `drlg/` — maze + outdoor + preset object generation | Structured dungeon gen with room/preset concepts | `client/src/4-runtime/runtime/` world builders |
| `sound_mix.hpp`/`sound_start.hpp` — sound mixing with coverage tracking | Audio system with coverage audit | `client/src/assets/audio/` |
| `ai.cpp` — monster AI state machine | AI state patterns | `client/src/2-systems/gameplay/systems/` |

### Worth integrating — we lack or can improve these (implementation phases)

| # | d2decomped feature | Our gap | Integration value |
|---|---|---|---|
| A | **Command protocol with opcode bytes + typed variant** (`protocol.hpp`) | `ClientToServerMessage` uses string type discriminators + `unknown` data; less type-safe | High — safer, self-documenting wire commands |
| B | **Section-based delta replication** (`replication.hpp`) | Snapshot delta mode exists but no per-section dirty tracking + keyframe concept | High — more efficient snapshots |
| C | **TreasureClass loot system** (`rules/drops.hpp`, `game/loot.hpp`) | `FrontierLootService` exists but is simpler; no TC/quality/find system | Medium — richer drop variety |
| D | **Inventory cursor + belt + stow_held** (`game/inventory.hpp`) | `InventoryGridUI` has grid but no cursor item or belt | Medium — Diablo-style item flow |
| E | **DRLG dungeon generation** (`components/drlg`) | Voxel/procedural terrain exists but different approach | Low-medium — patterns worth studying |
| F | **Sound coverage tracking** (`tools/sound_coverage.py`) | No sound coverage audit tool | Low — nice dev tool |

---

## 3. Decisions (resolved)

**D1 — Scope:** Integrate **A (command protocol)** and **B (section-based delta replication)** as Phase 1 & 2 — these are networking/core infrastructure with the highest leverage. Then **C (loot system)** Phase 3, **D (inventory cursor/belt)** Phase 4. **E (drlg)** and **F (sound coverage)** are deferred to a later decision gate.

**D2 — Layer placement:**
- Command protocol types go in `packages/shared-contracts/src/network/commands.ts` (shared, layer-neutral)
- Replication/delta logic goes in `client/src/3-network/network/` (layer 3-network)
- Loot rules go in `packages/shared-contracts/src/gameplay/` + `client/src/2-systems/gameplay/systems/frontier/` (layers shared + 2-systems)
- Inventory cursor/belt goes in `client/src/2-systems/gameplay/systems/inventory/` + `client/src/4-runtime/ui/` (layers 2-systems + 4-runtime)

**D3 — No C++ code is copied.** We re-implement in TypeScript using our conventions. d2decomped's `protocol.hpp`/`replication.hpp`/`loot.hpp`/`inventory.hpp` are *behavioural references*, not source to port.

**D4 — Authority:** Server owns all authoritative state. Client sends intents (commands), server validates and applies. Client applies optimistically and reverts on rejection. Matches our existing `InventoryGridManager` and `ClientItemDropCoordinator` patterns.

**D5 — Disposal:** Every new system registers teardown (remove listeners, clear timers, drop subscriptions). Matches doctrine disposal rule.

**D6 — Wire format:** We keep JSON over WebSocket (not binary opcode bytes). The *pattern* of typed commands with explicit discriminators transfers; the *wire encoding* (opcode bytes, little-endian structs) does not — JSON is already our transport.

---

## 4. Cross-cutting architecture

### 4.1 Doctrine guardrails mapped to this plan

| Doctrine shape | Phase(s) | Guard |
|---|---|---|
| `type-discriminating-catch-all-else` | A, B | Command/message discriminators enumerate every kind; residual returns `null` and logs |
| `black-hole-classifier-default` | A, B | Unknown command/message types are rejected, not silently mapped |
| Disposal one level deeper | All | Every new system registers disposers; `dispose()` removes DOM, listeners, gameBus subs, timers |
| Control that reads nothing is a field that lies | C, D | Every loot rule/inventory field has a consumer; dead fields deleted |
| Two builders of one mapping | C, D | Loot rules and drop application share one source of truth; inventory grid and cursor/belt share one item list |
| Constructed ≠ wired ≠ ticked | All | System constructed in bootstrap, wired via `gameBus`, ticked only while active |

### 4.2 Failure modes guarded

| Failure mode | Phase | Mitigation |
|---|---|---|
| Unknown command type silently accepted | A | Discriminator exhaustiveness: residual returns `null` + log + reject |
| Delta section drift (client/server disagree on what changed) | B | Keyframe on level change + full sync on mismatch detection |
| Loot rules drift between client and server | C | Shared contracts module imported by both sides; test asserts parity |
| Inventory cursor/belt desync | D | Single item list; cursor/belt are views over it, not separate lists |
| Optimistic apply then server rejects | C, D | Revert on `INVENTORY_ERROR`, show reason in UI |

---

## 5. Phase structure

### Phase 1 — Command protocol with typed commands

**Objective:** Replace the loose `unknown`-typed command/data fields in `ClientToServerMessage` with a discriminated command union that mirrors d2decomped's `protocol.hpp` pattern: every command has an explicit type discriminator, a structured payload, and a wire encoding function.

**Files to create:**
- `packages/shared-contracts/src/network/command-protocol.ts` — discriminated command union types + encode/decode functions
- `packages/shared-contracts/src/network/command-protocol.test.ts` — encode/decode round-trip tests, malformed input rejection, unknown type rejection

**Files to read (reference only):**
- `packages/shared-contracts/src/network/commands.ts` (existing `ClientToServerMessage`)
- d2decomped `components/game/protocol.hpp` (command variant, opcode bytes, encode/decode visitor)

**API surface:**
```ts
// command-protocol.ts
export type ClientCommand =
  | { type: 'move'; x: number; y: number; fresh: boolean }
  | { type: 'use_skill'; skill: number; x: number; y: number; unit: number; left: boolean; item: number }
  | { type: 'interact'; npc: number }
  | { type: 'pickup'; item: number }
  | { type: 'drop'; item: number }
  | { type: 'to_grid'; panel: number; col: number; row: number }
  | { type: 'to_body'; slot: number }
  | { type: 'to_belt'; box: number }
  | { type: 'use_item'; item: number }
  | { type: 'use_belt'; slot: number; merc: boolean }
  | { type: 'stat_point'; stat: number; count: number }
  | { type: 'skill_point'; skill: number }
  | { type: 'select_skill'; skill: number; left: boolean }
  | { type: 'open_trade'; npc: number; gamble: boolean }
  | { type: 'buy'; stock: number; tab: number }
  | { type: 'sell'; item: number }
  | { type: 'repair'; item: number }
  | { type: 'identify' }
  | { type: 'hire'; offer: number }
  | { type: 'run'; running: boolean }
  | { type: 'chat'; npc: number }
  | { type: 'waypoint'; npc: number; level: number }
  | { type: 'transmute' }
  | { type: 'drop_gold'; amount: number }
  | { type: 'stash_gold'; amount: number; deposit: boolean }
  | { type: 'swap_weapons' }
  | { type: 'merc_item'; slot: number }
  | { type: 'auto_belt'; item: number }
  | { type: 'resurrect' }
  | { type: 'resurrect_merc'; npc: number }
  | { type: 'close_trade' }
  | { type: 'respec'; npc: number }
  | { type: 'caravan'; npc: number }
  | { type: 'imbue'; npc: number }
  | { type: 'quest_message'; npc: number; string: number };

export function encodeCommand(command: ClientCommand): unknown;  // JSON-safe wire form
export function decodeCommand(data: unknown): ClientCommand | null;  // null for malformed
export function commandOpcode(command: ClientCommand): number;  // for diagnostics/logging
```

**Tests to create:**
- `test/shared/command-protocol.roundtrip.test.ts` — every command type encodes and decodes losslessly
- `test/shared/command-protocol.malformed.test.ts` — truncated/wrong-type bytes return `null`
- `test/shared/command-protocol.unknown.test.ts` — unknown type discriminator returns `null` (not silently mapped)

**Validation:** `npm run type-check`, `npx vitest run test/shared/command-protocol.*.test.ts`

### Phase 2 — Section-based delta replication

**Objective:** Add per-section dirty tracking and keyframe-on-level-change to the snapshot system, modeled on d2decomped's `replication.hpp` `ViewEncoder`. The server tracks what changed per section since last send; client applies deltas and requests keyframe on mismatch.

**Files to create:**
- `client/src/3-network/network/SectionEncoder.ts` — per-section dirty tracking, delta encoding, keyframe detection
- `client/src/3-network/network/SectionEncoder.test.ts` — section dirty tracking, keyframe on level change, delta application

**Files to read (reference only):**
- `client/src/3-network/network/NetworkSyncSystemImpl.ts` (existing snapshot broadcast)
- `packages/shared-contracts/src/network/snapshot.ts` (existing `SnapshotEnvelopeContract`)
- d2decomped `components/game/replication.hpp` (ViewEncoder, section dirty flags, apply_view)

**API surface:**
```ts
// SectionEncoder.ts
export type SnapshotSection = 'player' | 'pets_others_missiles' | 'ground_fires_portals_corpses' | 'character_items_store' | 'monsters' | 'npcs' | 'events_sounds';

export class SectionEncoder {
  constructor(sections: SnapshotSection[]);
  reset(): void;  // keyframe: force all sections dirty
  markDirty(section: SnapshotSection): void;
  isDirty(section: SnapshotSection): boolean;
  encodeDelta(last: unknown, now: unknown): { changed: boolean; bytes: unknown };  // section dirty check
  needsKeyframe(currentLevel: number, lastLevel: number): boolean;
}
```

**Tests to create:**
- `test/client/network/SectionEncoder.dirty.test.ts` — section marking, dirty tracking
- `test/client/network/SectionEncoder.keyframe.test.ts` — keyframe on level change, reset behavior
- `test/client/network/SectionEncoder.delta.test.ts` — unchanged section returns `changed: false`

**Validation:** `npx vitest run test/client/network/SectionEncoder.*.test.ts` + `npm run type-check`

### Phase 3 — TreasureClass loot system

**Objective:** Add TreasureClass-based drop rules with quality rolls, magic find, gold find, and ground item lifecycle, modeled on d2decomped's `rules/drops.hpp` + `game/loot.hpp`.

**Files to create:**
- `packages/shared-contracts/src/gameplay/loot-rules.ts` — TreasureClass definitions, drop rolling, quality determination
- `client/src/2-systems/gameplay/systems/frontier/LootRulesSystem.ts` — client-side loot rule application (drop_at, flippy cue, pickup)
- `packages/shared-contracts/src/gameplay/loot-rules.test.ts` — drop roll determinism, quality distribution, magic/gold find modifiers
- `client/src/2-systems/gameplay/systems/frontier/LootRulesSystem.test.ts` — drop placement, ground item lifecycle, pickup

**Files to read (reference only):**
- `client/src/2-systems/gameplay/systems/frontier/FrontierLootService.ts` (existing loot service)
- `client/src/2-systems/gameplay/systems/frontier/FrontierLootContract.ts` (existing loot contract)
- `client/src/2-systems/gameplay/systems/inventory/InventoryGridManager.ts` (gold-as-counter pattern)
- d2decomped `components/rules/drops.hpp` + `components/game/loot.hpp`

**API surface:**
```ts
// loot-rules.ts
export interface TreasureClass { id: string; items: Array<{ code: string; weight: number; quality: number; ilvl: number }>; }
export function rollDrops(tc: TreasureClass, monsterLevel: number, seed: Rng, players: number, magicFind: number, maxDrops: number): Drop[];
export function determineQuality(rules, code: string, ilvl: number, seed: Rng): number;
export function goldAmount(ilvl: number, mul: number, seed: Rng, goldFind: number): number;
```

**Tests to create:**
- `test/shared/loot-rules.determinism.test.ts` — same seed → same drops
- `test/shared/loot-rules.magicfind.test.ts` — magic find increases quality
- `test/shared/loot-rules.goldfind.test.ts` — gold find increases coin amount
- `test/client/gameplay/LootRulesSystem.drop.test.ts` — drop placement respects walk grid

**Validation:** `npx vitest run test/shared/loot-rules.*.test.ts test/client/gameplay/LootRulesSystem.*.test.ts` + `npm run type-check`

### Phase 4 — Inventory cursor + belt + stow_held

**Objective:** Add cursor item (item in hand), belt slots, and stow_held behavior (put held item back in first free grid spot on close), modeled on d2decomped's `game/inventory.hpp`.

**Files to create:**
- `client/src/2-systems/gameplay/systems/inventory/InventoryCursor.ts` — cursor item state, pick up / put down / swap
- `client/src/2-systems/gameplay/systems/inventory/InventoryBelt.ts` — belt slots, potion drinking, auto-belt
- `client/src/2-systems/gameplay/systems/inventory/InventoryCursor.test.ts` — cursor pickup, swap, stow
- `client/src/2-systems/gameplay/systems/inventory/InventoryBelt.test.ts` — belt slot management, auto-belt

**Files to read (reference only):**
- `client/src/2-systems/gameplay/systems/inventory/InventoryGridManager.ts` (existing grid, gold-as-counter)
- `client/src/4-runtime/ui/InventoryGridUI.ts` (existing grid UI)
- d2decomped `components/game/inventory.hpp` (wearer, stow_held, belt_index, open_store)

**API surface:**
```ts
// InventoryCursor.ts
export class InventoryCursor {
  held: Item | null;
  pickUp(item: Item): boolean;  // pick up from grid/belt/ground
  putDown(panel, col, row): boolean;  // place in grid
  swapWithGrid(panel, col, row): boolean;  // swap held with grid item
  stow(grid, cols, rows): boolean;  // put held in first free spot
}

// InventoryBelt.ts
export class InventoryBelt {
  boxes: number;  // belt capacity
  drink(slot: number): boolean;  // drink potion from belt slot
  autoBelt(item: Item): boolean;  // shift-click: move pickup-chosen item to belt
}
```

**Tests to create:**
- `test/client/gameplay/InventoryCursor.pickup.test.ts` — cursor picks up from grid
- `test/client/gameplay/InventoryCursor.swap.test.ts` — cursor swaps with grid item
- `test/client/gameplay/InventoryCursor.stow.test.ts` — stow puts held in first free spot
- `test/client/gameplay/InventoryBelt.drink.test.ts` — belt potion drinking
- `test/client/gameplay/InventoryBelt.autobelt.test.ts` — shift-click auto-belt

**Validation:** `npx vitest run test/client/gameplay/InventoryCursor.*.test.ts test/client/gameplay/InventoryBelt.*.test.ts` + `npm run type-check`

### Phase 5 — Decision gate (after Phase 4)

Re-evaluate **E (DRLG dungeon generation)** and **F (sound coverage tracking)** against the shipped patterns. If greenlit, each gets its own phase.

---

## 6. Rollout / migration

- **Phase 1 (command protocol):** New `command-protocol.ts` is additive — existing `ClientToServerMessage` continues to work. Migration is gradual: convert one command type at a time from `unknown` data to typed payload.
- **Phase 2 (section replication):** Additive to `NetworkSyncSystemImpl`. Existing full-snapshot path remains; delta sections are layered on top.
- **Phase 3 (loot rules):** New `loot-rules.ts` is additive to `FrontierLootService`. Existing drop tables continue; TC system is layered on top.
- **Phase 4 (cursor/belt):** Additive to `InventoryGridManager`. Existing grid operations continue; cursor/belt are new capabilities.
- No server changes required for Phase 1–2 (client-side encoding/decoding only). Phase 3–4 may need server intent handlers if server-side validation is required.
- No data migration needed (all new capabilities, no existing data transformed).

---

## 7. Doctrine guardrails mapped to each phase

| Doctrine shape | Phase(s) | Guard in this plan |
|---|---|---|
| `type-discriminating-catch-all-else` | A, B | Command/message discriminators enumerate every kind; residual returns `null` and logs |
| `black-hole-classifier-default` | A, B | Unknown command/message types are rejected (`null`), not silently mapped to a fallback |
| Disposal one level deeper | All | Every new system registers disposers; `dispose()` removes listeners, subscriptions, timers |
| Control that reads nothing is a field that lies | C, D | Every loot rule/inventory field has a consumer; dead fields deleted |
| Two builders of one mapping | C, D | Loot rules and drop application share one source of truth; inventory grid and cursor/belt share one item list |
| Constructed ≠ wired ≠ ticked | All | System constructed in bootstrap, wired via `gameBus`, ticked only while active |

---

## 8. Failure modes and mitigations

| Failure mode | Phase | Mitigation |
|---|---|---|
| Unknown command type silently accepted | A | Discriminator exhaustiveness: residual returns `null` + log + reject |
| Delta section drift (client/server disagree on what changed) | B | Keyframe on level change + full sync on mismatch detection |
| Loot rules drift between client and server | C | Shared contracts module imported by both sides; test asserts parity |
| Inventory cursor/belt desync | D | Single item list; cursor/belt are views over it, not separate lists |
| Optimistic apply then server rejects | C, D | Revert on `INVENTORY_ERROR`, show reason in UI |

---

## 9. Open questions (need user answers)

**Q1 — Phase scope:** Should we integrate all four phases (A–D), or only a subset? My recommendation: **all four**, starting with command protocol (A) and section replication (B) since they're infrastructure with the highest leverage.

**Q2 — Command protocol adoption strategy:** Should we replace `ClientToServerMessage` entirely with the typed command union, or run both in parallel during migration? My recommendation: **run in parallel** — add `command-protocol.ts` alongside existing types, convert one command at a time.

**Q3 — Section replication scope:** Which snapshot sections should we track first? My recommendation: **player, monsters, ground items** — these are the highest-frequency changing sections.

**Q4 — Loot system integration:** Should the TreasureClass system replace `FrontierLootService` or layer on top? My recommendation: **layer on top** — `FrontierLootService` continues for existing drops; TC system is new capability.

**Q5 — Plan file location:** Keep at `.kilo/plans/1793658605190-d2decomped-integration-plan.md`? My recommendation: **yes**, consistent with the existing plan naming.

---

## 10. Acceptance criteria (plan is implementation-ready when)

- [ ] Q1–Q5 answered by user
- [ ] Plan file written (this document)
- [ ] `plan_exit` called with the plan path

Once answered, an implementation-capable agent can execute Phase 0 (none needed for d2decomped — no pattern-only audit required), then Phase 1, etc., in order.
