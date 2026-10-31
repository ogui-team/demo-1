import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { StreamedTerrain } from '@engine/2-systems/render/cinematic/StreamedTerrain';
import { createTerrainMaterial } from '@engine/2-systems/terrain/shaders/terrainShader';

describe('streamed terrain integration', () => {
  it('constructs with default material', () => {
    const scene = new THREE.Scene();
    const st = new StreamedTerrain({
      scene,
      heightAt: (x, z) => x + z,
      waterLevel: 0,
      getOrigin: () => ({ x: 0, y: 0, z: 0 }),
      getObserver: () => ({ x: 0, y: 0, z: 0 }),
    });
    expect(st).toBeTruthy();
    st.dispose();
  });

  it('createTerrainMaterial has uFogColor', () => {
    const m = createTerrainMaterial({ fogColor: new THREE.Color(0x123456) });
    expect((m.uniforms as any).uFogColor).toBeTruthy();
  });
});
