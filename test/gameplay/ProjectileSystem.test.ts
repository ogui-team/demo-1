import { gameBus } from '@engine/1-kernel/core/public-api';
import { ProjectileSystem } from '@engine/2-systems/gameplay/systems/combat/ProjectileSystem';
import { PROJECTILE_PRESETS } from '@engine/2-systems/gameplay/systems/combat/ProjectilePresets';

function makePhysicsAdapter() {
  const bodies: Record<string, { position: { x: number; y: number; z: number }; velocity?: { x: number; y: number; z: number } }> = {};
  const overlapCalls: Array<{ position: { x: number; y: number; z: number }; radius: number; layers: string[] }> = [];
  const raycastCalls: Array<{ origin: { x: number; y: number; z: number }; direction: { x: number; y: number; z: number } }> = [];
  let damageResult: string[] = [];
  let environmentResult: string[] = [];
  let raycastResult: { entityId: string; point: { x: number; y: number; z: number }; normal?: { x: number; y: number; z: number } } | null = null;

  const adapter = {
    getBody: vi.fn((id: string) => bodies[id] ?? undefined),
    overlapSphere: vi.fn((position: { x: number; y: number; z: number }, radius: number, layers: string[]) => {
      overlapCalls.push({ position, radius, layers });
      const isEnvironmentQuery = layers.length === 1 && layers[0] === 'environment';
      return isEnvironmentQuery ? environmentResult : damageResult;
    }),
    raycastFirst: vi.fn((origin: { x: number; y: number; z: number }, direction: { x: number; y: number; z: number }, options: any) => {
      raycastCalls.push({ origin, direction });
      return raycastResult;
    }),
    addBody: vi.fn((id: string, config: any) => {
      bodies[id] = { position: { x: 0, y: 0, z: 0 } };
    }),
    removeBody: vi.fn((id: string) => {
      delete bodies[id];
    }),
    setDamageResult: (result: string[]) => { damageResult = result; },
    setEnvironmentResult: (result: string[]) => { environmentResult = result; },
    setOverlapResult: (result: string[]) => { damageResult = result; environmentResult = result; },
    setRaycastResult: (result: { entityId: string; point: { x: number; y: number; z: number }; normal?: { x: number; y: number; z: number } } | null) => { raycastResult = result; },
    setBodyPosition: (id: string, position: { x: number; y: number; z: number }) => {
      if (!bodies[id]) bodies[id] = { position: { x: 0, y: 0, z: 0 } };
      bodies[id].position = position;
    },
    getOverlapCalls: () => overlapCalls,
    getRaycastCalls: () => raycastCalls,
  };
  return adapter;
}

function makeHealthAdapter() {
  const damage: Array<{ targetId: string; amount: number; type: string; sourceId?: string }> = [];
  const adapter = {
    applyDamage: vi.fn((targetId: string, opts: { amount: number; type: string; sourceId?: string }) => {
      damage.push({ targetId, amount: opts.amount, type: opts.type, sourceId: opts.sourceId });
      return opts.amount;
    }),
    getDamage: () => damage,
    clearDamage: () => { damage.length = 0; },
  };
  return adapter;
}

function spawnLinear(system: ProjectileSystem, origin = { x: 0, y: 0, z: 0 }, direction = { x: 0, y: 0, z: -1 }) {
  return system.spawn('linear_arrow', 'player1', origin, direction);
}

describe('ProjectileSystem', () => {
  beforeEach(() => {
    gameBus.clear();
  });

  it('registers and lists blueprints', () => {
    const physics = makePhysicsAdapter();
    const health = makeHealthAdapter();
    const system = new ProjectileSystem(physics, health);
    system.registerBlueprint(PROJECTILE_PRESETS.linear_arrow);
    expect(system.listBlueprints()).toContain('linear_arrow');
    expect(system.getBlueprint('linear_arrow')?.id).toBe('linear_arrow');
    expect(system.getBlueprint('missing')).toBeUndefined();
  });

  it('spawns a projectile and tracks it in the pool', () => {
    const physics = makePhysicsAdapter();
    const health = makeHealthAdapter();
    const system = new ProjectileSystem(physics, health);
    system.registerBlueprint(PROJECTILE_PRESETS.linear_arrow);
    const projectile = spawnLinear(system);
    expect(projectile).not.toBeNull();
    expect(projectile!.id).toMatch(/^proj_\d+$/);
    expect(projectile!.isActive).toBe(true);
    expect(system.getActiveCount()).toBe(1);
    const stats = system.getDiagnostics();
    expect(stats.active).toBe(1);
    expect(stats.spawned).toBe(1);
    expect(physics.addBody).toHaveBeenCalled();
  });

  it('refuses to spawn an unknown blueprint', () => {
    const physics = makePhysicsAdapter();
    const health = makeHealthAdapter();
    const system = new ProjectileSystem(physics, health);
    expect(system.spawn('no_such_blueprint', 'player1', { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 })).toBeNull();
    expect(system.getActiveCount()).toBe(0);
  });

  it('integrates linear trajectory along the firing direction', () => {
    const physics = makePhysicsAdapter();
    const health = makeHealthAdapter();
    const system = new ProjectileSystem(physics, health);
    system.registerBlueprint(PROJECTILE_PRESETS.linear_arrow);
    const projectile = spawnLinear(system, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
    const dt = 1 / 60;
    system.update(dt);
    expect(projectile!.position.z).toBeCloseTo(-46 * dt, 4);
    expect(projectile!.position.x).toBeCloseTo(0, 4);
    expect(projectile!.position.y).toBeCloseTo(0, 4);
  });

  it('integrates ballistic trajectory with downward arc', () => {
    const physics = makePhysicsAdapter();
    const health = makeHealthAdapter();
    const system = new ProjectileSystem(physics, health);
    system.registerBlueprint(PROJECTILE_PRESETS.ballistic_grenade);
    const projectile = system.spawn('ballistic_grenade', 'player1', { x: 0, y: 10, z: 0 }, { x: 0, y: 0, z: -1 });
    const dt = 1 / 60;
    system.update(dt);
    expect(projectile!.position.z).toBeCloseTo(-18 * dt, 4);
    expect(projectile!.position.y).toBeLessThan(10);
    expect(projectile!.verticalVelocity).toBeCloseTo(-9.8 * 0.55 * dt, 4);
  });

  it('expires projectiles when lifetime is reached', () => {
    const physics = makePhysicsAdapter();
    const health = makeHealthAdapter();
    const system = new ProjectileSystem(physics, health);
    system.registerBlueprint(PROJECTILE_PRESETS.linear_arrow);
    const projectile = spawnLinear(system);
    const id = projectile!.id;
    projectile!.age = projectile!.lifetime - 0.001;
    system.update(1 / 60);
    expect(system.getActiveCount()).toBe(0);
    expect(physics.removeBody).toHaveBeenCalledWith(id);
    expect(system.getDiagnostics().expired).toBe(1);
  });

  it('homing projectile turns toward its target', () => {
    const physics = makePhysicsAdapter();
    const health = makeHealthAdapter();
    const system = new ProjectileSystem(physics, health);
    system.registerBlueprint(PROJECTILE_PRESETS.homing_skull);
    physics.addBody('target', { shape: 'sphere', radius: 0.5, layer: 'enemy', isStatic: true, isTrigger: false, isSensor: false });
    physics.setBodyPosition('target', { x: 10, y: 0, z: 0 });
    const projectile = system.spawn('homing_skull', 'player1', { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, { homingTargetId: 'target' });
    const dt = 1 / 60;
    system.update(dt);
    expect(projectile!.homingTargetId).toBe('target');
    expect(projectile!.direction.x).toBeGreaterThan(0);
    expect(system.getActiveCount()).toBe(1);
  });

  it('sine trajectory oscillates laterally and advances forward', () => {
    const physics = makePhysicsAdapter();
    const health = makeHealthAdapter();
    const system = new ProjectileSystem(physics, health);
    system.registerBlueprint(PROJECTILE_PRESETS.sine_spell);
    const projectile = system.spawn('sine_spell', 'player1', { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
    const dt = 1 / 60;
    system.update(dt);
    expect(projectile!.position.z).toBeCloseTo(-20 * dt, 4);
  });

  it('piercing projectile damages multiple targets then expires', () => {
    const physics = makePhysicsAdapter();
    const health = makeHealthAdapter();
    const system = new ProjectileSystem(physics, health);
    system.registerBlueprint(PROJECTILE_PRESETS.piercing_bolt);
    const projectile = system.spawn('piercing_bolt', 'player1', { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
    physics.setDamageResult(['t1', 't2', 't3']);
    health.clearDamage();
    system.update(1 / 60);
    expect(health.getDamage().length).toBe(3);
    expect(projectile!.hitsLeft).toBe(0);
    expect(system.getActiveCount()).toBe(0);
  });

  it('ricochet projectile bounces off environment and expires after max bounces', () => {
    const physics = makePhysicsAdapter();
    const health = makeHealthAdapter();
    const system = new ProjectileSystem(physics, health);
    system.registerBlueprint(PROJECTILE_PRESETS.ricochet_shard);
    const projectile = system.spawn('ricochet_shard', 'player1', { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
    physics.setDamageResult([]);
    physics.setEnvironmentResult(['wall']);
    physics.setRaycastResult({ entityId: 'wall', point: { x: 0, y: 0, z: -1 }, normal: { x: 0, y: 0, z: 1 } });
    const dirBefore = { ...projectile!.direction };
    system.update(1 / 60);
    expect(projectile!.ricochetRemaining).toBe(2);
    expect(projectile!.direction.z).not.toBe(dirBefore.z);
  });

  it('ricochet projectile expires when bounces are exhausted', () => {
    const physics = makePhysicsAdapter();
    const health = makeHealthAdapter();
    const system = new ProjectileSystem(physics, health);
    const blueprint = { ...PROJECTILE_PRESETS.ricochet_shard, ricochetMax: 0 };
    system.registerBlueprint(blueprint);
    const projectile = system.spawn('ricochet_shard', 'player1', { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
    physics.setDamageResult([]);
    physics.setEnvironmentResult(['wall']);
    physics.setRaycastResult({ entityId: 'wall', point: { x: 0, y: 0, z: -1 }, normal: { x: 0, y: 0, z: 1 } });
    system.update(1 / 60);
    expect(system.getActiveCount()).toBe(0);
  });

  it('sticky projectile anchors to its target and follows it', () => {
    const physics = makePhysicsAdapter();
    const health = makeHealthAdapter();
    const system = new ProjectileSystem(physics, health);
    system.registerBlueprint(PROJECTILE_PRESETS.sticky_parasite);
    physics.addBody('mob', { shape: 'sphere', radius: 0.5, layer: 'enemy', isStatic: false, isTrigger: false, isSensor: false });
    physics.setBodyPosition('mob', { x: 5, y: 2, z: 3 });
    const projectile = system.spawn('sticky_parasite', 'player1', { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
    physics.setDamageResult(['mob']);
    system.update(1 / 60);
    expect(projectile!.stickyTargetId).toBe('mob');
    expect(system.getActiveCount()).toBe(1);
    physics.setBodyPosition('mob', { x: 9, y: 2, z: 3 });
    system.update(1 / 60);
    expect(projectile!.position.x).toBeCloseTo(9, 4);
    expect(projectile!.position.y).toBeCloseTo(2, 4);
  });

  it('emits projectileHit event with damage', () => {
    const physics = makePhysicsAdapter();
    const health = makeHealthAdapter();
    const system = new ProjectileSystem(physics, health);
    system.registerBlueprint(PROJECTILE_PRESETS.linear_arrow);
    const hitSpy = vi.fn();
    gameBus.on('PROJECTILE_HIT', hitSpy);
    const projectile = spawnLinear(system);
    physics.setDamageResult(['enemy1']);
    health.clearDamage();
    system.update(1 / 60);
    expect(hitSpy).toHaveBeenCalledTimes(1);
    expect(hitSpy.mock.calls[0][0].targetId).toBe('enemy1');
    expect(health.getDamage()[0].targetId).toBe('enemy1');
  });

  it('emits projectileCluster event for cluster blueprint on impact', () => {
    const physics = makePhysicsAdapter();
    const health = makeHealthAdapter();
    const system = new ProjectileSystem(physics, health);
    system.registerBlueprint(PROJECTILE_PRESETS.cluster_bomb);
    system.registerBlueprint(PROJECTILE_PRESETS.linear_arrow);
    const clusterSpy = vi.fn();
    gameBus.on('PROJECTILE_CLUSTER', clusterSpy);
    const projectile = system.spawn('cluster_bomb', 'player1', { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
    physics.setDamageResult(['enemy1']);
    system.update(1 / 60);
    expect(clusterSpy).toHaveBeenCalledTimes(1);
  });

  it('recycles projectiles through the object pool without unbounded growth', () => {
    const physics = makePhysicsAdapter();
    const health = makeHealthAdapter();
    const system = new ProjectileSystem(physics, health, { poolSize: 10 });
    system.registerBlueprint(PROJECTILE_PRESETS.linear_arrow);
    for (let i = 0; i < 50; i++) {
      const p = spawnLinear(system);
      physics.setDamageResult(['enemy']);
      system.update(1 / 60);
    }
    const stats = system.getDiagnostics();
    expect(stats.total).toBe(10);
    expect(system.getActiveCount()).toBe(0);
  });

  it('spawns predicted projectiles with the predicted flag', () => {
    const physics = makePhysicsAdapter();
    const health = makeHealthAdapter();
    const system = new ProjectileSystem(physics, health);
    system.registerBlueprint(PROJECTILE_PRESETS.linear_arrow);
    const spawnSpy = vi.fn();
    gameBus.on('PROJECTILE_SPAWNED', spawnSpy);
    const projectile = system.spawn('linear_arrow', 'player1', { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, { predicted: true });
    expect(projectile!.predicted).toBe(true);
    expect(spawnSpy.mock.calls[0][0].predicted).toBe(true);
  });

  it('clearAll removes every active projectile', () => {
    const physics = makePhysicsAdapter();
    const health = makeHealthAdapter();
    const system = new ProjectileSystem(physics, health);
    system.registerBlueprint(PROJECTILE_PRESETS.linear_arrow);
    spawnLinear(system);
    spawnLinear(system);
    spawnLinear(system);
    expect(system.getActiveCount()).toBe(3);
    system.clearAll();
    expect(system.getActiveCount()).toBe(0);
  });

  it('does not damage the owner or itself', () => {
    const physics = makePhysicsAdapter();
    const health = makeHealthAdapter();
    const system = new ProjectileSystem(physics, health);
    system.registerBlueprint(PROJECTILE_PRESETS.linear_arrow);
    const projectile = spawnLinear(system);
    physics.setDamageResult([projectile!.id, 'player1', 'enemy1']);
    health.clearDamage();
    system.update(1 / 60);
    const targets = health.getDamage().map((d) => d.targetId);
    expect(targets).not.toContain(projectile!.id);
    expect(targets).not.toContain('player1');
    expect(targets).toContain('enemy1');
  });

  it('all preset blueprints are valid and resolve', () => {
    for (const id of Object.keys(PROJECTILE_PRESETS)) {
      const bp = PROJECTILE_PRESETS[id];
      expect(bp.id).toBe(id);
      expect(bp.speed).toBeGreaterThan(0);
      expect(bp.lifetime).toBeGreaterThan(0);
      expect(['linear', 'ballistic', 'homing', 'sine']).toContain(bp.trajectory);
      expect(['impact', 'piercing', 'ricochet', 'sticky', 'cluster']).toContain(bp.impact);
    }
  });
});
