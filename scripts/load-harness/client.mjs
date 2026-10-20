/**
 * ONE SIMULATED PLAYER
 * ====================
 *
 * A headless player: a WebSocket, the handshake the server demands, a lobby, an input
 * stream, and a byte ledger. No browser, no renderer, no client engine.
 *
 * THE GUEST-ID TRAP, AND WHY THIS FILE SOLVES IT
 * ----------------------------------------------
 * The server mints a guest identity from the connection's own address
 * (`buildGuestSnapshot`), so two headless sockets from one machine resolve to the SAME
 * server-side player id — and the second join replaces the first in every
 * playerId-keyed map. `scripts/measure-snapshot-bandwidth.mjs` documents the
 * consequence at length: the room ends up with ONE effective player and only that
 * client is ever sent `GAME_START`.
 *
 * A load harness that reports "16 clients" while the server saw ONE player is a
 * harness that reports a number it did not observe. So every client here carries its
 * OWN `guest_id` cookie, which the server reads (`GUEST_ID_COOKIE_NAME`, pattern
 * `^[A-Za-z0-9_-]{16,64}$`) and turns into a distinct `guest_<cookie>` account. The
 * cookie is a LABEL, not an assertion — it buys a distinct identity, not authority —
 * and that is exactly what a load generator needs.
 *
 * The cookie is asserted, not hoped for: `guestIdFor` throws on an id the server's
 * pattern would reject, and the report prints the number of DISTINCT player ids the
 * server actually issued. If the server handed out one id for sixteen sockets, the run
 * says so and fails.
 *
 * THE BYTE LEDGER
 * ---------------
 * Bytes are counted where they are RECEIVED, and a frame that fell back to JSON counts
 * as the JSON it actually is. The server's own counters cannot see what a proxy
 * dropped, and the client-side number is the one a player pays for.
 */

import { createHash } from 'node:crypto';

import { WebSocket } from 'ws';

import { bytesPerSecond } from './stats.mjs';

/** The server's guest-cookie pattern, copied so a bad id fails HERE and not on the wire. */
const GUEST_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

/** Message types that carry the world's state, and are therefore the bandwidth. */
const STATE_MESSAGE_TYPES = ['WORLD_DELTA', 'FULL_SYNC_DATA', 'FRONTIER_PACK_SNAPSHOT'];

/**
 * A guest id that is unique to this run and valid under the server's pattern.
 *
 * The id is a HASH of the run id and the client index rather than the two
 * concatenated, because the server's pattern has a LENGTH FLOOR
 * (`^[A-Za-z0-9_-]{16,64}$`) and a concatenation of a short run id with an index
 * would fall under it — silently, because the server does not reject a bad cookie, it
 * IGNORES it and falls back to the shared per-machine guest identity. That is the
 * exact failure the distinct-cookie trick exists to prevent, so the id is built to
 * be valid by construction: 28 characters, always.
 *
 * @param {number} index
 * @param {string} runId
 * @returns {string}
 */
export function guestIdFor(index, runId) {
  const digest = createHash('sha256').update(`${runId}:${index}`).digest('hex').slice(0, 20);
  const id = `load${digest}${String(index).padStart(4, '0')}`;
  if (!GUEST_ID_PATTERN.test(id)) {
    throw new Error(
      `the generated guest id "${id}" does not match the server's pattern ${GUEST_ID_PATTERN.source}`,
    );
  }
  return id;
}

/**
 * One simulated player.
 */
export class SimulatedClient {
  /**
   * @param {{url: string, index: number, runId: string, name?: string, inputHz?: number, binaryReader?: object}} options
   */
  constructor(options) {
    this.url = options.url;
    this.index = options.index;
    this.runId = options.runId;
    this.name = options.name ?? `load-client-${options.index + 1}`;
    this.inputHz = options.inputHz ?? 20;
    this.guestId = guestIdFor(options.index, options.runId);
    this.binaryReader = options.binaryReader ?? null;
    /** The result of the one-off check of the cheap header read against the codec. */
    this.binaryHeaderCheck = null;

    this.ws = null;
    this.playerId = null;
    this.sessionPlayerId = null;
    this.roomId = null;
    this.gameStarted = false;
    this.joinAckProtocol = null;
    this.closedReason = null;
    this.errorMessage = null;

    /**
     * Every frame, with its arrival time.
     *
     * The measurement window is a TIME RANGE, not a counter reset: the counters are
     * differences of two instants, and the frames that arrived before the window opened
     * are not part of the measurement even though they are part of the connection.
     *
     * This is the ONLY record of what arrived. An earlier version kept a second tally
     * beside it, and the two could disagree — one owner of the frame list, please.
     */
    this.frames = [];
    /** The player's own input sequence number. */
    this.inputSeq = 0;
    this.inputTimer = null;
    this.startedAt = null;
    this.bytesSent = 0;
    this.messagesSent = 0;
  }

  /**
   * Open the socket.
   *
   * The `guest_id` cookie is what makes this socket a DIFFERENT player from the next
   * one; see the header.
   *
   * @returns {Promise<void>}
   */
  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url, {
        headers: { cookie: `guest_id=${this.guestId}` },
        perMessageDeflate: false,
      });
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      const onOpen = () => {
        ws.off('error', onError);
        resolve();
      };
      const onError = (error) => {
        ws.off('open', onOpen);
        reject(new Error(`${this.name}: socket error: ${error.message}`));
      };
      ws.on('open', onOpen);
      ws.on('error', onError);

      ws.on('message', (raw, isBinary) => this._onMessage(raw, isBinary === true));
      ws.on('close', (code, reason) => {
        this.closedReason = `${code} ${reason?.toString?.() ?? ''}`.trim();
      });
      ws.on('error', (error) => {
        this.errorMessage = error.message;
      });
    });
  }

  _onMessage(raw, isBinary) {
    const byteLength = byteLengthOf(raw);
    const { type, parsed, tick, entityCount } = classifyFrame(raw, isBinary, this.binaryReader);
    const now = Date.now();
    this.frames.push({ type, bytes: byteLength, at: now, tick, entityCount });

    // The cheap header read is checked against the codec's own full decode, ONCE.
    // A per-frame check would put a full parser in the middle of the measurement.
    if (isBinary && this.binaryReader && this.binaryHeaderCheck === null) {
      const bytes = toBytes(raw);
      if (bytes) this.binaryHeaderCheck = this.binaryReader.verify(bytes);
    }

    if (parsed) {
      if (parsed.type === 'JOIN_ACK') {
        this.roomId = parsed.roomId ?? null;
        this.playerId = parsed.playerId ?? null;
        this.sessionPlayerId = parsed.sessionPlayerId ?? null;
        this.joinAckProtocol = parsed.protocol ?? null;
      } else if (parsed.type === 'GAME_START') {
        this.gameStarted = true;
        this.roomId = parsed.sessionId ?? this.roomId;
        this.playerId = parsed.playerId ?? this.playerId;
        this.sessionPlayerId = parsed.sessionPlayerId ?? this.sessionPlayerId;
        this.joinAckProtocol = parsed.protocol ?? this.joinAckProtocol;
      } else if (parsed.type === 'ERROR') {
        this.errorMessage = `${parsed.code ?? 'ERROR'}: ${parsed.message ?? ''}`;
      }
    }
  }

  /**
   * What this client observed.
   *
   * @param {object} payload
   * @returns {boolean} whether it went out.
   */
  send(payload) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    const text = JSON.stringify(payload);
    this.ws.send(text);
    this.bytesSent += Buffer.byteLength(text, 'utf8');
    this.messagesSent += 1;
    return true;
  }

  /**
   * Host a room.
   *
   * @param {{protocol: object, map: string, mode: string, maxPlayers: number, persistent: boolean, name: string}} options
   */
  host(options) {
    return this.send({
      type: 'HOST_GAME',
      name: this.name,
      settings: {
        name: options.name,
        map: options.map,
        mode: options.mode,
        maxPlayers: options.maxPlayers,
        persistent: options.persistent,
        botCount: 0,
      },
      appearance: {},
      protocol: options.protocol,
    });
  }

  /**
   * Join a room.
   *
   * @param {{protocol: object, roomId: string}} options
   */
  join(options) {
    return this.send({
      type: 'PLAYER_JOIN',
      name: this.name,
      roomId: options.roomId,
      appearance: {},
      protocol: options.protocol,
    });
  }

  /** Ready up in the lobby. */
  ready() {
    return this.send({ type: 'ACTION', action: 'LOBBY_READY', data: { ready: true } });
  }

  /**
   * Start the input stream.
   *
   * The players WALK, on purpose. A player that never moves produces a snapshot the
   * server can serve from a cache, and the bandwidth and tick numbers that come back
   * describe a world where nothing happens. The movement is a small circle, so the
   * players stay near the spawn and the AoI filter still has work to do.
   */
  startInput() {
    if (this.inputTimer) return;
    this.startedAt = Date.now();
    const intervalMs = Math.max(1, Math.round(1000 / this.inputHz));
    this.inputTimer = setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const phase = (Date.now() - this.startedAt) / 1000;
      const yaw = phase * 0.7 + this.index;
      this.send({
        type: 'PLAYER_INPUT',
        seq: this.inputSeq,
        ts: Date.now(),
        input: {
          forward: true,
          sprint: false,
          moveMagnitude: 1,
          yaw,
          pitch: 0,
          movementIntent: { jump: false, crouch: false },
        },
      });
      this.inputSeq += 1;
    }, intervalMs);
    this.inputTimer.unref?.();
  }

  /** Stop the input stream. */
  stopInput() {
    if (!this.inputTimer) return;
    clearInterval(this.inputTimer);
    this.inputTimer = null;
  }

  /** Close the socket. */
  close() {
    this.stopInput();
    try {
      this.ws?.close();
    } catch {
      // A socket that is already gone is not an error worth failing a run over.
    }
  }

  /**
   * What this client observed.
   *
   * @param {{start: number, end: number}} window The measurement window, in epoch ms.
   * @returns {object}
   */
  summary(window) {
    const inWindow = this.frames.filter((frame) => frame.at >= window.start && frame.at <= window.end);
    const windowSeconds = (window.end - window.start) / 1000;

    const tally = (frames) => {
      const byType = new Map();
      for (const frame of frames) {
        const entry = byType.get(frame.type) ?? { frames: 0, bytes: 0 };
        entry.frames += 1;
        entry.bytes += frame.bytes;
        byType.set(frame.type, entry);
      }
      return [...byType.entries()]
        .map(([type, entry]) => ({
          type,
          frames: entry.frames,
          bytes: entry.bytes,
          bytesPerSecond: bytesPerSecond(entry.bytes, windowSeconds),
        }))
        .sort((left, right) => right.bytes - left.bytes);
    };

    const channels = tally(inWindow);
    const lifetimeChannels = tally(this.frames);

    const stateBytes = STATE_MESSAGE_TYPES.reduce(
      (total, type) => total + (channels.find((entry) => entry.type === type)?.bytes ?? 0),
      0,
    );
    const stateFrames = STATE_MESSAGE_TYPES.reduce(
      (total, type) => total + (channels.find((entry) => entry.type === type)?.frames ?? 0),
      0,
    );
    const totalBytes = channels.reduce((total, entry) => total + entry.bytes, 0);

    return {
      name: this.name,
      guestId: this.guestId,
      playerId: this.playerId,
      sessionPlayerId: this.sessionPlayerId,
      roomId: this.roomId,
      gameStarted: this.gameStarted,
      closedReason: this.closedReason,
      errorMessage: this.errorMessage,
      frames: inWindow.length,
      bytesReceived: totalBytes,
      bytesReceivedPerSecond: bytesPerSecond(totalBytes, windowSeconds),
      bytesSent: this.bytesSent,
      messagesSent: this.messagesSent,
      stateFrames,
      stateBytes,
      stateBytesPerSecond: bytesPerSecond(stateBytes, windowSeconds),
      binaryHeaderCheck: this.binaryHeaderCheck,
      binaryReaderAvailable: this.binaryReader?.available ?? false,
      binaryReaderReason: this.binaryReader?.reason ?? null,
      channels,
      // The whole connection's channels, so a run that failed before the window opened
      // still shows WHAT ARRIVED. Without this, a failed run reports zero frames and
      // the reader cannot tell "the server sent nothing" from "the window was empty".
      lifetimeChannels,
      // The frames themselves, so the window's tick and interval observations can be
      // computed from the same evidence the byte ledger was computed from.
      windowFrames: inWindow,
    };
  }
}

/**
 * The byte length of a frame as it arrived.
 *
 * @param {unknown} raw
 * @returns {number}
 */
export function byteLengthOf(raw) {
  if (typeof raw === 'string') return Buffer.byteLength(raw, 'utf8');
  if (raw instanceof ArrayBuffer) return raw.byteLength;
  if (ArrayBuffer.isView(raw)) return raw.byteLength;
  if (Buffer.isBuffer(raw)) return raw.byteLength;
  return 0;
}

/**
 * Classify a frame: its message type, its parsed body when it is JSON, and the
 * server tick when the frame carries one.
 *
 * WHY THE `isBinary` FLAG DECIDES, AND NOT THE JAVASCRIPT TYPE
 * -----------------------------------------------------------
 * `ws` 8.22 hands a TEXT frame to the `message` listener as a **Buffer** with
 * `isBinary === false` — it does NOT hand it over as a string. The first version of
 * this harness decided "string means text, anything else means binary", so it read four
 * real frames — the `AUTH_CONTEXT`, the `LOBBY_UPDATE` and the `JOIN_ACK` among them —
 * and classified every one of them as `BINARY`. The run then timed out waiting for a
 * `JOIN_ACK` that had already arrived.
 *
 * That is the same shape as every other "a correct answer to a question nobody asked"
 * in this repository: the frames were there, the parse was right, and the QUESTION was
 * wrong. The flag is the only thing that distinguishes the two encodings, so the flag
 * is what this reads.
 *
 * @param {unknown} raw
 * @param {boolean} isBinary
 * @param {{read: (buffer: Uint8Array) => object|null}|null} [binaryReader]
 * @returns {{type: string, parsed: object|null, tick: number|null, entityCount: number|null}}
 */
export function classifyFrame(raw, isBinary, binaryReader = null) {
  if (isBinary) {
    const bytes = toBytes(raw);
    const header = bytes && binaryReader ? binaryReader.read(bytes) : null;
    if (header) {
      return {
        type: header.type,
        parsed: null,
        tick: typeof header.tick === 'number' ? header.tick : null,
        entityCount: typeof header.entityCount === 'number' ? header.entityCount : null,
      };
    }
    return { type: 'BINARY', parsed: null, tick: null, entityCount: null };
  }
  const text = textOf(raw);
  if (text === null) {
    return { type: 'unreadable', parsed: null, tick: null, entityCount: null };
  }
  try {
    const parsed = JSON.parse(text);
    const body = typeof parsed === 'object' && parsed !== null ? parsed : null;
    return {
      type: body?.type ?? 'unparseable',
      parsed: body,
      tick: typeof body?.tick === 'number' ? body.tick : null,
      entityCount: Array.isArray(body?.entities) ? body.entities.length : null,
    };
  } catch {
    return { type: 'unparseable', parsed: null, tick: null, entityCount: null };
  }
}

/**
 * The bytes of a frame, whatever shape the socket library delivered it in.
 *
 * @param {unknown} raw
 * @returns {Uint8Array|null}
 */
export function toBytes(raw) {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  if (typeof raw === 'string') return new Uint8Array(Buffer.from(raw, 'utf8'));
  return null;
}

/**
 * The text of a text frame, whatever shape the socket library delivered it in.
 *
 * @param {unknown} raw
 * @returns {string|null}
 */
export function textOf(raw) {
  if (typeof raw === 'string') return raw;
  if (Buffer.isBuffer(raw)) return raw.toString('utf8');
  if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString('utf8');
  if (ArrayBuffer.isView(raw)) {
    return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf8');
  }
  return null;
}
