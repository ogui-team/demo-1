// File: client/src/4-app/gameplay/GameAppRunner.ts
// Phase 6 — Game Application Runner.
//
// Main Game Loop Driver: Connects GameSessionController to
// ClientNetworkSyncBridge and ServerNetcodeRelay. Handles game loading
// sequences, network disconnect/reconnect screens, and clean application
// shutdown/teardown.
//
// Pure data + orchestration; no DOM/rendering imports. Drives the gameplay
// session and network lifecycle for the 4-app layer.
//
// Layer rule: imports from 0-foundation, 1-kernel, 2-gameplay, 3-ui, and
// within 4-app.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';
import { GameSessionController } from '@engine/2-gameplay/session/GameSessionController';
import { ClientNetworkSyncBridge } from '@engine/2-gameplay/net/ClientNetworkSyncBridge';

export type AppRunnerState = 'booting' | 'loading' | 'playing' | 'paused' | 'reconnecting' | 'disconnected' | 'quit';

export interface ServerNetcodeRelay {
  sendInput(input: { tick: number; forward: number; strafe: number; yaw: number; pitch: number; jump: boolean; attack: boolean; }): void;
  receiveSnapshot(snapshot: { tick: number; serverTimeMs: number; entities: Array<{ entityId: string; position: { x: number; y: number; z: number }; velocity: { x: number; y: number; z: number }; yaw: number; }> }): void;
  readonly isConnected: boolean;
  connect(): Promise<void>;
  reconnect(): Promise<void>;
  disconnect(): void;
  on<K extends string & keyof Record<string, unknown>>(event: K, cb: (payload: Record<string, unknown>) => void): () => void;
}

export interface GameAppRunnerOptions {
  readonly reconnectIntervalMs?: number;
  readonly maxReconnectAttempts?: number;
}

export interface AppRunnerStateSnapshot {
  readonly state: AppRunnerState;
  readonly playerId: string;
  readonly reconnectAttempts: number;
  readonly lastReconnectAt: number | null;
  readonly isConnected: boolean;
  readonly simulationTime: number;
}

export class GameAppRunner {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly session: GameSessionController;
  private readonly syncBridge: ClientNetworkSyncBridge;
  private readonly network: ServerNetcodeRelay;
  private readonly playerId: string;

  private readonly opts: Required<GameAppRunnerOptions>;

  private runnerState: AppRunnerState = 'booting';
  private reconnectAttempts = 0;
  private lastReconnectAt: number | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private lastNowMs = 0;

  constructor(
    session: GameSessionController,
    syncBridge: ClientNetworkSyncBridge,
    network: ServerNetcodeRelay,
    playerId: string,
    options: Partial<GameAppRunnerOptions> = {},
    eventBus?: EventBus<Record<string, unknown>>,
  ) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.session = session;
    this.syncBridge = syncBridge;
    this.network = network;
    this.playerId = playerId;
    this.opts = { reconnectIntervalMs: options.reconnectIntervalMs ?? 3000, maxReconnectAttempts: options.maxReconnectAttempts ?? 5 };
  }

  on<K extends string & keyof Record<string, unknown>>(event: K, cb: (payload: Record<string, unknown>) => void): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  get state(): AppRunnerState { return this.runnerState; }
  getSnapshot(): AppRunnerStateSnapshot {
    return { state: this.runnerState, playerId: this.playerId, reconnectAttempts: this.reconnectAttempts, lastReconnectAt: this.lastReconnectAt, isConnected: this.network.isConnected, simulationTime: this.session.getSnapshot().simulationTime };
  }

  async init(nowMs: number): Promise<boolean> {
    this.lastNowMs = nowMs;
    this.runnerState = 'loading';
    this.emit('runner_booting', { playerId: this.playerId, at: nowMs });
    try { await this.network.connect(); } catch { this.runnerState = 'disconnected'; this.emit('runner_disconnected', { reason: 'connect_failed', at: nowMs }); return false; }
    this.network.on('disconnected', () => { this.runnerState = 'disconnected'; this.reconnectAttempts = 0; this.emit('runner_network_disconnected', { at: Date.now() }); this._scheduleReconnect(Date.now()); });
    this.network.on('reconnected', () => { this.runnerState = 'playing'; this.reconnectAttempts = 0; this.lastReconnectAt = Date.now(); this.emit('runner_network_reconnected', { at: this.lastReconnectAt }); });
    this.session.setPaused(false, nowMs);
    this.runnerState = 'playing';
    this.emit('runner_initialized', { playerId: this.playerId, at: nowMs });
    return true;
  }

  update(dtMs: number, nowMs: number): void {
    this.lastNowMs = nowMs;
    if (this.runnerState === 'quit' || !this.session) return;
    if (this.runnerState === 'disconnected' && this.reconnectTimer === null) { this._scheduleReconnect(nowMs); }
    if (this.runnerState !== 'playing' && this.runnerState !== 'paused') return;
    this.session.update(dtMs, nowMs);
  }

  submitInput(input: { tick: number; forward: number; strafe: number; yaw: number; pitch: number; jump: boolean; attack: boolean; }): void {
    if (this.runnerState !== 'playing' && this.runnerState !== 'paused') return;
    this.syncBridge.packPlayerInput(input);
    this.network.sendInput(input);
    this.syncBridge.applyLocalInput(input, 1 / 60);
    this.emit('input_submitted', { tick: input.tick, at: this.lastNowMs });
  }

  applyServerSnapshot(snapshot: { tick: number; serverTimeMs: number; entities: Array<{ entityId: string; position: { x: number; y: number; z: number }; velocity: { x: number; y: number; z: number }; yaw: number; }> }): void {
    this.syncBridge.unpackServerFrame(snapshot as never);
    this.syncBridge.applySnapshot(snapshot);
    this.emit('snapshot_applied', { tick: snapshot.tick, entityCount: snapshot.entities.length, at: this.lastNowMs });
  }

  setPaused(paused: boolean, nowMs: number): void {
    if (this.runnerState === 'quit') return;
    this.session.setPaused(paused, nowMs);
    this.emit('runner_pause_toggled', { paused, at: nowMs });
  }

  shutdown(nowMs: number): void {
    this.runnerState = 'quit';
    this.lastNowMs = nowMs;
    if (this.reconnectTimer !== null) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    this.network.disconnect();
    this.session.setPaused(true, nowMs);
    this.emit('runner_shutdown', { at: nowMs });
  }

  private _scheduleReconnect(nowMs: number): void {
    if (this.reconnectAttempts >= this.opts.maxReconnectAttempts) { this.emit('runner_reconnect_exhausted', { attempts: this.reconnectAttempts, at: nowMs }); return; }
    this.reconnectTimer = setTimeout(() => { this.reconnectTimer = null; this.reconnectAttempts += 1; this.lastReconnectAt = nowMs; this.runnerState = 'reconnecting'; this.emit('runner_reconnecting', { attempt: this.reconnectAttempts, at: nowMs }); this.network.reconnect().then(() => { this.runnerState = 'playing'; this.session.setPaused(false, nowMs); this.emit('runner_reconnected', { attempt: this.reconnectAttempts, at: nowMs }); }).catch(() => { this._scheduleReconnect(Date.now()); }); }, this.opts.reconnectIntervalMs);
  }
}
