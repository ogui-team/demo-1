# Runbook — running the frontier on your own PC

**Written 2026-10-04. For the next session, not for a stranger.**
Everything below was run on this machine; the commands are the ones that worked.

Total time: ~20 minutes the first time, ~2 minutes after that.

---

## 0. Environment — verified 2026-10-04 22:45

Everything in this section was checked on this machine, not assumed. All of it is now correct.

### 0a. `node_modules` — FIXED AND VERIFIED

**This used to be the gate.** Every workspace link in `node_modules` pointed at `D:\Projekte\demo`,
which does not exist, so the compiled server could not start:

```
Error: Cannot find module '@shared/contracts'
```

Nothing warned you, because type-check and all 3400+ tests passed anyway — vitest and `tsconfig`
both alias `@shared/contracts` to **source**, so the broken link only ever bites the compiled
output. Which is to say: *green tests never meant the server could boot.*

**Fixed by `npm install`.** Verified:

```
> node -e "console.log(require('fs').realpathSync('node_modules/@shared/contracts'))"
C:\Projekte\demo\packages\shared-contracts
```

If you ever see `D:\` there again, run `npm install` — **not `npm ci`**, which wipes
`node_modules` and reinstalls from the lockfile. Slower, and it fights anyone else working in
the tree.

### 0b. The compiled server now boots — first verified run

```
CLIENT_DIST_DIR: C:\Projekte\demo\client\dist
Serving static files from C:\Projekte\demo\client\dist
WebSocket + HTTP server running on 0.0.0.0:8097
GET /status → HTTP 200, application/json, { clients: 0, sessions: 0 }
```

So §2 through §5 below are all that remain. Step 0 can be skipped tomorrow.

### 0c. Node version — a real divergence, decide it deliberately

| Where | Node |
|---|---|
| **Your PC** | **24.14.1** |
| `package.json` `engines` | `20.x` |
| `render.yaml` on Render | **20.19.0** |

`npm install` prints `warn EBADENGINE` for this. It is **cosmetic for the install** — there is no
`.npmrc`, so `engine-strict` is off — but it points at a real trap: you would develop, test and
playtest on Node 24 while production runs Node 20. Anything that behaves differently between them
**passes locally and fails on Render**, which is the oldest bug there is.

Two ways out:

- **Playtest on Node 20 locally.** Boring, and it removes a whole class of "works here" bug.
  My preference — production is the thing that has to work.
- **Or bump `render.yaml` to Node 24** so they agree in the other direction. One line, but 24 is
  very new and I would rather production sat on the LTS we have already reasoned about.

You do not have to decide this before tomorrow. Just know it is there if Render ever surprises you.

### 0d. The 13 npm vulnerabilities — deliberately not fixed

```
moderate 7, high 6, critical 0
```

All four affected packages are **dev-only**: `@vitest/mocker`, `braces`, `qs`, `uuid` — reachable
only through vitest and webpack-dev-server. The server's entire runtime dependency list is:

```
server/package.json → @shared/contracts, express ^4.18.2, ws ^8.14.2
```

**Neither express nor ws is flagged.** The `braces` advisory (the "high") is a stack-exhaustion
DoS through deeply nested glob patterns — a *build-time* concern requiring an attacker to control
your glob input.

**Do not run `npm audit fix --force`.** npm's own output says it "will install
webpack-dev-server@6.0.0, which is a breaking change". You would be trading a theoretical build-time
DoS for a dev server that may not start. Nothing to do here; noted so nobody re-raises it.

---

## 1. Stop the PC sleeping

A sleeping PC drops the tunnel, and the world is gone for everyone in it.

**Settings → System → Power & battery → Screen and sleep →** set *When plugged in* to
**Never** for both screen and sleep. Or, from an admin PowerShell:

```
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0
powercfg /change monitor-timeout-ac 0
```

Undo later with `powercfg /change standby-timeout-ac 30`.

> Do **not** bother with `powercfg /requests` unless something still refuses to sleep. The GUI
> setting is the thing that actually holds.

---

## 2. Build

From `C:\Projekte\demo`:

```
npm run build:contracts
npm run build:server:prod
npm run build:client:prod
```

About 3 minutes, mostly webpack. **The client build is the one that must succeed** — the server
serves `client/dist/index.html`, and without it you get a blank page rather than an error.

> Skip this on later runs unless you changed code. The compiled output is on disk and persists.

---

## 3. Start the server

```
npm --prefix server run start
```

Leave that window open. It should log:

```
[Server] CLIENT_DIST_DIR: C:\Projekte\demo\client\dist
[Server] Serving static files from C:\Projekte\demo\client\dist
[Server] WebSocket + HTTP server running on 0.0.0.0:8080
```

**Sanity check before you tunnel** — open this in your browser:

```
http://localhost:8080/status
```

It should be JSON with `clients` and `sessions`. If that works, the server is genuinely fine and
anything else that fails is the tunnel or your friends' network.

---

## 4. Expose it with a tunnel

**Install cloudflared** (once):

```
winget install --id Cloudflare.cloudflared
```

If winget does not have it: <https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/>

**Run the tunnel** (second window, leave open):

```
cloudflared tunnel --url http://localhost:8080
```

It prints something like:

```
https://some-random-words.trycloudflare.com
```

**That URL is what you give your friends.**

### Why this and not port forwarding

No router configuration, works behind CGNAT, and nothing on your home network is exposed except
the game itself.

### The URL changes every time you restart

**That is fine and requires no rebuild.** The client finds its server from the page it was loaded
from (`NetworkConnectionResolver` falls back to same-origin for any real hostname), so a fresh
random URL just works. Only `localhost` and `127.0.0.1` behave differently, which is why you test
against `localhost:8080` first and the tunnel second.

**For a permanent address** you need a named tunnel on a domain you own — Cloudflare's dashboard,
zero-trust → networks → tunnels. Worth doing once you know it works.

---

## 5. THE TEST THAT MATTERS

This is the whole point of the last two days of work, so actually do it:

1. Start the server + tunnel as above.
2. Host a **persistent frontier** (not an arena — the flag is on the hosting screen).
3. Walk away from some mobs so they are visibly wounded, or note how many are alive.
4. **Stop the server** (Ctrl-C in the server window).
5. Start it again. Reopen the tunnel if needed — you get a new URL, share it.
6. Rejoin the *same* room.

**What you should see:** the world log line

```
[Server] Frontier lobby_1: restored N mob(s) from 2026-10-04T...
```

and the wounded mobs still wounded, in the same places.

**If you see `no saved world, starting a new one`** — you restarted, which is correct; a world is
only saved while a persistent session exists.

---

## 6. Where your data lives, and how to back it up

Everything is one folder:

```
C:\Projekte\demo\server\data\
├── inventories\          one <playerId>_inventory.json per player
├── worlds\               one lobby_N.json per persistent frontier
├── auth-sessions.json    who is signed in
├── characters.json       who you are, your class, your points
├── user-identities.json  accounts
├── news.json             the main menu's "Latest Updates" panel — EDITABLE, see docs/NEWS_FEED.md
└── runtime_metrics\      disposable, ignore
```

**Backup = copy that folder.** Stop the server first, or you may copy a file mid-write.

**There is nothing to restore from.** Your PC is the only copy. If the folder is gone, so is the
world.

### One wart you will notice

`server\data\inventories\` fills up with files named `pickup-sync-<timestamp>-<n>_inventory.json`.
Those are **test litter**, not players — `test/server/GameSession.pickupSync.test.ts` invents a
fresh id per run and calls `inventoryManager.evict()`, which drops it from memory but never
deletes the file. Safe to delete any time. I can make the test clean up after itself if you want.

---

## 7. Stopping and starting freely

**To stop:** Ctrl-C in the server window. Worlds are already saved every 15 s, so you lose at
most 15 s.

**If something kills the server** (Render-style shutdown, a Windows update): the `SIGTERM` handler
saves on the way down. You cannot test that on Windows — `Ctrl-C` sends `SIGINT`, which is
deliberately *not* trapped so that Ctrl-C always works. That path is verified in tests but wants a
real Linux or Render to confirm end to end.

---

## Troubleshooting


| What you see | What it means | Do this |
|---|---|---|
| `Cannot find module '@shared/contracts'` | the `node_modules` links are still broken | §0. `npm install`, then verify |
| Blank page at the tunnel URL | client build failed or is missing | §2, check for `[tsl] ERROR` in the build output |
| Page loads, nothing happens when you click | the socket is blocked — a proxy, or the tunnel dropped | check the tunnel window is still open; try a phone on mobile data to rule out your own wifi |
| `[Server] refusing a saved world (newer schema vN)` | you rolled back to an older build | the file is **intentionally untouched**. Deploy the newer build, or delete that one `worlds\lobby_N.json` and start fresh |
| `[Server] saved world is unreadable` | the file is corrupt | same — it is left in place on purpose so you can look at it. Delete it to start fresh |
| Server logs `EADDRINUSE` | something already has 8080 | find it, or set `PORT=8081` in the server window |
| Friends see each other but not mobs | interest management, not persistence | tell me — different bug |

---

## 8. Session log

**2026-10-04** — Identity and world persistence landed.

- Durable accounts, sessions and characters; server-owned character sheets with an
  "editable until played" lock. `docs/SERVER_OWNED_CHARACTERS.md`
- Persistent frontier worlds: mob population survives a restart, verified across two separate
  processes through the compiled build. `docs/RENDER_PERMANENT_WORLD_PLAN.md` §5
- `npm install` fixed the workspace links; the compiled server boots for the first time (above).
- Uncommitted: two additive methods at the tail of `GameSession.ts`. Another agent has that file
  live — **do not `git checkout` / `reset` / `restore` it**, it would take the above with it.
- `server/data/` has no `.gitignore` entry. Fine locally; don't let a broad `git add -A` commit
  somebody's inventory.

**Open:** respec has no cost model. Zone spawn state and world objects are still rebuilt from
build-time sources rather than loaded. Quest progress is still `localStorage`. Render deployment
needs §4 of the plan (`plan: starter` + a disk + `GAME_DATA_DIR`) — the current blueprint is
`plan: free`, which cannot hold a disk and therefore wipes all of this on every spin-down.
---

## The one thing to remember if you remember nothing else

**The world is only saved for a PERSISTENT frontier.** An arena resets on purpose, including
across a restart. If you host a normal round, it is supposed to be empty afterwards.
