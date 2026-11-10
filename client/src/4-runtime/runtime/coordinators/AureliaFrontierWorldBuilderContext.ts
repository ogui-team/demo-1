/**
 * Shared build context for AureliaFrontierWorldBuilder components.
 *
 * Each component module receives this context and only this context, so no
 * component can reach into module-level state it doesn't own. The main
 * orchestrator (`AureliaFrontierWorldBuilder.ts`) creates the context once and
 * passes it down.
 */

import * as THREE from 'three';
import type { Entity } from '../../../1-kernel/core/Entity';
import type { EntityManager } from '../../../1-kernel/core/EntityManager';
import type { HealthSystem } from '../../../2-systems/gameplay/systems/HealthSystem';
import type { CollisionAuthoritySystem } from '../../../3-network/network/CollisionAuthoritySystem';
import { AureliaInstancedProps } from './AureliaInstancedProps';
import type { AureliaStructureBox } from '@shared/contracts';
import type { MapGeneratorCleanupLayer } from '../MapGeneratorCleanupService';

export interface WorldBuildContext {
  root: THREE.Group;
  entityManager: EntityManager | undefined;
  healthSystem: HealthSystem | undefined;
  collisionAuthority: CollisionAuthoritySystem | undefined;
  random: () => number;
  material: (color: number, emissive?: number) => THREE.MeshLambertMaterial;
  report: (label: string, progress: number) => Promise<void>;
  instancedProps: AureliaInstancedProps;
  structureBoxes: AureliaStructureBox[];
  blockers: { x: number; y: number; z: number; width: number; height: number; depth: number }[];
  tagGeneratedBoundsEntity: (entity: Entity, layer: MapGeneratorCleanupLayer) => void;
  registerStaticLevelGeometryForCulling: (group: THREE.Group) => void;
  unitBoxGeometry: THREE.BoxGeometry;
  unitCylinderGeometry: THREE.CylinderGeometry;
  unitConeGeometry: THREE.ConeGeometry;
  unitRockGeometry: THREE.IcosahedronGeometry;
  groundAt: (x: number, z: number) => number;
  lowestGroundUnder: (
    x: number,
    z: number,
    halfWidth: number,
    halfDepth: number,
    samples?: number,
  ) => number;
  addBox: (
    name: string,
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    depth: number,
    material: THREE.Material,
    rotationY?: number,
  ) => void;
  addCollider: (
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    depth: number,
  ) => void;
  addBlocker: (
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    depth: number,
  ) => void;
  tagStaticLevelCategory: (object: THREE.Object3D, category: string) => void;
  // Materials created by the orchestrator.
  roadMaterial: THREE.MeshLambertMaterial;
  fieldAMaterial: THREE.MeshLambertMaterial;
  fieldBMaterial: THREE.MeshLambertMaterial;
  stoneMaterial: THREE.MeshLambertMaterial;
  stoneDarkMaterial: THREE.MeshLambertMaterial;
  foundationMaterial: THREE.MeshLambertMaterial;
  woodMaterial: THREE.MeshLambertMaterial;
  roofMaterial: THREE.MeshLambertMaterial;
  barkMaterial: THREE.MeshLambertMaterial;
  leafMaterial: THREE.MeshLambertMaterial;
  leafDarkMaterial: THREE.MeshLambertMaterial;
  verdantLeafMaterial: THREE.MeshLambertMaterial;
  verdantBarkMaterial: THREE.MeshLambertMaterial;
  islandRockMaterial: THREE.MeshLambertMaterial;
  terrainTex: THREE.Texture;
  waterTex: THREE.Texture;
  waterMaterial: THREE.MeshLambertMaterial;
}
