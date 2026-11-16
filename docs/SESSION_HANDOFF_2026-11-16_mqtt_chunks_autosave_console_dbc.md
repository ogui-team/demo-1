# Session Handoff — 2026-11-16 — MQTT chunk publisher, autosave wiring, console burn-down waves 1+2, DBC design

Four sprints, four commits. All green at commit time; the type-check,
`validate:authority` and the touched suites were re-run after the last
change. Working tree left with only foreign in-flight files.

## What landed

| Commit | Sprint | Files |
|---|---|---|
| `83b3d1f0` | **A — MQTT chunk publisher (server half)** | `server/src/mqtt/MqttChunkPublisher.ts` (NEW), `MqttGameGateway.ts` (gate + world ACLs + publisher), `test/server/MqttChunkPublisher.test.ts` (NEW) |
| `bb6b9392` | **B — AutosaveQueue wired into LevelPersistenceService** | `LevelPersistenceService.ts`, `AutosaveQueue.ts`, new 8-case suite, queue suite updated |
| `1b735d64` | **C — console burn-down waves 1+2** | 42 files: all of 0-foundation (5) + all of 1-kernel (33) + allowlist + 3 test seams |
| `f66a5362` | **D — DBC binary format design decision** | `docs/02_ARCHITECTURE/DBC_BINARY_FORMAT_DESIGN.md` |

Evidence per sprint is in the commit messages (test counts, mutation checks,
A/B tests). Highlights:

- **A:** `MQTT_CHUNK_TOPICS=1` (strict `'0'`/`'1'`, else throw) enables the
  publisher. Players get read-only pattern ACLs
  (`world/+/chunk/+/{channel}` ×3 channels, subscribe/receive/unsubscribe —
  never a publish grant on the world tree). Publisher drops instead of
  queueing: a snapshot that cannot go out now is stale on retry.
- **B:** `scheduleAutosave()` / `loadAutosave()` / `flushAutosave()` /
  `dispose()` on `LevelPersistenceService`, key form `level:<slot>` (one
  owner). `AutosaveQueue.load()` now counts `absentReads`/`staleDiscards` in
  `stats` — the docblock claimed that and it wasn't true (field-that-lies).
- **C:** allowlist 271 → 234 grandfathered, `--strict` OK.

## The remaining console burn-down (next waves)

232 files left: 2-systems (80), 3-network (23), 4-runtime (119), misc (10).
Run the same loop: per file a `git status --porcelain` clean check (a dirty
file must NOT be migrated — the commit would carry foreign work), migrate,
`--update` the allowlist, `--strict`, type-check, touched suites.

Traps waves 1+2 already paid for — do not rediscover them:

1. **The sink emits `%c` styling args** (`['%c[System]%c msg', color, inherit]`).
   A test asserting `toHaveBeenCalledWith('[System] msg')` fails by shape.
   Assert on `getRecentLogs()` instead — it is the logger's own formatted
   view (`[ts] LEVEL [system] message (xN)`).
2. **Dedup window races raw console spies** across suites (1 s, process-wide
   singleton). Ring-buffer asserts survive it; count-based ones use
   `getRecentLogCount()` before/after.
3. **`.debug()` sits under the default `warn` gate.** Every env-gated debug
   stream needs its flag to raise the level — see
   `DiagnosticLogFlags.ts` INPUT_TRACE_LOG → `setLevel('debug')` (added this
   session). `DOD_STATUS_LOG` still reads a raw console call somewhere in
   2-systems/gameplay — same seam needed when its file migrates.
4. **`vi.resetModules()` builds a fresh logger singleton.** A test that
   resets modules must re-resolve `getEngineLogger()` from the FRESH graph
   (after `loadRouter()`), not from the file-level import.
5. **`console.table` has no logger equivalent** — mapped to
   `.debug(category, label, data)` (SystemRegistry, BinaryTraceExporter).
6. **Docblock examples count** (the validator regexes comments) — rewrite
   them without `console.`.

A/B fact: `KeybindingStore` test "lists the actions holding a key" fails
identically on HEAD (`fly_up`/`KeyE` in `findConflicts`) — pre-existing
foreign red, not from the burn-down. Do not "fix" it blind; it reads the
live cache and the expected list contradicts an action's default binding.

## Follow-up candidates (deliberately not done)

- **B's producer callers** live in the dirty session files
  (`bootstrapClientRuntime.ts`, `server/src/index.ts`): whoever owns them
  should call `flushAutosave()` at match end / teardown and
  `scheduleAutosave()` on the autosave cadence. The service side is ready
  and throws loudly when a queue is wired but those calls never happen.
- **A's publisher callers**: `GameSession` should obtain the publisher via
  `MqttGameGateway.getChunkPublisher()` and emit `snapshot`/`events` per
  chunk. The client half (`ChunkTopicSubscriber`) already consumes the
  contract shape.
- **D, Phase 1** of the DBC doc: compile `plus_tiers` + `abilities` as the
  two named duplication cases, TS tables stay green behind the shadow read.

## Clean-check habit for this tree

177+ dirty entries from other agents. Stage only files you edited; run the
per-file diff sanity before committing a mechanical wave
(every `+/-` line must match the migration patterns) — one of the 1-kernel
files picked up foreign combat edits mid-session and would have been
committed otherwise.
