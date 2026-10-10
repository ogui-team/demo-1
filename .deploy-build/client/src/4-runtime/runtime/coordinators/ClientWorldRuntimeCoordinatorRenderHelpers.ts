import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import type { PlayerModelSystem } from '../../../2-systems/gameplay/game/PlayerModelSystem';

export function resolveEntityMesh(entityId: string, playerModelSystem: PlayerModelSystem): THREE.Mesh | null {
  const renderObject = Engine.getEntityRenderer()?.getMeshForEntity(entityId);
  if (!renderObject) {
    const localBinding = playerModelSystem.getLocalBindingSummary();
    if (localBinding.entityId === entityId) {
      return playerModelSystem.getLocalAvatarMesh();
    }
    return null;
  }
  if (renderObject instanceof THREE.Mesh) {
    return renderObject;
  }
  let nestedMesh: THREE.Mesh | null = null;
  renderObject.traverse((child) => {
    if (!nestedMesh && child instanceof THREE.Mesh) {
      nestedMesh = child;
    }
  });
  return nestedMesh;
}

export function getHalfExtentsFromRenderData(renderData: Record<string, unknown> | undefined): { x: number; y: number; z: number } {
  const meshType = typeof renderData?.meshType === 'string' ? renderData.meshType : 'box';
  const geometry = (renderData?.geometry ?? {}) as Record<string, unknown>;

  const readNumber = (value: unknown, fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;

  switch (meshType) {
    case 'sphere': {
      const radius = readNumber(geometry.radius, 0.5);
      return { x: radius, y: radius, z: radius };
    }
    case 'capsule': {
      const radius = readNumber(geometry.radius, 0.4);
      const height = readNumber(geometry.height, 1);
      return { x: radius, y: radius + (height * 0.5), z: radius };
    }
    case 'cylinder': {
      const radius = Math.max(readNumber(geometry.radiusTop, 0.5), readNumber(geometry.radiusBottom, 0.5));
      const height = readNumber(geometry.height, 1);
      return { x: radius, y: height * 0.5, z: radius };
    }
    case 'plane': {
      return {
        x: readNumber(geometry.width, 1) * 0.5,
        y: 0.1,
        z: readNumber(geometry.height, 1) * 0.5,
      };
    }
    default:
      return {
        x: readNumber(geometry.width, 1) * 0.5,
        y: readNumber(geometry.height, 1) * 0.5,
        z: readNumber(geometry.depth, 1) * 0.5,
      };
  }
}
