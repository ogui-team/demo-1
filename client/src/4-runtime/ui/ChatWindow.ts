/**
 * ChatWindow — bottom-left chat panel for global/LFG/local/system messages.
 *
 * Renders user text via `textContent` only (never `innerHTML`) to prevent XSS.
 * Works with ChatSystem for focus/pointer-lock integration.
 *
 * Layer: 4-runtime. Imports from 2-systems and @shared/contracts.
 */

import type { ChatMessage, ChatChannel } from '@shared/contracts';
import { CHAT_EMOTE_COMMAND, htmlEscape } from '@shared/contracts';

const Z_INDEX = '8700';

const STYLE = {
  container: [
    'position:fixed',
    'left:16px',
    'bottom:140px',
    'width:min(360px,90vw)',
    'max-height:45vh',
    'display:flex',
    'flex-direction:column',
    'z-index:' + Z_INDEX,
    'pointer-events:auto',
  ].join(';'),
  panel: [
    'background:rgba(14,13,11,0.88)',
    'border:1px solid #3a3228',
    'color:#efe4c8',
    'font-family:Georgia,serif',
    'font-size:12px',
    'padding:10px',
    'min-height:56px',
    'overflow-y:auto',
    'display:flex',
    'flex-direction:column-reverse',
    'gap:6px',
    'pointer-events:auto',
  ].join(';'),
  inputBar: [
    'display:flex',
    'gap:6px',
    'margin-top:8px',
    'pointer-events:auto',
  ].join(';'),
  input: [
    'flex:1',
    'background:rgba(0,0,0,0.5)',
    'border:1px solid #5a4a38',
    'color:#efe4c8',
    'padding:6px 8px',
    'font-family:Georgia,serif',
    'font-size:12px',
    'outline:none',
    'pointer-events:auto',
  ].join(';'),
  channelBtn: [
    'padding:6px 10px',
    'background:#3a3228',
    'border:1px solid #5a4a38',
    'color:#f2d06b',
    'font-family:Georgia,serif',
    'font-size:11px',
    'cursor:pointer',
    'pointer-events:auto',
  ].join(';'),
  channelBtnActive: 'background:#5c4322;border-color:#8a6a32;',
  channelBtnGlobal: 'background:#3a2a40;border-color:#5a4a78;color:#d0b8ff;',
  channelBtnLocal: 'background:#2a3a32;border-color:#4a5a58;color:#a8e0d0;',
  channelBtnLfg: 'background:#3a2a2a;border-color:#5a4a4a;color:#d0a0a0;',
  sender: 'color:#f2d06b;font-weight:bold;margin-right:6px;',
  text: 'white-space:pre-wrap;word-break:break-word;',
  system: 'color:#a8b8c8;font-style:italic;',
  local: 'color:#a8e0d0;',
  global: 'color:#f2d06b;',
  lfg: 'color:#d0a0a0;',
  /**
   * An emote is a third thing: not speech, not a system notice. Muted warm
   * grey and italic, so a busy local channel reads as `speech` with
   * `* actions *` woven through it rather than as two competing block colours.
   */
  emote: 'color:#c8b48a;font-style:italic;',
  timestamp: 'color:#6a5a42;font-size:10px;margin-right:6px;',
  toggleHint: [
    'margin-top:6px',
    'font-size:10px',
    'color:#7a6a52',
    'text-align:center',
    'pointer-events:none',
  ].join(';'),
} as const;

interface ChatWindowPorts {
  /** Send a chat message to the server. */
  sendChat: (channel: ChatChannel, text: string) => void;
  /** Toggle chat focus (called by Enter key). */
  toggleFocus: () => void;
  /** Is the chat currently focused? */
  isFocused: () => boolean;
}

/**
 * Render user-provided text via textContent only — never innerHTML.
 * HTML was escaped on ingest (server-side htmlEscape), but rendering via
 * textContent makes XSS impossible even if a bad string slips through.
 */
function renderMessage(el: HTMLDivElement, message: ChatMessage): void {
  const channelClass = message.channel === 'system' ? 'system' : message.channel === 'local' ? 'local' : message.channel === 'lfg' ? 'lfg' : 'global';

  const ts = new Date(message.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  const tsSpan = document.createElement('span');
  tsSpan.className = 'ts';
  tsSpan.textContent = ts;
  tsSpan.style.cssText = STYLE.timestamp;

  // ── Emote: ONE voice, so ONE span ────────────────────────────────────────
  //
  // `* Alice sits by the fire *` has no separate speaker to style — the name
  // is inside the sentence, which is the whole convention. Rendering it as
  // sender-span + text would put a bold gold "Alice" in front of an action she
  // is the subject of, and read as speech.
  //
  // Still `textContent` only: the message text is escaped on ingest, and this
  // keeps XSS impossible even if a line arrives from somewhere that is not the
  // server's chat path (a replayed history file, a test fixture).
  if (message.kind === 'emote') {
    const emoteDiv = document.createElement('div');
    emoteDiv.className = 'text emote';
    emoteDiv.textContent = `* ${message.senderName} ${message.text} *`;
    emoteDiv.style.cssText = STYLE.text + ' ' + STYLE.emote;
    el.appendChild(tsSpan);
    el.appendChild(emoteDiv);
    return;
  }

  const senderSpan = document.createElement('span');
  senderSpan.className = 'sender';
  senderSpan.textContent = message.senderName;
  senderSpan.style.cssText = STYLE.sender;

  const textDiv = document.createElement('div');
  textDiv.className = 'text';
  textDiv.textContent = message.text; // textContent only — XSS impossible
  textDiv.style.cssText = STYLE.text + ' ' + STYLE[channelClass as keyof typeof STYLE];

  el.appendChild(tsSpan);
  el.appendChild(senderSpan);
  el.appendChild(textDiv);
}

export class ChatWindow {
  private root: HTMLDivElement | null = null;
  private panel: HTMLDivElement | null = null;
  private input: HTMLInputElement | null = null;
  private emptyHint: HTMLDivElement | null = null;
  private visible = true;
  private focused = false;
  private channel: ChatChannel = 'global';
  private disposed = false;

  constructor(private readonly ports: ChatWindowPorts) {
    this.build();
  }

  private build(): void {
    if (this.disposed) return;

    this.root = document.createElement('div');
    this.root.className = 'chat-window';
    this.root.style.cssText = STYLE.container;

    this.panel = document.createElement('div');
    this.panel.className = 'chat-panel';
    this.panel.style.cssText = STYLE.panel;
    this.emptyHint = document.createElement('div');
    this.emptyHint.textContent = 'Press Enter to chat • messages appear here';
    this.emptyHint.style.cssText = 'color:#8a7a5a;font-style:italic;font-size:11px;pointer-events:none;padding:2px 0;';
    this.panel.appendChild(this.emptyHint);

    this.input = document.createElement('input');
    this.input.type = 'text';
    this.input.placeholder = `Enter to chat (${this.channel})`;
    this.input.style.cssText = STYLE.input;
    this.input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopImmediatePropagation();
        const value = this.input!.value;
        this.input!.value = '';
        this.ports.sendChat(this.channel, value);
        this.ports.toggleFocus();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.input!.value = '';
        this.ports.toggleFocus();
      }
    });
    this.input.addEventListener('focus', () => {
      this.focused = true;
    });
    this.input.addEventListener('blur', () => {
      this.focused = false;
    });

    const inputBar = document.createElement('div');
    inputBar.className = 'chat-input-bar';
    inputBar.style.cssText = STYLE.inputBar;

    const channelBtn = document.createElement('button');
    channelBtn.type = 'button';
    channelBtn.textContent = this.channel.toUpperCase();
    channelBtn.style.cssText = STYLE.channelBtn + ' ' + this.channelBtnStyle();
    channelBtn.addEventListener('click', () => {
      if (this.channel === 'global') this.channel = 'local';
      else if (this.channel === 'local') this.channel = 'lfg';
      else this.channel = 'global';
      channelBtn.textContent = this.channel.toUpperCase();
      channelBtn.style.cssText = STYLE.channelBtn + ' ' + this.channelBtnStyle();
      if (this.input) {
        this.input.placeholder = `Enter to chat (${this.channel})`;
      }
    });

    const hint = document.createElement('div');
    // The emote command is NAMED HERE because it is the only chat feature with
    // no button. Read from the contract, never a literal: a hint that spells the
    // command differently from the parser is worse than no hint, and this line
    // is the player's entire introduction to `/me`.
    hint.textContent = `Enter to send \u2022 ${CHAT_EMOTE_COMMAND} for actions \u2022 Escape to cancel`;
    hint.style.cssText = STYLE.toggleHint;

    inputBar.appendChild(channelBtn);
    inputBar.appendChild(this.input);
    this.root.appendChild(this.panel);
    this.root.appendChild(inputBar);
    this.root.appendChild(hint);

    document.body.appendChild(this.root);
  }

  private channelBtnStyle(): string {
    if (this.channel === 'global') return STYLE.channelBtnGlobal;
    if (this.channel === 'local') return STYLE.channelBtnLocal;
    if (this.channel === 'lfg') return STYLE.channelBtnLfg;
    return '';
  }

  /** Append a message to the chat window. */
  appendMessage(message: ChatMessage): void {
    if (!this.panel) return;
    if (this.emptyHint?.parentNode === this.panel) {
      this.panel.removeChild(this.emptyHint);
    }
    const el = document.createElement('div');
    el.className = 'chat-message';
    renderMessage(el, message);
    this.panel.appendChild(el);
    this.panel.scrollTop = this.panel.scrollHeight;
  }

  /** Set input value (used by tests). */
  setInputValue(value: string): void {
    if (this.input) this.input.value = value;
  }

  /** Focus the chat input. */
  focusInput(): void {
    this.input?.focus();
  }

  /** Blur the chat input. */
  blurInput(): void {
    this.input?.blur();
  }

  /** Toggle window visibility. */
  toggleWindow(): void {
    this.visible = !this.visible;
    if (this.root) this.root.style.display = this.visible ? 'flex' : 'none';
  }

  /** Set window visibility. */
  setWindowVisible(visible: boolean): void {
    this.visible = visible;
    if (this.root) this.root.style.display = visible ? 'flex' : 'none';
  }

  /** Dispose — remove from DOM. */
  dispose(): void {
    this.disposed = true;
    if (this.root && this.root.parentNode) {
      this.root.parentNode.removeChild(this.root);
    }
    this.root = null;
    this.panel = null;
    this.input = null;
    this.emptyHint = null;
  }
}
