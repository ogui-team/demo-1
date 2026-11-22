// `/wave` through the REAL server ChatSystem — the W1.3 authority half.
//
// WHY THIS SUITE EXISTS
// ---------------------
// An emote pose is only worth anything if the RIGHT people see it: the player
// themselves, the people next to them, and nobody across the map. That is a
// routing claim against `server/src/gameplay/ChatSystem.ts`, the same seam
// the `/me` suite covers — and the same trap applies: a pose that silently
// reached the whole server, or never reached the emoter, looks fine in
// singleplayer and broken only in the hub.
//
// The suite also pins the NON-properties: an emote is not a chat line (no
// persistence, no CHAT_MESSAGE), and unknown slash text stays speech.

import { describe, expect, it, beforeEach, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { AvatarEmoteId, ChatMessage } from '@shared/contracts';
import { AVATAR_EMOTE_DURATIONS_MS } from '@shared/contracts';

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

// ── Harness ────────────────────────────────────────────────────────────────

interface FakePlayer {
  id: string;
  name: string;
  ws: { readyState: number; send: (raw: string) => void };
  chats: ChatMessage[];
  emotes: Array<{ playerId: string; emoteId: AvatarEmoteId; durationMs: number }>;
}

function makePlayer(id: string, name: string): FakePlayer {
  const chats: ChatMessage[] = [];
  const emotes: Array<{ playerId: string; emoteId: AvatarEmoteId; durationMs: number }> = [];
  return {
    id,
    name,
    chats,
    emotes,
    ws: {
      readyState: WebSocket.OPEN,
      send: (raw: string) => {
        const packet = JSON.parse(raw) as {
          type: string;
          message?: ChatMessage;
          playerId?: string;
          emoteId?: AvatarEmoteId;
          durationMs?: number;
        };
        if (packet.type === 'CHAT_MESSAGE' && packet.message) chats.push(packet.message);
        if (packet.type === 'AVATAR_EMOTE' && packet.playerId && packet.emoteId) {
          emotes.push({ playerId: packet.playerId, emoteId: packet.emoteId, durationMs: packet.durationMs ?? 0 });
        }
      },
    },
  };
}

function makeSystem(players: FakePlayer[], positions: Record<string, { x: number; y: number; z: number }>) {
  const broadcastAll: unknown[] = [];
  const playerMap = new Map<string, PlayerState>();
  for (const p of players) {
    playerMap.set(p.id, p as unknown as PlayerState);
  }

  const system = new ChatSystem({
    players: playerMap,
    broadcastAll: (message) => {
      broadcastAll.push(message);
    },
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

// ── Tests ──────────────────────────────────────────────────────────────────

describe('/wave — emote pose routing and shape', () => {
  it('delivers the pose to the emoter and nearby players, nobody far away', () => {
    const alice = makePlayer('alice', 'Alice');
    const bob = makePlayer('bob', 'Bob');
    const carol = makePlayer('carol', 'Carol');
    const { system } = makeSystem([alice, bob, carol], {
      alice: { x: 0, y: 0, z: 0 },
      bob: { x: 40, y: 0, z: 0 },
      carol: { x: 500, y: 0, z: 0 },
    });

    expect(system.handleChatSend('alice', 'global', '/wave', OPEN_WS)).toBe(true);

    // The SENDER is included: their own avatar needs the pose too.
    expect(alice.emotes).toEqual([
      { playerId: 'alice', emoteId: 'wave', durationMs: AVATAR_EMOTE_DURATIONS_MS.wave },
    ]);
    expect(bob.emotes).toHaveLength(1);
    expect(carol.emotes).toHaveLength(0);
  });

  it('is not a chat line: no CHAT_MESSAGE, no persistence', () => {
    // The transcript is for words. A pose in the chat log would read as a
    // broken command, and persisting it would put "/wave" in every future
    // player's history for nothing.
    const alice = makePlayer('alice', 'Alice');
    const { system, broadcastAll } = makeSystem([alice], { alice: { x: 0, y: 0, z: 0 } });

    system.handleChatSend('alice', 'local', '/dance', OPEN_WS);

    expect(alice.chats).toHaveLength(0);
    expect(broadcastAll).toHaveLength(0);
    expect(persistence.appended).toHaveLength(0);
    expect(alice.emotes[0].emoteId).toBe('dance');
  });

  it('carries the server-authored duration, never a client-invented one', () => {
    const alice = makePlayer('alice', 'Alice');
    const { system } = makeSystem([alice], { alice: { x: 0, y: 0, z: 0 } });

    system.handleChatSend('alice', 'global', '/salute', OPEN_WS);

    expect(alice.emotes[0].durationMs).toBe(AVATAR_EMOTE_DURATIONS_MS.salute);
  });

  it('accepts every emote id as a command', () => {
    for (const [command, id] of [
      ['/sit', 'sit'],
      ['/kneel', 'kneel'],
      ['/point', 'point'],
      ['/lean', 'lean'],
      ['/wave', 'wave'],
      ['/dance', 'dance'],
      ['/salute', 'salute'],
    ] as const) {
      const alice = makePlayer(`p-${id}`, id);
      const { system } = makeSystem([alice], { [`p-${id}`]: { x: 0, y: 0, z: 0 } });
      expect(system.handleChatSend(`p-${id}`, 'global', command, OPEN_WS)).toBe(true);
      expect(alice.emotes[0].emoteId).toBe(id);
    }
  });

  it('keeps unknown slash text as speech', () => {
    // '/wave2' is not a command: the parser returns null and the line falls
    // through to the chat path, exactly like '/method acting'.
    const alice = makePlayer('alice', 'Alice');
    const bob = makePlayer('bob', 'Bob');
    const { system } = makeSystem([alice, bob], {
      alice: { x: 0, y: 0, z: 0 },
      bob: { x: 10, y: 0, z: 0 },
    });

    system.handleChatSend('alice', 'local', '/wave2', OPEN_WS);

    expect(alice.emotes).toHaveLength(0);
    expect(bob.emotes).toHaveLength(0);
    expect(bob.chats[0]).toMatchObject({ text: '/wave2', kind: 'say' });
  });

  it('falls back to everyone when the sender cannot be located', () => {
    // Same fallback as broadcastLocal: a missing position must not swallow
    // the pose. Rare (the player is always in the map), but the fallback is
    // the honest answer rather than silence.
    const alice = makePlayer('alice', 'Alice');
    const bob = makePlayer('bob', 'Bob');
    const { system, broadcastAll } = makeSystem([alice, bob], {
      bob: { x: 10, y: 0, z: 0 },
    });

    system.handleChatSend('alice', 'local', '/wave', OPEN_WS);

    expect(alice.emotes).toHaveLength(0); // not in `players` positions → no direct send
    expect(broadcastAll).toHaveLength(1);
  });
});