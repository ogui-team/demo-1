# Prompt for the next session

Copy everything below the line into a fresh session.

---

Continue the Lvl 4 performance pass on this engine. Read, in this order:

1. `AGENTS.md` — binding constitution. Layer order is law and is machine-enforced.
2. `docs/HARDWARE_TIER_LVL4.md` — the twelve sections of what was done, each with
   its evidence. §1–§6 read as background, §7–§12 as the recent work.
3. `docs/UNWIRED_PRIMITIVES.md` — four tested modules with no caller, and one
   that is half-wired. Read before adding a consumer, or adding a sixth.

**Current gate state (2026-10-04, re-verified this session):**
`validate:architecture` **PASS, exit 0, for the first time** · layer boundaries
0 violations · template literals clean · doctrine gate 0 errors / 24 warnings ·
`npx vitest run` **3271 passing, 1 failing** (down from 3150 passing, 1 failing —
the count rose because tests were added, and the remaining failure is a
30 s-timeout flake under load, not the one from last session).

> **The ratchet has since gone RED again, on purpose-adjacent work — do NOT
> "fix" it by re-baselining.** Within hours of the baseline being armed, a
> concurrent session added domain leakage:
> `client/src/4-runtime/runtime/AuthPlugin.ts:13` (a new file importing
> `../ui/AureliaAttributeAllocator`) and `AureliaAttributeAllocator.ts`
> 12 → 15. As of the last check the total is **1069 > 1066**, i.e. +3, all of it
> theirs — this session's own work moved `ToolbarSystem.ts` 2 → 1. So
> `validate:architecture` exits 1 and the now blocking CI step will fail.
> **That is the gate working.** It had been red for its entire life and could not
> distinguish this from its own 215 pre-existing violations; armed at the true
> count it flagged them within hours. The fix is to extract or consciously accept
> those 4 tokens — *not* to move the ceiling.
> `docs/AGENT_DOCTRINE.md` §2 has the table for telling those apart.

**Both of last session's unfinished blockers are now closed.** Details below.

---

## Closed this session

### 1. The domain-leakage ratchet — the gate was born red, and that was the finding

`validate:architecture` was blocked by `validate-domain-leakage.mjs`. The
handover assumed the debt was inherited. It was worse than that:

- Commit `022fdb1` (HEAD) was a 703-file squash that took `client/src` from 525
  to 705 `.ts` files and introduced **all 1069 domain tokens at once** — its
  parent commit has **zero**. The same commit added the validator and a baseline
  claiming **854**.
- So the guard shipped **215 tokens in the hole on its first-ever run** and
  reported 27 violations immediately. 854 was not a ratchet position; it was an
  incorrect constant, and it had prevented nothing.
- The previous session responded by raising it to 861 — which made the guard
  weaker without making it true, and did not even reach parity (the tree was at
  1070).

**Decision taken:** arm it at the true measured value rather than keep a
permanently red gate. Rationale: a gate that cries wolf 34 times per run is not
read, and an unread gate is worse than no gate because it looks like coverage.
Armed at **1066**, with the full provenance written into the `_comment` of
`scripts/domain-leakage-baseline.json` — which is where the next person looks
after the gate trips.

**Verified the armed gate can actually fail**, in both directions:
a new file carrying one token → `NEW LEAKAGE IN UNAPPROVED FILES`, exit 1; one
extra token added to an existing baselined file → `RATCHET VIOLATION … 48 -> 49`,
exit 1.

The lesson is written up in `docs/AGENT_DOCTRINE.md` §2 under *"A ratchet born
red protects nothing"*, including the table for telling an honest `--force-up`
from a dishonest one.

### 2. Extraction started — spawn/respawn anchors moved to shared-contracts

`packages/shared-contracts/src/world/aurelia-anchors.ts` (Phase 6) now owns
`AureliaAnchor`, `AURELIA_ANCHORS`, `AURELIA_RESPAWN_ANCHORS`. The client's
terrain module **re-exports** them, so no call site changed and the array identity
is shared rather than copied.

Why this one: the server cannot import `client/src/4-runtime`, and this table was
the positions players are placed at and returned to. It is the same failure the
zone table already had — the server hard-coded `tier = 1` for every pack zone
because it could not read the real levels. `ResolvedAureliaAnchor` and
`resolveAureliaAnchorPositions` stay client-side because `y` is sampled from the
heightfield at load time and is not authored data.

`test/shared/aureliaAnchorSingleSource.test.ts` pins the relocation. All five
assertions were **verified able to fail** by breaking each one. Two notes worth
keeping:

- The identity assertion is `toBe`, not `toEqual`. A copy passes `toEqual`; the
  failure output is the illustration — `expected [ …(12) ] to be [ …(12) ]`.
- The static probe originally grepped for the anchor **id** `'willowmere-gate'`
  and produced three false positives, because the compass and the mode registry
  legitimately compare against that id. It now greps for the **label**
  `'Willowmere Gate'`, which nothing outside the table needs to name. A probe
  with false positives gets deleted, and then it protects nothing.

Honest accounting: this extraction saved **4 net tokens** (1070 → 1066). The value
is architectural, not numeric — do not expect token-heavy wins here.

### 3. Four load-sensitive tests — diagnosed, not just retried

The suite's failures that "pass in isolation" were four separate tests, with two
*different* root causes, and the distinction decides the fix:

| Test | Cause | Fix |
|---|---|---|
| `BootstrapPhaseContracts` | `await import()` of the phase graph **inside** each test body, so the compile cost was charged to a 30 s assertion budget | static imports + `vi.hoisted` for the mock fns |
| `Engine.test` | same anti-pattern — **but `vi.resetModules()` makes it load-bearing** | warmed the transform at collection; per-test instances kept |
| `Tier0ValidationSuiteCoverage` | the work *is* the test (runs the whole Tier0 suite): 10,974 ms and 16,010 ms on two runs | scoped `120_000` |
| `UnwiredPrimitives` tripwires | full-tree TS-parser walk: 6,777 ms and 4,290 ms | scoped `120_000` each |

The rule: **when the cost is incidental, remove it; when the cost *is* the
assertion, fund it.** `Engine.test` nearly caught the wrong one — hoisting there
looks identical to the `BootstrapPhaseContracts` fix and would have silently
broken the per-test isolation those six tests depend on. The check that
distinguishes them is measurable: after the fix, test 1 dropped 3,087 ms → 76 ms
and all 6 still passed.

**Do not tighten those budgets.** Two isolated measurements of the same test
differed by 50%, so any number picked from one run is wrong by the day's load.
`UnwiredPrimitives` was additionally verified to still FAIL on a real consumer
after being given a 120 s budget — a gate with a timeout must be shown still to
bite.

---

## Still open

1. **`meleeCooldown`'s `!== 0` gate.** `DummyEnemySystem` reads
   `if (dummy.meleeCooldown !== 0) return;`. The field is `undefined`, so
   `undefined !== 0` is true and **the melee swing never applies from that gate**.
   That predates the performance work and is a gameplay question. Do not "fix" it
   by initialising the field — that silently enables the hit.
2. **The O(n²) separation fallback.** Allocation half done. The algorithmic half is
   deliberately untouched because the push is **summed** and float addition is not
   associative — a grid walk reorders the sum and breaks frame-exact determinism
   replay. If you attempt it, attach a determinism check; `npm run validate:replay`
   is the gate that will catch you.
3. ~~**The gold vocabulary is still duplicated.**~~ **DONE 2026-10-04.** Moved
   to `packages/shared-contracts/src/gameplay/frontier-gold.ts` as
   `GOLD_ITEM_ID` / `GOLD_ITEM_IDS` / `isGoldItemId`. `server/src/data/itemCatalog.ts`,
   `client/.../AureliaEconomyService.ts` and
   `client/2-systems/.../ToolbarSystem.ts` all import it, so the third copy of the
   `gold_coin` literal is gone too. Pinned by
   `test/shared/frontierGoldVocabulary.test.ts` — six cases, three verified able to
   fail. Net effect on the leakage ratchet: **−1 token**, because the
   `ToolbarSystem` note no longer names the 4-runtime service.
4. **Client-authoritative vendor purchase.** The client both prices and pays
   (`AureliaEconomyService.purchase`, reached from `AureliaVendorHUD.ts:368`); no
   server path exists. Already tracked as M1.1 — do not re-litigate.
5. **`test/spawning/DummyEnemyVisualSyncWalkCycle.test.ts` has one failing
   assertion** ("reports a zero delta rather than a missing one"). It is a
   concurrent session's in-flight file — it was mid-write at 19:38 during this
   session's suite run and produced a *parse error* at line 186 that has since
   gone away on its own. Left alone deliberately, per AGENTS.md §7.
6. **`test/client/runtime/BootstrapPhaseContracts.test.ts > Phase3 …` fails under
   full-suite load with a 30 s `testTimeout`** and passes 4/4 in isolation (~4 s).
   Different flake class from last session's frame guard: not a wall-clock
   assertion, just a global timeout that a loaded event loop can exceed. Needs a
   scoped timeout or less work in the test, not a retry.
7. **`bootstrapClientRuntime.ts:1481` has a pre-existing type error** — one
   stable error, 3/3 identical runs:
   `DummyEnemySystem is not assignable to { getArmPoseDebug(): … }`. Pre-existing
   in the dirty tree, in a file this session did not touch. It is why `tsc` is
   **not** clean, contrary to the previous handover's claim. Server type-check is
   clean and stable (0 errors, 3/3).

---

## Read this twice

A green `scorecard:v8-jit` says **nothing** about hidden classes. Verified
directly — one shape gives `status 49, optimised`, four shapes give
`status 49, optimised`, **no deoptimisation**. V8 does not deoptimise a
megamorphic property load; it emits a generic load and keeps running at full tier.
The three-shape `DummyEnemy` bug would have left the scorecard completely green.
Shape regressions are caught by `test/spawning/DummyEnemyShape.test.ts`, which is
static. Two tools, different failures, neither substitutes for the other.

**And the wall-clock corollary, learned this session:** never assert on elapsed
time when the property is *which path ran*. `HiddenTabFrameGuard` asserted
`elapsed < 200 ms`; it passed 5/5 in isolation and failed under load. Fake timers
make it structural, because *fake timers never fire unless advanced* — so
resolving with the clock unmoved proves the frame path won, not the 250 ms guard.
The replacement pins **strictly more**: the two-frame nesting contract and the
timer cleanup, neither of which any time bound could see. Recipe and full listing
in `docs/AGENT_DOCTRINE.md` §7.

---

## Rules this work established — do not undo them

- **Show every gate can fail.** Four times a gate passed for the wrong reason: a
  deopt counter fed by an out-of-order log marker, a heap measurement that only
  failed under load, two suites that passed vacuously, and a baseline constant
  that described no tree. Each was found by deliberately breaking it.
- **Measurements under vitest are relative, not absolute.** `performance.now()`
  allocates ~90 B/call there, so an absolute threshold must clear the
  environment's own cost — which puts it above the regression it should catch.
  Compare against a control doing the same clock calls.
- **`undefined` is the load-bearing default for `DummyEnemy` optional fields.** Two
  read sites use `!==`: `meleeCooldown` and `lastVisX`/`lastVisZ`. A
  "reasonable default" inverts both, silently changing combat.
- **When unifying an object's shape, write `undefined` and let the read site apply
  its own `??`.**
- **A new baseline must be a measurement of the tree that introduced the gate.**
  See `docs/AGENT_DOCTRINE.md` §2.
- **Never trust `import.meta.url` for a path under vitest** — it is not a `file:`
  URL and `fileURLToPath` throws. Use `process.cwd()`, and then *assert the scan
  found files*, or the probe passes vacuously.

---

## Highest-value next steps, in order

1. Fix item 7 (the one type error) so `tsc` is genuinely clean — it is the last
   thing standing between the tree and a trustworthy type gate.
2. Item 3, the duplicated gold vocabulary: extract to shared-contracts and add the
   missing cross-boundary test so it stays one.
3. Decide whether the Lvl 4 primitives are wanted at all — the tripwire test keeps
   that decision honest but will not make it.
4. Establish one coarse real-hardware performance baseline, which is the only
   thing that turns this work into a property a player can check.
5. WASM SIMD, if still wanted — no toolchain is installed.

---

**One thing not to repeat:** the browser harness runs headless Chromium on
SwiftShader, so its fps is the host CPU rasterising pixels and says nothing about
the engine. It now prints a banner saying so. For a real GPU number, open
`npm run dev:client` in a real browser window.