// `/me` through the REAL server ChatSystem — the authority half.
//
// WHY THIS SUITE EXISTS
// ---------------------
// Chat is the first RP feature in the hub program, and the whole point of an
// emote is that the people standing near you see it and the people across the
// map do not. That is a ROUTING claim, so it can only be proven against the
// component that routes: `server/src/gameplay/ChatSystem.ts`.
//
// The suite deliberately does not test a client helper. The client sends what
// the player typed, on whatever channel button they had selected, and the
// server decides what it means. If this suite is deleted, the failure mode is
// silent: emotes keep working while you are standing still alone, and only stop
// reaching the person next to you — or start reaching the whole server.
//
// PERSISTENCE IS MOCKED, and only persistence. `appendChatMessage` writes to the
// real server data root with `appendFileSync`; a test that exercised it would
// create `data/chat_history.jsonl` inside the repository, and a test that
// deletes it afterwards would race every other suite in the same worker.

import { describe, expect, it, beforeEach, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { ChatMessage } from '@shared/contracts';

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
  received: ChatMessage[];
}

function makePlayer(id: string, name: string): FakePlayer {
  const received: ChatMessage[] = [];
  return {
    id,
    name,
    received,
    ws: {
      readyState: WebSocket.OPEN,
      send: (raw: string) => {
        const packet = JSON.parse(raw) as { type: string; message: ChatMessage };
        if (packet.type === 'CHAT_MESSAGE') received.push(packet.message);
      },
    },
  };
}

/**
 * Build the real ChatSystem over fake players.
 *
 * `positions` is the AOI seam: it is the ONLY thing that decides whether a local
 * message reaches a player, so every test states its distances in metres here
 * rather than asserting on a mocked range check.
 */
function makeSystem(players: FakePlayer[], positions: Record<string, { x: number; y: number; z: number }>) {
  const broadcastAll: Array<{ type: string; message: ChatMessage }> = [];
  const playerMap = new Map<string, PlayerState>();
  for (const p of players) {
    playerMap.set(p.id, p as unknown as PlayerState);
  }

  const system = new ChatSystem({
    players: playerMap,
    broadcastAll: (message) => {
      broadcastAll.push(message as { type: string; message: ChatMessage });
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

describe('/me — emote routing and shape', () => {
  it('delivers an emote only to players within the local range', () => {
    const alice = makePlayer('alice', 'Alice');
    const bob = makePlayer('bob', 'Bob');
    const carol = makePlayer('carol', 'Carol');
    const { system } = makeSystem([alice, bob, carol], {
      alice: { x: 0, y: 0, z: 0 },
      bob: { x: 40, y: 0, z: 0 },        // 40 m: inside CHAT_LOCAL_RANGE_M (64)
      carol: { x: 500, y: 0, z: 0 },     // 500 m: across the map
    });

    expect(system.handleChatSend('alice', 'global', '/me sits by the fire', OPEN_WS)).toBe(true);

    expect(alice.received).toHaveLength(1);
    expect(bob.received).toHaveLength(1);
    expect(carol.received).toHaveLength(0);

    expect(bob.received[0]).toMatchObject({
      senderId: 'alice',
      senderName: 'Alice',
      channel: 'local',
      text: 'sits by the fire',
      kind: 'emote',
    });
  });

  it('cannot be pushed to global by the sender selecting global', () => {
    // This is the authority property. The client's channel button said GLOBAL;
    // the server overrides it for `/me`, because otherwise a single click
    // turns every gesture into a server-wide broadcast.
    const alice = makePlayer('alice', 'Alice');
    const far = makePlayer('far', 'Faraway');
    const { system, broadcastAll } = makeSystem([alice, far], {
      alice: { x: 0, y: 0, z: 0 },
      far: { x: 500, y: 0, z: 0 },
    });

    system.handleChatSend('alice', 'global', '/me waves', OPEN_WS);

    expect(broadcastAll).toHaveLength(0);
    expect(far.received).toHaveLength(0);
    expect(alice.received[0].channel).toBe('local');
  });

  it('strips the command token instead of broadcasting it', () => {
    const alice = makePlayer('alice', 'Alice');
    const { system } = makeSystem([alice], { alice: { x: 0, y: 0, z: 0 } });

    system.handleChatSend('alice', 'local', '/me  draws a dagger  ', OPEN_WS);

    expect(alice.received[0].text).toBe('draws a dagger');
  });

  it('escapes HTML inside an action, same as speech', () => {
    // The escape runs AFTER the command is stripped, so the emote path cannot
    // be the one that forgot to sanitise.
    const alice = makePlayer('alice', 'Alice');
    const { system } = makeSystem([alice], { alice: { x: 0, y: 0, z: 0 } });

    system.handleChatSend('alice', 'local', '/me <script>alert(1)</script>', OPEN_WS);

    expect(alice.received[0].text).not.toContain('<script>');
    expect(alice.received[0].text).toContain('&lt;script&gt;');
  });
});

describe('/me — refusals', () => {
  it('rejects an emote with no action', () => {
    const alice = makePlayer('alice', 'Alice');
    const { system, broadcastAll } = makeSystem([alice], { alice: { x: 0, y: 0, z: 0 } });

    expect(system.handleChatSend('alice', 'local', '/me', OPEN_WS)).toBe(false);
    expect(system.handleChatSend('alice', 'local', '/me    ', OPEN_WS)).toBe(false);

    expect(alice.received).toHaveLength(0);
    expect(broadcastAll).toHaveLength(0);
    expect(persistence.appended).toHaveLength(0);
  });

  it('treats a word starting with /me as ordinary speech', () => {
    const alice = makePlayer('alice', 'Alice');
    const bob = makePlayer('bob', 'Bob');
    const { system } = makeSystem([alice, bob], {
      alice: { x: 0, y: 0, z: 0 },
      bob: { x: 10, y: 0, z: 0 },
    });

    system.handleChatSend('alice', 'local', '/method acting is hard', OPEN_WS);

    expect(alice.received[0]).toMatchObject({
      text: '/method acting is hard',
      kind: 'say',
    });
  });
});

describe('ordinary chat keeps its old shape', () => {
  it('stamps kind "say" on a global message and broadcasts to everyone', () => {
    const alice = makePlayer('alice', 'Alice');
    const { system, broadcastAll } = makeSystem([alice], { alice: { x: 0, y: 0, z: 0 } });

    expect(system.handleChatSend('alice', 'global', 'hello world', OPEN_WS)).toBe(true);

    expect(broadcastAll).toHaveLength(1);
    expect(broadcastAll[0].message).toMatchObject({
      channel: 'global',
      text: 'hello world',
      kind: 'say',
    });
  });

  it('persists BEFORE it broadcasts', () => {
    // The docblock in ChatSystem claims "Persist before broadcast so history is
    // durable". This proves the order rather than trusting the comment: the
    // broadcast observes the already-appended line.
    const alice = makePlayer('alice', 'Alice');
    const playerMap = new Map<string, PlayerState>();
    playerMap.set('alice', alice as unknown as PlayerState);

    let appendedWhenBroadcast = -1;
    const system = new ChatSystem({
      players: playerMap,
      broadcastAll: () => {
        appendedWhenBroadcast = persistence.appended.length;
      },
      sendTo: () => {},
      broadcastOthers: () => {},
      getPlayerPosition: () => ({ x: 0, y: 0, z: 0 }),
    });

    system.handleChatSend('alice', 'global', 'durable?', OPEN_WS);

    expect(appendedWhenBroadcast).toBe(1);
  });

  it('does not invent a kind on server-generated system lines', () => {
    // `kind` is optional precisely because lines written before it existed have
    // none. `sendSystemMessage` keeps omitting it, which is the proof that the
    // field means "absent = say" rather than "every producer must fill it in".
    const alice = makePlayer('alice', 'Alice');
    const { system, broadcastAll } = makeSystem([alice], { alice: { x: 0, y: 0, z: 0 } });

    system.sendSystemMessage('Alice discovered Sunwell Meadow');

    const message = broadcastAll[0].message;
    expect(message.channel).toBe('system');
    expect(message.kind).toBeUndefined();
  });
});
