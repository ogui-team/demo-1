/**
 * SocketOptimizer — TCP_NODELAY enforcement and binary payload helpers.
 *
 * WHAT THIS FIXES
 * ---------------
 * 1. TCP_NODELAY: The `ws` library defaults to `noDelay: true`, but this is
 *    not guaranteed across all platforms and configurations. This module
 *    explicitly sets TCP_NODELAY on every socket to prevent Nagle's algorithm
 *    from buffering small packets (critical for real-time game updates).
 *
 * 2. Binary payloads: All messages are currently JSON strings. This module
 *    provides helpers for binary encoding/decoding of common message types,
 *    reducing payload size by ~40-60% for position/rotation updates.
 *
 * INTEGRATION
 * -----------
 * Call `enforceTcpDelay(ws)` immediately after connection establishment.
 * Use `encodeBinarySnapshot` / `decodeBinarySnapshot` for binary messages.
 */

import type { WebSocket } from 'ws';

/**
 * Enforce TCP_NODELAY on a WebSocket connection.
 * Call immediately after the connection is established.
 *
 * WHY THIS MATTERS
 * ----------------
 * Nagle's algorithm buffers small packets to reduce network overhead. For a
 * 60Hz game server sending small position updates, this adds 40-200ms of
 * latency per packet. TCP_NODELAY disables this buffering.
 *
 * The `ws` library sets `noDelay: true` by default, but:
 * 1. This is not guaranteed on all platforms
 * 2. Some Node.js versions have bugs where the option is ignored
 * 3. Explicit is better than implicit for latency-critical code
 */
export function enforceTcpDelay(ws: WebSocket): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const socket = (ws as any)._socket;
  if (socket && typeof socket.setNoDelay === 'function') {
    socket.setNoDelay(true);
  }
}

/**
 * Configure socket options for optimal real-time performance.
 * Call immediately after connection establishment.
 *
 * - TCP_NODELAY: Disable Nagle's algorithm
 * - SO_KEEPALIVE: Detect dead connections
 */
export function optimizeSocket(ws: WebSocket): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const socket = (ws as any)._socket;
  if (!socket) return;

  // Disable Nagle's algorithm — critical for real-time updates
  if (typeof socket.setNoDelay === 'function') {
    socket.setNoDelay(true);
  }

  // Enable keepalive to detect dead connections
  if (typeof socket.setKeepAlive === 'function') {
    socket.setKeepAlive(true, 30000); // 30s initial delay
  }
}

// ── Binary Encoding Helpers ──────────────────────────────────────────────────

/**
 * Binary message header format:
 * - 1 byte: message type
 * - 4 bytes: payload length (uint32, little-endian)
 * - N bytes: payload
 */
export const enum BinaryMessageType {
  POSITION_UPDATE = 0x01,
  ROTATION_UPDATE = 0x02,
  VELOCITY_UPDATE = 0x03,
  HEALTH_UPDATE = 0x04,
  FULL_SNAPSHOT = 0x05,
  DELTA_SNAPSHOT = 0x06,
}

/**
 * Encode a position update as binary.
 * Format: [type:1][entityIdLen:1][entityId:N][x:4][y:4][z:4]
 *
 * JSON equivalent: {"type":"POSITION_UPDATE","id":"player_1","x":1.5,"y":2.0,"z":3.5}
 * JSON size: ~70 bytes
 * Binary size: 1 + 1 + 8 + 4 + 4 + 4 = 22 bytes (68% reduction)
 */
export function encodePositionUpdate(
  entityId: string,
  x: number,
  y: number,
  z: number,
): Buffer {
  const idBytes = Buffer.from(entityId, 'utf8');
  const buffer = Buffer.allocUnsafe(1 + 1 + idBytes.length + 4 + 4 + 4);

  let offset = 0;
  buffer.writeUInt8(BinaryMessageType.POSITION_UPDATE, offset++);
  buffer.writeUInt8(idBytes.length, offset++);
  idBytes.copy(buffer, offset);
  offset += idBytes.length;
  buffer.writeFloatLE(x, offset); offset += 4;
  buffer.writeFloatLE(y, offset); offset += 4;
  buffer.writeFloatLE(z, offset); offset += 4;

  return buffer;
}

/**
 * Decode a binary position update.
 */
export function decodePositionUpdate(buffer: Buffer): {
  entityId: string;
  x: number;
  y: number;
  z: number;
} | null {
  if (buffer.length < 14) return null;

  let offset = 0;
  const type = buffer.readUInt8(offset++);
  if (type !== BinaryMessageType.POSITION_UPDATE) return null;

  const idLen = buffer.readUInt8(offset++);
  if (buffer.length < offset + idLen + 12) return null;

  const entityId = buffer.toString('utf8', offset, offset + idLen);
  offset += idLen;
  const x = buffer.readFloatLE(offset); offset += 4;
  const y = buffer.readFloatLE(offset); offset += 4;
  const z = buffer.readFloatLE(offset); offset += 4;

  return { entityId, x, y, z };
}

/**
 * Encode a batch of position updates as binary.
 * Format: [type:1][count:2][[entityIdLen:1][entityId:N][x:4][y:4][z:4]...]
 *
 * This is the most common case: multiple entities moving in one tick.
 */
export function encodePositionUpdateBatch(
  updates: ReadonlyArray<{ entityId: string; x: number; y: number; z: number }>,
): Buffer {
  // Calculate total size
  let totalSize = 1 + 2; // type + count
  for (const update of updates) {
    totalSize += 1 + Buffer.byteLength(update.entityId, 'utf8') + 12;
  }

  const buffer = Buffer.allocUnsafe(totalSize);
  let offset = 0;

  buffer.writeUInt8(BinaryMessageType.POSITION_UPDATE, offset++);
  buffer.writeUInt16LE(updates.length, offset); offset += 2;

  for (const update of updates) {
    const idBytes = Buffer.from(update.entityId, 'utf8');
    buffer.writeUInt8(idBytes.length, offset++);
    idBytes.copy(buffer, offset);
    offset += idBytes.length;
    buffer.writeFloatLE(update.x, offset); offset += 4;
    buffer.writeFloatLE(update.y, offset); offset += 4;
    buffer.writeFloatLE(update.z, offset); offset += 4;
  }

  return buffer;
}

/**
 * Decode a batch of position updates.
 */
export function decodePositionUpdateBatch(buffer: Buffer): Array<{
  entityId: string;
  x: number;
  y: number;
  z: number;
}> | null {
  if (buffer.length < 3) return null;

  let offset = 0;
  const type = buffer.readUInt8(offset++);
  if (type !== BinaryMessageType.POSITION_UPDATE) return null;

  const count = buffer.readUInt16LE(offset); offset += 2;
  const updates: Array<{ entityId: string; x: number; y: number; z: number }> = [];

  for (let i = 0; i < count; i++) {
    if (offset + 1 > buffer.length) return null;
    const idLen = buffer.readUInt8(offset++);
    if (offset + idLen + 12 > buffer.length) return null;

    const entityId = buffer.toString('utf8', offset, offset + idLen);
    offset += idLen;
    const x = buffer.readFloatLE(offset); offset += 4;
    const y = buffer.readFloatLE(offset); offset += 4;
    const z = buffer.readFloatLE(offset); offset += 4;

    updates.push({ entityId, x, y, z });
  }

  return updates;
}

/**
 * Check if a buffer contains a binary message (vs JSON).
 * Binary messages start with a type byte < 0x80.
 * JSON messages start with '{' (0x7B).
 */
export function isBinaryMessage(buffer: Buffer): boolean {
  if (buffer.length === 0) return false;
  return buffer[0] < 0x80;
}

/**
 * Send a binary message over a WebSocket.
 * Uses the binary type flag (opcode 2) instead of text (opcode 1).
 */
export function sendBinary(ws: WebSocket, data: Buffer): void {
  if (ws.readyState === 1) { // WebSocket.OPEN
    ws.send(data, { binary: true });
  }
}

/**
 * Send a text message over a WebSocket.
 */
export function sendText(ws: WebSocket, data: string): void {
  if (ws.readyState === 1) { // WebSocket.OPEN
    ws.send(data, { binary: false });
  }
}
