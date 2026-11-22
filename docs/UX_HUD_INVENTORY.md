# UX / HUD Inventory & Beautification Roadmap

**Status:** survey + roadmap, 2026-11-19.
**Scope:** every HUD / UX / UI surface in `client/src/`.

This document is the "look up everything where UX lives, then save it" deliverable. It
catalogues every UI surface, the rendering approach each one uses, which design language it
belongs to, and a prioritized plan for making the whole interface cohesive and beautiful.

Anything a future session needs in order to restyle a surface without re-deriving the whole
map is here.

---

## 1. The three design languages (the core finding)

The engine does **not** have one UI theme. It has three, and only one of them is a real
token system:

| Language | Where | Token system | Character |
|---|---|---|---|
| **OGUI** (neutral grey) | Engine + gameplay UI: HUD, toolbar, settings, inventory, scoreboard, admin, most debug overlays, flythrough/verdant overlays, closable/error panels | **Yes** — `client/src/2-systems/render/ui/OGUITheme.ts` (colors, spacing, radius, motion, elevation, focus, injected global stylesheet, color-vision remap, UI scale) | Machined, square, monospace, desaturated |
| **Aurelia / Frontier** (warm Georgia-gold) | Frontier-mode overlays: compass, minimap, world map, quest log, vendor, character select, attribute allocator, chat, NPC dialogue, loading screen, character sheet/editor | **No** — literal inline styles duplicated across ~15 files (`Georgia,serif`; `#efe4c8`, `#f7d15c`, `#8a6a32`, `rgba(14,13,11,…)`) | Warm, serif, gold-on-cream, deliberately "not neutral" |
| **Editor studio** (blue slate) | Editor suite: topbar, dock layout, inspector, spawn library, command palette, theme manager | **No** — CSS variables (`--studio-*` in `EditorStudioTheme.ts`, `--suite-*` in `ThemeManager.ts`, `--dock-*` in `EditorDockLayout.ts`) | Dark studio, `sans-serif` / JetBrains Mono |

**Consequence:** any "make the whole HUD beautiful" effort that edits files one-by-one will
fight three unrelated palettes and drift. The correct lever is:

1. **OGUI is the single source of truth for language #1.** Improve it once and every panel
   that imports it inherits the improvement.
2. **The Aurelia theme is a *second owner* problem** (§4 doctrine: duplicate mapping). It is
   duplicated as literals across ~15 files. The safe move is to extract it into a token
   module (mirroring OGUI) — but that touches many concurrently-owned files and must be a
   planned migration, not a blind edit.
3. **The editor theme is already tokenised** (CSS vars); it is internally consistent and
   out of scope for a "beautiful HUD" pass.

---

## 2. Rendering approaches (how UI is actually drawn)

- **Imperative DOM** (`document.createElement` + inline `style`, occasionally `innerHTML`) —
  the overwhelming majority. No framework, no `.css` files (except inline `<style>` in
  `client/src/index.html`).
- **Canvas 2D** — world-space and image UI: `AureliaMinimapHUD`, `AureliaWorldMapOverlay`
  (3 canvases), `ChatBubbles`, `EnemyHealthBars` (canvas → `THREE.CanvasTexture`),
  `PlayerNameplates`, `InventoryCharacterView` (offscreen WebGL → 2D blit),
  `GridSpawnLibrary` thumbnails, `InspectorPanel` preview, `TextureLibraryPanel`,
  `ItemIconAtlas`.
- **Three.js scene UI** (not DOM): `FrontierSupportPulseFx`, `AureliaZoneEditor` rings,
  `AdminVisualizer`, `MinigameStage`, most editor viewport tools/gizmos.
- **Pure data bridges** (`3-ui/`, `BankLedger`, `HUDStateOrchestrator`, `InventoryUIBridge`,
  `ChatDialogueUIBridge`, `GuildTradeStallUIBridge`) — render nothing; a renderer consumes
  their state. Do not "style" these; style their renderer.

**HTML shell:** `client/src/index.html` — boot identity only (cyan-on-navy gradient,
`Courier New`), plus `#canvas`, `#editor-ui-container`, `#ui`. It is the pre-boot flash, not
the game chrome.

---

## 3. Surface inventory

### 3.1 In-game HUD (the centerpiece)

| File | Role | Lang | Notes |
|---|---|---|---|
| `2-systems/gameplay/systems/HUDSystem.ts` | Core HUD: health/shield/ammo/XP/satchel bars, crosshair, round timer, kills, roster, notifications, runtime panels; mode-aware (play/editor/spectator/hidden/loading); rebuilds scaled DOM on resize | OGUI | 2232 lines, imperative DOM. **This is the file a "beautiful HUD" pass centres on.** |
| `HUDSystemConstants.ts` / `HUDSystemTypes.ts` | HUD tokens, theme, adapters, scale constants | OGUI-derived | `DEFAULT_THEME` derives from OGUI; `XP_BAR_FILL='#9b6bff'`. |
| `inventory/ToolbarSystem.ts` | 5-slot hotbar (1–5/wheel), drag, cooldown sweep | OGUI | |
| `modes/rts/systems/RTSHUDSystem.ts` | RTS command grid | OGUI | |
| `render/cinematic/FlythroughOverlay.ts` | Cinematic letterbox + GPU stats | OGUI | |
| `render/cinematic/verdant/VerdantHollowOverlay.ts` | Benchmark instrument panel | OGUI | |

### 3.2 Menus

| File | Role | Lang |
|---|---|---|
| `4-runtime/ui/MainMenu.ts` | Central hub / main menu, sub-screens, backdrops, auth/settings/commerce entry | OGUI |
| `MainMenuRenderer.ts` | Menu screen renderer (scrims, cards, latest-updates, footer) | OGUI + hardcoded `NEWS_TAG_COLORS` |
| `MainMenuInfoPanel.ts` | Reference/hotkey panel | OGUI |
| `SettingsPanel.ts` | Mouse/camera, keybinding editor, touch, visual style, audio, accessibility | OGUI |
| `ServerBrowser.ts` | Server list / lobby / host dialog, team select, SVG thumbnails | OGUI |
| `MapVoting.ts` | Full-screen map-vote overlay | own `'Courier New'` |
| `AuthHudPanel.ts` | Sign-in HUD | OGUI |
| `CommerceShopPanel.ts` | Cosmetic shop | OGUI |
| `CharacterSheetPanel.ts`, `character/CharacterEditorCore.ts` | Character sheet + creator (3D preview) | Georgia-gold |
| `MenuIdentitySystem.ts` | Live 3D identity/avatar preview | OGUI + literals |
| `InGameModePanel.ts` | O-key mode switch | OGUI |
| `login/LoginVista.ts` | Login 3D backdrop (owns/restores scene globals) | Three.js |

### 3.3 Inventory

| File | Role | Lang |
|---|---|---|
| `InventoryGridUI.ts` | Diablo-2 grid + WoW paper doll, drag/drop, tooltips, worn stats | OGUI |
| `InventoryCharacterView.ts` | Paper-doll canvas (offscreen WebGL → 2D) | canvas |
| `InventoryDollLayout.ts` | Equipment-slot coordinates | data |
| `3-ui/inventory/InventoryUIBridge.ts` | Drag-drop state, tooltips | data |
| `BankLedger.ts` | Server-authoritative bank view | data |

### 3.4 Social / chat

| File | Role | Lang |
|---|---|---|
| `ChatWindow.ts` | Bottom-left chat (global/LFG/local/system) | Georgia-gold |
| `ChatBubbles.ts` | Overhead `/me` bubbles (canvas sprites) | canvas |
| `PlayerNameplates.ts` | Floating nameplates (canvas sprites) | canvas |
| `Scoreboard.ts` | Tab scoreboard + wheel scroll | OGUI |
| `NPCConversationUI.ts` | Dialogue box + caption strip | Georgia-gold |
| `3-ui/chat/ChatDialogueUIBridge.ts` | Dialogue tree, channels | data |
| `3-ui/social/GuildTradeStallUIBridge.ts` | Vault / market / auction state | data |

### 3.5 Editor

Editor shell (`4-runtime/editor/`): `EditorMenu`, `EditorTopbarUI`, `EditorStudioTheme`,
`Console`, `FeatureMenuUI`, `ComponentInspector`, `AureliaZoneEditor`, `EditorUIOverlay`
(empty API), plus tools/gizmos (Three.js). Editor docking (`4-runtime/ui/docking/`):
`EditorDockLayout`, `DockManager`, `DockHandle`, `HierarchyPanel`, `InspectorPanel`
(3303 lines, canvas preview), `GridSpawnLibrary`, `ModelBrowserPanel`, `TextureLibraryPanel`,
`SystemsPanel`, `TabbedBottomPanel`, `TopActionBar`, `CommandPalette`, `ThemeManager`,
`AuthAvatarBadge`. Editor theme is the blue studio/suite CSS-variable system.

### 3.6 Aurelia / Frontier overlays

`AureliaCompassHUD`, `AureliaMinimapHUD`, `AureliaWorldMapOverlay`, `AureliaQuestLog`,
`AureliaVendorHUD`, `AureliaCharacterSelect`, `AureliaAttributeAllocator`,
`AureliaLoadingScreen`, `AureliaFrontierRuntimeDirector` (composition root),
`FrontierJobHUD`, `FrontierLootPanel` (OGUI), `FrontierUtilityPanels`,
`FrontierSupportPulseFx`, `WaypointUI` (OGUI + literals), `SoulstoneStationUI` (OGUI),
`SpawnFanfare` + `spawnFanfareLore`. All Georgia-gold except the noted OGUI ones.

### 3.7 Admin / debug / diagnostics

`admin/AdminPanelUI.ts` (OGUI + many literal `rgba`), `editor/admin/AdminPanelController`
+ `AdminVisualizer`; `DebugOverlay`, `NetGraph`, `RuntimeIssueInspector`, `HitFeedback`,
`ErrorPanel`, `ClosablePanel`, `TransitionGuardSystem`, `EnemyHealthBars`;
`diagnostics/debug/*` (DebugUI, CharacterDashboardPanel, StatusMovementDebugPanel,
TitanBenchmarkOverlay, DebugManager…), `diagnostics/hub/hubUi.ts`,
`runtime/DODInspectorPlugin.ts`.

### 3.8 Minigame

`MinigameStage.ts` (Three.js stage + DOM), `games/minigames/cheetahmen/CheetahmenHUD.ts`
(hardcoded `#ff4444/#44ff44/#4444ff`), `MinigameHarness`, `visuals.ts`.

**Approximate total:** ~125–130 UI-bearing files (~90 render visible UI, ~20 pure-data
bridges, remainder Three.js-scene UI or logic).

---

## 4. What was changed in this pass (beautification)

The doctrine forbids a blind sweep across ~90 files (multi-agent ownership, "two builders of
one mapping", pixel-pinned tests). So this pass improved the **single source of truth** and
the **centerpiece**, which is where beauty has the highest leverage and the lowest risk:

1. **OGUI design system (`OGUITheme.ts`)** — richer, more modern global primitives that
   cascade to every OGUI panel: gradient buttons with hover lift, refined range/scrollbar/
   focus, an elevated panel shadow, and a reusable frosted-card treatment. No token *values*
   were changed (colour-vision remap and `OGUITheme.test.ts` keep passing).

2. **Core HUD (`HUDSystem.ts` + `HUDSystemConstants.ts`)** — a cohesive "frosted glass card"
   look: soft 8px radius, layered drop + inset highlight shadow, a top-down sheen gradient,
   frosted backdrop, meter fills with inset highlight and sunken tracks, refined number
   typography/glow. All geometry that tests pin (corner gutters 14/46px, roster 150px, health
   168px, ammo 132px, crosshair 22px box, tick offsets) is preserved — only cosmetics changed.

3. **Per-frame polish** — the crosshair-spread writer now skips redundant style writes when
   the gap is unchanged, so an idle reticle stops touching the DOM 60×/s.

Everything else in this inventory is now a **catalogued, prioritized backlog** rather than an
unknown.

---

## 5. Roadmap (prioritized)

### P0 — polish the centerpiece (this pass)
- Core HUD frosted-card redesign + per-frame write reduction. **Done.**
- OGUI global primitives modernised. **Done.**

### P1 — make the HUD feel alive (small, safe, high-impact)
- Damage vignette: subtle chromatic edge, not just a flat red radial.
- Low-HP state: pulse the *bar fill* glow (already via `ogui-critical`), add a matching edge
  tint.
- Notifications: slide/fade in with the existing `ogui-slidein` keyframe; queue rather than
  replace when messages arrive faster than they read.
- Ammo low warning: animate the magazine colour with a soft blink (respect reduced-motion).
- XP bar: a level-up flash sweep when `level` increases.

### P2 — unify the Aurelia/Frontier theme (the real duplication)
- Extract the Georgia-gold literals into `AureliaTheme.ts` (mirror of OGUI: colors, serif
  stack, radii, shadows). Migrate the ~15 files to import it. **This is the single biggest
  "two owners of one mapping" risk in the UI.** Requires touching concurrently-owned files →
  schedule as a planned migration with the owning agents, not an ad-hoc sweep.

### P3 — menus as declarative markup (optional, investigate)
- The menus are imperative DOM. A declarative path (template strings → `innerHTML` with
  sanitised interpolation, or a tiny hyperscript helper) would cut `MainMenu`/`SettingsPanel`
  bulk. High effort, high risk; only worth it if menu churn continues. Not started.

### P4 — accessibility & consistency sweep
- One keycap component (`.ogui-kbd` exists) used everywhere instead of literal `[ E ]`.
- One button component; audit literal `rgba()` fills in `AdminPanelUI` against OGUI tokens.
- Reduced-motion coverage for the new animations added in P1.

---

## 6. Guardrails for whoever continues

- Layer order is law; shared-contracts imports zero engine/THREE.
- OGUI is the ONE owner of language #1 — do not fork its palette.
- Preserve pixel-pinned contracts: corner gutters (14/46), roster 150 / health 168 / ammo
  132 px min-sizes, crosshair 22px + 7px ticks, all `_hud_*` ids, and the scale identity at
  `scale === 1` (`test/client/engine/ui/HUDSystem.scale.test.ts`).
- Many `4-runtime/ui/` files are mid-edit by concurrent agents — check `git status` and the
  handovers before editing any of them.
- Validate: `npm run type-check`, `npm run validate:architecture`, and the touched vitest
  files before declaring done.