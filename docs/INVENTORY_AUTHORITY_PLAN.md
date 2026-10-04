# Inventory Authority — Plan

Status: phases 1 and 2 landed; phases 3–4 open.

## The problem in one paragraph

The inventory has **two transports and neither is authoritative**. Mutations go
out over unauthenticated HTTP REST (`POST /inventory/:playerId/move|equip|drop`),
where `:playerId` is chosen by the caller and nothing checks it, and the
authoritative half of the protocol — `INVENTORY_MOVE` / `INVENTORY_EQUIP` /
`INVENTORY_DROP` over the WebSocket, where the player id comes from the
connection — exists on the server and is **never sent by anyone**. So the IDOR is
not an oversight to be patched afterwards; it is what you get when the secure
path is the unused one.

On top of that, drops are not world objects. `InventoryManager.dropItem` splices
a row and saves the file. Nothing is placed, nothing is replicated, and the
client-side comment claiming a confirmed drop "already put the object in the
world via `WORLD_OBJECT_PLACE`" is not true of any code path. A Frontier coin bag
is worse: it is spawned by the client and never registered anywhere, so the
server-authoritative pickup path cannot address it.

## The decision

**One transport: the WebSocket.** **One drop mechanism: a server-registered world
object.**

Both fall out of the same principle the loot system is already built on — *a
client requests, the server decides* (`server/src/gameplay/ItemPickupCommands.ts`
states it, and that file is the best thing in this area). The pickup path is
already correct and already server-tested. Everything else should be moved onto
it rather than inventing a second authority.

REST does not get deleted in phase 1. It stays as the **offline / no-socket**
fallback, because single-player has no session and the offline inventory still has
to work. What changes is that a connected client never touches it. Once that is
true the unauthenticated routes are unreachable from the client, and they can be
gated in the same commit rather than leaving a live hole behind a "we don't use
this" comment.

## Phase 1 — the socket becomes authoritative  ·  LANDED

- `MultiplayerClient` gains `sendInventoryRequest/Move/Equip/Drop` and
  `isSocketOpen()`. Receive side already demultiplexed `INVENTORY_SYNC` and
  `INVENTORY_ERROR`.
- `InventoryGridManager` takes an `InventorySocketPort`. When a socket is present,
  move / equip / drop / request go over it; otherwise REST. Local optimistic state
  stays as-is — the server's `INVENTORY_SYNC` is the authority and already arrives
  after every mutation.
- `INVENTORY_ERROR` is recorded. It used to be demultiplexed and emitted with
  **zero** listeners on either bus, so the server's refusal reason was computed and
  discarded. `getLastServerError()` clears on the next sync.
- `InventoryEquipMessage.slot` widened from `'weapon' | 'armor'` to `EquipmentSlot`.
  The paper doll has nine slots; the contract described a doll that stopped
  existing two systems ago.
- Wired in `bootstrapClientRuntime` next to the existing `localDropSpawner` seam.

### The IDOR, and how it was closed  ·  LANDED

`POST /inventory/:playerId/move|equip|drop` took the player id from the URL and
compared it to nothing, so any anonymous HTTP caller could move, equip or DELETE
a connected player's items.

The manager still falls back to REST when a socket is present but **closed**, and
single-player against a local server legitimately has no socket at all — so the
routes cannot simply be gated the way `/inventory/give` is, or deleted.

Closed with `InventorySessionGuard` (`server/src/auth/inventory-session-guard.ts`):
a REST inventory **mutation** is refused with 409 while that `playerId` holds a
live socket. A connected player needs no REST inventory access — their socket is
the authoritative transport — so for that population the route is pure attack
surface and refusing it breaks nothing a legitimate client does. A player with no
socket keeps REST.

What this is and is not:

- **It closes the write exposure for exactly the population that is exposed.**
  Guests get `generateDeterministicPlayerId(sessionId, connectionId)`, which is
  unguessable; authenticated players get a `userId` that is not.
- **It is not request authentication.** A real token issued at bootstrap and
  verified by the routes remains the honest fix; see the three options below.
- **The read route is deliberately unguarded.** `InventoryGridManager._fetchInventory`
  GETs its own inventory during `init`, which happens WHILE the socket is open, so
  guarding it would leave a connected client with no inventory at all.
- **Disconnected players are still reachable by id**, but only into a freshly
  created empty record: `inventoryManager.evict(playerId)` runs on close. They
  cannot be robbed, but an id oracle still exists.

Note that the previous "REST fallback" was never continuity in the first place —
after an evict it writes to a record the dead session will never read.

## Phase 2 — drops are world objects  ·  LANDED

### The client could not spawn a server drop at all

This is the part that was missing and it is why "player drops place something" was
never true end to end, whatever the server did.

`buildDropWorldObject` writes every drop with `entityType: 'pickup'` and a
`renderData` block. **No prefab in `client/src/assets/prefabs` carries that
entityType** — the pickup prefabs are all `Prefab_PickupPistol` and friends, one per
authored weapon, and a loot-table item is data rather than an authored weapon. So
`spawnOrUpdateRemoteObject` looked the entityType up, found nothing, and returned
null after logging `[DANGER] Dropping stale entity from snapshot: pickup` and
emitting `STALE_SNAPSHOT_ENTITY_DROPPED`.

Nothing was created. The drop existed on the server and nowhere else. Since
`_handleInventoryDrop` consumes the item **before** it places it — the correct
order, and still correct — a player who dropped something watched the item vanish
with nothing appearing. That is the destroy button this work exists to remove,
relocated from the client's hands to the network.

Fixed in `WorldObjectAuthorityService.spawnOrUpdateRemoteObject`: a drop is spawned
from the server's own `renderData` plus a pickupable `interactable` component
carrying the server's `itemId` and `quantity`, keyed on `metadata.kind ===
'loot_drop'` and deliberately *before* the prefab lookup, so it never reaches the
registry that could not answer. No collider: a dropped item is something the player
walks over, and a 35 cm box they cannot reach into is worse than none. Locked by
`test/client/engine/gameplay/systems/WorldObjectAuthorityService.serverDrop.test.ts`.

A drop with no item id is still drawn and deliberately **not** pickupable, with a
warning — an empty id would be a pickup that succeeds and grants nothing.

### The confirmed pickup never reached the bag either

The other end of the same loop, and the reason the drop fix alone would not have
made the feature work.

`InventoryPickupService` deliberately does **not** grant locally when the server
answers — local grants are only for drops the server has never heard of, precisely
so a server-credited item is not minted twice. That makes the `INVENTORY_SYNC` the
only thing that can put a picked-up item in the client's grid.

`_handleItemPickupIntent` never sent one. So a confirmed pickup removed the drop,
showed "collected", credited the server's inventory, and left the player's bag
unchanged until some unrelated mutation happened to push a sync. Server-side data
correct, player-visible state wrong, log clean. One `INVENTORY_SYNC` to the picker
after the credit lands, next to the confirmation. Locked by
`test/server/GameSession.pickupSync.test.ts`, which also pins that a *refused*
pickup sends no sync at all.

### The rest of the phase

- **Player drops are now authoritative and they place something.**
  `inventory_drop` is a session ACTION handled by `GameSession._handleInventoryDrop`,
  which consumes and places in one step. The top-level `INVENTORY_DROP` handler in
  `index.ts` is **removed**, not deprecated: two drop paths where one deletes and
  one places is the exact split this work exists to end.
- **The position is not taken from the client.** The drop lands at the actor's own
  position. Accepting the camera ray would let anyone drop an item into a sealed
  vault or across a wall; the client's aim still drives the cosmetic ray, the
  server decides where the item is, and that is the only arrangement in which the
  pickup range check means anything.
- **Order is consume-then-place.** The other order spawns a free item if the
  consume fails. Consume-first is safe because `_placeLootDrop` cannot fail — the id
  is generated server-side and the store write is unconditional.
- **The pickup intent is wired.** `InventoryPickupService.setIntent` is called from
  `bootstrapClientRuntime` once the multiplayer client and the world-object
  authority service exist. `dropIdFor` returns the server world-object id only when
  the local entity id maps to a *different* authority id — i.e. only when the server
  placed it. `sendItemPickupIntent` now returns whether the message left, because a
  pickup caller cannot otherwise tell "the server is thinking" from "the server never
  heard of this drop".

So a loot-roll corpse drop and an inventory drop are both picked up through the
server's authoritative path, with range check, per-drop cooldown, and
consume-only-after-the-credit-landed — and, as of the fix above, both actually
appear in the world first.

### The Frontier ground drops: why there is no `drop_place` intent

The open item in this phase used to read "Frontier coin bags and chests are still
client-local, so closing this needs a `drop_place` intent". **That premise is wrong
for multiplayer, and building the intent anyway would have made things worse.**

`AureliaFrontierRuntimeDirector.handleEnemyKilled` — the only caller of
`groundDrops.spawnFrom` — subscribes to `DUMMY_ENEMY_KILLED`, which is emitted from
exactly one place, `DummyEnemySystem.killDummy`. And `bootstrapClientRuntime` calls
`dummyEnemySystem.setLocalSpawningSuppressed(...)`, which both spawners
(`FrontierPackSpawner`, `DummyEnemySpawnerEvaluator`) consult: on a connected
frontier session the client stops spawning locally. So in multiplayer the client
rolls nothing and spawns no coin bag and no chest. The server simulates the pack,
rolls the drop from `FrontierLootTable` and places it through `_placeLootDrop` —
authoritative, registered in `dropPickupStore`, persistent, and (as of the fix
above) actually spawned on the client.

The client ground-drop path is therefore the **singleplayer / freeplay** path, where
there is no session to be authoritative about anything.

So what would `drop_place` have been? A message that lets a client name an item and
have the server put it in the world — reachable only where no server exists, plus
the connected horde/PvP maps where the client is the only mob simulation and the
server has no pack to place loot from. In exchange for closing a persistence gap
that only exists without a server, it would open a mint surface in front of one.
Not built. `docs/SCALE_AUDIT_30_POINTS.md` item 16 already records the real fix
(server-side frontier loot tables), and it is a phase, not a wiring change.

**The one honest loose end:** suppression gates *spawning*, not the lives of mobs
that already exist. A local dummy that survives the session boundary can still die
and produce a ghost drop — un-persisted, un-shared. In practice
`hardResetRuntimeState` clears the population at the match boundary, so this is a
corner case, and it is the only path where the local grant can fire while a socket
is open.

## Phase 3 — satchel equip is a server fact

`EQUIP_ITEM` / `UNEQUIP_ITEM` reach `LegacySessionActions.executeLegacySessionAction`
and fall through a `default: break`. The satchel is a different store from the
grid (`ItemInstanceSystem`, not `InventoryGridManager`), so this needs the server to
model satchel equipment at all — it is not a routing fix.

Closes: audit item 4.

## Phase 4 — toolbar pins persist

`pinnedSlotInstanceIds` is an in-memory `Map`. On reconnect `_syncFromInventory`
refills slots in bag order, so an arranged hotbar silently reverts. Pins belong in
the server's inventory document next to the grid they point into.

Closes: audit item 5.

## Explicitly not in scope

- **Per-slot meshes for the paper doll.** Nine slots need nine material/geometry
  pipelines and the rig has exactly one hand anchor. Separate body of work.
- **`giveItem`.** It POSTs `/inventory/give`, which is `requireAdminApi`-gated and
  answers 404 without `ADMIN_API_TOKEN` and 401 with it. It cannot work for a
  player. Rather than unwedge it, pickup no longer calls it.