# rsc-c → Engine Integration Plan

**Goal:** Integrate the portable, useful UI and feature patterns from `2003scape/rsc-c` (RuneScape Classic client, C99/SDL2/OpenGL) into this browser 3D engine (three.js/webpack/TypeScript strict), in ordered phases, with tests and doctrine guardrails for every phase.

**This is a plan file only.** No source files are modified by this document. An implementation-capable agent executes against it.

---

## 1. What rsc-c actually is (verified against source)

| Concern | rsc-c reality | Our equivalent |
|---|---|---|
| Language / target | C99, SDL2, OpenGL/WebGL, native ports (3DS/Switch/Wii/Android) | TypeScript, three.js, webpack, browser only |
| Renderer | software scanline + GL | three.js (`ProjectionPolicy`, `CameraEffects`, `AtmosphericSkyCoordinator`) |
| Assets | Jagex `.jag`/`.mem` cache archives, `micro-bunzip` decompress | webpack asset bundles (`assets/`, `@engine/*` aliases) |
| Networking | raw TCP, ISAAC packet cipher, RSA login, opcodes 177/204 | WebSocket, `MultiplayerClient`, snapshots, prediction/reconciliation |
| UI | immediate-mode C panels into a framebuffer (login, bank, inventory, trade, duel, shop, social, settings, wilderness warning) | OGUI-themed DOM panels (`4-runtime/ui/`) |
| Config | `options.ini` via `rxi/ini`, one template + `default`/`vanilla` presets | localStorage via `SettingsPanel` (`STORAGE_KEY = 'nexus-settings-v1'`) |
| Game data | 18 skills, items, NPCs, spells, prayers, tiles, animations, roofs | `prefabs/`, `@shared/contracts`, `AureliaEconomyService` |

**Bottom line:** rsc-c is a complete *game client* for RuneScape Classic. Our engine is a *generic 3D engine*. Most of rsc-c is game-specific and not portable. Only UI patterns and a few self-contained features transfer.

---

## 2. Full sift matrix (every rsc-c feature)

### Skip — RSC-specific, no analogue, not applicable

| rsc-c feature | Why skip |
|---|---|
| Native ports (3DS, Switch, Wii, Android, SDL2) | Browser-only engine |
| Software renderer / scanline / interlace modes | We use three.js |
| Cache archives (`.jag`/`.mem` + `micro-bunzip`) | webpack bundles assets |
| ISAAC cipher + RSA login encryption | Own networking stack (WebSocket, JWT) |
| RSC protocol opcode tables (177/204) | Own protocol (`MultiplayerContracts.ts`) |
| RSC game data catalogue (18 skills, items, NPCs, spells, prayers, tiles, animations, roofs) | Own `prefabs/` + `@shared/contracts` + `AureliaEconomyService` |
| Wilderness, members/F2P split, idle logout | Not our design |
| `rxi/ini` INI parser | localStorage is our config store |
| SDL keycodes / platform input handling | `KeybindingStore` + `InputRouter` |

### Reference / pattern only — borrow ideas, no code port

| rsc-c feature | Pattern to adopt | Where it lives in our tree |
|---|---|---|
| `OPTIONS_INI_TEMPLATE` — one documented template, every setting has min/max validation, `default` vs `vanilla` presets | Categorized settings with validation ranges + preset profiles | `SettingsPanel.ts` (`loadSettingsState` clamps on read; already has `DEFAULT_SETTINGS`) |
| Camera: middle-click rotate, zoom on arrow/page/home/wheel | Input binding patterns | `KeybindingStore` + `PlayController` |
| Ground item models vs sprites toggle | Visual fallback pattern | `EnemyHealthBars` (world-space sprites vs DOM) |
| `panel.c` immediate-mode UI | Retained-mode DOM panels | Our `ClosablePanel` + OGUI pattern |
| `game-model.c` transform stack (translate/rotate/apply) | Transform composition | `THREE.Object3D` + `game_model_apply` equivalents |

### Worth integrating — we lack these (implementation phases)

| # | rsc-c feature | Our gap | Integration value |
|---|---|---|---|
| A | **Bank UI** (`src/ui/bank.*`) — search, capacity, high-alch value, scrollbar, expand-to-height, right-click menus, inventory alongside bank, maintain selected slot | We have `AureliaVendorHUD` (shop) but no player bank/stash UI | High |
| B | **Social / friends / ignore / private messaging** (`src/ui/social-tab.*`, `message-tabs.*`) — friend list, ignore list, PM tab | Not present in our UI tree | Medium |
| C | **Trade / duel** (`src/ui/trade.*`, `duel.*`, `transaction.*`) — offer screens, accept/confirm, item amount input | Not present | Medium |
| D | **Experience drops** (`src/ui/experience-drops.*`) — floating "+X XP" text above players on skill gain | Not present | Low-medium |
| E | **Player status bars** — health/prayer bars above characters in combat | We have `EnemyHealthBars` for mobs; player-facing combat bars limited | Low |

---

## 3. Decisions (resolved)

**D1 — Scope:** Integrate **all five features (A–E)** across six phases. Bank first (most complete, self-contained), then Social, Trade/Duel, Experience drops, Player status bars. Settings pattern audit runs as Phase 0 (pattern-only, no UI changes unless gaps found).

**D2 — Layer:** All new UI files go in `client/src/4-runtime/ui/` (layer 4-runtime). New model/logic files (if any) go in `client/src/2-systems/gameplay/systems/` (layer 2-systems). They may import:
- `@engine/0-foundation/foundation/KeybindingStore` (keybinds)
- `@engine/2-systems/render/ui/OGUITheme` (styling tokens)
- `@engine/1-kernel/core/public-api` (`gameBus`)
- `@engine/4-runtime/runtime/foundation/EngineRuntimeApi` (entity access)
- `@shared/contracts` (shared types)

They must NOT import from `3-network` or `2-systems` gameplay systems directly — game logic stays behind `gameBus`/runtime API, matching `AureliaVendorHUD`.

**D3 — Storage:** Bank/social/trade state is server-owned; the client caches a snapshot and sends intents. Client-side preferences (search text, column count, view mode, panel position) piggyback on `SettingsState` or a dedicated `bankSettings` / `socialSettings` localStorage key.

**D4 — Input:** All new hotkeys go through `KeybindingStore`. No hardcoded literals (doctrine: "keymap is a mapping"). New actions: `bank_toggle`, `bank_deposit`, `bank_withdraw`, `social_toggle`, `social_message`, `trade_offer`, `duel_request`, `duel_accept`, `duel_decline`. Reuse `interact` where appropriate.

**D5 — Disposal:** Every panel registers a teardown (remove DOM nodes, remove event listeners, drop `gameBus` subscriptions, clear timers). Matches `AureliaVendorHUD.dispose()` and `SoulstoneStationUI.dispose()`.

**D6 — No rsc-c C code is copied.** We re-implement in TypeScript using our UI conventions (OGUI, fixed-position panels, `document.body` append/remove). rsc-c `bank.c`/`social-tab.c`/`trade.c` are *behavioural references*, not source to port.

**D7 — Multiplayer authority:** Bank deposit/withdraw, trade offers, duel requests are **intents** sent to the server via `MultiplayerClient._send({type: 'ACTION', action: ...})` or `GAMEPLAY_COMMAND`. Client applies optimistically and reverts on rejection, matching `InventoryGridManager` and `ClientItemDropCoordinator` patterns. No client-side authoritative mutation.

---

## 4. Cross-cutting architecture

### 4.1 KeybindingStore extensions

Add to `KEYBINDING_ACTIONS` in `client/src/0-foundation/foundation/KeybindingStore.ts`:

| Action id | Label | Group | Defaults | Hold |
|---|---|---|---|---|
| `bank_toggle` | Open/close bank | interface | `[{ code: 'KeyB' }]` | false |
| `social_toggle` | Open/close social panel | interface | `[{ code: 'KeyO' }]` | false |
| `trade_offer` | Offer trade to nearby player | actions | `[{ code: 'KeyT' }]` | false |
| `duel_request` | Request duel with nearby player | actions | `[{ code: 'KeyD' }]` | false |
| `duel_accept` | Accept duel | actions | `[{ code: 'KeyY' }]` | false |
| `duel_decline` | Decline duel | actions | `[{ code: 'KeyN' }]` | false |

### 4.2 OGUI theme tokens needed

No new tokens required — existing `OGUI.bgBase`, `OGUI.bgPanel`, `OGUI.border`, `OGUI.borderSel`, `OGUI.textPri`, `OGUI.textSec`, `OGUI.ok`, `OGUI.warn`, `OGUI.accent`, `zDialog` (9500) are sufficient. New panels use `zDialog + 100` to sit above the menu root.

### 4.3 Disposal guarantee

Every panel class implements:
- `dispose(): void` — removes DOM, listeners, gameBus subs, timers
- `isOpen(): boolean`
- Constructor registers disposers in an array, `dispose()` iterates and pops

### 4.4 Test convention

- UI tests use `// @vitest-environment happy-dom`
- `document.body.innerHTML = ''` in `afterEach` to prevent DOM leakage between tests
- Model (pure logic) tested separately from panel (DOM view)
- Click simulation via `dispatchEvent(new MouseEvent('click', { bubbles: true }))`
- Key simulation via `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`
- Each test calls `ui.dispose()` at the end

---

## 5. Phase 0 — Settings pattern audit (pattern-only)

**Objective:** Compare `SettingsPanel.ts` against rsc-c `options.c`/`options.h` for: validation ranges on every setting, preset profiles, and a single source-of-truth template. Adopt any missing patterns.

**Files to read (reference only):**
- `client/src/4-runtime/ui/SettingsPanel.ts` (full, 1533 lines)
- rsc-c `src/options.c`, `src/options.h`, `src/lib/ini.c`, `src/lib/ini.h`

**Audit checklist:**
- [ ] Every setting has a min/max clamp on load (`loadSettingsState` already clamps mouseSensitivity, touchSensitivity, pixelSize, colorBits, volumes)
- [ ] Preset profiles exist (`DEFAULT_SETTINGS` only; consider adding a `vanilla`/`minimal` preset like rsc-c)
- [ ] Single source-of-truth template (the `SettingsState` interface + `DEFAULT_SETTINGS` object serve this role)
- [ ] Dead fields removed (already done per doctrine — `graphicsQuality`, `frameRateLimit`, `motionBlur`, `bloom`, `vSync` removed)
- [ ] Controls that read nothing are removed (done)

**Deliverable:** If gaps found, a diff list. If no gaps, mark Phase 0 complete with no code changes.

**Validation:** `npm run type-check`, `npx vitest run test/client/foundation/KeybindingStore.test.ts`

---

## 6. Phase 1 — Bank UI

**Objective:** Build a player bank/stash panel modeled on rsc-c `bank.c` (`BANK_COLUMNS=8`, `BANK_ROWS=6`, search, capacity, value, scrollbar, right-click menus, inventory alongside bank, maintain selected slot), adapted to our `AureliaEconomyService` + `InventoryGridUI` + OGUI patterns.

### 6.1 Files to create

| File | Purpose |
|---|---|
| `client/src/4-runtime/ui/BankTypes.ts` | Shared types: `BankEntry`, `BankViewMode`, `BankOfferMode`, `BankSnapshot` |
| `client/src/4-runtime/ui/BankModel.ts` | Pure model: deposit/withdraw rules, search filter, capacity math, no DOM |
| `client/src/4-runtime/ui/BankPanel.ts` | DOM panel: grid + search + capacity/value readout + right-click context menu + close key |
| `client/src/4-runtime/ui/BankController.ts` | Orchestrates open/close, keybinds via `KeybindingStore`, talks to `AureliaEconomyService` via `gameBus`, disposal |
| `client/src/4-runtime/ui/BankStyles.ts` | OGUI-themed CSS strings (modeled on `AureliaVendorHUD.STYLE`) |

### 6.2 Files to read (reference only)

- `client/src/4-runtime/ui/AureliaVendorHUD.ts` — panel lifecycle, close key, modal attributes, focus management, `keyCapForAction`
- `client/src/4-runtime/ui/InventoryGridUI.ts` — grid drag/drop, right-click context menu, item rendering, OGUI theming
- `client/src/4-runtime/runtime/coordinators/AureliaEconomyService.ts` — gold counter, vendor stock, skills, `AureliaGoldInventoryAdapter`
- `client/src/0-foundation/foundation/KeybindingStore.ts` — `isActionBindingActive`, `keyCapForAction`, `KEYBINDING_ACTIONS`
- `client/src/2-systems/render/ui/OGUITheme.ts` — `OGUI`, `OGUI_FOCUS`, `OGUI_MOTION`, `OGUI_SHADOW`, z-index layers

### 6.3 API surface

```ts
// BankModel.ts
export class BankModel {
  deposit(itemId: string, quantity: number): boolean
  withdraw(itemId: string, quantity: number): boolean
  search(query: string): void
  setViewMode(mode: 'grid' | 'list'): void
  getSnapshot(): BankSnapshot
}

// BankPanel.ts
export class BankPanel {
  open(): void
  close(): void
  isOpen(): boolean
  dispose(): void
  setEconomy(economy: AureliaEconomyService): void
}

// BankController.ts
export class BankController {
  constructor(economy: AureliaEconomyService)
  bindKeybinds(): void          // registers bank_toggle, bank_deposit, bank_withdraw
  openBank(): void
  closeBank(): void
  dispose(): void
}
```

### 6.4 rsc-c behaviours to port

| rsc-c behaviour | Our adaptation |
|---|---|
| `BANK_COLUMNS=8`, `BANK_ROWS=6` grid | Grid cell size from `InventoryDollLayout`/`InventoryGridUI` conventions |
| Search filter (`bank_search=1`) | `BankModel.search()` filters rendered entries client-side |
| Capacity readout (`bank_capacity=1`) | "X / Y slots used" line in panel header |
| High-alch value (`bank_value=1`) | Total estimated value of banked items |
| Scrollbar instead of pages (`bank_scroll=1`) | CSS `overflow:auto` on the grid container |
| Right-click menus (`bank_menus=1`) | Context menu: Deposit / Withdraw / Inspect |
| Inventory alongside bank (`bank_inventory=1`) | Side-by-side layout: bank grid left, inventory grid right |
| Maintain selected slot (`bank_maintain_slot=1`) | Track selected item id across open/close cycles |

### 6.5 Multiplayer flow

Bank deposit/withdraw are intents:
1. Client clicks "Deposit 50" → `BankController` sends `{type: 'ACTION', action: 'bank_deposit', data: {itemId, quantity}}` via `MultiplayerClient`
2. Server validates ownership, capacity, applies
3. Server broadcasts `INVENTORY_SYNC` / bank snapshot
4. Client updates `BankModel` from snapshot (never optimistically for bank, since server owns it)
5. On rejection (`INVENTORY_ERROR`), show reason in panel note area

### 6.6 Tests to create

| Test file | Cases |
|---|---|
| `test/client/ui/BankModel.test.ts` | deposit/withdraw rules, search filter, capacity math, edge cases (zero qty, insufficient funds, full bank) |
| `test/client/ui/BankPanel.openClose.test.ts` | open renders grid, close removes DOM and listeners, Escape closes |
| `test/client/ui/BankPanel.search.test.ts` | search narrows entries, empty search shows all |
| `test/client/ui/BankPanel.depositWithdraw.test.ts` | intent sent via gameBus, snapshot updates model, rejection shows error |
| `test/client/ui/BankPanel.keybinds.test.ts` | close key reads from `KeybindingStore`, not hardcoded; `stopImmediatePropagation` gated on open |
| `test/client/ui/BankPanel.disposal.test.ts` | no leaked listeners/DOM after dispose; `afterEach` clears `document.body` |
| `test/client/ui/BankController.test.ts` | construction wires keybinds, open/close lifecycle, disposal |

### 6.7 Validation

`npx vitest run --config test/vitest.config.ts test/client/ui/Bank*.test.ts` + `npm run type-check` + `npm run validate:architecture`

---

## 7. Phase 2 — Social system (friends / ignore / private messaging)

**Objective:** Build a social panel modeled on rsc-c `social-tab.c` + `message-tabs.c`: friend list, ignore list, private message tab, social input.

### 7.1 Files to create

| File | Purpose |
|---|---|
| `client/src/4-runtime/ui/SocialTypes.ts` | `FriendEntry`, `IgnoreEntry`, `PrivateMessage`, `SocialSnapshot` |
| `client/src/4-runtime/ui/SocialModel.ts` | Pure model: add/remove friend/ignore, send/receive PM, unread counts |
| `client/src/4-runtime/ui/SocialPanel.ts` | DOM panel: tabs (friends / ignore / messages), lists, PM input, social input dialog |
| `client/src/4-runtime/ui/SocialController.ts` | Orchestrates open/close, keybinds, `gameBus` subscriptions for social events |
| `client/src/4-runtime/ui/SocialStyles.ts` | OGUI-themed CSS strings |

### 7.2 Files to read (reference only)

- `client/src/4-runtime/ui/AureliaVendorHUD.ts` — panel lifecycle, close key
- `client/src/4-runtime/ui/NPCConversationUI.ts` — dialog box pattern (chitchat/accept/leave)
- `client/src/0-foundation/foundation/KeybindingStore.ts` — binding registration
- `client/src/1-kernel/core/EventBus.ts` — `gameBus.on`/`gameBus.emit` patterns

### 7.3 API surface

```ts
export class SocialModel {
  addFriend(playerId: string): boolean
  removeFriend(playerId: string): boolean
  addIgnore(playerId: string): boolean
  removeIgnore(playerId: string): boolean
  sendPM(targetId: string, message: string): void
  receivePM(fromId: string, message: string, timestamp: number): void
  getSnapshot(): SocialSnapshot
}

export class SocialPanel {
  open(): void
  close(): void
  isOpen(): boolean
  dispose(): void
  setTab(tab: 'friends' | 'ignore' | 'messages'): void
}
```

### 7.4 rsc-c behaviours to port

| rsc-c behaviour | Our adaptation |
|---|---|
| Friend list (`SOCIAL_LIST_MAX=100`) | Friend list with online/offline status |
| Ignore list (`SOCIAL_LIST_MAX=100`) | Ignore list with blocking |
| Message tabs (all/chat/quest/private) | Tabs: friends / ignore / messages |
| Private message input (`INPUT_PM_LENGTH=80`) | PM input dialog with character counter |
| Tab flash on new message | Unread badge on messages tab |
| Social input dialog | Dialog for adding friend/ignore by name |

### 7.5 Multiplayer flow

Social operations are intents:
- Add friend → `{type: 'ACTION', action: 'social_add_friend', data: {playerId}}`
- Add ignore → `{type: 'ACTION', action: 'social_add_ignore', data: {playerId}}`
- Send PM → `{type: 'GAMEPLAY_COMMAND', command: 'social_pm', data: {targetId, message}}`
- Server answers with `INVENTORY_SYNC`-style events or dedicated social events

### 7.6 Tests to create

| Test file | Cases |
|---|---|
| `test/client/ui/SocialModel.test.ts` | add/remove friend, add/remove ignore, send/receive PM, unread counts, duplicates |
| `test/client/ui/SocialPanel.openClose.test.ts` | open renders tabs, close removes DOM, Escape closes |
| `test/client/ui/SocialPanel.tabs.test.ts` | tab switching, unread badge, message list |
| `test/client/ui/SocialPanel.pm.test.ts` | PM input, send intent, receive PM rendering |
| `test/client/ui/SocialController.test.ts` | keybind wiring, gameBus subscriptions, disposal |

### 7.7 Validation

`npx vitest run test/client/ui/Social*.test.ts` + `npm run type-check` + `npm run validate:architecture`

---

## 8. Phase 3 — Trade & Duel system

**Objective:** Build trade offer and duel request panels modeled on rsc-c `trade.c`, `duel.c`, `transaction.c`: offer screens, accept/confirm, item amount input.

### 8.1 Files to create

| File | Purpose |
|---|---|
| `client/src/4-runtime/ui/TradeTypes.ts` | `TradeOffer`, `TradeEntry`, `TradeState` |
| `client/src/4-runtime/ui/TradeModel.ts` | Pure model: add/remove items, confirm toggle, amount input |
| `client/src/4-runtime/ui/TradePanel.ts` | DOM panel: two-sided offer grid, accept/decline, item amount input |
| `client/src/4-runtime/ui/TradeController.ts` | Orchestrates open/close, keybinds, intents via `MultiplayerClient` |
| `client/src/4-runtime/ui/TradeStyles.ts` | OGUI-themed CSS strings |
| `client/src/4-runtime/ui/DuelTypes.ts` | `DuelRequest`, `DuelState` |
| `client/src/4-runtime/ui/DuelModel.ts` | Pure model: request/accept/decline, combat options |
| `client/src/4-runtime/ui/DuelPanel.ts` | DOM panel: duel request dialog, accept/decline, option toggles (retreat/magic/prayer/weapons) |
| `client/src/4-runtime/ui/DuelController.ts` | Orchestrates duel lifecycle |
| `client/src/4-runtime/ui/DuelStyles.ts` | OGUI-themed CSS strings |

### 8.2 Files to read (reference only)

- `client/src/4-runtime/ui/AureliaVendorHUD.ts` — panel lifecycle, close key, purchase result feedback
- `client/src/4-runtime/ui/InventoryGridUI.ts` — grid drag/drop, right-click context menu
- `client/src/3-network/network/MultiplayerClient.ts` — `sendInventoryDrop`, `sendQuestAccept` intent patterns
- `client/src/0-foundation/foundation/KeybindingStore.ts` — binding registration

### 8.3 API surface

```ts
// TradeModel.ts
export class TradeModel {
  addOfferItem(itemId: string, quantity: number): boolean
  removeOfferItem(itemId: string): void
  setAmount(itemId: string, amount: number): void
  toggleConfirm(confirmed: boolean): void
  getOffer(): TradeOffer
}

// TradePanel.ts
export class TradePanel {
  open(opponentId: string): void
  close(): void
  isOpen(): boolean
  dispose(): void
}

// DuelModel.ts
export class DuelModel {
  request(opponentId: string): void
  accept(): void
  decline(): void
  setOption(option: 'retreat'|'magic'|'prayer'|'weapons', value: boolean): void
}

// DuelPanel.ts
export class DuelPanel {
  showRequest(challengerId: string): void
  showResult(accepted: boolean): void
  dispose(): void
}
```

### 8.4 rsc-c behaviours to port

| rsc-c behaviour | Our adaptation |
|---|---|
| Trade offer screen (`TRADE_ITEMS_MAX=14`) | Two-sided grid, each side adds own items |
| Item amount input (`offer_x=1`) | Amount input per stackable item |
| Accept/confirm (`transaction_accepted`) | Both sides confirm, then trade executes |
| Right-click menus on trades (`transaction_menus=1`) | Context menu on trade offers |
| Duel options (`duel_option_retreat/magic/prayer/weapons`) | Toggle checkboxes in duel request dialog |
| Duel confirm (`show_dialog_duel_confirm`) | Accept/decline dialog with challenger name |

### 8.5 Multiplayer flow

Trade and duel are intents:
- Trade offer → `{type: 'GAMEPLAY_COMMAND', command: 'trade_offer', data: {targetId, items}}`
- Trade accept → `{type: 'GAMEPLAY_COMMAND', command: 'trade_accept', data: {offerId}}`
- Duel request → `{type: 'GAMEPLAY_COMMAND', command: 'duel_request', data: {targetId}}`
- Duel accept/decline → `{type: 'GAMEPLAY_COMMAND', command: 'duel_respond', data: {duelId, accept: boolean}}`
- Server validates ownership, combat lock, proximity; answers with sync events

### 8.6 Tests to create

| Test file | Cases |
|---|---|
| `test/client/ui/TradeModel.test.ts` | add/remove offer items, amount input, confirm toggle, offer serialization |
| `test/client/ui/TradePanel.openClose.test.ts` | open renders two-sided grid, close removes DOM |
| `test/client/ui/TradePanel.acceptDecline.test.ts` | confirm both sides, accept intent sent, rejection shows error |
| `test/client/ui/DuelModel.test.ts` | request/accept/decline, option toggles |
| `test/client/ui/DuelPanel.test.ts` | request dialog, accept/decline buttons, option rendering |
| `test/client/ui/TradeController.test.ts` | keybind wiring, intent sending, disposal |
| `test/client/ui/DuelController.test.ts` | keybind wiring, intent sending, disposal |

### 8.7 Validation

`npx vitest run test/client/ui/Trade*.test.ts test/client/ui/Duel*.test.ts` + `npm run type-check` + `npm run validate:architecture`

---

## 9. Phase 4 — Experience drops

**Objective:** Build floating "+X XP" text above players on skill gain, modeled on rsc-c `experience-drops.c` (`EXPERIENCE_DROPS_MAX=100`).

### 9.1 Files to create

| File | Purpose |
|---|---|
| `client/src/4-runtime/ui/ExperienceDrop.ts` | Single floating XP text entity (sprite or DOM billboard) |
| `client/src/4-runtime/ui/ExperienceDropManager.ts` | Pool of drops, spawn on skill gain, animate upward + fade, dispose |
| `client/src/4-runtime/ui/ExperienceDropStyles.ts` | OGUI-themed CSS/styling if DOM-based |

### 9.2 Files to read (reference only)

- `client/src/4-runtime/ui/EnemyHealthBars.ts` — pooled world-space sprites, zero allocation on frame path, distance cull
- `client/src/2-systems/render/Effects/CameraEffects.ts` — FOV pulse, screen effects
- `client/src/4-runtime/ui/FrontierSupportPulseFx.ts` — pulse effect pattern

### 9.3 API surface

```ts
export interface ExperienceDropSpec {
  skillId: string
  amount: number
  position: { x: number; y: number; z: number }
  color?: string
}

export class ExperienceDropManager {
  spawn(spec: ExperienceDropSpec): void
  update(delta: number): void        // called per frame while any drop is alive
  dispose(): void
  hasActive(): boolean
}
```

### 9.4 rsc-c behaviours to port

| rsc-c behaviour | Our adaptation |
|---|---|
| `EXPERIENCE_DROPS_MAX=100` | Cap on concurrent drops, pool reuses entries |
| Floating "+X XP" text | World-space sprite or DOM billboard above skill-gain position |
| Upward + fade animation | `update()` moves drop up and fades alpha, removes when expired |
| Skill-specific colors | Color per skill (attack=red, strength=orange, etc.) |

### 9.5 Integration points

- `AureliaEconomyService` skill learn → `ExperienceDropManager.spawn({skillId, amount: skill.price, position})`
- Enemy kill gold grant → `ExperienceDropManager.spawn({skillId: 'combat', amount: gold, position})`
- Frame loop: director calls `manager.update(delta)` each frame

### 9.6 Tests to create

| Test file | Cases |
|---|---|
| `test/client/ui/ExperienceDropManager.test.ts` | spawn cap, pool reuse, animation lifecycle, dispose removes all |
| `test/client/ui/ExperienceDrop.test.ts` | single drop positioning, fade, expiry |

### 9.7 Validation

`npx vitest run test/client/ui/ExperienceDrop*.test.ts` + `npm run type-check`

---

## 10. Phase 5 — Player status bars

**Objective:** Build health/prayer bars above the player character in combat, modeled on rsc-c `status_bars=1` option and `HealthBar` struct, adapted to our existing `EnemyHealthBars` pattern.

### 10.1 Files to create

| File | Purpose |
|---|---|
| `client/src/4-runtime/ui/PlayerHealthBar.ts` | Single health bar sprite above player |
| `client/src/4-runtime/ui/PlayerStatusBars.ts` | Manager: one bar per local player, health + prayer, distance cull, dispose |
| `client/src/4-runtime/ui/PlayerStatusBarStyles.ts` | OGUI-themed styling |

### 10.2 Files to read (reference only)

- `client/src/4-runtime/ui/EnemyHealthBars.ts` — pooled world-space sprites, zero allocation, distance cull, always-on
- `client/src/2-systems/gameplay/systems/combat/WeaponSystemTypes.ts` — combat state types

### 10.3 API surface

```ts
export interface PlayerStatusBarsSpec {
  entityId: string
  position: () => { x: number; y: number; z: number } | null
  health: () => { current: number; max: number } | null
  prayer: () => { current: number; max: number } | null
}

export class PlayerStatusBars {
  add(spec: PlayerStatusBarsSpec): void
  remove(entityId: string): void
  update(delta: number): void
  dispose(): void
}
```

### 10.4 rsc-c behaviours to port

| rsc-c behaviour | Our adaptation |
|---|---|
| `HEALTH_BAR_MAX=50` | Cap on concurrent bars |
| Health bars above characters in combat | World-space sprites above player, shown when in combat or damaged |
| Prayer bar | Optional second bar if prayer system exists |
| `PRAYER_COUNT=50` | Prayer drain/regenerate animation |

### 10.5 Tests to create

| Test file | Cases |
|---|---|
| `test/client/ui/PlayerStatusBars.test.ts` | add/remove bars, update positions, health changes, distance cull, dispose |

### 10.6 Validation

`npx vitest run test/client/ui/PlayerStatusBars.test.ts` + `npm run type-check`

---

## 11. Doctrine guardrails mapped to each phase

| Doctrine shape | Phase(s) | Guard |
|---|---|---|
| Control that reads nothing is a field that lies | All | Every setting/action has a consumer; dead fields deleted |
| Keymap has exactly one owner | All | New actions in `KeybindingStore` only; no hardcoded literals |
| Capture listener swallows the key | 1–3 | Close/toggle keys use capture phase + `stopImmediatePropagation`, gated on panel open |
| Disposal one level deeper | All | `dispose()` removes DOM, listeners, gameBus subs, timers |
| Constructed ≠ wired ≠ ticked | All | Controller constructed in bootstrap, wired via `gameBus`, ticked only while open |
| Two builders of one mapping | 1 (Bank) | Bank grid and inventory-alongside-bank both read the same snapshot; no duplicate item list |
| `else` catch-all is a black hole | All | No catch-all `return` in classifiers; unknown input stays observable |
| Frustum cull / bounding sphere | N/A | Not applicable (UI phases) |

---

## 12. Failure modes and mitigations

| Failure mode | Phase | Mitigation |
|---|---|---|
| Panel opens but close key does nothing | 1–3 | Key reads `KeybindingStore` at press time, not construction time; `stopImmediatePropagation` gated on `isOpen()` |
| DOM leaks between tests | All | `document.body.innerHTML = ''` in `afterEach`; every test calls `dispose()` |
| Optimistic apply then server rejects | 1–3 | Bank uses server-owned snapshot (no optimistic apply); Trade/Duel apply optimistically + revert on `INVENTORY_ERROR` |
| Two keybindings conflict | All | `KeybindingStore` conflict handling returns `conflict` to caller (swap vs keep), never silently steals |
| Setting persists but nothing reads it | All | Audit every persisted field for a consumer before adding |
| Panel rendered underneath menu | All | z-index uses `OGUI.zDialog` (9500) + offset, not literal round numbers |
| Escape closes wrong panel | All | Modal attribute `aria-modal="true"`, focus management, Escape handler checks `isOpen()` first |

---

## 13. Rollout / migration

- No migration needed (all new features, no existing data).
- Each phase ships independently behind its own keybind toggle; no feature gate required unless design requests one.
- No server changes required for Phase 1 (bank reads from `AureliaEconomyService` snapshot). If a server-owned bank endpoint is needed, that's a follow-up task.
- Social/Trade/Duel require server intent handlers (`social_add_friend`, `trade_offer`, `duel_request`, etc.) — defined in this plan's multiplayer flow sections but server implementation is out of scope for the client plan.

---

## 14. Open questions (need user answers)

**Q1 — Phase scope:** Should all five features (A–E) be integrated, or only a subset? My recommendation: **all five**, starting with Bank (Phase 1) since it's the most complete and self-contained.

**Q2 — Bank backend:** Does a server-owned bank snapshot/endpoint already exist, or should Phase 1 bank read from `AureliaEconomyService` (client-side gold counter) only? My recommendation: **Phase 1 uses `AureliaEconomyService`** (client-side), server bank endpoint is a follow-up.

**Q3 — Social/Trade/Duel server handlers:** Should the client plan include defining the server intent handler signatures (`social_add_friend`, `trade_offer`, `duel_request`, etc.) even though server implementation is out of scope? My recommendation: **yes**, define them in the plan so the client contract is complete.

**Q4 — Experience drops implementation:** World-space three.js sprites (like `EnemyHealthBars`) or DOM billboards? My recommendation: **world-space three.js sprites**, matching `EnemyHealthBars` for zero DOM thrashing.

**Q5 — Plan file location:** Keep at `.kilo/plans/1793658605190-rsc-c-integration-plan.md`? My recommendation: **yes**, consistent with the existing plan.

---

## 15. Acceptance criteria (plan is implementation-ready when)

- [ ] Q1–Q5 answered by user
- [ ] Plan file written (this document)
- [ ] `plan_exit` called with the plan path

Once answered, an implementation-capable agent can execute Phase 0, then Phase 1, etc., in order.
