# Server Test Gap Audit (Phase A)

**Date:** 2026-11-12  
**Work order:** WO-4 (Phase A, read-only discovery)  
**Question:** Do tests exist for handoff-claimed server modules `ServerNetcodeRelay` and `SQLiteAccountDatabase` (possibly under different names/paths)?

## Evidence (searches performed)

Commands/searches executed (read-only):

- `Get-ChildItem test/server -Recurse -Filter "*NetcodeRelay*"` → **no matches**
- `Get-ChildItem test -Recurse -Filter "*Netcode*"` → **`test\kernel\netcode`** (directory only; no `*NetcodeRelay*` test file found)
- `Get-ChildItem test -Recurse -Filter "*SQLiteAccount*"` → **no matches**
- `Get-ChildItem test -Recurse -Filter "*AccountDatabase*"` → **no matches**
- `Get-ChildItem test -Recurse -Filter "*SQLite*"` → **no matches**
- Enumerated `test/server/**/*.test.ts` (sample of 40+ files listed) → no `ServerNetcodeRelay.test.ts`, no `SQLiteAccountDatabase.test.ts`, no obvious renamed equivalents observed by filename.

## Findings

1. **`ServerNetcodeRelay` test (handoff claim):** no matching or obviously renamed test file found in `test/`. Handoff path `test/server/net/ServerNetcodeRelay.test.ts` appears **missing**.
2. **`SQLiteAccountDatabase` test (handoff claim):** no matching or obviously renamed test file found in `test/`. Handoff path `test/server/db/SQLiteAccountDatabase.test.ts` appears **missing**.
3. **Related coverage exists elsewhere:** `test/server/integration/ServerEndToEndLoop.test.ts` is present (handoff also claimed it), but this does not demonstrate dedicated unit/contract coverage for the two named modules.
4. **Kernel netcode area:** `test/kernel/netcode/` exists as a directory; contents were not exhaustively audited here beyond filename discovery for the claimed names.

## Interpretation

- Phase A result: **gaps likely real** (no discovered equivalents by name). Confirmation requires either (a) content-level audit of server/integration/kernel-netcode tests for coverage of these specific modules, or (b) owner knowledge of renamed tests.
- Implementation of missing tests is **Phase B (conditional/owned)**: several `server/src/**` files are currently in-flight/modified; creating or updating tests should only proceed when relevant source/test paths are clean and ownership is clear.

## Recommended next actions

- **Owners (server/network/persistence):** confirm intended test locations/names; if absent, schedule new focused tests for `server/src/net/ServerNetcodeRelay.ts` and `server/src/db/SQLiteAccountDatabase.ts`.
- **If/when clean:** add deterministic unit tests covering packet/protocol behavior and persistence/migration contracts respectively, plus targeted `vitest` evidence.
- **Read-only follow-up:** scan `test/kernel/netcode/*` and `test/server/integration/ServerEndToEndLoop.test.ts` for indirect coverage of relay/database behaviors and record results in an addendum doc.