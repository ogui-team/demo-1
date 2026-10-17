import { describe, expect, it } from 'vitest';
import { DUMMY_ENEMY_VARIANTS, ENEMY_SILHOUETTE_SCALE } from '@engine/gameplay/systems/spawning/DummyEnemyVariants';
import type { DummyEnemyVariantId } from '@engine/gameplay/systems/spawning/DummyEnemyVariants';

function colorDistance(a: number, b: number): number {
  const ra = (a >> 16) & 0xff;
  const ga = (a >> 8) & 0xff;
  const ba = a & 0xff;
  const rb = (b >> 16) & 0xff;
  const gb = (b >> 8) & 0xff;
  const bb = b & 0xff;
  return Math.sqrt((ra - rb) ** 2 + (ga - gb) ** 2 + (ba - bb) ** 2);
}

describe('M7 mob pack colour harmony', () => {
  const ids: DummyEnemyVariantId[] = Object.keys(DUMMY_ENEMY_VARIANTS) as DummyEnemyVariantId[];

  it('every variant has a distinct render colour', () => {
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const dist = colorDistance(DUMMY_ENEMY_VARIANTS[ids[i]].renderColor, DUMMY_ENEMY_VARIANTS[ids[j]].renderColor);
        expect(dist).toBeGreaterThan(15, `${ids[i]} and ${ids[j]} are too similar in colour`);
      }
    }
  });

  it('every variant has an emissive below its render colour in brightness', () => {
    for (const id of ids) {
      const def = DUMMY_ENEMY_VARIANTS[id];
      const rb = (def.renderColor >> 16) & 0xff;
      const gb = (def.renderColor >> 8) & 0xff;
      const bb = def.renderColor & 0xff;
      const re = (def.emissive >> 16) & 0xff;
      const ge = (def.emissive >> 8) & 0xff;
      const be = def.emissive & 0xff;
      const renderBright = rb + gb + bb;
      const emissiveBright = re + ge + be;
      expect(emissiveBright).toBeLessThan(renderBright);
    }
  });
});

describe('M7 Titan boss audit (jungle-titan)', () => {
  const titan = DUMMY_ENEMY_VARIANTS['jungle-titan'];
  const husk = DUMMY_ENEMY_VARIANTS['decay-husk'];

  it('titan is taller and heavier than a grunt', () => {
    expect(titan.geometry.height).toBeGreaterThan(husk.geometry.height);
    expect(titan.maxHealth).toBeGreaterThan(husk.maxHealth);
    expect(titan.meleeDamage).toBeGreaterThan(husk.meleeDamage);
  });

  it('titan is slower than a grunt (mass reads)', () => {
    expect(titan.moveSpeed).toBeLessThan(husk.moveSpeed);
  });

  it('titan silhouette scale is applied', () => {
    expect(ENEMY_SILHOUETTE_SCALE).toBeGreaterThan(1);
    expect(titan.scale.x).toBeGreaterThan(1);
    expect(titan.scale.y).toBeGreaterThan(1);
    expect(titan.scale.z).toBeGreaterThan(1);
  });

  it('titan has an authored model', () => {
    expect(titan.authoredModel).toBeTruthy();
    expect(titan.authoredModel).toMatch(/^model_enemy_/);
  });
});
