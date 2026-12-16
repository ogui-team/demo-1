// File: client/src/2-gameplay/session/GameSessionController.ts
// Phase 4 & 5 — Gameplay Orchestration & State Integration.
//
// Primary Gameplay Loop Orchestrator: Connects DeterministicTimeLoop,
// SceneStateMachine, CameraSystemCore, and InputMappingCore.
// Handles game pause, state resets, level load sequences, and player respawn
// lifecycle.
//
// Pure data; no DOM, no UI, no rendering. Deterministic given caller-supplied
// timestamps and input events.
//
// Layer rule: imports from 0-foundation, 1-kernel, and within 2-gameplay.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';
import { DeterministicTimeLoop } from '@engine/1-kernel/time/DeterministicTimeLoop';
import { SceneStateMachine, type SceneId, type TransitionResult } from '@engine/1-kernel/world/SceneStateMachine';
import { CameraSystemCore, type CameraInput, type CameraObstacle } from '@engine/1-kernel/camera/CameraSystemCore';
import { InputMappingCore, type RawInputEvent } from '@engine/1-kernel/input/InputMappingCore';
import { GamepadPoller } from '@engine/1-kernel/input/GamepadPoller';
import { CombatInputBuffer } from '@engine/1-kernel/gameplay/CombatInputBuffer';

export type GameSessionState = 'menu' | 'loading' | 'playing' | 'paused' | 'respawning' | 'quit';

export interface GameSessionConfig {
  /** Player entity id. */
  readonly playerId: string;
  /** Initial scene. Default 'MainMenu'. */
  readonly initialScene?: SceneId;
  /** Fixed tick rate Hz. Default 60. */
  readonly tickRateHz?: number;
  /** Camera follow sharpness. Default 8. */
  readonly cameraFollowSharpness?: number;
  /** Input buffer window ms. Default 300. */
  readonly inputBufferWindowMs?: number;
  /** Input recovery window ms. Default 400. */
  readonly inputRecoveryWindowMs?: number;
  /** Gamepad source. Default: a poller over `navigator.getGamepads()`. */
  readonly gamepadPoller?: GamepadPoller;
}

export interface RespawnInfo {
  readonly playerId: string;
  readonly position: { x: number; y: number; z: number };
  readonly respawnAt: number;
}

export interface GameSessionSnapshot {
  readonly state: GameSessionState;
  readonly scene: SceneId | null;
  readonly sceneState: import('@engine/1-kernel/world/SceneStateMachine').SceneState;
  readonly loadingProgress: number;
  readonly simulationTime: number;
  readonly isPaused: boolean;
}

export class GameSessionController {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly playerId: string;
  private readonly timeLoop: DeterministicTimeLoop;
  private readonly sceneMachine: SceneStateMachine;
  private readonly camera: CameraSystemCore;
  private readonly inputMapper: InputMappingCore;
  private readonly inputBuffer: CombatInputBuffer;
  private readonly gamepadPoller: GamepadPoller;

  private sessionState: GameSessionState = 'menu';
  private isPaused = false;
  private respawnInfo: RespawnInfo | null = null;
  private lastNowMs = 0;

  constructor(config: GameSessionConfig, eventBus?: EventBus<Record<string, unknown>>) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.playerId = config.playerId;

    this.timeLoop = new DeterministicTimeLoop({
      tickRateHz: config.tickRateHz,
      maxFrameSkip: 3,
    });

    this.sceneMachine = new SceneStateMachine({
      initialScene: config.initialScene ?? 'MainMenu',
      defaultLoadTimeMs: 1500,
    });

    this.camera = new CameraSystemCore({
      followSharpness: config.cameraFollowSharpness ?? 8,
    });

    this.inputMapper = new InputMappingCore();
    this.gamepadPoller = config.gamepadPoller ?? new GamepadPoller();
    this.inputBuffer = new CombatInputBuffer({
      bufferWindowMs: config.inputBufferWindowMs ?? 300,
      recoveryWindowMs: config.inputRecoveryWindowMs ?? 400,
      maxBuffer: 4,
    });
  }

  /** Subscribe to session events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a session event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Current session state. */
  get state(): GameSessionState {
    return this.sessionState;
  }

  /** Whether the game is paused. */
  get paused(): boolean {
    return this.isPaused;
  }

  /** Current scene id. */
  get currentScene(): SceneId | null {
    return this.sceneMachine.currentScene;
  }

  /** Time loop advance report. */
  get timeLoopReport(): import('@engine/1-kernel/time/DeterministicTimeLoop').TimeLoopAdvance {
    return {
      steps: 0,
      droppedSteps: 0,
      alpha: this.timeLoop.alpha,
      simulationTime: this.timeLoop.simulationTimeSeconds,
      simulationTick: this.timeLoop.simulationTickCount,
      accumulator: this.timeLoop.accumulatorSeconds,
    };
  }

  /** Current camera state (computed on demand via update). */
  get cameraMode(): import('@engine/1-kernel/camera/CameraSystemCore').CameraMode {
    return this.camera.cameraMode;
  }

  /** Respawn info if currently respawning. */
  get respawn(): RespawnInfo | null {
    return this.respawnInfo;
  }

  /** Pause / unpause the session. */
  setPaused(paused: boolean, nowMs: number): void {
    if (this.isPaused === paused) return;
    this.isPaused = paused;
    this.emit('session_pause_toggled', { paused, at: nowMs });
  }

  /** Toggle pause. */
  togglePause(nowMs: number): void {
    this.setPaused(!this.isPaused, nowMs);
  }

  /**
   * Main update call. Invoke every frame with wall-clock delta ms and monotonic
   * nowMs. Advances the time loop, scene machine, camera, and input buffer.
   * Returns a session snapshot.
   */
  update(dtMs: number, nowMs: number, input?: RawInputEvent): GameSessionSnapshot {
    this.lastNowMs = nowMs;

    if (input) {
      this.inputMapper.processEvent(input);
    } else {
      // No caller-supplied event this tick: poll the gamepad (E1) and feed
      // every transition/axis it produced. With no pad connected this is a
      // single null check, so the keyboard path pays nothing for it.
      const { events } = this.gamepadPoller.pollOnce(nowMs);
      for (const event of events) {
        this.inputMapper.processEvent(event);
      }
    }

    if (!this.isPaused) {
      // Advance fixed-step time loop (dt in seconds).
      this.timeLoop.advance(dtMs / 1000);

      // Advance scene machine loading progress.
      this.sceneMachine.update(dtMs, nowMs);

      // Advance input buffer cooldowns.
      this.inputBuffer.update(nowMs);

      // Update camera with input-derived look target.
      const camInput: CameraInput = {
        lookAt: { x: 0, y: 0, z: 0 },
      };
      this.camera.update(dtMs, camInput, []);
    }

    // Handle respawn lifecycle.
    if (this.sessionState === 'respawning' && this.respawnInfo && nowMs >= this.respawnInfo.respawnAt) {
      this.completeRespawn(nowMs);
    }

    return this.getSnapshot();
  }

  /** Get current session snapshot. */
  getSnapshot(): GameSessionSnapshot {
    return {
      state: this.sessionState,
      scene: this.sceneMachine.currentScene,
      sceneState: this.sceneMachine.machineState,
      loadingProgress: this.sceneMachine.loadingProgress,
      simulationTime: this.timeLoop.simulationTimeSeconds,
      isPaused: this.isPaused,
    };
  }

  // ─── Level / Scene Transitions ─────────────────────────────────────────

  /**
   * Request a scene transition (e.g. MainMenu -> WorldLoading -> Overworld).
   * Returns the transition result.
   */
  requestSceneTransition(targetScene: SceneId, nowMs: number): TransitionResult {
    const result = this.sceneMachine.requestTransition(targetScene, nowMs);
    if (result.ok) {
      this.sessionState = 'loading';
      this.emit('scene_transition_requested', { from: result.from, to: result.to, at: nowMs });
    }
    return result;
  }

  /** Force immediate scene change (no loading). */
  setSceneImmediate(sceneId: SceneId, nowMs: number): void {
    this.sceneMachine.setSceneImmediate(sceneId, nowMs);
    this.sessionState = sceneId === 'MainMenu' ? 'menu' : 'playing';
    this.emit('scene_changed', { sceneId, at: nowMs });
  }

  /** Start playing (enter world). */
  startPlaying(nowMs: number): void {
    if (this.sessionState === 'menu' || this.sessionState === 'loading') {
      this.sessionState = 'playing';
      this.respawnInfo = null;
      this.emit('session_started', { playerId: this.playerId, at: nowMs });
    }
  }

  // ─── Player Respawn Lifecycle ──────────────────────────────────────────

  /**
   * Request a player respawn. Sets state to 'respawning' and schedules
   * respawn at `nowMs + delayMs`.
   */
  requestRespawn(position: { x: number; y: number; z: number }, delayMs: number, nowMs: number): void {
    this.sessionState = 'respawning';
    this.respawnInfo = {
      playerId: this.playerId,
      position,
      respawnAt: nowMs + delayMs,
    };
    this.emit('respawn_requested', { playerId: this.playerId, position, delayMs, at: nowMs });
  }

  /** Complete an in-progress respawn. */
  private completeRespawn(nowMs: number): void {
    if (!this.respawnInfo) return;
    this.sessionState = 'playing';
    this.respawnInfo = null;
    this.emit('respawn_completed', { playerId: this.playerId, at: nowMs });
  }

  /** Cancel a pending respawn. */
  cancelRespawn(): void {
    if (this.sessionState === 'respawning') {
      this.sessionState = 'paused';
      this.respawnInfo = null;
      this.emit('respawn_cancelled', { playerId: this.playerId });
    }
  }

  // ─── Input / Buffer Access ─────────────────────────────────────────────

  /** Consume the next buffered combat input (delegates to CombatInputBuffer). */
  consumeBufferedInput(nowMs: number): import('@engine/1-kernel/gameplay/CombatInputBuffer').BufferedInput | null {
    return this.inputBuffer.consume(nowMs);
  }

  /** Check if input buffer is recovering (input locked). */
  isInputRecovering(nowMs: number): boolean {
    return this.inputBuffer.isRecovering(nowMs);
  }

  /** Input buffer recovery end time. */
  get inputBufferRecoveryEnd(): number {
    return this.inputBuffer.recoveryEnd;
  }

  // ─── Teardown ──────────────────────────────────────────────────────────

  /** Stop the session. */
  quit(nowMs: number): void {
    this.sessionState = 'quit';
    this.isPaused = true;
    this.gamepadPoller.dispose();
    this.emit('session_quit', { at: nowMs });
  }

  /** Reset session to initial state. */
  reset(nowMs: number): void {
    this.sessionState = 'menu';
    this.isPaused = false;
    this.respawnInfo = null;
    this.lastNowMs = nowMs;
    this.inputBuffer.clear();
    this.emit('session_reset', { at: nowMs });
  }
}
