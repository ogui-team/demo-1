// @vitest-environment happy-dom
//
// CAPTIONS FOR NPC VOICE LINES
// ============================
//
// An NPC line is spoken. The dialogue box is the interactive reading of it,
// but a caption is the reading that a player who cannot hear the line, or
// who is looking at the world rather than at the box, needs.
//
// Two properties matter, and they pull in opposite directions:
//
//   1. The caption must EXIST when captions are on, carry the speaker and
//      the line, and be announced politely to assistive technology.
//   2. Turning captions off must NOT take the dialogue away. The caption is
//      an addition; the dialogue box is the game.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import { NPCConversationUI } from '@engine/4-runtime/ui/NPCConversationUI';
import {
  invalidateAccessibilityCache,
  setCaptionsEnabled,
} from '@engine/2-systems/render/ui/AccessibilityPreferences';

const OPTIONS = [
  { kind: 'chitchat' as const, label: 'Chitchat', enabled: true },
];

function captionElement(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.npc-caption');
}

describe('NPCConversationUI — the caption strip', () => {
  let ui: NPCConversationUI;

  beforeEach(() => {
    window.localStorage.clear();
    invalidateAccessibilityCache();
    setCaptionsEnabled(true);
    ui = new NPCConversationUI();
  });

  afterEach(() => {
    ui.dispose();
    document.body.innerHTML = '';
    window.localStorage.clear();
    invalidateAccessibilityCache();
  });

  it('captions the NPC line when captions are on', () => {
    ui.open('npc_1', 'Marta the Quartermaster', 'The north road is closed.', OPTIONS);

    const caption = captionElement();
    expect(caption).not.toBeNull();
    expect(caption?.textContent).toContain('Marta the Quartermaster');
    expect(caption?.textContent).toContain('The north road is closed.');
  });

  it('announces the caption politely rather than interrupting', () => {
    ui.open('npc_1', 'Marta', 'The north road is closed.', OPTIONS);
    const caption = captionElement();
    expect(caption?.getAttribute('role')).toBe('status');
    expect(caption?.getAttribute('aria-live')).toBe('polite');
    expect(caption?.getAttribute('aria-atomic')).toBe('true');
  });

  it('shows NO caption when the player turned captions off', () => {
    setCaptionsEnabled(false);
    ui.open('npc_1', 'Marta', 'The north road is closed.', OPTIONS);
    expect(captionElement()).toBeNull();
  });

  it('keeps the dialogue box when captions are off — the caption is an ADDITION', () => {
    setCaptionsEnabled(false);
    ui.open('npc_1', 'Marta', 'The north road is closed.', OPTIONS);
    const dialogue = document.querySelector('.npc-dialogue');
    expect(dialogue?.textContent).toBe('The north road is closed.');
  });

  it('removes the caption when the conversation closes', () => {
    ui.open('npc_1', 'Marta', 'The north road is closed.', OPTIONS);
    expect(captionElement()).not.toBeNull();
    ui.close();
    expect(captionElement()).toBeNull();
  });

  it('removes the caption when the UI is disposed', () => {
    ui.open('npc_1', 'Marta', 'The north road is closed.', OPTIONS);
    expect(captionElement()).not.toBeNull();
    ui.dispose();
    expect(captionElement()).toBeNull();
  });

  it('replaces the caption when a new line arrives, so the same words are announced again', () => {
    ui.open('npc_1', 'Marta', 'The north road is closed.', OPTIONS);
    const first = captionElement();
    ui.open('npc_1', 'Marta', 'The north road is closed.', OPTIONS);
    const second = captionElement();
    expect(second).not.toBeNull();
    // A new element, not a mutated one: assistive technology announces a
    // CHANGE, and an unchanged caption says nothing the second time.
    expect(second).not.toBe(first);
  });

  it('shows the caption even without a speaker name', () => {
    ui.open('npc_1', '', 'Someone is watching.', OPTIONS);
    const caption = captionElement();
    expect(caption).not.toBeNull();
    expect(caption?.textContent).toContain('Someone is watching.');
  });
});
