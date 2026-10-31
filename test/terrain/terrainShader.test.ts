import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as M from '@engine/2-systems/terrain/shaders/terrainShader';

const ROOT = resolve(__dirname, '../../');
const SHADER = resolve(ROOT, 'client/src/2-systems/terrain/shaders/terrainShader.ts');

describe('terrainShader source', () => {
  it('blends cliff rock color when normal.y < 0.75', () => {
    const src = readFileSync(SHADER, 'utf8');
    expect(src).toMatch(/normal\.y\s*<\s*0\.75/);
  });
  it('declares a fog uniform', () => {
    const src = readFileSync(SHADER, 'utf8');
    expect(src).toMatch(/uFogColor/);
  });
});

describe('terrainShader module', () => {
  it('binds fog color to the atmosphere horizon', () => {
    const horizon = new THREE.Color(0xabcdef);
    const mat = (M as any).createTerrainMaterial({ fogColor: horizon });
    expect((mat.uniforms.uFogColor.value as THREE.Color).getHex()).toBe(horizon.getHex());
  });
  it('ticks uniforms per frame (mutable values)', () => {
    const horizon = new THREE.Color(0x123456);
    const mat = (M as any).createTerrainMaterial(horizon);
    const u = mat.uniforms.uFogColor.value as THREE.Color;
    u.set(0x654321);
    expect((mat.uniforms.uFogColor.value as THREE.Color).getHex()).toBe(0x654321);
  });
  it('cliff helper blends below threshold', () => {
    const c = (M as any).blendCliffRock(0.5, [0.3, 0.5, 0.2], [0.46, 0.42, 0.36]);
    expect(c[0]).toBeGreaterThan(0.3);
  });
});