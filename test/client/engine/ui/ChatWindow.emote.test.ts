// @vitest-environment happy-dom
//
// `/me` — the rendering half.
//
// An emote is ONE voice. `* Alice sits by the fire *` is a sentence whose subject
// is the speaker, so it renders as a single italic line with no separate bold
// sender span. The suite pins that difference, because the tempting
// implementation — reuse the ordinary sender + text path and let the text begin
// with an asterisk — produces `Alice` in gold followed by an action, which reads
// as speech and defeats the point of the convention.

import { describe, expect, it, afterEach } from 'vitest';
import { ChatWindow } from '@engine/4-runtime/ui/ChatWindow';
import { CHAT_EMOTE_COMMAND } from '@shared/contracts';
import type { ChatMessage } from '@shared/contracts';

function mountWindow(): ChatWindow {
  document.body.innerHTML = '';
  return new ChatWindow({
    sendChat: () => {},
    toggleFocus: () => {},
    isFocused: () => false,
  });
}

function message(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'm1',
    senderId: 'alice',
    senderName: 'Alice',
    channel: 'local',
    text: 'sits by the fire',
    timestamp: Date.UTC(2026, 10, 18, 12, 0, 0),
    ...overrides,
  };
}

describe('ChatWindow — emote rendering', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('renders an emote as one italic * Name action * line', () => {
    const window = mountWindow();
    window.appendMessage(message({ kind: 'emote' }));

    const el = document.querySelector('.chat-message');
    expect(el).not.toBeNull();

    const text = el!.querySelector('.text.emote');
    expect(text).not.toBeNull();
    expect(text!.textContent).toBe('* Alice sits by the fire *');
    expect((text as HTMLElement).style.fontStyle).toBe('italic');

    // The separate bold sender span is what makes ordinary chat read as speech.
    // An emote must not have one, or the line has two voices.
    expect(el!.querySelector('.sender')).toBeNull();

    window.dispose();
  });

  it('renders ordinary speech exactly as before', () => {
    const window = mountWindow();
    window.appendMessage(message({ kind: 'say', text: 'hello there' }));

    const el = document.querySelector('.chat-message')!;
    const sender = el.querySelector('.sender');
    expect(sender?.textContent).toBe('Alice');

    const text = el.querySelector('.text');
    expect(text?.textContent).toBe('hello there');
    // No asterisks, no emote class.
    expect(el.querySelector('.text.emote')).toBeNull();

    window.dispose();
  });

  it('treats a message with no kind as speech (old history)', () => {
    // Every line already in `chat_history.jsonl` predates the field. A record
    // from before emotes existed must render as what it was: speech.
    const window = mountWindow();
    const { kind, ...legacy } = message();
    void kind;
    window.appendMessage(legacy as ChatMessage);

    const el = document.querySelector('.chat-message')!;
    expect(el.querySelector('.text.emote')).toBeNull();
    expect(el.querySelector('.sender')?.textContent).toBe('Alice');

    window.dispose();
  });

  it('keeps user text out of the HTML parser', () => {
    // `textContent` only, at both the sender and the action. The server escapes
    // on ingest, and this is the second lock — a replayed history file is not
    // guaranteed to have come through the server's chat path.
    const window = mountWindow();
    window.appendMessage(
      message({ kind: 'emote', senderName: '<img src=x onerror=1>', text: '<b>bows</b>' }),
    );

    const el = document.querySelector('.chat-message')!;
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('b')).toBeNull();
    expect(el.textContent).toContain('<img src=x onerror=1>');
    expect(el.textContent).toContain('<b>bows</b>');

    window.dispose();
  });

  it('does not add emote to the selectable channel cycle', () => {
    // `/me` is a command, not a mode. If it entered the button cycle, a player
    // could "be on" emote and every sentence they typed would become an action.
    const window = mountWindow();
    const button = document.querySelector('button')!;
    const seen = new Set<string>();
    for (let i = 0; i < 4; i += 1) {
      seen.add(button.textContent ?? '');
      button.click();
    }
    expect([...seen]).toEqual(['GLOBAL', 'LOCAL', 'LFG']);

    window.dispose();
  });

  it('names the emote command in the hint, because it has no button', () => {
    // Discoverability is the whole feature for a command nobody can see. The
    // hint reads the contract constant, so the spelling cannot drift from the
    // parser's.
    const window = mountWindow();
    const hint = document.querySelector('.chat-window > div:last-child');
    expect(hint?.textContent).toContain(CHAT_EMOTE_COMMAND);
    expect(hint?.textContent).toContain('actions');

    window.dispose();
  });
});
