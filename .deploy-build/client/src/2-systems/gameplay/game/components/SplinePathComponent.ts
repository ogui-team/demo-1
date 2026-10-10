export type SplineType = 'wall' | 'road' | 'river';

export interface SplineControlPoint {
  x: number;
  y: number;
  z: number;
}

export interface MaterialMetadata {
  textureId: string;
  tilingX: number;
  tilingY: number;
}

export interface SplinePathComponentData {
  type: SplineType;
  points: SplineControlPoint[];
  width: number;
  height: number;
  isClosed: boolean;
  resolution: number;
  materialMetadata: MaterialMetadata;
}

export function createSplinePathComponent(
  data: SplinePathComponentData,
): { name: 'splinePath'; data: SplinePathComponentData } {
  return {
    name: 'splinePath',
    data,
  };
}
