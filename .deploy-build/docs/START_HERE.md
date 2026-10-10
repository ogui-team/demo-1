# 📚 Documentation Guide

**Updated: September 13, 2026 — reconciled to v0.3.1**

The documentation is organized by purpose. Use the master index for navigation.

---

## 🚀 Getting Started (Pick One)

### Option A: Understand the current architecture (v0.3.1)
→ Open **[SYSTEMS_OVERVIEW.md](SYSTEMS_OVERVIEW.md)**

Covers: layered structure (0-foundation → 4-runtime), SystemContract architecture, gameplay systems, camera authority.

### Option B: Start Coding Right Now
→ Open **[01_GUIDES/QUICK_CHECKLIST.md](01_GUIDES/QUICK_CHECKLIST.md)** or **[01_GUIDES/DEVELOPER_GUIDE.md](01_GUIDES/DEVELOPER_GUIDE.md)**

### Option C: Navigate Everything
→ Open **[INDEX.md](INDEX.md)** (this folder)

Master navigation with links to all guides, architecture docs, system references, and roadmaps.

---

## 📂 Folder Quick Guide

| Folder | Purpose | Read When |
|--------|---------|-----------|
| (root) | Systems overview, debugging guides (camera, DriftBomb) | You need current system facts |
| **00_START_HERE** | Onboarding & status | You're new or need context |
| **01_GUIDES** | Practical tutorials | You want to DO something |
| **02_ARCHITECTURE** | System design | You need to understand WHY |
| **03_SYSTEMS** | Individual features | You need deep details |
| **04_MULTIPLAYER** | Networking | You're fixing multiplayer |
| **05_PERFORMANCE** | Optimization | You're optimizing |
| **06_PHASES** | Roadmap (historical plans) | You're planning next work |
| **07_REFERENCE** | Changelogs, audits | You need history |
| **editor/** | Editor workstreams | You work on editor tooling |
| **_ARCHIVE** | Historical docs | You need old reference |

---

## ✅ Current Project State (v0.3.1)

- **SystemContract architecture live** (SystemHealthCorridor replaced; `EngineBootstrapCore.createSystemContext()` is the context SSOT)
- **Kernel test baseline: 88/88 green** (multi-instance + teardown isolation)
- **Camera authority functional** (editor ↔ game switching via EngineController/ModeManager)
- **Global pollution eliminated** (no system-access globals, silent `IEngineLogger`)
- **Layered code layout:** `client/src/{0-foundation,1-kernel,2-systems,3-network,4-runtime}` with `@engine/*` aliases

---

## 🎯 Read These First

1. **[INDEX.md](INDEX.md)** ← Master navigation
2. **[SYSTEMS_OVERVIEW.md](SYSTEMS_OVERVIEW.md)** ← Current systems reference
3. **[02_ARCHITECTURE/ARCHITECTURE.md](02_ARCHITECTURE/ARCHITECTURE.md)** ← v0.3.1 architecture
4. **[REFACTORING_DIRECTIVE.md](REFACTORING_DIRECTIVE.md)** ← Binding house style

---

## 🔍 Conventions

- Architecture documents declare **v0.3.1** status headers
- Historical documents carry a **path migration note** (old `client/src/engine/...` paths map to the layered tree)
- `SystemHealthCorridor` references → `SystemContract` (`client/src/1-kernel/core/SystemContract.ts`)
- The deprecated shim `client/src/1-kernel/core/SystemHealthCorridor.ts` still re-exports SystemContract for compilation compatibility — new imports target `SystemContract` or `public-api`
