# Runtime Authority Ownership Map

Owner map for authoritative state (server owns; client reads snapshots and sends intents).

| State | Owner | Reader |
|---|---|---|
| Player position/health | Server | Client (snapshot) |
| Inventory | Server | Client (snapshot) |
| World objects | Server | Client (snapshot) |

See `AUTHORITY_OWNERSHIP_MAP.md` in archive for historical detail.
