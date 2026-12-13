# X-Sprint Orphan Inventory — built-but-unwired audit (2026-12-12)

Method: three scoped source audits (boot/profile, graphics/feel, Hub UI) +
the repo's own sweeps. `knip` is not installed or configured anywhere in this
repo, and no config exists for its webpack entries / vitest / workspaces —
`npx knip` would download a tool and produce unconfigured noise, so the
repo-native sweeps are the instrument of record:

- `npm run scorecard:sweep` — **37/37 declared systems registered** (exit 0).
- `npm run scorecard:subsystems` — **15/15** after repairing g5/g6/g8, whose
  probe queried a kernel-registry entry (`dodInspectorPlugin`) that the
  design deliberately removed from the corridor manifest in favour of the
  PluginRegistry. The probe now reads the plugin's DOM surface. (Pre-existing
  false failures, not a regression.)

Every row has an explicit disposition. "WIRED this session" = code changed
and locked by a test in the super-fix wave.

## WIRE — real features, connected this session

| Item | Evidence of the gap | Fix |
|---|---|---|
| Chat (`CHAT_SEND`) | Client sent `CHAT_SEND`; server switch matches `chat_send` exactly → every message dropped | Client sends `chat_send`; test that pinned the wrong casing corrected (`ChatIntegration.ts`, `bootstrapClientRuntime.ts` comment) |
| `quest_reach_zone` | Client sent it; server had no case (fell to `default: break`), runtime already had `recordReachZone` | Full endpoint: command union + case + `reachZone` port + `GameSession._handleZoneReach` adjudicating against the shared zone table. Pure predicate `isInsideZoneDiscoveryRadius` extracted into contracts; registry + server share one rule. Tests: dispatch (incl. forged-player-id refusal) + geometry/parity |
| Party (client half) | Server fully wired (`PARTY_COMMAND` → `PARTY_STATE/INVITE/EVENT/ERROR`); client `sendPartyCommand` had zero callers, replies never dispatched, `PartyClient` never constructed | Dispatch cases in `MultiplayerClient` (test-locked); `PartyClient` constructed in the bootstrap chat block and passed as ChatIntegration's party port (slash commands live) |
| Hub 2D tick | Hub launch activates mode `ffa` → profile `full` → 2D stack ticks in a 3D session | Coordinator re-resolves profile by map/mode after activating `ffa`; `aurelia_hub` joins the hub-profile ids; `spriteAtlasSystem` tick gate added (was the one ungated entry). Guard test scans the call site + order |
| Pixel/colour/dither sliders | Panel sliders mutated only the `window.__graphicsSettings` blob, which the pipeline never reads | `applyDebugGraphicsSettings` now calls `applyActiveCrunchySettings` (same setter AdminPanel drives); rows enable under the Crunchy LOOK (the material that declares the uniforms) |
| Weather density vs tier | `particleCapacityMultiplier` had no reader; weather intensity was preset-only | `WeatherSystem.setWeatherPreset` multiplies by the tier profile; `setIntensity` stays absolute. Test-locked (Low 0.4 / High 1.0 on storm) |
| Feel-layer transport | Weapon hit → HealthSystem callback sink → FeelCoordinator direct call; sink never cleared on teardown | Hits publish on typed `AppEventBus` (`combat:hit`); phase3 subscribes the classifying adapter and unsubscribes + clears the sink in dispose. Bus unit tests + wiring guard |
| Dev contracts watch | Root `dev` built contracts once; edits desynced server `dist` | `packages/shared-contracts` gains `dev` (`tsc --watch`); root `dev`/`dev:both` run it via concurrently beside server+client |

## DELETE — dead duplicates, removed this session (allowlisted)

| Item | Why dead | Disposition |
|---|---|---|
| `client/src/bootloader.ts` (900 lines) | Duplicate bootloader; webpack entry is `bootloader.menu.ts`, zero prod references | **Deleted** after porting its semantics to the menu entry (crash rethrow/modal via `errorBoundary.handle`, corridor-logger wiring, HMR boundary, vitest auto-boot guard) and migrating its 3 tests. Entry in `scripts/deletion-allowlist.json` |
| `client/src/bootloader.game.ts` + webpack entry | Built but never loaded; menu dynamic-imports `bootstrapClientRuntime` directly | **Deleted** (entry + file), allowlisted |
| `client/src/bootloader-test.html` | Unreferenced scratch page loading a non-existent `/dist/bootloader.js` | **Deleted**, allowlisted |
| Root `*.out` / `*.log` / `DIAGNOSE.txt` | Untracked, gitignored run debris | **Deleted from disk** (no tracked impact) |
| `SettingsPanel.renderPipelineMode` + `QualityTierProfile.{shadowQuality,pixelSize,colorBits,maxActiveVFX}` | Written to localStorage/blob, read by nothing; mode duplicated `graphicsLook` (two owners) | **Deleted** with reasons in docblocks; key-filtered settings merge migrates old blobs; tests rewritten to assert absence + live-owner behaviour |

## ARCHIVE — superseded planning docs

14 root Markdown files moved to `archive/root-md/` (kept: `ENGINE_OVERVIEW.md`
the single root overview, `AGENTS.md`, `README.md`, `SDK_README.md` stub):
`AGENTS2`, `AGENT_LOOP_CONSTRAINTS`, `B7_ALREADY_DONE`,
`EDITOR_HEALTH_SCORECARD`, `EDITOR_PLAY_TOGGLE_COMPREHENSIVE_REVIEW`,
`GRAPHICS_OPTIONS_INTEGRATION`, `NETCODE_IDENTITY_FINAL_REPORT`,
`REFRACTOR_SPRINT_PLAN`, `SPRINT_AURELIA_HUB_MULTIPLAYER`,
`SPRINT_AURELIA_LAUNCH_FIX`, `SPRINT_LAUNCH_TIME`, `TODO_NEXT_MONTH`,
`V0_3_1_RELEASE_HARDENING_REPORT`, `V0_3_1_RUNTIME_HEALTH_SCORECARD`.
`npm run validate:deletions` exits 0 (root moves are outside its source
roots; the three `client/src` deletions above carry allowlist entries).

## KEEP — live but narrow, do not "fix" into the main path

- `client/src/engine/renderer|postprocess|...` (`EnvironmentInitializer`,
  `PostProcessingPipeline`, SSAO/DoF services): real code, constructed only
  by `MinigameStage`. The archived `GRAPHICS_OPTIONS_INTEGRATION.md` is its
  contract; it is not wired into the main game by design (PS1 pipeline owns
  the main frame). Not orphans — minigame-scoped.
- `experiments/curious-agent` (webpack entry, self-gated on `?agent=curious`)
  and `experiments/webgpu-bench` (test-covered proofs): referenced, keep.
- Root `engine/` reports: written by `capture-baseline` / capability-audit
  scripts. Tooling output location, keep.

## WIRE-DEFERRED — real, but needs a product/owner decision (not dead buttons)

No dead UI buttons exist for any of these on the Hub today; each is either
frontier-scoped by the director's `setActive(modeName === 'aurelia_frontier')`
or has no client surface yet. Inventoried so they are decided, not drifting:

- **PartyPanel UI**: state mirror + slash commands are live; mounting the
  panel (invite accept/decline affordances) is a Hub-UI composition decision.
- **Quests / Gold+Vendor / Waypoint / Mount panels on the Hub**: director-
  scoped to the frontier by design (the Hub is a social/lobby space; the
  packet director spawning combat systems there is the bug the `ffa`
  activation comment warns about). Quest *interaction* on the Hub already
  works via `NPCIntegration` → `quest_visit` (server-adjudicated).
- **Vendor purchases are client-local economy** (`grantGold` spends): making
  them server-authoritative is an economy decision, not a wiring fix.
- **W8 server command block** (bank/trade/bestiary/social/caravan,
  `GameplayCommands.ts`): fully wired server-side with zero client senders
  and zero client UI. Needs a product surface per system before any sender.
- **`AbilitySystem.setShakeSink`**: setter with zero callers; abilities reach
  feel through the health sink above. Delete-or-wire is the ability-system
  owner's call; left untouched here rather than edited blind.
- **FeelLayer settings toggle**: no `screenShakeEnabled` field exists;
  reduced-motion (AccessibilityPreferences) already zeroes shake+FOV through
  `applyMotionPreference`. Adding a second toggle would create two owners of
  one decision — when a dedicated toggle is wanted, it belongs in
  AccessibilityPreferences beside reduced-motion.
- **Registration gating for 2D systems (marathon X2-T2 literal ask)**:
  deliberately NOT done. `BootstrapProfiles` documents the design —
  construction/registration stay (editor/inspector reach for the systems,
  `ClientWorldRuntimeCoordinator` holds `camera2DSystem` by reference,
  registration is one-shot so skipping it would break same-session
  editor/minigame launches); only per-frame ticking is profile-gated. This
  wave fixed the profile *selection* so the Hub actually gets the gate.
