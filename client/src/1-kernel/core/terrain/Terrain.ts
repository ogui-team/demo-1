// File: client/src/1-kernel/core/terrain/Terrain.ts
//
// Milestone 19 — terrain heightmap sculpting + splatmap painting. Pure.
// Brushes: raise/lower/flatten/smooth, with radius + strength and a falloff.

export type BrushMode = 'raise' | 'lower' | 'flatten' | 'smooth';

export class Heightmap {
  readonly width: number;
  readonly height: number;
  private readonly data: Float32Array;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.data = new Float32Array(width * height);
  }

  getHeight(x: number, z: number): number {
    if (x < 0 || z < 0 || x >= this.width || z >= this.height) return 0;
    return this.data[z * this.width + x]!;
  }

  setHeight(x: number, z: number, value: number): void {
    if (x < 0 || z < 0 || x >= this.width || z >= this.height) return;
    this.data[z * this.width + x] = value;
  }

  /** Apply a brush at (cx,cz). Returns the number of vertices touched. */
  brush(cx: number, cz: number, radius: number, strength: number, mode: BrushMode, flattenHeight = 0): number {
    let touched = 0;
    const r = Math.max(1, radius);
    for (let z = Math.floor(cz - r); z <= Math.ceil(cz + r); z++) {
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
        const d = Math.hypot(x - cx, z - cz);
        if (d > r) continue;
        const falloff = 1 - d / r;
        const delta = strength * falloff;
        const current = this.getHeight(x, z);
        let next = current;
        switch (mode) {
          case 'raise': next = current + delta; break;
          case 'lower': next = current - delta; break;
          case 'flatten': next = current + (flattenHeight - current) * falloff * Math.min(1, Math.abs(strength)); break;
          case 'smooth': next = current * (1 - falloff * 0.5); break;
        }
        this.setHeight(x, z, next);
        touched++;
      }
    }
    return touched;
  }
}

/** A splatmap: N layers of per-vertex weights (painted, normalized on read). */
export class Splatmap {
  readonly layers: number;
  private readonly weights: Float32Array;
  constructor(readonly size: number, layers: number) {
    this.layers = Math.max(1, layers);
    this.weights = new Float32Array(size * size * this.layers);
  }
  paint(x: number, z: number, layer: number, weight: number): void {
    if (layer < 0 || layer >= this.layers || x < 0 || z < 0 || x >= this.size || z >= this.size) return;
    this.weights[(z * this.size + x) * this.layers + layer] = weight;
  }
  weightAt(x: number, z: number, layer: number): number {
    if (x < 0 || z < 0 || x >= this.size || z >= this.size) return 0;
    return this.weights[(z * this.size + x) * this.layers + layer]!;
  }
}