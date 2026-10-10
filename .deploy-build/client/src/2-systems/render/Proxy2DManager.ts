import * as THREE from 'three';
import { Proxy2DTexturePool, type PooledRenderTarget } from './Proxy2DTexturePool';
import type { Proxy2DComponentData } from '@engine/2-systems/render/2d/TwoDTypes';

interface Proxy2DAssociation {
  entityId: string;
  config: Proxy2DComponentData;
  proxyScene: THREE.Scene;
  proxyCamera: THREE.OrthographicCamera;
  proxyMesh: THREE.Mesh;
  renderTarget: PooledRenderTarget;
  sourceEntityId?: string;
  sourceMesh?: THREE.Object3D | null;
  sourceClone?: THREE.Object3D | null;
  hasRenderedOnce: boolean;
  lastRenderedFrame: number;
}

const defaultTexturePool = new Proxy2DTexturePool(24);

export class Proxy2DManager {
  private static readonly DEFAULT_CAMERA_DISTANCE = 3.0;

  private readonly pool: Proxy2DTexturePool;
  private readonly associations = new Map<string, Proxy2DAssociation>();
  private readonly scratchVector = new THREE.Vector3();
  private readonly scratchQuaternion = new THREE.Quaternion();
  private readonly scratchMatrix = new THREE.Matrix4();

  constructor(pool: Proxy2DTexturePool = defaultTexturePool) {
    this.pool = pool;
  }

  hasProxy(entityId: string): boolean {
    return this.associations.has(entityId);
  }

  registerProxy(
    entityId: string,
    config: Proxy2DComponentData,
    proxySource: THREE.Object3D,
    sourceMesh?: THREE.Object3D,
  ): THREE.Mesh | null {
    this.unregisterProxy(entityId);

    if (!config.enabled) {
      return null;
    }

    const width = Math.max(0.1, config.width);
    const height = Math.max(0.1, config.height);
    const pixelWidth = Math.max(8, config.resolution);
    const pixelHeight = Math.max(8, Math.round(pixelWidth * (height / width)));
    const renderTarget = this.pool.getTarget(pixelWidth, pixelHeight);

    const proxyScene = new THREE.Scene();
    const proxyCamera = new THREE.OrthographicCamera(-width / 2, width / 2, height / 2, -height / 2, 0.1, 1000);
    proxyCamera.position.set(0, 0, Proxy2DManager.DEFAULT_CAMERA_DISTANCE);
    proxyCamera.lookAt(0, 0, 0);

    const planeGeometry = new THREE.PlaneGeometry(width, height);
    const material = new THREE.MeshBasicMaterial({
      map: renderTarget.target.texture,
      transparent: true,
      depthWrite: false,
    });

    const proxyMesh = new THREE.Mesh(planeGeometry, material);
    proxyMesh.name = `proxy2d_${entityId}`;
    proxyMesh.renderOrder = 1000;
    proxyMesh.frustumCulled = false;
    proxyMesh.userData.proxy2dEntityId = entityId;

    const association: Proxy2DAssociation = {
      entityId,
      config,
      proxyScene,
      proxyCamera,
      proxyMesh,
      renderTarget,
      sourceEntityId: config.sourceEntityId,
      sourceMesh: sourceMesh ?? null,
      sourceClone: null,
      hasRenderedOnce: false,
      lastRenderedFrame: -1,
    };

    this.associations.set(entityId, association);
    this.updateProxyTransform(entityId, proxySource, config, sourceMesh);
    return proxyMesh;
  }

  updateProxyTransform(
    entityId: string,
    proxySource: THREE.Object3D,
    config?: Proxy2DComponentData,
    sourceMesh?: THREE.Object3D,
  ): void {
    const association = this.associations.get(entityId);
    if (!association) return;

    proxySource.updateMatrixWorld(true);

    if (config) {
      const needsDimensionUpdate =
        config.width !== association.config.width ||
        config.height !== association.config.height ||
        config.resolution !== association.config.resolution;

      if (needsDimensionUpdate) {
        this.pool.releaseTarget(association.renderTarget.id);
        const width = Math.max(0.1, config.width);
        const height = Math.max(0.1, config.height);
        const pixelWidth = Math.max(8, config.resolution);
        const pixelHeight = Math.max(8, Math.round(pixelWidth * (height / width)));
        association.renderTarget = this.pool.getTarget(pixelWidth, pixelHeight);
        const material = association.proxyMesh.material as THREE.MeshBasicMaterial;
        material.map = association.renderTarget.target.texture;
        material.needsUpdate = true;

        association.proxyMesh.geometry.dispose();
        association.proxyMesh.geometry = new THREE.PlaneGeometry(width, height);
      }

      association.config = config;
      association.proxyCamera.left = -config.width / 2;
      association.proxyCamera.right = config.width / 2;
      association.proxyCamera.top = config.height / 2;
      association.proxyCamera.bottom = -config.height / 2;
      association.proxyCamera.updateProjectionMatrix();
    }

    if (sourceMesh) {
      association.sourceMesh = sourceMesh;
    }

    const worldPosition = this.scratchVector.setFromMatrixPosition(proxySource.matrixWorld);
    const worldQuaternion = this.scratchQuaternion.setFromRotationMatrix(proxySource.matrixWorld);

    association.proxyMesh.position.copy(worldPosition);
    association.proxyMesh.position.add(new THREE.Vector3(0, 0, 0.01));

    if (!association.config.billboard) {
      association.proxyMesh.quaternion.copy(worldQuaternion);
    }

    if (association.sourceMesh) {
      association.sourceMesh.updateMatrixWorld(true);
      this.ensureSourceClone(association, association.sourceMesh);
      if (association.sourceClone) {
        association.sourceClone.matrix.copy(association.sourceMesh.matrixWorld);
        association.sourceClone.matrix.decompose(
          association.sourceClone.position,
          association.sourceClone.quaternion,
          association.sourceClone.scale,
        );
        association.sourceClone.updateMatrixWorld(true);

        const sourceWorldPosition = this.scratchVector.setFromMatrixPosition(association.sourceMesh.matrixWorld);
        association.proxyCamera.position.copy(sourceWorldPosition).add(
          new THREE.Vector3(0, 0, Proxy2DManager.DEFAULT_CAMERA_DISTANCE).applyQuaternion(
            this.scratchQuaternion.setFromRotationMatrix(association.sourceMesh.matrixWorld),
          ),
        );
        association.proxyCamera.lookAt(sourceWorldPosition);
        association.proxyCamera.updateMatrixWorld(true);
      }
    }
  }

  renderProxyTargets(
    renderer: THREE.WebGLRenderer,
    mainCamera: THREE.Camera,
    frameNumber: number = 0,
    resolveSourceMesh?: (sourceEntityId: string) => THREE.Object3D | undefined,
  ): void {
    const originalRenderTarget = renderer.getRenderTarget();
    const originalXrEnabled = renderer.xr.enabled;
    renderer.xr.enabled = false;

    for (const association of this.associations.values()) {
      if (!association.config.enabled) {
        continue;
      }

      const dirty = association.config.dirty ?? true;
      const interval = Math.max(1, association.config.renderInterval ?? 1);
      if (!dirty && association.hasRenderedOnce) {
        if (interval === 1) {
          continue;
        }
        if (frameNumber % interval !== 0) {
          continue;
        }
      }

      if (!association.sourceMesh && association.sourceEntityId && resolveSourceMesh) {
        association.sourceMesh = resolveSourceMesh(association.sourceEntityId) ?? null;
      }

      if (association.sourceMesh) {
        this.ensureSourceClone(association, association.sourceMesh);
      }

      if (!association.sourceClone) {
        continue;
      }

      if (dirty) {
        association.config.dirty = false;
      }

      association.renderTarget.lastUsedFrame = frameNumber;
      renderer.setRenderTarget(association.renderTarget.target);
      renderer.clear(true, true, true);
      renderer.render(association.proxyScene, association.proxyCamera);
      association.hasRenderedOnce = true;
      association.lastRenderedFrame = frameNumber;

      if (association.config.billboard) {
        const worldPosition = this.scratchVector.setFromMatrixPosition(association.proxyMesh.matrixWorld);
        association.proxyMesh.lookAt(mainCamera.position);
      }
    }

    renderer.setRenderTarget(originalRenderTarget);
    renderer.xr.enabled = originalXrEnabled;
  }

  unregisterProxy(entityId: string): void {
    const association = this.associations.get(entityId);
    if (!association) {
      return;
    }

    if (association.sourceClone && association.sourceClone.parent) {
      association.sourceClone.parent.remove(association.sourceClone);
    }
    if (association.proxyMesh.parent) {
      association.proxyMesh.parent.remove(association.proxyMesh);
    }

    if (association.sourceClone) {
      this.disposeObjectHierarchy(association.sourceClone);
    }
    this.disposeObjectHierarchy(association.proxyMesh);

    this.pool.releaseTarget(association.renderTarget.id);
    this.associations.delete(entityId);
  }

  clear(): void {
    for (const entityId of Array.from(this.associations.keys())) {
      this.unregisterProxy(entityId);
    }
    this.pool.clear();
  }

  private ensureSourceClone(association: Proxy2DAssociation, sourceMesh: THREE.Object3D): void {
    if (association.sourceClone && association.sourceClone.userData.sourceMeshId === sourceMesh.uuid) {
      return;
    }

    if (association.sourceClone) {
      this.disposeObjectHierarchy(association.sourceClone);
      if (association.sourceClone.parent) {
        association.sourceClone.parent.remove(association.sourceClone);
      }
      association.sourceClone = null;
    }

    const clone = sourceMesh.clone(true);
    clone.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.frustumCulled = false;
        child.matrixAutoUpdate = false;
      }
    });
    clone.userData.sourceMeshId = sourceMesh.uuid;

    association.proxyScene.clear();
    association.proxyScene.add(clone);
    association.sourceClone = clone;
  }

  private disposeObjectHierarchy(root: THREE.Object3D): void {
    root.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        if (child.geometry) {
          child.geometry.dispose();
        }
        const material = child.material;
        if (Array.isArray(material)) {
          material.forEach((entry) => entry.dispose());
        } else if (material) {
          material.dispose();
        }
      }
    });
  }
}

export const proxy2DManager = new Proxy2DManager();
