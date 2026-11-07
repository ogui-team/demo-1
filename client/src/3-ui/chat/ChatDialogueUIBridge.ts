// File: client/src/3-ui/chat/ChatDialogueUIBridge.ts
// Phase 5 — Dialogue / Chat UI Bridge.
//
// Connects DialogueTreeEngine, SocialFriendSystemEngine, and
// CombatExecutionEngine. Branching dialogue option selection view,
// chat channel window controller (General, Trade, Party, Guild), and
// floating combat text DOM/Canvas overlay queue.
//
// Pure data; no DOM, no UI, no rendering. Deterministic given caller-supplied
// dialogue choices and chat messages.
//
// Layer rule: imports from 0-foundation, 1-kernel, 2-gameplay, and 3-ui.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';
import { DialogueTreeEngine, type DialogueContext, type DialogueResult, type DialogueTreeDef, type DialogueResponse } from '../../1-kernel/dialogue/DialogueTreeEngine';
import { SocialFriendSystemEngine, type PlayerId, type ChatChannelType, type ChatMessage, type FriendEntry } from '../../1-kernel/social/SocialFriendSystemEngine';
import { CombatExecutionEngine, type CombatTextEvent, type CombatTextType } from '../../1-kernel/combat/CombatExecutionEngine';

export type ChatTab = 'general' | 'trade' | 'party' | 'guild' | 'whisper' | 'system';

export interface ChatChannelState {
  readonly channel: ChatChannelType;
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly unreadCount: number;
  readonly muted: boolean;
}

export interface DialogueSessionUI {
  readonly sessionId: string;
  readonly treeId: string;
  readonly speaker: string;
  readonly currentNode: string;
  readonly nodeText: string;
  readonly availableResponses: ReadonlyArray<DialogueResponse>;
  readonly ended: boolean;
}

export interface CombatTextOverlay {
  id: string;
  type: CombatTextType;
  amount: number;
  position: { x: number; y: number; z: number };
  startTimeMs: number;
  lifetimeMs: number;
  ageMs: number;
  pct: number; // 0..1 age progress
}

export interface ChatDialogueUIBridgeOptions {
  /** Max chat messages per channel. Default 100. */
  readonly maxMessagesPerChannel?: number;
  /** Combat text lifetime ms. Default 1200. */
  readonly combatTextLifetimeMs?: number;
  /** Chat channel rate limit check. Default true. */
  readonly enforceRateLimit?: boolean;
}

export class ChatDialogueUIBridge {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly dialogue: DialogueTreeEngine;
  private readonly social: SocialFriendSystemEngine;
  private readonly combat: CombatExecutionEngine;

  private readonly opts: Required<ChatDialogueUIBridgeOptions>;
  private readonly channels = new Map<ChatChannelType, ChatMessage[]>();
  private readonly dialogueSessions = new Map<string, DialogueSessionUI>();
  private readonly combatTextOverlay = new Map<string, CombatTextOverlay>();
  private readonly unreadCounts = new Map<ChatChannelType, number>();
  private combatTextCounter = 0;

  constructor(
    dialogue: DialogueTreeEngine,
    social: SocialFriendSystemEngine,
    combat: CombatExecutionEngine,
    options: Partial<ChatDialogueUIBridgeOptions> = {},
    eventBus?: EventBus<Record<string, unknown>>,
  ) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.dialogue = dialogue;
    this.social = social;
    this.combat = combat;
    this.opts = {
      maxMessagesPerChannel: options.maxMessagesPerChannel ?? 100,
      combatTextLifetimeMs: options.combatTextLifetimeMs ?? 1200,
      enforceRateLimit: options.enforceRateLimit ?? true,
    };

    // Initialize all chat channels.
    for (const channel of ['general', 'trade', 'guild', 'party', 'whisper', 'system'] as ChatChannelType[]) {
      this.channels.set(channel, []);
      this.unreadCounts.set(channel, 0);
    }
  }

  /** Subscribe to UI bridge events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a UI bridge event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Dialogue engine accessor. */
  getDialogue(): DialogueTreeEngine {
    return this.dialogue;
  }

  /** Social engine accessor. */
  getSocial(): SocialFriendSystemEngine {
    return this.social;
  }

  /** Combat engine accessor. */
  getCombat(): CombatExecutionEngine {
    return this.combat;
  }

  // ─── Dialogue UI ───────────────────────────────────────────────────────

  /** Start a dialogue session with an NPC tree. */
  startDialogue(treeId: string, context: DialogueContext, sessionId: string): DialogueSessionUI {
    const result = this.dialogue.startSession(treeId, context, sessionId);
    const session = this.buildDialogueSession(sessionId, result);
    if (session) this.dialogueSessions.set(sessionId, session);
    return session ?? { sessionId, treeId, speaker: '', currentNode: '', nodeText: '', availableResponses: [], ended: true };
  }

  /** Select a dialogue response. */
  selectDialogueResponse(sessionId: string, responseId: string, context: DialogueContext): DialogueSessionUI {
    const session = this.dialogueSessions.get(sessionId);
    if (!session) return session ?? { sessionId, treeId: '', speaker: '', currentNode: '', nodeText: '', availableResponses: [], ended: true };

    const result = this.dialogue.selectResponse(sessionId, responseId, context);
    if (result.ended) {
      this.dialogueSessions.delete(sessionId);
      return { sessionId, treeId: session.treeId, speaker: session.speaker, currentNode: session.currentNode, nodeText: session.nodeText, availableResponses: [], ended: true };
    }

    const updated = this.buildDialogueSession(sessionId, result);
    if (updated) this.dialogueSessions.set(sessionId, updated);
    return updated ?? { sessionId, treeId: session.treeId, speaker: session.speaker, currentNode: session.currentNode, nodeText: session.nodeText, availableResponses: [], ended: true };
  }

  /** End a dialogue session. */
  endDialogue(sessionId: string): { readonly ok: boolean } {
    this.dialogue.endSession(sessionId);
    this.dialogueSessions.delete(sessionId);
    this.emit('dialogue_ended', { sessionId });
    return { ok: true };
  }

  /** Get all active dialogue sessions. */
  getDialogueSessions(): ReadonlyArray<DialogueSessionUI> {
    return [...this.dialogueSessions.values()];
  }

  /** Get a dialogue session by id. */
  getDialogueSession(sessionId: string): DialogueSessionUI | null {
    return this.dialogueSessions.get(sessionId) ?? null;
  }

  private buildDialogueSession(sessionId: string, result: DialogueResult): DialogueSessionUI | null {
    if (!result.step) return null;
    const { node, availableResponses } = result.step;
    const session = [...this.dialogueSessions.values()].find((s) => s.sessionId === sessionId);
    return {
      sessionId,
      treeId: '',
      speaker: session?.speaker ?? '',
      currentNode: node.id,
      nodeText: node.text,
      availableResponses,
      ended: result.ended,
    };
  }

  // ─── Chat channels ─────────────────────────────────────────────────────

  /** Get all chat channels with unread counts. */
  getChatChannels(): ReadonlyArray<ChatChannelState> {
    const channels: ChatChannelState[] = [];
    for (const [channel, messages] of this.channels) {
      const unread = this.unreadCounts.get(channel) ?? 0;
      channels.push({ channel, messages, unreadCount: unread, muted: false });
    }
    return channels;
  }

  /** Get messages for a channel. */
  getChannelMessages(channel: ChatChannelType): ReadonlyArray<ChatMessage> {
    return this.channels.get(channel) ?? [];
  }

  /** Send a chat message. */
  sendChat(channel: ChatChannelType, senderId: PlayerId, senderName: string, content: string, nowMs: number, whisperTarget?: PlayerId): { readonly ok: boolean; readonly message?: ChatMessage; readonly reason?: string } {
    // Rate limit check.
    if (this.opts.enforceRateLimit) {
      const rl = this.social.checkRateLimit(senderId, channel, nowMs);
      if (!rl.allowed) {
        return { ok: false, reason: 'rate_limited', message: undefined };
      }
    }

    // Ignore check for whispers.
    if (channel === 'whisper' && whisperTarget && this.social.isIgnored(whisperTarget, senderId)) {
      return { ok: false, reason: 'target_ignores_you', message: undefined };
    }

    const result = this.social.sendChat(channel, senderId, senderName, content, nowMs, whisperTarget);
    if (!result.ok || !result.message) return result;

    const message = result.message;
    const channelMessages = this.channels.get(channel) ?? [];
    channelMessages.push(message);
    if (channelMessages.length > this.opts.maxMessagesPerChannel) channelMessages.shift();
    this.channels.set(channel, channelMessages);

    // Mark unread for all channels except the one being sent to (sender sees it).
    for (const [ch] of this.channels) {
      if (ch !== channel) {
        this.unreadCounts.set(ch, (this.unreadCounts.get(ch) ?? 0) + 1);
      }
    }

    this.emit('chat_message_sent', { channel, senderId, senderName, messageId: message.messageId, at: nowMs });
    return { ok: true, message };
  }

  /** Mark channel messages as read. */
  markChannelRead(channel: ChatChannelType): { readonly ok: boolean } {
    this.unreadCounts.set(channel, 0);
    this.emit('channel_read', { channel });
    return { ok: true };
  }

  /** Mute/unmute a channel. */
  setChannelMuted(channel: ChatChannelType, muted: boolean): { readonly ok: boolean } {
    this.emit('channel_muted', { channel, muted });
    return { ok: true };
  }

  /** Get unread count for a channel. */
  getUnreadCount(channel: ChatChannelType): number {
    return this.unreadCounts.get(channel) ?? 0;
  }

  // ─── Combat text overlay ───────────────────────────────────────────────

  /** Register a combat text event from the combat engine. */
  registerCombatText(event: CombatTextEvent): void {
    const entry: CombatTextOverlay = {
      id: `fct_${this.combatTextCounter++}`,
      type: event.type,
      amount: event.amount,
      position: { x: event.position.x, y: event.position.y, z: event.position.z },
      startTimeMs: event.startTimeMs,
      lifetimeMs: event.lifetimeMs,
      ageMs: 0,
      pct: 0,
    };
    this.combatTextOverlay.set(entry.id, entry);
    this.emit('combat_text_overlay_added', { entryId: entry.id, type: entry.type, amount: entry.amount });
  }

  /** Update combat text overlays (age them). */
  updateCombatText(nowMs: number): ReadonlyArray<CombatTextOverlay> {
    const expired: string[] = [];
    for (const [id, entry] of this.combatTextOverlay) {
      entry.ageMs = nowMs - entry.startTimeMs;
      entry.pct = Math.min(1, entry.ageMs / entry.lifetimeMs);
      if (entry.ageMs >= entry.lifetimeMs) expired.push(id);
    }
    for (const id of expired) this.combatTextOverlay.delete(id);
    if (expired.length > 0) this.emit('combat_text_overlay_expired', { expiredCount: expired.length });
    return [...this.combatTextOverlay.values()];
  }

  /** Get all active combat text overlays. */
  getCombatTextOverlays(): ReadonlyArray<CombatTextOverlay> {
    return [...this.combatTextOverlay.values()];
  }

  /** Get dialogue tree engine for registering trees. */
  getDialogueEngine(): DialogueTreeEngine {
    return this.dialogue;
  }

  /** Register a dialogue tree. */
  registerDialogueTree(def: DialogueTreeDef): void {
    this.dialogue.registerTree(def);
    this.emit('dialogue_tree_registered', { treeId: def.id, speaker: def.speaker });
  }

  // ─── Teardown ──────────────────────────────────────────────────────────

  /** Clear all UI bridge state. */
  clear(): void {
    this.channels.clear();
    this.unreadCounts.clear();
    this.dialogueSessions.clear();
    this.combatTextOverlay.clear();
    this.combatTextCounter = 0;
    for (const channel of ['general', 'trade', 'guild', 'party', 'whisper', 'system'] as ChatChannelType[]) {
      this.channels.set(channel, []);
      this.unreadCounts.set(channel, 0);
    }
    this.emit('chat_dialogue_cleared', {});
  }

  /** Number of active combat text overlays. */
  get combatTextOverlayCount(): number {
    return this.combatTextOverlay.size;
  }

  /** Number of active dialogue sessions. */
  get activeDialogueCount(): number {
    return this.dialogueSessions.size;
  }
}
