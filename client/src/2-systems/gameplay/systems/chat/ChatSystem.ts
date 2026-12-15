/**
 * ChatSystem — client-side chat state, input focus, and pointer-lock trap.
 *
 * Manages the chat message buffer, focus state, and the Enter/Escape pointer-lock
 * trap. While chat is focused, movement inputs are blocked. On Enter (send) or
 * Escape (cancel), pointer lock is restored.
 *
 * Layer: 2-systems. Imports only from 1-kernel and @shared/contracts.
 */

import { gameBus } from '@engine/1-kernel/core/public-api';
import type { ChatChannel, ChatMessage, ChatMessageSendRequest } from '@shared/contracts';
import { CHAT_LOCAL_RANGE_M, isChatChannel } from '@shared/contracts';

interface ChatNetworkAdapter {
  /** Send a chat message to the server. */
  sendChat(channel: ChatChannel, text: string): void;
}

interface ChatUIAdapter {
  /** Append a message to the chat window. */
  appendMessage(message: ChatMessage): void;
  /** Set the input field value. */
  setInputValue(value: string): void;
  /** Focus the chat input. */
  focusInput(): void;
  /** Blur the chat input. */
  blurInput(): void;
  /** Toggle the chat window visibility. */
  toggleWindow(): void;
  /** Set window visibility. */
  setWindowVisible(visible: boolean): void;
}

export interface ChatSystemDiagnostics {
  messagesBuffered: number;
  focused: boolean;
  channels: Record<string, number>;
}

export class ChatSystem {
  private readonly messages: ChatMessage[] = [];
  private readonly maxMessages = 500;
  private focused = false;
  private readonly channelCounts = new Map<string, number>();
  private readonly network: ChatNetworkAdapter;
  private readonly ui: ChatUIAdapter;

  constructor(network: ChatNetworkAdapter, ui: ChatUIAdapter) {
    this.network = network;
    this.ui = ui;
  }

  /** Get the message buffer (most recent last). */
  getMessages(): ChatMessage[] {
    return [...this.messages];
  }

  /** Get unread count per channel. */
  getChannelCounts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [channel, count] of this.channelCounts) {
      out[channel] = count;
    }
    return out;
  }

  /** Is chat input currently focused? */
  isFocused(): boolean {
    return this.focused;
  }

  /** Focus the chat input and exit pointer lock. */
  focus(): void {
    if (this.focused) return;
    this.focused = true;
    this.ui.focusInput();
    gameBus.emit('CHAT_FOCUS_CHANGED', { focused: true });
    // Exit pointer lock so the player can type.
    if (typeof document !== 'undefined') {
      document.exitPointerLock?.();
    }
  }

  /** Blur the chat input and request pointer lock again. */
  blur(): void {
    if (!this.focused) return;
    this.focused = false;
    this.ui.blurInput();
    gameBus.emit('CHAT_FOCUS_CHANGED', { focused: false });
    // Restore pointer lock for gameplay.
    if (typeof document !== 'undefined' && typeof (document as any).exitPointerLock === 'function') {
      const canvas = document.querySelector('canvas');
      canvas?.requestPointerLock?.();
    }
  }

  /** Toggle chat focus. */
  toggle(): void {
    if (this.focused) this.blur(); else this.focus();
  }

  /** Send a chat message. */
  send(channel: ChatChannel, text: string): void {
    if (!isChatChannel(channel)) return;
    const trimmed = text.trim();
    if (trimmed.length === 0) return;
    if (trimmed.length > 500) return;

    this.network.sendChat(channel, trimmed);
    this.blur();
  }

  /**
   * Receive a chat message from the server or local echo.
   *
   * `broadcast: false` is for the integration's own gameBus handler: the
   * network layer emits CHAT_MESSAGE_RECEIVED on the bus, the integration
   * receives it here — and if this re-emitted, the synchronous bus would
   * recurse forever (handler → receive → emit → handler …). The default
   * (broadcast) path is for direct callers, whose receive IS the origin of
   * the event the bubbles/nameplate wiring listens for.
   */
  receive(message: ChatMessage, options?: { readonly broadcast?: boolean }): void {
    if (this.messages.length >= this.maxMessages) {
      this.messages.shift();
    }
    this.messages.push(message);
    this.channelCounts.set(message.channel, (this.channelCounts.get(message.channel) ?? 0) + 1);
    this.ui.appendMessage(message);
    if (options?.broadcast !== false) {
      gameBus.emit('CHAT_MESSAGE_RECEIVED', { message });
    }
  }

  /** Send history sync request / initial sync was already handled by server. */
  requestHistory(): void {
    // Handled via CHAT_HISTORY_SYNC packet on login; client just buffers.
  }

  /** Clear all messages (e.g. on disconnect). */
  clear(): void {
    this.messages.length = 0;
    this.channelCounts.clear();
    this.focused = false;
  }

  /** Get diagnostics. */
  getDiagnostics(): ChatSystemDiagnostics {
    return {
      messagesBuffered: this.messages.length,
      focused: this.focused,
      channels: this.getChannelCounts(),
    };
  }
}

export function createChatSystem(
  network: ChatNetworkAdapter,
  ui: ChatUIAdapter,
): ChatSystem {
  return new ChatSystem(network, ui);
}
