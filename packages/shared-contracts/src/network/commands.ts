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
  /**
   * The character class from `frontier-archetypes.ts`, and the attribute points
   * spent on it.
   *
   * NOT named `archetypeId`, which is already taken two lines above by the
   * TropicalHorror id — a second, unrelated class system that the lobby still
   * uses. Two live fields with one name is exactly how they drifted apart.
   *
   * The server accepts POINT TOTALS, never derived stats. Every
   * point-to-stat conversion happens server-side from the shared table, so a
   * client can spend its points differently but cannot inflate a single number.
   * That is why falling back to a default sheet on invalid input is safe here
   * and would not be safe if the payload carried health or damage.
   */
  frontierArchetypeId?: string | null;
  allocation?: unknown;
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
  /** See {@link HostGameCommand.frontierArchetypeId} — same rationale. */
  frontierArchetypeId?: string | null;
  allocation?: unknown;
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
  ts: number;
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

export interface InventoryEquipMessage {
  type: 'INVENTORY_EQUIP';
  instanceId: string;
  slot?: 'weapon' | 'armor';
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
  | InventoryMoveMessage
  | InventoryEquipMessage
  | InventoryDropMessage
  | PlayerFireCommand
  | PlayerReloadCommand
  | WeaponSwitchCommand;

export type ClientToServerMessageType = ClientToServerMessage['type'];