# Wave 1 — Team B handover

**Team B shipped the server half of the wave: the capacity config, the
idle-unload policy, the instrumentation, the load harness, the lag simulator,
the deploy recipe, and the netcode backlog.**

Read `docs/WAVE_1_MERGE_PASS.md` for the per-merge gate receipts and the
REQUEST ledger. This note is the shape of what changed and what the next
session has to know.

---

## 1. What each worker landed

| Worker | Landed | The defect it closed |
|---|---|---|
| **B1** — capacity config | `CapacityConfig.ts`: every capacity knob resolved ONCE from the environment at startup, logged at boot, served on `/status`; the `simulation` handshake block that carries the tick rate, the pack-actor cap, the relevance radius and the schema version to the client; a guard that proves no module reads a knob a second module already reads. | The caps were scattered, and the client read a 60 Hz tick rate as an ASSUMPTION while the server broadcast `TICK_SYNC` 60 times a second to tell it what it already believed. |
| **B2** — idle-unload | `sessionLifecycle.ts`: a persistent frontier that has been empty for six hours is unloaded, where sessions are STOPPED — **not** in the lobby pruner, which answers "is this room empty" and would turn a two-line rule into a lifecycle policy. A bad env value warns and falls back; an empty string is an ABSENT value; `0` means "disable the policy". | `PERSISTENT_WORLD_IDLE_UNLOAD_MS` was documented as "NOT WIRED — an empty frontier's session ticks until the process recycles it". |
| **B3** — instrumentation | The 10+ existing `getDiagnostics()` collectors published as Prometheus text on `/metrics` (0.0.4), PLUS tick duration (p50/p95/max), mob and player counts, snapshot bytes, RSS/heap, event-loop lag, a tick watchdog, a structured one-JSON-line-per-event log with `sessionId`/`playerId`/`tick` correlation, and a **bandwidth controller that ACTS** on the byte numbers. | The 60 Hz audit log was ungated — **that is the 16 GB disk incident** — and ten collectors had no route to the outside at all. |
| **B4** — load harness | `scripts/load-harness/**` + a real `scripts/stress-test.mjs` that satisfies the three command names `client/package.json` already advertised (it used to print a fabricated "95 % pass rate"). Nine suites, and the raw measurement reports. | The stress commands did not exist; nobody could measure the box. |
| **B5** — lag simulator | `LatencySimulator` repaired to the interface the client actually uses (a raw `WebSocket`, not `INetworkTransport`), so prediction and interpolation are exercised under lag for the first time; the client reads the tick rate from the handshake instead of assuming 60; a reconciliation test that injects a REAL divergence. | The simulator implemented the wrong interface, so the premise for 60 Hz was never tested — and 20 Hz is 2–3× cheaper on a €2 box. |
| **B6** — deploy | `deploy/game-server.service` rewritten (a non-root user, `RestartSec=5`, `MemoryMax=`, `GAME_DATA_DIR` **outside the release dir**, `ProtectSystem=strict` + `ReadWritePaths=`), `deploy.sh` that verifies the served bundle hash equals the built one, `backup.sh`, a `Caddyfile`, a journald config, `minify: true` in the production build, and 38 tests. | The unit ran as **root** with no `RestartSec` — 5 restarts in ~500 ms and `StartLimitBurst=5` left the server permanently dead; and a deploy that rsyncs over the release directory DELETES THE SAVES. |
| **B8** — netcode backlog | Input redundancy (a lost packet no longer loses the jump's rising edge), the AOI grid actually WIRED into the query path, inbound and outbound bandwidth caps, and a snapshot-hash validator so the server's `positionHash` is finally checked — with the dead `DeterminismValidator`, `NetworkSnapshotReconciler`, `SnapshotVisibilityDebugger` and `VisualDriftCompensation` **deleted**. | The AOI grid was rebuilt every tick and **never queried** — the full O(players × entities) scan still ran while the grid was thrown away. |

---

## 2. The numbers, and what they are worth

B4's harness, on an Intel i7-6700K / 8 logical cores / 31.9 GiB / Windows
10.0.19045 / Node v24.14.1, map `aurelia_frontier`, persistent, 30 s window,
server = BUILT dist on port 8099, two runs per scale, medians:

| clients | srv CPU p50 % of one core | srv RSS p50 MiB | tick p50 ms | ticks/s | egress agg KiB/s | per client KiB/s |
|---|---|---|---|---|---|---|
| 1 | 12.5 | 86.4 | 43 | 20.5 | 38.6 | 38.6 |
| 4 | 16.9 | 106.3 | 34 | 20.0 | 166.1 | 41.6 |
| 8 | 44.3 | 151.4 | 26 | 31.8 | 582.5 | 72.8 |
| 16 | 57.4 | 216.6 | 50 | 15.9 | 872.6 | 54.6 |

**READ THE CAVEAT BEFORE THE NUMBERS.** The host read 100 % BUSY for the whole
of every run — the rest of the wave was on it. The one-client baseline is the
proof: the server could not hold its 60 Hz tick rate with ONE client
connected (20 ticks/s). So the tick rate and the CPU figures are properties of
**this host**, not of the load, and the CPU is a LOWER bound (the server
ticked 2–4× less often than nominal, so it did less work per second than it
would at 60 Hz). The RSS and bandwidth curves are NOT affected by that:

- **~8.2 MiB of resident set per extra client** at the 16-player end
  (216.6 − 86.4 = 130 MiB over 15 clients). Extrapolated LINEARLY,
  `MAX_PLAYERS_PER_SESSION = 256` would need **~2.1 GiB of RSS** against the
  production start script's `--max-old-space-size=512`.
- **The 5,000-NPC request is NOT reachable.** The pool ceiling is
  `MAX_FRONTIER_PACK_ACTORS = 512` and the frontier carried 340 actors. The
  harness reports requested 5000 / observed 340 / ceiling 512 / **reached NO**,
  and does not claim 5000.

Those numbers are in `RoomCapacity.ts`'s docblock, with the host caveat
attached to them.

---

## 3. The two conflicts the merge pass found, and how they were settled

### 3.1 Two modules resolved the same environment knob

**B1's own guard caught it**, which is the guard doing its job:

```
test/server/CapacityConfigOneOwner.test.ts:372
× reads every new capacity variable in exactly one server file
  expected [ 'server/src/session/sessionLifecycle.ts' ] to equal [ 'server/src/system/CapacityConfig.ts' ]
```

`PERSISTENT_WORLD_IDLE_UNLOAD_MS` was read by B1's `CapacityConfig.ts` (which
**throws** on a bad value and rejects `0`, because its `readInteger` has a
minimum of 1) AND by B2's `sessionLifecycle.ts` (which **warns and falls
back**, treats an empty string as absent, and treats `0` as the documented
"disable the policy"). The two policies are not merely different — they are
incompatible on a value B2 documents as supported.

The two workers actually agreed on the owner of the DEFAULT — B2's module
docblock says "so the constant in `RoomCapacity` stays the ONE place the
default is written down" — and disagreed only on who reads the environment.

**Settled by B1, on B1's branch:** the idle-unload timeout is a lifecycle
POLICY knob and stays with B2; `CapacityConfig` keeps the four capacity
ceilings; `RoomCapacity`'s constant is the literal default again; and B1's
guard became an explicit **owner map** rather than a list with a variable
dropped from it — a guard with a hole in it protects nothing.

### 3.2 The client was posting telemetry into a 404

A8's client side is complete and green: the consent gate works, the outbound
policy redacts identifier-shaped keys, and the gateway POSTs a batch to
`/api/diagnostics/analytics` every 30 s. **The server had no such route**, so
every flush was a 404 and the gateway's "sent" counter stayed at zero forever.

The lead landed it (`b321999e`): `server/src/session/AnalyticsIngest.ts` plus
the route in `server/src/index.ts`, with the body size, the retained-batch
count and the events-per-batch all bounded, every rejection counted and
observable, and the counters published on `/status`. It is telemetry, not
authoritative state: bounded in memory, never written to disk, never read back
as a fact about the world.

---

## 4. What is still open on the server

- **The capacity values are DEFAULTS, not measurements.** `CapacityConfig`
  resolves them from the environment; the numbers in `RoomCapacity`'s
  docblock are what ONE host measured under a saturated load. B4's harness is
  the instrument that has to be re-run on the actual box.
- **`/health` does not exist**, so `deploy.sh` polls `/status`. That was
  deliberate — see the box checklist in `deploy/README.md` §4.
- **The box-only checklist is not a formality.** `ProtectSystem=strict`'s
  write paths, `MemoryMax` tuning, the `gameserver` account's ownership,
  `NODE_ENV=production` making the auth cookie HTTPS-only, and `caddy
  validate` can only be verified ON THE BOX. They are listed in
  `deploy/README.md` §4 and they are Milestone M4's first job.
- **`start:prod` was broken and is fixed** — see the merge ledger. The flag
  set was verified flag-by-flag on node v24.14.1, not taken on trust.

---

## 5. The rules the server half added

- **One cap, one owner, transported.** A cap that both sides read from their
  own environment is TWO caps, and two caps will disagree. The `simulation`
  block exists so the client LEARNS the cap instead of assuming it.
- **A knob that is read in two places is a knob that will disagree.** The
  owner map is explicit about which module owns which knob, and the guard
  enforces it.
- **A public, unauthenticated POST that appends to a growing buffer is a slow
  leak driven by anyone who can reach the port.** Same shape as the unbounded
  crash-dump append. Bound it, count the rejections, and make the counters
  visible.
