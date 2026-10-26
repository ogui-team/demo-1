# Playtest Triage — Aurelia Hub + Modes (2026-10-26)

> **Superseded for causes and sequencing.** The consolidated, code-backed
> version is `docs/PLAYTEST_2026-10-26_aurelia-hub-modes.md`. This file keeps
> the original routing IDs and per-issue notes as historical context; where the
> two disagree on a cause, the consolidated document wins.

**Goal:** Route completed playtest findings to owners, separate known gaps from regressions, and select the next focused fix pass.

**Source:** User-completed playtest plan `.kilo/plans/1793034879393-aurelia-hub-playtest.md` (Sessions A–F filled in).

**Verdict:** FAIL / blocker. Multiple P0 sessions failed. Old "console is dead" assumption is stale — user confirms `0` opens the console; only missing cursor/typing.

---

## 1. Routing table — every "no" / confusion ≥4

| # | Finding | Session | Worked? | Confusing | Owner | Regression? |
|---|---------|---------|---------|-----------|-------|-------------|
| P0-1 | Horde death: stays at 0 HP, no respawn choice | D1.5 | N | 5 | client-gameplay | Yes |
| P0-2 | Drift Bomb buy menu unclickable; loadout swaps to hub kit | C1.4 | N | 5 | client-gameplay | Yes |
| P0-3 | aurelia_hub: `{0,1,0}` flash + stuck loading screen | A1.3/A1.4 | N | 4 | client-gameplay | Yes |
| P0-4 | Editor P-toggle: ghosts, double-spawn, delete unresponsive | B1.2–B2.3 | N | 4 | editor-tools | Yes |
| P0-5 | Freeplay: instant floor fall; physgun not draggable | E1.2/E1.4 | N | 4 | client-gameplay/editor-tools | Yes |
| P1-1 | Left mouse always triggers nova | A4.5 | N | 4 | client-gameplay | Yes |
| P1-2 | Pickup: 1234919s cooldown; push/lag blocks E | A4.4/A6.1 | N | 4 | client-gameplay/netcode | Yes |
| P1-3 | Music volume dead; game music drone; startup loud burst | A6.1/A6.2 | N | 3 | audio | Partial |
| P1-4 | Two cooldown bars per toolbar slot; black weapon slot | K5/A4.1 | N | 3 | client-ui-ux | Yes |
| P1-5 | Tooltip +12 doesn't update damage; no hover overlay | K6/A4.9 | N | 3 | client-ui-ux | Yes |
| P1-6 | Escape twice needed | A5.1 | N | 2 | client-ui-ux | Yes |
| P1-7 | High-quality black trees/rocks; bright cards | K2/A3.2 | N | 4 | client-render | Yes |
| P1-8 | Mobs invisible outside spawn; healthbars misaligned | K15/A3.3 | N | 4 | client-render | Yes |
| P1-9 | Fog color stale until weather reselect | A3 fog note | N | 3 | client-render | Yes |

### Known gaps (not regressions — do not file as new)

| Finding | Session | Notes |
|---------|---------|-------|
| Dev console `0` opens but no cursor/typing | F1.1 / K17 | Was assumed dead; user confirms it opens. Only cursor/typing missing. |
| Character preview missing until re-click | Global preconditions | Known UI gap; not a regression. |
| `?sky=1` = noon | A3.1 / K3 | Documented in PLAYTEST_2026-10-21. |

---

## 2. Code-backed cause inspection (no changes yet)

| Finding | Likely owner file | Suspected cause |
|---------|-------------------|-----------------|
| Horde loadout leak | `gameModeContextSetup.ts` `getSpawnLoadoutItems` | Adds frontier archetype items to every mode |
| Horde death no-respawn | `HordeGameMode.ts` `onPlayerDeath` + `RuntimeAuxiliaryAssembly.ts` | `getRaw('mode')` vs `getRaw('game.mode')` key mismatch; `offlineRespawnTimeoutId` never set; `HitFeedback.ts` only fades overlay |
| aurelia_hub `{0,1,0}` flash | `GameLaunchCoordinator.ts:1322` | Async placeholder spawn bug — player spawns at origin before world position resolved |
| Editor double-spawn/delete | `PrefabPlacementSystem.ts` | Pivot normalization / duplicate attachment |
| Black foliage | `AureliaFrontierWorldBuilder.ts` + `VertexAO.ts` | Unconditional `applyVertexAOToGroup(root)` bakes shared geometry |
| Pickup 1234919s | `PickupSystem.ts` | `cooldownRemainingMs = availableAt - engineTime.now()` clock mismatch |
| Left mouse nova | `PlayController.ts` + `WeaponSystem.ts` | Hardcoded nova instead of active slot |
| Music volume dead | `AudioPlugin.ts` | Slider writes persisted field with no consumer |

---

## 3. Next focused fix pass — P0 blockers

**Recommendation:** Fix P0-1 (horde death + loadout leak) and P0-3 (aurelia_hub loading) first. Both are client-gameplay with identified code locations. P0-4 (editor toggle) depends on `GameLaunchCoordinator.ts` teardown — sequence after P0-3 settles.

**Wave 1 — client-gameplay (serialized, shared `GameLaunchCoordinator.ts`):**

1. **Horde loadout leak:** Stop `getSpawnLoadoutItems` from adding frontier archetype items to horde. Horde should get its own kit (`debug_fireball`, `shotgun`, `pistol`).
2. **Horde death real respawn:** Fix `mode` vs `game.mode` key mismatch in `RuntimeAuxiliaryAssembly.ts`; set `offlineRespawnTimeoutId`; implement actual respawn flow (not just `HitFeedback.ts` overlay fade).
3. **aurelia_hub loading:** Resolve spawn position before player entity creation; eliminate `{0,1,0}` flash at Crownspire.

**Wave 2 — editor-tools (after Wave 1 settles `GameLaunchCoordinator.ts`):**

4. **Editor P-toggle teardown:** Ghosts, double-spawn, delete unresponsive. Ensure teardown registry clears listeners/nodes on play exit.

**Wave 3 — P1 follow-ups (disjoint agents, after P0 green):**

5. client-render: black foliage via `VertexAO.ts`; mobs invisible via culling space.
6. audio: music volume wiring; startup burst.
7. client-ui-ux: cooldown bars, weapon slot, tooltip, Escape.

**Stopping point:** After Wave 1 + Wave 2, re-run Sessions A–D from the playtest plan. If all P0 Worked? = Y, stop. Do not start P1 until P0 is green.

---

## 4. Validation plan

For each fix:
- `npm run type-check` — no new type errors
- `npm run validate:architecture` — no layer violations
- `npm run validate:authority` — no authority violations
- Re-run matching playtest session: Worked? = Y
- Add regression test where testable (horde death, pickup cooldown)

**Do not:** silently re-baseline `validate:test-types`; start the 19-file SCC inversion; start wholesale port refactor; blanket `git add -A`.

---

## 5. Pre-commit review

- Inspect `server/data/characters.json` (dirty, 320 deletions at 18:36) — do not treat as this session's work.
- Inspect agent-owned `AvatarBuilder.ts` and minimally touched `hubChecks.ts`.
- Stage only reviewed files.