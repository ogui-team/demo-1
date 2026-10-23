import * as THREE from 'three';
import { getCamera } from '../../../../render/Camera';
const getEntityManager = () => (globalThis as any).__ENGINE_PROXY__?.getEntityManager?.() ?? null;
import type { SpatialGridSystem } from '../../../systems/physics/SpatialGridSystem';
import type { IDisposable } from '../lifecycle';
import type { RoutedInputHandler, Entity } from '@engine/1-kernel/core/public-api';

export interface RTSSelectionOptions {
  prioritizeHeroes?: boolean;
}

export class RTSSelectionSystem implements IDisposable, RoutedInputHandler {
  private readonly selectableEntities: Set<string> = new Set();
  private readonly selectedEntities: Set<string> = new Set();
  private readonly moveTargets = new Map<string, { x: number; y: number; z: number }>();
  private readonly originalColors = new Map<string, number>();
  private readonly grid: SpatialGridSystem;
  private readonly options: RTSSelectionOptions;
  private readonly dragStart = new THREE.Vector2();
  private readonly dragEnd = new THREE.Vector2();
  private readonly clickTolerance = 8;
  private dragging = false;

  constructor(grid: SpatialGridSystem, options: RTSSelectionOptions = {}) {
    this.grid = grid;
    this.options = options;
  }

  handlePointerDown(event: MouseEvent): boolean {
    if (event.defaultPrevented || event.button !== 0) return false;
    event.preventDefault();
    event.stopPropagation();
    this.beginDrag(event.clientX, event.clientY);
    return true;
  }

  handlePointerMove(event: MouseEvent): boolean {
    if (!this.dragging) return false;
    this.updateDrag(event.clientX, event.clientY);
    return true;
  }

  handlePointerUp(event: MouseEvent): boolean {
    if (!this.dragging) return false;
    event.preventDefault();
    event.stopPropagation();
    this.endDrag(event.clientX, event.clientY);
    return true;
  }

  beginDrag(startX: number, startY: number): void {
    this.dragging = true;
    this.dragStart.set(startX, startY);
    this.dragEnd.set(startX, startY);
  }

  updateDrag(currentX: number, currentY: number): void {
    if (!this.dragging) return;
    this.dragEnd.set(currentX, currentY);
  }

  private endDrag(endX: number, endY: number): void {
    if (!this.dragging) return;
    this.dragging = false;
    const bounds = this.createScreenBounds();
    const isClick = this.isClickSelection(bounds);
    if (isClick) {
      this.handleClickSelection(endX, endY);
    } else {
      this.handleBoxSelection(bounds);
    }
  }

  private isClickSelection(bounds: { minX: number; maxX: number; minY: number; maxY: number }): boolean {
    return (
      Math.abs(bounds.maxX - bounds.minX) <= this.clickTolerance &&
      Math.abs(bounds.maxY - bounds.minY) <= this.clickTolerance
    );
  }

  private handleClickSelection(clientX: number, clientY: number): void {
    const clickedEntityId = this.queryEntityUnderCursor(clientX, clientY);
    if (clickedEntityId) {
      this.selectEntity(clickedEntityId);
      return;
    }

    if (this.selectedEntities.size > 0) {
      const groundPoint = this.getGroundPosition(clientX, clientY);
      if (groundPoint) {
        this.issueMoveCommand(groundPoint);
      }
    }
  }

  private handleBoxSelection(bounds: { minX: number; maxX: number; minY: number; maxY: number }): void {
    const candidates = this.queryEntities(bounds);
    this.selectedEntities.clear();
    for (const entityId of candidates) {
      this.selectedEntities.add(entityId);
    }
    this.applySelectionVisuals();
  }

  private selectEntity(entityId: string): void {
    this.selectedEntities.clear();
    this.selectedEntities.add(entityId);
    this.applySelectionVisuals();
  }

  private applySelectionVisuals(): void {
    const entityManager = getEntityManager();
    if (!entityManager) return;

    for (const entity of entityManager.getEntities()) {
      if (entity.type !== 'RTSUnit') continue;
      const renderComponent = entity.getComponent('render');
      if (!renderComponent) continue;
      const currentColor = (renderComponent.data as any).color as number;
      if (this.selectedEntities.has(entity.id)) {
        if (!this.originalColors.has(entity.id)) {
          this.originalColors.set(entity.id, currentColor);
        }
        (renderComponent.data as any).color = 0xffff7f;
      } else {
        if (this.originalColors.has(entity.id)) {
          (renderComponent.data as any).color = this.originalColors.get(entity.id)!;
        }
      }
    }
  }

  getSelectedIds(): string[] {
    return [...this.selectedEntities];
  }

  update(dt: number): void {
    const entityManager = getEntityManager();
    if (!entityManager) return;

    for (const [entityId, target] of this.moveTargets.entries()) {
      const entity = entityManager.getEntity(entityId);
      if (!entity) {
        this.moveTargets.delete(entityId);
        continue;
      }

      const currentPosition = entity.getPosition();
      const nextPosition = this.moveToward(currentPosition, target, 10 * dt);
      entity.setPosition(nextPosition);

      const arrived =
        Math.abs(nextPosition.x - target.x) < 0.15 &&
        Math.abs(nextPosition.z - target.z) < 0.15;
      if (arrived) {
        this.moveTargets.delete(entityId);
      }
    }
  }

  dispose(): void {
    this.selectableEntities.clear();
    this.selectedEntities.clear();
    this.moveTargets.clear();
    this.originalColors.clear();
    this.dragging = false;
  }

  private createScreenBounds(): { minX: number; maxX: number; minY: number; maxY: number } {
    return {
      minX: Math.min(this.dragStart.x, this.dragEnd.x),
      maxX: Math.max(this.dragStart.x, this.dragEnd.x),
      minY: Math.min(this.dragStart.y, this.dragEnd.y),
      maxY: Math.max(this.dragStart.y, this.dragEnd.y),
    };
  }

  private queryEntityUnderCursor(clientX: number, clientY: number): string | undefined {
    const camera = getCamera();
    if (!camera) return undefined;

    const ndc = new THREE.Vector2(
      (clientX / window.innerWidth) * 2 - 1,
      -(clientY / window.innerHeight) * 2 + 1,
    );

    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, camera);

    let closestEntity: string | undefined;
    let closestDistance = Number.POSITIVE_INFINITY;

    for (const entity of this.getSelectableEntities()) {
      const position = entity.getPosition();
      const screen = new THREE.Vector3(position.x, position.y, position.z);
      screen.project(camera); // doctrine-allow: screen is a locally constructed scratch Vector3, mutated once and immediately consumed
      const sx = ((screen.x + 1) / 2) * window.innerWidth;
      const sy = ((-screen.y + 1) / 2) * window.innerHeight;
      const delta = Math.hypot(sx - clientX, sy - clientY);
      if (delta > 50) continue;
      if (delta < closestDistance) {
        closestDistance = delta;
        closestEntity = entity.id;
      }
    }

    return closestEntity;
  }

  private queryEntities(bounds: { minX: number; maxX: number; minY: number; maxY: number }): string[] {
    const camera = getCamera();
    if (!camera) return [];
    const results: string[] = [];
    for (const entity of this.getSelectableEntities()) {
      const position = entity.getPosition();
      const screen = new THREE.Vector3(position.x, position.y, position.z);
      screen.project(camera); // doctrine-allow: screen is a locally constructed scratch Vector3, mutated once and immediately consumed
      const sx = ((screen.x + 1) / 2) * window.innerWidth;
      const sy = ((-screen.y + 1) / 2) * window.innerHeight;
      if (sx >= bounds.minX && sx <= bounds.maxX && sy >= bounds.minY && sy <= bounds.maxY) {
        results.push(entity.id);
      }
    }
    return results;
  }

  private getSelectableEntities(): Entity[] {
    const entityManager = getEntityManager();
    if (!entityManager) return [];
    return entityManager
      .getEntities()
      .filter((entity: any) => entity.type === 'RTSUnit' || entity.getComponent('render') !== undefined);
  }

  private getGroundPosition(clientX: number, clientY: number): { x: number; y: number; z: number } | null {
    const camera = getCamera();
    if (!camera) return null;

    const ndc = new THREE.Vector2(
      (clientX / window.innerWidth) * 2 - 1,
      -(clientY / window.innerHeight) * 2 + 1,
    );

    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, camera);
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const intersection = new THREE.Vector3();
    if (!raycaster.ray.intersectPlane(groundPlane, intersection)) {
      return null;
    }
    return { x: intersection.x, y: 0.75, z: intersection.z };
  }

  private issueMoveCommand(target: { x: number; y: number; z: number }): void {
    this.moveTargets.clear();
    for (const entityId of this.selectedEntities) {
      this.moveTargets.set(entityId, target);
    }
  }

  private moveToward(current: { x: number; y: number; z: number }, target: { x: number; y: number; z: number }, maxDistance: number) {
    const dx = target.x - current.x;
    const dz = target.z - current.z;
    const distance = Math.sqrt(dx * dx + dz * dz);
    if (distance <= 0.001) return { x: current.x, y: current.y, z: current.z };

    const step = Math.min(maxDistance, distance);
    return {
      x: current.x + (dx / distance) * step,
      y: current.y,
      z: current.z + (dz / distance) * step,
    };
  }
}
