# 🎯 CURRENT PROJECT OVERVIEW — v0.3.2

**Last Updated**: September 13, 2026 (documentation reconciliation)  
**Purpose**: status **snapshot** from that date — not a live feed  
**Status**: ✅ v0.3.2 SHIPPED — SystemContract architecture live

> **Read the commands, not the ticks.** Every row in the table below can drift, and
> some already have: the suite is far larger than the "88/88 kernel" figure quoted
> there, and "zero errors" is a claim about a command rather than a property of the
> tree. The three that answer the question this page exists for:
>
> ```
> npm run type-check            # server + client
> npm run validate:architecture # layer boundaries, leakage ratchet, doctrine
> npm run coverage              # the full suite + coverage floors (what CI runs)
> ```
>
> Rows below are kept as the 2026-09-13 record. When a row is re-verified, date it
> here; do not leave an undated tick standing.

| Item | Status | Details |
|------|--------|---------|
| **Version** | v0.3.2 | SystemContract architecture live |
| **Kernel Tests** | ✅ 88/88 GREEN | Multi-instance + teardown isolation included |
| **Camera** | ✅ FUNCTIONAL | Editor ↔ game authority switching via EngineController/ModeManager |
| **Global Pollution** | ⚠️ LIMITED | `__Engine` proxy exists for debug/lifecycle (set in bootstrap, read via EngineGlobals); not a system-access global. Systems must use SystemContext / IEngineLogger. No `__bootstrapState` sniffing. |
| **Build Status** | ✅ Zero errors | Layer boundaries enforced (`npm run validate:architecture`) |
| **Deployment Risk** | 🟢 LOW | Deterministic bootstrap, idempotent phases, teardown guarantees |

---

## 🏗️ v0.3.1 ARCHITECTURE HIGHLIGHTS

### SystemContract (replaces SystemHealthCorridor)
- `client/src/1-kernel/core/SystemContract.ts` is the canonical implementation; the old file is a `@deprecated` re-export shim
- `EngineBootstrapCore.createSystemContext()` — single source of truth for SystemContext assembly (all boot paths delegate)
- `SystemContractStore` — registry-owned (one per SystemRegistry instance), ordered iteration, proxy-transparent identity via `CORRIDOR_UNWRAP_KEY`
- Dual-track binding: legacy symbol stamp (fallback) + store (primary)
- `IEngineLogger` — injectable, silent by default; no `console.groupCollapsed` spam

### Global Pollution Eliminated
- No global `Engine` for system access (only a lifecycle-managed time/random/timer determinism proxy)
- No `__bootstrapState` sniffing in kernel/corridor (`markBootstrapComplete()` flag instead)
- Multi-instance safe: two engine instances cannot see each other's contexts

### Camera Authority (Fixed)
- EngineController owns runtime mode + camera authority; `ModeManager.setMode()` throws (use `EngineController.setRuntimeMode()`)
- `syncFromController('play')` → `'game'` authority; `syncFromController('editor')` → `'editor'` authority + camera restore
- Structural capability checks (no cross-copy `instanceof` breakage)

---

## 📋 HOW TO USE THIS PROJECT NOW

### Commands
```bash
npm test                     # full hardening suite + vitest
npx vitest run test/kernel --config test/vitest.config.ts   # 88/88 baseline
npm run type-check           # server + client
npm run validate:architecture
npm run debug:driftbomb      # DriftBomb debug session
```

### Key Entry Points
- `client/src/index.ts` — bootstrap entrypoint
- `client/src/4-runtime/runtime/bootstrapClientRuntime.ts` — phase orchestrator
- `client/src/4-runtime/runtime/foundation/EngineBootstrapCore.ts` — createSystemContext SSOT
- `client/src/1-kernel/core/public-api.ts` — sanctioned kernel import surface

---

## 📚 WHERE TO GO NEXT

- [../SYSTEMS_OVERVIEW.md](../SYSTEMS_OVERVIEW.md) — Systems and architecture reference
- [../02_ARCHITECTURE/ARCHITECTURE.md](../02_ARCHITECTURE/ARCHITECTURE.md) — Composition layers
- [../CAMERA_MOVEMENT_DEBUGGING.md](../CAMERA_MOVEMENT_DEBUGGING.md) — Camera authority model
- [../DRIFTBOMB_MODE_DEBUGGING.md](../DRIFTBOMB_MODE_DEBUGGING.md) — DriftBomb debugging
- [../INDEX.md](../INDEX.md) — Master navigation
