# Session handoff — 2026-10-04, evening shift

Second session of the day. `SESSION_HANDOFF_2026-10-04.md` (22:35) is a **different
agent's** handoff and covers the DummyEnemy walk-cycle work. This one covers the spawn /
collision / sector / delta thread. Neither supersedes the other.

**Everything below is `measure, then build`. Every fix here was sabotage-verified: the test
is shown failing with the fix removed and passing with it restored.**

---

## 1. Repo state at close

```
type-check   server ✅   client ✅        ← both clean
tests        3394–3398 passed · 1–2 failed · 5 skipped   (407–408 files)
gates        layer boundaries 0 violations · authority OK · doctrine 0 errors
             template literals clean · domain-leakage ratchet RED (see §5)
```

**The suite numbers move between runs and that is the headline, not noise.** Repeated full runs
on the same tree gave 0 failures, then 2, then 5 files. The cause is visible: most "failing
files" are **suite LOAD failures**, not test failures, and a *different* set each run — the
signature of files being written while vitest walks them. Only the following are real:

- `test/server/MultiplayerRoundTrip.test.ts` — boots a real server child which prints its
  config and then never binds `127.0.0.1:18973`. Needs a built `client/dist`. 91 s timeout.
  **Untracked file** — added today, never had a green run.
- `test/shared/frontierGoldVocabulary.test.ts` — *"still resolves to five ids"* fails with 6.
  Someone added a sixth gold id in the new untracked
  `packages/shared-contracts/src/gameplay/frontier-gold.ts` and the count assertion was not
  updated. **One-line fix, but it is their in-flight file — leave it.**
- `DummyEnemyVisualSyncWalkCycle` — **passes 7/7 in isolation**; a different pair fails on
  each full run. Concurrent rewrite, not a regression.

## 2. Committed already (in `75523ba`, bundled with someone's DummyEnemy tests)

- **Punkt 4 — spawn position loss.** The handoff's diagnosis was wrong. Nothing overwrote the
  spawn; the DOD **kernel position store was simply never written**. `ensurePlayerHandle`
  creates the kernel entity at `(0,0,0)` and only `syncKernelPlayerPosition` corrects it —
  which had **two** callers (drift-bomb spawn, frontier respawn) and **no launch path**.
  So the camera sat at Sunwell while the player's own capsule sat at the world origin, and
  since `MultiplayerRuntimeCoordinator` feeds kernel velocity offline, the capsule then
  *walked away from the origin*. Fixed at `ClientWorldRuntimeCoordinator.syncLocalPlayerToAuthoritativeSpawn`
  — the one choke point all 8+ launch paths funnel through, so it cannot drift again.
  Same gap closed on the editor→play path (`PlayerPossessionService`).
- **M3 — `[GameLaunch] Syncing 0 static colliders` at 698 built.** `syncFreeplayWorldObjects`
  read `getStaticLayout().boxes`, which (a) `hardResetRuntimeState` wipes via
  `clearStaticLayout`, and (b) never contained the 698 anyway — those arrive through
  `batchRegisterStaticColliders`, which appends to `staticBoxes`. Now reads the owned list.
- **Walkable floors.** New shared rule `packages/shared-contracts/src/world/map-floor.ts`
  (`ensureWalkableFloor`), called by **both** the client's and the server's `MapCollisionData`
  so the two sides cannot disagree about where the ground is. `drift_bomb_debug_map` and
  `rts_test_arena` — the two ids the launcher *defaults* to — were absent from the table
  entirely and are now authored with real footprints. No-op on all four pre-existing arenas
  (verified: every authored floor is exactly `2 × bounds`, top at `y = 0`).
- **Punkt 25 client-merge test.** `test/network/entityDeltaClientMerge.test.ts` drives the
  real server encoder into the real `ReplicationSystem` merge. The server tests only ever
  pinned what goes *on the wire*; nothing pinned that the client *merges* a partial record.
  Includes the **stationary idle-entity** case — the one a moving entity hides, because a
  moving mob gets `position` from `computeDelta` by itself. That is the case that catches
  the "idle mob blinks out at 60 Hz" bug.

## 3. STILL UNCOMMITTED — needs `git add`

| file | what |
|---|---|
| `client/src/1-kernel/core/world/precision/SectorCoordinate.selftest.ts` | **new**, 30 cases |
| `client/src/2-systems/render/world/RenderOriginShift.ts` | delegate to sector owner |
| `client/src/2-systems/render/world/terrain/TerrainChunkScheduler.ts` | delegate |
| `client/src/2-systems/render/world/terrain/TerrainResidencyPolicy.ts` | delegate (2 sites) |
| `test/client/WorldPrecisionSuites.test.ts` | register the new suite |
| `docs/UNWIRED_PRIMITIVES.md` | independent-verification section |
| `docs/SCALE_AUDIT_30_POINTS.md` | re-audit of 1/3/10/12/21 + point-21 correction |

⚠️ The last three of my source files are `MM` — **another session has staged work in the
same files.** Stage deliberately; do not `git add -A`.

## 4. Two bugs fixed in the closing hour

### 4a. A type copied three times

`DummyEnemySystem.getArmPoseDebug`'s **declared return type** was stale — six fields short —
while the method body already computed every one. The build reported "six fields missing"
against a class that was in fact correct at runtime. The shape existed as three inline
literals: the method, `RuntimeOverlayCoordinator`, and `registerDeveloperConsoleCommands`.
Two had been widened for the walk-cycle work; the method's had not. All three now import one
`ArmPoseDebugReport` / `ArmPoseDebugRow`.

Consolidating immediately surfaced a **second** disagreement the compiler had been masking
behind a generic "not assignable": `aggro` is `boolean | null`, not `number | null`. Nothing
ever produced a number there.

Also added `speedWindowSeconds` / `speedWindowDistance` to `DummyEnemy`, which
`DummyEnemyVisualSync` was reading but nobody had declared. Initialised to `0` in
`createDummyRecord` — `DummyEnemyShape > initialises every field the interface declares`
caught the omission and was right to.

### 4b. ⚠️ `DummyEnemySystem.ts` is committed in a MIXED ENCODING

`git cat-file` on HEAD shows **Windows-1252** bytes (`0x97` ×233, `0x95` ×77, `0x9D` ×77)
mixed with UTF-8 sequences. Any UTF-8-assuming read/write round-trip **destroys them**
unrecoverably. I did exactly that, twice, with PowerShell string surgery, and had to revert
twice — the second time via a byte-array line splice.

**If you edit that file: use the editor tool, never `Set-Content`/`WriteAllText`/redirection.**
Afterwards confirm `0x97` is still ~232 and `U+FFFD` is 0. The console renders both byte
sequences as ``, so a text-level diff will claim ~170 changed lines that are actually
identical — do not trust it, count the bytes.

## 5. Open, deliberately not done

- **Domain-leakage ratchet: 1 file, +3 tokens.** `AureliaAttributeAllocator.ts`. Its filename
  *is* the domain term and it is a UI component legitimately named after its domain. Trimming
  comments to satisfy a ratchet is not a fix. **Do not re-baseline** — that would launder
  whatever the other sessions have in flight and destroy the gate's signal.
- **The two-browser `FRONTIER_PACK_AOI` measurement** (Punkt 7) is still unrun. Blocked with
  a measured reason, not a guess: it needs a client build, and the walk-cycle rewrite was
  failing a different pair of tests on each attempt. Scripts are ready —
  `scripts/measure-pack-aoi.mjs`, `scripts/compare-pack-aoi.mjs`, `scripts/browser-harness.mjs`.
  **Punkt 7 audits clean by reading** (grid filter provably equals a linear sweep; per-player
  senders and membership sets genuinely separate; generation-aware baselines; flag gates with
  an early `return`, so no double-send). Only the measurement is missing.
- **`movementState: {}` on every delta record** — ~20 wasted bytes × N entities × 60 Hz on a
  byte-reduction path. Inert but self-defeating. The fix is in `MultiplayerClient.ts`, which is
  edited every few minutes; do not race.
- **`hasTerrainHeightSampler`** — genuinely zero callers (the *setter* has 11 and is wired at
  `ClientWorldRuntimeCoordinator.ts:895`; I initially misreported the setter as dead and was
  wrong).
- **`DummyEnemySystem` pre-existing encoding** — see §4b. Not mine to normalise mid-edit.

## 6. What the sweep and re-audit established

- **Punkte 1, 3, 10, 12, 21 re-verified at HEAD: all five hold.** No status was wrong. Their
  *line references* all had drifted, and point 21's framing was wrong — it is filed `FEHLT`,
  but four finished GPU primitives (incl. a WGSL compute shader) exist, deliberately unwired
  behind `docs/UNWIRED_PRIMITIVES.md` and an AST tripwire. **Cannot be used**: three need a
  WebGPU renderer that does not exist; the fourth's speedup has nowhere to land because
  `CullingSystem` runs at 10 Hz over non-allocating code.
- **Dead-export sweep (144 files).** One real defect: `SectorCoordinate`'s guarded API had
  **zero callers and zero tests** while three sites open-coded its arithmetic — and
  `TerrainResidencyPolicy.ts` carries a comment describing the blackout bug that duplication
  caused. Now tested and delegated. Everything else was public API, debug menus, or demos.
- **`TerrainChunkStore.keyToSector` duplicates `packSector` DELIBERATELY** — its comment says
  an imported implementation would make the cross-check test vacuous. Not a defect; do not
  "fix" it.

## 7. Method that carried the session

Every claim was checked against code rather than trusted — and the checks were worth it: the
handoff I started from was wrong about **five** things (the spawn diagnosis, a line reference,
"12 files / 55 red tests", `computeDelta` being a one-liner, `attemptSmithRoll` being the
cause). The re-audited *statuses* were all correct; only the *references* had rotted.

Two of my own errors this session, both from trusting one tool:
1. Reported `setTerrainHeightSampler` as dead from a grep that silently under-covered. The
   fix was to cross-check with a second method — which I had done for the `SectorCoordinate`
   sweep, where it held, and skipped here, where it did not.
2. The encoding damage above.

`grep`-based "zero callers" is a hypothesis. Count the bytes.