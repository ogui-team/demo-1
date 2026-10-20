# docs/archive/2026-05 — the pre-`docs/` documentation set

**What this is.** 98 markdown documents from the April–May 2026 era, before
the project settled on the `docs/` tree that now lives one directory up. They
were on the sprint branches under a top-level `d/` directory and had been lost
from `main`; they were recovered from `sprint/merge-all`, where the tree is
byte-identical across every branch that has it.

**Read them as HISTORY, not as current documentation.** Every file path, every
line number and every API name in this set is stale. The engine has been
re-layered twice since (the `1-kernel` / `2-systems` / `3-network` /
`4-runtime` split, and the `packages/shared-contracts` extraction), so a
document here that says `client/src/engine/network/NetworkManager.ts` is
pointing at a path that has not existed since May.

The current documentation is `docs/`, and it is organised
(`00_START_HERE`, `01_GUIDES`, `02_ARCHITECTURE`, `03_SYSTEMS`,
`04_MULTIPLAYER`, `05_PERFORMANCE`, `06_PHASES`, `07_REFERENCE`). Where the
two disagree, `docs/` is right.

## Why keep it at all

Two reasons, both concrete.

### 1. It is the origin of a false premise that is still live in the code

`server/src/core/GameSession.ts:358` still reads:

```ts
private tickRate = 60; // FIXED: Increased from 20 Hz to 60 Hz to match client frame rate (fixes rubberbanding
```

"to match client frame rate" is **false**: the client interpolates, and the
client's frame rate is not what the server needs to match. The server ticks
at 60 Hz and broadcasts a tick sync 60 times a second, and the client
interpolates between snapshots with a delay.

`network_completed/NETWORK_ARCHITECTURE_AUDIT.md` — dated **April 16, 2026**,
the same week the premise was introduced — contains BOTH the premise AND the
evidence against it:

- "**Snapshot Interpolation Delay** | 50 ms"
- "Client Frame Render | 60 Hz | Mesh update | **Interpolates between lerped positions**"
- "⚠️ Creates **unpredictable interpolation** as noted in NETWORK_STABILITY_PLAN.md"
- "Moving player doesn't interpolate own position (no self-snapshot)"

So the reasoning error was visible at the time it was made, in the same
document. The archive is where the disconfirming evidence lives, and the
production-readiness wave's next milestone has to change this tick rate — so
the evidence is worth having next to the code that carries the conclusion.

### 2. It records what was tried

`audits_completed/`, `features_complete/`, `network_completed/`,
`phase_0_and_1/`, `phase_2_kernel/`, `phase_3_lazy_load/` and
`completed_gates/` are the audits and implementation summaries of the work
that built the engine. Several of the systems they describe were rebuilt
since, and the documents say so — which is exactly the information you want
before touching one of them a second time.

## Layout

| Directory | What is in it |
|---|---|
| `audits_completed/` | movement, camera, position/velocity drift, cube spawning, dependency and ghost-geometry audits |
| `network_completed/` | the network architecture audit, the replication overhaul plan, jitter and reconciliation notes |
| `phase_0_and_1/`, `phase_2_kernel/`, `phase_3_lazy_load/` | the phase summaries, including the transactional-kernel directive and the webpack build audit |
| `features_complete/` | the input throttle, invisible entities, snap-back elimination and idle-bob work |
| `completed_gates/` | the gate reports and action lists |
| `historical/` | the earliest set, including the 51 KB project audit and roadmap |

The eleventh directory of the original set, `root-md/`, is **not** here: it
is the repository-root markdown archive, and it went to
[`archive/root-md/`](../../archive/root-md) at the repository root, which is
where `ENGINE_OVERVIEW.md:3` and `ENGINE_OVERVIEW.md:15` have always pointed.


## A note on the original directory name

The set was recovered from a top-level `d/` directory. It was moved here
rather than restored in place, because a one-letter directory at the
repository root reads as a shell-redirect accident — and there are about
seventy of those on the same branches, so the name was actively misleading.

