import type { SpatialGridSystem } from '../../../systems/physics/SpatialGridSystem';
import type { IDisposable } from '../lifecycle';

export interface RTSConstructionValidationResult {
  valid: boolean;
  reason?: string;
}

export class RTSConstructionSystem implements IDisposable {
  private readonly grid: SpatialGridSystem;
  private hoverGridX = 0;
  private hoverGridZ = 0;
  private isPreviewValid = false;

  constructor(grid: SpatialGridSystem) {
    this.grid = grid;
  }

  updatePreview(gridX: number, gridZ: number): void {
    this.hoverGridX = gridX;
    this.hoverGridZ = gridZ;
    this.isPreviewValid = this.validatePlacement(gridX, gridZ).valid;
  }

  validatePlacement(gridX: number, gridZ: number): RTSConstructionValidationResult {
    const cellId = this.grid.getCellFromWorldPosition(gridX, gridZ);
    const cell = this.grid.getCell(cellId);
    if (!cell) {
      return { valid: false, reason: 'Invalid build cell' };
    }
    if (cell.entities.size > 0) {
      return { valid: false, reason: 'Cell occupied' };
    }
    return { valid: true };
  }

  confirmBuild(): boolean {
    return this.isPreviewValid;
  }

  dispose(): void {
    this.isPreviewValid = false;
  }
}
