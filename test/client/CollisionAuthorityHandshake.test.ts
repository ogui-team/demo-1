/**
 * The frontier geometry fingerprint, as the CLIENT computes it.
 *
 * WHY THIS IS A SEPARATE FILE FROM `test/server/AureliaStructureColliders.test.ts`
 * -------------------------------------------------------------------------------
 * That suite covers the shared layout table and the server authority. This one covers
 * the client authority, which reaches `gameBus` through `@engine/1-kernel` — a client
 * dependency chain that has no business being dragged into a server-side test module.
 * So it lives here, where client dependencies are the norm.
 *
 * WHAT IS BEING PROVEN
 * --------------------
 * The post-build comparison is the half of the drift check the protocol handshake
 * cannot do. `GAME_START` arrives before the world builder runs, so at protocol time
 * the local fingerprint is the shared table compared against ITSELF — a green check
 * that proves nothing. After the build, the local side is the boxes the builder
 * actually produced from its own literals, arrived at independently of the server's
 * copy of the shared table.
 *
 * So this is the check that can actually fail, and it has three outcomes worth
 * pinning: it matches, it cannot run, or it refuses.
 */

import { describe, expect, it } from 'vitest';

import { CollisionAuthoritySystem } from '../../client/src/3-network/network/CollisionAuthoritySystem';
import {
  buildAureliaStructureColliders,
  computeGeometryChecksum,
  getAureliaStructureColliderChecksum,
  type AureliaStructureBox,
} from '@shared/contracts';

const BOXES: readonly AureliaStructureBox[] = buildAureliaStructureColliders();
/** What the server would advertise: the hash of the shared table's own boxes. */
const SERVER_CHECKSUM = computeGeometryChecksum(BOXES);

/** A client that renamed and reordered them, the way the world builder's would be. */
const AS_THE_BUILDER_NAMES_THEM: readonly AureliaStructureBox[] = BOXES
  .map((entry, index) => ({ ...entry, id: `aurelia-blocker-${index}` }))
  .reverse();

describe('the client collider fingerprint', () => {
  it('falls back to the shared table before the builder has run', () => {
    // The honest weaker claim, and it must be IDENTIFIABLE. A caller that cannot
    // tell the fallback from the real thing will read a check that proved nothing as
    // one that proved something.
    const authority = new CollisionAuthoritySystem();

    expect(authority.isStructureFingerprintAuthoritative()).toBe(false);
    expect(authority.getLocalColliderChecksum()).toBe(getAureliaStructureColliderChecksum());
  });

  it('becomes authoritative once the builder registers its geometry', () => {
    const authority = new CollisionAuthoritySystem();
    authority.setDeclaredStructureColliders(AS_THE_BUILDER_NAMES_THEM);

    expect(authority.isStructureFingerprintAuthoritative()).toBe(true);
  });

  it('hashes geometry only, so the builder and the table agree on naming', () => {
    // Different ids, reversed order, same walls. If this failed, every launch would
    // abort — the check would be correct and useless.
    const authority = new CollisionAuthoritySystem();
    authority.setDeclaredStructureColliders(AS_THE_BUILDER_NAMES_THEM);

    expect(authority.getLocalColliderChecksum()).toBe(SERVER_CHECKSUM);
  });
});

describe('verifyRemoteColliderChecksum', () => {
  it('MATCHES when the built geometry is the server geometry', () => {
    const authority = new CollisionAuthoritySystem();
    authority.setDeclaredStructureColliders(AS_THE_BUILDER_NAMES_THEM);
    authority.noteRemoteColliderChecksum(SERVER_CHECKSUM, 'aurelia_frontier');

    expect(authority.verifyRemoteColliderChecksum()).toBe('matched');
  });

  it('reports UNAVAILABLE when no fingerprint was ever delivered', () => {
    // The server was too old to send one, or the builder and the network client hold
    // different collision-authority instances. Both are invisible unless the result
    // distinguishes this from a pass — hence a return value rather than a void.
    const authority = new CollisionAuthoritySystem();
    authority.setDeclaredStructureColliders(BOXES);

    expect(authority.verifyRemoteColliderChecksum()).toBe('unavailable');
  });

  it('REFUSES rather than answering when there is nothing to compare', () => {
    // The failure this whole arrangement could have had: an unverified build, the
    // fallback kicks in, the shared table is compared against itself, and the check
    // reports success. A green light for a comparison that never happened is worse
    // than no check, because it is trusted.
    const authority = new CollisionAuthoritySystem();
    authority.noteRemoteColliderChecksum(SERVER_CHECKSUM, 'aurelia_frontier');

    expect(() => authority.verifyRemoteColliderChecksum()).toThrow(/ERR_COLLIDER_SCHEMA_MISMATCH/);
  });

  it('REFUSES when the builder drifted from the shared table', () => {
    // One wall moved 5 cm. Tolerance exists for float noise, not for geometry, and
    // 5 cm is enough for a shot to connect on one side and miss on the other.
    const drifted = BOXES.map((entry, index) => (index === 0
      ? { ...entry, position: { ...entry.position, x: entry.position.x + 0.05 } }
      : entry));

    const authority = new CollisionAuthoritySystem();
    authority.setDeclaredStructureColliders(drifted);
    authority.noteRemoteColliderChecksum(SERVER_CHECKSUM, 'aurelia_frontier');

    expect(() => authority.verifyRemoteColliderChecksum()).toThrow(/ERR_COLLIDER_SCHEMA_MISMATCH/);
    // And the message must carry BOTH values, or a support ticket about a rejected
    // client cannot be traced to which side is stale.
    expect(() => authority.verifyRemoteColliderChecksum()).toThrow(new RegExp(SERVER_CHECKSUM));
  });

  it('takes the map id from the handshake, so the error names the map', () => {
    // JOIN_ACK carries no map and arrives first with `undefined`; GAME_START
    // follows with the real one and overwrites it. The stored value is what the
    // post-build error will print, so it has to survive that sequence.
    const authority = new CollisionAuthoritySystem();
    authority.setDeclaredStructureColliders(AS_THE_BUILDER_NAMES_THEM);
    authority.noteRemoteColliderChecksum('deadbeef', 'unknown');
    authority.noteRemoteColliderChecksum('deadbeef', 'aurelia_frontier');

    expect(() => authority.verifyRemoteColliderChecksum()).toThrow(/aurelia_frontier/);
  });
});