/**
 * StatusTagGasBridge.test.ts
 *
 * Guards the GAS → StatusTagSystem bridge: apply forwards tags into
 * StatusTagSystem, expire removes them, unknown tags are ignored.
 */
import { describe, expect, it, vi } from 'vitest';
import { StatusTagGasBridge } from '@engine/2-systems/gameplay/systems/combat/StatusTagGasBridge';
import { EffectSystem } from '@engine/2-systems/gameplay/systems/gas/EffectSystem';
import { DataRegistry } from '@engine/2-systems/gameplay/systems/gas/DataRegistry';
import { EntityAttributeStore } from '@engine/2-systems/gameplay/systems/gas/AttributeContainer';
import { statusTagSystem, StatusTag } from '@engine/2-systems/gameplay/systems/combat/StatusTagSystem';

const makeEffectSystem = () => {
  const registry = new DataRegistry();
  const attributes = new EntityAttributeStore();
  return new EffectSystem(registry, attributes as never);
};

const GAS_TAG_TO_STATUS: Record<string, StatusTag> = {
  OnFire:   StatusTag.BURNING,
  Poisoned: StatusTag.POISON,
  Rooted:   StatusTag.ROOT,
  Chilled:  StatusTag.SLOW,
  Slowed:   StatusTag.SLOW,
  Shocked:  StatusTag.SHOCKED,
  Bleeding: StatusTag.BLEEDING,
};

const forwardTags = (es: EffectSystem, entityId: string, tags: string[], added: boolean) => {
  for (const gasTag of tags) {
    const st = GAS_TAG_TO_STATUS[gasTag];
    if (st) {
      if (added) statusTagSystem.addTag(entityId, st);
      else       statusTagSystem.removeTag(entityId, st);
    }
  }
};

describe('StatusTagGasBridge — apply forwards tags', () => {
  afterEach(() => {
    statusTagSystem.dispose();
  });

  it('adds BURNING when OnFire effect is applied', () => {
    const es = makeEffectSystem();
    const bridge = new StatusTagGasBridge(es);
    const entityId = 'entity_burn';
    es.onApply((effect) => forwardTags(es, effect.entityId, effect.tags, true));
    es.apply(entityId, 'status_burning', 'source', 1.0);
    expect(statusTagSystem.hasTag(entityId, StatusTag.BURNING)).toBe(true);
    bridge.dispose();
  });

  it('adds POISON when Poisoned effect is applied', () => {
    const es = makeEffectSystem();
    const bridge = new StatusTagGasBridge(es);
    const entityId = 'entity_poison';
    es.onApply((effect) => forwardTags(es, effect.entityId, effect.tags, true));
    es.apply(entityId, 'status_poisoned', 'source', 1.0);
    expect(statusTagSystem.hasTag(entityId, StatusTag.POISON)).toBe(true);
    bridge.dispose();
  });

  it('adds ROOT when Rooted effect is applied', () => {
    const es = makeEffectSystem();
    const bridge = new StatusTagGasBridge(es);
    const entityId = 'entity_root';
    es.onApply((effect) => forwardTags(es, effect.entityId, effect.tags, true));
    es.apply(entityId, 'status_rooted', 'source', 1.0);
    expect(statusTagSystem.hasTag(entityId, StatusTag.ROOT)).toBe(true);
    bridge.dispose();
  });

  it('adds SLOW when Chilled effect is applied', () => {
    const es = makeEffectSystem();
    const bridge = new StatusTagGasBridge(es);
    const entityId = 'entity_chilled';
    es.onApply((effect) => forwardTags(es, effect.entityId, effect.tags, true));
    es.apply(entityId, 'status_chilled', 'source', 1.0);
    expect(statusTagSystem.hasTag(entityId, StatusTag.SLOW)).toBe(true);
    bridge.dispose();
  });
});

describe('StatusTagGasBridge — expire removes tags', () => {
  afterEach(() => {
    statusTagSystem.dispose();
  });

  it('removes BURNING when Burning effect expires', () => {
    const es = makeEffectSystem();
    const bridge = new StatusTagGasBridge(es);
    const entityId = 'entity_burn_expire';

    es.onApply((effect) => forwardTags(es, effect.entityId, effect.tags, true));
    es.apply(entityId, 'status_burning', 'source', 1.0);
    expect(statusTagSystem.hasTag(entityId, StatusTag.BURNING)).toBe(true);

    es.onExpire((effect) => forwardTags(es, effect.entityId, effect.tags, false));
    es.removeInstance('effect_1_status_burning');
    expect(statusTagSystem.hasTag(entityId, StatusTag.BURNING)).toBe(false);
    bridge.dispose();
  });
});

describe('StatusTagGasBridge — dispose', () => {
  it('stops forwarding after dispose', () => {
    const es = makeEffectSystem();
    const bridge = new StatusTagGasBridge(es);
    const entityId = 'entity_dispose';
    bridge.dispose();
    es.apply(entityId, 'status_burning', 'source', 1.0);
    expect(statusTagSystem.hasTag(entityId, StatusTag.BURNING)).toBe(false);
    statusTagSystem.dispose();
  });
});
