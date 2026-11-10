# Plan: Network/Syscall Feature Assessment

## Goal

Determine whether any of the listed systems-level features could be needed by the engine:
- multithreaded TCP load balancer
- keep-alive connections
- raw byte stream
- gzip compression
- toy in-memory parse clone
- Redis wire protocol over a non-blocking event loop
- concurrent client connections with expirations
- Unix shell with command token parsing, forks, child processes, FD redirection for input/output

## Context (from codebase)

- Engine is a browser 3D game engine (three.js r0.152, webpack 5 + ts-loader, TypeScript strict) with a multiplayer server and shared contracts package (v0.3.2).
- Client-to-server transport is **WebSocket** (`new WebSocket(url)` in `client/src/3-network/network/MultiplayerTransportSocket.ts:32`), with an optional MQTT fallback transport (`mqtt` package).
- Server is `ps1-game-server` (Node.js): `ws` for WebSocket, `express` + `compression` for HTTP, `better-sqlite3` for persistence, `mqtt` for the optional bridge.
- No `net.Server`, no `child_process`, no `cluster`, no `redis`, no `worker_threads` networking usage anywhere in `server/src` or `client/src`. `worker_threads` is used only for mesh building (`client/src/1-kernel/core/workers/MeshBuildWorkerPool.ts`).

## Decision

**None of the listed features are needed or could be needed by this engine.** All are Unix/systems-level networking or process-management concerns that do not apply to a browser-based 3D engine whose clients speak WebSocket/MQTT and whose server is a single Node.js process.

### Per-feature rationale

| Feature | Needed? | Reason |
|---|---|---|
| Multithreaded TCP load balancer | No | Browser clients connect via WebSocket to a single `ws` server process; no raw TCP listener, no multi-process front-end. |
| Keep-alive connections | No | `ws` provides WebSocket ping/pong keepalive natively; browsers manage socket lifecycle. |
| Raw byte stream | No | Protocol is structured messages (strings/ArrayBuffers) over WebSocket, not raw TCP streams. |
| gzip compression | Partial / existing | HTTP compression already handled by Express `compression` middleware; WebSocket permessage-deflate not used and not a gap. |
| Toy in-memory parse clone | No | State lives in better-sqlite3 + runtime memory; no parsing toy needed. |
| Redis wire protocol / non-blocking event loop | No | No Redis dependency; persistence is better-sqlite3; Node's event loop already non-blocking. |
| Concurrent client connections | No | `ws` handles concurrent WebSocket connections natively. |
| Key expirations | No | Session/TTL concerns, if any, are handled in application code/SQLite, not Redis-style expirations. |
| Unix shell, token parsing, fork, child processes, FD redirection | No | Browser engine; no shell/pty, no fork model, no FD plumbing. |

## Risks

- None for not implementing: adding any of these would widen layer imports, violate the layer order law (`0-foundation < 1-kernel < 2-systems < 3-network < 4-runtime`), and introduce unused code.
- A future raw-TCP or multi-process server would be a separate product decision, not an engine need.

## Validation

- Confirmed via grep: no `net.Server`, `child_process`, `cluster`, `redis`, `worker_threads` networking in `server/src` or `client/src` (only `worker_threads` for mesh building).
- Confirmed transport: `WebSocketTransportSocket` / `MqttTransportSocket` implement `MultiplayerTransportSocket` over browser WebSocket and MQTT.

## Out of scope

- Implementing any of the listed features. If a future requirement arises (e.g., raw TCP gateway, Redis cache, shell tooling), it would be a new subsystem with its own plan and layer placement.
