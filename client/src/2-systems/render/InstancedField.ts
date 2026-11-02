import * as THREE from 'three';

export class InstancedField {
  private mesh: THREE.InstancedMesh;
  private active: boolean[];
  private count: number;

  constructor(geometry: THREE.BufferGeometry, material: THREE.Material, count: number) {
    this.mesh = new THREE.InstancedMesh(geometry, material, count);
    this.active = new Array(count).fill(true);
    this.count = count;
  }

  setColor(index: number, color: number): void {
    if (index < 0 || index >= this.mesh.count || !this.active[index]) return;
    this.mesh.setColorAt(index, new THREE.Color(color));
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
    }
  }

  getMesh(): THREE.InstancedMesh {
    return this.mesh;
  }

  get activeCount(): number {
    return this.active.filter(Boolean).length;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    if (Array.isArray(this.mesh.material)) {
      this.mesh.material.forEach((m) => m.dispose());
    } else {
      this.mesh.material.dispose();
    }
  }
}