# Deploy runbook

Everything an operator needs to install, deploy and verify the game server.

- `game-server.service` — the systemd unit.
- `deploy.sh` — build → backup → rsync → restart → health poll → **served-bundle comparison**.
- `backup.sh` — a backup that verifies its own archive.
- `Caddyfile` — the public serving path.
- `journald-game-server.conf` — the journal cap.

---

## Authenticated MQTT transport

The optional Mosquitto service provides an MQTT 5 WebSocket listener for the
game transport. Anonymous access is disabled. Mosquitto Dynamic Security
creates a random broker account and an exact per-connection input/output topic
ACL when an authenticated game client requests `/auth/mqtt-credential`.
Credentials expire after at most ten minutes and are revoked by the game
server. MQTT packets are bridged into the existing authoritative WebSocket
session handler; no gameplay authority or message rules move into the broker.
The WebSocket client remains the fallback when MQTT is not configured or
unavailable.

On a development machine, set `MQTT_ADMIN_USERNAME` and a unique,
high-entropy `MQTT_ADMIN_PASSWORD` in the shell environment, then run
`docker compose -f deploy/compose.mqtt.yml up -d`. Both broker ports bind only
to loopback (`1883` for the server-to-broker control connection and `9001` for
the WebSocket listener). The persistent named volume keeps Dynamic Security
accounts and broker state across container restarts. Stop with the matching
`down` command; do not remove the volume unless intentionally deleting broker
state.

For the Hetzner host, install Docker Engine with the Compose plugin. The deploy
copies the broker definition to `/opt/game-server/deploy/`; start it from that
location using the same protected environment file that configures the game
server. Put these values in `/etc/game-server/game-server.env`, owned by
`root:gameserver` with mode `0640`:

```ini
MQTT_SERVER_URL=mqtt://127.0.0.1:1883
MQTT_PUBLIC_URL=wss://ogui.duckdns.org/mqtt
MQTT_ADMIN_USERNAME=game-server-control
MQTT_ADMIN_PASSWORD=<unique high-entropy secret>
MQTT_CREDENTIAL_TTL_MS=600000
```

The Dynamic Security plugin must be initialized with the same admin username
and password, must deny anonymous access, and must be configured for both
listeners. The public Caddy route forwards only `/mqtt` to the loopback-bound
WebSocket listener; never expose port `1883` or `9001` directly. Restart
Mosquitto and `game-server` after changing the protected environment file.
If the broker is down, credential issuance fails explicitly and clients use
the WebSocket fallback. A live TLS/broker handshake still needs verification
on the target host; it cannot be proven from this checkout alone.

After deploying the release and creating the protected environment file, wire
up the broker and API with:

```sh
docker compose --env-file /etc/game-server/game-server.env \
  -f /opt/game-server/deploy/compose.mqtt.yml up -d
systemctl restart game-server
docker compose --env-file /etc/game-server/game-server.env \
  -f /opt/game-server/deploy/compose.mqtt.yml ps
journalctl -u game-server -n 100 --no-pager
```

The server log must report `Authenticated MQTT transport is ready.` The
container must be running, and the browser's multiplayer connection should
then receive HTTP 201 from `/auth/mqtt-credential`; without broker credentials
or if the broker is unavailable it will use the existing WebSocket transport.
Do not paste the environment file or its values into logs or chat.

---

## Optional commerce configuration

The server-side shop and its Stripe/PayPal webhook handlers are documented in
[`docs/COMMERCE_LEDGER.md`](../docs/COMMERCE_LEDGER.md). Supply provider keys,
webhook secrets/ids, product JSON, and the fixed return URL through a protected
systemd `EnvironmentFile` or deployment secret manager; never commit them to
this repository. `GAME_DATA_DIR` already points outside the release directory,
so the commerce SQLite file is included with that data volume and its backups.
Do not enable live provider credentials until the client shop and cosmetic
appearance consumer are connected and a sandbox checkout has been verified
through webhook confirmation, entitlement refresh, equip, multiplayer join,
and refund/chargeback revocation. The client and server paths have automated
coverage, but no provider sandbox or live transaction has been exercised here.

---

## 1. First install on the box

These are the steps that CANNOT be done from a repository, and the ones that
must be done before the unit will start.

```sh
# 1a. The service account. The unit runs as `gameserver`, not root.
useradd --system --home-dir /var/lib/game-server --shell /usr/sbin/nologin gameserver

# 1b. The data root — OUTSIDE the release directory. A deploy rsyncs over
#     /opt/game-server, so a data root inside it would delete the saves.
install -d -o gameserver -g gameserver /var/lib/game-server

# 1c. The chat history lives at the ABSOLUTE path /data/chat_history.jsonl
#     (packages/shared-contracts/src/gameplay/chat.ts). The unit lists it in
#     ReadWritePaths, and systemd REFUSES to start a unit whose
#     ReadWritePaths entry does not exist — so it has to exist.
install -d -o gameserver -g gameserver /data

# 1d. The release directory (read-only is fine; the service only reads it).
install -d -o root -g root /opt/game-server

# 1e. The unit.
install -m 0644 deploy/game-server.service /etc/systemd/system/game-server.service
systemctl daemon-reload

# 1f. The journal cap.
install -m 0644 deploy/journald-game-server.conf /etc/systemd/journald.conf.d/10-game-server.conf
systemctl restart systemd-journald

# 1g. The public serving path.
install -m 0644 deploy/Caddyfile /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile   # MUST pass before the reload
systemctl reload caddy
```

`ALLOWED_ORIGINS` is set by a drop-in override
(`/etc/systemd/system/game-server.service.d/override.conf`) on the production
box. **A drop-in survives replacing the unit file** — it is a separate file —
but it must be checked after every unit change, because the unit's own
`Environment=` lines are the ones this repository owns.

## 2. Deploying

From a machine that has the repository and its dependencies:

```sh
npm ci
npm run dev:contracts
deploy/deploy.sh --host root@167.233.238.54
```

The script:

1. builds (contracts → server bundle → client bundle) and asserts the
   outputs exist;
2. runs `deploy/backup.sh` on the box and verifies the backup;
3. rsyncs `server/dist-bundle/`, `server/src/prefabs/`, `client/dist/` and
   `client/src/assets/mapColliders.json` into the release directory;
4. installs the production Node dependencies on the target, including
   `better-sqlite3@12.11.1`, so its native addon matches the target OS and
   Node ABI;
5. asserts the release contains every file the server reads at runtime,
   including `better_sqlite3.node`;
6. `systemctl restart game-server`;
7. polls the health endpoint;
8. **compares the bytes the public URL serves with the bytes that were
   built**, file by file, and fails if they differ or if it compared nothing.

It prints `DEPLOY_OK` as its last line, and only if every one of those
succeeded. A deploy whose output does not end with `DEPLOY_OK` FAILED — read
the `DEPLOY_FAILED:` line above it.

Useful flags: `--dry-run` (print the plan, change nothing), `--skip-build`
(deploy the build that is already there), `--health-timeout SEC`.

### Why the runtime files and native dependencies are installed

`SpawnSystem` reads `player_v1.json` from the filesystem **at module load**
and throws without it — a missing prefab is a server that cannot boot, not a
degraded server. `MapCollisionData` reads `mapColliders.json` from the working
directory. The client bundle is needed by Caddy AND by the server's own
static handler. The SQLite addon is deliberately not copied from the build
machine: it is installed on the target by npm, and the deploy asserts its
native binary exists before restarting anything.

## 3. Restoring from a backup

```sh
deploy/backup.sh --data-dir /var/lib/game-server --data-dir /data --out /var/backups/game-server
```

Every run writes `<label>-<UTC timestamp>/` containing `<name>.tar.gz`,
`<name>.tar.gz.sha256` and the file lists the archive was checked against.
The script re-reads its own archive and exits non-zero if the checksum or the
member list does not match the source — an empty archive is a failure, not a
backup.

To restore:

```sh
systemctl stop game-server
tar -xzf /var/backups/game-server/predeploy-<stamp>/game-server.tar.gz -C /var/lib/game-server
chown -R gameserver:gameserver /var/lib/game-server
systemctl start game-server
```

## 4. What can only be verified ON THE BOX

None of the following can be established from a repository. They are listed
here so the next session does not have to rediscover them.

1. **`ProtectSystem=strict` actually works with this server's write paths.**
   The unit's `ReadWritePaths` list was derived by reading the code, not by
   running the server under the sandbox. The write sites are: the data root
   (`DataPaths`), `/data` (the chat history) and
   `/opt/game-server/server/data/crash-dumps` (the client crash dumps, which
   are written to `path.resolve(process.cwd(), 'server/data', 'crash-dumps')`
   and are therefore inside the release directory). Verify with:
   `systemctl show game-server -p ProtectSystem -p ReadWritePaths`, then
   `journalctl -u game-server | grep -i "read-only\|EROFS"` after a deploy
   and after a chat message and after a crash dump.
2. **The crash-dump path.** It is inside the release directory and is listed
   with a `-` prefix (ignored when absent). It should be moved under the data
   root — there is a REQUEST for that — and the entry removed.
3. **`MemoryHigh=768M` / `MemoryMax=1G`** are a starting point, not a
   measurement. The box's RAM has to be checked, and the server's real
   resident set observed (`systemctl show game-server -p MemoryCurrent`).
4. **The `User=gameserver` account** and the ownership of
   `/var/lib/game-server` and `/data`. A wrong owner is a unit that starts
   and then cannot write anything.
5. **`NODE_ENV=production`** makes the session cookie `Secure`, so the auth
   cookie is only sent over HTTPS. The public domain is HTTPS; a player on
   the raw `http://<ip>:8080` path loses the cookie. That is a decision, not
   an accident — confirm it is the decision you want.
6. **The Caddyfile** must be `caddy validate`d on the box. Its root must be
   `/opt/game-server/client/dist` — the directory the deploy writes to. The
   root was once `/opt/game-server/client`, and the domain served a
   three-day-old build for three days while every check against the server's
   own port served the current one.
7. **The health endpoint.** The server has no `/health` route; the deploy
   polls `/status`. If a `/health` route is added, point `--health-url` at
   it.
8. **The journal cap** is only in effect after
   `systemctl restart systemd-journald`; check
   `journalctl --disk-usage` afterwards.
9. **The exit code 226 the old unit blamed on "NAMESPACE"** was never
   diagnosed. `ProtectSystem=strict` is a mount-namespace feature and 226 is
   `EXIT_NAMESPACE` (the namespace setup itself failing). If the new unit
   fails to start with 226 on the box, the cause is in the kernel's
   namespace support or in a conflicting mount, and it is a DIFFERENT
   problem from the one the old comment described.
