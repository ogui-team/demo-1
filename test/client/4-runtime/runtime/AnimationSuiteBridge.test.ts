/**
 * ANIMATION SUITE BRIDGE — engine <-> external animation suite ("aistudio").
 *
 * The bridge is pure logic over an injected `AnimationSuiteHost`, so this
 * suite fakes the host and asserts the payload shape in both directions.
 * No three.js scene graph, no ECS, no live engine boot is required.
 */

import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  exportAnimationSuiteState,
  importAnimationSuitePayload,
  registerModelClips,
  setEntityAnimationClip,
  deserializeImportPayload,
  type AnimationSuiteHost,
} from '../../../../client/src/4-runtime/runtime/AnimationSuiteBridge';
import {
  registerModelTemplate,
  listRegisteredAssets,
} from '../../../../client/src/2-systems/gameplay/systems/assets/AssetRegistry';
import type {
  PrefabSpawnCatalogEntry,
  PrefabDefinition,
} from '../../../../client/src/2-systems/gameplay/systems/spawning/PrefabSystem';
import type {
  AnimationSuiteExportPayload,
  AnimationSuiteImportPayload,
  AnimationSuiteEnemyAssignment,
  AnimationSuiteClipDefinition,
} from '@shared/contracts';
import { ANIMATION_SUITE_CONTRACT_VERSION } from '@shared/contracts';

function makeCatalogEntry(overrides: Partial<PrefabSpawnCatalogEntry> = {}): PrefabSpawnCatalogEntry {
  return {
    id: 'enemy_test_mob',
    entityType: 'Prefab_Enemy',
    label: 'Test Mob',
    category: 'Enemies',
    description: 'A test mob',
    glyph: 'â˜ ',
    accentColor: '#ff0000',
    assetUrl: '/assets/models/model_enemy_test.glb',
    tags: ['enemy', 'test'],
    aliases: [],
    ...overrides,
  };
}

function makePrefabDefinition(overrides: Partial<PrefabDefinition> = {}): PrefabDefinition {
  return {
    name: 'enemy_test_mob',
    entityType: 'Prefab_Enemy',
    assetKey: 'model_enemy_test',
    tags: ['enemy', 'test'],
    metadata: { runtimeMetadata: { hp: 100, speed: 5, aiType: 'test_mob' } } as never,
    ...overrides,
  };
}

function buildHost(): AnimationSuiteHost & {
  registrations: Array<{ name: string; definition: PrefabDefinition }>;
  applications: Array<{ entityId: string; data: unknown }>;
  finds: Record<string, string[]>;
} {
  const registrations: Array<{ name: string; definition: PrefabDefinition }> = [];
  const applications: Array<{ entityId: string; data: unknown }> = [];
  const finds: Record<string, string[]> = {
    enemy_test_mob: ['entity_living_mob_1', 'entity_living_mob_2'],
  };

  const host: AnimationSuiteHost = {
    getSpawnCatalog: () => [makeCatalogEntry()],
    getPrefabDefinition: (name) =>
      name === 'enemy_test_mob' ? makePrefabDefinition() : undefined,
    registerPrefab: (name, definition) => {
      registrations.push({ name, definition: JSON.parse(JSON.stringify(definition)) });
    },
    findEntitiesByPrefab: (prefabName) => finds[prefabName] ?? [],
      applyAnimationToEntity: (entityId, data) => {
        applications.push({ entityId, data });
        return true;
      },
      setEntityAnimationClip: (entityId, clipName) => {
        const existing = applications.find((a) => a.entityId === entityId);
        if (!existing) return false;
        applications.push({
          entityId,
          data: { ...(existing.data ?? {}), clip: clipName },
        });
        return true;
      },
    };
    return { ...host, registrations, applications, finds } as AnimationSuiteHost & {
    registrations: Array<{ name: string; definition: PrefabDefinition }>;
    applications: Array<{ entityId: string; data: unknown }>;
    finds: Record<string, string[]>;
  };
}

describe('AnimationSuiteBridge.exportAnimationSuiteState', () => {
  afterEach(() => {
    // Clean registration state between tests so each export is deterministic.
    (globalThis as any).__animationSuiteBridgeTestCleanup = true;
  });

  it('stamps the contract version, engine version and a timestamp', () => {
    const host = buildHost();
    const payload = exportAnimationSuiteState(host, '0.3.2');

    expect(payload.version).toBe(ANIMATION_SUITE_CONTRACT_VERSION);
    expect(payload.engineVersion).toBe('0.3.2');
    expect(typeof payload.generatedAt).toBe('number');
    expect(payload.generatedAt).toBeGreaterThan(0);
  });

  it('maps every catalog entry into an enemy entry with rest transform', () => {
    const host = buildHost();
    const payload = exportAnimationSuiteState(host, '0.3.2');

    expect(payload.enemies).toHaveLength(1);
    const enemy = payload.enemies[0];
    expect(enemy.id).toBe('enemy_test_mob');
    expect(enemy.label).toBe('Test Mob');
    expect(enemy.category).toBe('Enemies');
    expect(enemy.tags).toEqual(['enemy', 'test']);
    expect(enemy.accentColor).toBe('#ff0000');
    expect(enemy.assetUrl).toBe('/assets/models/model_enemy_test.glb');
    expect(enemy.modelKey).toBe('model_enemy_test');
    expect(enemy.rest).toEqual({
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    });
    expect(enemy.gameplay).toEqual({ hp: 100, speed: 5, aiType: 'test_mob' });
  });

  it('uses the authored restTransform when the prefab declares one', () => {
    const host = buildHost();
    host.getPrefabDefinition = () =>
      makePrefabDefinition({
        restTransform: {
          position: { x: 1, y: 2, z: 3 },
          rotation: { x: 0, y: 0.5, z: 0 },
          scale: { x: 1.2, y: 1.2, z: 1.2 },
        },
      });

    const enemy = exportAnimationSuiteState(host, '0.3.2').enemies[0];
    expect(enemy.rest).toEqual({
      position: { x: 1, y: 2, z: 3 },
      rotation: { x: 0, y: 0.5, z: 0 },
      scale: { x: 1.2, y: 1.2, z: 1.2 },
    });
  });

  it('reports models registered in the engine asset registry', () => {
    registerModelTemplate('model_bridge_procedural', () => new THREE.Group());
    try {
      const host = buildHost();
      const payload = exportAnimationSuiteState(host, '0.3.2');

      const model = payload.models.find((m) => m.key === 'model_bridge_procedural');
      expect(model).toBeDefined();
      expect(model!.type).toBe('model');
      expect(model!.variants).toBe(1);
      expect(model!.clipNames).toEqual([]);
    } finally {
      // No teardown API exists for the template registry in tests; the key is
      // unique to this suite so it cannot collide with other tests.
    }
  });

  it('returns an empty clip library — the suite authors the clips', () => {
    const host = buildHost();
    expect(exportAnimationSuiteState(host, '0.3.2').clipLibrary).toEqual([]);
  });
});

describe('AnimationSuiteBridge.importAnimationSuitePayload', () => {
  it('applies a valid assignment to the prefab definition and living entities', () => {
    const host = buildHost();
    const payload: AnimationSuiteImportPayload = {
      version: ANIMATION_SUITE_CONTRACT_VERSION,
      engineVersion: '0.3.2',
      assignments: {
        enemy_test_mob: { idle: 'anim_idle', walk: 'anim_walk', speed: 1.5, loop: true },
      },
    };

    const result = importAnimationSuitePayload(payload, host, '0.3.2');

    expect(result.accepted).toBe(true);
    expect(result.applied).toBe(1);
    expect(result.rejected).toEqual([]);
    expect(result.errors).toEqual([]);

    const registration = host.registrations.find((r) => r.name === 'enemy_test_mob');
    expect(registration).toBeDefined();
    expect(registration!.definition.animation).toEqual({
      idle: 'anim_idle',
      walk: 'anim_walk',
      speed: 1.5,
      loop: true,
    });

    expect(host.applications).toHaveLength(2);
    expect(host.applications[0].entityId).toBe('entity_living_mob_1');
    expect(host.applications[0].data).toMatchObject({
      clip: 'anim_idle',
      speed: 1.5,
      loop: true,
      blendTime: 0.2,
    });
  });

  it('defaults missing fields on import', () => {
    const host = buildHost();
    const payload: AnimationSuiteImportPayload = {
      version: ANIMATION_SUITE_CONTRACT_VERSION,
      engineVersion: '0.3.2',
      assignments: { enemy_test_mob: { attack: 'anim_slash' } },
    };

    const result = importAnimationSuitePayload(payload, host, '0.3.2');
    expect(result.accepted).toBe(true);
    expect(result.applied).toBe(1);

    const registration = host.registrations.find((r) => r.name === 'enemy_test_mob');
    expect(registration!.definition.animation).toEqual({ attack: 'anim_slash' });
    expect(host.applications[0].data).toMatchObject({ clip: '', speed: 1, loop: true });
  });

  it('rejects an unknown prefab id', () => {
    const host = buildHost();
    const payload: AnimationSuiteImportPayload = {
      version: ANIMATION_SUITE_CONTRACT_VERSION,
      engineVersion: '0.3.2',
      assignments: { enemy_does_not_exist: { idle: 'anim_idle' } },
    };

    const result = importAnimationSuitePayload(payload, host, '0.3.2');
    expect(result.accepted).toBe(true);
    expect(result.applied).toBe(0);
    expect(result.rejected).toEqual([
      { enemyId: 'enemy_does_not_exist', reason: 'unknown prefab id' },
    ]);
    expect(host.registrations).toEqual([]);
  });

  it('rejects an assignment with no usable clip', () => {
    const host = buildHost();
    const payload: AnimationSuiteImportPayload = {
      version: ANIMATION_SUITE_CONTRACT_VERSION,
      engineVersion: '0.3.2',
      assignments: { enemy_test_mob: { speed: 2 } },
    };

    const result = importAnimationSuitePayload(payload, host, '0.3.2');
    expect(result.accepted).toBe(true);
    expect(result.applied).toBe(0);
    expect(result.rejected[0]?.enemyId).toBe('enemy_test_mob');
    expect(host.registrations).toEqual([]);
  });

  it('rejects an invalid payload shape', () => {
    const result = importAnimationSuitePayload(
      { version: ANIMATION_SUITE_CONTRACT_VERSION } as unknown,
      buildHost(),
      '0.3.2',
    );
    expect(result.accepted).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.applied).toBe(0);
  });

  it('records a contract version mismatch but still applies on best effort', () => {
    const host = buildHost();
    const payload: AnimationSuiteImportPayload = {
      version: '9.9.9',
      engineVersion: '0.3.2',
      assignments: { enemy_test_mob: { idle: 'anim_idle' } },
    };

    const result = importAnimationSuitePayload(payload, host, '0.3.2');
    expect(result.accepted).toBe(true);
    expect(result.applied).toBe(1);
    expect(result.errors.some((e) => e.includes('version mismatch'))).toBe(true);
  });

  it('rejects a payload with no version field', () => {
    const host = buildHost();
    const payload = {
      engineVersion: '0.3.2',
      assignments: { enemy_test_mob: { idle: 'anim_idle' } },
    } as unknown as AnimationSuiteImportPayload;

    const result = importAnimationSuitePayload(payload, host, '0.3.2');
    expect(result.accepted).toBe(false);
    expect(result.applied).toBe(0);
    expect(result.errors.some((e) => e.includes('invalid shape'))).toBe(true);
  });
});

describe('AnimationSuiteBridge.deserializeImportPayload', () => {
  it('parses valid JSON', () => {
    const { payload, error } = deserializeImportPayload(
      '{"version":"1.0.0","engineVersion":"0.3.2","assignments":{"a":{"idle":"x"}}}',
    );
    expect(error).toBeNull();
    expect(payload).toEqual({
      version: '1.0.0',
      engineVersion: '0.3.2',
      assignments: { a: { idle: 'x' } },
    });
  });

  it('reports invalid JSON without throwing', () => {
    const { payload, error } = deserializeImportPayload('{not json');
    expect(payload).toBeNull();
    expect(typeof error).toBe('string');
    expect(error!.length).toBeGreaterThan(0);
  });
});

describe('AnimationSuiteBridge.registerModelClips', () => {
  const clipDef: AnimationSuiteClipDefinition = {
    name: 'anim_idle',
    duration: 1,
    loop: true,
    speed: 1,
    tracks: [
      {
        target: 'LeftArm.rotation',
        times: [0, 1],
        values: [0, 0, 0, 1, 0, 0.7071, 0, 0.7071],
        valueSize: 4,
      },
    ],
  };

  it('registers clips against a model key through a faked host', () => {
    const host = buildHost();
    const result = registerModelClips('model_enemy_stalker', [clipDef], host);

    expect(result.accepted).toBe(true);
    expect(result.registered).toBe(1);
  });

  it('rejects an empty model key', () => {
    const host = buildHost();
    const result = registerModelClips('', [clipDef], host);

    expect(result.accepted).toBe(false);
    expect(result.registered).toBe(0);
  });

  it('works without a host (registry-only call)', () => {
    const result = registerModelClips('model_enemy_stalker', [clipDef]);
    expect(result.accepted).toBe(true);
    expect(result.registered).toBe(1);
  });
});

describe('AnimationSuiteBridge.setEntityAnimationClip', () => {
  it('sets only the clip on a living entity, preserving speed and loop', () => {
    const host = buildHost();
    // Seed an existing animation component with speed/loop.
    host.applyAnimationToEntity?.('entity_living_mob_1', {
      clip: 'anim_idle',
      speed: 1.5,
      loop: true,
      blendTime: 0.2,
    });

    const ok = setEntityAnimationClip('entity_living_mob_1', 'anim_walk', host);
    expect(ok).toBe(true);

    const last = host.applications[host.applications.length - 1];
    expect(last.entityId).toBe('entity_living_mob_1');
    expect(last.data).toMatchObject({ clip: 'anim_walk', speed: 1.5, loop: true });
  });

  it('returns false when the host lacks both setters', () => {
    const host = buildHost();
    // Strip both setters to simulate a minimal host.
    host.applyAnimationToEntity = undefined as any;
    host.setEntityAnimationClip = undefined as any;

    const ok = setEntityAnimationClip('entity_living_mob_1', 'anim_walk', host);
    expect(ok).toBe(false);
  });

  it('returns false for a missing entity', () => {
    const host = buildHost();
    host.findEntitiesByPrefab = () => [];
    host.applyAnimationToEntity = () => false;

    const ok = setEntityAnimationClip('entity_does_not_exist', 'anim_walk', host);
    expect(ok).toBe(false);
  });
});
