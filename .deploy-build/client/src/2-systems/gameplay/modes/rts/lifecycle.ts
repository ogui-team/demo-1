export interface IDisposable {
  dispose(): void;
}

export interface IRTSGamemodeConfig {
  modeId: 'rts';
  mapBounds: {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  };
  gridSize: number;
}

export interface IRTSGamemodeContext {
  // Extend this with engine-specific services in the future.
  readonly localPlayerId: string;
}

export interface IRTSGamemodeSystem extends IDisposable {
  onLoad(context: IRTSGamemodeContext): void;
  onUpdate(dt: number, tick: number): void;
  onUnload(): void;
}
