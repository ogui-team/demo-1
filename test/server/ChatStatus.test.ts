// `/afk back at six` through the REAL server ChatSystem — the W1.7 authority
// half.
//
// Same shape as the emote suite: the server resolves, formats and routes;
// the client only draws. The assertions pin the routing (local range, sender
// included) and the NON-properties (no chat line, no persistence).

import { describe, expect, it, beforeEach, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { ChatMessage } from '@shared/contracts';
import { AVATAR_STATUS_DURATIONS_MS } from '@shared/contracts';

const persistence = vi.hoisted(() => ({ appended: [] as ChatMessage[] }));

vi.mock('../../server/src/gameplay/ChatPersistence', () => ({
  appendChatMessage: (message: ChatMessage) => {
    persistence.appended.push(message);
  },
  readLastNMessages: () => [],
  ensureChatHistoryDir: () => {},
}));

import { ChatSystem } from '../../server/src/gameplay/ChatSystem';
import type { PlayerState } from '../../server/src/core/GameSession';

interface FakePlayer {
  id: string;
  ws: { readyState: number; send: (raw: string) => void };
  chats: ChatMessage[];
  statuses: Array<{ playerId: string; kind: string; text: string; durationMs: number }>;
}

function makePlayer(id: string): FakePlayer {
  const chats: ChatMessage[] = [];
  const statuses: Array<{ playerId: string; kind: string; text: string; durationMs: number }> = [];
  return {
    id,
    chats,
    statuses,
    ws: {
      readyState: WebSocket.OPEN,
      send: (raw: string) => {
        const packet = JSON.parse(raw) as {
          type: string;
          message?: ChatMessage;
          playerId?: string;
          kind?: string;
          text?: string;
          durationMs?: number;
        };
        if (packet.type === 'CHAT_MESSAGE' && packet.message) chats.push(packet.message);
        if (packet.type === 'PLAYER_STATUS' && packet.playerId) {
          statuses.push({
            playerId: packet.playerId,
            kind: packet.kind ?? '',
            text: packet.text ?? '',
            durationMs: packet.durationMs ?? 0,
          });
        }
      },
    },
  };
}

function makeSystem(players: FakePlayer[], positions: Record<string, { x: number; y: number; z: number }>) {
  const broadcastAll: unknown[] = [];
  const playerMap = new Map<string, PlayerState>();
  for (const p of players) playerMap.set(p.id, p as unknown as PlayerState);

  const system = new ChatSystem({
    players: playerMap,
    broadcastAll: (message) => { broadcastAll.push(message); },
    sendTo: () => {},
    broadcastOthers: () => {},
    getPlayerPosition: (playerId) => positions[playerId],
  });

  return { system, broadcastAll };
}

const OPEN_WS = { readyState: WebSocket.OPEN } as unknown as WebSocket;

beforeEach(() => {
  persistence.appended.length = 0;
});

describe('/afk — status routing and shape', () => {
  it('delivers the formatted line to the sender and nearby players, nobody far', () => {
    const alice = makePlayer('alice');
    const bob = makePlayer('bob');
    const carol = makePlayer('carol');
    const { system } = makeSystem([alice, bob, carol], {
      alice: { x: 0, y: 0, z: 0 },
      bob: { x: 40, y: 0, z: 0 },
      carol: { x: 500, y: 0, z: 0 },
    });

    expect(system.handleChatSend('alice', 'global', '/afk back at six', OPEN_WS)).toBe(true);

    const expected = {
      playerId: 'alice',
      kind: 'afk',
      text: 'AFK — back at six',
      durationMs: AVATAR_STATUS_DURATIONS_MS.afk,
    };
    expect(alice.statuses).toEqual([expected]);
    expect(bob.statuses).toEqual([expected]);
    expect(carol.statuses).toHaveLength(0);
  });

  it('is not a chat line: no CHAT_MESSAGE, no persistence', () => {
    const alice = makePlayer('alice');
    const { system, broadcastAll } = makeSystem([alice], { alice: { x: 0, y: 0, z: 0 } });

    system.handleChatSend('alice', 'local', '/rp Laurels of the Old Faith', OPEN_WS);

    expect(alice.chats).toHaveLength(0);
    expect(broadcastAll).toHaveLength(0);
    expect(persistence.appended).toHaveLength(0);
    expect(alice.statuses[0]).toMatchObject({ kind: 'rp', text: 'RP — Laurels of the Old Faith' });
  });

  it('escapes HTML in the note like speech', () => {
    const alice = makePlayer('alice');
    const { system } = makeSystem([alice], { alice: { x: 0, y: 0, z: 0 } });

    system.handleChatSend('alice', 'local', '/ooc <b>tea</b>', OPEN_WS);

    expect(alice.statuses[0].text).toBe('OOC — &lt;b&gt;tea&lt;/b&gt;');
  });

  it('accepts all three kinds and refuses near-misses', () => {
    const alice = makePlayer('alice');
    const { system } = makeSystem([alice], { alice: { x: 0, y: 0, z: 0 } });

    for (const [command, kind] of [['/afk', 'afk'], ['/rp', 'rp'], ['/ooc', 'ooc']] as const) {
      expect(system.handleChatSend('alice', 'local', command, OPEN_WS)).toBe(true);
      expect(alice.statuses[alice.statuses.length - 1].kind).toBe(kind);
    }

    // '/aframe' is not a status: it falls through to speech (a CHAT_MESSAGE).
    expect(system.handleChatSend('alice', 'local', '/aframe', OPEN_WS)).toBe(true);
    expect(alice.chats.at(-1)?.text).toBe('/aframe');
  });
});