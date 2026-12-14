import { describe, expect, it } from 'vitest';

import { protocol } from './loadHarnessApi';
import { SNAPSHOT_SCHEMA_VERSION } from '@shared/contracts';

/**
 * THE HANDSHAKE
 * ==============
 *
 * The server refuses a `HOST_GAME` or a `PLAYER_JOIN` whose protocol envelope does
 * not match its own. A headless client has no browser handshake to copy, so it asks.
 *
 * TWO THINGS ARE PINNED HERE, and they are the two ways this can go wrong:
 *
 *   1. The harness must not INVENT a handshake. A malformed answer from the server's
 *      own helper is a FAILURE, not a default — a default here would be a fabricated
 *      protocol that the server then rejects, and the report would say "the handshake
 *      was read".
 *
 *   2. The FALLBACK must agree with the server. The harness can recompute the
 *      envelope locally from the same collider config when ts-node is unavailable.
 *      That recomputation is a second copy of the checksum algorithm, so it is
 *      CHECKED against the server's own answer — and the check is what turns "the
 *      fallback might be wrong" into "the fallback was checked and agreed".
 */
describe('load harness protocol handshake', () => {
  describe('parseHandshake', () => {
    it('reads the envelope the server answers with', () => {
      const parsed = protocol.parseHandshake(JSON.stringify({
        collisionAuthority: { version: 1, checksum: '8917b941' },
        snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION,
      }));
      expect(parsed.collisionAuthority.version).toBe(1);
      expect(parsed.collisionAuthority.checksum).toBe('8917b941');
      expect(parsed.snapshotSchemaVersion).toBe(SNAPSHOT_SCHEMA_VERSION);
    });

    it('THROWS on text that is not JSON rather than returning a default', () => {
      expect(() => protocol.parseHandshake('not json at all')).toThrow(/did not answer with JSON/);
    });

    it('THROWS on a JSON answer that is not a handshake', () => {
      expect(() => protocol.parseHandshake(JSON.stringify({ hello: 'world' }))).toThrow(/not a handshake/);
    });
  });

  describe('compareHandshake', () => {
    const sent = {
      collisionAuthority: { version: 1, checksum: 'abc' },
      snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION,
    };

    it('agrees when the server answered with the same envelope', () => {
      const result = protocol.compareHandshake(sent, {
        collisionAuthority: { version: 1, checksum: 'abc' },
        snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION,
      });
      expect(result.agreed).toBe(true);
      expect(result.differences).toEqual([]);
    });

    it('names the field that differs', () => {
      const result = protocol.compareHandshake(sent, {
        collisionAuthority: { version: 1, checksum: 'DIFFERENT' },
        snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION,
      });
      expect(result.agreed).toBe(false);
      expect(result.differences.join(' ')).toContain('checksum');
    });

    it('does not agree when one side is missing', () => {
      expect(protocol.compareHandshake(sent, null).agreed).toBe(false);
      expect(protocol.compareHandshake(null, sent).agreed).toBe(false);
    });
  });

  describe('the checksum algorithm', () => {
    it('is stable for the same input and different for a different one', () => {
      const a = protocol.computeChecksum({ b: 2, a: 1 });
      const b = protocol.computeChecksum({ a: 1, b: 2 });
      const c = protocol.computeChecksum({ a: 1, b: 3 });
      expect(a).toBe(b);
      expect(a).not.toBe(c);
    });

    it('sorts the keys, so the object literal order does not change the hash', () => {
      expect(protocol.stableStringify({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
    });
  });

  describe('the local fallback', () => {
    it('AGREES with the server\'s own handshake', async () => {
      const server = await protocol.readServerHandshake();
      const local = await protocol.recomputeHandshakeLocally();
      expect(local.provenance).toBe('local-recompute');
      expect(server.provenance).toBe('server');
      const comparison = protocol.compareHandshake(local.protocol, server.protocol);
      expect(
        comparison.differences.join('; '),
      ).toBe('');
      expect(comparison.agreed).toBe(true);
    }, 180_000);
  });
});
