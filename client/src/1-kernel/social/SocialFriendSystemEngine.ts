// File: client/src/1-kernel/social/SocialFriendSystemEngine.ts
// Phase 3 & 4 — Social Friend Systems.
//
// Friend List, Block/Ignore list, Player Inspect profile data builder, and
// Chat channel rate-limiting & filtering logic.
//
// Pure data; no DOM, no UI, no rendering. Deterministic given caller-supplied
// timestamps and social graph state.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type PlayerId = string;
export type RelationshipStatus = 'none' | 'friend' | 'blocked' | 'pending';
export type ChatChannelType = 'global' | 'trade' | 'guild' | 'party' | 'whisper' | 'system';

export interface FriendEntry {
  readonly friendId: PlayerId;
  readonly friendName: string;
  status: RelationshipStatus;
  readonly addedAt: number;
  readonly note?: string;
  readonly lastSeenAt: number | null;
  readonly level?: number;
  readonly zone?: string;
}

export interface BlockEntry {
  readonly blockedId: PlayerId;
  readonly blockedName: string;
  readonly blockedAt: number;
  readonly reason?: string;
}

export interface IgnoreEntry {
  readonly ignoredId: PlayerId;
  readonly ignoredName: string;
  readonly ignoredAt: number;
}

export interface PlayerProfile {
  readonly playerId: PlayerId;
  readonly playerName: string;
  readonly level: number;
  readonly zone?: string;
  readonly guildTag?: string;
  readonly relationship: RelationshipStatus;
  readonly isOnline: boolean;
  readonly lastSeenAt: number | null;
}

export interface ChatMessage {
  readonly messageId: string;
  readonly channel: ChatChannelType;
  readonly senderId: PlayerId;
  readonly senderName: string;
  readonly content: string;
  readonly sentAt: number;
  readonly whisperTarget?: PlayerId;
}

export interface ChatRateLimit {
  channel: ChatChannelType;
  messagesInWindow: number;
  windowStartAt: number;
  mutedUntil: number | null;
}

export interface SocialFriendOptions {
  /** Max friends per player. Default 200. */
  readonly maxFriends?: number;
  /** Max blocked per player. Default 100. */
  readonly maxBlocked?: number;
  /** Max ignored per player. Default 100. */
  readonly maxIgnored?: number;
  /** Chat messages per window before rate limit. Default 10. */
  readonly chatMaxPerWindow?: number;
  /** Rate limit window in ms. Default 10000 (10s). */
  readonly chatWindowMs?: number;
  /** Mute duration in ms when rate limited. Default 30000 (30s). */
  readonly chatMuteMs?: number;
  /** Profanity filter replacement char. Default '*'. */
  readonly filterReplacement?: string;
}

const DEFAULT_OPTIONS: Required<SocialFriendOptions> = {
  maxFriends: 200,
  maxBlocked: 100,
  maxIgnored: 100,
  chatMaxPerWindow: 10,
  chatWindowMs: 10000,
  chatMuteMs: 30000,
  filterReplacement: '*',
};

// Simple profanity filter word list (lowercase).
const PROFANITY_WORDS: ReadonlyArray<string> = [
  'idiot', 'moron', 'stupid', 'jerk', 'noob', 'tosser', 'wanker', 'bloody',
];

export class SocialFriendSystemEngine {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly opts: Required<SocialFriendOptions>;
  private readonly friends = new Map<PlayerId, FriendEntry[]>();
  private readonly blocks = new Map<PlayerId, BlockEntry[]>();
  private readonly ignores = new Map<PlayerId, IgnoreEntry[]>();
  private readonly playerProfiles = new Map<PlayerId, PlayerProfile>();
  private readonly chatHistory = new Map<ChatChannelType, ChatMessage[]>();
  private readonly rateLimits = new Map<string, ChatRateLimit>();
  private messageCounter = 0;

  constructor(options: Partial<SocialFriendOptions> = {}, eventBus?: EventBus<Record<string, unknown>>) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.opts = { ...DEFAULT_OPTIONS, ...options };
  }

  /** Subscribe to social events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a social event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  // ─── Helpers ─────────────────────────────────────────────────────────

  private _getFriends(playerId: PlayerId): FriendEntry[] {
    const existing = this.friends.get(playerId);
    return existing === undefined ? [] : existing;
  }

  private _getBlocks(playerId: PlayerId): BlockEntry[] {
    const existing = this.blocks.get(playerId);
    return existing === undefined ? [] : existing;
  }

  private _getIgnores(playerId: PlayerId): IgnoreEntry[] {
    const existing = this.ignores.get(playerId);
    return existing === undefined ? [] : existing;
  }

  // ─── Friends ─────────────────────────────────────────────────────────

  /** Get a player's friend list. */
  getFriends(playerId: PlayerId): ReadonlyArray<FriendEntry> {
    return [...this._getFriends(playerId)];
  }

  /** Add a friend (send request). */
  addFriend(playerId: PlayerId, friendId: PlayerId, friendName: string, nowMs: number): {
    readonly ok: boolean;
    readonly status: RelationshipStatus;
    readonly reason?: string;
  } {
    if (playerId === friendId) {
      return { ok: false, status: 'none', reason: 'cannot_add_self' };
    }
    const friends = this._getFriends(playerId);
    if (friends.some((f) => f.friendId === friendId)) {
      return { ok: false, status: 'pending', reason: 'already_friend_or_pending' };
    }
    if (friends.length >= this.opts.maxFriends) {
      return { ok: false, status: 'none', reason: 'friend_list_full' };
    }
    // Check block lists both ways.
    if (this.isBlocked(playerId, friendId) || this.isBlocked(friendId, playerId)) {
      return { ok: false, status: 'blocked', reason: 'blocked_by_player_or_target' };
    }

    const entry: FriendEntry = {
      friendId,
      friendName,
      status: 'pending',
      addedAt: nowMs,
      lastSeenAt: null,
    };
    const updated = [...friends, entry];
    this.friends.set(playerId, updated);
    this.emit('friend_added', { playerId, friendId, friendName, at: nowMs });
    return { ok: true, status: 'pending' };
  }

  /** Accept a friend request (mutual). */
  acceptFriend(playerId: PlayerId, friendId: PlayerId, nowMs: number): { readonly ok: boolean; readonly reason?: string } {
    const friends = this._getFriends(playerId);
    const entry = friends.find((f) => f.friendId === friendId);
    if (!entry || entry.status !== 'pending') {
      return { ok: false, reason: 'no_pending_request' };
    }
    entry.status = 'friend';
    this.friends.set(playerId, friends);

    // Add mutual entry.
    const friendFriends = this._getFriends(friendId);
    if (!friendFriends.some((f) => f.friendId === playerId)) {
      friendFriends.push({
        friendId: playerId,
        friendName: this.getProfileName(playerId),
        status: 'friend',
        addedAt: nowMs,
        lastSeenAt: null,
      });
      this.friends.set(friendId, friendFriends);
    }
    this.emit('friend_accepted', { playerId, friendId, at: nowMs });
    return { ok: true };
  }

  /** Remove a friend. */
  removeFriend(playerId: PlayerId, friendId: PlayerId): { readonly ok: boolean; readonly reason?: string } {
    const friends = this._getFriends(playerId);
    const idx = friends.findIndex((f) => f.friendId === friendId);
    if (idx < 0) return { ok: false, reason: 'not_a_friend' };
    friends.splice(idx, 1);
    this.friends.set(playerId, friends);
    // Remove mutual entry.
    const friendFriends = this._getFriends(friendId);
    const fIdx = friendFriends.findIndex((f) => f.friendId === playerId);
    if (fIdx >= 0) {
      friendFriends.splice(fIdx, 1);
      this.friends.set(friendId, friendFriends);
    }
    this.emit('friend_removed', { playerId, friendId });
    return { ok: true };
  }

  /** Check if playerId has friendId blocked. */
  isBlocked(playerId: PlayerId, targetId: PlayerId): boolean {
    return this._getBlocks(playerId).some((b) => b.blockedId === targetId);
  }

  // ─── Block / Ignore ──────────────────────────────────────────────────

  /** Block a player. */
  blockPlayer(playerId: PlayerId, blockedId: PlayerId, blockedName: string, nowMs: number, reason?: string): {
    readonly ok: boolean;
    readonly reason?: string;
  } {
    if (playerId === blockedId) return { ok: false, reason: 'cannot_block_self' };
    if (this.isBlocked(playerId, blockedId)) return { ok: false, reason: 'already_blocked' };
    const blocks = this._getBlocks(playerId);
    if (blocks.length >= this.opts.maxBlocked) return { ok: false, reason: 'block_list_full' };
    blocks.push({ blockedId, blockedName, blockedAt: nowMs, reason });
    this.blocks.set(playerId, blocks);
    this.emit('player_blocked', { playerId, blockedId, blockedName, at: nowMs });
    return { ok: true };
  }

  /** Unblock a player. */
  unblockPlayer(playerId: PlayerId, blockedId: PlayerId): { readonly ok: boolean; readonly reason?: string } {
    const blocks = this._getBlocks(playerId);
    const idx = blocks.findIndex((b) => b.blockedId === blockedId);
    if (idx < 0) return { ok: false, reason: 'not_blocked' };
    blocks.splice(idx, 1);
    this.blocks.set(playerId, blocks);
    this.emit('player_unblocked', { playerId, blockedId });
    return { ok: true };
  }

  /** Get blocked list. */
  getBlocked(playerId: PlayerId): ReadonlyArray<BlockEntry> {
    return [...this._getBlocks(playerId)];
  }

  /** Ignore a player (suppress chat). */
  ignorePlayer(playerId: PlayerId, ignoredId: PlayerId, ignoredName: string, nowMs: number): {
    readonly ok: boolean;
    readonly reason?: string;
  } {
    if (playerId === ignoredId) return { ok: false, reason: 'cannot_ignore_self' };
    const ignores = this._getIgnores(playerId);
    if (ignores.some((i) => i.ignoredId === ignoredId)) return { ok: false, reason: 'already_ignored' };
    if (ignores.length >= this.opts.maxIgnored) return { ok: false, reason: 'ignore_list_full' };
    ignores.push({ ignoredId, ignoredName, ignoredAt: nowMs });
    this.ignores.set(playerId, ignores);
    this.emit('player_ignored', { playerId, ignoredId, ignoredName, at: nowMs });
    return { ok: true };
  }

  /** Get ignored list. */
  getIgnored(playerId: PlayerId): ReadonlyArray<IgnoreEntry> {
    return [...this._getIgnores(playerId)];
  }

  /** Check if playerId ignores targetId. */
  isIgnored(playerId: PlayerId, targetId: PlayerId): boolean {
    return this._getIgnores(playerId).some((i) => i.ignoredId === targetId);
  }

  // ─── Player Profile / Inspect ────────────────────────────────────────

  /** Set/update a player's profile (called on login / inspect response). */
  setProfile(profile: PlayerProfile): void {
    this.playerProfiles.set(profile.playerId, profile);
    this.emit('profile_updated', { playerId: profile.playerId, at: Date.now() });
  }

  /** Get a player's profile. */
  getProfile(playerId: PlayerId): PlayerProfile | null {
    return this.playerProfiles.get(playerId) ?? null;
  }

  /** Get profile name for mutual friend listing. */
  getProfileName(playerId: PlayerId): string {
    const p = this.playerProfiles.get(playerId);
    return p ? p.playerName : playerId;
  }

  /** All profiles. */
  get allProfiles(): ReadonlyArray<PlayerProfile> {
    return [...this.playerProfiles.values()];
  }

  // ─── Chat ────────────────────────────────────────────────────────────

  /** Filter profanity from a message. */
  filterMessage(content: string): string {
    const repl = this.opts.filterReplacement;
    let result = content;
    for (const word of PROFANITY_WORDS) {
      const re = new RegExp(word, 'gi');
      result = result.replace(re, repl.repeat(word.length));
    }
    return result;
  }

  /** Check rate limit for a player on a channel. Returns whether allowed and updated rate state. */
  checkRateLimit(playerId: PlayerId, channel: ChatChannelType, nowMs: number): {
    readonly allowed: boolean;
    readonly mutedUntil: number | null;
    readonly remainingInWindow: number;
  } {
    const key = `${playerId}:${channel}`;
    let rl = this.rateLimits.get(key);
    if (!rl || nowMs >= rl.windowStartAt + this.opts.chatWindowMs) {
      rl = { channel, messagesInWindow: 0, windowStartAt: nowMs, mutedUntil: null };
      this.rateLimits.set(key, rl);
    }
    if (rl.mutedUntil !== null && nowMs < rl.mutedUntil) {
      return { allowed: false, mutedUntil: rl.mutedUntil, remainingInWindow: 0 };
    }
    if (rl.messagesInWindow >= this.opts.chatMaxPerWindow) {
      rl.mutedUntil = nowMs + this.opts.chatMuteMs;
      this.rateLimits.set(key, rl);
      return { allowed: false, mutedUntil: rl.mutedUntil, remainingInWindow: 0 };
    }
    rl.messagesInWindow += 1;
    this.rateLimits.set(key, rl);
    return { allowed: true, mutedUntil: null, remainingInWindow: Math.max(0, this.opts.chatMaxPerWindow - rl.messagesInWindow) };
  }

  /** Send a chat message. Returns the stored message or null if rate limited/filtered. */
  sendChat(
    channel: ChatChannelType,
    senderId: PlayerId,
    senderName: string,
    content: string,
    nowMs: number,
    whisperTarget?: PlayerId,
  ): { readonly ok: boolean; readonly message?: ChatMessage; readonly reason?: string } {
    // Ignore check: sender cannot whisper someone who ignores them.
    if (channel === 'whisper' && whisperTarget && this.isIgnored(whisperTarget, senderId)) {
      return { ok: false, reason: 'target_ignores_you', message: undefined };
    }

    const rl = this.checkRateLimit(senderId, channel, nowMs);
    if (!rl.allowed) {
      return { ok: false, reason: 'rate_limited', message: undefined };
    }

    const filtered = this.filterMessage(content);
    const messageId = `msg_${this.messageCounter++}`;
    const message: ChatMessage = {
      messageId,
      channel,
      senderId,
      senderName,
      content: filtered,
      sentAt: nowMs,
      whisperTarget,
    };

    const history: ChatMessage[] = this.chatHistory.get(channel) === undefined ? [] : this.chatHistory.get(channel)!;
    history.push(message);
    // Cap history per channel.
    if (history.length > 500) history.shift();
    this.chatHistory.set(channel, history);

    this.emit('chat_message', { channel, senderId, senderName, messageId, at: nowMs });
    return { ok: true, message };
  }

  /** Get recent chat history for a channel. */
  getChatHistory(channel: ChatChannelType, limit = 50): ReadonlyArray<ChatMessage> {
    const history = this.chatHistory.get(channel) ?? [];
    return history.slice(-limit);
  }

  /** Get chat rate limit state. */
  getRateLimit(playerId: PlayerId, channel: ChatChannelType): ChatRateLimit | null {
    return this.rateLimits.get(`${playerId}:${channel}`) ?? null;
  }

  /** Clear chat history for a channel. */
  clearChatHistory(channel: ChatChannelType): void {
    this.chatHistory.set(channel, []);
  }

  /** Number of friends for a player. */
  friendCount(playerId: PlayerId): number {
    return this._getFriends(playerId).length;
  }

  /** Clear all social data. */
  clear(): void {
    this.friends.clear();
    this.blocks.clear();
    this.ignores.clear();
    this.playerProfiles.clear();
    this.chatHistory.clear();
    this.rateLimits.clear();
    this.messageCounter = 0;
  }
}
