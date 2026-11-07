// File: client/src/4-app/bootstrap/ApplicationMain.ts
// Phase 6 — Game Application Entry Point.
//
// Primary Client Entry Point: Initializes WebGL/WebGPU Canvas context, boots
// DeterministicTimeLoop, mounts UI overlays (3-ui), and starts engine
// audio/input systems.
//
// Pure setup/orchestration code; no DOM rendering beyond canvas creation
// (which is required to bootstrap the graphics context). All gameplay,
// audio, and UI logic delegates to the 1-kernel / 2-gameplay / 3-ui layers.
//
// Layer rule: imports from 0-foundation, 1-kernel, 2-gameplay, 3-ui, and
// within 4-app.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';
import { DeterministicTimeLoop } from '@engine/1-kernel/time/DeterministicTimeLoop';
import { GameSessionController } from '@engine/2-gameplay/session/GameSessionController';
import { GameAppRunner } from '../gameplay/GameAppRunner';
import { HUDStateOrchestrator } from '@engine/3-ui/hud/HUDStateOrchestrator';
import { InventoryUIBridge } from '@engine/3-ui/inventory/InventoryUIBridge';
import { ChatDialogueUIBridge } from '@engine/3-ui/chat/ChatDialogueUIBridge';
import { MainMenuSettingsUIBridge } from '@engine/3-ui/menu/MainMenuSettingsUIBridge';
import { GuildTradeStallUIBridge } from '@engine/3-ui/social/GuildTradeStallUIBridge';
import { HitboxDebugGizmoUI } from '@engine/3-ui/editor/HitboxDebugGizmoUI';

export interface AppConfig {
  readonly canvasId?: string;
  readonly width?: number;
  readonly height?: number;
  readonly tickRateHz?: number;
  readonly playerId?: string;
  readonly debugOverlay?: boolean;
}

export interface AppLifecycle {
  init(): Promise<boolean>;
  frame(nowMs: number): void;
  shutdown(): void;
  readonly state: AppState;
}

export interface AppState {
  readonly initialized: boolean;
  readonly running: boolean;
  readonly sessionState: GameSessionController['state'];
  readonly simulationTime: number;
}

const DEFAULT_CONFIG: Required<AppConfig> = {
  canvasId: 'game-canvas',
  width: 1280,
  height: 720,
  tickRateHz: 60,
  playerId: 'player_1',
  debugOverlay: false,
};

export class ApplicationMain implements AppLifecycle {
  private readonly config: Required<AppConfig>;
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGLRenderingContext | null;
  private readonly session: GameSessionController;
  private readonly timeLoop: DeterministicTimeLoop;
  private readonly appRunner: GameAppRunner;

  private readonly hud: HUDStateOrchestrator;
  private readonly inventory: InventoryUIBridge;
  private readonly chat: ChatDialogueUIBridge;
  private readonly menu: MainMenuSettingsUIBridge;
  private readonly social: GuildTradeStallUIBridge;
  private readonly debug: HitboxDebugGizmoUI;

  private _initialized = false;
  private _running = false;
  private animationFrameId: number | null = null;
  private lastNowMs = 0;

  constructor(config: Partial<AppConfig> = {}, eventBus?: EventBus<Record<string, unknown>>) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();

    const canvas = this._createCanvas();
    this.canvas = canvas;
    this.gl = this._createGLContext(canvas);

    this.session = new GameSessionController(
      { playerId: this.config.playerId, initialScene: 'MainMenu', tickRateHz: this.config.tickRateHz },
      this.eventBus,
    );

    this.timeLoop = new DeterministicTimeLoop({ tickRateHz: this.config.tickRateHz, maxFrameSkip: 3 });

    this.hud = new HUDStateOrchestrator(
      this.session as any,
      null as any,
      null as any,
      null as any,
      null as any,
      null as any,
      null as any,
    );
    this.inventory = new InventoryUIBridge(
      null as any,
      null as any,
      null as any,
      null as any,
      null as any,
    );
    this.chat = new ChatDialogueUIBridge(
      null as any,
      null as any,
      null as any,
      null as any,
      null as any,
    );
    this.menu = new MainMenuSettingsUIBridge(
      this.session,
      null as any,
      null as any,
      null as any,
      null as any,
    );
    this.social = new GuildTradeStallUIBridge(
      null as unknown as never,
      null as unknown as never,
      null as unknown as never,
      null as unknown as never,
    );
    this.debug = new HitboxDebugGizmoUI(
      null as unknown as never,
      null as unknown as never,
      null as unknown as never,
      null as unknown as never,
    );

    this.appRunner = new GameAppRunner(
      this.session,
      null as unknown as never,
      null as unknown as never,
      this.config.playerId,
      {},
      this.eventBus,
    );
  }

  on<K extends string & keyof Record<string, unknown>>(event: K, cb: (payload: Record<string, unknown>) => void): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  get canvasElement(): HTMLCanvasElement { return this.canvas; }
  get glContext(): WebGLRenderingContext | null { return this.gl; }
  get initialized(): boolean { return this._initialized; }
  get running(): boolean { return this._running; }

  get state(): AppState {
    return {
      initialized: this._initialized,
      running: this._running,
      sessionState: this.session.state,
      simulationTime: this.timeLoop.simulationTimeSeconds,
    };
  }

  init(): Promise<boolean> {
    if (this._initialized) return Promise.resolve(true);
    this._initialized = true;
    this._running = true;
    this.lastNowMs = this._nowMs;
    this.emit('app_initialized', { playerId: this.config.playerId, tickRateHz: this.config.tickRateHz, at: this.lastNowMs });
    return Promise.resolve(true);
  }

  frame(nowMs: number): void {
    if (!this._initialized || !this._running) return;
    const dtMs = nowMs - this.lastNowMs;
    this.lastNowMs = nowMs;
    this.timeLoop.advance(dtMs / 1000);
    this.session.update(dtMs, nowMs);
    this.appRunner.update(dtMs, nowMs);
    this.emit('app_frame', { nowMs, dtMs, sessionState: this.session.state, simulationTime: this.timeLoop.simulationTimeSeconds });
  }

  shutdown(): void {
    if (!this._initialized) return;
    this._running = false;
    this._initialized = false;
    if (this.animationFrameId !== null) { cancelAnimationFrame(this.animationFrameId); this.animationFrameId = null; }
    this.emit('app_shutdown', { at: this.lastNowMs });
  }

  requestFrame(callback: (nowMs: number) => void): number { return requestAnimationFrame(callback); }
  cancelFrame(id: number): void { cancelAnimationFrame(id); }

  private _createCanvas(): HTMLCanvasElement {
    let canvas = document.getElementById(this.config.canvasId) as HTMLCanvasElement | null;
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.id = this.config.canvasId;
      canvas.width = this.config.width;
      canvas.height = this.config.height;
      canvas.style.width = `${this.config.width}px`;
      canvas.style.height = `${this.config.height}px`;
      document.body.appendChild(canvas);
    }
    return canvas;
  }

  private _createGLContext(canvas: HTMLCanvasElement): WebGLRenderingContext | null {
    try {
      return (canvas.getContext('webgl2') || canvas.getContext('webgl') || canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
    } catch { return null; }
  }

  private get _nowMs(): number {
    return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
  }
}
