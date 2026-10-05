# Inventory Authority — Plan

Status: phases 1, 2 and 4 landed; phase 3 open.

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

### What the review of this phase turned up afterwards

Three of the fixes here were found by reviewing the phase's own diff, and all
three were the same shape: correct data, wrong consequence.

- **A drop must not be a movement blocker.** `_placeLootDrop` registered the drop's
  35 cm box as a dynamic collider, and `_handleInventoryDrop` places it at the
  actor's own position. `isPositionValid` computes `dx = dz = 0` for any candidate
  inside a dynamic box, so dropping an item made every nearby position invalid —
  the player could not walk away until they picked it back up. The client creates
  the drop with no collider at all, so the two disagreed about the same object.
- **A hand-drop must carry the smith roll.** `_handleInventoryDrop` read the row
  for `itemId` and `quantity` only, so a +12 corrupted weapon dropped by hand was
  credited through `givePlain` on pickup and came back as a plain +0. The
  validation now lives in one `sanitizeCreditedItemMetadata` used by both the drop
  read and the drop write.
- **Remote render data is remote.** The drop branch is the first client path that
  feeds wire `renderData.geometry` into `EntityRenderer`, and a client-authored
  `WORLD_OBJECT_PLACE` reaches it verbatim. `segments: 100000` is ~10^10 triangles
  on every client from one packet, and an unbounded `quantity` becomes a
  per-unit allocation loop in `GASBridge.onPickup`. Both are clamped at the branch,
  where the data enters.

The no-collider guarantee in the client branch is now enforced per authority id
rather than asserted: `WorldObjectStore.claim` ignores `serverAuthoritative`, so a
physgun *can* drag a drop, and the resulting update used to add exactly the
collider the spawn branch withholds. The server still permits the grab — that is a
server-side authority question, and it no longer has this side effect.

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

## Phase 3 — the satchel is a server fact  ·  OPEN, and it is not what it looks like

The plan used to read this as "move `ItemInstanceSystem` to the server". Looking at
it properly, that is the wrong shape, and the evidence is worth writing down before
anyone spends a session on it.

**There are two item models, and the server already owns one of them.**

| | `InventoryManager` (server) | `ItemInstanceSystem` (client) |
|---|---|---|
| Item rows | `GridItem[]` with `instanceId`, `gridX/gridY`, `quantity`, `equipped`, `metadata` | `ItemInstance` with a `uuid`, a template id, and a derived ability list |
| Equipment | `equipment: { weapon, armour, helm, … }` | `equip(playerId, uuid, slot)` |
| Ammo | `weaponStates: Map<playerId, WeaponRuntimeState>` with `currentAmmo` / `reserveAmmo` | `consumeAmmo`, `startReload`, `addReserveAmmo` |
| Ability grants | `abilityCooldowns` + `validateAbilityUse` | `getGrantedAbilities` → `GASBridge` |
| Persistence | JSON on disk, per player | nothing — a `Map` in RAM |
| Authority | authoritative, synced, migrated | client-local |

So this phase is **not** "port a data structure up". It is: *decide which of two
competing item models is the authority, and derive or delete the other.* The repo's
own rule — one source of truth per concern, a second one is a bug — already answers
it: the grid wins, and the GAS instance system becomes a projection of it.

**Why that is more than wiring.** The client system is not vestigial: it is what
currently grants abilities, runs ammo and reload, and feeds `GASBridge.onPickup`.
Every one of those is combat authority, so the work is:

1. The server's `weaponStates` has to become the ammo authority end to end —
   `consumeAmmo`, reload timing, and the reserve split are currently decided on the
   client and only *mirrored* into snapshots.
2. `getGrantedAbilities` has to be derived from the server's `equipment` map rather
   than from an instance list, which means the server has to know which abilities a
   template grants. That is a contract addition, not a move.
3. `GASBridge.onPickup`'s per-unit `createInstance` loop — the one my quantity clamp
   exists to bound — becomes a projection instead of an allocation.
4. `InventoryGridUI`'s equip path already goes through the grid; it has to stop
   consulting the instance system for the grant map.
5. Only then can `ItemInstanceSystem` be deleted rather than merely trusted, which is
   the only outcome that actually removes the second source of truth.

**The order matters and the first step is a decision, not a code change:** write down
which system owns abilities, and get that agreed before anything moves. A half-moved
satchel is worse than the current honest split — it would have the grid and the
instance system both answering "what is this player carrying", which is the exact
failure this whole plan exists to end.

**Do not do this in the same pass as anything else.** It touches combat authority,
the contract, and the client's GAS path at once.

`EQUIP_ITEM` / `UNEQUIP_ITEM` reach `LegacySessionActions.executeLegacySessionAction`
and fall through a `default: break`. The satchel is a different store from the
grid (`ItemInstanceSystem`, not `InventoryGridManager`), so this needs the server to
model satchel equipment at all — it is not a routing fix.

Closes: audit item 4.

## Phase 4 — toolbar pins persist  ·  LANDED

`toolbarPins` is now a field on the inventory document, server-owned and persisted
with the grid it points into. On reconnect the toolbar reads the map out of the
sync instead of refilling slots in bag order.

Closes: audit item 5.

**The whole map, not a delta.** The toolbar owns the arrangement while the player
drags it and knows the complete state, and "unpin everything" has no expression as a
single-pin message — which is why there is no `instanceId: null` verb on either
side, and why the answer rides on the ordinary `INVENTORY_SYNC` rather than a new
message type. The pins ARE part of the document now; a second channel carrying them
would be a second source of truth for one fact.

**Two validators, deliberately symmetric.** `normalizeToolbarPins` +
`pruneToolbarPinsToOwnedItems` exist on both sides with the same three refusals: a
slot key that is not a slot index, a value that is not an instance id, and an
instance claimed by two slots (the toolbar cannot draw that, and it deletes the old
entry when pinning, so the lower slot wins on both). Duplicated rather than shared
because the client cannot import server code, and the alternative — trusting what
arrives and letting the UI sort it out — is how a pin naming nothing ends up in a
slot the player cannot clear.

**The optimistic write goes into the DOCUMENT, not into the toolbar.** This one is
easy to get wrong and was: `_syncFromInventory` adopts `inv.toolbarPins`, so a pin
written only into `pinnedSlotInstanceIds` was wiped by the very re-sync that
`assignInstanceToSlot` triggers — set it, read it back, gone. `assignInstanceToSlot`
now writes through `InventoryGridManager.sendToolbarPins`, so the toolbar's map and
the document cannot disagree. An `onPinsChanged` callback was the first attempt and
was worse: it made the toolbar's own consistency depend on whether the caller had
remembered to wire it.

**Held until the server echoes, not until the next sync.** Syncs also arrive for
unrelated reasons — a kill reward fires on every frontier mob — so "take the first
one" would revert the drag almost every time. `_handleToolbarPins` answers
synchronously, so the agreeing sync does arrive, and that is the one being waited
for. A sync that DISAGREES is the server filtering the map, and it is warned about
once per pin episode rather than accepted; the pin drops for good at the next
reload, which is the same authority model every optimistic field in that manager
already uses.

A send that does not leave clears the pending map rather than keeping it. The pins
stay in the local document — the arrangement is correct for this session and there
is nothing better to fall back to — but the client stops believing the server owes
it an echo.

## Open: two archetype systems, and the half that is still lobby-driven

Reported from play: hosting from the character-select screen, then entering the
session, the player ends up on the frontier's archetype content rather than the sheet
they built — and it changes further when an item is moved in the inventory.

Both halves of that are visible in the code, and one of them is already documented as
unfinished. The map, for whoever is working in there:

**The two systems.**

| | Player's own sheet | Lobby archetype |
|---|---|---|
| Written by | `AureliaCharacterSelect` → `player.local.archetype`, `players.local.archetype`, **and** `lobby.localPlayer.archetype` | same call, all three paths |
| Reaches | **STATS** — `loadFrontierCharacterProfile()` → `applyProfileToSpawnLoadout` | **APPEARANCE** — `cloneTropicalHorrorAppearance` is still driven by the lobby's `archetypeId` |
| Server | `resolveAuthoritativeCharacter` from `@shared/contracts` | not sent; travels on the join payload |

The character-select writes all three paths, so `lobby.localPlayer.archetype` is **not**
a second authority — it is where the player's own choice is stored. Reading it as "the
lobby's answer" is the mistake that makes this look like a lobby-wins bug. It is not.

**What is genuinely unfinished** is in `bootstrapClientRuntime.ts`, in the comment
above the loadout resolver:

> Appearance is deliberately NOT derived here. `cloneTropicalHorrorAppearance` is
> still driven by the lobby's `archetypeId` … Until then, dropping it would reset
> everyone's avatar for no reason.

So appearance and stats come from **two different decisions**, and the UI consolidation
that was supposed to merge them is not done. That is the seam. The consequence is
predictable: a decision made on the appearance path survives a session, and any code
that re-derives the loadout from the sheet will land the player on the frontier's kit
while the avatar still reflects the sheet's look — or the reverse, depending on which
listener ran last.

**The rule to preserve when it is fixed:** appearance and stats are two decisions, so
they need two explicit inputs — not one function that quietly prefers whichever it
reads first. `mergeSpawnLoadoutWithArchetype` was deleted for exactly that shape (it
overwrote nine of thirteen fields and ran last, so the loser won), and re-introducing a
single merged writer would bring it back with a different name.

**Not yet localised:** what reacts to an *inventory move*. `InventoryGridManager.moveItem`
writes only `gridX/gridY` and sends; the loadout is rewritten by a listener on `_notify()`.
Which listener has not been identified, and guessing has already cost three wrong
answers here — it is `WeaponSystem`'s `INVENTORY_READY` bridge, `GASBridge`'s
ability-grant path, or the toolbar. It needs a browser and a bisect, not a reading.

## Explicitly not in scope

- **Per-slot meshes for the paper doll.** Nine slots need nine material/geometry
  pipelines and the rig has exactly one hand anchor. Separate body of work.
- **`giveItem`.** It POSTs `/inventory/give`, which is `requireAdminApi`-gated and
  answers 404 without `ADMIN_API_TOKEN` and 401 with it. It cannot work for a
  player. Rather than unwedge it, pickup no longer calls it.