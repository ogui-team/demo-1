/**
 * VOICE SIGNALING RELAY (voice chat WO-1) — WebRTC offer/answer/ICE
 * switchboard. Extracted from server/src/index.ts (S5-T1): pure routing
 * over a room's player map; the server stamps 'from' and forwards the
 * payload opaquely (see the hygiene rules on relayVoiceSignal).
 */
import { WebSocket } from 'ws';

const VOICE_SIGNAL_KINDS = new Set(['offer', 'answer', 'candidate']);

/**
 * Relay one WebRTC signaling message from `senderWs` to the ONE socket seated
 * at `message.to`. Returns true iff a signal was forwarded.
 *
 * THE SERVER IS A SWITCHBOARD HERE, NOT AN AUTHORITY. It validates only what
 * routing requires — a known `kind`, an addressable `to`, a string payload —
 * and forwards `payload` opaquely. Nothing in a voice signal may ever drive
 * game state: the media path is peer-to-peer and the payload is SDP/ICE text
 * the server has no business interpreting.
 *
 * Hygiene rules, each of which was a real failure mode of naive relays:
 * - `from` is STAMPED from the sending socket's seat in the room. The client
 *   never supplies it, so a signal cannot be forged as coming from another
 *   player — the WebRTC handshake would otherwise accept a hijacked offer.
 * - Self-sends are dropped: an offer echoed back to its author makes the
 *   author negotiate with itself.
 * - The target is found by session player id (the room key) OR account id,
 *   because clients legitimately know their peers under either space
 *   (lobby rows carry both; in-game entity ids are session ids).
 * - Nothing is broadcast; every other socket in the room must see zero bytes
 *   of this message, or voice traffic scales quadratically with room size.
 * - Malformed input warns and returns false. It never throws: this runs inside
 *   the connection's message handler, and a throw there takes the player's
 *   whole socket down over a voice packet.
 */
export function relayVoiceSignal(
  room: { players: Map<string, { ws: WebSocket; accountId?: string }> },
  senderWs: WebSocket,
  message: Record<string, unknown>,
): boolean {
  const to = typeof message.to === 'string' ? message.to : '';
  const kind = typeof message.kind === 'string' ? message.kind : '';
  const payload = typeof message.payload === 'string' ? message.payload : '';
  if (!to || !VOICE_SIGNAL_KINDS.has(kind) || !payload) {
    console.warn('[Server] Dropped malformed VOICE_SIGNAL', {
      hasTo: !!to,
      kind: kind || null,
      payloadType: typeof message.payload,
    });
    return false;
  }

  let senderSessionId: string | null = null;
  for (const [sessionId, player] of room.players) {
    if (player.ws === senderWs) {
      senderSessionId = sessionId;
      break;
    }
  }
  if (!senderSessionId) {
    console.warn('[Server] Dropped VOICE_SIGNAL from a socket that is not seated in the room');
    return false;
  }

  const target = room.players.get(to)
    ?? Array.from(room.players.values()).find((player) => player.accountId === to);
  if (!target) {
    console.warn('[Server] Dropped VOICE_SIGNAL addressed to an unknown player', { to });
    return false;
  }
  if (target.ws === senderWs) {
    console.warn('[Server] Dropped self-addressed VOICE_SIGNAL', { from: senderSessionId });
    return false;
  }
  if (target.ws.readyState !== WebSocket.OPEN) return false;

  target.ws.send(JSON.stringify({
    type: 'VOICE_SIGNAL',
    kind,
    from: senderSessionId,
    payload,
  }));
  return true;
}
