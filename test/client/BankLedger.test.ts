/**
 * BankLedger — the client's server-authoritative bank view.
 *
 * Pins the three guarantees that make the bank safe to build a panel on:
 *   1. slots change ONLY from a server BANK_STATE_CHANGED message (never from a
 *      local guess),
 *   2. every mutation is an intent sent to the server with the right command and
 *      payload,
 *   3. dispose() stops the ledger reacting (a P-toggle must not leave a zombie
 *      listener folding stale slots into a new session).
 */

import { describe, expect, it, vi } from 'vitest';

import { gameBus } from '@engine/1-kernel/core/public-api';
import { BankLedger, type BankCommandName } from '../../client/src/4-runtime/ui/BankLedger';

function makePort() {
  const sent: Array<{ command: BankCommandName; data: Record<string, unknown> }> = [];
  return {
    sent,
    port: {
      send: (command: BankCommandName, data: Record<string, unknown>) => {
        sent.push({ command, data });
      },
    },
  };
}

describe('BankLedger', () => {
  it('adopts the slots from a server BANK_STATE_CHANGED', () => {
    const { port } = makePort();
    const ledger = new BankLedger(port);
    try {
      gameBus.emit('BANK_STATE_CHANGED', {
        slots: [
          { itemId: 'health_small', count: 5 },
          { itemId: 'ammo_9mm', count: 30 },
        ],
      });
      expect(ledger.getSlots()).toEqual([
        { itemId: 'health_small', count: 5 },
        { itemId: 'ammo_9mm', count: 30 },
      ]);
    } finally {
      ledger.dispose();
    }
  });

  it('sends a bank_state intent on requestState', () => {
    const { port, sent } = makePort();
    const ledger = new BankLedger(port);
    try {
      ledger.requestState();
      expect(sent).toEqual([{ command: 'bank_state', data: {} }]);
    } finally {
      ledger.dispose();
    }
  });

  it('sends deposit/withdraw intents with the item and count', () => {
    const { port, sent } = makePort();
    const ledger = new BankLedger(port);
    try {
      ledger.deposit('health_small', 3);
      ledger.withdraw('ammo_9mm', 12);
      expect(sent).toEqual([
        { command: 'bank_deposit', data: { itemId: 'health_small', count: 3 } },
        { command: 'bank_withdraw', data: { itemId: 'ammo_9mm', count: 12 } },
      ]);
    } finally {
      ledger.dispose();
    }
  });

  it('folds a single-slot BANK_RESULT into the held slots', () => {
    const { port } = makePort();
    const ledger = new BankLedger(port);
    try {
      gameBus.emit('BANK_STATE_CHANGED', { slots: [{ itemId: 'health_small', count: 5 }] });
      gameBus.emit('BANK_RESULT', { ok: true, slot: { itemId: 'stim_pack', count: 2 } });
      expect(ledger.getSlots()).toEqual([
        { itemId: 'health_small', count: 5 },
        { itemId: 'stim_pack', count: 2 },
      ]);
    } finally {
      ledger.dispose();
    }
  });

  it('stops reacting after dispose', () => {
    const { port } = makePort();
    const ledger = new BankLedger(port);
    ledger.dispose();
    gameBus.emit('BANK_STATE_CHANGED', { slots: [{ itemId: 'health_small', count: 9 }] });
    expect(ledger.getSlots()).toEqual([]);
  });
});