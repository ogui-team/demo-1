# W2/W3 Work Orders (draft)

> **STATUS 2026-11-19 — implemented + verified, wired end-to-end.**
> - **W3 caravan authority: DONE.** Server now handles `caravan_start` / `_waypoint` / `_attack` / `_loot` / `_arrived` (`server/src/gameplay/GameplayCommands.ts` union + cases; `server/src/core/GameSession.ts` `_handleCaravan*` + `caravans` ledger). Both sides read `CARAVAN_COMMANDS` (`packages/shared-contracts/src/gameplay/caravan.ts`). The old client sent `CARAVAN_START` (uppercase) against a lowercase union — a silent no-op; fixed. Reachable in-game via the King's `frontier_supply_the_caravan` quest (NPCIntegration starts + begins the convoy).
> - **W2 castle vendor: DONE.** `castle-vendor` added to `AURELIA_VENDORS` (`AureliaEconomyService.ts`), placed at (14,0) — outside the castle gate (6 m) and King (9 m) rings.
> - **W2 bank: DONE, end-to-end.** Client receives `BANK_STATE`/`BANK_RESULT` (`MultiplayerClient.ts`); `BankLedger` (`client/src/4-runtime/ui/BankLedger.ts`) holds the server-authoritative slots; `FrontierUtilityPanels` (`client/src/4-runtime/ui/FrontierUtilityPanels.ts`) renders a bank panel with Deposit/Withdraw. Open with **N** (rebindable), close with **N**/ESC.
> - **W2 friends: DONE, end-to-end.** Client receives `SOCIAL_STATE`/`SOCIAL_RESULT`; friends panel with add/remove. Open with **L**.
> - **W2 tips: DONE.** Rotating "Trail Wisdom" card. Open with **H**.
> - **Wiring:** `FrontierUtilityPanels` constructed in `AureliaFrontierRuntimeDirector` (after `vendorHud`), `setActive` on mode enter/exit, `dispose` with the director. Keys registered in `KeybindingStore` (`bank`=N, `friends`=L, `tips`=H), so the settings panel and rebinding own them.
> - **CORRECTION — `FrontierJobSystem` IS ticked.** The earlier draft claimed `update()` had no call site; it is called at `AureliaFrontierRuntimeDirector.ts:2416` (`frontierJob?.update(FRAME_DELTA)`) and `registerPlayer` at `:2433`. The grep that "proved" otherwise used the wrong variable name. No change needed.
> - **CORRECTION — `player-trading.ts` IS wired.** `GameSession.ts:1194-:1197` wires the trade commands and `:3708` calls `createTrade`. Single owner.
> - **CORRECTION — the duplicate `PlayerTradeStallService` is dead code.** Both constructors live in the orphaned `2-gameplay` layer, reachable only from the `4-app` `ApplicationMain.ts` scaffold (constructed with `null as any`), not the live frontier path. Left untouched deliberately.
>
> Verification run: `npm run type-check` clean; `npm run validate:architecture` + `validate:authority` green; UI suite 371 pass; `FrontierUtilityPanels` 6, `BankLedger` 5, `KeybindingStore` 23, `CaravanSystem` 21, `GameplayCommands` 60+, `AureliaVendorCatalog` 3 — all green.

Per AGENTS.md §12: every work order carries Target, In-Scope Whitelist, Traps & Guardrails, Deterministic Acceptance Test. All facts below are grounded in the live tree (file:line cited). Do not implement from memory — re-read the cited lines before touching code.

---

## W2 — The Stalls (castle vendor economy)

### Target
Stand up the castle-facing half of the stall economy: a castle vendor entry in `AURELIA_VENDORS`, a bank UI panel backed by the existing server bank state, player-stall licence/registration wiring, outfit (appearance) surface, a tips surface, and the friends list. Everything must live in the enforced layer order `0-foundation < 1-kernel < 2-systems < 3-network < 4-runtime` — nothing new in `2-gameplay`.

### In-Scope Whitelist
- `packages/shared-contracts/src/gameplay/caravan.ts` — read-only reference for the caravan route/castle gate (W3 boundary, do not edit here).
- `client/src/4-runtime/runtime/coordinators/AureliaEconomyService.ts` — `AURELIA_VENDORS` (def at :216; castle entry missing — vendors are willowmere/emberfall/sunwell-merchant/sunwell-smith/verdant only). Add `castle-vendor` entry keyed to `npc_castle_king` at `(0, 12)` from `packages/shared-contracts/src/world/aurelia-npcs.ts:152`.
- `client/src/1-kernel/vendor/VendorTradingEngine.ts` — class at :111; pure data, already correct layer. Do not move.
- `client/src/2-gameplay/inventory/InventorySystemOrchestrator.ts` — constructs `VendorTradingEngine` (:89) and `PlayerTradeStallService` (:90). **ORPHANED LAYER** (`2-gameplay` is outside `0→1→2→3→4`); do not add new logic here, only re-export/compose if needed.
- `client/src/1-kernel/economy/PlayerTradeStallService.ts` — class at :72; stall deploy/listing/buy. Constructed a SECOND time at `client/src/2-gameplay/world/WorldChunkOrchestrator.ts:94` — duplicate ownership trap; W2 must pick ONE owner.
- `client/src/1-kernel/social/SocialFriendSystemEngine.ts` — friend/block/ignore + chat channels at :14-:60; pure data. Wire to UI if absent.
- `client/src/4-runtime/ui/CharacterSheetPanel.ts` — outfit/appearance surface already exists (:254-:309 reads `MenuIdentitySystem` appearance). Verify, do not rebuild.
- `client/src/4-runtime/ui/MenuIdentitySystem.ts` — `AvatarAppearance` state at :71.
- `server/src/gameplay/GameplayCommands.ts` — `bank_deposit`/`bank_withdraw`/`bank_state` at :732-:749; ports declared :298-:300. `server/src/core/GameSession.ts` — `BankState` at :701, handlers wired :1191-:1193, `BANK_STATE` ws replies :3668/:3693/:3702.
- `server/src/gameplay/GameplayCommands.ts` — social commands `social_add_friend`/`:ignore`/etc. allowlisted (~line 170s).

### Traps & Guardrails
- **No bank UI panel exists.** Grep for `BankPanel|bank_panel|BankUI|openBank` in `client/src` returned zero hits (only `LeanBank` false positives). Bank logic is server-only; W2 must build the client panel + wire `BANK_STATE` ws messages.
- **No tips system exists.** Grep for `TipSystem|tips_panel|showTip` returned zero hits. Tips is net-new UI + data, not a hidden existing module.
- **`2-gameplay` is orphaned AND its stall duplicate is dead code (corrected).** `InventorySystemOrchestrator` (`:90`) and `WorldChunkOrchestrator` (`:94`) each construct a `PlayerTradeStallService`, but both live outside `0→1→2→3→4` and are reachable only from the `4-app` `ApplicationMain.ts` scaffold (constructed with `null as any`). The live economy is `AureliaEconomyService`, which never uses `VendorTradingEngine`/`PlayerTradeStallService`. Do NOT add W2 code to `2-gameplay` or restructure the dead scaffold — that is churn with no live effect.
- **Do not invent a castle vendor that duplicates Sunwell.** `AURELIA_VENDORS` already has `sunwell-merchant`/`sunwell-smith`; the castle entry must be keyed to `npc_castle_king` and not reuse Sunwell stock ids (silent no-op if item ids don't resolve — see `player-trading.ts` doc and `QuestSystem.test.ts` absence assertions).
- **Architecture gate:** `npm run validate:architecture` must stay green; any new import crossing layer boundaries fails.

### Deterministic Acceptance Test
1. `AURELIA_VENDORS` contains exactly one entry with `id === 'castle-vendor'` whose `x,z` matches `npc_castle_king` (0, 12) and whose every `inventory[].itemId` resolves to a known item/skill id (no dangling item ids).
2. A new bank panel test renders, sends `bank_deposit`/`bank_withdraw`/`bank_state`, and asserts the client receives `BANK_STATE` ws slots matching `GameSession._handleBank*` state (`server/src/core/GameSession.ts:3651-:3702`).
3. `PlayerTradeStallService` is constructed exactly once (grep `new PlayerTradeStallService` → single call site); `registerStall`/`deployListing`/`buyListing` behave per `PlayerTradeStallService.ts:49-:63` result shapes.
4. Friends list test: `SocialFriendSystemEngine.addFriend`/`removeFriend`/`getPending` enforce `maxFriends` (200, :71) and `friend_list_full` reason (:169).
5. `npm run type-check` + `npm run validate:architecture` + `npm run validate:authority` all clean; touched tests pass under vitest.

---

## W3 — The Road (caravan loop + frontier job identity)

### Target
Make the caravan loop and frontier job identity actually functional end-to-end: (a) the caravan's claimed "server authority via gameplay commands" is currently false — no `caravan_*` handler exists server-side, so fix the server side or retract the claim; (b) `FrontierJobSystem` is constructed but **never ticked** (`update()` has zero call sites), so cloak cooldowns never elapse; wire its tick and `registerPlayer` call path; (c) verify the Hunter/Thief pseudonym + `getDisplayName` rule and the King-gated convoy start.

### In-Scope Whitelist
- `client/src/2-systems/gameplay/systems/world/CaravanSystem.ts` — class at :60; header at :7 claims "Client-side prediction with server authority via gameplay commands." Sends `CARAVAN_START`/`:ATTACK`/`:LOOT`/`:ARRIVED` (:157, :258, :291, :320). Ticked at `client/src/4-runtime/runtime/bootstrapClientRuntime.ts:4437-:4444` (`advanceConvoy` per convoy per frame). Constructed :1011, registered runtime system :1117, `window.__caravanSystem` :1125. `startConvoy` called from `AureliaFrontierWorldBuilder.ts:3596` and `.lighting.ts:54` (both via `window.__caravanSystem`).
- `packages/shared-contracts/src/gameplay/caravan.ts` — `CaravanState` (:9), 5 waypoints `CARAVAN_ROUTE_WAYPOINTS` (:67-:73, castle_gate→aurelia_frontier), `DEFAULT_WAGON_STATS` (:75), `CARAVAN_ATTACK_RANGE` :83 (3 m). Read-only source of truth for both sides.
- `server/src/gameplay/GameplayCommands.ts` — command allowlist ~:100-:175; grep for `caravan|Caravan` in `server/src` returned **zero** hits — no `caravan_*` handler exists. `caravan.ts` command names are not in the allowlist.
- `packages/shared-contracts/src/gameplay/player-trading.ts` — `TradeRequest` state machine (:25-:41), `TradePorts` (:43-:55), `createTrade`/:acceptTrade/:declineTrade/:cancelTrade (:122-:246). Pure, import-free. Server trade commands `trade_offer`/`:accept`/`:decline`/`:cancel` at GameplayCommands.ts:751-:772 wire to `GameSession.ts:1194-:1197` — verify these use `player-trading.ts` or are a second state machine.
- `client/src/2-systems/gameplay/systems/frontier/FrontierJobSystem.ts` — class at :111; Hunter/Thief/neutral, pseudonyms (:309 `getDisplayName`), cloaks, bounties, infamy, tracker (:505). Constructed `phase3-gameplay.ts:271` (inert: tags + isInSafeZone only), stored :510, exposed `bootstrapClientRuntime.ts:2474` as `frontierJob`. `registerPlayer(entityId)` at :271 called from `AureliaFrontierRuntimeDirector.ts:2433`.
- `packages/shared-contracts/src/world/aurelia-npcs.ts` — `npc_castle_king` at (0, 12) :152-:158, comment :149 "Gates the caravan".
- `client/src/4-runtime/runtime/bootstrapClientRuntime.ts` — caravan adapter :1007-:1044, npcIntegration caravan ports :2103-:2135, runtime-system update loop :4430-:4464.

### Traps & Guardrails
- **Caravan authority claim is false.** `grep caravan server/src` = 0 hits. `CARAVAN_START`/`:ATTACK`/`:LOOT`/`:ARRIVED` are sent via `sendCaravanCommand` → `mpClient.sendGameplayCommand` (`bootstrapClientRuntime.ts:1041`) but nothing server-side handles them. W3 must either add server handlers + allowlist entries, or change the CaravanSystem header and make it client-only with an explicit local-authority contract. Do not leave the lie in place.
- **`FrontierJobSystem.update()` is ticked** (corrected). `AureliaFrontierRuntimeDirector.ts:2416` calls `frontierJob?.update(FRAME_DELTA)`; cloak cooldowns (`cloakCooldowns`, :126) DO decrement. The earlier "never called" finding was a wrong-variable grep. If a future refactor drops the director call, cooldowns silently freeze — guard is the existing frontier runtime test, not a new one.
- **`registerPlayer` call path:** `AureliaFrontierRuntimeDirector.ts:2433` (`frontierJob?.registerPlayer(playerId)`), and `ClientWorldRuntimeCoordinatorPlayerRuntime.ts:81` documents that registerPlayer owns job tags. Verify every player registration path reaches it, or neutral players stay tagless forever.
- **`getDisplayName` pseudonym rule** (:309-:314): neutral/undisguised → real name; otherwise `state.pseudonym`. Tests must assert the pseudonym comes from `rollPseudonym` (:635), not a hardcoded string.
- **`player-trading.ts` is the single owner (corrected).** Trade commands `trade_offer`/`:accept`/`:decline`/`:cancel` at `GameplayCommands.ts:751-:772` wire to `GameSession.ts:1194-:1197`, which call `createTrade`/`acceptTrade`/etc. from `player-trading.ts` (`:3706-:3763`). Not a second state machine.
- **Caravan coordinates are world-space on server, render-space on client** (`CaravanInstance.x/z` doc :41) — do not mix with `RenderOriginShift`-shifted level geometry when spawning wagon meshes.

### Deterministic Acceptance Test
1. Server-side: `grep -R caravan server/src` returns handler code (not zero); `CARAVAN_START`/`:ATTACK`/`:LOOT`/`:ARRIVED` are in the GameplayCommands allowlist and handled against `CARAVAN_ROUTE_WAYPOINTS` (a client cannot teleport the wagon — waypoint chain enforced server-side).
2. Client-side: `FrontierJobSystem.update(dt)` is invoked from the runtime update loop; a cloak cooldown started via `wearCloak`/`removeCloak` (`FRONTIER_JOB_COOLDOWN_SECONDS`) reaches 0 after `dt` accumulation and `on-cooldown` clears. Mutation check: deleting the update call site fails this test.
3. `registerPlayer` is reachable from the local-player spawn path; a fresh player gets `JobNeutral` tag and `getTrueJob === 'neutral'`, `getDisplayName` returns the real name.
4. `getDisplayName(entity, realName)` returns `state.pseudonym` (`Hunter_#NN` / `Outlaw_#NN` format from `rollPseudonym`) for a sworn, undisguised player, and the real name for neutral.
5. `startConvoy('convoy_1', ownerId, 'castle_gate')` succeeds only at waypoint 0 (`castle_gate`, x:0,z:0) and is gated behind `convoyGate`; the King (`npc_castle_king`, 0,12) is the documented gate — if gate logic exists it reads from `npc_castle_king`, not a hardcoded position.
6. `npm run type-check` + `npm run validate:architecture` + `npm run validate:authority` clean; touched tests pass under vitest.

---

### Cross-cutting
- **Lead-only files (AGENTS.md §9):** `ClientWorldRuntimeCoordinator*`, `phase3-ui.ts`, `UICompositionCoordinator`, `PrefabSystem`, `PrefabVisualSource`, `packages/shared-contracts/**`, `AGENTS.md`, `docs/AGENT_DOCTRINE.md` are lead-only. Workers request changes; leads batch during merge. W2/W3 avoid these except read-only reference.
- **Doctrine gate:** `npm run validate:doctrine` must stay green; new catch-all `else` on type discriminators or silent no-op builders will be flagged (`black-hole-classifier-default`, `duplicate-mapping-ownership`).
