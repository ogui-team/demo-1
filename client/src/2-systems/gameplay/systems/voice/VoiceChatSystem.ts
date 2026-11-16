/**
 * VoiceChatSystem — proximity voice, WO-1: signaling + one audible remote
 * stream (2D, non-positional).
 *
 * Layer: 2-systems. Imports ONLY from @shared/contracts (a type) and its
 * sibling audio module. It must NEVER import 3-network: the WebSocket lives in
 * `MultiplayerClient`, which the 4-runtime bootstrap owns and injects through
 * the ports below — exactly like the waypoint wiring. Media itself is
 * peer-to-peer WebRTC; the game server sees only the tiny SDP/ICE JSON.
 *
 * PRESENTATION ONLY (AGENTS.md §5): nothing in this file may be read by a
 * simulation or authority module. A voice signal carries routing fields and
 * opaque SDP text — no game state may ever derive from it.
 *
 * LIFECYCLE: `start()` subscribes the signal port and arms the mic gate;
 * `shutdown()` closes every RTCPeerConnection, stops every MediaStreamTrack,
 * removes every listener and disconnects every audio node. A leaked track
 * leaves the browser's mic indicator ON — that is a visible bug, not a
 * technicality, and the shutdown path exists to make it impossible.
 *
 * MIC GATE: `getUserMedia` (through the `getLocalStream` port) is only called
 * from a real user gesture, mirroring `AudioUnlock`'s one-shot
 * pointerdown/keydown pattern — browsers refuse an un-prompted mic and a
 * prompt on page load is a policy failure. The playback AudioContext is
 * registered with `AudioUnlock` so it rides the existing gate.
 *
 * WO-2 will hang a PannerNode off each peer's GainNode, fed with the remote
 * entity's WORLD position; today the gain connects straight to the
 * destination, which is what "non-positional" means.
 */

import type { VoiceSignalKind } from '@shared/contracts';
import { registerAudioContext, unregisterAudioContext } from '../audio/AudioUnlock';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

/** Outbound signal, as handed to the injected transport (usually mpClient). */
export interface VoiceChatSignalOut {
  kind: VoiceSignalKind;
  /** Session player id of the recipient — resolved by the server relay. */
  to: string;
  /** JSON-stringified RTCSessionDescriptionInit or RTCIceCandidateInit. */
  payload: string;
}

/** Inbound signal, as delivered by the injected transport. */
export interface VoiceChatSignalIn {
  kind: VoiceSignalKind;
  /** Server-stamped session player id of the sender. Never client-supplied. */
  from: string;
  payload: string;
}

export interface VoiceChatPorts {
  /** Send one signaling step to the server relay. */
  sendSignal: (signal: VoiceChatSignalOut) => void;
  /** Subscribe to inbound signals. Returns an unsubscribe function. */
  onSignal: (handler: (signal: VoiceChatSignalIn) => void) => () => void;
  /** getUserMedia({ audio: AEC/NS/AGC }) — CALLED ONLY FROM A USER GESTURE. */
  getLocalStream: () => Promise<MediaStream>;
  /** Observability hook: a remote stream became audible. */
  onRemoteStream?: (peerId: string, stream: MediaStream) => void;
  /**
   * The local player's SESSION id — the same id space the relay stamps into
   * `from` and that `player_appearance` events carry for remote players. Both
   * peers compare the SAME id pair in `shouldOffer`, which is what makes the
   * offerer decision deterministic (exactly one side offers).
   */
  getLocalPeerId: () => string;
}

interface VoicePeer {
  pc: RTCPeerConnection;
  source: MediaStreamAudioSourceNode | null;
  gain: GainNode | null;
}

/** STUN only; TURN is a later, cost-bearing decision (see plan §3). */
const ICE_CONFIG: RTCConfiguration = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
};

export class VoiceChatSystem {
  private readonly ports: VoiceChatPorts;
  private readonly peers = new Map<string, VoicePeer>();
  /** ICE candidates that arrived before the peer connection could take them. */
  private readonly candidateQueues = new Map<string, unknown[]>();
  /** Peers we promised to offer to, waiting for the mic. */
  private readonly pendingConnects = new Set<string>();
  /** Remote offers that arrived before the mic was ready to answer with. */
  private readonly pendingRemoteOffers = new Map<string, unknown>();

  private localStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private unsubscribeSignal: (() => void) | null = null;
  private gestureGateInstalled = false;
  private micRequested = false;
  private started = false;
  private disposed = false;

  constructor(ports: VoiceChatPorts) {
    this.ports = ports;
  }

  /** Subscribe to signals and arm the mic gate. Idempotent. */
  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    this.unsubscribeSignal = this.ports.onSignal((signal) => {
      void this.handleSignal(signal);
    });
    this.installGestureGate();
  }

  /**
   * Connect to a remote peer (or wait for their offer if they are the
   * designated offerer for this pair). Idempotent per peer.
   *
   * Driven by the runtime when a remote player appears (e.g. on
   * `player_appearance`); the system itself never enumerates players.
   */
  connectTo(peerId: string): void {
    if (this.disposed || !peerId) return;
    if (this.peers.has(peerId) || this.pendingConnects.has(peerId) || this.pendingRemoteOffers.has(peerId)) {
      return;
    }
    if (!this.shouldOffer(peerId)) {
      // The other side offers; their offer will arrive via handleSignal.
      return;
    }
    if (!this.localStream) {
      // Mic not ready: remember the intent, offer once the mic lands.
      this.pendingConnects.add(peerId);
      return;
    }
    this.createPeerConnection(peerId);
    void this.sendOffer(peerId);
  }

  /**
   * One remote player left the room: close their connection, drop their
   * queued ICE candidates and forget any pending offer. Leaving a dead
   * RTCPeerConnection open until session end keeps an ICE agent polling for
   * a peer that is gone, and the stale `peers` entry would make a later
   * rejoin of the same id a silent no-op.
   */
  disconnectFrom(peerId: string): void {
    if (!peerId) return;
    this.pendingConnects.delete(peerId);
    this.pendingRemoteOffers.delete(peerId);
    this.destroyPeer(peerId);
  }

  /**
   * Exactly one side of a pair offers, decided by comparing the two session
   * ids in the SAME id space on both machines: the smaller id offers, the
   * larger answers. Without this, two tabs that discover each other
   * simultaneously would both offer — and a symmetric "ignore offers while I
   * have one out" rule then ignores BOTH offers and nobody ever speaks.
   */
  private shouldOffer(remoteId: string): boolean {
    const localId = this.ports.getLocalPeerId();
    if (!localId) return true;
    return localId < remoteId;
  }

  private installGestureGate(): void {
    if (this.gestureGateInstalled || typeof window === 'undefined') return;
    this.gestureGateInstalled = true;
    window.addEventListener('pointerdown', this.onUserGesture, { once: true });
    window.addEventListener('keydown', this.onUserGesture, { once: true });
  }

  /**
   * Both listeners are removed explicitly: `{ once: true }` only auto-removes
   * the event that fired, so the sibling would otherwise stay armed for the
   * rest of the session (the exact AudioUnlock lesson).
   */
  private removeGestureGate(): void {
    if (!this.gestureGateInstalled || typeof window === 'undefined') return;
    this.gestureGateInstalled = false;
    window.removeEventListener('pointerdown', this.onUserGesture);
    window.removeEventListener('keydown', this.onUserGesture);
  }

  private readonly onUserGesture = (): void => {
    this.removeGestureGate();
    void this.acquireMic();
  };

  private async acquireMic(): Promise<void> {
    if (this.micRequested || this.disposed) return;
    this.micRequested = true;
    try {
      const stream = await this.ports.getLocalStream();
      if (this.disposed) {
        // Shutdown won the race: a stream acquired after teardown must be
        // killed on arrival, or the mic indicator stays on with nobody listening.
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      this.localStream = stream;
      this.ensureAudioContext();
    } catch (error) {
      // Receive-only is a valid degradation: pending work still drains below,
      // so a player without a mic can still hear a teammate.
      getEngineLogger().warn('VoiceChat', 'Microphone unavailable; voice stays receive-only:', error);
    }
    this.drainPendingWork();
  }

  private drainPendingWork(): void {
    for (const peerId of [...this.pendingConnects]) {
      this.pendingConnects.delete(peerId);
      this.createPeerConnection(peerId);
      void this.sendOffer(peerId);
    }
    for (const [peerId, offer] of [...this.pendingRemoteOffers]) {
      this.pendingRemoteOffers.delete(peerId);
      void this.acceptOffer(peerId, offer);
    }
  }

  /** Handle one inbound signal. Malformed input warns and changes NOTHING. */
  async handleSignal(signal: VoiceChatSignalIn): Promise<void> {
    if (this.disposed) return;
    const kind = signal?.kind;
    const from = signal?.from;
    const payload = signal?.payload;
    if (!from || typeof payload !== 'string'
      || (kind !== 'offer' && kind !== 'answer' && kind !== 'candidate')) {
      getEngineLogger().warn('VoiceChat', 'Dropped malformed voice signal', {
        kind: kind ?? null,
        hasFrom: !!from,
        payloadType: typeof payload,
      });
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      getEngineLogger().warn('VoiceChat', 'Dropped voice signal with unparseable payload', { kind, from });
      return;
    }
    if (kind === 'offer') {
      await this.acceptOffer(from, parsed);
    } else if (kind === 'answer') {
      await this.acceptAnswer(from, parsed);
    } else {
      await this.acceptCandidate(from, parsed);
    }
  }

  private async acceptOffer(from: string, offer: unknown): Promise<void> {
    if (this.disposed) return;
    if (!this.localStream) {
      // No mic yet. Answering now would produce a receive-only connection that
      // never recovers (no renegotiation in WO-1), so the offer waits for the
      // mic; if the mic never comes, drain still answers receive-only.
      this.pendingRemoteOffers.set(from, offer);
      return;
    }
    const peer = this.peers.get(from) ?? this.createPeerConnection(from);
    const pc = peer.pc;
    if (pc.signalingState === 'have-local-offer') {
      // Glare — both sides offered (possible when an id was not yet bound).
      // Polite peer (larger id) rolls back and answers; impolite ignores.
      const localId = this.ports.getLocalPeerId();
      const polite = !!localId && localId > from;
      if (!polite) {
        getEngineLogger().warn('VoiceChat', 'Ignoring remote offer during glare (impolite peer)', { from });
        return;
      }
      try {
        await pc.setLocalDescription({ type: 'rollback' } as RTCSessionDescriptionInit);
      } catch {
        // Rollback unsupported — closing and rebuilding is the honest fallback.
        this.destroyPeer(from);
        this.createPeerConnection(from);
      }
    }
    const activePc = this.peers.get(from)?.pc;
    if (!activePc) return;
    try {
      await activePc.setRemoteDescription(offer as RTCSessionDescriptionInit);
      await this.flushCandidates(from, activePc);
      const answer = await activePc.createAnswer();
      await activePc.setLocalDescription(answer);
      this.ports.sendSignal({ kind: 'answer', to: from, payload: JSON.stringify(answer) });
    } catch (error) {
      getEngineLogger().warn('VoiceChat', `Failed to answer offer from ${from}`, error);
    }
  }

  private async acceptAnswer(from: string, answer: unknown): Promise<void> {
    if (this.disposed) return;
    const peer = this.peers.get(from);
    if (!peer) {
      getEngineLogger().warn('VoiceChat', 'Answer from a peer we never offered to; dropped', { from });
      return;
    }
    try {
      await peer.pc.setRemoteDescription(answer as RTCSessionDescriptionInit);
      await this.flushCandidates(from, peer.pc);
    } catch (error) {
      getEngineLogger().warn('VoiceChat', `Failed to apply answer from ${from}`, error);
    }
  }

  private async acceptCandidate(from: string, candidate: unknown): Promise<void> {
    if (this.disposed) return;
    const peer = this.peers.get(from);
    // Candidates legitimately precede the description they belong to (ICE
    // gathers while the offer/answer round trip is still in flight), so an
    // unknown peer or an unset remote description queues rather than drops.
    if (!peer || !peer.pc.remoteDescription) {
      const queue = this.candidateQueues.get(from) ?? [];
      queue.push(candidate);
      this.candidateQueues.set(from, queue);
      return;
    }
    try {
      await peer.pc.addIceCandidate(candidate as RTCIceCandidateInit);
    } catch (error) {
      getEngineLogger().warn('VoiceChat', `Rejected ICE candidate from ${from}`, error);
    }
  }

  private async flushCandidates(from: string, pc: RTCPeerConnection): Promise<void> {
    const queue = this.candidateQueues.get(from);
    if (!queue || queue.length === 0) return;
    this.candidateQueues.delete(from);
    for (const candidate of queue) {
      try {
        await pc.addIceCandidate(candidate as RTCIceCandidateInit);
      } catch (error) {
        getEngineLogger().warn('VoiceChat', `Rejected queued ICE candidate from ${from}`, error);
      }
    }
  }

  private createPeerConnection(peerId: string): VoicePeer {
    const existing = this.peers.get(peerId);
    if (existing) return existing;
    const pc = new RTCPeerConnection(ICE_CONFIG);
    const peer: VoicePeer = { pc, source: null, gain: null };
    this.peers.set(peerId, peer);
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        pc.addTrack(track, this.localStream);
      }
    }
    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      this.ports.sendSignal({
        kind: 'candidate',
        to: peerId,
        payload: JSON.stringify(event.candidate),
      });
    };
    pc.ontrack = (event) => {
      this.attachRemoteAudio(peerId, peer, event);
    };
    return peer;
  }

  private async sendOffer(peerId: string): Promise<void> {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    try {
      const offer = await peer.pc.createOffer();
      await peer.pc.setLocalDescription(offer);
      this.ports.sendSignal({ kind: 'offer', to: peerId, payload: JSON.stringify(offer) });
    } catch (error) {
      getEngineLogger().warn('VoiceChat', `Failed to create offer for ${peerId}`, error);
    }
  }

  /**
   * Remote media → MediaStreamSource → GainNode → destination. 2D for now;
   * WO-2 inserts the PannerNode between the gain and the bus. The gain is
   * kept per peer so mute/volume (WO-3) has its handle without touching the
   * graph again.
   */
  private attachRemoteAudio(peerId: string, peer: VoicePeer, event: RTCTrackEvent): void {
    const ctx = this.ensureAudioContext();
    if (!ctx) return;
    const stream = (event.streams && event.streams[0]) || new MediaStream([event.track]);
    peer.source?.disconnect();
    peer.gain?.disconnect();
    const source = ctx.createMediaStreamSource(stream);
    const gain = ctx.createGain();
    source.connect(gain);
    gain.connect(ctx.destination);
    peer.source = source;
    peer.gain = gain;
    this.ports.onRemoteStream?.(peerId, stream);
  }

  private ensureAudioContext(): AudioContext | null {
    if (this.audioContext) return this.audioContext;
    if (typeof AudioContext === 'undefined') {
      getEngineLogger().warn('VoiceChat', 'AudioContext unavailable; remote voice cannot be played');
      return null;
    }
    const ctx = new AudioContext();
    // Rides the existing AudioUnlock gate — no context resumes outside a gesture.
    registerAudioContext(ctx);
    this.audioContext = ctx;
    return ctx;
  }

  private destroyPeer(peerId: string): void {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    this.peers.delete(peerId);
    this.candidateQueues.delete(peerId);
    peer.pc.onicecandidate = null;
    peer.pc.ontrack = null;
    peer.source?.disconnect();
    peer.gain?.disconnect();
    try {
      peer.pc.close();
    } catch (error) {
      getEngineLogger().warn('VoiceChat', `Failed to close peer connection for ${peerId}`, error);
    }
  }

  /**
   * Full teardown: listeners off, every peer connection closed, every local
   * track stopped, audio nodes disconnected, context closed. Idempotent.
   */
  shutdown(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.removeGestureGate();
    if (this.unsubscribeSignal) {
      this.unsubscribeSignal();
      this.unsubscribeSignal = null;
    }
    for (const peerId of [...this.peers.keys()]) {
      this.destroyPeer(peerId);
    }
    this.pendingConnects.clear();
    this.pendingRemoteOffers.clear();
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        track.stop();
      }
      this.localStream = null;
    }
    if (this.audioContext) {
      unregisterAudioContext(this.audioContext);
      void this.audioContext.close().catch(() => { /* already closed */ });
      this.audioContext = null;
    }
  }

  /** Diagnostics: peers with a live connection object. */
  getConnectedPeerIds(): string[] {
    return [...this.peers.keys()];
  }

  /** Diagnostics: whether the local mic stream is live. */
  hasLocalMic(): boolean {
    return this.localStream !== null;
  }
}
