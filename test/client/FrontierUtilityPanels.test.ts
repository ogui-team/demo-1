// @vitest-environment happy-dom
//
// The frontier utility panels (bank / friends / tips) are reachable UI: the
// whole point is that a real key opens a real panel and a real click sends a
// real command. A suite that called the render methods directly would prove the
// panel draws, not that a player can reach it — the §1 "unreachable modal"
// trap. So every case here drives a KeyboardEvent through `window` and clicks
// the actual buttons.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FrontierUtilityPanels } from '../../client/src/4-runtime/ui/FrontierUtilityPanels';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { invalidateKeybindingCache, resetAllBindings } from '@engine/0-foundation/foundation/KeybindingStore';

function makePanels(overrides: Partial<{ connected: boolean; items: Array<{ instanceId: string; itemId: string; quantity: number }> }> = {}) {
  const sendCommand = vi.fn();
  const panels = new FrontierUtilityPanels({
    sendCommand,
    getInventory: () => ({
      getInventory: () => ({ items: overrides.items ?? [{ instanceId: 'i1', itemId: 'health_small', quantity: 3 }] }),
      getCatalogItem: (itemId: string) => ({ label: itemId === 'health_small' ? 'Health Potion' : itemId }),
    }),
    isConnected: () => overrides.connected ?? true,
  });
  return { panels, sendCommand };
}

function press(code: string, key?: string): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { code, key: key ?? code, bubbles: true }));
}

describe('FrontierUtilityPanels', () => {
  beforeEach(() => {
    resetAllBindings();
    invalidateKeybindingCache();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('opens the bank on the bank key and closes on Escape', () => {
    const { panels } = makePanels();
    panels.setActive(true);
    try {
      press('KeyN');
      expect(document.getElementById('bank-panel')).not.toBeNull();
      // Deposit button sends a bank_deposit intent for the held item.
      const depositBtn = [...document.querySelectorAll('#bank-panel button')]
        .find((b) => b.textContent === 'Deposit') as HTMLButtonElement | undefined;
      expect(depositBtn).toBeDefined();
      depositBtn!.click();

      press('Escape');
      expect(document.getElementById('bank-panel')).toBeNull();
    } finally {
      panels.dispose();
    }
  });

  it('sends a bank_deposit intent when Deposit is clicked', () => {
    const { panels, sendCommand } = makePanels();
    panels.setActive(true);
    try {
      press('KeyN');
      const depositBtn = [...document.querySelectorAll('#bank-panel button')]
        .find((b) => b.textContent === 'Deposit') as HTMLButtonElement;
      depositBtn.click();
      expect(sendCommand).toHaveBeenCalledWith('bank_deposit', { itemId: 'health_small', count: 3 });
    } finally {
      panels.dispose();
    }
  });

  it('opens the friends list and adds a friend by id', () => {
    const { panels, sendCommand } = makePanels();
    panels.setActive(true);
    try {
      press('KeyL');
      const panel = document.getElementById('friends-panel');
      expect(panel).not.toBeNull();
      const input = panel!.querySelector('#friends-input') as HTMLInputElement;
      input.value = 'usr_bob';
      const addBtn = [...panel!.querySelectorAll('button')]
        .find((b) => b.textContent === 'Add friend') as HTMLButtonElement;
      addBtn.click();
      expect(sendCommand).toHaveBeenCalledWith('social_add_friend', { friendId: 'usr_bob' });
    } finally {
      panels.dispose();
    }
  });

  it('reflects the server list and shows a failure reason', () => {
    const { panels } = makePanels();
    panels.setActive(true);
    try {
      press('KeyL');
      const panel = document.getElementById('friends-panel')!;
      // The server pushes the whole list; the panel adopts it wholesale.
      gameBus.emit('SOCIAL_STATE_CHANGED', {
        entries: [
          { kind: 'friend', playerId: 'usr_amy' },
          { kind: 'ignore', playerId: 'usr_spam' },
        ],
      });
      const bodyText = panel.querySelector('.util-friends-body')!.textContent ?? '';
      expect(bodyText).toContain('usr_amy');
      expect(bodyText).toContain('usr_spam');

      // A failed mutation must be VISIBLE, not a silent click.
      gameBus.emit('SOCIAL_RESULT', { ok: false, reason: 'already-ignored' });
      expect(panel.querySelector('.util-friends-status')!.textContent).toBe('already-ignored');
    } finally {
      panels.dispose();
    }
  });

  it('replaces the list on removal (server resends the whole state)', () => {
    const { panels } = makePanels();
    panels.setActive(true);
    try {
      press('KeyL');
      const panel = document.getElementById('friends-panel')!;
      gameBus.emit('SOCIAL_STATE_CHANGED', {
        entries: [
          { kind: 'friend', playerId: 'usr_amy' },
          { kind: 'friend', playerId: 'usr_bob' },
        ],
      });
      // Server processed a remove and pushed the list without usr_bob.
      gameBus.emit('SOCIAL_STATE_CHANGED', { entries: [{ kind: 'friend', playerId: 'usr_amy' }] });
      const bodyText = panel.querySelector('.util-friends-body')!.textContent ?? '';
      expect(bodyText).toContain('usr_amy');
      expect(bodyText).not.toContain('usr_bob');
    } finally {
      panels.dispose();
    }
  });

  it('opens the tips card and advances to the next tip', () => {
    const { panels } = makePanels();
    panels.setActive(true);
    try {
      press('KeyH');
      const panel = document.getElementById('tips-panel');
      expect(panel).not.toBeNull();
      const text = panel!.querySelector('#tips-text') as HTMLElement;
      const first = text.textContent;
      const nextBtn = [...panel!.querySelectorAll('button')]
        .find((b) => b.textContent === 'Next') as HTMLButtonElement;
      nextBtn.click();
      expect(text.textContent).not.toBe(first);
    } finally {
      panels.dispose();
    }
  });

  it('does not open the bank when the socket is not connected', () => {
    const { panels } = makePanels({ connected: false });
    panels.setActive(true);
    try {
      press('KeyN');
      expect(document.getElementById('bank-panel')).toBeNull();
    } finally {
      panels.dispose();
    }
  });

  it('stops responding after setActive(false)', () => {
    const { panels } = makePanels();
    panels.setActive(true);
    panels.setActive(false);
    press('KeyN');
    expect(document.getElementById('bank-panel')).toBeNull();
    panels.dispose();
  });

  it('still opens exactly once after a mode round-trip (listener not doubled)', () => {
    const { panels } = makePanels();
    panels.setActive(true);
    panels.setActive(false);
    panels.setActive(true); // re-entry must NOT add a second keydown listener
    try {
      press('KeyN');
      // Two listeners would toggle the bank open then closed; one leaves it open.
      expect(document.getElementById('bank-panel')).not.toBeNull();
    } finally {
      panels.dispose();
    }
  });
});