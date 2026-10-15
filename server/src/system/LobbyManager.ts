import { WebSocket } from 'ws';
import {
  type LobbyPlayerState,
  getDefaultSpawnPointsForMap,
  type GameModeId,
  type LobbyRoom,
  type RoomCreateOptions,
} from '../sessionContracts';
import {
  DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID,
  cloneTropicalHorrorArchetypeAppearance,
  resolveTropicalHorrorArchetypeId,
  sanitizeFrontierArchetypeId,
  type TropicalHorrorArchetypeId,
  type FrontierArchetypeId,
} from '@shared/contracts';
import {
  MAX_PLAYERS_PER_PERSISTENT_ROOM,
  MAX_PLAYERS_PER_ROUND_ROOM,
} from './RoomCapacity';

export class LobbyManager {
  private rooms: Map<string, LobbyRoom> = new Map();
  private wsToRoom: Map<WebSocket, string> = new Map();
  private roomCounter = 0;
  private countdownTimers: Map<string, ReturnType<typeof setInterval>> = new Map();
  private onStartFn?: (room: LobbyRoom) => void;

  /** votes[roomId][playerId] = mapId */
  private votes: Map<string, Map<string, string>> = new Map();

  /**
   * Which player created which room, keyed by room id.
   *
   * WHY IT IS HERE AND NOT ON `LobbyRoom`
   * ------------------------------------
   * It could be a field on the room, and a reader will look for it there. It is not,
   * because `hostId` already means something else — it is the CURRENT host, which moves
   * when the host leaves and somebody else is left inside — while this is the creator,
   * which never moves. Two names for one idea would be the `archetypeId` /
   * `frontierArchetypeId` confusion all over again, so the second idea gets its own
   * container instead of a second field that reads like the first one.
   *
   * Scoped to this class for the other reason: a room's owner is bookkeeping this class
   * already owns (it deletes the entry beside every `rooms.delete`), and putting it in
   * `sessionContracts` would make a socket-level concern part of the wire contract.
   *
   * Unbounded in the same way `rooms` is — one entry per room, deleted with it.
   */
  private roomOwners: Map<string, string> = new Map();
  private readonly backendFingerprint: string;

  constructor(backendFingerprint = 'backend-unknown') {
    this.backendFingerprint = backendFingerprint;
  }

  onGameStart(fn: (room: LobbyRoom) => void): void {
    this.onStartFn = fn;
  }

  /**
 * Seat ceilings, and WHICH ceiling applies.
 *
 * BOTH NUMBERS LIVE IN `RoomCapacity`. They used to be literals here, which meant the
 * ceiling existed in two places at once — this file and the answer to "what can this server
 * hold" — and nothing kept them together. A frontier that admits 16 is not a small
 * frontier, it is a lobby with the horizon painted on.
 *
 * Both are ceilings rather than targets: the real limit is what the process can hold, and
 * `RoomCapacity` is the whole story about that.
 */
  private static readonly MAX_PLAYERS_ROUND = MAX_PLAYERS_PER_ROUND_ROOM;
  private static readonly MAX_PLAYERS_PERSISTENT = MAX_PLAYERS_PER_PERSISTENT_ROOM;
  private static readonly MIN_PLAYERS = 2;

  /**
   * A finite integer in `[min, max]`, falling back to `fallback`.
   *
   * `Math.min`/`Math.max` do NOT sanitise: `Math.min(256, NaN)` is `NaN` and
   * `Math.max(2, NaN)` is `NaN`, so a single client sending `maxPlayers: "lots"` as a
   * non-numeric value produces a room whose capacity is `NaN`. That room is not
   * merely oddly sized — `players.size < room.maxPlayers` is `false` for every size, so
   * the room can never be joined and the host's frontier silently does not exist. There
   * was no floor on the input before this, so a non-numeric `maxPlayers` was a room
   * nobody could enter.
   *
   * `Number.isFinite` first because it is the only check that rejects `NaN`; a
   * `Number.isInteger` test alone would pass `NaN` through.
   */
  private static clampSeatCount(value: number | undefined, fallback: number, min: number, max: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.max(min, Math.min(max, Math.floor(value)));
  }

  createRoom(options: RoomCreateOptions = {}): LobbyRoom {
    const id = `lobby_${++this.roomCounter}`;
    const persistent = options.persistent === true;
    const maxPlayersCeiling = persistent
      ? LobbyManager.MAX_PLAYERS_PERSISTENT
      : LobbyManager.MAX_PLAYERS_ROUND;
    const maxPlayers = LobbyManager.clampSeatCount(
      options.maxPlayers,
      Math.min(8, maxPlayersCeiling),
      LobbyManager.MIN_PLAYERS,
      maxPlayersCeiling,
    );
    const room: LobbyRoom = {
      id,
      name: options.name?.trim() || `Server ${id}`,
      players: new Map(),
      selectedMap: options.map ?? 'map_default',
      selectedMode: options.mode ?? 'ffa',
      status: 'waiting',
      countdown: -1,
      hostId: '',
      maxPlayers,
      // The clamps below stay exactly as they were for a round room, and are deliberately
      // NOT consulted for `killLimit`/`roundDurationSec` on a persistent one. Nothing reads
      // either value when `persistent` is set — `advanceActiveRoundClock` and
      // `hasReachedKillLimit` both short-circuit — so clamping them would only be
      // arithmetic with no consumer. They are still normalised to something in range so a
      // round-based client connecting to a persistent room cannot render a nonsense one.
      killLimit: Math.max(1, Math.min(100, options.killLimit ?? 10)),
      roundDurationSec: Math.max(30, Math.min(1800, options.roundDurationSec ?? 180)),
      persistent,
      spawnPoints: options.spawnPoints && options.spawnPoints.length > 0
        ? options.spawnPoints.map((point) => ({ ...point }))
        : getDefaultSpawnPointsForMap(options.map ?? 'map_default'),
      stagedWorldObjects: new Map(),
       // Uses the SAME `maxPlayers` the room was built with, rather than re-clamping
      // `options.maxPlayers` against the round ceiling. It used to re-derive the clamp
      // inline, so a persistent room's bot budget would have been computed from a
      // 16-player ceiling the room does not use — a second copy of the same ceiling
      // drifting from the first.
      botCount: Math.max(0, Math.min(15, Math.min(
        LobbyManager.clampSeatCount(options.botCount, 0, 0, Number.MAX_SAFE_INTEGER),
        Math.max(0, maxPlayers - 1),
      ))),
    };

    this.rooms.set(id, room);
    this.votes.set(id, new Map());
    return room;
  }

  /**
   * Create a room for `ownerId` — or hand back the one they already own.
   *
   * THE WHOLE POINT IS THAT `HOST_GAME` USED TO CALL `createRoom` UNCONDITIONALLY, and
   * a persistent room is never deleted (`leaveRoom` and `pruneDisconnectedRooms` both
   * exempt it). Those two facts together mean every press of "host" added one more entry
   * to `/servers` forever: the browser list grew a dead lobby per host session, and
   * because the room id changed each time, the world saved under the old id
   * (`server/data/worlds/lobby_N.json`, keyed by room id) could never be loaded again.
   * Hosting twice meant two rooms, two orphaned worlds, and the player starting fresh in
   * the one they did not want.
   *
   * So a host gets THEIR room back: same id, so `restoreFrontierWorld` finds the world
   * they left, and one browser entry instead of one per session.
   *
   * REUSE IS NARROW ON PURPOSE — persistent, empty, same map, same owner:
   *
   *   · `persistent !== true` → a round is a fresh match by definition; an arena that
   *     came back with the previous round's score would be a bug, not a feature.
   *   · not empty → somebody is playing in there. Creating a second room for the owner
   *     is the old behaviour and it is the right one: their friends' room is not theirs
   *     to take over.
   *   · same map → the world saved under this id belongs to this map. Handing a
   *     frontier's id to a host who asked for `forest_arena` would restore a jungle into
   *     an arena.
   *   · same owner → the room is somebody else's world. Guest ids are derived from
   *     address + user agent and `usr_…` from the account, so this is stable across
   *     reconnects (see `resolvePlayerIdForConnection`).
   *
   * `pruneDisconnectedRooms` runs first for the reason it runs everywhere: a socket that
   * died without a close event leaves a ghost player entry, and a ghost making the room
   * look occupied is exactly how a host ends up minting a new room anyway.
   */
  createRoomForOwner(options: RoomCreateOptions = {}, ownerId = ''): LobbyRoom {
    this.pruneDisconnectedRooms();

    if (options.persistent === true && ownerId) {
      const requestedMap = options.map ?? 'map_default';
      for (const room of this.rooms.values()) {
        if (!room.persistent || room.players.size > 0) continue;
        if (room.selectedMap !== requestedMap) continue;
        if (this.roomOwners.get(room.id) !== ownerId) continue;

        this._reviveOwnedRoom(room, options);
        console.log(`[Lobby] ${ownerId} resumed their own room ${room.id} (${room.selectedMap}) instead of creating a new one`);
        return room;
      }
    }

    const room = this.createRoom(options);
    if (ownerId) {
      this.roomOwners.set(room.id, ownerId);
    }
    return room;
  }

  /**
   * Put an owned room back into "a lobby somebody just opened" shape.
   *
   * NOT `createRoom` again on the same id — that would reset the fields which are the
   * point of reusing it (`spawnPoints`, `stagedWorldObjects`, the world the id stands
   * for). Only the knobs a host chooses when they host are re-applied, and they are
   * re-applied with the SAME clamps `createRoom` uses, because a room whose settings are
   * clamped on the way in and unclamped on the way back in is a room with two rulesets.
   *
   * `status` is forced to `waiting` rather than left alone. This is the case that made
   * reuse a correctness question instead of a convenience: a persistent room whose match
   * started keeps `in_game` forever (that is deliberate — it is what tells a late joiner
   * the world is live), and `joinRoom` REFUSES an `in_game` room. Resuming your own
   * frontier would therefore have produced `ERROR: Failed to host room`. The caller stops
   * the still-running world session for this id; here the room becomes a lobby again, and
   * the match start restores the world from its snapshot under the same id.
   *
   * Votes are dropped for the same reason: they belong to the lobby that cast them, and
   * a stale map vote tallied at the next start would silently move a room to a map its
   * new players never chose.
   */
  private _reviveOwnedRoom(room: LobbyRoom, options: RoomCreateOptions): void {
    // Clears any live countdown timer first. Its own status rule ("keep `in_game` for a
    // persistent room") is the rule being overridden below, so it must run before the
    // write rather than after.
    this._cancelCountdown(room);
    room.status = 'waiting';
    room.countdown = -1;
    this.votes.set(room.id, new Map());

    if (typeof options.name === 'string' && options.name.trim()) {
      room.name = options.name.trim();
    }
    if (options.mode) {
      room.selectedMode = options.mode;
    }
    if (typeof options.maxPlayers === 'number') {
      room.maxPlayers = LobbyManager.clampSeatCount(
        options.maxPlayers,
        room.maxPlayers,
        LobbyManager.MIN_PLAYERS,
        room.persistent ? LobbyManager.MAX_PLAYERS_PERSISTENT : LobbyManager.MAX_PLAYERS_ROUND,
      );
    }
    if (typeof options.killLimit === 'number') {
      room.killLimit = Math.max(1, Math.min(100, options.killLimit));
    }
    if (typeof options.roundDurationSec === 'number') {
      room.roundDurationSec = Math.max(30, Math.min(1800, options.roundDurationSec));
    }
    // Same expression `createRoom` uses, with `players.size` in the seat the literal had
    // to hardcode as `maxPlayers - 1` because a new room is always empty. A revived room
    // is empty too — the reuse test required it — so the two agree, and they agree by
    // being the same formula rather than by two formulas that happen to match.
    room.botCount = Math.max(0, Math.min(15, Math.min(
      LobbyManager.clampSeatCount(options.botCount, 0, 0, Number.MAX_SAFE_INTEGER),
      Math.max(0, room.maxPlayers - room.players.size),
    )));
  }

  getOrCreateRoom(defaultMap: string, defaultMode: GameModeId): LobbyRoom {
    this.pruneDisconnectedRooms();
    for (const room of this.rooms.values()) {
      if (room.status === 'waiting' && room.players.size + room.botCount < room.maxPlayers) {
        return room;
      }
    }

    return this.createRoom({ map: defaultMap, mode: defaultMode });
  }

  getRoom(roomId: string): LobbyRoom | undefined {
    this.pruneDisconnectedRooms();
    return this.rooms.get(roomId);
  }

joinRoom(
    ws: WebSocket,
    roomId: string,
    playerId: string,
    playerName: string,
    appearance?: Record<string, unknown> | null,
    archetypeId?: TropicalHorrorArchetypeId | null,
    frontierArchetypeId?: FrontierArchetypeId | string | null,
    allocation?: unknown,
    accountId?: string,
  ): boolean {
    const room = this.rooms.get(roomId);
    if (!room || room.status === 'in_game' || room.players.size + room.botCount >= room.maxPlayers) return false;

    const isHost = room.players.size === 0;
    const resolvedArchetypeId = resolveTropicalHorrorArchetypeId(archetypeId) ?? DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID;
    room.players.set(playerId, {
      id: playerId,
      accountId: accountId ?? playerId,
      name: playerName,
      ping: 0,
      ready: false,
      isHost,
      ws,
      appearance: appearance ? { ...appearance } : { ...cloneTropicalHorrorArchetypeAppearance(resolvedArchetypeId) },
      archetypeId: resolvedArchetypeId,
      frontierArchetypeId,
      allocation,
    });
    if (isHost) room.hostId = playerId;

    this.wsToRoom.set(ws, roomId);
    this._broadcastLobbyState(room);
    return true;
  }

  leaveRoom(ws: WebSocket): void {
    const roomId = this.wsToRoom.get(ws);
    if (!roomId) return;

    const room = this.rooms.get(roomId);
    if (!room) return;

    this.wsToRoom.delete(ws);
    for (const [id, player] of room.players) {
      if (player.ws === ws) {
        room.players.delete(id);
        break;
      }
    }

    if (room.hostId && !room.players.has(room.hostId) && room.players.size > 0) {
      const newHost = room.players.values().next().value;
      if (newHost) {
        newHost.isHost = true;
        room.hostId = newHost.id;
      }
    }

    if (room.players.size === 0) {
      this._cancelCountdown(room);
      // A persistent frontier KEEPS ITS ROOM. Not just its session.
      //
      // This is the other half of "the world persists", and without it the room record is
      // gone the moment the last player disconnects, so the late-join path in the
      // connection handler (`candidate.status === 'in_game'`) can never be true again:
      // there is no candidate. A host who stepped away for five minutes would find their
      // frontier missing from the browser and could only make a new, empty one — which is
      // the "does it work for my friends" failure this whole feature exists to remove.
      //
      // It also keeps `status: 'in_game'`, which is what tells a joiner this is a live
      // world to walk into rather than a lobby to queue in. A persistent room that fell
      // back to `waiting` would put every returning player in a pre-game lobby with no way
      // to start.
      if (!room.persistent) {
        this.rooms.delete(roomId);
        this.votes.delete(roomId);
        this.roomOwners.delete(roomId);
      }
      this._broadcastLobbyState(room);
    } else {
      this._broadcastLobbyState(room);
    }
  }

  handleLobbyAction(ws: WebSocket, action: string, data: Record<string, unknown>): void {
    const roomId = this.wsToRoom.get(ws);
    if (!roomId) return;

    const room = this.rooms.get(roomId);
    if (!room) return;

    let actor: LobbyPlayerState | undefined;
    for (const player of room.players.values()) {
      if (player.ws === ws) {
        actor = player;
        break;
      }
    }

    switch (action) {
      case 'LOBBY_READY':
        if (actor) actor.ready = !!data.ready;
        this._checkAllReady(room);
        break;
      case 'LOBBY_FORCE_START':
        if (actor?.isHost && room.status === 'waiting') {
          this._startCountdown(room, 0);
        }
        break;
      case 'LOBBY_MAP':
        if (actor?.isHost && typeof data.mapId === 'string') {
          room.selectedMap = data.mapId;
          room.spawnPoints = getDefaultSpawnPointsForMap(room.selectedMap);
          room.stagedWorldObjects.clear();
        }
        break;
      case 'LOBBY_MODE':
        if (actor?.isHost && (data.mode === 'ffa' || data.mode === 'horde' || data.mode === 'drift_bomb' || data.mode === 'rts' || data.mode === 'aurelia_frontier')) {
          room.selectedMode = data.mode;
        }
        break;
      case 'LOBBY_TEAM':
        if (actor && typeof data.team === 'string' && (room.selectedMode === 'rts' || room.selectedMode === 'drift_bomb')) {
          const team = data.team as 'attacker' | 'defender' | 'vampire' | 'human';
          if (team === 'attacker' || team === 'defender' || team === 'vampire' || team === 'human') {
            actor.team = team;
          }
        }
        break;
      case 'LOBBY_SETTINGS':
        if (actor?.isHost) {
          if (typeof data.name === 'string' && data.name.trim()) room.name = data.name.trim();
          if (typeof data.killLimit === 'number') room.killLimit = Math.max(1, Math.min(100, data.killLimit));
          if (typeof data.roundDurationSec === 'number') room.roundDurationSec = Math.max(30, Math.min(1800, data.roundDurationSec));
           if (typeof data.maxPlayers === 'number') {
             room.maxPlayers = Math.max(2, Math.min(16, data.maxPlayers));
             room.botCount = Math.min(room.botCount, Math.max(0, room.maxPlayers - room.players.size));
           }
        }
        break;
      case 'LOBBY_ARCHETYPE': {
        // Two class systems on one lobby action. Each half is applied ONLY when
        // the action actually carries it, because the picker may send just one:
        // writing `undefined` over a stored value here would silently discard
        // the choice the player made in the other sheet. A resolver returning
        // null is not a "keep what you had" — it is a fallthrough, and the two
        // must not be confused.
        const nextArchetypeId = resolveTropicalHorrorArchetypeId(data.archetypeId);
        const nextFrontierArchetypeId = data.frontierArchetypeId !== undefined
          ? sanitizeFrontierArchetypeId(data.frontierArchetypeId)
          : null;
        const hasFrontierArchetype = data.frontierArchetypeId !== undefined;
        if (actor && nextArchetypeId) {
          actor.archetypeId = nextArchetypeId;
          // Keep appearance in sync so syncJoinedPlayerState broadcasts the right
          // visual to any player who joins after the archetype switch.
          actor.appearance = { ...cloneTropicalHorrorArchetypeAppearance(nextArchetypeId) };
        }
        if (actor && hasFrontierArchetype) {
          // Stored RESOLVED, or null when the action carried an id this server
          // does not know: a rejected value has to overwrite the old one, or a
          // player could keep a class they no longer chose.
          actor.frontierArchetypeId = nextFrontierArchetypeId;
        }
        if (actor && 'allocation' in data) {
          actor.allocation = data.allocation;
        }
        break;
      }
      case 'MAP_VOTE': {
        if (typeof data.mapId === 'string' && data.mapId.trim()) {
          const roomVotes = this.votes.get(roomId);
          if (roomVotes && actor) {
            roomVotes.set(actor.id, data.mapId);
          }
        }
        break;
      }
      default:
        break;
    }

    this._broadcastLobbyState(room);
  }

  updatePing(ws: WebSocket, ping: number): void {
    const roomId = this.wsToRoom.get(ws);
    if (!roomId) return;

    const room = this.rooms.get(roomId);
    if (!room) return;

    for (const player of room.players.values()) {
      if (player.ws === ws) {
        player.ping = ping;
        break;
      }
    }
  }

  getRoomForWs(ws: WebSocket): LobbyRoom | undefined {
    const id = this.wsToRoom.get(ws);
    return id ? this.rooms.get(id) : undefined;
  }

  listRooms(): LobbyRoom[] {
    this.pruneDisconnectedRooms();
    return Array.from(this.rooms.values());
  }

  broadcastRoomState(roomId: string): boolean {
    this.pruneDisconnectedRooms();
    const room = this.rooms.get(roomId);
    if (!room) {
      return false;
    }
    this._broadcastLobbyState(room);
    return true;
  }

  pruneDisconnectedRooms(): void {
    for (const [roomId, room] of this.rooms.entries()) {
      for (const [playerId, player] of room.players.entries()) {
        if (player.ws.readyState === WebSocket.OPEN) {
          continue;
        }

        room.players.delete(playerId);
        this.wsToRoom.delete(player.ws);
      }

      if (room.hostId && !room.players.has(room.hostId) && room.players.size > 0) {
        const newHost = room.players.values().next().value;
        if (newHost) {
          newHost.isHost = true;
          room.hostId = newHost.id;
        }
      }

      if (room.players.size > 0) {
        continue;
      }

      this._cancelCountdown(room);
      // THE SECOND DELETION PATH, and the reason `leaveRoom` alone was not enough.
      //
      // This pruner exists because a dropped socket is not a `close` event: `leaveRoom`
      // only runs when the connection handler sees one, so a client whose network died
      // without a FIN stayed in a room forever and the browser listed ghosts. Hence a
      // sweep driven by `readyState`.
      //
      // A persistent frontier is exempt for the same reason it is exempt in `leaveRoom`:
      // it is a place, and an empty place is still a place. It also is the path that MATTERS
      // for the "my friends all disconnected" case, because that is a socket drop rather
      // than a clean leave — so without this exemption the room survived a tidy shutdown
      // and vanished the first time somebody lost wifi.
      //
      // The cost is a room that occupies memory forever — and its world keeps ticking
      // with it, because nothing stops it. The intended bound,
      // `PERSISTENT_WORLD_IDLE_UNLOAD_MS`, is read by NO production code: it is a value
      // waiting for a session-level idle sweep, not an enforcement. Anyone trusting this
      // comment five minutes ago would have believed empty frontiers stop costing after
      // six hours; they do not, until the process recycles them.
      //
      // Whoever wires that sweep should do it where sessions are stopped
      // (`GameSession.stop()`), not here. This pruner answers "is this room empty", and a
      // socket sweep that also unloads worlds would turn a two-line rule into a lifecycle
      // policy in the one function nobody expects it from.
      //
      // The record outliving the tick is right either way: a frontier you come back to
      // tomorrow must still be listed, which is what the exemption below protects.
      if (room.persistent) {
        continue;
      }
      this.rooms.delete(roomId);
      this.votes.delete(roomId);
      this.roomOwners.delete(roomId);
    }
  }

  private _checkAllReady(room: LobbyRoom): void {
    if (room.players.size < 1) return;

    const allReady = Array.from(room.players.values()).every((player) => player.ready);
    if (allReady && room.status === 'waiting') {
      this._startCountdown(room);
    } else if (!allReady && room.status === 'countdown') {
      this._cancelCountdown(room);
      this._broadcastLobbyState(room);
    }
  }

  private _startCountdown(room: LobbyRoom, seconds = 3): void {
    room.status = 'countdown';
    room.countdown = seconds;
    this._broadcastLobbyState(room);

    const timer = setInterval(() => {
      room.countdown -= 1;
      this._broadcastLobbyState(room);

      if (room.countdown <= 0) {
        clearInterval(timer);
        this.countdownTimers.delete(room.id);
        room.status = 'in_game';
        room.countdown = -1;

        const roomVotes = this.votes.get(room.id);
        if (roomVotes && roomVotes.size > 0) {
          const tallies: Record<string, number> = {};
          for (const mapId of roomVotes.values()) {
            tallies[mapId] = (tallies[mapId] ?? 0) + 1;
          }
          const winner = Object.entries(tallies).sort((a, b) => b[1] - a[1])[0];
          if (winner) {
            room.selectedMap = winner[0];
            room.spawnPoints = getDefaultSpawnPointsForMap(room.selectedMap);
          }
          roomVotes.clear();
        }

        this._broadcastLobbyState(room);
        this.onStartFn?.(room);
      }
    }, 1000);

    this.countdownTimers.set(room.id, timer);
  }

  private _cancelCountdown(room: LobbyRoom): void {
    const timer = this.countdownTimers.get(room.id);
    if (timer) {
      clearInterval(timer);
      this.countdownTimers.delete(room.id);
    }
    // A persistent frontier that is ALREADY RUNNING keeps its status.
    //
    // This runs when the last player leaves, and it unconditionally reset the room to
    // `waiting` — which is right for a lobby whose match never started and wrong for a
    // world that has been running for hours. A knocked-back frontier fails the late-join
    // test in the connection handler (`candidate.status === 'in_game'`), so the host's
    // friends would arrive in a pre-match lobby with no way to start the match they
    // travelled to join, and the world they were told was live would be unreachable.
    //
    // The status is only reset when it is a pre-match status. `countdown` is always
    // cleared, because a countdown whose room has emptied is meaningless either way.
    if (!room.persistent || room.status !== 'in_game') {
      room.status = 'waiting';
    }
    room.countdown = -1;
  }

  private _broadcastLobbyState(room: LobbyRoom): void {
    const roomVotes = this.votes.get(room.id);
    const voteTallies: Record<string, number> = {};
    if (roomVotes) {
      for (const mapId of roomVotes.values()) {
        voteTallies[mapId] = (voteTallies[mapId] ?? 0) + 1;
      }
    }

    const botPlayers = Array.from({ length: room.botCount }, (_, index) => ({
      id: `bot_${room.id}_${index + 1}`,
      name: `BOT ${index + 1}`,
      ping: 0,
      ready: true,
      isHost: false,
      isBot: true,
      archetypeId: DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID,
    }));

    const payload = JSON.stringify({
      type: 'LOBBY_UPDATE',
      lobby: {
        roomId: room.id,
        roomName: room.name,
        backendFingerprint: this.backendFingerprint,
        players: [
          ...Array.from(room.players.values()).map(({ ws: _ws, ...rest }) => rest),
          ...botPlayers,
        ],
        selectedMap: room.selectedMap,
        selectedMode: room.selectedMode,
        status: room.status,
        countdown: room.countdown,
        killLimit: room.killLimit,
        roundDurationSec: room.roundDurationSec,
        maxPlayers: room.maxPlayers,
        // Travels so a client can render "PERSISTENT" and skip its countdown. A client
        // that ignores it keeps working; it only shows a timer for a world that has none.
        persistent: room.persistent,
        votes: voteTallies,
      },
    });

    for (const player of room.players.values()) {
      if (player.ws.readyState === WebSocket.OPEN) {
        player.ws.send(payload);
      }
    }
  }

  /** Admin: stop all lobbies and clear non-persistent rooms; reset persistent ones. */
  adminRestartLobbies(): { clearedRooms: number } {
    let clearedRooms = 0;
    for (const [roomId, room] of this.rooms.entries()) {
      if (!room.persistent) {
        this.rooms.delete(roomId);
        this.votes.delete(roomId);
        this.roomOwners.delete(roomId);
        clearedRooms++;
      } else {
        room.status = 'waiting';
        room.countdown = -1;
        room.players.clear();
        room.hostId = '';
        this.votes.set(roomId, new Map());
      }
    }
    return { clearedRooms };
  }
}