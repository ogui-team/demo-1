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

interface ChatIntegrationPorts {
  inputRouter: InputRouter;
  multiplayerClient: { sendGameplayCommand: (command: string, data: Record<string, unknown>) => void };
  canvas: HTMLCanvasElement;
}

export class ChatIntegration {
  private readonly chat: ChatSystem;
  private readonly window: ChatWindow;
  private readonly inputRouter: InputRouter;
  private readonly multiplayerClient: { sendGameplayCommand: (command: string, data: Record<string, unknown>) => void };
  private readonly canvas: HTMLCanvasElement;
  private disposers: Array<() => void> = [];

  constructor(ports: ChatIntegrationPorts) {
    this.inputRouter = ports.inputRouter;
    this.multiplayerClient = ports.multiplayerClient;
    this.canvas = ports.canvas;

    this.chat = createChatSystem(
      {
        sendChat: (channel, text) => {
          this.multiplayerClient.sendGameplayCommand('CHAT_SEND', { channel, text });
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
