import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildWallOpening } from '@engine/2-systems/gameplay/systems/world/wallOpeningBuild';

const WALL = { width: 4, height: 3, depth: 0.2 };

describe('buildWallOpening', () => {
  it('builds solid segments around the opening and leaves the gap empty', () => {
    const root = new THREE.Group();
    const built = buildWallOpening(root, WALL, { x: 1.5, width: 1, height: 2, sill: 0 }, { thickness: 0.15 });
    expect(built.segments.map((m) => m.name)).toEqual(['wall_left', 'wall_right', 'wall_top']);
    expect(built.frame.length).toBe(3);
    expect(root.children).toContain(built.group);

    // The opening (wall-local x -0.5..0.5, y 0..2) must be empty: the lintel
    // sits above it (centre y 2.5) and the left/right stop at x = ±0.5.
    const top = built.segments.find((m) => m.name === 'wall_top')!;
    const left = built.segments.find((m) => m.name === 'wall_left')!;
    const right = built.segments.find((m) => m.name === 'wall_right')!;
    expect(top.position.y).toBeCloseTo(2.5);
    expect(left.position.x + (left.geometry as THREE.BoxGeometry).parameters.width / 2).toBeCloseTo(-0.5);
    expect(right.position.x - (right.geometry as THREE.BoxGeometry).parameters.width / 2).toBeCloseTo(0.5);
  });

  it('adds a bottom segment for a raised opening (window)', () => {
    const root = new THREE.Group();
    const built = buildWallOpening(root, WALL, { x: 1.5, width: 1, height: 1, sill: 1 });
    expect(built.segments.map((m) => m.name)).toEqual(['wall_left', 'wall_right', 'wall_top', 'wall_bottom']);
    expect(built.frame.length).toBe(0);
  });

  it('frame is optional', () => {
    const root = new THREE.Group();
    const built = buildWallOpening(root, WALL, { x: 1.5, width: 1, height: 2, sill: 0 });
    expect(built.frame.length).toBe(0);
    expect(built.segments.length).toBe(3);
  });
});