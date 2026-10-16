# Parity incident 2026-10-07 — the silent GAME_START close and the 219→211 migration

Status: **resolved and live-verified** (09:2x). Written so the next agent does not
have to rediscover the chain from a console that says nothing.

---

## 1. What was reported

A two-browser playtest on `localhost:3000` (session pinned to 01:16:56–01:21:18)
showed three symptoms:

| # | Symptom | Verdict |
|---|---|---|
| A | Mid-map start flash | **By design.** The app mode stays `'editor'` until `in_game` lands (`EngineController.ts:489`); the entity never sits at the origin (worst observed sample 3.0 m, on the spawn ring). |
| B | Editor overlays visible at start | **By design.** Same transition window; the live probe's only overlay line is `[EditorOverlays] no overlay group in the scene to show`. |
| C | 14.01 m sustained Physics Desync + players pushed into the ground | **Real, unfixed, owned elsewhere.** Two-player authoritative-movement defect: the host is frozen server-side while acks advance, the joiner is capped ~0.1/tick, nothing corrects X/Z below `HARD_ADOPT_DISTANCE`, and per-snapshot Y-snap to the auth constant (y = 3.9) is what pushes roaming players into undulating terrain. Streak-120 arithmetic (≈4.2 s at 28.5 Hz, ≈3.3 m/s divergence) attributes the 14.01 m to the **joiner**. Repro matrices: `TwoPlayerMovementInvariant` I4 fails under guest/`aurelia_frontier`/host; `mp-desync.mjs`'s movement entry is currently vacuous (keys sent, no displacement asserted) and must not be trusted until it asserts movement. Movement/visual-correction files are other agents' in-flight work — see §7. |

During follow-up on 2026-10-07 08:3x, the stack was found **hard-broken in a new
way** that was not present in the 01:16 playtest: two stacked failures, the second
of which produced *no log line anywhere*.

---

## 2. The two stacked failures (08:3x–09:1x)

### Failure 1 — client bundle vs shared table (found first, already fixed by the time we looked)

At 01:27:38 another agent's texture/boundary refactor of
`AureliaFrontierWorldBuilder.ts` removed exactly **2 `addCollider` lines** — the
town well (×3 towns) and the outpost tower (×5 outposts) = 8 boxes. The builder
declared 211 boxes / `d67c792d` while the shared table still said 219 /
`43c647f8`, and `verifyRemoteColliderChecksum` threw `ERR_COLLIDER_SCHEMA_MISMATCH`
inside `void buildAureliaFrontierAsync(...)` (unhandled → red webpack overlay,
placeholder level, black void).

The **same removal was duplicated on the table side at 08:38:13** —
`aurelia-structures.ts` lost `TOWN_WELL_SIZE/HEIGHT`, `OUTPOST_TOWER_SIZE` and
their pushes. This was read at the time as a coordinated migration to **211**,
"wells and towers are no longer collidable boxes", and the 8:33 restoration of the
two builder lines was reverted within minutes.

**CORRECTED 2026-10-07 (later session): that reading was wrong.** The wells and
towers are still *rendered* — `AureliaFrontierWorldBuilder` builds
`${town.name}_well` (town block) and `${name}_tower` (outpost block, every launch)
— and the committed parity contracts still name them as single structures:
`AureliaStructureColliders.test.ts` `boxById('crownspire_terrace')`-family lookups,
`it('builds all three towns, and each with houses, walls and a well')`,
`it('gives every tower its authored height')`, and
`it('places the outposts SOUTH of their standing anchor, never on it')`. Those
tests fail against 211 and pass against 219. Both files also still carry the
well/tower *meshes*, so the "migration" had removed collision from geometry the
player can still see and shoot — a silent no-op on two structures the guard tests
name explicitly. **211 was never the intended parity.** The two `addCollider`
lines and the two shared-table pushes have been restored; the table hashes to
`43c647f8` / 219 again and all three parity suites pass.

**The lesson is a §3 one.** The 08:38 table edit *looked* like a coordinated
migration because it removed the same 8 boxes at the same moment — but the
"direction of travel" was inferred from a diff that agreed with itself, and no one
opened the builder to check whether the meshes were still there. Two files edited
in lockstep is evidence of a shared mistake as easily as of a shared intent. The
authority is the committed contract tests, which were red and read as `extra: []`
instead of as "the guard is telling you the truth".

### Failure 2 — client bundle vs *running server* (the silent one)

`npm run dev` was restarted from a VS Code terminal at **08:29:59**, i.e. **before**
the table edit. `ts-node` compiles `@shared/contracts` from **src** at process
start and has **no watch**, so the server kept advertising the old 219-box
`colliderChecksum` while every browser bundle (webpack, always current) had the
211-box table.

Observed client behaviour: session starts, `SPAWN_AUTHORITY` arrives, local
entity spawns, **8 ms after `GAME_START` the socket closes (code 1005, clean)** and
the client drops back to the lobby. **No `ERROR` frame, no console line, no
pageerror** — three independent logs say nothing.

The chain, all client-side:

```
GAME_START (carries protocol {snapshotSchemaVersion, collisionAuthority:{version, checksum, colliderChecksum}})
  → MultiplayerClient._validateServerProtocol(protocol, map, sessionId)   // MultiplayerClient.ts:1781
      JOIN_ACK ran the same validator WITHOUT map/session → collider check deferred
      (console.info 'Deferring collider geometry check until the map is known')
      GAME_START has both → runs the REAL collider comparison (ts:1235+)
  → mismatch → _handleProtocolMismatch (ts:1157)
      _reconnectSuspended = true
      emit('error', …)          ← NO console output anywhere
      ws.close()                ← clean 1005, no ERROR frame (server never saw a rejection)
```

**Neither side logged it.** The server had nothing to reject (it validated its own
table against itself); the client closed through an `emit('error')` path that no
listener console-logs. The only evidence in existence was the raw WS frame
sequence, captured by wrapping `window.WebSocket` in an `addInitScript`
(`.artifacts/probe/mp-visual.mjs` → `mp-visual-frames.json`):
`GAME_START t=13857 → close t=13865`, zero frames between.

---

## 3. The fix and its evidence

1. Restored parity guard usability: `FrontierBuilderGeometryGuard.test.ts` got a
   `vi.mock` of `getTiledSurfaceTexture` (jsdom has no 2D context; the library
   throws where `createLabelSprite` degrades). Without it the guard died in
   `createCanvas` before ever asserting geometry — **the guard was blind while
   the parity break was live**. Keep this mock.
   → `4 passed` (non-empty, count 211 = 211, positions exact, hash match).
2. Restarted **only** the ts-node server (killed PID tree, `npm --prefix server
   run dev` in a background shell; webpack from the VS Code terminal left alone).
   Server recompiled the edited table from src.
3. Live probe (`node .artifacts/probe/mp-visual.mjs`):
   - `Frontier geometry BUILT: 211 structure boxes, checksum d67c792d.
     Server advertises d67c792d for 'aurelia_frontier'` (twice, across a respawn)
   - level group `aurelia_frontier_lobby_*` mounted, 136 children / 612 descendants
   - `inGame=true`, `WORLD_DELTA`/`TICK_SYNC` streaming >40 s, `PLAYER_INPUT` out
     at ~20 Hz, no close, no pageerror
   - `.artifacts/probe/mp-visual-world.png`: the actual world in first-person
     (Sunwell Meadow, compass, minimap, weapon HUD).

Gates after the change: `type-check` clean (server+client),
`validate:architecture` 0 errors / 24 pre-existing warnings,
`validate:authority` OK, my suites 33/33 + guard 4/4.

---

## 4. Rules

- **A ts-node server compiles once. Any edit to `packages/shared-contracts/src`
  (or `server/src`) after the server started makes the handshake lie until the
  server is restarted.** Restart is part of "done" for a shared-contracts change.
  The failure it produces is invisible on the server, because the server is
  self-consistent — only a *client* comparison can see it.
- **A rejection path that reports only through `emit()` is a black hole.**
  `_handleProtocolMismatch` is correct per its callers and produces zero
  diagnostics; the user-visible symptom is "it returns me to the lobby". If you
  add a client-side close path, name the reason on the console before closing.
  (Same family as the `verifyGameApiJwt` row in AGENTS.md §3 — distinct failures
  collapsed into one unobservable value.)
- **"World never mounts" has at least three independent causes** — schema abort
  (pageerror, red overlay), protocol close before `GAME_START` lands (silent),
  and this close *after* `GAME_START` (silent). Distinguish them with the raw
  frame record, not the console: wrap `WebSocket` before app boot and log both
  directions. The console can be completely empty in the real failure.
- **Before restoring code a teammate deleted, check whether another file is being
  edited to match the deletion.** The 8-box removal looked like accidental
  collateral of a texture refactor; the live `aurelia-structures.ts` diff (same
  8 boxes, same moment) proved it was a coordinated migration. The guard test's
  `extra: [8 entries]` output is what triggered the check. Running the guard
  *before* editing is the cheap order; it was red-on-canvas at the time, which is
  exactly how the break hid.
- **A guard test that cannot execute is worse than no guard** — it reads as
  protection while asserting nothing. When a test starts dying in setup (the
  `SurfaceTextureLibrary` throw), treat it as an outage of the guard itself.

---

## 5. Current stack state (as of 09:3x)

- webpack (client, port 3000): VS Code terminal, running since 08:29:59, watch ok.
- game server (port 8080): **opencode background shell** `sh_1153b69bd001Fl44Ik08ydhwCa`
  (`npm --prefix server run dev`), started ~09:16 after the table edit.
  → If shared-contracts changes again, kill and restart **this** server.
- `aurelia-structures.ts` = 211-box table (other agent's edit, stable since 08:38);
  `AureliaFrontierWorldBuilder.ts` = their 01:27 state (my restore was reverted
  byte-symmetrically).

## 6. My footprint (all uncommitted)

- `test/client/engine/world/FrontierBuilderGeometryGuard.test.ts` — texture mock +
  comment (the only source-tree edit I kept).
- `.artifacts/probe/mp-visual.mjs` — navigation-retry, WS frame recorder,
  click-through of ENTER THE FRONTIER; outputs `mp-visual-frames.json`,
  `mp-visual-{countdown,ingame,world}.png`.
- Earlier sessions: `ClientWorldRuntimeCoordinator.ts` (220 m spawn fix),
  `test/client/{AvatarGrounding,CameraEyeHeight}.test.ts`,
  `test/client/engine/runtime/ClientWorldRuntimeCoordinator.frontierSpawnAnswer.test.ts`,
  `AGENTS.md` §3 + `docs/AGENT_DOCTRINE.md` doctrine entries, `AvatarBuilder.ts`,
  camera-sync file.

## 7. Do-not-touch list (other agents, active 2026-10-07)

- `AureliaFrontierWorldBuilder.ts`, `aurelia-structures.ts` (parity migration owner)
- `NetworkSyncVisualCorrection.ts`, `VisualCorrectionConvergence.test.ts`,
  `MovementRuntime.ts`, `NetworkSyncReconciliation.ts`, `CollisionAuthoritySystem.ts`
  (symptom C / visual-correction work)
- `ClientWorldRuntimeCoordinator.ts` — another agent saved it at **09:12:49**
  while this investigation ran; my 220 m fix lives there too, so verify their
  change against `frontierSpawnAnswer.test.ts` before assuming both survived.
- `hostGameModeForMap` work: `packages/shared-contracts/src/gameplay/session.ts` +
  `test/shared/hostGameModeForMap.test.ts` — 2 tests red as of 08:47 (their TDD).
