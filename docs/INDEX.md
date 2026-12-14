# 📚 PS1 Engine Documentation Index

**Solo Developer Quick Navigation**  
*Last Updated: 2026-12-14 — reconciled to v0.3.2. The "read the newest first" list below is the
currency index: when a handover lands, it goes there. Everything else on this page is structure,
and structure does not go stale — status claims do, so the status block at the bottom says where
to measure rather than quoting a number.*

---

## 🏆 CURRENT RELEASE - v0.3.2 ✅

**Status:** Production ready — kernel suite green (57 files / 657 test declarations, 2026-12-14), SystemContract architecture live  
**Highlights:** SystemContract replaces SystemHealthCorridor; EngineBootstrapCore.createSystemContext() is the single source of truth for context creation; registry-owned SystemContractStore (multi-instance + teardown isolation); no system-access globals; camera authority functional (editor ↔ game)

**Start Here:**
1. [AGENT_DOCTRINE.md](AGENT_DOCTRINE.md) — the silent-bug shapes that already cost sessions, and the gate that now blocks them
2. [SYSTEMS_OVERVIEW.md](SYSTEMS_OVERVIEW.md) — Project structure, SystemContract architecture, gameplay systems
3. [02_ARCHITECTURE/ARCHITECTURE.md](02_ARCHITECTURE/ARCHITECTURE.md) — v0.3.1 composition layers and integration surfaces
4. [ENGINE_OVERVIEW.md](../ENGINE_OVERVIEW.md) — Root-level overview (capabilities, SDK, agent templates)
5. [CAMERA_MOVEMENT_DEBUGGING.md](CAMERA_MOVEMENT_DEBUGGING.md) — Camera authority model (functional) and movement
6. [DRIFTBOMB_MODE_DEBUGGING.md](DRIFTBOMB_MODE_DEBUGGING.md) — DriftBomb lifecycle, class selection, team assignment

**Audits and measurement (read the newest first — each supersedes part of the one before):**

- [SESSION_HANDOFF_2026-12-14_review-findings.md](SESSION_HANDOFF_2026-12-14_review-findings.md) — 2026-12-14, read-only review: a dead server→client skill-XP bridge, two `SkillProgression` singletons, an un-ticked `FoliageSystem`, two registry id vocabularies, and stale doctrine claims. **Newest — start here.**
- [SPRINT_X_ORPHAN_INVENTORY.md](SPRINT_X_ORPHAN_INVENTORY.md) — 2026-12-12, the orphan-file deletion and new-wiring record; not linked from an earlier index.
- [SESSION_HANDOFF_2026-12-06_server-connect.md](SESSION_HANDOFF_2026-12-06_server-connect.md) — 2026-12-06, the hub's online join: a `READY` action name the server never listened for, a collider-schema checksum answered from the wrong table, and a launch that rebuilt a world it already owned. (Its key-files list uses the old `coordinators/GameLaunchCoordinator.ts` path; the live file is `client/src/4-runtime/runtime/GameLaunchCoordinator.ts`.)
- [SESSION_HANDOFF_2026-12-05_s25-vitest-finish.md](SESSION_HANDOFF_2026-12-05_s25-vitest-finish.md) — 2026-12-05, the vitest triage (18 failing files / 35 failing tests) finished and the render budgets re-armed.
- [SESSION_HANDOFF_2026-11-30_editor-vanish.md](SESSION_HANDOFF_2026-11-30_editor-vanish.md) · [SESSION_HANDOFF_2026-11-30_cc0-models.md](SESSION_HANDOFF_2026-11-30_cc0-models.md) · [SESSION_HANDOFF_2026-11-27_editor-marathon-m24.md](SESSION_HANDOFF_2026-11-27_editor-marathon-m24.md) — the 11-27…11-30 run. Older handovers are named `SESSION_HANDOFF_<date>*.md` in this directory; sort by name, it is chronological.
- [SESSION_HANDOFF_2026-10-29.md](SESSION_HANDOFF_2026-10-29.md) — 2026-10-29, ADS: the input path called a global facade member the proxy did not forward, so right-click was a silent no-op. Live measurement 75 → 61 → 75 fov.
- [SESSION_HANDOFF_2026-10-28.md](SESSION_HANDOFF_2026-10-28.md) — 2026-10-28, the delta from the scrutiny pass: terrain chunked and measured, budgets re-armed, five foreign failures named, and the draw-call instrument found bound to `null`.
- [REFERENCE_ENGINE_SCRUTINY.md](REFERENCE_ENGINE_SCRUTINY.md) — 2026-10-28, how this engine compares to the AAA class, what is a real gap and what is not, and the three instruments needed before any optimisation. **Start here for "where do we stand".**
- [SCALE_AUDIT_30_POINTS.md](SCALE_AUDIT_30_POINTS.md) — 2026-10-03 + dated addenda, the capability audit (German). Rows have closed since; re-verify against the tree, not the text.
- [UNWIRED_PRIMITIVES.md](UNWIRED_PRIMITIVES.md) — built, tested, deliberately not wired, with the tripwire that keeps it honest.
- [BASELINE_FLYTHROUGH_TRIANGLES.md](BASELINE_FLYTHROUGH_TRIANGLES.md) — the measured frame baseline, including which numbers are software-rasteriser numbers and must not be compared to hardware.

**2026-11-12 multi-agent improvement artifacts (Wave 0, additive):** [ENGINE_IMPROVEMENT_PLAN_2026-11-12.md](ENGINE_IMPROVEMENT_PLAN_2026-11-12.md) · [ENGINE_BASELINE_SNAPSHOT_2026-11-12.md](ENGINE_BASELINE_SNAPSHOT_2026-11-12.md) · [ENGINE_INFLIGHT_CLUSTER_MAP_2026-11-12.md](ENGINE_INFLIGHT_CLUSTER_MAP_2026-11-12.md) · [ENGINE_GATE_STATUS_2026-11-12.md](ENGINE_GATE_STATUS_2026-11-12.md) · [WAVE1_WORK_ORDERS_2026-11-12.md](WAVE1_WORK_ORDERS_2026-11-12.md) · [HANDOFF_2026-11-07_VERIFICATION_AUDIT_2026-11-12.md](HANDOFF_2026-11-07_VERIFICATION_AUDIT_2026-11-12.md) · [HANDOFF_2026-11-07_ADDENDUM_2026-11-12.md](HANDOFF_2026-11-07_ADDENDUM_2026-11-12.md) · [SERVER_TEST_GAP_AUDIT_2026-11-12.md](SERVER_TEST_GAP_AUDIT_2026-11-12.md)

---

## 🗓️ ACTIVE ROADMAP

1. [NEXT_MONTH_ROADMAP_2026-06.md](NEXT_MONTH_ROADMAP_2026-06.md) - June 2026 fix, stabilization, and documentation roadmap (status snapshot; several items like documentation reconciliation are superseded by v0.3.1)

---

## 🏗️ v0.3.1 BOOTSTRAP ARCHITECTURE (SHIPPED ✅)

**Architecture:** Idempotent, Replaceable, Streamable phases with System Registry  
**Status:** ✅ Live — phase bootstrap under `client/src/4-runtime/runtime/bootstrap/`

**What changed vs. the old plan:**
- 690-line bootstrap function → orchestrator + 6 independent phases
- Hidden system creation → Phase contract (pure functions returning PhaseResult)
- Phase reload via `await window.__reloadPhase('phase3')` (runtime debug surface)
- Scattered types → Shared contracts package (single source of truth)

---

👉 **[00_START_HERE/ORGANIZATION_GUIDE.md](00_START_HERE/ORGANIZATION_GUIDE.md)**  
**NEW!** Understand the new doc structure (this will take 2 minutes and save you hours)

👉 **[00_START_HERE/README.md](00_START_HERE/README.md)**  
High-level project overview, features, and structure.

👉 **[00_START_HERE/QUICK_START.md](00_START_HERE/QUICK_START.md)**  
Get the engine running in 5 minutes.

👉 **[00_START_HERE/CURRENT_OVERVIEW.md](00_START_HERE/CURRENT_OVERVIEW.md)**  
Status snapshot (2026-09-13) — the page names the commands that answer it today.

👉 **[00_START_HERE/PROJECT_EVOLUTION_2026.md](00_START_HERE/PROJECT_EVOLUTION_2026.md)**  
Master plan, architecture decisions, roadmap.

👉 **[01_GUIDES/QUICK_CHECKLIST.md](01_GUIDES/QUICK_CHECKLIST.md)**  
Fast reference for common dev tasks (bookmarks this!)

---

## 🌍 AURELIA FRONTIER (Multiplayer)

- **[AURELIA_MP_SPRINT_MARATHON.md](AURELIA_MP_SPRINT_MARATHON.md)** — **Sprint-Plan: zwei Spieler in Aurelia.** Phasen −1 bis 4, Abnahme-Kriterien, offene Fragen. Phase 1 (WorldObjectStore + Halter-Lock) ✅
- **[AURELIA_MULTIPLAYER_ARCHITECTURE.md](AURELIA_MULTIPLAYER_ARCHITECTURE.md)** — Architektur-Recherche (v0.3.1): Ausgangslage, Korrekturen am Plan, Säulen A–D
- **[AURELIA_FRONTIER_TECH_DEMO.md](AURELIA_FRONTIER_TECH_DEMO.md)** — Technische Beschreibung der Frontier
- **[04_MULTIPLAYER/](04_MULTIPLAYER/)** — Netzwerk-Audit, Replikation-Overhaul, Spawn-Fixes

---

## 📖 GUIDES & HOW-TOs

**[01_GUIDES/](01_GUIDES/)** — Practical tutorials and setup guides

- **[DEVELOPER_GUIDE.md](01_GUIDES/DEVELOPER_GUIDE.md)** — Development setup & workflow
- **[ADDING_MODELS.md](01_GUIDES/ADDING_MODELS.md)** — Adding a procedural model (no asset files; registry, material rules, validator)
- **[RUNNING_A_SERVER.md](01_GUIDES/RUNNING_A_SERVER.md)** — Running a server in dev and production; config, character persistence, symptom lookup
- **[DEBUGGING.md](01_GUIDES/DEBUGGING.md)** — Debugging strategies (includes F6 debug menu)
- **[ADMIN_PANEL.md](01_GUIDES/ADMIN_PANEL.md)** — Unified admin & debug panel (Ctrl+Shift+D): cheats, spawner, time control, console
- **[EDITOR_QUICK_START.md](01_GUIDES/EDITOR_QUICK_START.md)** — In-game editor tutorial
- **[GIZMO_SYSTEM_GUIDE.md](01_GUIDES/GIZMO_SYSTEM_GUIDE.md)** — Transform gizmo usage
- **[SELECTION_SYSTEM_GUIDE.md](01_GUIDES/SELECTION_SYSTEM_GUIDE.md)** — Entity selection in editor

---

## 🛠️ EDITOR WORKSTREAMS

**[editor/](editor/)** — Editor implementation, repair, and autonomous execution docs

- **[editor/EDITOR_IMPL_PLAN.md](editor/EDITOR_IMPL_PLAN.md)** — First-wave editor implementation plan and task set
- **[editor/AUTONOMOUS_AGENT_MASTER_PROMPT.md](editor/AUTONOMOUS_AGENT_MASTER_PROMPT.md)** — Original autonomous editor build prompt
- **[editor/EDITOR_REPAIR_AND_ENHANCEMENT_PLAN.md](editor/EDITOR_REPAIR_AND_ENHANCEMENT_PLAN.md)** — Second-wave repair and enhancement roadmap
- **[editor/RAPTOR_NIGHT_SHIFT_MASTER_PROMPT.md](editor/RAPTOR_NIGHT_SHIFT_MASTER_PROMPT.md)** — Overnight low-cost autonomous editor repair prompt
- **[editor/RAPTOR_REPAIR_TASK_QUEUE.md](editor/RAPTOR_REPAIR_TASK_QUEUE.md)** — Live progress queue for Tasks 25-48

---

## 🏗️ ARCHITECTURE (System Design & Decisions)

**[02_ARCHITECTURE/](02_ARCHITECTURE/)** — Core engine architecture

- **[ARCHITECTURE.md](02_ARCHITECTURE/ARCHITECTURE.md)** — Overall engine design & domains
- **[BOOTLOADER_ARCHITECTURE.md](02_ARCHITECTURE/BOOTLOADER_ARCHITECTURE.md)** — 152-byte entry point design
- **[INTEGRATION_FLOW.md](02_ARCHITECTURE/INTEGRATION_FLOW.md)** — System integration patterns
- **[SYSTEM_BOUNDARY_RULES.md](02_ARCHITECTURE/SYSTEM_BOUNDARY_RULES.md)** — Domain separation & constraints
- **[SYSTEM_DEPENDENCY_MAP.md](02_ARCHITECTURE/SYSTEM_DEPENDENCY_MAP.md)** — Component relationships
- **[STATE_MANAGER.md](02_ARCHITECTURE/STATE_MANAGER.md)** — Application state management
- **[MODE_SYSTEM.md](02_ARCHITECTURE/MODE_SYSTEM.md)** — Gameplay modes (freeplay/multiplayer)
- **[COMMUNICATION_PROTOCOL.md](02_ARCHITECTURE/COMMUNICATION_PROTOCOL.md)** — Server communication design

---

## ⚙️ SYSTEMS (Engine Features & Implementations)

**[03_SYSTEMS/](03_SYSTEMS/)** — Individual system documentation

- **[DEBUG_SYSTEM.md](01_GUIDES/DEBUG_SYSTEM.md)** — Debug infrastructure (moved out of `03_SYSTEMS/` into the guides)
- **[ENGINE_CAPABILITY_TRUTH_TABLE.md](03_SYSTEMS/ENGINE_CAPABILITY_TRUTH_TABLE.md)** — Feature matrix
- **[EVENTS.md](03_SYSTEMS/EVENTS.md)** — Event system & message types
- **[SCALING_RULES_5000_NPC.md](03_SYSTEMS/SCALING_RULES_5000_NPC.md)** — Performance targets
- **[INVISIBLE_COLLIDERS_FIX_COMPLETE.md](03_SYSTEMS/INVISIBLE_COLLIDERS_FIX_COMPLETE.md)** — Collision system fixes

---

## 🌐 MULTIPLAYER (Networking & Synchronization)

**[04_MULTIPLAYER/](04_MULTIPLAYER/)** — Network architecture & gameplay sync

- **[NETWORK_ARCHITECTURE_AUDIT.md](04_MULTIPLAYER/NETWORK_ARCHITECTURE_AUDIT.md)** — Multiplayer design
- **[NETWORK_DIAGNOSTICS_FINDINGS.md](archive/2026-05/network_completed/NETWORK_DIAGNOSTICS_FINDINGS.md)** — Network analysis & fixes
- **[MULTIPLAYER_REPLICATION_OVERHAUL_PLAN.md](04_MULTIPLAYER/MULTIPLAYER_REPLICATION_OVERHAUL_PLAN.md)** — State sync strategy
- **[MULTIPLAYER_INIT_AND_SPAWN_FIX_SUMMARY.md](04_MULTIPLAYER/MULTIPLAYER_INIT_AND_SPAWN_FIX_SUMMARY.md)** — Session initialization

---

## ⚡ PERFORMANCE & OPTIMIZATION

**[05_PERFORMANCE/](05_PERFORMANCE/)** — Build optimization & runtime profiling

- **[LAZY_LOAD_INTEGRATION.md](05_PERFORMANCE/LAZY_LOAD_INTEGRATION.md)** — Lazy-loading architecture
- **[WEBPACK_OPTIMIZATION_SUMMARY.md](archive/2026-05/phase_0_and_1/WEBPACK_OPTIMIZATION_SUMMARY.md)** — Build config & caching (archived 2026-05)
- **[GRAPHICS_DEBUG_GUIDE.md](05_PERFORMANCE/GRAPHICS_DEBUG_GUIDE.md)** — GPU profiling & optimization
- **[NETCODE_MEMORY_UPGRADE_PLAN.md](05_PERFORMANCE/NETCODE_MEMORY_UPGRADE_PLAN.md)** — Memory optimization

---

## 📅 PHASES & PLANNING

**[06_PHASES/](06_PHASES/)** — Current roadmap & milestone status

- **[PHASE_3_RUNTIME_GUIDE.md](06_PHASES/PHASE_3_RUNTIME_GUIDE.md)** — ✅ Lazy-load implementation (LOCKED)
- **[PHASE_4_IMPLEMENTATION.md](06_PHASES/PHASE_4_IMPLEMENTATION.md)** — 🚀 Preloading & monitoring (NEXT)
- **[PHASE_4_TESTING.md](06_PHASES/PHASE_4_TESTING.md)** — Phase 4 testing procedures
- **[ENGINE_ROADMAP_v0.1.4_to_v0.2.9.md](06_PHASES/ENGINE_ROADMAP_v0.1.4_to_v0.2.9.md)** — Long-term roadmap
- **[MASTER_ROADMAP_v0_1_4_to_v0_1_9.md](06_PHASES/MASTER_ROADMAP_v0_1_4_to_v0_1_9.md)** — Gameplay milestones

---

## 📋 REFERENCE

**[07_REFERENCE/](07_REFERENCE/)** — Code snippets, audit reports, changelogs

- **[CHANGELOG_v0.1.4.md](07_REFERENCE/CHANGELOG_v0.1.4.md)** — Version history
- **[DEPENDENCY_AUDIT.md](archive/2026-05/audits_completed/DEPENDENCY_AUDIT.md)** — NPM dependencies review (archived 2026-05)
- **[FULL_SYSTEM_AUDIT_v0.1.4.md](07_REFERENCE/FULL_SYSTEM_AUDIT_v0.1.4.md)** — System health report
- **[PROJECT_AUDIT_AND_ROADMAP.md](archive/2026-05/historical/PROJECT_AUDIT_AND_ROADMAP.md)** — Audit + roadmap combined (archived 2026-05)
- **[TEAM_MEMO_LAUNCH.md](07_REFERENCE/TEAM_MEMO_LAUNCH.md)** — Team communication template

---

## 🗂️ ARCHIVE

**[_ARCHIVE/](ARCHIVE/)** — Historical phases, completed milestones

All completed phase documentation and audit history preserved here for reference.

---

## 🎯 QUICK TASK LOOKUP

### "I need to..."

| Task | Start Here |
|------|-----------|
| **Get started coding** | [00_START_HERE/QUICK_START.md](00_START_HERE/QUICK_START.md) |
| **Understand the architecture** | [02_ARCHITECTURE/ARCHITECTURE.md](02_ARCHITECTURE/ARCHITECTURE.md) |
| **Understand gameplay systems** | [SYSTEMS_OVERVIEW.md](SYSTEMS_OVERVIEW.md) |
| **Debug a problem** | [01_GUIDES/DEBUGGING.md](01_GUIDES/DEBUGGING.md) |
| **Camera / movement behavior** | [CAMERA_MOVEMENT_DEBUGGING.md](CAMERA_MOVEMENT_DEBUGGING.md) |
| **DriftBomb mode issues** | [DRIFTBOMB_MODE_DEBUGGING.md](DRIFTBOMB_MODE_DEBUGGING.md) |
| **Optimize performance** | [05_PERFORMANCE/LAZY_LOAD_INTEGRATION.md](05_PERFORMANCE/LAZY_LOAD_INTEGRATION.md) |
| **Fix a multiplayer issue** | [archive/2026-05/network_completed/NETWORK_DIAGNOSTICS_FINDINGS.md](archive/2026-05/network_completed/NETWORK_DIAGNOSTICS_FINDINGS.md) |
| **Add a new feature** | [06_PHASES/MASTER_ROADMAP_v0_1_4_to_v0_1_9.md](06_PHASES/MASTER_ROADMAP_v0_1_4_to_v0_1_9.md) |
| **Find code references** | [archive/2026-05/historical/PROJECT_AUDIT_AND_ROADMAP.md](archive/2026-05/historical/PROJECT_AUDIT_AND_ROADMAP.md) (archived) |
| **View changelog** | [07_REFERENCE/CHANGELOG_v0.1.4.md](07_REFERENCE/CHANGELOG_v0.1.4.md) |

---

## 📊 Project Status

**Current Phase**: v0.3.2 — package version, verified against `package.json`  
**Build Status**: `npm run type-check` (server + client)  
**Test Baseline**: `npm run coverage` — the full suite plus coverage floors, which is
what `.github/workflows/ci.yml` runs. Quoting a test count here is how this block went
stale; run the command instead.  
**Version**: v0.3.2  

→ See [SYSTEMS_OVERVIEW.md](SYSTEMS_OVERVIEW.md) and [02_ARCHITECTURE/ARCHITECTURE.md](02_ARCHITECTURE/ARCHITECTURE.md) for current architecture

---

## 🔧 Local Debug Tools

**Paste in browser console while in-game:**
```javascript
// Available in LAZY_LOAD_DEBUG_SCRIPT.js - Top-level docs
```

→ See [01_GUIDES/DEBUGGING.md](01_GUIDES/DEBUGGING.md) for console commands

