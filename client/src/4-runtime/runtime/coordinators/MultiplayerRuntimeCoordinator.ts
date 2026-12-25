import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { getContext } from '../../../1-kernel/core/InputContext';
import { gameBus } from '../../../1-kernel/core/EventBus';
import { logEvent } from '../../../1-kernel/core/EventLogger';
import type { AuthoritativeSnapshotSummaryPayload } from '../../../2-systems/gameplay/game/LocalPlayerBootstrapCoordinator';
import { RuntimeDiagnosticsCoordinator } from '../../diagnostics/debug/RuntimeDiagnosticsCoordinator';
import { NetworkConnectionResolver } from '../../../3-network/network/NetworkConnectionResolver';
import type { StatusMovementModifier } from '../../../3-network/network/MovementModifierContracts';
import type { RuntimeMetricsReporter } from '../../diagnostics/debug/RuntimeMetricsReporter';
import type { MultiplayerClient, MultiplayerModeId } from '../../../3-network/network/MultiplayerClient';
import type { NetworkMovementIntent, NetworkSyncSystem } from '../../../3-network/network/NetworkSyncSystem';
import type { PlayerModelSystem } from '../../../2-systems/gameplay/game/PlayerModelSystem';
import type { WeaponSystem } from '../../../2-systems/gameplay/systems/combat/WeaponSystem';
import type { HealthSystem } from '../../../2-systems/gameplay/systems/HealthSystem';
import type { GameModeManager } from '../../../2-systems/gameplay/game/GameModeManager';
import type { HUDSystem } from '../../../2-systems/gameplay/systems/HUDSystem';
import type { RuntimeIssueSnapshot, RuntimeAppState } from '../RuntimeTypes';
import type { ClientWorldRuntimeCoordinator } from './ClientWorldRuntimeCoordinator';
import type { EngineController, SessionAuthorityIntent } from '../../../1-kernel/core/EngineController';
import { normalizeAvatarAppearance } from '../../../2-systems/gameplay/game/AvatarBuilder';
import { applyServerSkillProgress } from '../../../2-systems/gameplay/systems/progression/SkillXPSystem';
import { ReplicatedPlayerState } from '../../../2-systems/gameplay/game/ReplicatedPlayerState';
import {
  cloneTropicalHorrorArchetypeAppearance,
  DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID,
  resolveTropicalHorrorArchetypeId,
  type TropicalHorrorArchetypeId,
} from '../../../2-systems/ArchetypeDefinitions';
import {
  collectMultiplayerDiagnosis,
  type MultiplayerDiagnosis,
} from '../../diagnostics/debug/multiplayerDiagnosis';
// `loadFrontierCharacterProfile` is exported from the allocator panel, NOT from
// `2-systems/.../frontier/FrontierContracts` — the contract module owns the
// storage KEY and the type guard, but the read/write helpers live beside the
// UI that writes them.
import {
  loadFrontierCharacterProfile,
  saveFrontierCharacterProfile,
  setFrontierCharacterLocked,
} from '../../ui/AureliaAttributeAllocator';
import {
  loadSelectedCharacterId,
  saveSelectedCharacterId,
} from '../../../2-systems/gameplay/systems/frontier/FrontierContracts';
import { AURELIA_FRONTIER_MAP_ID, hostGameModeForMap } from '@shared/contracts';

/**
 * THE SHARED FRONTIER — the one world "Play Online" enters.
 *
 * A player joins it by MAP, because the room the first player hosted has a
 * server-assigned id (`lobby_3`) nobody can predict; the name is what the
 * room is called when it has to be created. Both are here, next to the flow
 * that uses them, rather than in a second module that could drift.
 *
 * THE MODE IS DERIVED, NOT WRITTEN — a map that carries its own mode cannot
 * be hosted under another map's mode (see `CHARACTER_HOST_MODE` in
 * `UICompositionCoordinator` for what that cost).
 */
import { MMO_HETZNER_STARTER_PROFILE } from '@shared/contracts';
const SHARED_FRONTIER_MAP = AURELIA_FRONTIER_MAP_ID;
const SHARED_FRONTIER_NAME = 'Aurelia Frontier';
const SHARED_FRONTIER_MODE = hostGameModeForMap(SHARED_FRONTIER_MAP);
/** Explicit Hetzner starter target: 16 concurrent overworld players. Tune via server
 *  capacity env (MAX_PLAYERS_PER_PERSISTENT_ROOM) after measuring the rented box. */
const SHARED_FRONTIER_MAX_PLAYERS = MMO_HETZNER_STARTER_PROFILE.targetConcurrentOverworldPlayers;

/**
 * `readyState` as a word. The numeric constants (0/1/2/3) are meaningless in a
 * pasted log line, and the diagnosis table is read by someone who is already
 * guessing.
 */
function socketStateLabel(client: MultiplayerClient): string {
  const raw = (client as unknown as { socketReadyState?: number }).socketReadyState;
  switch (raw) {
    case 0: return 'connecting';
    case 1: return 'open';
    case 2: return 'closing';
    case 3: return 'closed';
    default: return 'unknown';
  }
}

interface SessionLifecycleAdapter {
  handleLocalPlayerActualized(payload: {
    playerId: string | null;
    entityId: string | null;
    tick: number | null;
    forced: boolean;
    latencyMs: number | null;
    source: string;
  }): void;
  handleConnected(payload: { playerId: string; roomId: string; hosted?: boolean }): void;
  handleDisconnected(reason?: string): void;
  handleLocalPlayerDeath(payload: { playerId: string }, localPlayerId: string | null): void;
  handlePlayerRespawn(payload: { playerId: string; position: { x: number; y: number; z: number } }, localPlayerId: string | null): void;
  handleRoundEnd(): void;
  handleInitializeRound(reason: string): void;
  setRuntimeMetricsSession(kind: 'multiplayer' | 'scripted' | 'freeplay', identifier: string): void;
  getRuntimeMetricsSessionId(): string | null;
  shouldCaptureRuntimeMetrics(): boolean;
}

interface GameLaunchAdapter {
  startMultiplayerMatch(data: { map: string; mode: string; sessionId: string; late?: boolean }): void;
}

interface OverlayRuntimeAdapter {
  setInGameMode(mode: 'play' | 'editor' | 'spectator'): void;
  attachInGameModePanelClient(hosted: boolean): void;
  showServerBrowser(): void;
  buildRuntimeIssueSnapshot(): Record<string, unknown>;
}

interface HitFeedbackAdapter {
  showHitMarker(isKill: boolean): void;
  showDamageTaken(amount: number, options?: { direction?: 'front' | 'back' | 'left' | 'right' | null }): void;
  showKillConfirm(targetId: string): void;
}

type SyncGateState = 'locked' | 'waiting_manifest' | 'ready';

/**
 * Narrow runtime authority capability exposed to multiplayer coordinators.
 * Keeps the controller boundary limited to state transitions, mode control, and session intent.
 */
export type MultiplayerEngineControllerAuthority = Pick<EngineController,
  | 'is'
  | 'transition'
  | 'setAppState'
  | 'getRuntimeMode'
  | 'setRuntimeMode'
  | 'requestSessionAuthorityIntent'
  | 'state'
>;

interface MultiplayerRuntimeCoordinatorConfig {
  engineController: MultiplayerEngineControllerAuthority;
  mpClient: MultiplayerClient;
  networkSyncSystem: NetworkSyncSystem;
  playerModelSystem: PlayerModelSystem;
  weaponSystem: WeaponSystem;
  healthSystem: HealthSystem;
  gameModeManager: GameModeManager;
  gameHUD: HUDSystem;
  worldRuntime: ClientWorldRuntimeCoordinator;
  runtimeDiagnosticsCoordinator: RuntimeDiagnosticsCoordinator;
  liveCullingSystem: { getDiagnostics(): Record<string, unknown> };
  hitFeedback: HitFeedbackAdapter;
  overlayRuntime: OverlayRuntimeAdapter;
}

export class MultiplayerRuntimeCoordinator {
  private readonly engineController: MultiplayerEngineControllerAuthority;
  private readonly mpClient: MultiplayerClient;

  private readonly networkSyncSystem: NetworkSyncSystem;
  private readonly playerModelSystem: PlayerModelSystem;
  private readonly weaponSystem: WeaponSystem;
  private readonly healthSystem: HealthSystem;
  private readonly gameModeManager: GameModeManager;
  private readonly gameHUD: HUDSystem;
  private readonly worldRuntime: ClientWorldRuntimeCoordinator;
  private readonly runtimeDiagnosticsCoordinator: RuntimeDiagnosticsCoordinator;
  private readonly liveCullingSystem: { getDiagnostics(): Record<string, unknown> };
  private readonly hitFeedback: HitFeedbackAdapter;
  private readonly overlayRuntime: OverlayRuntimeAdapter;

  private readonly runtimeQueryParams: URLSearchParams | null;
  private readonly serverHttpUrl: string;
  private readonly serverWsUrl: string;
  private readonly metricsBaseUrlOverride: string | null;
  private readonly networkResolver: NetworkConnectionResolver;

  private sessionLifecycleCoordinator: SessionLifecycleAdapter | null = null;
  private gameLaunchCoordinator: GameLaunchAdapter | null = null;
  private runtimeMetricsReporter: RuntimeMetricsReporter | null = null;

  private inputSendEnabled = false;
  private inputSendAccumulator = 0;
  private lastInputBlockedSignature: string | null = null;
  private lastLoggedMovementIntent = { jump: false, crouch: false };
  private lastLobbyUpdateAt = 0;
  private lastGameStartAt = 0;
  private lastGameStartSessionId: string | null = null;
  private lastRoundStartAt = 0;
  private readonly busDisposers: Array<() => void> = [];
  private readonly mpClientDisposers: Array<() => void> = [];
  private readonly gameModeDisposers: Array<() => void> = [];
  private wired = false;
  private syncGateState: SyncGateState = 'locked';
  private pendingSyncStart: { map: string; mode: string; sessionId: string; late?: boolean } | null = null;
  /**
   * The host/join attempt currently in flight, or null when no lobby attempt
   * is outstanding. Read by the `connection_lost` / `disconnected` handlers so
   * a failure can name the URL that failed instead of only reporting a code.
   */
  private pendingLobbyAttempt: { kind: 'host' | 'join'; wsUrl: string } | null = null;

  /**
   * Set by `playOnline` when it had to HOST the shared world: the next JOIN_ACK
   * answers it with `setReady(true)`, so the flow ends in the world instead of
   * in a lobby screen nobody is shown.
   */
  private pendingAutoReady = false;

  /**
   * The in-flight `playOnline` attempt, or null between attempts.
   *
   * SINGLE-FLIGHT: two entry points reach `playOnline` for the same launch —
   * the menu's Play Online handler and `connectToPersistentHub` from the
   * frontier/hub launch. Without this guard both run concurrently, and the
   * second one's `prepareMultiplayerLobby` disconnects the socket the first
   * one just joined on (`JOIN_ACK` → close 1005), which then reads as a
   * dropped session instead of a duplicate attempt. A concurrent caller
   * coalesces onto the attempt already running.
   */
  private playOnlineInFlight: Promise<void> | null = null;

  private lobbyFailureReported = false;
  /**
   * The local player's authoritative stat mirror, one per player id, held for
   * the session. See the `setReplicatedStateFactory` install in `wire()`.
   */
  private readonly localReplicatedStates = new Map<string, ReplicatedPlayerState>();

  constructor(config: MultiplayerRuntimeCoordinatorConfig) {
    this.engineController = config.engineController;
    this.mpClient = config.mpClient;
    this.networkSyncSystem = config.networkSyncSystem;
    this.playerModelSystem = config.playerModelSystem;
    this.weaponSystem = config.weaponSystem;
    this.healthSystem = config.healthSystem;
    this.gameModeManager = config.gameModeManager;
    this.gameHUD = config.gameHUD;
    this.worldRuntime = config.worldRuntime;
    this.runtimeDiagnosticsCoordinator = config.runtimeDiagnosticsCoordinator;
    this.liveCullingSystem = config.liveCullingSystem;
    this.hitFeedback = config.hitFeedback;
    this.overlayRuntime = config.overlayRuntime;

    this.runtimeQueryParams = typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search)
      : null;
    this.networkResolver = new NetworkConnectionResolver();
    this.serverHttpUrl = this.runtimeQueryParams?.get('serverHttpUrl') ?? this.networkResolver.resolveHttpUrl();
    this.serverWsUrl = this.runtimeQueryParams?.get('serverWsUrl') ?? this.networkResolver.resolveWebSocketUrl();
    this.metricsBaseUrlOverride = this.runtimeQueryParams?.get('metricsBaseUrl') ?? null;
  }

  getServerHttpUrl(): string {
    return this.serverHttpUrl;
  }

  getServerWsUrl(): string {
    return this.serverWsUrl;
  }

  private resolveRuntimeWsUrl(): string {
    return this.runtimeQueryParams?.get('serverWsUrl') ?? this.networkResolver.resolveWebSocketUrl();
  }

  /**
   * One line naming the URL and the map before the socket is opened.
   *
   * Phase 3: a `1006` from the server prints as "WebSocket closed", which
   * reads like a network problem and not like "the backend is not running".
   * The URL is the whole diagnosis — `ws://localhost:8080` means start the
   * server, and it is the difference between a one-minute fix and an hour of
   * reading client code.
   */
  private logLobbyAttempt(kind: 'host' | 'join', map: string, room: string | null, wsUrl: string): void {
    this.pendingLobbyAttempt = { kind, wsUrl };
    this.lobbyFailureReported = false;
    console.log(`[MultiplayerRuntimeCoordinator] ${kind === 'host' ? 'Hosting' : 'Joining'} lobby`, {
      wsUrl,
      httpUrl: this.resolveRuntimeHttpUrl(),
      map,
      room,
    });
  }

  /**
   * The one place a connection failure becomes visible.
   *
   * `closeCode: 1006` with no reason string is the single most misread value
   * in this whole subsystem: it looks like a flaky network, and the reader
   * goes hunting for a networking bug. In practice it almost always means the
   * backend is not listening on the port at all. So the message names the URL
   * and says the server is not reachable, and it does so ONCE per attempt —
   * a reconnect loop would otherwise reprint it several times a second.
   *
   * A REFUSAL IS NOT AN ABSENCE
   * --------------------------
   * That advice is only correct for a socket that never came up. This method also serves
   * `MultiplayerClient`'s `error` event, which fires for any frame the SERVER SENT
   * (`{ type: 'ERROR', code, message }`) — and a frame proves the opposite: the TCP connection
   * was established, the upgrade completed, and the server chose to answer.
   *
   * The two used to share one sentence, so an expired credential was reported as "no server at
   * <url>. Start the backend, then retry." with the server's own refusal text printed underneath
   * it as the detail argument. The server was running the whole time. That is worse than a vague
   * message: it is actionable in exactly the wrong direction, and it sent a developer to restart
   * a backend that was already healthy instead of looking at the token it had just rejected.
   *
   * `serverCode` is the discriminator, and it is a value that already exists rather than a new
   * flag: `MultiplayerClient._handleMessage`'s `ERROR` case sets it from `msg.code`, and its
   * `ws.onerror` emits the same event with no `code` at all. Absent code therefore means the
   * socket never opened, which is the one case where "start the backend" is right.
   */
  private reportLobbyConnectionFailure(detail: string, terminal: boolean, serverCode?: string): void {
    const attempt = this.pendingLobbyAttempt;
    if (!attempt) return;
    if (this.lobbyFailureReported) return;
    this.lobbyFailureReported = true;

    const action = attempt.kind === 'host' ? 'host' : 'join';
    let message: string;
    if (serverCode) {
      // The server answered and declined. Name its code, because the code is the actionable
      // half — "the room is full" and "your token expired" need different things from the player.
      message = terminal
        ? `Could not ${action}: ${attempt.wsUrl} refused the connection (${serverCode}). ${detail}`
        : `The server at ${attempt.wsUrl} refused the connection (${serverCode}) — reconnecting…`;
    } else {
      message = terminal
        ? `Could not ${action}: no server at ${attempt.wsUrl}. Start the backend, then retry.`
        : `Lost the server at ${attempt.wsUrl} — reconnecting…`;
    }

    console.error(`[MultiplayerRuntimeCoordinator] ${message}`, detail);
    this.gameHUD.showNotification(message, terminal ? 9 : 4);
  }

  private resolveRuntimeHttpUrl(): string {
    return this.runtimeQueryParams?.get('serverHttpUrl') ?? this.networkResolver.resolveHttpUrl();
  }

  getMetricsBaseUrlOverride(): string | null {
    return this.metricsBaseUrlOverride;
  }

  setSessionLifecycleCoordinator(coordinator: SessionLifecycleAdapter): void {
    this.sessionLifecycleCoordinator = coordinator;
  }

  setGameLaunchCoordinator(coordinator: GameLaunchAdapter): void {
    this.gameLaunchCoordinator = coordinator;
  }

  setRuntimeMetricsReporter(runtimeMetricsReporter: RuntimeMetricsReporter | null): void {
    this.runtimeMetricsReporter = runtimeMetricsReporter;
  }

  isInputSendingEnabled(): boolean {
    return this.inputSendEnabled;
  }

  transitionEngineState(target: RuntimeAppState, reason: string): boolean {
    const attempt = (next: RuntimeAppState): boolean => {
      if (this.engineController.is(next)) return true;
      if (typeof this.engineController.setAppState === 'function') {
        return this.engineController.setAppState(next);
      }
      return this.engineController.transition(next);
    };

    switch (target) {
      case 'menu':
        return attempt('menu');
      case 'lobby':
        if (this.engineController.is('boot') && !attempt('menu')) return false;
        return attempt('lobby');
      case 'starting':
        if (this.engineController.is('boot') && !attempt('menu')) return false;
        if (this.engineController.is('menu') && !attempt('lobby')) return false;
        return attempt('starting');
      case 'in_game':
        if (this.engineController.is('boot') && !attempt('menu')) return false;
        if (this.engineController.is('lobby') && !attempt('starting')) return false;
        return attempt('in_game');
      case 'play_in_editor':
        if (this.engineController.is('in_game')) {
          return attempt('play_in_editor');
        }
        return attempt('play_in_editor');
      case 'post_game':
        if (!this.engineController.is('in_game') && !this.transitionEngineState('in_game', `${reason}:pre_post_game`)) return false;
        return attempt('post_game');
    }
  }

  isGameplaySessionActive(): boolean {
    const stateManager = Engine.getStateManagerInstance();
    const gameplayActive = stateManager?.getRaw('gameplay.active');
    if (typeof gameplayActive === 'boolean') {
      if (gameplayActive) {
        return true;
      }
      // Multiplayer fallback: allow input while an active network session is running
      // even if gameplay.active briefly lags behind engine state transitions.
      if (this.mpClient.connected && this.mpClient.inGame && this.engineController.is('in_game')) {
        return true;
      }
      return false;
    }
    return this.engineController.is('in_game') || (this.mpClient.connected && this.mpClient.inGame);
  }

  private shouldProcessAuthoritativeSnapshots(): boolean {
    if (this.syncGateState === 'locked' && this.mpClient.connected) {
      return false;
    }
    return this.worldRuntime.getLocalPlayerBootstrapCoordinator().isAwaitingAuthoritativeSpawn()
      || this.engineController.is('starting')
      || this.engineController.is('in_game')
      || this.engineController.is('post_game')
      || this.syncGateState === 'waiting_manifest'
      || this.syncGateState === 'ready'
      || this.mpClient.inGame
      || !this.mpClient.connected;
  }

  resetRoundPlayerMode(): void {
    this.engineController.requestSessionAuthorityIntent?.('round-ended', 'multiplayer:reset-round-player-mode');
    if (this.mpClient.connected) {
      (this.mpClient as unknown as { _send?: (payload: unknown) => void })._send?.({
        type: 'ACTION',
        action: 'PLAYER_MODE_CHANGE',
        data: { mode: 'play' },
      });
    }
  }

  startInputSending(): void {
    // Allow input sending in OFFLINE mode (when mpClient not connected)
    // OR when sync gate is ready (multiplayer mode)
    if (!this.mpClient.connected && this.syncGateState === 'locked') {
      // Offline mode: enable input immediately
      console.log('[MultiplayerRuntimeCoordinator] startInputSending -> ENABLED (offline mode)');
      this.inputSendEnabled = true;
      this.inputSendAccumulator = 0;
      return;
    }
    
    if (this.syncGateState !== 'ready') {
      console.log('[MultiplayerRuntimeCoordinator] startInputSending -> BLOCKED (syncGateState not ready)', { state: this.syncGateState });
      return;
    }
    if (this.worldRuntime.getLocalPlayerBootstrapCoordinator().isAwaitingAuthoritativeSpawn()) {
      console.log('[MultiplayerRuntimeCoordinator] startInputSending -> BLOCKED (awaiting spawn)');
      return;
    }
    console.log('[MultiplayerRuntimeCoordinator] startInputSending -> ENABLED (multiplayer mode)');
    this.inputSendEnabled = true;
    this.inputSendAccumulator = 0;
  }

  stopInputSending(): void {
    // Only log on actual state change — repeated calls during spawn-sync
    // rounds previously spammed the console and looked like a bug loop.
    if (this.inputSendEnabled) {
      console.warn('[MultiplayerRuntimeCoordinator] stopInputSending -> DISABLED');
    }
    this.inputSendEnabled = false;
    this.inputSendAccumulator = 0;
  }

  updateInput(dt: number): void {
    // DEBUG: Log all gating conditions to find what's blocking input
    const inputSendEnabled = this.inputSendEnabled;
    const isLocalPlayerDead = this.worldRuntime.getLocalPlayerBootstrapCoordinator().isLocalPlayerDead();
    const isAwaitingAuthoritativeSpawn = this.worldRuntime.getLocalPlayerBootstrapCoordinator().isAwaitingAuthoritativeSpawn();
    const isGameplaySessionActive = this.isGameplaySessionActive();
    
    // ─ CRITICAL: In offline mode, allow input even if gameplay.active hasn't been set yet
    // The game needs input immediately after entering play mode.
    // Offline mode also has no authoritative snapshots, so awaitingAuthoritativeSpawn
    // must never gate offline input.
    const isOfflineMode = !this.mpClient.connected;
    const shouldBlockInput = !inputSendEnabled || isLocalPlayerDead || (!isOfflineMode && isAwaitingAuthoritativeSpawn) || (!isGameplaySessionActive && !isOfflineMode);
    
    if (shouldBlockInput) {
      // ─ SUPPRESS: Don't spam console with every blocked input frame in offline mode
      // Only log if it's a real multiplayer blocking issue (not just waiting for gameplay.active)
        if (!inputSendEnabled && this.mpClient.connected) {
          const blockedSignature = `${isLocalPlayerDead}|${isAwaitingAuthoritativeSpawn}|${isGameplaySessionActive}`;
          if (blockedSignature !== this.lastInputBlockedSignature) {
            this.lastInputBlockedSignature = blockedSignature;
            console.debug(`[MultiplayerRuntimeCoordinator] INPUT BLOCKED: sendEnabled=false, dead=${isLocalPlayerDead}, awaiting=${isAwaitingAuthoritativeSpawn}, sessionActive=${isGameplaySessionActive}`);
          }
        }
      this.networkSyncSystem.clearLiveLocalInput();
      // ─ CAMERA KEEP-ALIVE: keep the camera glued to the local player even while
      // input is gated, otherwise the camera freezes at its pre-spawn orbit position
      // and the player watches their avatar from a detached third-person view.
      this.worldRuntime.syncCameraToLocalPlayerEntity();
      return;
    }

    this.lastInputBlockedSignature = null;
    const movementInput = Engine.getPlayController()?.getMovementInput();
    if (!movementInput) {
      this.networkSyncSystem.clearLiveLocalInput();
      // Keep the camera glued to the player even with no input — otherwise
      // it freezes at its last position while the player drifts from server
      // reconciliation or physics.
      this.worldRuntime.syncCameraToLocalPlayerEntity();
      return;
    }

    const movementIntent = movementInput.movementIntent ?? {
      jump: movementInput.jump === true,
      crouch: movementInput.crouch === true,
    };
    if (
      movementIntent.jump !== this.lastLoggedMovementIntent.jump
      || movementIntent.crouch !== this.lastLoggedMovementIntent.crouch
    ) {
      console.log('[MovementIntent] jump/crouch set', {
        jump: movementIntent.jump,
        crouch: movementIntent.crouch,
        connected: this.mpClient.connected,
      });
      this.lastLoggedMovementIntent = {
        jump: movementIntent.jump,
        crouch: movementIntent.crouch,
      };
    }

    this.networkSyncSystem.setLiveLocalInput(movementInput);

    if (!this.mpClient.connected) {
      this.networkSyncSystem.stepLocalInput(movementInput, dt);
      const runtimePlayerId = this.worldRuntime.getActiveRuntimePlayerId();
      const localEntity = this.worldRuntime.getLocalPlayerEntity();
      if (runtimePlayerId && localEntity) {
        const kernelBridge = this.worldRuntime.getKernelBridge?.();
        const handle = kernelBridge?.getPlayerHandle(runtimePlayerId);
        if (kernelBridge && handle != null && kernelBridge.enqueueMoveCommand) {
          // Analog magnitude scales the kernel's direction components the
          // same way the movement solver scales speed: a half-deflected
          // stick asks for half speed here, there, and on the server. Absent
          // magnitude (keyboard) is 1, not 0 — see `virtualStickMath`.
          const magnitude = typeof movementInput.moveMagnitude === 'number'
            && Number.isFinite(movementInput.moveMagnitude)
            ? Math.min(1, Math.max(0, movementInput.moveMagnitude))
            : 1;
          kernelBridge.enqueueMoveCommand({
            seq: Math.floor(Engine.time.now()),
            timestamp: Engine.time.now(),
            playerId: runtimePlayerId,
            moveX: (movementInput.right ? 1 : movementInput.left ? -1 : 0) * magnitude,
            moveY: movementInput.jump ? 1 : 0,
            moveZ: (movementInput.backward ? 1 : movementInput.forward ? -1 : 0) * magnitude,
            speed: 6,
          });
        }
      }
      this.worldRuntime.syncCameraToLocalPlayerEntity();
      return;
    }

    this.inputSendAccumulator += dt;
    while (this.inputSendAccumulator >= 0.05) {
      this.inputSendAccumulator -= 0.05;
      this.networkSyncSystem.queueLocalInput(movementInput);
    }
    // The camera sync is a per-frame placement, not a per-input-tick one.
    // Calling it inside the queue loop re-ran it N times per frame (N =
    // accumulated/50ms) and each call re-built THREE vectors/lines and
    // re-applied the camera snapshot — measured at 3–14 ms/frame, spiking to
    // 83 ms when the accumulator crossed the threshold more than once.
    this.worldRuntime.syncCameraToLocalPlayerEntity();
  }

  resetSessionTimestamps(): void {
    this.lastLobbyUpdateAt = 0;
    this.lastGameStartAt = 0;
    this.lastGameStartSessionId = null;
    this.lastRoundStartAt = 0;
    this.syncGateState = 'locked';
    this.pendingSyncStart = null;
  }

  markRoundStart(): void {
    this.lastRoundStartAt = Engine.time.now();
  }

  getRuntimeAppStateLabel(): RuntimeAppState | 'menu' {
    if (this.engineController.is('post_game')) return 'post_game';
    if (this.engineController.is('in_game')) return 'in_game';
    if (this.engineController.is('starting')) return 'starting';
    if (this.engineController.is('lobby')) return 'lobby';
    return 'menu';
  }

  /**
   * @param options.preserveActiveWorld the caller has ALREADY built and mounted
   *   the world it is about to spawn into. `hardResetRuntimeState` tears the
   *   active level group out of the scene (`clearActiveLevel`) — correct for a
   *   host/join started from the MENU, where no world exists yet, and fatal for
   *   a launch that connects AFTER its build: the frontier would lose its 11k
   *   meshes plus its spawn resolver and terrain sampler, and the player would
   *   spawn into the sky. The caller that owns the world says so; this method
   *   does not try to infer it from engine state.
   */
  prepareMultiplayerLobby(reason: string, options?: { preserveActiveWorld?: boolean }): void {
    this.stopInputSending();
    this.syncGateState = 'locked';
    this.pendingSyncStart = null;
    if (this.mpClient.connected) {
      this.mpClient.disconnect();
    }
    // Clear remote avatar entities before a new host/join attempt so stale
    // session ghosts cannot survive into the next lobby/game handshake.
    this.playerModelSystem.clearAll();
    this.clearPerSessionReplicationState();
    // `preserveActiveWorld`: keep the world the caller already mounted, but
    // STILL reset the player, entities, input and network state — a launch
    // that owns a fresh world needs a clean player to spawn into it. Skipping
    // the whole reset (the first attempt at this fix) preserved the world and
    // left the player bound to stale input/entity state, so the player had no
    // control. The world-teardown steps are the only ones gated.
    this.worldRuntime.hardResetRuntimeState(`multiplayer_lobby:${reason}`, {
      allowInGame: true,
      preserveWorld: options?.preserveActiveWorld === true,
    });
    this.resetSessionTimestamps();
  }

  hostLobby(config: {
    playerName: string;
    roomName: string;
    map: string;
    mode?: MultiplayerModeId;
    killLimit: number;
    roundDurationSec: number;
    maxPlayers: number;
    botCount?: number;
    persistent?: boolean;
    wsUrl?: string;
    httpUrl?: string;
    backendFingerprint?: string;
  }): void {
    void this.runAfterAuthLock('host', async () => {
      await this.stageOwnedCosmetic(config.httpUrl ?? this.resolveRuntimeHttpUrl());
      this.mpClient.setPendingJoinAppearance(this.getLobbyJoinAppearance());
      this.mpClient.setPendingJoinArchetypeId(this.getLobbyJoinArchetypeId());
      await this.stageOwnedCharacter(config.httpUrl ?? this.resolveRuntimeHttpUrl());
      this.prepareMultiplayerLobby('host_lobby');
      // Armed AFTER prepareMultiplayerLobby: that call closes any previous
      // socket, which emits `disconnected`. Arming first would let the failure
      // handler fire on a teardown we asked for ourselves.
      this.logLobbyAttempt('host', config.map, config.roomName, config.wsUrl ?? this.resolveRuntimeWsUrl());
      // The transition happens BEFORE the socket is known to be up, because the
      // lobby UI is where a connection failure is reported. What was missing is
      // any way back: a failed host used to leave the client sitting in a lobby
      // that would never receive a single message, with no notification and no
      // console line naming the URL. `connection_lost` below is that way back.
      this.transitionEngineState('lobby', 'host_lobby');
      this.mpClient.hostRoom(config.wsUrl ?? this.resolveRuntimeWsUrl(), config.playerName, {
        name: config.roomName,
        map: config.map,
        mode: config.mode ?? 'ffa',
        killLimit: config.killLimit,
        roundDurationSec: config.roundDurationSec,
        maxPlayers: config.maxPlayers,
        botCount: config.botCount,
        persistent: config.persistent,
      });
    });
  }

  joinLobby(config: {
    playerName: string;
    roomId: string | null;
    wsUrl?: string;
    httpUrl?: string;
    backendFingerprint?: string;
    allowLateJoin?: boolean;
  }): void {
    void this.runAfterAuthLock('join', async () => {
      const httpUrl = config.httpUrl ?? this.resolveRuntimeHttpUrl();
      await this.stageOwnedCosmetic(httpUrl);
      this.mpClient.setPendingJoinAppearance(this.getLobbyJoinAppearance());
      this.mpClient.setPendingJoinArchetypeId(this.getLobbyJoinArchetypeId());
      await this.stageOwnedCharacter(httpUrl);
      this.prepareMultiplayerLobby('join_lobby');
      this.logLobbyAttempt('join', '', config.roomId, config.wsUrl ?? this.resolveRuntimeWsUrl());
      this.transitionEngineState('lobby', 'join_lobby');
      if (config.roomId) {
        this.mpClient.joinRoom(config.wsUrl ?? this.resolveRuntimeWsUrl(), config.playerName, config.roomId, !!config.allowLateJoin);
        return;
      }

      void this.mpClient.fetchServers(httpUrl).then((servers) => {
        const joinableServers = servers.filter((server) => server.id !== 'auto' && (config.allowLateJoin || server.status !== 'in_game'));
        const target = joinableServers.find((server) => server.status === 'waiting') ?? joinableServers[0];
        if (!target) return;
        this.mpClient.joinRoom(config.wsUrl ?? this.resolveRuntimeWsUrl(), config.playerName, target.id, !!config.allowLateJoin);
      });
    });
  }

  /**
   * PLAY ONLINE: character screen → the shared frontier, with nothing in between.
   *
   * The MMORPG entry, as distinct from the lobby. The old path forced the player
   * through the server browser (host or pick a room, then press READY) before a
   * world existed; this one joins the one shared persistent frontier directly,
   * and hosts it only if nobody has yet. The character sheet runs first (the
   * menu commits it before calling), so the world is entered with the character
   * the player just chose.
   *
   * WHY joinRoom DIRECTLY AND NOT `joinLobby`:
   *   · `joinLobby(roomId: null)` picks the first room in ANY state — an arena
   *     match, a horde lobby — not the frontier. The shared world is a specific
   *     room, so the selection has to name the map.
   *   · `joinLobby` is what shows the server browser UI. This flow deliberately
   *     keeps the browser constructed-but-hidden (exactly like `onHostCharacter`
   *     does for the host path, and for the same reason: JOIN_ACK has no UI
   *     consumer otherwise) so the room list never flashes.
   *   · READY is sent for the player the moment JOIN_ACK lands — a flow that
   *     ends at a character screen must not also require a press in a lobby the
   *     player is never shown.
   */
  playOnline(config: {
    wsUrl?: string;
    httpUrl?: string;
    backendFingerprint?: string;
    playerName: string;
    /**
     * The caller already owns a live world (a launch that built it and is
     * connecting so the shared room knows its player). See
     * {@link prepareMultiplayerLobby}.
     */
    preserveActiveWorld?: boolean;
  }): Promise<void> {
    // Single-flight (see `playOnlineInFlight`): a concurrent second caller —
    // menu handler racing the launch's `connectToPersistentHub` — coalesces
    // onto the attempt already running instead of re-running
    // `prepareMultiplayerLobby`, whose disconnect would tear down the socket
    // the first attempt just joined on.
    if (this.playOnlineInFlight) return this.playOnlineInFlight;
    const attempt = this.runAfterAuthLock('playOnline', async () => {
      const wsUrl = config.wsUrl ?? this.resolveRuntimeWsUrl();
      const httpUrl = config.httpUrl ?? this.resolveRuntimeHttpUrl();
      await this.stageOwnedCosmetic(httpUrl);
      this.mpClient.setPendingJoinAppearance(this.getLobbyJoinAppearance());
      this.mpClient.setPendingJoinArchetypeId(this.getLobbyJoinArchetypeId());
      await this.stageOwnedCharacter(httpUrl);
      this.prepareMultiplayerLobby('play_online', {
        preserveActiveWorld: config.preserveActiveWorld === true,
      });
      this.logLobbyAttempt('join', SHARED_FRONTIER_MAP, SHARED_FRONTIER_NAME, wsUrl);
      this.transitionEngineState('lobby', 'play_online');

      const connectedPromise = new Promise<void>((resolve, reject) => {
        let settled = false;
        const cleanup = () => {
          this.mpClient.off('connected', onConnected);
          this.mpClient.off('error', onError);
          this.mpClient.off('disconnected', onDisconnected);
          clearTimeout(timeoutId);
        };
        const fail = (message: string, code?: string) => {
          if (settled) return;
          settled = true;
          cleanup();
          this.pendingAutoReady = false;
          const error = new Error(message) as Error & { code?: string };
          if (code) error.code = code;
          reject(error);
        };
        const onConnected = () => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve();
        };
        const onError = (data: any) => {
          const code = typeof data?.code === 'string' ? data.code : undefined;
          const message = typeof data?.message === 'string' ? data.message : 'Failed to join Aurelia online session';
          // A socket failure before identity/session bind means play_online cannot
          // complete; fail fast instead of falling through to a local/offline path.
          fail(message, code);
        };
        const onDisconnected = (data: any) => {
          if (settled) return;
          const reason = typeof data?.reason === 'string' ? data.reason : 'disconnected';
          fail(`Disconnected before Aurelia online session started (${reason})`, 'PLAY_ONLINE_DISCONNECTED');
        };
        const timeoutId = setTimeout(() => {
          fail(`Timed out joining Aurelia online session at ${wsUrl}`, 'PLAY_ONLINE_TIMEOUT');
        }, 15000);

        this.mpClient.on('connected', onConnected);
        this.mpClient.on('error', onError);
        this.mpClient.on('disconnected', onDisconnected);

        if (this.mpClient.connected && this.mpClient.playerId) {
          onConnected();
        }
      });

      // Discover the shared persistent frontier. fetchServers returns [] on
      // transport/shape errors; only host when the endpoint answered cleanly and
      // no shared room exists. Otherwise retry a direct join by asking the
      // server for a waiting/in_game room is not possible without id, so fail
      // explicitly and let the UI report the backend problem.
      const servers = await this.mpClient.fetchServers(httpUrl);
      const fetchLooksValid = Array.isArray(servers);
      const shared = fetchLooksValid
        ? servers.find((server) => server.id !== 'auto' && server.map === SHARED_FRONTIER_MAP)
        : undefined;

      if (shared) {
        // Late-join allowed: the shared room may already be in_game.
        this.pendingAutoReady = true;
        this.mpClient.joinRoom(wsUrl, config.playerName, shared.id, true);
      } else if (fetchLooksValid) {
        // No shared world yet — host the persistent frontier everyone joins.
        this.pendingAutoReady = true;
        this.mpClient.hostRoom(wsUrl, config.playerName, {
          name: SHARED_FRONTIER_NAME,
          map: SHARED_FRONTIER_MAP,
          mode: SHARED_FRONTIER_MODE,
          killLimit: 0,
          roundDurationSec: 0,
          maxPlayers: SHARED_FRONTIER_MAX_PLAYERS,
          botCount: 0,
          persistent: true,
        });
      } else {
        this.pendingAutoReady = false;
        throw new Error(`Could not query Aurelia server list at ${httpUrl}`);
      }

      await connectedPromise;
    });
    this.playOnlineInFlight = attempt;
    const clearInFlight = (): void => {
      if (this.playOnlineInFlight === attempt) this.playOnlineInFlight = null;
    };
    void attempt.then(clearInFlight, clearInFlight);
    return attempt;
  }

  dispose(): void {
    while (this.busDisposers.length > 0) { this.busDisposers.pop()?.(); }
    while (this.mpClientDisposers.length > 0) { this.mpClientDisposers.pop()?.(); }
    while (this.gameModeDisposers.length > 0) { this.gameModeDisposers.pop()?.(); }
    this.wired = false;
    this.stopInputSending();
    // Release anything still bound on the way out. `NetworkSyncSystem` has no
    // `dispose()` of its own, so without this a torn-down coordinator leaves
    // its remote bindings pointing at destroyed entities.
    this.playerModelSystem.releaseRemotePlayerBindings((playerId) => {
      this.networkSyncSystem.unbindRemotePlayer(playerId);
    });
    this.clearPerSessionReplicationState();
  }

  /**
   * Drop the per-session replication bookkeeping.
   *
   * Both maps are session-scoped and neither had a clear site before Phase 1:
   * `hardResetRuntimeState` lives in `ClientWorldRuntimeCoordinator` and has no
   * reference to this coordinator, and `RUNTIME_RESET` is emitted at the very
   * end of it without this class observing. Left alone they would pin one
   * `ReplicatedPlayerState` and one signature string per player per session
   * for the lifetime of the page.
   *
   * Called from `prepareMultiplayerLobby` (every host/join attempt) and from
   * `dispose` (app teardown).
   */
  private clearPerSessionReplicationState(): void {
    this.localReplicatedStates.clear();
    // The equipment signatures are the other half: a stale signature
    // suppresses the first real equipment change of the next session, so a
    // player would keep rendering the previous session's gear.
    this.lastForwardedEquipment.clear();
  }

  private onMpClient(event: string, handler: (...args: any[]) => void): void {
    this.mpClient.on(event as never, handler as never);
    this.mpClientDisposers.push(() => {
      this.mpClient.off(event as never, handler as never);
    });
  }

  private onGameMode(eventName: string, handler: (...args: any[]) => void): void {
    this.gameModeManager.on(eventName as never, handler as never);
    this.gameModeDisposers.push(() => {
      this.gameModeManager.off(eventName as never, handler as never);
    });
  }

  private async runAfterAuthLock(
    action: 'host' | 'join' | 'playOnline',
    callback: () => void | Promise<void>,
  ): Promise<void> {
    const globalAuthLock = this.getGlobalAuthLockPromise();
    if (globalAuthLock) {
      try {
        await this.withTimeout(globalAuthLock, 3000);
      } catch (error) {
        console.warn(`[MultiplayerRuntimeCoordinator] Auth lock timeout before ${action}, continuing with guest fallback`, error);
      }
    }

    // Awaited, not fired. The callback registers the character with the server, and a join that
    // raced ahead of it would carry a null `characterId` and arrive as the default sheet — a
    // silent wrong answer on the FIRST join after the change, which is exactly the join every
    // existing player makes.
    await callback();
  }

  private getGlobalAuthLockPromise(): Promise<unknown> | null {
    if (typeof window === 'undefined') {
      return null;
    }

    const candidate = (window as any).__authLockReady;
    if (!candidate || typeof candidate.then !== 'function') {
      return null;
    }

    return candidate as Promise<unknown>;
  }

  private withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        reject(new Error(`Timed out waiting for auth lock after ${timeoutMs}ms`));
      }, timeoutMs);

      void promise.then(
        (value) => {
          clearTimeout(timeoutId);
          resolve(value);
        },
        (error) => {
          clearTimeout(timeoutId);
          reject(error);
        },
      );
    });
  }

  wire(): void {
    if (!this.sessionLifecycleCoordinator) {
      throw new Error('SessionLifecycleCoordinator must be attached before wiring multiplayer runtime');
    }
    if (this.wired) {
      return;
    }
    this.wired = true;

    // The local player's stat mirror is minted HERE, not at the bind sites.
    // `bindLocalPlayer` is the single choke point every local bind passes
    // through and it calls this factory when a caller supplied no instance of
    // its own — the same arrangement as the movement-speed resolution a few
    // lines below it in `NetworkSyncSystemBindings`, and for the same reason: a
    // future bind site cannot reintroduce the omission by forgetting.
    //
    // One mirror per player, cached for the session. Minting a fresh one per
    // bind would silently discard whatever the previous instance had already
    // received, so a rebind (respawn, handle re-confirmation) would blank the
    // stats until the next snapshot.
    this.networkSyncSystem.setReplicatedStateFactory((playerId: string) => {
      const existing = this.localReplicatedStates.get(playerId);
      if (existing) return existing;
      const created = new ReplicatedPlayerState();
      this.localReplicatedStates.set(playerId, created);
      return created;
    });
    this.busDisposers.push(gameBus.on('LOCAL_PLAYER_ACTUALIZED', ({ playerId, entityId, tick, forced, latencyMs, source }) => {
      // Local player actualization IS the manifest/spawn completion signal for
      // the sync gate: the authoritative spawn was found, bound, and the local
      // entity is live. Without promoting here, a gate armed by beginSyncGate
      // stayed waiting_manifest forever when actualization completed via the
      // FULL_SYNC_DATA / lifecycle path instead of the authoritative_snapshot
      // handler — leaving input sending blocked despite a playable session.
      this.tryPromoteSyncGate('local_player_actualized');
      this.sessionLifecycleCoordinator?.handleLocalPlayerActualized({
        playerId,
        entityId,
        tick,
        forced,
        latencyMs,
        source,
      });
    }));

    this.onMpClient('authoritative_snapshot', (payload) => {
      if (!this.shouldProcessAuthoritativeSnapshots()) return;
      if (!this.worldRuntime.assertSpawnSystemsReady('authoritative_snapshot')) return;
      const snapshotSummary = this.worldRuntime.summarizeAuthoritativeSnapshot(payload);
      if (this.worldRuntime.getLocalPlayerBootstrapCoordinator().isAwaitingAuthoritativeSpawn() || payload.tick <= 1) {
        this.worldRuntime.logSpawnDiagnostic('PLAYER SPAWN REQUEST', {
          source: 'authoritative_snapshot',
          tick: payload.tick,
          containsLocalPlayer: snapshotSummary.containsLocalPlayer,
          localPlayerHasPosition: snapshotSummary.localPlayerHasPosition,
          playerTypes: payload.entities
            .filter((entity: any) => entity.type === 'player')
            .map((entity: any) => ({ id: entity.id, type: entity.type, hasPosition: !!entity.position })),
        });
      }
      // ORDER IS LOAD-BEARING.
      //
      // 1. `syncFromPayload` spawns the remote players' entities and creates
      //    their `ReplicatedPlayerState` mirrors.
      // 2. `syncRemotePlayerBindings` hands those mirrors to the network layer.
      // 3. `applyAuthoritativeSnapshot` then applies this tick's snapshot.
      //
      // Applying the snapshot BEFORE the bindings exist would drop the very
      // first tick's authoritative stat payload on the floor: `applySnapshot`
      // returns early when `bindings.get(entityId)` is undefined, and a
      // snapshot is not replayed. The player's stats would then be one tick
      // stale until the next arrival — harmless-looking, but it means the
      // mirror is wrong for exactly as long as the spawn takes, and a player
      // who spawns and is killed inside one tick would never be correct at all.
      this.playerModelSystem.syncFromPayload(payload.entities, payload.timestamp ?? Engine.time.now());
      this.playerModelSystem.syncRemotePlayerBindings((playerId, entity, replicatedInstance) => {
        this.networkSyncSystem.bindRemotePlayer(playerId, entity, { replicatedInstance });
      });
      this.playerModelSystem.releaseRemotePlayerBindings((playerId) => {
        this.networkSyncSystem.unbindRemotePlayer(playerId);
      });
      this.networkSyncSystem.applyAuthoritativeSnapshot(this.toReplicationSnapshot(payload));
      if (this.syncGateState === 'waiting_manifest' && this.playerModelSystem.isEntityRegistryEmpty()
        && !this.worldRuntime.getLocalPlayerBootstrapCoordinator().isAwaitingAuthoritativeSpawn()) {
        // Only re-request once per await cycle — re-requesting on every snapshot
        // caused the stopInputSending spam loop that kept input disabled.
        this.worldRuntime.getLocalPlayerBootstrapCoordinator().requestAuthoritativeSpawnSync();
      }
      this.tryPromoteSyncGate('authoritative_snapshot');
      this.worldRuntime.injectAuthoritativeSnapshotBinding(
        this.mpClient.playerId,
        payload.entities.map((entity: any) => ({ id: entity.id, isPlayerControlled: entity.isPlayerControlled })),
      );
      this.worldRuntime.updateAuthoritativeSnapshotTracking(payload);
      if (this.syncGateState !== 'ready') {
        return;
      }
      const localEntity = this.worldRuntime.findLocalAuthoritativeSnapshotEntity(payload.entities);
      const localTransform = this.networkSyncSystem.getLocalPlayerTransform();
      if (this.worldRuntime.getLocalPlayerBootstrapCoordinator().isAwaitingAuthoritativeSpawn() && (localEntity?.position || localTransform?.position)) {
        this.worldRuntime.syncLocalPlayerToAuthoritativeSpawn(
          localEntity?.position ?? localTransform!.position,
          localEntity?.rotation ?? localTransform?.rotation ?? { x: 0, y: 0, z: 0 },
          {
            source: 'authoritative_snapshot',
            tick: payload.tick,
          },
        );
      } else if (this.worldRuntime.getLocalPlayerBootstrapCoordinator().isAwaitingAuthoritativeSpawn() && payload.round?.status === 'active') {
        this.worldRuntime.getLocalPlayerBootstrapCoordinator().scheduleActualizationFailsafe('authoritative_snapshot');
        this.worldRuntime.warnSpawnDiagnostic('local authoritative player snapshot missing position', {
          playerId: this.mpClient.playerId,
          tick: payload.tick,
          roundStatus: payload.round?.status,
          binding: this.networkSyncSystem.getLocalBindingStatus(),
          localPlayerFoundInSnapshot: this.worldRuntime.getLocalPlayerBootstrapCoordinator().hasLocalPlayerInSnapshot() ?? false,
        });
      }
    });

    this.onMpClient('connected', (data) => {
      logEvent('network', `Connected as ${data.playerId} to ${data.roomId}`);
      // The socket is up, so a later `disconnected` during play is an ordinary
      // in-game drop rather than a failed lobby attempt. Clearing the attempt
      // is what stops the "no server at <url>" notification from firing in the
      // middle of a live round.
      this.pendingLobbyAttempt = null;
      this.lobbyFailureReported = false;
      // ── Inventory base URL: override the auto-detected origin so REST calls
      // always target the backend port (e.g. :8080) and not the dev-server
      // port (e.g. :3000) that window.location.origin would return.
      Engine.getInventoryGridManager()?.setServerBase(this.runtimeDiagnosticsCoordinator.getBaseUrl());
      // ── Handshake: inject local appearance into the canonical multiplayer
      // state path BEFORE setLocalPlayerId() is called so PlayerModelSystem
      // restores the correct colours/scale without waiting for a round-trip.
      const currentAppearance = normalizeAvatarAppearance(this.getLobbyJoinAppearance());
      Engine.getStateManagerInstance()?.set(
        `player.${data.playerId}.appearance`,
        currentAppearance,
      );
      Engine.getStateManagerInstance()?.set('player.local.appearance', currentAppearance);
      // Broadcast our appearance to any peers already in the room.
      this.mpClient.sendAppearance(currentAppearance);
      this.syncGateState = 'locked';
      this.pendingSyncStart = null;
      if (data.playerId) {
        this.playerModelSystem?.setLocalPlayerId(data.playerId);
        Engine.setRuntimePlayerId(data.playerId);
        // Adopt into the stateManager copy too (mirrors `setRuntimePlayerIdInState`):
        // the scoreboard/HUD reads `players.local.id` from there, and updating only
        // the Engine global left it showing the offline freeplay id after a guest
        // connect on a cold-launched session.
        Engine.getStateManagerInstance()?.set('multiplayer.playerId', data.playerId);
        Engine.getStateManagerInstance()?.set('players.local.id', data.playerId);
      }
      this.transitionEngineState('lobby', 'join_ack');
      // The Play Online flow readies up ON THE PLAYER'S BEHALF: a flow that ends
      // at a character screen must not also require a press in a lobby the
      // player is never shown. Sent here rather than after `joinRoom` because
      // `_send` needs an open socket, and JOIN_ACK is the first message that
      // proves one exists.
      if (this.pendingAutoReady) {
        // NOT consumed here: a socket that drops before GAME_START (rate
        // limit, hiccup) reconnects and re-joins the same waiting room, and
        // that JOIN_ACK needs the ready just as much as the first one did.
        // Consuming the latch on the first ack left reconnected hosts
        // seated-unready in a lobby that can never start. The latch clears
        // on GAME_START (the flow it belongs to has completed), on playOnline
        // failure, and on terminal disconnect.
        this.mpClient.setReady(true);
      }
      this.sessionLifecycleCoordinator?.handleConnected(data);
    });
    // ── Server tick synchronization: calibrate interpolation timing for smooth remote player movement
    //
    // THE RATE ARRIVES IN THE HANDSHAKE, ONCE. The server used to broadcast
    // `TICK_SYNC` on every tick so this could be calibrated from it; that
    // broadcast is gone, because a number that cannot change for the life of
    // the session does not need to be sent 60 times a second.
    //
    // The `tick_sync` subscription below is kept for a legacy server that
    // still broadcasts it — and it now carries the HANDSHAKE's rate, so the
    // two paths cannot disagree about what the server's rate is.
    this.onMpClient('server_handshake', (data) => {
      this.playerModelSystem?.onServerTickSync(data.tickRateHz);
    });
    this.onMpClient('tick_sync', (data) => {
      this.playerModelSystem?.onServerTickSync(data.tickRate);
    });

    this.onMpClient('sync_required', (data) => {
      this.mpClient.requestFullSync();
      this.beginSyncGate(data);
    });

    this.onMpClient('game_start', (data) => {
      // The auto-ready flow has landed: a later manual join must not be
      // readied on the player's behalf by a stale latch (see its declaration).
      this.pendingAutoReady = false;
      if (this.mpClient.playerId) {
        this.playerModelSystem?.setLocalPlayerId(this.mpClient.playerId);
        Engine.setRuntimePlayerId(this.mpClient.playerId);
        Engine.getStateManagerInstance()?.set('multiplayer.playerId', this.mpClient.playerId);
        Engine.getStateManagerInstance()?.set('players.local.id', this.mpClient.playerId);
      }
      this.beginSyncGate(data);
    });

    this.onMpClient('connection_lost', (payload) => {
      // Reconnects are still pending, so this is not a dead end — but the
      // player must know the server went away, or they sit in an empty lobby
      // assuming it is a rendering problem.
      this.reportLobbyConnectionFailure(`closeCode=${payload?.code ?? '?'} reason=${payload?.reason ?? '?'}`, false);
    });

    this.onMpClient('disconnected', (payload) => {
      this.syncGateState = 'locked';
      this.pendingSyncStart = null;
      this.sessionLifecycleCoordinator?.handleDisconnected(payload?.reason);
      // `prepareMultiplayerLobby` deliberately disconnects any previous socket,
      // and MultiplayerClient.disconnect() emits `disconnected` with
      // `disconnected_by_client`. Treating that as a failure would announce a
      // dead server during a perfectly healthy host/join, so it returns early.
      if (payload?.reason === 'disconnected_by_client') return;
      // `disconnected` is the terminal branch in MultiplayerClient.onclose: the
      // reconnect budget is spent or suspended. Report it, but do NOT navigate.
      //
      // Navigation to 'menu' from here is what produced "the main menu fades in
      // with the lobby browser still behind it": the ServerBrowser is a child
      // of the runtime UI root and is NOT owned by the app state, so
      // transitioning the state slides the main menu in on top of it without
      // dismissing it. `ServerBrowser` already subscribes to this same event and
      // calls `reopenToServerList('Disconnected')`, which closes the host dialog
      // and returns to the list — one owner per transition, and it is the one
      // that owns the overlay.
      if (this.pendingLobbyAttempt) {
        this.reportLobbyConnectionFailure(`reason=${payload?.reason ?? '?'}`, true);
        this.pendingLobbyAttempt = null;
      }

      // A failed attempt must not leave the auto-ready latch armed: the next
      // join — maybe an ordinary one through the server browser — would then
      // be readied up without the player asking for it.
      this.pendingAutoReady = false;
    });

    // `MultiplayerClient.onerror` emits `error` with a bare
    // `{ message: 'WebSocket error' }` — no URL, no code, and (before this
    // handler) NO LISTENER AT ALL. The console line therefore read as a
    // networking bug with no way to tell "wrong port" from "server not
    // running" from "the room id no longer exists".
    //
    // It reports, and it deliberately does NOT navigate. An earlier version
    // transitioned to 'menu' here, which was wrong twice over: the main menu
    // then rendered ON TOP of the still-visible ServerBrowser (the overlay is a
    // child of the runtime UI root, not owned by the app state), and the
    // player lost the host dialog they had just filled in. Whether to leave is
    // the caller's decision, not a side effect of noticing a socket error.
    this.onMpClient('error', (payload) => {
      const attempt = this.pendingLobbyAttempt;
      if (!attempt) return;
      this.reportLobbyConnectionFailure(
        `${payload?.message ?? 'WebSocket error'} (${attempt.wsUrl})`,
        true,
        // PRESENT only when the server sent the frame. `ws.onerror` emits the same event
        // with no code, and that absence is what makes "no server" the correct reading.
        typeof payload?.code === 'string' ? payload.code : undefined,
      );
    });

    this.onMpClient('player_died', (payload) => {
      this.sessionLifecycleCoordinator?.handleLocalPlayerDeath(payload, this.mpClient.playerId);
    });

    this.onMpClient('player_leave', (payload) => {
      logEvent('network', `Player left: ${payload.playerId}`);
      this.playerModelSystem.removePlayer(payload.playerId);
    });

    // The server's authoritative "this replicated object is gone" channel.
    //
    // The server has always sent ENTITY_DESTROY (GameSession
    // .purgeDisallowedReplicatedObjects) and the client had no receiver for it,
    // so a dropped player entity stayed drawn until the next full sync.
    // `removePlayer` is a no-op for ids this client never tracked, which is the
    // right behaviour for a message that may name anything the server purged.
    this.onMpClient('entity_destroyed', (payload) => {
      if (!payload.entityId) return;
      if (payload.entityId === this.mpClient.playerId) return;
      this.playerModelSystem.removePlayer(payload.entityId);
    });

    // ── Appearance replication ──────────────────────────────────────────────
    // Write incoming peer appearance to StateManager so PlayerModelSystem's
    // subscription rebuilds the remote avatar in real-time.
    this.onMpClient('player_appearance', (payload) => {
      if (payload.playerId === this.mpClient.playerId) return;
      Engine.getStateManagerInstance()?.set(
        `player.${payload.playerId}.appearance`,
        payload.appearance,
      );
    });

    // Re-broadcast our own appearance to peers whenever it changes.
    this.busDisposers.push(gameBus.on('PLAYER_APPEARANCE_CHANGED', ({ playerId, appearance }) => {
      if (playerId !== this.mpClient.playerId) return;
      if (this.mpClient.connected) {
        this.mpClient.sendAppearance(appearance);
      }
    }));

    this.onMpClient('player_equip', (payload) => {
      if (payload.playerId === this.mpClient.playerId) return;
      this.weaponSystem.applyRemoteEquip(payload.playerId, payload.weaponId);
    });

    this.onMpClient('player_reload', (payload) => {
      if (payload.playerId === this.mpClient.playerId) return;
      this.weaponSystem.applyRemoteReload(payload.playerId, payload.weaponId);
    });

    this.onMpClient('player_shoot', (payload) => {
      if (payload.shooterId === this.mpClient.playerId) return;
      this.weaponSystem.recordRemoteShot(payload.shooterId, payload.weapon, payload.origin, payload.direction);
    });

    this.onMpClient('inventory_state_sync', (payload) => {
      if (!payload.activeSlot) return;
      this.weaponSystem.applyRemoteEquip(payload.playerId, payload.activeSlot);
    });

    this.onMpClient('inventory_sync', (payload) => {
      if (this.engineController.is('in_game')) {
        Engine.ensureGameplayUiActive();
      }
      Engine.getInventoryGridManager()?.handleMessage({
        type: 'INVENTORY_SYNC',
        inventory: payload.inventory,
      });
    });

    this.onMpClient('ammo_state_sync', (payload) => {
      this.weaponSystem.syncAuthoritativeAmmoState(payload.playerId, payload.weaponId, {
        currentAmmo: payload.current,
        reserveAmmo: payload.reserve,
        isReloading: payload.isReloading,
      });
    });

    this.onMpClient('attribute_state_sync', (payload) => {
      if (!this.healthSystem.get(payload.playerId)) {
        this.healthSystem.register(payload.playerId, {
          maxHp: payload.maxHealth ?? 100,
          revivable: true,
          maxShield: payload.maxShield ?? 0,
          shield: payload.shield ?? 0,
        });
      }

      this.healthSystem.syncVitals(payload.playerId, {
        hp: payload.health,
        maxHp: payload.maxHealth,
        shield: payload.shield,
        maxShield: payload.maxShield,
      });

      this.worldRuntime.syncKernelHealthChannels(payload.playerId, {
        health: payload.health,
        maxHealth: payload.maxHealth,
      });

      this.syncAuthoritativeVitalsToGas(payload.playerId, {
        health: payload.health,
        maxHealth: payload.maxHealth,
        shield: payload.shield,
        maxShield: payload.maxShield,
      });
    });

    this.onMpClient('ability_state_sync', (payload) => {
      // One event, two consumers: the server-confirmed skill-XP delta and the
      // movement intent. Dropping either half silently disables a whole feature.
      // Only the local player's XP belongs in the local progression store.
      if (payload.playerId !== this.mpClient.playerId) return;
      applyServerSkillProgress(payload.skillProgress);
      if (!payload.movementIntent) return;
      this.networkSyncSystem.queueMovementIntent(payload.playerId, payload.movementIntent as NetworkMovementIntent);
    });

    this.onMpClient('world_state', ({ objects }) => {
      this.worldRuntime.assertSpawnSystemsReady('world_state');
      this.worldRuntime.getWorldObjectAuthorityService().syncRemoteWorldState(objects);
    });

    this.onMpClient('player_respawn', (payload) => {
      logEvent('network', `Player respawned: ${payload.playerId}`);
      this.sessionLifecycleCoordinator?.handlePlayerRespawn(payload, this.mpClient.playerId);
    });

    this.onMpClient('lobby_update', (lobby) => {
      this.lastLobbyUpdateAt = Engine.time.now();
      if (this.engineController.is('lobby') && lobby.countdown > 0) {
        this.transitionEngineState('starting', 'lobby_countdown');
      }
    });

    this.onMpClient('damage_taken', (payload) => {
      const direction = this.resolveDamageDirectionFromSource(payload.sourceId);
      this.hitFeedback.showDamageTaken(payload.amount, { direction });
    });

    this.onMpClient('player_killed', (payload) => {
      if (payload.killerId === this.worldRuntime.getActiveRuntimePlayerId()) {
        this.hitFeedback.showHitMarker(true);
        this.hitFeedback.showKillConfirm(payload.targetId);
      }
    });

    this.onGameMode('round_end', () => {
      logEvent('engine', 'Round ended');
      this.sessionLifecycleCoordinator?.handleRoundEnd();
    });

    this.onGameMode('initialize_round', ({ reason }) => {
      logEvent('engine', `Initialize round via ${reason}`);
      this.sessionLifecycleCoordinator?.handleInitializeRound(reason);
    });

    this.onGameMode('round_start', ({ round }) => {
      logEvent('engine', `Round started (${round.roundNumber})`);
    });
  }

  private getLobbyJoinAppearance(): Record<string, unknown> {
    // Race/vocation overlay from the canonical local profile mirror: the
    // appearance state is written by the customize path and predates the
    // pillar fields, so without this the join payload would silently omit
    // them on every join (§3: right reader, installed after the consumer).
    const profile = loadFrontierCharacterProfile();
    const pillarOverlay = {
      raceId: profile?.raceId ?? 'human_male',
      vocationId: profile?.vocationId ?? 'vagabond',
    };
    const lobbyAppearance = Engine.getStateManagerInstance()?.get('lobby.localPlayer.appearance');
    if (!lobbyAppearance || typeof lobbyAppearance !== 'object') {
      return { ...this.playerModelSystem.getLocalAppearance(), ...pillarOverlay };
    }
    const appearance = lobbyAppearance as Record<string, unknown>;
    const normalized = normalizeAvatarAppearance(appearance);
    return {
      ...normalized,
      ...pillarOverlay,
      cosmeticProductId: typeof appearance.cosmeticProductId === 'string'
        ? appearance.cosmeticProductId
        : null,
    };
  }

  private async stageOwnedCosmetic(httpUrl: string): Promise<void> {
    try {
      const response = await fetch(`${httpUrl}/api/commerce/entitlements`, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      });
      if (response.status === 401) return;
      if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
        console.warn('[MultiplayerRuntimeCoordinator] Equipped cosmetic could not be loaded; joining with the current appearance.');
        return;
      }

      const entitlements = await response.json() as { equippedProductId?: unknown };
      if (entitlements.equippedProductId !== null && typeof entitlements.equippedProductId !== 'string') {
        throw new Error('The equipped cosmetic response was invalid.');
      }
      this.playerModelSystem.setLocalAppearance({
        ...this.playerModelSystem.getLocalAppearance(),
        cosmeticProductId: entitlements.equippedProductId ?? null,
      });
    } catch (error) {
      console.warn(
        '[MultiplayerRuntimeCoordinator] Equipped cosmetic could not be loaded; joining with the current appearance.',
        error,
      );
    }
  }

  private getLobbyJoinArchetypeId(): TropicalHorrorArchetypeId {
    const stateManager = Engine.getStateManagerInstance();
    const rawArchetypeId = stateManager?.get('lobby.localPlayer.archetype') ?? stateManager?.get('player.local.archetype');
    return resolveTropicalHorrorArchetypeId(rawArchetypeId) ?? DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID;
  }

  /**
   * Make the server own this player's character, then stage its id for the join payload.
   *
   * WHY THIS RUNS BEFORE EVERY JOIN
   * ------------------------------
   * The join payload used to carry the sheet. It carries a `characterId` now, and a character
   * that exists only in `localStorage` has no id — so without this call every existing player
   * would arrive with no character and silently spawn as the archetype's base sheet, losing the
   * fifteen points they spent. This is the migration, and it runs on the join path rather than
   * at boot because the join is the moment the character has to exist.
   *
   * `POST /characters` is create-or-fetch. The selected id is checked by the server, and
   * the authoritative sheet comes straight back. Repeating the request is intentional:
   * relying on a cached id would make deleting a character leave a stale id staged for join.
   *
   * NEVER BLOCKS THE JOIN. If this fails — offline, a server without the endpoint, a rejected
   * sheet — the staged id stays null and the server falls back to the archetype's base sheet,
   * which is exactly what an unreadable sheet produced before. A character fetch that could
   * prevent somebody from joining would be a worse bug than the one it fixes.
   */
  private async stageOwnedCharacter(httpUrl: string): Promise<void> {
    const profile = loadFrontierCharacterProfile();
    if (!profile) {
      // No local sheet at all. The server has nothing to create one from, and inventing a
      // default here would mean the player's first character is chosen for them by a network
      // call rather than by them.
      this.mpClient.setPendingCharacterId(null);
      return;
    }

    try {
      // The selection names the target: an owned unplayed character is updated in place, and
      // anything else (null, a stranger's id) creates — or dedupes against an identical sheet.
      // Sending the id is what stops every join from minting a duplicate of the same build.
      const response = await fetch(`${httpUrl}/auth/characters`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          characterId: loadSelectedCharacterId(),
          name: profile.name,
          archetypeId: profile.archetypeId,
          allocation: profile.allocation,
          hardcore: profile.hardcore,
          jobId: profile.jobId,
          gender: profile.gender,
          raceId: profile.raceId ?? 'human_male',
          vocationId: profile.vocationId ?? 'vagabond',
        }),
      });
      // `historyApiFallback` serves index.html with HTTP 200 for every unknown path, so a 200
      // is not evidence the endpoint exists. Gating on content-type is the only honest check,
      // and a bare `catch {}` around the parse would turn that into a silent "no character".
      if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
        console.warn('[MultiplayerRuntimeCoordinator] Character registration unavailable; joining with the default sheet.');
        this.mpClient.setPendingCharacterId(null);
        return;
      }
      const body = await response.json() as {
        locked?: unknown;
        character?: {
          characterId?: unknown;
          name?: unknown;
          archetypeId?: unknown;
          allocation?: unknown;
          hardcore?: unknown;
          jobId?: unknown;
          gender?: unknown;
        } | null;
      };
      const characterId = typeof body.character?.characterId === 'string' ? body.character.characterId : null;
      this.mpClient.setPendingCharacterId(characterId);
      // The server minted (or confirmed) an id for this sheet — remember it as the selection
      // so the next POST targets the same character instead of minting a duplicate, and the
      // roster pre-selects it on the next visit.
      if (characterId) {
        saveSelectedCharacterId(characterId);
      }

      if (body.locked === true) {
        this.adoptServerCharacter(body.character, profile);
      }
    } catch (error) {
      console.warn('[MultiplayerRuntimeCoordinator] Could not register the character with the server.', error);
      this.mpClient.setPendingCharacterId(null);
    }
  }

  /**
   * Overwrite the local sheet with the one the server actually holds.
   *
   * WHY THIS IS THE FIX FOR A SILENT FAILURE
   * ---------------------------------------
   * A character locks once it has been played. A player who edits their sheet after that gets
   * the server's sheet back and nothing else happens: no error, no message, and the local copy
   * still showing the edit they were told was saved. The two sheets simply disagree forever.
   *
   * Writing the server's copy over the local one makes `localStorage` behave like what it was
   * always supposed to become — a CACHE of the server's record rather than a second one. The
   * edit is still there for the rest of the session; on the next launch the creation screen
   * reads the authoritative sheet and shows the character the player actually has.
   *
   * It needs no change to the creation screen, which is the point: the UI reads the same
   * `loadFrontierCharacterProfile` it always has, so it inherits the correction for free. The
   * alternative — a "this character is locked" banner — is better UX and belongs in the screen,
   * but it would leave the stale sheet in place underneath it, and a stale sheet is the thing
   * that caused this.
   *
   * FIELD-BY-FIELD, and only the ones the server actually answered. A blanket spread of the
   * response would write `undefined` over anything the server omitted, which is the opposite of
   * a cache: it destroys the local copy on the strength of a partial answer.
   */
  private adoptServerCharacter(
    character: { name?: unknown; archetypeId?: unknown; allocation?: unknown; hardcore?: unknown; jobId?: unknown; gender?: unknown; raceId?: unknown; vocationId?: unknown } | null | undefined,
    local: ReturnType<typeof loadFrontierCharacterProfile>,
  ): void {
    if (!character || !local) return;

    const allocation = character.allocation;
    if (!allocation || typeof allocation !== 'object') return;

    const corrected = {
      ...local,
      name: typeof character.name === 'string' ? character.name : local.name,
      archetypeId: typeof character.archetypeId === 'string' ? (character.archetypeId as typeof local.archetypeId) : local.archetypeId,
      // `saveFrontierCharacterProfile` re-sanitises the whole sheet on write, so a malformed
      // allocation cannot be smuggled in through here — and re-deriving from the server's
      // archetypeId rather than the local one is what keeps the two from disagreeing about how
      // many points exist.
      allocation: { ...local.allocation, ...(allocation as Record<string, number>) } as typeof local.allocation,
      hardcore: typeof character.hardcore === 'boolean' ? character.hardcore : local.hardcore,
      jobId: typeof character.jobId === 'string' ? (character.jobId as typeof local.jobId) : local.jobId,
      gender: typeof character.gender === 'string' ? (character.gender as typeof local.gender) : local.gender,
      raceId: typeof character.raceId === 'string' ? (character.raceId as NonNullable<typeof local.raceId>) : local.raceId,
      vocationId: typeof character.vocationId === 'string' ? (character.vocationId as NonNullable<typeof local.vocationId>) : local.vocationId,
    };

    saveFrontierCharacterProfile(corrected);
    // And record the lock, so the character screen opens READ-ONLY next time with a stated
    // reason instead of offering an edit that will be discarded. This is the second of two
    // writers to that key; the auth layer refreshes it on sign-in.
    setFrontierCharacterLocked(true);
    console.info('[MultiplayerRuntimeCoordinator] This character has been played and is now fixed; the local sheet was reset to the server\'s copy.');
  }

  private resolveDamageDirectionFromSource(sourceId: string | undefined): 'front' | 'back' | 'left' | 'right' | null {
    if (!sourceId) {
      return null;
    }

    const camera = Engine.getEngineCamera();
    if (!camera) {
      return null;
    }

    const localEntity = this.worldRuntime.getLocalPlayerEntity();
    if (!localEntity) {
      return null;
    }

    const sourcePosition = this.playerModelSystem.getPlayerWorldPosition(sourceId)
      ?? Engine.getEntityManager()?.getEntity(sourceId)?.getPosition()
      ?? null;
    if (!sourcePosition) {
      return null;
    }

    const localPosition = localEntity.getPosition();
    const toSource = new THREE.Vector3(
      sourcePosition.x - localPosition.x,
      0,
      sourcePosition.z - localPosition.z,
    );
    if (toSource.lengthSq() < 0.0001) {
      return null;
    }
    toSource.normalize();

    const forward = camera.getWorldDirection(new THREE.Vector3());
    forward.y = 0;
    if (forward.lengthSq() < 0.0001) {
      return null;
    }
    forward.normalize();

    const dot = forward.dot(toSource);
    const crossY = forward.x * toSource.z - forward.z * toSource.x;
    if (Math.abs(dot) >= Math.abs(crossY)) {
      return dot >= 0 ? 'front' : 'back';
    }
    return crossY >= 0 ? 'right' : 'left';
  }

  handleGameStart(data: { map: string; mode: string; sessionId: string; late?: boolean }): void {
    if (this.syncGateState !== 'ready') {
      this.pendingSyncStart = { ...data };
      return;
    }
    if (!data.late) {
      const activeRoomId = this.mpClient.roomId;
      if (!activeRoomId || activeRoomId !== data.sessionId) {
        console.warn('[MultiplayerRuntimeCoordinator] Ignoring GAME_START with mismatched room context', {
          activeRoomId,
          sessionId: data.sessionId,
          playerId: this.mpClient.playerId,
        });
        return;
      }
    }
    if (this.lastGameStartSessionId === data.sessionId) {
      return;
    }
    logEvent('network', `Game start on ${data.map} (${data.mode})`);
    this.lastGameStartAt = Engine.time.now();
    this.lastGameStartSessionId = data.sessionId;
    if (this.mpClient.playerId) {
      this.playerModelSystem?.setLocalPlayerId(this.mpClient.playerId);
      this.playerModelSystem?.setLocalAppearance(
        cloneTropicalHorrorArchetypeAppearance(this.getLobbyJoinArchetypeId()),
      );
    }
    this.mpClient.markGameplayReady();
    this.gameLaunchCoordinator?.startMultiplayerMatch(data);

    const cachedSnapshot = this.mpClient.getLastAuthoritativeSnapshot();
    if (cachedSnapshot && cachedSnapshot.entities.length > 0) {
      // Same ordering as the live `authoritative_snapshot` handler, for the same
      // reason: models first so the records and their mirrors exist, then the
      // bindings, then the snapshot — otherwise the first (and here, only)
      // apply finds no binding and drops the entire authoritative payload.
      this.playerModelSystem.syncFromPayload(cachedSnapshot.entities, cachedSnapshot.timestamp ?? Engine.time.now());
      this.playerModelSystem.syncRemotePlayerBindings((playerId, entity, replicatedInstance) => {
        this.networkSyncSystem.bindRemotePlayer(playerId, entity, { replicatedInstance });
      });
      this.playerModelSystem.releaseRemotePlayerBindings((playerId) => {
        this.networkSyncSystem.unbindRemotePlayer(playerId);
      });
      this.networkSyncSystem.applyAuthoritativeSnapshot(this.toReplicationSnapshot(cachedSnapshot));
      this.worldRuntime.injectAuthoritativeSnapshotBinding(
        this.mpClient.playerId,
        cachedSnapshot.entities.map((entity) => ({ id: entity.id, isPlayerControlled: entity.isPlayerControlled })),
      );
      this.worldRuntime.updateAuthoritativeSnapshotTracking(cachedSnapshot as AuthoritativeSnapshotSummaryPayload);
      // Which of these three positions the local player is placed at, in order:
      //
      //   1. the local player in THIS snapshot — the normal case for a join that
      //      has already been streamed a full frame;
      //   2. the last frame that DID carry the local player (sticky);
      //   3. the client's own current transform — the fallback that used to be
      //      reached constantly and quietly.
      //
      // (3) is the failure. With `SNAPSHOT_ENTITY_DELTA` on, a delta frame
      // contains only what changed, so a player standing still at spawn is NOT in
      // the frame — `cachedSnapshot.entities.length > 0` is true (mobs, props), the
      // branch runs, `localEntity` is null, and the placement "adopted" whatever
      // position the client had guessed for itself. The gate then looked like it
      // worked: the player appeared at the guessed spawn, and the server's own
      // answer was never read. That is how the launch's local guess survived into
      // the live session and produced a constant 1.5 m correction residual.
      //
      // (2) is the removal of that trap: the bootstrap coordinator remembers the
      // last authoritative transform it saw, so an omitted player costs nothing.
      const stickyTransform = this.worldRuntime
        .getLocalPlayerBootstrapCoordinator()
        .getLastAuthoritativeLocalPlayerTransform();
      const localEntity = this.worldRuntime.findLocalAuthoritativeSnapshotEntity(cachedSnapshot.entities);
      const localTransform = this.networkSyncSystem.getLocalPlayerTransform();
      const adoptedPosition = localEntity?.position ?? stickyTransform?.position ?? localTransform?.position;
      const adoptedRotation = localEntity?.rotation ?? stickyTransform?.rotation ?? localTransform?.rotation ?? null;
      if (adoptedPosition && adoptedRotation) {
        this.worldRuntime.syncLocalPlayerToAuthoritativeSpawn(
          adoptedPosition,
          adoptedRotation,
          {
            source: 'game_start_cached_snapshot',
            tick: cachedSnapshot.tick,
          },
        );
      }
    }
  }

  private beginSyncGate(data: { map: string; mode: string; sessionId: string; late?: boolean }): void {
    this.pendingSyncStart = { ...data };
    this.syncGateState = 'waiting_manifest';
    this.stopInputSending();
    this.worldRuntime.getLocalPlayerBootstrapCoordinator().requestAuthoritativeSpawnSync();
    this.tryPromoteSyncGate('sync_required');
  }

  private tryPromoteSyncGate(source: string): void {
    if (this.syncGateState !== 'waiting_manifest') {
      return;
    }

    const localPlayerId = this.mpClient.playerId;
    if (!localPlayerId) {
      return;
    }

    if (this.worldRuntime.getLocalPlayerBootstrapCoordinator().isAwaitingAuthoritativeSpawn()) {
      return;
    }

    this.syncGateState = 'ready';
    const pending = this.pendingSyncStart;
    this.pendingSyncStart = null;
    if (!pending) {
      return;
    }

    logEvent('network', `Sync gate READY via ${source}`);
    this.handleGameStart(pending);
  }

  /**
   * One flat answer to "why can't we see each other", with the owning file
   * named for every failure.
   *
   * Exists because every symptom in this subsystem presented as "a screen looks
   * wrong" and none of them left a trace. The values are all already reachable
   * from here; the work is deciding what each one MEANS, which is pure and
   * lives in `multiplayerDiagnosis` so it can be unit-tested without the
   * runtime.
   */
  diagnoseMultiplayer(): MultiplayerDiagnosis {
    const modelMetrics = (this.playerModelSystem.getDebugState().metrics ?? {}) as Record<string, unknown>;
    const trackedPlayers = typeof modelMetrics.trackedPlayers === 'number' ? modelMetrics.trackedPlayers : 0;
    const localPlayerId = this.mpClient.playerId;
    const samplePlayerIds = modelMetrics.samplePlayerIds;
    const remoteFromRegistry = Array.isArray(samplePlayerIds)
      ? samplePlayerIds.filter((id): id is string => typeof id === 'string' && id !== localPlayerId)
      : [];
    const levelGroup = this.worldRuntime.getActiveLevelGroup();
    const cachedLobby = this.mpClient.getLastLobbyState();
    const localWorldPosition = this.playerModelSystem.getPlayerWorldPosition(localPlayerId);
    const remotePositions = (modelMetrics.samplePlayerPositions ?? {}) as Record<string, { x: number; y: number; z: number }>;
    const remoteDistances: Record<string, number> = {};
    if (localWorldPosition) {
      for (const [id, position] of Object.entries(remotePositions)) {
        if (id === localPlayerId) continue;
        remoteDistances[id] = Math.hypot(
          position.x - localWorldPosition.x,
          position.y - localWorldPosition.y,
          position.z - localWorldPosition.z,
        );
      }
    }
    // Pack mob counts are reported through `buildRuntimeIssueSnapshot`, which
    // owns the presenter reference. This method does not reach for it: the
    // presenter is a local of `bootstrapClientRuntime`, and inventing a
    // `worldRuntime.getFrontierPackPresenter()` to get at it would be a
    // non-existent method that happens to typecheck as optional.
    const pack = this.getFrontierPackDiagnostics();

    return collectMultiplayerDiagnosis({
      connected: this.mpClient.connected,
      socketState: socketStateLabel(this.mpClient),
      playerId: localPlayerId || null,
      roomId: this.mpClient.roomId || cachedLobby?.roomId || null,
      // The lobby roster is the authoritative "who else is here" answer; the
      // model registry only knows about players it has built a group for, which
      // is exactly the thing that can be broken.
      remotePlayerIds: cachedLobby
        ? cachedLobby.players.map((p) => p.id).filter((id) => id !== localPlayerId)
        : remoteFromRegistry,
      visibleRemoteAvatars: typeof modelMetrics.visibleModels === 'number'
        ? modelMetrics.visibleModels
        : typeof modelMetrics.activeModels === 'number'
          ? modelMetrics.activeModels
          : 0,
      remoteDistances,
      registrySize: typeof modelMetrics.entityRegistrySize === 'number' ? modelMetrics.entityRegistrySize : 0,
      localAvatarVisible: modelMetrics.localAvatarVisible === true,
      localEntityId: (modelMetrics.localPlayerEntityId as string | null) ?? null,
      appState: this.engineController.state,
      levelGroupChildren: levelGroup?.children.length ?? 0,
      packMobCount: pack.mobs,
      bufferedSnapshots: pack.bufferedSnapshots,
    });
  }

  /**
   * The pack numbers, read from the probe `bootstrapClientRuntime` installs.
   *
   * That function is the ONLY holder of the presenter reference — it is a local
   * of the bootstrap module, deliberately, so the pack renderer cannot be
   * reached from a coordinator that has no business driving it. Reading it back
   * through the published probe is the supported path; adding a
   * `getFrontierPackPresenter()` to `ClientWorldRuntimeCoordinator` would be a
   * method that does not exist, and an optional call to it would typecheck
   * while always returning undefined — the exact shape of bug this sprint has
   * been fighting.
   *
   * An absent probe means the pack is not running on this client, which is a
   * legitimate state on a non-Aurelia map and is reported as zero.
   */
  private getFrontierPackDiagnostics(): { mobs: number; bufferedSnapshots: number } {
    const probe = typeof window !== 'undefined'
      ? (window as unknown as { __getFrontierPackStats?: () => Record<string, unknown> }).__getFrontierPackStats
      : undefined;
    if (typeof probe !== 'function') return { mobs: 0, bufferedSnapshots: 0 };
    const stats = probe();
    return {
      mobs: typeof stats.interpolatedLive === 'number' ? stats.interpolatedLive : 0,
      bufferedSnapshots: typeof stats.bufferedSnapshots === 'number' ? stats.bufferedSnapshots : 0,
    };
  }

  buildRuntimeIssueSnapshot(): RuntimeIssueSnapshot {
    const cachedLobby = this.mpClient.getLastLobbyState();
    const cachedRound = this.mpClient.getLastRoundState();
    const committedSnapshot = this.mpClient.getLastAuthoritativeSnapshot();
    const committedSnapshotSummary = committedSnapshot
      ? this.worldRuntime.summarizeAuthoritativeSnapshot(committedSnapshot as AuthoritativeSnapshotSummaryPayload)
      : this.worldRuntime.getLocalPlayerBootstrapCoordinator().getLastAuthoritativeSnapshotSummary() ?? null;
    const controlTower = Engine.getControlTower?.()?.getSnapshot() ?? null;
    const protocolDiagnostics = this.mpClient.getProtocolDiagnostics();
    const runtimePlayerId = this.worldRuntime.getActiveRuntimePlayerId();
    const localEntity = this.worldRuntime.getLocalPlayerEntity();
    const localTransform = this.networkSyncSystem.getLocalPlayerTransform();
    const localBinding = this.networkSyncSystem.getLocalBindingStatus();
    const inventory = Engine.getInventoryGridManager()?.getInventory();
    const gameRound = this.gameModeManager.getRound();
    const gamePlayers = this.gameModeManager.getPlayers();
    const equippedWeapon = runtimePlayerId ? this.weaponSystem.getEquipped(runtimePlayerId) : undefined;
    const cullingDiagnostics = this.liveCullingSystem.getDiagnostics();
    const recentMessageTypes = protocolDiagnostics.recentIncoming.map((entry) => entry.type);
    const hasAuthoritativeTraffic = recentMessageTypes.includes('AUTHORITATIVE_SNAPSHOT') || recentMessageTypes.includes('WORLD_DELTA');

    const suspectedProblems: string[] = [];
    if (this.worldRuntime.getLocalPlayerBootstrapCoordinator().isAwaitingAuthoritativeSpawn()) suspectedProblems.push('Input blocked: awaiting authoritative spawn');
    if (this.mpClient.connected && this.mpClient.inGame && !this.engineController.is('in_game')) {
      suspectedProblems.push(`EngineController state mismatch: expected in_game, got ${this.engineController.state}`);
    }
    if (this.mpClient.connected && !localEntity) suspectedProblems.push('Local player entity missing');
    if (this.mpClient.connected && gameRound.status !== 'active') suspectedProblems.push('GameModeManager round is not active');
    if (this.mpClient.connected && gameRound.timeRemainingMs <= 0) suspectedProblems.push('Client round timer is not initialized');
    if (this.mpClient.connected && (cachedLobby?.players.length ?? 0) === 0) suspectedProblems.push('Lobby roster cache is empty');
    if (this.mpClient.connected && !committedSnapshotSummary && !hasAuthoritativeTraffic) suspectedProblems.push('No authoritative snapshot received yet');
    if (
      this.mpClient.connected
      && protocolDiagnostics.recentIncoming.length > 0
      && !recentMessageTypes.includes('LOBBY_UPDATE')
      && !hasAuthoritativeTraffic
    ) {
      suspectedProblems.push('Incoming packets are not being classified as lobby/snapshot updates');
    }
    if (protocolDiagnostics.recentIncoming.some((entry) => !entry.parseOk)) {
      suspectedProblems.push('Some incoming packets failed JSON parsing');
    }
    suspectedProblems.push(...this.runtimeDiagnosticsCoordinator.getNetworkHealthWarnings());
    suspectedProblems.push(...this.runtimeDiagnosticsCoordinator.getRenderingHealthWarnings());

    const serverStatusDiagnostics = this.runtimeDiagnosticsCoordinator.getServerStatus();

    return {
      suspectedProblems,
      app: {
        hudVisible: Engine.getStateManagerInstance()?.getRaw('hud.visible') === true,
        hudMode: (() => {
          const hudMode = Engine.getStateManagerInstance()?.getRaw('ui.hud.mode');
          return hudMode === 'play' || hudMode === 'editor' || hudMode === 'spectator' || hudMode === 'loading'
            ? hudMode
            : 'hidden';
        })(),
        engineState: this.engineController.state,
        inputContext: getContext(),
        pointerLock: Engine.getInputRouter()?.isPointerLocked() ?? false,
        playControllerEnabled: Engine.getPlayController()?.isEnabled() ?? false,
        playMouseLocked: Engine.getPlayController()?.isMouseLocked() ?? false,
        awaitingAuthoritativeSpawn: this.worldRuntime.getLocalPlayerBootstrapCoordinator().isAwaitingAuthoritativeSpawn(),
        actualizationState: this.worldRuntime.getLocalPlayerBootstrapCoordinator().getActualizationState() ?? 'idle',
        actualizationLatencyMs: this.worldRuntime.getLocalPlayerBootstrapCoordinator().getActualizationLatencyMs() ?? null,
        inputSendEnabled: this.inputSendEnabled,
        localPlayerDead: this.worldRuntime.getLocalPlayerBootstrapCoordinator().isLocalPlayerDead(),
      },
      multiplayer: {
        connected: this.mpClient.connected,
        inGame: this.mpClient.inGame,
        playerId: this.mpClient.playerId,
        roomId: this.mpClient.roomId,
        debugStats: this.mpClient.getDebugStats(),
        lastLobbyUpdateAgeMs: this.lastLobbyUpdateAt > 0 ? Engine.time.now() - this.lastLobbyUpdateAt : null,
        lastGameStartAgeMs: this.lastGameStartAt > 0 ? Engine.time.now() - this.lastGameStartAt : null,
        lastRoundStartAgeMs: this.lastRoundStartAt > 0 ? Engine.time.now() - this.lastRoundStartAt : null,
        lastSnapshotAgeMs: this.mpClient.getLastAuthoritativeSnapshotAgeMs(),
        lastSnapshot: committedSnapshotSummary,
        lastValidSnapshotTick: this.mpClient.getLastValidSnapshotTick() ?? this.worldRuntime.getLocalPlayerBootstrapCoordinator().getLastValidSnapshotTick() ?? null,
        localPlayerFoundInSnapshot: this.worldRuntime.getLocalPlayerBootstrapCoordinator().hasLocalPlayerInSnapshot() ?? false,
        localBinding,
        protocolDiagnostics,
      },
      server: {
        statusBaseUrl: serverStatusDiagnostics.baseUrl,
        clients: serverStatusDiagnostics.clients,
        sessions: serverStatusDiagnostics.sessions,
        transport: serverStatusDiagnostics.transport,
        sessionDiagnostics: serverStatusDiagnostics.session,
        statusAge: this.runtimeDiagnosticsCoordinator.getStatusAgeSummary(),
        error: serverStatusDiagnostics.error,
      },
      lobby: {
        cachedLobby,
        playerNames: cachedLobby?.players.map((player) => player.name) ?? [],
      },
      round: {
        cachedRound,
        gameModeRound: gameRound,
        gameModePlayers: gamePlayers.map((player) => ({
          id: player.id,
          name: player.name,
          health: player.health,
          kills: player.kills,
          deaths: player.deaths,
          equipment: player.equipment,
        })),
      },
      localPlayer: {
        runtimePlayerId,
        localEntityId: localEntity?.id ?? null,
        localEntityPosition: localEntity?.getPosition() ?? null,
        localEntityRotation: localEntity?.getRotation() ?? null,
        reconciledTransform: localTransform,
        equippedWeapon: equippedWeapon ?? null,
        currentAmmo: runtimePlayerId ? this.weaponSystem.getCurrentAmmo(runtimePlayerId) : null,
        reserveAmmo: runtimePlayerId ? this.weaponSystem.getReserveAmmo(runtimePlayerId) : null,
        inventoryPlayerId: Engine.getInventoryGridManager()?.getPlayerId() ?? null,
        inventoryEquippedWeapon: inventory?.equippedWeapon ?? null,
        inventoryItemCount: inventory?.items.length ?? 0,
      },
      rendering: {
        culling: cullingDiagnostics,
        spatialPartition: Engine.getSpatialPartitionSystem()?.getDiagnostics() ?? null,
      },
      networkSync: this.networkSyncSystem.getDiagnostics(),
      controlTower,
    };
  }

  /**
   * Last `equipment` array actually forwarded per entity, as a joined signature.
   *
   * Not a cache for correctness — a delta-suppression device. `equipment`
   * arrives as a fresh array on every `forceFull` snapshot, and
   * `ReplicationSystem.flattenSnapshot` / `hasDelta` compare replicated values
   * with `Object.is`. An array reference is never `Object.is`-equal to the
   * previous one, so forwarding it unconditionally would mark EVERY player as
   * changed on EVERY tick and defeat delta suppression entirely — and the
   * equipment mesh rebuild in `PlayerModelSystem` would run at snapshot rate.
   *
   * The server already solves this the same way: `computeDelta` compares
   * arrays element-wise (SnapshotBroadcast.ts:463). We mirror that here because
   * the field reaches us before any server-side delta logic runs.
   */
  private readonly lastForwardedEquipment = new Map<string, string>();

  private toReplicationSnapshot(payload: {
    tick: number;
    ack: number;
    lastProcessedInput?: number;
    lastProcessedInputTick?: number;
    timestamp?: number;
    entities: Array<{
      id: string;
      position?: { x: number; y: number; z: number };
      rotation?: { x: number; y: number; z: number };
      velocity?: { x: number; y: number; z: number };
      isCrouching?: boolean;
      isGrounded?: boolean;
      isAirborne?: boolean;
      statusMovementModifier?: StatusMovementModifier;
      isPlayerControlled?: boolean;
      // Authoritative combat scalars. The server writes all four in
      // `GameSession._toEntityState` and every send path spreads that object
      // unchanged, so they have been on the wire since the character sheet
      // landed. They were dropped HERE, at the last client-side gate.
      health?: number;
      maxHealth?: number;
      shield?: number;
      maxShield?: number;
      mana?: number;
      maxMana?: number;
      moveSpeed?: number;
      damageReduction?: number;
      damageMultiplier?: number;
      attackSpeed?: number;
      level?: number;
      name?: string;
      dead?: boolean;
      equipment?: string[];
      activeWeaponId?: string;
    }>;
  }) {
    const entities = payload.entities
      // World DELTAS are partial: computeDelta only includes CHANGED fields,
      // so a moving player's delta carries position without rotation. The
      // previous filter (position && rotation) dropped every position-only
      // delta — the local player never received its own movement updates and
      // appeared frozen while the server moved it. Position is the minimum
      // required for a transform update; absent rotation must stay undefined
      // so the receiver preserves the last-known rotation.
      .filter((entity) => entity.position)
      .map((entity) => {
        const replicated: Record<string, unknown> = {};

        // ── Movement state ──────────────────────────────────────────────
        // Only include fields present in the delta — absent fields on a partial
        // delta must not coerce to false and overwrite the receiver's current
        // state for isGrounded / isAirborne.
        if (entity.statusMovementModifier !== undefined) {
          replicated.statusMovementModifier = entity.statusMovementModifier;
        }
        if (entity.isPlayerControlled !== undefined) {
          replicated.isPlayerControlled = entity.isPlayerControlled;
        }
        if (
          entity.isCrouching !== undefined
          || entity.isGrounded !== undefined
          || entity.isAirborne !== undefined
        ) {
          replicated.movementState = {
            ...(entity.isCrouching !== undefined && { isCrouching: entity.isCrouching === true }),
            ...(entity.isGrounded  !== undefined && { isGrounded:  entity.isGrounded  === true }),
            ...(entity.isAirborne  !== undefined && { isAirborne:  entity.isAirborne  === true }),
          };
        }

        // ── Authoritative scalars ───────────────────────────────────────
        // Written only when the wire actually carried the field. On a partial
        // delta an absent key means "unchanged", and `applyReplicatedState`
        // keys off `hasOwnProperty` — so forwarding an explicit `undefined`
        // would not corrupt state, but forwarding a DEFAULT would. Every
        // branch below is therefore a presence test, never a default.
        //
        // `health`/`maxHealth`/`shield`/… are the vitals the `attribute_state_sync`
        // channel already carries, but they travel here as well so a single
        // snapshot apply leaves the mirror self-consistent instead of
        // interleaving two channels onto one object.
        if (entity.health !== undefined) replicated.health = entity.health;
        if (entity.maxHealth !== undefined) replicated.maxHealth = entity.maxHealth;
        if (entity.shield !== undefined) replicated.shield = entity.shield;
        if (entity.maxShield !== undefined) replicated.maxShield = entity.maxShield;
        if (entity.mana !== undefined) replicated.mana = entity.mana;
        if (entity.maxMana !== undefined) replicated.maxMana = entity.maxMana;
        if (entity.moveSpeed !== undefined) replicated.moveSpeed = entity.moveSpeed;
        if (entity.damageReduction !== undefined) replicated.damageReduction = entity.damageReduction;
        if (entity.damageMultiplier !== undefined) replicated.damageMultiplier = entity.damageMultiplier;
        if (entity.attackSpeed !== undefined) replicated.attackSpeed = entity.attackSpeed;
        if (entity.level !== undefined) replicated.level = entity.level;
        if (entity.name !== undefined) replicated.name = entity.name;
        if (entity.dead !== undefined) replicated.dead = entity.dead === true;
        if (entity.activeWeaponId !== undefined) replicated.activeWeaponId = entity.activeWeaponId;

        // `equipment` is delta-suppressed rather than merely presence-tested.
        // See `lastForwardedEquipment` for why reference equality is useless.
        if (Array.isArray(entity.equipment)) {
          const signature = entity.equipment.join('');
          if (this.lastForwardedEquipment.get(entity.id) !== signature) {
            this.lastForwardedEquipment.set(entity.id, signature);
            replicated.equipment = entity.equipment;
          }
        }

        return {
          entityId: entity.id,
          tick: payload.tick,
          transform: {
            position: entity.position!,
            rotation: entity.rotation,
          },
          velocity: entity.velocity,
          replicated: Object.keys(replicated).length > 0 ? replicated : undefined,
        };
      });

    return {
      tick: payload.tick,
      timestamp: payload.timestamp ?? Engine.time.now(),
      ackInputSeq: payload.ack,
      lastProcessedInput: payload.lastProcessedInput ?? payload.lastProcessedInputTick,
      lastProcessedInputTick: payload.lastProcessedInputTick,
      entities,
    };
  }

      private syncAuthoritativeVitalsToGas(
        playerId: string,
        vitals: {
          health?: number;
          maxHealth?: number;
          shield?: number;
          maxShield?: number;
        },
      ): void {
        const runtimePlayerId = this.worldRuntime.getActiveRuntimePlayerId();
        if (playerId !== runtimePlayerId && playerId !== this.mpClient.playerId) {
          return;
        }

        const attrs = Engine.getGasAttributeStore()?.get(playerId);
        if (!attrs) return;

        if (typeof vitals.maxHealth === 'number') {
          attrs.setBase('MaxHealth', vitals.maxHealth);
        }
        if (typeof vitals.health === 'number') {
          attrs.setBase('Health', vitals.health);
        }
        if (typeof vitals.maxShield === 'number') {
          attrs.setBase('MaxShield', vitals.maxShield);
        }
        if (typeof vitals.shield === 'number') {
          attrs.setBase('Shield', vitals.shield);
        }
      }
}
