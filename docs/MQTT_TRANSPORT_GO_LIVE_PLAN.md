# Authenticated MQTT Transport: Go-Live Plan

## Status

The client MQTT transport, authenticated credential endpoint, server-side
Mosquitto Dynamic Security provisioning, and WebSocket bridge are implemented.
The deployment script ships the Compose and Mosquitto configuration. Focused
automated tests, client/server type checks, and production builds passed.

The transport is **not yet production-verified**: this checkout has no Docker
installation, and no broker or production-host handshake has been run.

## Goal

Verify that an authenticated browser client can request short-lived MQTT
credentials, connect over TLS/WebSockets through Caddy, exchange gameplay
messages through the existing server-authoritative WebSocket handler, and
fall back to the existing WebSocket transport when MQTT is unavailable.

## Prerequisites

- Access to the Hetzner host and the public game domain.
- Docker Engine with the Compose plugin installed on the host.
- Caddy serves the checked-in `deploy/Caddyfile`, with `/mqtt` proxied to
  `localhost:9001`.
- The release was deployed with the MQTT files at:
  - `/opt/game-server/deploy/compose.mqtt.yml`
  - `/opt/game-server/deploy/mosquitto/mosquitto.conf`
  - `/opt/game-server/deploy/mosquitto/entrypoint.sh`
- `/etc/game-server/game-server.env` is root-owned, mode `0640`, and contains
  the broker settings below. Use a unique, high-entropy password; never commit
  or paste its value into logs, chat, or this plan.

```ini
MQTT_SERVER_URL=mqtt://127.0.0.1:1883
MQTT_PUBLIC_URL=wss://ogui.duckdns.org/mqtt
MQTT_ADMIN_USERNAME=game-server-control
MQTT_ADMIN_PASSWORD=<unique high-entropy secret>
MQTT_CREDENTIAL_TTL_MS=600000
```

The admin username and password must match the Dynamic Security admin account
created by the Mosquitto entrypoint on first startup. Keep the persistent
Compose volume: deleting it removes broker state and requires re-initializing
Dynamic Security.

## Runbook

Run on the Hetzner host after deploying the release and provisioning the
protected environment file:

1. Start the broker. `sudo` is used because the environment file is protected;
   do not `source` the file or print its contents.

   ```sh
   sudo docker compose --env-file /etc/game-server/game-server.env \
     -f /opt/game-server/deploy/compose.mqtt.yml up -d
   ```

2. Verify the container is running and inspect logs for startup/plugin errors.
   Do not include environment values when sharing logs.

   ```sh
   sudo docker compose --env-file /etc/game-server/game-server.env \
     -f /opt/game-server/deploy/compose.mqtt.yml ps
   sudo docker compose --env-file /etc/game-server/game-server.env \
     -f /opt/game-server/deploy/compose.mqtt.yml logs --tail=100 mosquitto
   ```

   Confirm the broker's Dynamic Security plugin initialized, the MQTT listener
   is on loopback port `1883`, and the WebSocket listener is on loopback port
   `9001`. Neither port should be publicly reachable.

3. Validate/reload Caddy if the `/mqtt` route has not yet been applied.

   ```sh
   sudo caddy validate --config /etc/caddy/Caddyfile
   sudo systemctl reload caddy
   ```

4. Restart the game server and verify it connected to both broker clients.

   ```sh
   sudo systemctl restart game-server
   sudo journalctl -u game-server -n 100 --no-pager
   ```

   The journal must contain `Authenticated MQTT transport is ready.` and must
   not contain connection, Dynamic Security, or credential-provisioning errors.

5. Test the real browser path using an authenticated account:
   - Open the deployed game and connect to a multiplayer session.
   - In browser developer tools, confirm `POST /auth/mqtt-credential` returns
     HTTP `201`; do not copy the response because it contains a live password.
   - Confirm a secure WebSocket connection to `wss://ogui.duckdns.org/mqtt`
     is established and gameplay messages flow in both directions.
   - Confirm the client does not log the MQTT-to-WebSocket fallback warning.
   - Disconnect/reconnect and verify credentials are renewed and the session
     still works.

## Acceptance checks

- **Broker**: running, Dynamic Security initialized, anonymous access denied,
  and both listeners bound only to host loopback.
- **TLS route**: Caddy terminates TLS and upgrades `/mqtt` to the broker; the
  browser uses `wss://`, not plain `ws://`.
- **Authentication**: an authenticated credential request returns `201`;
  an unauthenticated request is rejected; credentials have a maximum lifetime
  of ten minutes.
- **Gameplay**: a second client observes server-authoritative movement and
  gameplay updates across the MQTT transport.
- **Isolation**: a client can publish only to its own input/disconnect topics
  and subscribe only to its own output topic; it cannot read or publish to a
  different channel.
- **Fallback**: stop the broker temporarily, reconnect, and confirm the client
  logs the expected fallback and multiplayer works over the existing
  WebSocket path. Restart the broker afterward and verify MQTT can connect
  again on a fresh session.
- **Cleanup**: disconnect a client and confirm its bridge closes. Verify an
  expired credential is rejected and revoked. Do not retain or share credential
  payloads in test logs.

## Rollback

If any acceptance check fails, keep the production game available over
WebSocket:

1. Stop the optional broker without deleting its persistent volume:

   ```sh
   sudo docker compose --env-file /etc/game-server/game-server.env \
     -f /opt/game-server/deploy/compose.mqtt.yml down
   ```

2. Remove/comment out **all four** settings `MQTT_SERVER_URL`,
   `MQTT_PUBLIC_URL`, `MQTT_ADMIN_USERNAME`, and `MQTT_ADMIN_PASSWORD` in the
   protected server environment file, then restart `game-server`. Do not leave
   only some of these settings configured; partial configuration is rejected.
3. Verify the server is healthy and the browser connects using WebSocket.
4. Preserve the Mosquitto data volume and logs for diagnosis. Do not run
   `docker compose down -v` as part of rollback.

## Completion record

After running the checks, record the date, release identifier, pass/fail for
each acceptance check, and any follow-up issues here. Do not record broker
passwords, client credentials, cookies, or JWTs.
