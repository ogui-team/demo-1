import { gameBus } from '@engine/1-kernel/core/public-api';
import { ChatSystem } from '@engine/2-systems/gameplay/systems/chat/ChatSystem';
import type { ChatMessage, ChatChannel } from '@shared/contracts';
import { htmlEscape, isChatChannel } from '@shared/contracts';

function makeNetworkAdapter() {
  const sent: Array<{ channel: ChatChannel; text: string }> = [];
  const adapter = {
    sendChat: vi.fn((channel: ChatChannel, text: string) => {
      sent.push({ channel, text });
    }),
    getSent: () => sent,
    clearSent: () => { sent.length = 0; },
  };
  return adapter;
}

function makeUIAdapter() {
  const appended: ChatMessage[] = [];
  let inputValue = '';
  let focused = false;
  let visible = true;
  const adapter = {
    appendMessage: vi.fn((message: ChatMessage) => {
      appended.push(message);
    }),
    setInputValue: vi.fn((value: string) => { inputValue = value; }),
    focusInput: vi.fn(() => { focused = true; }),
    blurInput: vi.fn(() => { focused = false; }),
    toggleWindow: vi.fn(() => { visible = !visible; }),
    setWindowVisible: vi.fn((v: boolean) => { visible = v; }),
    getAppended: () => appended,
    getInputValue: () => inputValue,
    isFocused: () => focused,
    isVisible: () => visible,
    clearAppended: () => { appended.length = 0; },
  };
  return adapter;
}

describe('ChatSystem', () => {
  beforeEach(() => {
    gameBus.clear();
  });

  it('buffers received messages and exposes them', () => {
    const network = makeNetworkAdapter();
    const ui = makeUIAdapter();
    const system = new ChatSystem(network, ui);

    const msg: ChatMessage = {
      id: 'chat_1',
      senderId: 'alice',
      senderName: 'Alice',
      channel: 'global',
      text: 'Hello world',
      timestamp: Date.now(),
    };
    system.receive(msg);
    expect(system.getMessages()).toHaveLength(1);
    expect(system.getMessages()[0]).toBe(msg);
  });

  it('focuses and blurs, emitting CHAT_FOCUS_CHANGED', () => {
    const network = makeNetworkAdapter();
    const ui = makeUIAdapter();
    const system = new ChatSystem(network, ui);

    const focusSpy = vi.fn();
    gameBus.on('CHAT_FOCUS_CHANGED', focusSpy);

    system.focus();
    expect(system.isFocused()).toBe(true);
    expect(ui.isFocused()).toBe(true);
    expect(focusSpy).toHaveBeenCalledTimes(1);
    expect(focusSpy.mock.calls[0][0].focused).toBe(true);

    system.blur();
    expect(system.isFocused()).toBe(false);
    expect(ui.isFocused()).toBe(false);
    expect(focusSpy.mock.calls[1][0].focused).toBe(false);
  });

  it('sends a message through the network adapter', () => {
    const network = makeNetworkAdapter();
    const ui = makeUIAdapter();
    const system = new ChatSystem(network, ui);

    system.focus();
    system.send('global', 'Hello');
    expect(network.getSent()).toHaveLength(1);
    expect(network.getSent()[0].channel).toBe('global');
    expect(network.getSent()[0].text).toBe('Hello');
    // Sending blurs focus.
    expect(system.isFocused()).toBe(false);
  });

  it('rejects empty or overlong messages', () => {
    const network = makeNetworkAdapter();
    const ui = makeUIAdapter();
    const system = new ChatSystem(network, ui);

    system.send('global', '');
    system.send('global', '   ');
    system.send('global', 'x'.repeat(501));
    expect(network.getSent().length).toBe(0);
  });

  it('buffers up to maxMessages then drops oldest', () => {
    const network = makeNetworkAdapter();
    const ui = makeUIAdapter();
    const system = new ChatSystem(network, ui);
    // Access private maxMessages via reflection-free approach: just add many.
    for (let i = 0; i < 600; i++) {
      system.receive({
        id: `chat_${i}`,
        senderId: 'alice',
      senderName: 'Alice',
        channel: 'global',
        text: `msg ${i}`,
        timestamp: Date.now(),
      });
    }
    expect(system.getMessages().length).toBeLessThanOrEqual(500);
    // Oldest should be dropped.
    expect(system.getMessages()[0].id).not.toBe('chat_0');
  });

  it('tracks channel counts', () => {
    const network = makeNetworkAdapter();
    const ui = makeUIAdapter();
    const system = new ChatSystem(network, ui);

    system.receive({ id: '1', senderId: 'a', senderName: 'A', channel: 'global', text: 'g1', timestamp: 1 });
    system.receive({ id: '2', senderId: 'b', senderName: 'B', channel: 'local', text: 'l1', timestamp: 2 });
    system.receive({ id: '3', senderId: 'c', senderName: 'C', channel: 'global', text: 'g2', timestamp: 3 });
    system.receive({ id: '4', senderId: 'd', senderName: 'D', channel: 'lfg', text: 'lf1', timestamp: 4 });

    const counts = system.getChannelCounts();
    expect(counts.global).toBe(2);
    expect(counts.local).toBe(1);
    expect(counts.lfg).toBe(1);
  });

  it('clears all state on clear()', () => {
    const network = makeNetworkAdapter();
    const ui = makeUIAdapter();
    const system = new ChatSystem(network, ui);

    system.receive({ id: '1', senderId: 'a', senderName: 'A', channel: 'global', text: 'g1', timestamp: 1 });
    system.focus();
    expect(system.getMessages().length).toBe(1);
    expect(system.isFocused()).toBe(true);

    system.clear();
    expect(system.getMessages().length).toBe(0);
    expect(system.isFocused()).toBe(false);
  });
});

describe('htmlEscape (XSS protection)', () => {
  it('escapes HTML special characters', () => {
    expect(htmlEscape('<script>alert("xss")</script>')).toBe(
      '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;',
    );
    expect(htmlEscape("Hello & welcome <b>test</b>")).toBe(
      'Hello &amp; welcome &lt;b&gt;test&lt;/b&gt;',
    );
  });

  it('leaves safe text unchanged', () => {
    expect(htmlEscape('Hello world')).toBe('Hello world');
    expect(htmlEscape('')).toBe('');
  });
});

describe('isChatChannel', () => {
  it('accepts valid channels and rejects invalid ones', () => {
    expect(isChatChannel('global')).toBe(true);
    expect(isChatChannel('local')).toBe(true);
    expect(isChatChannel('lfg')).toBe(true);
    expect(isChatChannel('system')).toBe(true);
    expect(isChatChannel('private')).toBe(false);
    expect(isChatChannel('')).toBe(false);
  });
});

describe('CHAT_FOCUS_CHANGED event integration', () => {
  it('emits on focus and blur', () => {
    const network = makeNetworkAdapter();
    const ui = makeUIAdapter();
    const system = new ChatSystem(network, ui);

    const events: Array<{ focused: boolean }> = [];
    const unsub = gameBus.on('CHAT_FOCUS_CHANGED', (e) => events.push(e));

    system.focus();
    system.blur();
    system.focus();

    expect(events.length).toBe(3);
    expect(events[0].focused).toBe(true);
    expect(events[1].focused).toBe(false);
    expect(events[2].focused).toBe(true);

    unsub();
  });
});
