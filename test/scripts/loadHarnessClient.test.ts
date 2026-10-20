import { describe, expect, it } from 'vitest';

import { client } from './loadHarnessApi';

/**
 * THE CLIENT, AND THE TWO THINGS IT GETS WRONG IF IT IS CARELESS
 * ================================================================
 *
 * 1. THE ENCODING. `ws` 8.22 hands a TEXT frame to the `message` listener as a
 *    **Buffer** with `isBinary === false`. The first version of this harness decided
 *    "string means text, anything else means binary" and therefore filed the
 *    `AUTH_CONTEXT`, the `LOBBY_UPDATE` and the `JOIN_ACK` under "BINARY" — and then
 *    timed out waiting for a `JOIN_ACK` that had already arrived. The first run of
 *    the harness failed exactly this way.
 *
 * 2. THE IDENTITY. The server mints a guest identity from the connection's own
 *    address, so two headless sockets from one machine resolve to the SAME player.
 *    A harness that reports "16 clients" while the server saw ONE player is a
 *    harness reporting a number it did not observe. Each client carries its own
 *    `guest_id` cookie, and the ids are asserted here to be distinct AND to match
 *    the server's own pattern.
 */
describe('load harness simulated client', () => {
  describe('classifyFrame', () => {
    it('reads a TEXT frame that the socket library delivered as a Buffer', () => {
      // This is the shape `ws` 8.22 actually delivers: a Buffer, with isBinary false.
      const frame = Buffer.from(JSON.stringify({ type: 'JOIN_ACK', roomId: 'lobby_1' }), 'utf8');
      const classified = client.classifyFrame(frame, false);
      expect(classified.type).toBe('JOIN_ACK');
      expect(classified.parsed?.roomId).toBe('lobby_1');
    });

    it('reads a TEXT frame that arrived as a string', () => {
      const classified = client.classifyFrame(JSON.stringify({ type: 'GAME_START' }), false);
      expect(classified.type).toBe('GAME_START');
    });

    it('files a BINARY frame as binary and does not pretend to parse it', () => {
      const classified = client.classifyFrame(Buffer.from([0x44, 0x57, 0x02]), true);
      expect(classified.type).toBe('BINARY');
      expect(classified.parsed).toBeNull();
    });

    it('reads the server tick out of a binary snapshot through the shared reader', () => {
      const reader = {
        read: () => ({ type: 'WORLD_DELTA', tick: 4242, entityCount: 7 }),
      };
      const classified = client.classifyFrame(Buffer.from([0x44, 0x57]), true, reader);
      expect(classified.type).toBe('WORLD_DELTA');
      expect(classified.tick).toBe(4242);
      expect(classified.entityCount).toBe(7);
    });

    it('reports an unreadable frame as unreadable rather than as a type', () => {
      const classified = client.classifyFrame(Buffer.from('not json'), false);
      expect(classified.type).toBe('unparseable');
      expect(classified.parsed).toBeNull();
    });
  });

  describe('guestIdFor', () => {
    it('produces an id the server\'s cookie pattern accepts', () => {
      // The server reads the cookie with ^[A-Za-z0-9_-]{16,64}$ and mints
      // `guest_<cookie>` from it. An id outside that pattern is a client that
      // silently collapses onto the shared per-machine guest identity.
      const id = client.guestIdFor(0, 'abc123');
      expect(id).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    });

    it('produces a DIFFERENT id for every client', () => {
      const ids = Array.from({ length: 32 }, (_, index) => client.guestIdFor(index, 'abc123'));
      expect(new Set(ids).size).toBe(32);
    });

    it('produces a different id for a different run, so two runs do not share inventory', () => {
      expect(client.guestIdFor(0, 'runA')).not.toBe(client.guestIdFor(0, 'runB'));
    });
  });

  describe('the measurement window', () => {
    it('counts the frames that arrived INSIDE the window and ignores the ones outside', () => {
      const simulated = new client.SimulatedClient({
        url: 'ws://127.0.0.1:1',
        index: 0,
        runId: 'test',
      });
      simulated.frames.push({ type: 'WORLD_DELTA', bytes: 100, at: 1_000, tick: 1 });
      simulated.frames.push({ type: 'WORLD_DELTA', bytes: 200, at: 2_000, tick: 2 });
      simulated.frames.push({ type: 'WORLD_DELTA', bytes: 400, at: 3_000, tick: 3 });
      simulated.frames.push({ type: 'WORLD_DELTA', bytes: 800, at: 4_000, tick: 4 });

      const summary = simulated.summary({ start: 2_000, end: 3_000 });
      expect(summary.frames).toBe(2);
      expect(summary.bytesReceived).toBe(600);
      expect(summary.stateFrames).toBe(2);
    });

    it('reports the LIFETIME channels too, so a failed run still shows what arrived', () => {
      const simulated = new client.SimulatedClient({
        url: 'ws://127.0.0.1:1',
        index: 0,
        runId: 'test',
      });
      simulated.frames.push({ type: 'JOIN_ACK', bytes: 50, at: 500, tick: null });
      const summary = simulated.summary({ start: 1_000, end: 2_000 });
      expect(summary.frames).toBe(0);
      expect(summary.lifetimeChannels.map((entry) => entry.type)).toContain('JOIN_ACK');
    });
  });
});
