/**
 * wallOpeningBuild — turns a wall + opening into geometry.
 *
 * The deterministic split lives in `wallOpening.ts`; this module is the thin,
 * reusable builder that both a runtime system and an editor tool can call: it
 * adds the solid segments (static boxes) and an optional frame around the
 * opening to a root, and returns the group. No ECS, no scene globals — so it is
 * testable in isolation and safe to call from either layer.
 */

import * as THREE from 'three';
import { computeWallSegments, type OpeningRect, type WallBounds } from './wallOpening';

export interface WallOpeningFrameOptions {
  thickness?: number;
  margin?: number;
  color?: number;
}

export interface BuiltWallOpening {
  group: THREE.Group;
  /** Solid segment meshes (the wall minus the opening). */
  segments: THREE.Mesh[];
  /** Frame meshes around the opening (posts + lintel), if a frame was requested. */
  frame: THREE.Mesh[];
}

export function buildWallOpening(
  root: THREE.Object3D,
  wall: WallBounds,
  opening: OpeningRect,
  frame?: WallOpeningFrameOptions,
): BuiltWallOpening {
  const group = new THREE.Group();
  group.name = 'wall_opening';

  const wallMat = new THREE.MeshLambertMaterial({ color: 0x8a8a8a, flatShading: true });
  const segments: THREE.Mesh[] = [];
  for (const seg of computeWallSegments(wall, opening)) {
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(seg.size.width, seg.size.height, seg.size.depth),
      wallMat,
    );
    mesh.name = seg.name;
    mesh.position.set(seg.position.x, seg.position.y, seg.position.z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    segments.push(mesh);
  }

  const frameMeshes: THREE.Mesh[] = [];
  if (frame) {
    const t = frame.thickness ?? 0.15;
    const m = frame.margin ?? 0.05;
    const frameMat = new THREE.MeshLambertMaterial({ color: frame.color ?? 0x6b6b6b, flatShading: true });
    // Opening edges in wall-local space (wall centred on X, base at y=0).
    const left = opening.x - wall.width / 2 - m;
    const right = opening.x + opening.width - wall.width / 2 + m;
    const top = opening.sill + opening.height + m;
    const depth = wall.depth + 2 * m;
    const post = (x: number) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(t, top + t, depth), frameMat);
      mesh.position.set(x, (top + t) / 2, 0);
      mesh.castShadow = true;
      return mesh;
    };
    const lintel = new THREE.Mesh(new THREE.BoxGeometry(right - left + 2 * t, t, depth), frameMat);
    lintel.position.set((left + right) / 2, top + t / 2, 0);
    lintel.castShadow = true;
    frameMeshes.push(post(left - t / 2), post(right + t / 2), lintel);
    group.add(...frameMeshes);
  }

  root.add(group);
  return { group, segments, frame: frameMeshes };
}