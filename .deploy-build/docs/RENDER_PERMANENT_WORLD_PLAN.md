# Permanent Frontier on Render — feasibility and plan

**Asked:** can this engine run as a permanent world on Render, and what has to be true first?
**Answer:** yes. The code is closer than the blueprint is. The blocker is configuration, not
architecture — and one piece of the existing write-up would actively make the persistence wrong.

Everything about Render below was checked against Render's current docs, not recalled. Every code
claim names a file and line you can open.

---

## 1. The short answer

| Question | Answer |
|---|---|
| Can Render host this? | **Yes.** WebSockets, one service serving both HTTP and WS, and `PORT` are all already handled. |
| Can it host it *as a permanent world*? | **Yes, on a paid plan with a disk.** Not on the current blueprint. |
| Is the blocker code? | **No.** `render.yaml` is the blocker, and it is ~6 lines. |
| How much can one instance hold? | Tens of concurrent players in one world, not thousands. See §7. |

`render.yaml` already does the hard parts right: `PORT` is read
(`server/src/index.ts:63`), the client is served from the same origin as the WebSocket, and there
is no Prisma step faking a database that nothing reads. Somebody thought about this.

## 2. Why `plan: free` cannot be a permanent world

The current blueprint has `plan: free` and no `disk:`. Render's own docs:

> **Local files lost on redeploy** — Like all Render services, Free web services have an
> ephemeral filesystem… changes… are lost every time the service redeploys, restarts, **or spins
> down**.
>
> Paid services can preserve local filesystem changes by attaching a persistent disk, but **Free
> web services cannot**.

So today, on Render, **every player's inventory, account, session and character is deleted on
every deploy and every idle spin-down.** The durability work is real and correct — and
`GAME_DATA_DIR` is already the override `DataPaths` reads (`server/src/system/DataPaths.ts:86`) —
but it is writing to a filesystem Render throws away.

The spin-down detail is the one that hurts a persistent world specifically:

> Render spins down a Free web service that goes 15 minutes without receiving any inbound
> traffic. This includes both HTTP requests and WebSocket messages from existing connections.

An **actively played** frontier does not spin down — WebSocket traffic now counts. It spins down
when it is **empty**. Which is precisely the moment a permanent world must not evaporate: your
players leave, come back an hour later, and the world is new.

**This is the whole answer to "is that possible":** not a code problem, a plan-tier problem.

## 3. What a disk costs you

From Render's disk docs, and worth knowing before you commit:

- **Single instance only.** No autoscaling, no `numInstances > 1`, ever.
- **No zero-downtime deploys.** Old instance stops, new one starts; a few seconds of downtime per
  deploy.
- **Not available during `buildCommand`** — that runs on separate compute.
- **Only changes under `mountPath` survive.** Everything else is ephemeral.
- **Daily snapshots**, retained ≥7 days. A floor, not a backup strategy.
- **Free services cannot have a disk at all.**

For *one world in one process* — which is what this is — every one of those is acceptable, and
the single-instance constraint is arguably correct: world state is in-process, so two instances
would be two different worlds.

## 4. Phase 1 — make the blueprint honest (no code, ~an hour)

This is the entire gap between "a playtest on Render" and "a world that survives a deploy".

```yaml
services:
  - type: web
    name: demo
    env: node
    plan: starter          # was `free` — free services cannot hold a disk
    rootDir: .
    buildCommand: npm ci && npm run build:server:prod && npm run build:client:prod
    startCommand: npm --prefix server run start
    autoDeploy: true
    healthCheckPath: /status        # NEW — see below
    disk:                          # NEW
      name: frontier-data
      mountPath: /var/data
      sizeGB: 1                    # start small; you can grow, never shrink
    envVars:
      - key: GAME_DATA_DIR         # NEW — routes every store to the mount
        value: /var/data
      # …everything below unchanged
```

Four notes, each of which is a bug otherwise:

**`GAME_DATA_DIR: /var/data`** is the whole integration. `resolveServerDataDir()` reads that
override before anything else, and `assertOutsideBuildOutput` still runs afterwards — so the
`dist/`-eating guard that deleted every inventory on every deploy **stays on** with a disk
mounted. Nothing else in the codebase changes.

**`healthCheckPath: /status`.** Without it Render probes `/`, which returns
`client/dist/index.html` — a 200 that proves webpack emitted a file and nothing about whether the
WebSocket upgrade works, the session store hydrated, or the data directory is writable. `/status`
(`server/src/index.ts:1146`) is unauthenticated and reports live client and session counts plus
transport limits. A health check should fail when the thing you care about is broken.

**`plan: starter`, not `free`.** Not optional — free services cannot attach a disk.

**The hardcoded `SERVER_HTTP_URL`.** The blueprint pins `https://demo-lzj1.onrender.com`, and
`buildAllowedOrigins` (`server/src/index.ts:159`) reads both that *and* Render's own
`RENDER_EXTERNAL_URL`. So the pinned copy is a **second source of truth for a fact Render already
tells you**, and it becomes wrong the moment the service is renamed. Worse, `SERVER_WS_URL` is
baked into the client bundle at build time by `webpack.EnvironmentPlugin`, so a rename breaks
clients until the *next build*, not the next restart. Recommend: keep one, drop the other, and
have the client prefer `window.location` — it already does in production.

## 5. Phase 2 — persist the world itself

This is the remaining engineering, and it is not large. The doc's `§5` table is right about the
data being small; it is wrong about the mechanism in a way that would cost you a bug.

> **Status: shipped 2026-10-04.** `FrontierPackRuntime.exportMobState()` / `importMobState()`,
> `server/src/world/FrontierWorldPersistence.ts`, a 15-second snapshot of every persistent
> session, and a `SIGTERM` handler. Verified across **two separate processes** through the
> compiled layout: 6 mobs saved, a wounded mob still at 3.5 HP at x=41.25 after the restart, all
> 256 slot generations intact. 23 tests in
> `test/server/FrontierWorldPersistence.test.ts` and `test/server/FrontierShutdown.test.ts`.
>
> The `SIGTERM` handler is the one thing **not** verified end-to-end, and the reason is worth
> knowing: Windows has no catchable `SIGTERM` — `child.kill('SIGTERM')` maps to
> `TerminateProcess`, so a spawn-and-signal test dies with `signal: SIGTERM` and no listener ever
> runs. That test was written, failed, and was reporting a property of the platform. The handler
> body is covered by emitting the signal directly instead; real delivery needs Linux or Render.

### Do not dump the SoA arrays

`docs/PERSISTENT_WORLDS_AND_SCALE.md` says "the shape is already right because the SoA arrays
were built to be dumped." The arrays exist — `soaHealth`, `soaPosX/Y/Z`, `soaYaw`, `soaState` in
`server/src/actor/FrontierPackRuntime.ts:265-270` — but the file says what they are:

> The per-mob Map above stays **the authority**; these arrays exist so a snapshot is a straight
> read over contiguous memory.

They are a **derived view**, rewritten every tick by `syncSoaFromMobs`. Dumping them persists a
cache and leaves the Map empty, so the world reloads as whatever the next sync decides. **Persist
the Map** — the authority — and let the existing sync rebuild the arrays on load, which is the
path the runtime already uses every tick.

### `slotGeneration` must be persisted with them

This is the trap. `slotGeneration` (`:249`) is the thing that stops a recycled slot from applying
a stale client snapshot to a new mob:

> Recycling an index is only safe if a stale reference to the previous occupant can be told apart
> from the current one… Without it, recycling would introduce the ghost-hit bug rather than
> remove one.

It is **not reset by `clear()`** — that is the whole point. A restart that resets generations to
`1` means every client still holding a `g` for slot *N* applies it to whatever now occupies *N*:
the ghost-hit bug, resurrected by the one mechanism designed to remove it. Persist it.

### Snapshot, don't append

The doc proposes "a periodic append-only log plus an on-load replay". At this size it is the more
fragile choice for no benefit:

- The actor cap is `MAX_FRONTIER_PACK_ACTORS = 256`
  (`packages/shared-contracts/src/gameplay/frontier-pack.ts:25`); real zone population targets sum
  to ~170 (`aurelia-zones.ts:223`). Full state is ~170 × 6 floats ≈ **4 KB**. Rewriting that every
  15 seconds is nothing.
- An append-only log has a torn tail by definition — a crash mid-append leaves a partial record
  indistinguishable from a valid one.
- Replay has to be exactly correct against a schema that will change, and "restart N times and
  lose the last N seconds" is the classic symptom of a compaction bug.

So: **full snapshot on an interval, atomic replace, no log.** `server/src/auth/record-store.ts`
already implements exactly this — temp file, `fs.renameSync`, one writer, validated load,
`RecordFileCodec` — and its tests cover the failure modes. Reusing it is the point of having
written it.

### Give the persisted file its own schema version

`SNAPSHOT_SCHEMA_VERSION` exists and is correct — for the **wire**. Do not reuse it for the
**file**, and this is not pedantry: the two have opposite failure modes. A client on an old build
must be refused a new wire format (version bump, clean rejection). A *rollback* — deploying an
older build over a newer data directory — must instead be detected and reported, because the old
code cannot read the newer file and will otherwise start a fresh empty world over the top of it,
which reads as "my world disappeared" and destroys the only copy when the next save lands.

Write the version into the file, refuse to load a newer one, and **do not delete the old file on
refusal** — leave it, and say so in a log line.

### Write cadence

| Event | Action |
|---|---|
| every 15 s while a persistent session has players | snapshot |
| session end (tidy shutdown) | snapshot |
| `SIGTERM` | snapshot, then exit — **done**. Verified absent before this work; there was no `process.on`, `SIGTERM` or `SIGINT` handler anywhere in `server/src`. |
| `endRound` for a persistent round | already refuses (`:794`, `:1265`) |

**No `SIGINT` handler, on purpose.** `SIGINT` is what Ctrl-C sends, so trapping it would mean a
second Ctrl-C to kill a process wedged on a socket — and a test runner sends `SIGINT` too, which
would make `npm test` hang instead of stopping. `SIGTERM` is the polite request; everything else
keeps its default disposition.

`SIGTERM` is the one people forget, and it is the one Render actually sends. Without it, every
restart throws away up to one interval — and on a 15-minute spin-down timer that is a world that
resets itself overnight, which is exactly the bug this whole project is about. It is also the
cheapest item on the list: one handler, one snapshot call, one `process.exit`.

## 6. Phase 3 — what "permanent" still will not mean

State these plainly before shipping, so nobody is surprised:

- **One world, one process.** A restart stops the world. Unavoidable with a disk, and fine.
- **No cross-process player movement.** One `playerId` belongs to one process.
- **Quest progress is still `localStorage`.** Characters are server-owned; quests are not. That is
  the next gap after this one.
- **Daily disk snapshots are not backups.** They are a floor.

## 7. Scale, honestly

The engine does not hold thousands of players in one world, and a Render instance is 0.5–4 CPU.
A single instance will comfortably host **tens** of concurrent players in one frontier.

That is not a failure of the host — it is the shape of the design. The scale path is **many
worlds across many services**, and it is *only* possible **without** a disk, which means the
world state has to move to something shared (Render Postgres, or a Key Value instance) before
horizontal scaling is on the table at all. Do not plan for both at once: they are mutually
exclusive on Render.

If the goal is "a URL where my friends and I can go and the world is still there tomorrow", one
instance with a disk is exactly right, and it is cheap.

## 8. Order of work

1. Blueprint change (§4). Deploy. **Verify a player survives a redeploy.** This is the whole
   payoff of Phase 0 and it takes an hour.
2. ~~`SIGTERM` snapshot + mob export/restore~~ **done** — `FrontierPackRuntime.exportMobState()` /
   `importMobState()`, `server/src/world/FrontierWorldPersistence.ts`, the 15-second scheduler and
   the `SIGTERM` handler. `FrontierPackRuntime.test.ts` and friends unchanged and green.
3. Zone spawn state and world objects — small, same mechanism. The store and the codec are written;
   what is missing is that those two are still reconstructed from their build-time sources.
4. Quest progress off `localStorage`.
5. Only then: think about sharding, which means giving up the disk.

Step 3 is now the smallest remaining item, and step 4 is the one that still affects players.
