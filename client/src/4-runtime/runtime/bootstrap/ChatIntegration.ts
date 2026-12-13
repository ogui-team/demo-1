/**
 * ChatIntegration — wires ChatSystem, ChatWindow, MultiplayerClient, and
 * InputRouter together for the full F5 chat + pointer-lock trap.
 *
 * - Enter focuses chat input AND exits pointer lock.
 *   While focused, movement inputs are blocked via CHAT_FOCUS_CHANGED.
 *   On Enter (send) or Escape (cancel): defocus + restore pointer lock.
 * - All user text rendered via textContent only (XSS protection).
 * - CHAT_HISTORY_SYNC on login/rejoin populates the buffer.
 *
 * Layer: 4-runtime (composition). Imports from 2-systems, 3-network, 1-kernel.
 */

import { gameBus } from '@engine/1-kernel/core/public-api';
import type { ChatMessage, ChatChannel } from '@shared/contracts';
import { CHAT_HISTORY_SYNC } from '@shared/contracts';
import { createChatSystem, type ChatSystem } from '@engine/2-systems/gameplay/systems/chat/ChatSystem';
import { ChatWindow } from '@engine/4-runtime/ui/ChatWindow';
import type { InputRouter } from '@engine/1-kernel/core/InputRouter';

/**
 * The subset of `PartyClient` (3-network) the chat layer needs. Kept structural
 * so the real client satisfies it without a layer violation, and so a test can
 * pass a plain stub. Party commands are intercepted on the CLIENT because they
 * need a live party client the chat layer would not otherwise know about.
 */
export interface PartyCommandPort {
  invite(targetPlayerId: string): void;
  leave(): void;
  kick(targetPlayerId: string): void;
}

interface ChatIntegrationPorts {
  inputRouter: InputRouter;
  multiplayerClient: { sendGameplayCommand: (command: string, data: Record<string, unknown>) => void };
  canvas: HTMLCanvasElement;
  /**
   * Optional party client. When present, `/invite`, `/party leave` and
   * `/party kick` are consumed here and never sent to the server as chat.
   * Optional so a composition without networking (tests, offline shells)
   * still gets plain chat; without a port the commands fall through to
   * ordinary chat text. The live composition root constructs a `PartyClient`
   * and passes it (bootstrapClientRuntime chat block).
   */
  party?: PartyCommandPort;
}

export class ChatIntegration {
  private readonly chat: ChatSystem;
  private readonly window: ChatWindow;
  private readonly inputRouter: InputRouter;
  private readonly multiplayerClient: { sendGameplayCommand: (command: string, data: Record<string, unknown>) => void };
  private readonly canvas: HTMLCanvasElement;
  private readonly party: PartyCommandPort | undefined;
  private systemMessageSeq = 0;
  private disposers: Array<() => void> = [];

  constructor(ports: ChatIntegrationPorts) {
    this.inputRouter = ports.inputRouter;
    this.multiplayerClient = ports.multiplayerClient;
    this.canvas = ports.canvas;
    this.party = ports.party;

    this.chat = createChatSystem(
      {
        sendChat: (channel, text) => {
          if (this.routePartyCommand(text)) return;
          // 'chat_send' is the wire name the server's command union declares
          // (GameplayCommands.ts) and its switch matches exactly — the old
          // 'CHAT_SEND' casing fell into `default: break` and no chat message
          // ever reached the server.
          this.multiplayerClient.sendGameplayCommand('chat_send', { channel, text });
        },
      },
      {
        appendMessage: (message) => this.window.appendMessage(message),
        setInputValue: () => {},
        focusInput: () => this.window.focusInput(),
        blurInput: () => this.window.blurInput(),
        toggleWindow: () => this.window.toggleWindow(),
        setWindowVisible: (v) => this.window.setWindowVisible(v),
      },
    );

    this.window = new ChatWindow({
      sendChat: (channel, text) => this.chat.send(channel, text),
      toggleFocus: () => this.chat.toggle(),
      isFocused: () => this.chat.isFocused(),
    });

    this.wireInputRouter();
    this.wireGameBus();
  }

  private wireInputRouter(): void {
    // Block movement keys while chat is focused.
    const blockMovement = (event: KeyboardEvent) => {
      if (this.chat.isFocused() && this.isMovementKey(event.key)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    document.addEventListener('keydown', blockMovement, true);
    this.disposers.push(() => document.removeEventListener('keydown', blockMovement, true));

    // Enter toggles chat focus (only when not already typing in another input).
    const enterHandler = (event: KeyboardEvent) => {
      if (event.key === 'Enter' && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const active = document.activeElement;
        const isTypingTarget = active && (
          active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          (active as any).isContentEditable === true
        );
        if (!isTypingTarget) {
          event.preventDefault();
          event.stopImmediatePropagation();
          this.chat.toggle();
        }
      }
    };
    document.addEventListener('keydown', enterHandler, true);
    this.disposers.push(() => document.removeEventListener('keydown', enterHandler, true));

    gameBus.on('CHAT_FOCUS_CHANGED', ({ focused }) => {
      if (focused) {
        (document as any).exitPointerLock?.();
      } else {
        requestAnimationFrame(() => {
          (this.canvas as any).requestPointerLock?.();
        });
      }
    });
  }

  private isMovementKey(key: string): boolean {
    return ['w', 'a', 's', 'd', ' ', 'z'].includes(key.toLowerCase());
  }

  private wireGameBus(): void {
    gameBus.on('CHAT_MESSAGE_RECEIVED', ({ message }) => {
      this.chat.receive(message);
    });

    gameBus.on(CHAT_HISTORY_SYNC, ({ messages }: { messages: ChatMessage[] }) => {
      for (const message of messages) {
        this.chat.receive(message);
      }
    });
  }

  /** Get the chat system for diagnostics / external access. */
  getChatSystem(): ChatSystem {
    return this.chat;
  }

  /**
   * Intercept a party command. Returns true when the text was consumed as a
   * command — routed to the party client, or answered with a usage notice — and
   * therefore must NOT be sent to the server as ordinary chat. Returns false
   * when the text is not a party command (or no party client is wired), so the
   * caller sends it as chat.
   */
  private routePartyCommand(text: string): boolean {
    const party = this.party;
    if (!party) return false;

    const trimmed = text.trim();

    if (trimmed === '/invite' || trimmed.startsWith('/invite ')) {
      const target = trimmed.slice('/invite'.length).trim();
      if (target.length === 0) {
        this.showChatUsage('Usage: /invite <player>');
        return true;
      }
      party.invite(target);
      return true;
    }

    if (trimmed === '/party leave') {
      party.leave();
      return true;
    }

    if (trimmed === '/party kick' || trimmed.startsWith('/party kick ')) {
      const target = trimmed.slice('/party kick'.length).trim();
      if (target.length === 0) {
        this.showChatUsage('Usage: /party kick <player>');
        return true;
      }
      party.kick(target);
      return true;
    }

    return false;
  }

  /** Show a local system notice (command usage) in the chat window. */
  private showChatUsage(text: string): void {
    this.systemMessageSeq += 1;
    this.window.appendMessage({
      id: `system_${this.systemMessageSeq}`,
      sender: 'System',
      channel: 'system',
      text,
      timestamp: Date.now(),
    });
  }

  /** Dispose everything. */
  dispose(): void {
    for (const d of this.disposers) d();
    this.disposers.length = 0;
    this.window.dispose();
  }
}

export function createChatIntegration(ports: ChatIntegrationPorts): ChatIntegration {
  return new ChatIntegration(ports);
}
