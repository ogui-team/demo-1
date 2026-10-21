/**
 * THE CLIENT HALF OF THE DETERMINISM HASH.
 *
 * WHAT THE SERVER SENDS
 * ---------------------
 * Every hundredth tick the server sends a `positionHash`: an FNV-1a
 * fingerprint of the player positions it put in that snapshot
 * (`server/src/snapshot/DeterminismHash.ts`). It used to be generated and
 * validated by NOBODY — there was no client code that read the field, so the
 * server spent a hash computation every two seconds to produce a number that
 * described nothing:
 *
 *   · the hash was computed over the PAYLOAD RECORDS filtered by
 *     `type === 'player'`, and a payload record is a DELTA — a delta does
 *     not carry `type`, so the filter matched nothing and the hash was the
 *     FNV basis for every player on every tick; and
 *   · the client side of it (`NetworkSnapshotReconciler` and the
 *     `DeterminismValidator` behind it) hashed a DIFFERENT set — every
 *     replicated entity, not the player entities — with a different id
 *     field, and then force-reset the client's position storage.
 *
 * Two implementations of one algorithm, over two different sets, compared
 * with `===`. It could never have matched, and it was never wired, so
 * nobody found out.
 *
 * WHAT THIS DOES
 * --------------
 * The client recomputes the fingerprint over the player entities the server
 * actually sent, using the SAME algorithm, and compares it with the hash
 * that arrived with them. A mismatch means the server's fingerprint does not
 * describe the data it sent: the snapshot cannot be trusted, so the client
 * throws away the state it accumulated and asks for a fresh one.
 *
 * WHAT IT DELIBERATELY DOES NOT DO
 * --------------------------------
 * It does not compare the hash with the CLIENT'S OWN predicted position for
 * the local player, and that is a decision rather than an omission. A
 * predicting client is always a little AHEAD of the server — it has applied
 * the inputs the server has not processed yet — so its position differs from
 * the server's by the distance covered in the round trip, and the hash is
 * quantised to two decimals. The two can never be equal, so a check of that
 * shape would fire on every frame and mean nothing. The client's own
 * divergence from the server is caught by the tolerance-based
 * reconciliation (`NetworkSyncReconciliation`), which is a different
 * mechanism and is already live.
 *
 * ONE ALGORITHM, TWO COPIES
 * --------------------------
 * This is a second copy of the server's `calculatePositionHash`, and the two
 * have already drifted once — the dead client copy hashed entity ids and
 * every replicated entity, and the server copy hashes player ids and the
 * player entities. The right home for the algorithm is
 * `packages/shared-contracts`, which both sides already import; that is a
 * lead-owned package, so the request is filed, and until it lands the two
 * copies are pinned against each other by
 * `test/network/DeterminismHashParity.test.ts`, which runs BOTH
 * implementations over the same data and asserts the same answer.
 */

export interface SnapshotHashParticipant {
  playerId: string;
  x: number;
  y: number;
  z: number;
}

/**
 * The entity shape the validator reads.
 *
 * `type` is NOT required, and deliberately so. The server's fingerprint
 * covers EVERY entity the frame carries, so the client can reproduce it from
 * the frame alone — and a delta record does not say what it is, so a
 * fingerprint over "the players" would need a `type` on every player record
 * to be reproducible, at fifteen bytes a frame and a change to the shape of
 * every delta.
 */
export interface SnapshotHashEntity {
  id: string;
  type?: unknown;
  position?: { x: number; y: number; z: number } | undefined;
}

/**
 * The server's algorithm, byte for byte.
 *
 * FNV-1a over the player id characters, then over the coordinates as
 * fixed-point integers with two decimal places. The coordinates are rounded
 * to centimetres, so a difference below a centimetre does not change the
 * hash — that is what makes the fingerprint a property of the POSITION
 * rather than of the float that carried it.
 */
export function calculateSnapshotPositionHash(positions: SnapshotHashParticipant[]): string {
  let hash = 0x811c9dc5;
  const fnvPrime = 16777619;

  const sorted = [...positions].sort((a, b) => a.playerId.localeCompare(b.playerId));

  for (const pos of sorted) {
    for (let i = 0; i < pos.playerId.length; i++) {
      hash = ((hash ^ pos.playerId.charCodeAt(i)) >>> 0) * fnvPrime;
      hash = hash >>> 0;
    }

    const ix = Math.round(pos.x * 100);
    const iy = Math.round(pos.y * 100);
    const iz = Math.round(pos.z * 100);

    hash = ((hash ^ (ix & 0xff)) >>> 0) * fnvPrime;
    hash = ((hash ^ ((ix >> 8) & 0xff)) >>> 0) * fnvPrime;
    hash = ((hash ^ (iy & 0xff)) >>> 0) * fnvPrime;
    hash = ((hash ^ ((iy >> 8) & 0xff)) >>> 0) * fnvPrime;
    hash = ((hash ^ (iz & 0xff)) >>> 0) * fnvPrime;
    hash = ((hash ^ ((iz >> 8) & 0xff)) >>> 0) * fnvPrime;

    hash = hash >>> 0;
  }

  return hash.toString(16).padStart(8, '0').toUpperCase();
}

export interface SnapshotHashValidationResult {
  /** True when the server's hash describes the payload the client received. */
  valid: boolean;
  /** The hash the server sent, or null when the frame carried none. */
  expected: string | null;
  /** The hash the client computed over the received player entities. */
  calculated: string;
  /** The player entities the hash was computed over. */
  entityIds: string[];
}

/**
 * The entities of a snapshot, in the shape the hash wants.
 *
 * An entity without a finite position cannot be hashed and is left out — and
 * the caller can see the set it was computed over in `entityIds`.
 *
 * `clientPositions` IS THE CLIENT'S OWN VIEW of those entities. When it is
 * supplied, the positions come from there and the frame's own numbers are
 * ignored: the question being asked is "does the state the client has
 * accumulated agree with the server's fingerprint", and answering it with
 * the frame's numbers would answer a different question — the one where the
 * client always agrees with itself.
 */
export function collectSnapshotHashParticipants(
  entities: ReadonlyArray<SnapshotHashEntity>,
  clientPositions?: ReadonlyMap<string, { x: number; y: number; z: number }>,
): SnapshotHashParticipant[] {
  const participants: SnapshotHashParticipant[] = [];
  for (const entity of entities) {
    const own = clientPositions?.get(entity.id);
    const position = own ?? entity.position;
    if (!position) continue;
    if (!Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(position.z)) {
      continue;
    }
    participants.push({
      playerId: entity.id,
      x: position.x,
      y: position.y,
      z: position.z,
    });
  }
  return participants;
}

/**
 * Validate the server's determinism hash against the payload it arrived with.
 *
 * A frame WITHOUT a hash is not a failure: the server sends one every
 * hundredth tick, and the other ninety-nine frames are not supposed to
 * carry one. `valid` is true for them, with `expected` null.
 */
export function validateSnapshotPositionHash(
  entities: ReadonlyArray<SnapshotHashEntity>,
  expectedHash: string | undefined | null,
  clientPositions?: ReadonlyMap<string, { x: number; y: number; z: number }>,
): SnapshotHashValidationResult {
  const participants = collectSnapshotHashParticipants(entities, clientPositions);
  const calculated = calculateSnapshotPositionHash(participants);
  const entityIds = participants.map((participant) => participant.playerId);

  if (typeof expectedHash !== 'string' || expectedHash.length === 0) {
    return { valid: true, expected: null, calculated, entityIds };
  }

  return {
    valid: calculated === expectedHash,
    expected: expectedHash,
    calculated,
    entityIds,
  };
}
