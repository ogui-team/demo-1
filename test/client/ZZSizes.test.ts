import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { registerBuiltinModelAssets } from '../../client/src/assets/models';
import { createInstance } from '../../client/src/2-systems/gameplay/systems/assets/AssetRegistry';

describe('P', () => {
  it('sizes', () => {
    registerBuiltinModelAssets();
    for (const k of ['model_enemy_shadow_jaguar','model_enemy_obsidian_golem','model_enemy_tiki_witchdoctor','model_enemy_sobek_executioner']) {
      const o = createInstance(k)!;
      const b = new THREE.Box3().setFromObject(o);
      const s = b.getSize(new THREE.Vector3());
      const wide: string[] = [];
      o.traverse((c) => { if ((c as any).isMesh) {
        const mb = new THREE.Box3().setFromObject(c);
        const ms = mb.getSize(new THREE.Vector3());
        if (Math.max(ms.x, ms.z) > 0.6) wide.push(`${(c as any).name || c.type}:${Math.max(ms.x,ms.z).toFixed(2)}`);
      } });
      console.log(`${k}: h=${s.y.toFixed(2)} w=${Math.max(s.x,s.z).toFixed(2)} | wide parts: ${wide.join(', ')}`);
    }
    expect(true).toBe(true);
  });
});
