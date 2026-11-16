import * as THREE from 'three';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

export interface PooledRenderTarget {
  readonly id: string;
  readonly target: THREE.WebGLRenderTarget;
  inUse: boolean;
  lastUsedFrame: number;
}

export class Proxy2DTexturePool {
  private readonly targets = new Map<string, PooledRenderTarget>();
  private readonly available: PooledRenderTarget[] = [];
  private nextTargetId = 1;
  private readonly maxTargets: number;

  constructor(maxTargets: number = 16) {
    this.maxTargets = maxTargets;
  }

  getTarget(width: number, height: number, frameNumber: number = 0): PooledRenderTarget {
    width = Math.max(1, Math.floor(width));
    height = Math.max(1, Math.floor(height));

    const matchIndex = this.available.findIndex((entry) => entry.target.width === width && entry.target.height === height);
    if (matchIndex >= 0) {
      const pooled = this.available.splice(matchIndex, 1)[0];
      pooled.inUse = true;
      pooled.lastUsedFrame = frameNumber;
      return pooled;
    }

    if (this.targets.size >= this.maxTargets) {
      getEngineLogger().warn('Proxy2DTexturePool', 'Pool exhausted, reusing least recently used render target');
      const fallback = Array.from(this.targets.values()).reduce((oldest, next) => {
        if (!oldest || next.lastUsedFrame < oldest.lastUsedFrame) {
          return next;
        }
        return oldest;
      }, this.targets.values().next().value as PooledRenderTarget);
      fallback.lastUsedFrame = frameNumber;
      fallback.inUse = true;
      return fallback;
    }

    const target = new THREE.WebGLRenderTarget(width, height, {
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: true,
      stencilBuffer: false,
      magFilter: THREE.LinearFilter,
      minFilter: THREE.LinearFilter,
      generateMipmaps: false,
    });
    target.texture.colorSpace = THREE.SRGBColorSpace;

    const pooled: PooledRenderTarget = {
      id: `proxy2d_rt_${this.nextTargetId++}`,
      target,
      inUse: true,
      lastUsedFrame: frameNumber,
    };
    this.targets.set(pooled.id, pooled);
    return pooled;
  }

  releaseTarget(targetId: string): void {
    const pooled = this.targets.get(targetId);
    if (!pooled) {
      getEngineLogger().warn('Proxy2DTexturePool', `Attempted to release unknown target ${targetId}`);
      return;
    }

    if (!pooled.inUse) {
      return;
    }

    pooled.inUse = false;
    this.available.push(pooled);
  }

  clear(): void {
    for (const pooled of this.targets.values()) {
      pooled.target.dispose();
    }
    this.targets.clear();
    this.available.length = 0;
  }

  getAllocatedCount(): number {
    return this.targets.size;
  }

  getActiveCount(): number {
    return Array.from(this.targets.values()).filter((entry) => entry.inUse).length;
  }
}
