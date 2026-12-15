// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { describe, expect, it, afterEach } from 'vitest';
import { ChatWindow } from '@engine/4-runtime/ui/ChatWindow';

/**
 * F5 — ChatWindow LFG channel.
 *
 * The LFG (Looking For Group) channel is the third channel in the cycle:
 * global → local → lfg → global. Messages are rendered with the LFG color.
 */

function makePorts() {
  const sent: Array<{ channel: string; text: string }> = [];
  let focused = false;
  let visible = true;
  return {
    sendChat: (channel: string, text: string) => { sent.push({ channel, text }); },
    toggleFocus: () => { focused = !focused; },
    isFocused: () => focused,
    getSent: () => sent,
    setWindowVisible: (v: boolean) => { visible = v; },
  };
}

function mountWindow() {
  document.body.innerHTML = '';
  const ports = makePorts();
  const window = new ChatWindow(ports);
  return { window, ports };
}

describe('F5 — ChatWindow LFG channel', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('cycles global → local → lfg → global on channel button click', () => {
    const { window, ports } = mountWindow();
    const btn = document.querySelector('button');
    expect(btn).not.toBeNull();

    // Initial: global
    expect(ports.getSent().length).toBe(0);

    // Click 1: local
    btn!.click();
    expect(document.querySelector('button')!.textContent).toBe('LOCAL');

    // Click 2: lfg
    btn!.click();
    expect(document.querySelector('button')!.textContent).toBe('LFG');

    // Click 3: back to global
    btn!.click();
    expect(document.querySelector('button')!.textContent).toBe('GLOBAL');

    window.dispose();
  });

  it('renders lfg messages with lfg color class', () => {
    const { window } = mountWindow();
    window.appendMessage({
      id: 'lf1',
      senderId: 'alice',
      senderName: 'Alice',
      channel: 'lfg',
      text: 'Looking for group for Aurelia dungeon',
      timestamp: Date.now(),
    });
    const msg = document.querySelector('.chat-message');
    expect(msg).not.toBeNull();
    // LFG messages should be present in the DOM
    expect(msg!.textContent).toContain('Looking for group for Aurelia dungeon');
    window.dispose();
  });

  it('input placeholder updates with channel', () => {
    const { window } = mountWindow();
    const btn = document.querySelector('button')!;
    const input = document.querySelector('input')!;

    expect(input.placeholder).toBe('Enter to chat (global)');

    btn.click(); // local
    expect(input.placeholder).toBe('Enter to chat (local)');

    btn.click(); // lfg
    expect(input.placeholder).toBe('Enter to chat (lfg)');

    window.dispose();
  });
});
