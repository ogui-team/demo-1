import { describe, expect, it } from 'vitest';
import { DUMMY_ENEMY_VARIANTS, ENEMY_SILHOUETTE_SCALE, getDummyEnemyVariant } from '@engine/gameplay/systems/spawning/DummyEnemyVariants';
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

function isColor24(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 0xffffff;
}

describe('M7 mob pack colour harmony', () => {
  const ids: DummyEnemyVariantId[] = Object.keys(DUMMY_ENEMY_VARIANTS) as DummyEnemyVariantId[];

  it('has a non-empty roster', () => {
    expect(ids.length).toBeGreaterThan(0);
  });

  it('every variant has a distinct render colour', () => {
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const dist = colorDistance(DUMMY_ENEMY_VARIANTS[ids[i]].renderColor, DUMMY_ENEMY_VARIANTS[ids[j]].renderColor);
        expect(dist).toBeGreaterThan(15, `${ids[i]} and ${ids[j]} are too similar in colour`);
      }
    }
  });

  it('every render colour is a valid 24-bit value', () => {
    for (const id of ids) {
      expect(isColor24(DUMMY_ENEMY_VARIANTS[id].renderColor), id).toBe(true);
    }
  });

  it('every emissive is a valid 24-bit value', () => {
    for (const id of ids) {
      expect(isColor24(DUMMY_ENEMY_VARIANTS[id].emissive), id).toBe(true);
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

  it('every emissive intensity is in [0, 1]', () => {
    for (const id of ids) {
      const v = DUMMY_ENEMY_VARIANTS[id].emissiveIntensity;
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });

  it('every hit flash is a valid 24-bit value', () => {
    for (const id of ids) {
      expect(isColor24(DUMMY_ENEMY_VARIANTS[id].hitFlash), id).toBe(true);
    }
  });

  it('every variant has positive geometry dimensions', () => {
    for (const id of ids) {
      const g = DUMMY_ENEMY_VARIANTS[id].geometry;
      expect(g.width).toBeGreaterThan(0);
      expect(g.height).toBeGreaterThan(0);
      expect(g.depth).toBeGreaterThan(0);
    }
  });

  it('every variant has positive scale components', () => {
    for (const id of ids) {
      const s = DUMMY_ENEMY_VARIANTS[id].scale;
      expect(s.x).toBeGreaterThan(0);
      expect(s.y).toBeGreaterThan(0);
      expect(s.z).toBeGreaterThan(0);
    }
  });

  it('every variant has positive max health', () => {
    for (const id of ids) {
      expect(DUMMY_ENEMY_VARIANTS[id].maxHealth).toBeGreaterThan(0);
    }
  });

  it('every variant has a non-negative move speed', () => {
    for (const id of ids) {
      expect(DUMMY_ENEMY_VARIANTS[id].moveSpeed).toBeGreaterThanOrEqual(0);
    }
  });

  it('every variant declares an authored model with the enemy prefix', () => {
    for (const id of ids) {
      const model = DUMMY_ENEMY_VARIANTS[id].authoredModel;
      expect(model, id).toBeTruthy();
      expect(String(model)).toMatch(/^model_enemy_/);
    }
  });

  it('projectile colours, when present, are valid 24-bit values', () => {
    for (const id of ids) {
      const def = DUMMY_ENEMY_VARIANTS[id];
      if (def.projectileColor !== undefined) {
        expect(isColor24(def.projectileColor), id).toBe(true);
      }
      if (def.projectileEmissive !== undefined) {
        expect(isColor24(def.projectileEmissive), id).toBe(true);
      }
    }
  });

  it('getDummyEnemyVariant returns the requested variant', () => {
    for (const id of ids) {
      expect(getDummyEnemyVariant(id)).toBe(DUMMY_ENEMY_VARIANTS[id]);
    }
  });

  it('getDummyEnemyVariant falls back for an unknown id', () => {
    const fallback = DUMMY_ENEMY_VARIANTS['decay-husk'];
    const result = getDummyEnemyVariant('no-such-variant' as DummyEnemyVariantId);
    expect(result).toBe(fallback);
  });
});

describe('M7 Titan boss audit (jungle-titan)', () => {
  const titan = DUMMY_ENEMY_VARIANTS['jungle-titan'];
  const husk = DUMMY_ENEMY_VARIANTS['decay-husk'];

  it('titan is taller and heavier than a grunt', () => {
    expect(titan.geometry.height).toBeGreaterThan(husk.geometry.height);
    expect(titan.maxHealth).toBeGreaterThan(husk.maxHealth);
    expect(titan.meleeDamage).toBeGreaterThan(husk.meleeDamage!);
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

  it('titan scale exceeds a grunt scale on x and z', () => {
    expect(titan.scale.x).toBeGreaterThan(husk.scale.x);
    expect(titan.scale.z).toBeGreaterThan(husk.scale.z);
  });

  it('titan has an authored model', () => {
    expect(titan.authoredModel).toBeTruthy();
    expect(titan.authoredModel).toMatch(/^model_enemy_/);
  });

  it('ENEMY_SILHOUETTE_SCALE is the documented 1.7', () => {
    expect(ENEMY_SILHOUETTE_SCALE).toBe(1.7);
  });

  it('titan melee damage exceeds a grunt', () => {
    expect(titan.meleeDamage).toBeGreaterThan(husk.meleeDamage!);
  });

  it('titan max health is boss-grade', () => {
    expect(titan.maxHealth).toBeGreaterThanOrEqual(100);
  });
});
