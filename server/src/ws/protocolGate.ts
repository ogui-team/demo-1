/**
 * WS PROTOCOL GATE — handshake validation and loud socket rejection.
 *
 * Extracted from server/src/index.ts (S5-T1): pure decision logic over a
 * socket + the expected handshake. Owns no sessions or rooms; the
 * composition root imports these and re-exports `validateClientProtocol`
 * for existing importers.
 */
import { WebSocket } from 'ws';
import { CollisionAuthoritySystem } from '../collision/CollisionAuthoritySystem';
import { SNAPSHOT_SCHEMA_VERSION } from '../snapshot/SnapshotContract';
import { PROTOCOL_VERSION } from '@shared/contracts';
import type { SimulationProfile } from '@shared/contracts';
import { withSimulationProfile } from '../system/CapacityConfig';

/**
 * The lobby-time protocol envelope, sent as `JOIN_ACK.protocol`.
 *
 * The return annotation used to narrow `collisionAuthority` to `{version, checksum}`
 * while `getHandshake()` returned three fields. Annotations do not strip properties,
 * so `colliderChecksum` was already crossing the wire — and the annotation actively
 * discouraged anyone from reading it, which is how "the client never checks the
 * frontier geometry" would have survived a refactor. Same wart as the one already
 * fixed on `GameSession.getProtocolHandshake`.
 *
 * The `simulation` block rides along on the same envelope (LEAD REQUEST from B1,
 * applied during the merge pass): the client learns the server's tick rate here
 * instead of assuming 60. `withSimulationProfile` is the ONLY way an envelope
 * acquires the block, so both handshakes build it the same way.
 */
export function createRoomProtocol(roomId: string, mapId: string, worldSeed?: number): {
  collisionAuthority: { version: number; checksum: string; colliderChecksum: string };
  snapshotSchemaVersion: number;
} & { simulation: SimulationProfile } {
  const collisionAuthority = new CollisionAuthoritySystem(mapId, roomId);
  return withSimulationProfile({
    collisionAuthority: collisionAuthority.getHandshake(),
    snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION,
    worldSeed,
  });
}

export function rejectProtocolMismatch(ws: WebSocket, message: string): void {
  console.warn(`[Server] Protocol mismatch: ${message}`);
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'ERROR', code: 'PROTOCOL_MISMATCH', message }));
  }
  ws.close();
}

export function rejectSocket(ws: WebSocket, code: string, message: string): void {
  console.warn(`[Server] Socket rejected (${code}): ${message}`);
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'ERROR', code, message }));
  }
  ws.close();
}

export function validateClientProtocol(
  ws: WebSocket,
  protocol: Record<string, unknown> | undefined,
  expected: { collisionAuthority: { version: number; checksum: string }; snapshotSchemaVersion: number },
  clientProtocolVersion?: unknown,
): boolean {
  // Wire protocol version, when the client stamps one. Present-and-wrong is
  // rejected loudly (the client must not silently play under a contract it
  // does not speak); absent is tolerated for clients that predate the field,
  // and the handshake checks below still gate the join.
  if (typeof clientProtocolVersion === 'number' && Math.floor(clientProtocolVersion) !== PROTOCOL_VERSION) {
    rejectProtocolMismatch(ws, `Protocol version mismatch: client ${clientProtocolVersion} vs server ${PROTOCOL_VERSION}`);
    return false;
  }
  const collisionAuthority = protocol?.collisionAuthority as Record<string, unknown> | undefined;
  const snapshotSchemaVersion = typeof protocol?.snapshotSchemaVersion === 'number'
    ? protocol.snapshotSchemaVersion
    : undefined;

  if (snapshotSchemaVersion !== expected.snapshotSchemaVersion) {
    rejectProtocolMismatch(ws, `Snapshot schema mismatch: expected ${expected.snapshotSchemaVersion}, got ${String(snapshotSchemaVersion)}`);
    return false;
  }

  const version = typeof collisionAuthority?.version === 'number' ? collisionAuthority.version : undefined;
  const checksum = typeof collisionAuthority?.checksum === 'string' ? collisionAuthority.checksum : undefined;
  if (version !== expected.collisionAuthority.version || checksum !== expected.collisionAuthority.checksum) {
    rejectProtocolMismatch(ws, 'Collision authority checksum mismatch');
    return false;
  }

  return true;
}
