/**
 * ChatSystem — server-side chat handling, persistence, and channel gating.
 *
 * Receives chat intents from clients, validates them, persists to JSONL, and
 * broadcasts to the right recipients:
 *   - global / LFG: all players in the session
 *   - local / say: only players within CHAT_LOCAL_RANGE_M (64 m AOI)
 *   - system: server-generated messages, all players
 *
 * SLASH COMMANDS ARE RESOLVED HERE, not on the client. `/me` is an emote: it
 * becomes a `local` message with `kind: 'emote'` regardless of which channel
 * button the sender had selected. The parse itself is
 * `parseChatCommand` in shared contracts, so the client and the server read one
 * definition of what the command means — but only the server gets to act on it,
 * because a client that picks its own channel is a client that can post an
 * emote to global.
 *
 * Layer: server gameplay. Imports from @shared/contracts only.
 */

import { WebSocket } from 'ws';
import type { Vec3 } from '../sessionContracts';
import type { PlayerState } from '../core/GameSession';
import {
  appendChatMessage,
  readLastNMessages,
  ensureChatHistoryDir,
} from './ChatPersistence';
import {
  ChatMessage,
  ChatChannel,
  ChatMessageKind,
  CHAT_HISTORY_SYNC,
  CHAT_INITIAL_SYNC_COUNT,
  CHAT_LOCAL_RANGE_M,
  htmlEscape,
  isChatChannel,
  AVATAR_DURATIONS_MS,
  type AvatarEmoteId,
  type AvatarStatusKind,
  AVATAR_STATUS_DURATIONS_MS,
  AVATAR_STATUS_MESSAGE,
  formatAvatarStatus,
  parseAvatarEmoteCommand,
  parseAvatarStatusCommand,
  parseChatCommand,
  RP_CHAT_RANGES_M,
  isRPChatChannel,
  isEmoteId,
  type RPChatChannel,
} from '@shared/contracts';

interface ChatSystemDeps {
  players: Map<string, PlayerState>;
  broadcastAll: (message: unknown) => void;
  sendTo: (ws: WebSocket, message: unknown) => void;
  broadcastOthers: (excludePlayerId: string, message: unknown) => void;
  getPlayerPosition: (playerId: string) => Vec3 | undefined;
  /**
   * Persistent RP emote state (`EmoteId` vocabulary). Called for `/sit`-style
   * avatar commands that have an RP equivalent and for every `rp_emote_set`.
   * The session owns the state (it replicates in the snapshot); chat only
   * reports the intent — same split as ownership elsewhere.
   */
  onPlayerEmote?: (playerId: string, emoteId: string) => void;
  /** Party roster by SESSION player id; null = not in a party. */
  getPartyMemberIds?: (playerId: string) => readonly string[] | null;
  /** Raid roster by SESSION player id; null = not in a raid. */
  getRaidMemberIds?: (playerId: string) => readonly string[] | null;
}

export class ChatSystem {
  private readonly players: Map<string, PlayerState>;
  private readonly broadcastAll: (message: unknown) => void;
  private readonly sendTo: (ws: WebSocket, message: unknown) => void;
  private readonly broadcastOthers: (excludePlayerId: string, message: unknown) => void;
  private readonly getPlayerPosition: (playerId: string) => Vec3 | undefined;
  private readonly onPlayerEmote: ((playerId: string, emoteId: string) => void) | undefined;
  private readonly getPartyMemberIds: ((playerId: string) => readonly string[] | null) | undefined;
  private readonly getRaidMemberIds: ((playerId: string) => readonly string[] | null) | undefined;
  private readonly messageIdCounter: { value: number };

  constructor(deps: ChatSystemDeps) {
    this.players = deps.players;
    this.broadcastAll = deps.broadcastAll;
    this.sendTo = deps.sendTo;
    this.broadcastOthers = deps.broadcastOthers;
    this.getPlayerPosition = deps.getPlayerPosition;
    this.onPlayerEmote = deps.onPlayerEmote;
    this.getPartyMemberIds = deps.getPartyMemberIds;
    this.getRaidMemberIds = deps.getRaidMemberIds;
    this.messageIdCounter = { value: 0 };
  }

  /** Send the last N chat messages to a newly joined player. */
  sendHistorySync(ws: WebSocket): void {
    const messages = readLastNMessages(CHAT_INITIAL_SYNC_COUNT);
    this.sendTo(ws, {
      type: CHAT_HISTORY_SYNC,
      messages,
    });
  }

  /** Handle a client chat send intent. Returns true if accepted. */
  handleChatSend(playerId: string, channel: ChatChannel, text: string, ws: WebSocket, rpChannelRaw?: string): boolean {
    const player = this.players.get(playerId);
    if (!player) return false;

    // W1.3: emote pose commands resolve BEFORE the chat parse. `/wave` is not
    // speech and must never become a chat line — it becomes an AVATAR_EMOTE
    // broadcast, local range, with the server's authored duration. Unknown
    // slash text still falls through to speech (the parse returns null), the
    // same rule `/me` follows.
    const emoteId = parseAvatarEmoteCommand(text);
    if (emoteId) {
      this.broadcastEmote(playerId, emoteId);
      // `/sit`, `/salute`, `/kneel` have persistent RP equivalents; the
      // transient-only poses (wave/point/dance/lean) leave the state alone.
      if (isEmoteId(emoteId)) this.onPlayerEmote?.(playerId, emoteId);
      return true;
    }

    // W1.7: status commands resolve before validation as well, never a chat line.
    const status = parseAvatarStatusCommand(text);
    if (status) {
      this.broadcastStatus(playerId, status.kind, status.text);
      return true;
    }

    // Slash commands resolve BEFORE validation, because the command decides
    // which channel the line is validated against. `/me` forces `local`; every
    // other line keeps the channel the client asked for.
    //
    // A recognised command with no action is REFUSED, not downgraded to speech:
    // broadcasting the literal text `/me` would delete the player's action and
    // leave a stray token in the log. That is why the parse has three outcomes
    // rather than returning null for both "not a command" and "empty command".
    const parsed = parseChatCommand(text);
    if (parsed.type === 'empty-command') return false;

    const isEmote = parsed.type === 'emote';

    // RP channels resolve HERE, server-side: the range table is the
    // contract's (`RP_CHAT_RANGES_M`), and a client-supplied channel name
    // only selects WHICH row — it can never widen one, because the lookup
    // below reads the range from the table, not from the wire. `/me` stays
    // an emote line at legacy local range regardless of RP selection.
    const rpChannel: RPChatChannel | undefined =
      !isEmote && rpChannelRaw !== undefined && isRPChatChannel(rpChannelRaw) ? rpChannelRaw : undefined;
    const rpRangeM = rpChannel !== undefined ? RP_CHAT_RANGES_M[rpChannel] : undefined;
    const rpMemberIds: readonly string[] | null =
      rpChannel === 'party' ? (this.getPartyMemberIds?.(playerId) ?? null)
      : rpChannel === 'raid' ? (this.getRaidMemberIds?.(playerId) ?? this.getPartyMemberIds?.(playerId) ?? null)
      : null;

    const resolvedChannel: ChatChannel = isEmote
      ? 'local'
      : rpChannel === 'whisper' || rpChannel === 'say' || rpChannel === 'shout'
        ? 'local'
        : rpChannel === 'party' || rpChannel === 'raid'
          ? 'lfg'
          : rpChannel === 'ooc'
            ? 'global'
            : channel;
    const resolvedText = isEmote ? parsed.action : text;
    const kind: ChatMessageKind = isEmote ? 'emote' : 'say';

    if (!isChatChannel(resolvedChannel)) return false;

    // Sanitize: HTML-escape on ingest so XSS is impossible downstream.
    const safeText = htmlEscape(resolvedText.trim());
    if (safeText.length === 0) return false;
    if (safeText.length > 500) return false;

    const message: ChatMessage = {
      id: `chat_${Date.now()}_${++this.messageIdCounter.value}`,
      senderId: playerId,
      senderName: player.name ?? playerId,
      channel: resolvedChannel,
      ...(rpChannel !== undefined ? { rpChannel } : {}),
      text: safeText,
      timestamp: Date.now(),
      kind,
    };

    // Persist before broadcast so history is durable — EXCEPT the channels
    // that are speech, not record: a whisper replayed into the next joiner's
    // history sync is a privacy leak wearing a persistence feature, and
    // party/raid lines do not belong in the room-global file either.
    const persist = rpChannel === undefined || rpChannel === 'say' || rpChannel === 'ooc';
    if (persist) appendChatMessage(message);

    // Channel gating.
    if (rpMemberIds !== null && rpMemberIds.length > 0) {
      this.broadcastToPlayers(message, rpMemberIds);
    } else if (rpRangeM !== undefined && Number.isFinite(rpRangeM)) {
      this.broadcastToRange(message, playerId, rpRangeM);
    } else if (rpChannel !== undefined && rpChannel !== 'ooc') {
      // party/raid selected but no roster (no party): degrade to say-range
      // speech rather than swallowing the line — the player still spoke.
      this.broadcastToRange(message, playerId, RP_CHAT_RANGES_M.say);
    } else if (resolvedChannel === 'local') {
      this.broadcastLocal(message, playerId);
    } else {
      // global / system / ooc: broadcast to everyone.
      this.broadcastAll({
        type: 'CHAT_MESSAGE',
        message,
      });
    }

    return true;
  }

  /** Broadcast a local / say message only to players within range. */
  private broadcastLocal(message: ChatMessage, senderId: string): void {
    this.broadcastToRange(message, senderId, CHAT_LOCAL_RANGE_M);
  }

  /**
   * Distance-gated delivery for the RP ranges. Unlike `broadcastLocal`'s
   * legacy fallback, an unlocatable sender does NOT widen to everyone here:
   * for a whisper that fallback would turn "only the person beside you"
   * into room speech. The sender alone receives it (they spoke; swallowing
   * their own line reads as a dropped session).
   */
  private broadcastToRange(message: ChatMessage, senderId: string, rangeM: number): void {
    const raw = JSON.stringify({ type: 'CHAT_MESSAGE', message });
    const senderPos = this.getPlayerPosition(senderId);
    const rangeSq = rangeM * rangeM;
    for (const player of this.players.values()) {
      if (player.ws?.readyState !== WebSocket.OPEN) continue;
      if (player.id === senderId) {
        player.ws.send(raw);
        continue;
      }
      if (!senderPos) continue;
      const pos = this.getPlayerPosition(player.id);
      if (!pos) continue;
      const dx = pos.x - senderPos.x;
      const dz = pos.z - senderPos.z;
      if (dx * dx + dz * dz <= rangeSq) {
        player.ws.send(raw);
      }
    }
  }

  /** Roster-gated delivery (party/raid). Unknown ids are skipped, not errors. */
  private broadcastToPlayers(message: ChatMessage, recipientIds: readonly string[]): void {
    const raw = JSON.stringify({ type: 'CHAT_MESSAGE', message });
    for (const id of recipientIds) {
      const player = this.players.get(id);
      if (player?.ws?.readyState === WebSocket.OPEN) player.ws.send(raw);
    }
  }

  /**
   * Broadcast a persistent RP emote pose (the `rp_emote_set` path). The pose
   * id travels in the RP vocabulary; the client's pose table covers both
   * vocabularies. The persistent state itself is owned by the session (the
   * `onPlayerEmote` port) and replicates in the snapshot — this broadcast
   * is only the immediate feedback.
   */
  broadcastRpEmote(playerId: string, emoteId: string): void {
    this.sendToLocalRange(playerId, {
      type: 'AVATAR_EMOTE',
      playerId,
      emoteId,
      durationMs: 3000,
    });
  }

  /** Targeted system line (donation confirmations, tips). Not persisted. */
  sendSystemMessageTo(playerId: string, text: string): void {
    const player = this.players.get(playerId);
    if (!player?.ws || player.ws.readyState !== WebSocket.OPEN) return;
    const message: ChatMessage = {
      id: `chat_sys_${Date.now()}_${++this.messageIdCounter.value}`,
      senderId: 'system',
      senderName: 'System',
      channel: 'system',
      text: htmlEscape(text),
      timestamp: Date.now(),
      kind: 'say',
    };
    player.ws.send(JSON.stringify({ type: 'CHAT_MESSAGE', message }));
  }

  /** Server-generated system message (e.g. "Player X discovered Sunwell Meadow"). */
  /** Broadcast a local-range emote pose (not persisted, not a chat line). */
  private broadcastEmote(senderId: string, emoteId: AvatarEmoteId): void {
    this.sendToLocalRange(senderId, {
      type: 'AVATAR_EMOTE',
      playerId: senderId,
      emoteId,
      durationMs: AVATAR_DURATIONS_MS[emoteId],
    });
  }

  /** Broadcast a local-range status line (not persisted, not a chat line). */
  private broadcastStatus(senderId: string, kind: AvatarStatusKind, note: string): void {
    this.sendToLocalRange(senderId, {
      type: 'PLAYER_STATUS',
      playerId: senderId,
      kind,
      text: formatAvatarStatus(kind, htmlEscape(note)),
      durationMs: AVATAR_STATUS_DURATIONS_MS[kind],
    });
  }

  /**
   * Deliver one packet to the sender and every player within local chat range.
   *
   * Both pose channels are LOCAL by contract (`INTEGRATION_PROGRAM_2026-11-18`
   * W1.3/W1.7): the sender is included because their own avatar needs the pose,
   * and a player across the map must not see it. They used to go through
   * `broadcastAll`, which reached everyone and contradicted the docblock on
   * both methods.
   *
   * The sender's position anchors the range. If it is unknown the packet still
   * goes to the sender alone rather than to everyone: an unlocatable sender is
   * not evidence that the whole server is "near".
   */
  private sendToLocalRange(senderId: string, packet: Record<string, unknown>): void {
    const senderPos = this.getPlayerPosition(senderId);
    if (!senderPos) {
      // Same fallback as `broadcastLocal`: a missing position must not swallow
      // the pose. Rare (the player is always in the map), but silence is worse.
      this.broadcastAll(packet);
      return;
    }
    const raw = JSON.stringify(packet);
    const rangeSq = CHAT_LOCAL_RANGE_M * CHAT_LOCAL_RANGE_M;
    for (const player of this.players.values()) {
      if (player.ws?.readyState !== WebSocket.OPEN) continue;
      const pos = this.getPlayerPosition(player.id);
      if (!pos) continue;
      const dx = pos.x - senderPos.x;
      const dz = pos.z - senderPos.z;
      if (dx * dx + dz * dz <= rangeSq) player.ws.send(raw);
    }
  }

  sendSystemMessage(text: string): void {
    const message: ChatMessage = {
      id: `chat_sys_${Date.now()}_${++this.messageIdCounter.value}`,
      senderId: 'system',
      senderName: 'System',
      channel: 'system',
      text: htmlEscape(text),
      timestamp: Date.now(),
    };
    appendChatMessage(message);
    this.broadcastAll({ type: 'CHAT_MESSAGE', message });
  }
}
