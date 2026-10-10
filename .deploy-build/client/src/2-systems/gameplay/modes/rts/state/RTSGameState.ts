export interface RTSGameState {
  selectedEntityIds: string[];
  cameraPosition: { x: number; y: number; z: number };
  fogGridWidth: number;
  fogGridHeight: number;
  fogCells: Uint8Array;
  constructionPreview?: {
    gridX: number;
    gridZ: number;
    valid: boolean;
  };
  lastHudCommand?: string;
}
