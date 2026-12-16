import type { EquipmentSlot } from '../gameplay/equipment';
import type { PartyCommand } from '../gameplay/party';
import type { ProtocolVersion } from './capabilities';

export type ClientActionType =
  | 'LOBBY_READY'
  | 'LOBBY_MAP'
  | 'LOBBY_MODE'
  | 'LOBBY_SETTINGS'
  | 'MAP_VOTE'
  | 'LOBBY_FORCE_START'
  | 'LOBBY_ARCHETYPE'
  | 'PLAYER_APPEARANCE'
  | 'RESPAWN_REQUEST'
  | 'WORLD_OBJECT_PLACE'
  | 'WORLD_OBJECT_REMOVE'
  | 'WORLD_OBJECT_UPDATE'
  | 'ABILITY_STATE_SYNC'
  | 'INVENTORY_STATE_SYNC'
  | 'ATTRIBUTE_STATE_SYNC'
  | 'PLAYER_DAMAGE'
  | 'PLAYER_MODE_CHANGE'
  | string;

export interface HostGameCommand {
  type: 'HOST_GAME';
  playerId?: string;
  name?: string;
  settings?: unknown;
  appearance?: unknown;
  archetypeId?: string | null;
  /** Wire protocol version the client speaks. Mismatch is rejected loudly server-side. */
  protocolVersion?: ProtocolVersion;
  /**
   * WHICH CHARACTER this player is joining as.
   *
   * A POINTER, not a sheet. It used to be `frontierArchetypeId` + `allocation` sent as the
   * sheet itself, which made the sheet per-browser: the same account had a different character
   * on another machine, the server stored nothing, `hardcore`/`jobId`/`gender` had no field to
   * travel in at all, and a restart lost the sheet along with the `usr_` id it was filed under.
   *
   * THE SERVER DOES NOT TRUST IT, and the field is here for diagnostics rather than authority:
   * the sheet is looked up by the identity the handshake resolved, so a client that sends
   * somebody else's id gets their own character back and a log line. That is deliberate —
   * `findById(msg.characterId)` would let any player spawn wearing any other player's spent
   * points and permadeath flag. See `resolveOwnedCharacterForJoin`.
   *
   * A client that has not called `POST /characters` yet sends nothing and gets the archetype's
   * own base sheet, which is what an unreadable sheet already produced.
   */
  characterId?: string | null;
  protocol?: Record<string, unknown>;
}

export interface PlayerJoinCommand {
  type: 'PLAYER_JOIN';
  playerId?: string;
  name?: string;
  roomId?: string;
  allowLateJoin?: boolean;
  appearance?: unknown;
  archetypeId?: string | null;
  /** Wire protocol version the client speaks. Mismatch is rejected loudly server-side. */
  protocolVersion?: ProtocolVersion;
  /** See {@link HostGameCommand.characterId} — same rationale, same lack of authority. */
  characterId?: string | null;
  protocol?: Record<string, unknown>;
}

export interface PlayerInputCommand {
  type: 'PLAYER_INPUT';
  seq: number;
  ts: number;
  input?: unknown;
}

export interface GameplayCommandMessage {
  type: 'GAMEPLAY_COMMAND';
  command: string;
  data: unknown;
}

export interface DevCommandMessage {
  type: 'DEV_COMMAND';
  command: string;
  data?: unknown;
}

export interface FullSyncRequestMessage {
  type: 'FULL_SYNC_REQ';
}

export interface ActionCommandMessage {
  type: 'ACTION';
  action: ClientActionType;
  data: unknown;
}

export interface PingCommandMessage {
  type: 'PING';
  /**
   * The client's own clock reading, echoed back untouched in the PONG so the
   * client can compute its RTT in its own clock domain. The server must not
   * subtract this from its own clock: the client's domain is the deterministic
   * sim clock once the determinism shim is installed and the wall clock before
   * that, so a cross-domain subtraction measures the shim state, not a round
   * trip (a shimmed host displayed the raw epoch as its lobby ping).
   */
  ts: number;
  /**
   * The RTT the client measured from the previous PONG echo, in milliseconds.
   * The server records this as the lobby ping; it never derives one from `ts`.
   * Absent on the first PING, before any PONG has arrived — the server then
   * reports 0 rather than inventing a number.
   */
  rtt?: number;
}

export interface InventoryRequestMessage {
  type: 'INVENTORY_REQUEST';
}

export interface InventoryMoveMessage {
  type: 'INVENTORY_MOVE';
  instanceId: string;
  toX: number;
  toY: number;
}

/** E25: request a one-time easter-egg claim (server-authoritative). */
export interface DiscoverEggMessage {
  type: 'DISCOVER_EGG';
  eggId: string;
}

export interface InventoryEquipMessage {
  type: 'INVENTORY_EQUIP';
  instanceId: string;
  /**
   * Every equipment slot, not just the two legacy ones.
   *
   * This was `'weapon' | 'armor'`, which described a paper doll that has not
   * existed for a long time: the panel has nine slots and every one of them has
   * been sending over REST with the slot named in the JSON body. With the socket
   * path in use, a contract that only admits two of them would have made helm,
   * amulet, belt, boots, gloves and both rings untypeable — and the compiler would
   * have been the only thing standing between the client and the wire, which is
   * backwards.
   *
   * Kept optional because the server substitutes `weapon` for an absent slot
   * rather than rejecting the message, and that fallback is deliberate.
   */
  slot?: EquipmentSlot;
}

export interface InventoryDropMessage {
  type: 'INVENTORY_DROP';
  instanceId: string;
}

export interface PlayerFireCommand {
  type: 'PLAYER_FIRE';
  seq: number;
  ts: number;
  weaponId: string;
  origin: [number, number, number];
  direction: [number, number, number];
  targetEntityId?: string | null;
}

export interface PlayerReloadCommand {
  type: 'PLAYER_RELOAD';
  seq: number;
  weaponId: string;
}

export interface WeaponSwitchCommand {
  type: 'WEAPON_SWITCH';
  weaponId: string;
}

/** The three WebRTC signaling steps the server relays. */
export type VoiceSignalKind = 'offer' | 'answer' | 'candidate';

/**
 * WebRTC signaling relayed through the game WebSocket (voice chat, WO-1).
 *
 * The server does NOT interpret `payload` — it is an opaque JSON string (an
 * RTCSessionDescriptionInit for offer/answer, an RTCIceCandidateInit for
 * candidate) forwarded verbatim to the socket seated at `to`. `to` is the
 * recipient's SESSION player id (the key of the lobby room's players map);
 * the `from` field is stamped by the server from the sending socket and this
 * command deliberately has no `from` field to spoof.
 */
export interface VoiceSignalCommand {
  type: 'VOICE_SIGNAL';
  kind: VoiceSignalKind;
  to: string;
  payload: string;
}

/**
 * Request entry into an instanced dungeon through an authored overworld portal.
 *
 * Explicit MMO topology: persistent/shared overworld -> separate instanced
 * dungeon room/session. The server validates the player's authoritative
 * position/proximity and provisions/transfers to a dungeon instance.
 */
export interface EnterDungeonPortalCommand {
  type: 'ENTER_DUNGEON_PORTAL';
  portalId: string;
  /** Risk entry: ×1.75 gold/loot, seeded CURSED_STORM/ELITE_SURGE modifier. */
  riskMode?: boolean;
}

/** Start (or restart) reviving a downed teammate. Server validates range/state. */
export interface ReviveStartCommand {
  type: 'REVIVE_START';
  targetSessionPlayerId: string;
}

/** Abandon your in-flight revive channel. */
export interface ReviveCancelCommand {
  type: 'REVIVE_CANCEL';
}

/** Give up while DOWNED: respawn now at the zone's respawn point. */
export interface GiveUpRespawnCommand {
  type: 'GIVE_UP_RESPAWN';
}

/** Buy a vendor entry. The server debits gold and grants the item/skills authoritatively. */
export interface VendorBuyCommand {
  type: 'VENDOR_BUY';
  vendorId: string;
  entryId: string;
}

/** Party membership commands, on the same socket as every other client message. */
export interface PartyCommandMessage {
  type: 'PARTY_COMMAND';
  command: PartyCommand;
}

export type ClientToServerMessage =
  | HostGameCommand
  | PlayerJoinCommand
  | PlayerInputCommand
  | GameplayCommandMessage
  | DevCommandMessage
  | FullSyncRequestMessage
  | ActionCommandMessage
  | PingCommandMessage
  | InventoryRequestMessage
  | DiscoverEggMessage
  | InventoryMoveMessage
  | InventoryEquipMessage
  | InventoryDropMessage
  | PlayerFireCommand
  | PlayerReloadCommand
  | WeaponSwitchCommand
  | VoiceSignalCommand
  | EnterDungeonPortalCommand
  | ReviveStartCommand
  | ReviveCancelCommand
  | GiveUpRespawnCommand
  | VendorBuyCommand
  | PartyCommandMessage;

export type ClientToServerMessageType = ClientToServerMessage['type'];