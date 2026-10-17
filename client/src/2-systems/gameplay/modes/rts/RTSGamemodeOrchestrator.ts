import { BaseGameMode } from '../../game/GameModeSystem';
import type { GameModeContext } from '../../game/GameModeSystem';
import { UnifiedCameraSystem } from './systems/UnifiedCameraSystem';
import { RTSSelectionSystem } from './systems/RTSSelectionSystem';
import { RTSHUDSystem } from './systems/RTSHUDSystem';
import { FogOfWarSystem } from './systems/FogOfWarSystem';
import { RTSConstructionSystem } from './systems/RTSConstructionSystem';
import { IRTSGamemodeConfig } from './lifecycle';
import type { SpatialGridSystem } from '../../systems/physics/SpatialGridSystem';
import type { InputRouter, RoutedInputHandler, Entity } from '@engine/1-kernel/core/public-api';
const getInputRouter = () => (globalThis as any).__ENGINE_PROXY__?.getInputRouter?.() ?? null;
const getEntityManager = () => (globalThis as any).__ENGINE_PROXY__?.getEntityManager?.() ?? null;
import { HermeticStateStore, SYSTEM_TICK_TOKEN } from './state/HermeticStateStore';
import { RTSCommandProcessor } from './state/RTSCommandProcessor';
import { HudCommand } from './state/RTSGameCommands';
import type { RTSGameState } from './state/RTSGameState';
import { createRenderComponent } from '../../game/components/RenderComponent';

export interface RTSOrchestratorOptions {
  config: IRTSGamemodeConfig;
  spatialGrid: SpatialGridSystem;
  getLocalPlayerId: () => string;
}

export class RTSGamemodeOrchestrator extends BaseGameMode {
  readonly name = 'rts';
  readonly displayName = 'RTS Strategy';

  private readonly config: IRTSGamemodeConfig;
  private readonly spatialGrid: SpatialGridSystem;
  private readonly getLocalPlayerId: () => string;
  private readonly rtsStateStore = new HermeticStateStore<RTSGameState>({
    selectedEntityIds: [],
    cameraPosition: { x: 0, y: 0, z: 0 },
    fogGridWidth: 0,
    fogGridHeight: 0,
    fogCells: new Uint8Array(0),
  });
  private readonly commandProcessor = new RTSCommandProcessor<RTSGameState>();
  private cameraSystem: UnifiedCameraSystem | null = null;
  private selectionSystem: RTSSelectionSystem | null = null;
  private hudSystem: RTSHUDSystem | null = null;
  private fogSystem: FogOfWarSystem | null = null;
  private constructionSystem: RTSConstructionSystem | null = null;
  private inputRouter: InputRouter | null = null;
  private inputHandler: RoutedInputHandler | null = null;

  constructor(options: RTSOrchestratorOptions) {
    super();
    this.config = options.config;
    this.spatialGrid = options.spatialGrid;
    this.getLocalPlayerId = options.getLocalPlayerId;
  }

  onStart(ctx: GameModeContext): void {
    super.onStart(ctx);
    this.cameraSystem = new UnifiedCameraSystem({ bounds: this.config.mapBounds });
    this.cameraSystem.setMode('rts');
    this.cameraSystem.setTerrainHeightProvider(() => 0);
    this.selectionSystem = new RTSSelectionSystem(this.spatialGrid, { prioritizeHeroes: true });
    this.hudSystem = new RTSHUDSystem();
    this.fogSystem = new FogOfWarSystem({ width: this.config.gridSize, height: this.config.gridSize });
    this.constructionSystem = new RTSConstructionSystem(this.spatialGrid);

    this.spawnSampleUnits();
    this.inputRouter = getInputRouter();
    if (this.inputRouter) {
      this.inputHandler = this.createInputHandler();
      this.inputRouter.setGameModeHandler(this.inputHandler);
    }

    this.commandProcessor.register(new HudCommand());
    this.hudSystem.mount();
    this.hudSystem.setCommandHandler((commandId) => this.handleHudCommand(commandId));

    this.broadcastMatchStart(ctx);
  }

  onUpdate(_ctx: GameModeContext, dt: number): void {
    this.cameraSystem?.update(dt);
    this.selectionSystem?.update(dt);
    this.hudSystem?.update(dt);
    this.fogSystem?.update(dt);
  }

  onEnd(_ctx: GameModeContext): void {
    super.onEnd(_ctx);
    if (this.inputRouter) {
      this.inputRouter.setGameModeHandler(undefined);
      this.inputHandler = null;
      this.inputRouter = null;
    }

    this.hudSystem?.setCommandHandler(null);
    this.cameraSystem?.dispose();
    this.selectionSystem?.dispose();
    this.hudSystem?.dispose();
    this.fogSystem?.dispose();
    this.constructionSystem?.dispose();
    this.cameraSystem = null;
    this.selectionSystem = null;
    this.hudSystem = null;
    this.fogSystem = null;
    this.constructionSystem = null;
  }

  private handleHudCommand(commandId: string): void {
    const context = {
      tick: 0,
      callerId: this.getLocalPlayerId(),
      isServer: false,
    };

    this.commandProcessor.process(
      { type: 'RTS_HUD_COMMAND', payload: { commandId } },
      this.rtsStateStore,
      context,
      SYSTEM_TICK_TOKEN
    );
  }

  onPlayerJoin(_ctx: GameModeContext, playerId: string): void {
    // The RTS mode may choose to place a new player on the battlefield.
  }

  onPlayerDeath(_ctx: GameModeContext, playerId: string, killedBy: string): void {
    // Delegate death handling to a game-specific rule set.
  }

  private createInputHandler(): RoutedInputHandler {
    return {
      handleKeyDown: (event) => this.cameraSystem?.handleKeyDown?.(event) ?? false,
      handleKeyUp: (event) => this.cameraSystem?.handleKeyUp?.(event) ?? false,
      handlePointerDown: (event) => this.selectionSystem?.handlePointerDown?.(event) ?? false,
      handlePointerMove: (event) => (this.selectionSystem?.handlePointerMove?.(event) || this.cameraSystem?.handlePointerMove?.(event)) ?? false,
      handlePointerUp: (event) => this.selectionSystem?.handlePointerUp?.(event) ?? false,
      handleWheel: (event) => this.cameraSystem?.handleWheel?.(event) ?? false,
    };
  }

  private spawnSampleUnits(): void {
    const em = getEntityManager();
    if (!em) return;

    const spawnUnit = (x: number, z: number, color: number): void => {
      const entity = em.createEntity('RTSUnit', { position: { x, y: 0.75, z }, rotation: { x: 0, y: 0, z: 0 } });
      entity.addComponent({
        name: 'render',
        data: createRenderComponent('sphere', color, { radius: 0.9 }, { flatShading: true, castShadow: true, receiveShadow: true }),
      });
      entity.addComponent({
        name: 'rts_unit',
        data: {
          unitId: entity.id,
          selected: false,
          targetPosition: { x, y: 0.75, z },
          moveSpeed: 6,
        },
      });
    };

    spawnUnit(-12, 0, 0x3f7db8);
    spawnUnit(-18, 8, 0x3f7db8);
    spawnUnit(-18, -8, 0x3f7db8);
    spawnUnit(12, 0, 0xb83f4b);
    spawnUnit(18, 8, 0xb83f4b);
    spawnUnit(18, -8, 0xb83f4b);
  }

  private broadcastMatchStart(ctx: GameModeContext): void {
    ctx.broadcastEvent('rts_match_start', {
      mode: this.name,
      bounds: this.config.mapBounds,
      gridSize: this.config.gridSize,
      localPlayerId: this.getLocalPlayerId(),
    });
  }
}
