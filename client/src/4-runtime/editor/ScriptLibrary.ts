/**
 * ScriptLibrary
 * =============
 * Named, persisted script sources for the editor.
 *
 * Same shape and the same failure posture as `MaterialVariantLibrary`: one
 * localStorage key, built-ins that are always present, corrupt storage degrades
 * to the built-ins instead of poisoning the session, and quota errors drop
 * persistence rather than the in-memory copy.
 *
 * BUILT-INS ARE TEMPLATES, NOT ASSETS
 * ───────────────────────────────────
 * A built-in is read-only. `save()` on a built-in name stores a USER script
 * under that name, which shadows it for the session but never rewrites the
 * built-in's source — so "reset to template" is always possible and a bad edit
 * can never remove the only example of a hook.
 *
 * The sources here are the engine's own documentation of the API: every verb a
 * script can call appears in at least one of them, which means the templates
 * are also the acceptance test for `ScriptAPI` (see
 * `test/client/editor/ScriptLibrary.test.ts`, which compiles every built-in).
 */

export interface ScriptTemplate {
  /** Unique name within the library. */
  name: string;
  /** JavaScript source, compiled by `compileScriptSource`. */
  source: string;
  /** One line shown under the name in the editor. */
  description: string;
  /** True for the shipped templates. A user script with the same name shadows it. */
  builtIn: boolean;
  createdAt: number;
  updatedAt: number;
}

export const SCRIPT_LIBRARY_STORAGE_KEY = 'engine.scriptLibrary.v1';

interface BuiltInScript {
  name: string;
  description: string;
  source: string;
}

/**
 * Shipped templates.
 *
 * Deliberately small and deliberately complete: between them they exercise
 * every hook and every transform verb, so a change to `ScriptAPI` that breaks a
 * verb breaks one of these compiles.
 */
export const BUILT_IN_SCRIPTS: readonly BuiltInScript[] = [
  {
    name: 'spin',
    description: 'Rotate continuously around Y.',
    source: `// spin — rotate around Y at \`degreesPerSecond\`.
const params = { degreesPerSecond: 45 };

return {
  params,
  onUpdate(api, dt) {
    api.rotate(0, (params.degreesPerSecond * Math.PI / 180) * dt, 0);
  },
};
`,
  },
  {
    name: 'bob',
    description: 'Float up and down around the authored height.',
    source: `// bob — a sine lift that returns to the authored height. Phase is seeded
// from the authored position so a field of copies does not bob in unison.
const params = { amplitude: 0.35, period: 2.4 }; // metres, seconds per cycle

let elapsed = 0;
let baseY = null;
let phase = 0;

return {
  params,
  onSpawn(api) {
    const p = api.getPosition();
    if (p) { baseY = p.y; phase = p.x * 0.7 + p.z * 1.3; }
  },
  onUpdate(api, dt) {
    if (baseY === null) return;
    elapsed += dt;
    const y = baseY + Math.sin((elapsed / params.period) * Math.PI * 2 + phase) * params.amplitude;
    const p = api.getPosition();
    if (p) api.setPosition(p.x, y, p.z);
  },
};
`,
  },
  {
    name: 'pulse',
    description: 'Breathe the object scale in and out.',
    source: `// pulse — scale a mesh between two factors.
const params = { minScale: 0.9, maxScale: 1.1, period: 1.6 }; // seconds

let elapsed = 0;

return {
  params,
  onUpdate(api, dt) {
    elapsed += dt;
    const t = (Math.sin((elapsed / params.period) * Math.PI * 2) + 1) / 2;
    const s = params.minScale + (params.maxScale - params.minScale) * t;
    api.setScale(s, s, s);
  },
};
`,
  },
  {
    name: 'orbit',
    description: 'Circle around the authored position.',
    source: `// orbit — walk a circle around where the object was placed.
const params = { radius: 2, period: 6 }; // metres, seconds per lap

let elapsed = 0;
let centre = null;

return {
  params,
  onSpawn(api) {
    centre = api.getPosition();
  },
  onUpdate(api, dt) {
    if (!centre) return;
    elapsed += dt;
    const angle = (elapsed / params.period) * Math.PI * 2;
    api.setPosition(
      centre.x + Math.cos(angle) * params.radius,
      centre.y,
      centre.z + Math.sin(angle) * params.radius,
    );
  },
};
`,
  },
  {
    name: 'moving-platform',
    description: 'Slide back and forth along one axis (a moving platform).',
    source: `// moving-platform — slide the platform back and forth along one axis.
// A ping-pong (triangle wave) so it travels base -> base+distance -> base,
// which reads as a route rather than a wobble.
const params = { axis: 'x', distance: 4, period: 4 }; // axis 'x'|'y'|'z'

let elapsed = 0;
let base = null;

return {
  params,
  onSpawn(api) {
    base = api.getPosition();
  },
  onUpdate(api, dt) {
    if (!base) return;
    elapsed += dt;
    const phase = (elapsed % params.period) / params.period;          // 0..1
    const t = phase < 0.5 ? phase * 2 : 2 - phase * 2;                // 0..1..0
    const offset = t * params.distance;
    const p = api.getPosition();
    if (!p) return;
    api.setPosition(
      base.x + (params.axis === 'x' ? offset : 0),
      base.y + (params.axis === 'y' ? offset : 0),
      base.z + (params.axis === 'z' ? offset : 0),
    );
  },
};
`,
  },
  {
    name: 'patrol-chase',
    description: 'Patrol a line, then chase an intruder when a trigger is entered.',
    source: `// patrol-chase — walk a patrol line; chase an intruder for a few seconds
// when a trigger volume is entered, then return to the route.
const params = { patrolAxis: 'x', patrolDistance: 3, patrolPeriod: 6, chaseSeconds: 4, chaseSpeed: 3 };

let elapsed = 0;
let base = null;
let chaseTimer = 0;
let target = null;

return {
  params,
  onSpawn(api) {
    base = api.getPosition();
  },
  onEvent(api, event, data) {
    if (event !== 'trigger.enter') return;
    chaseTimer = params.chaseSeconds;
    const d = data || {};
    target = (typeof d.entityId === 'string' && api.getEntityPosition(d.entityId)) || d.position || null;
  },
  onUpdate(api, dt) {
    const p = api.getPosition();
    if (!p) return;

    if (chaseTimer > 0 && target) {
      chaseTimer -= dt;
      const dx = target.x - p.x;
      const dz = target.z - p.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.001) {
        const step = Math.min(dist, params.chaseSpeed * dt);
        api.setPosition(p.x + (dx / dist) * step, p.y, p.z + (dz / dist) * step);
      }
      return;
    }

    if (!base) return;
    elapsed += dt;
    const phase = (elapsed % params.patrolPeriod) / params.patrolPeriod;
    const t = phase < 0.5 ? phase * 2 : 2 - phase * 2;
    const offset = t * params.patrolDistance;
    api.setPosition(
      base.x + (params.patrolAxis === 'x' ? offset : 0),
      base.y,
      base.z + (params.patrolAxis === 'z' ? offset : 0),
    );
  },
};
`,
  },
  {
    name: 'lifetime',
    description: 'Destroy the object after a number of seconds.',
    source: `// lifetime — despawn after \`seconds\`.
const params = { seconds: 10 };

let remaining = params.seconds;

return {
  params,
  onUpdate(api, dt) {
    remaining -= dt;
    if (remaining <= 0) api.destroySelf();
  },
};
`,
  },
  {
    name: 'trigger-kill',
    description: 'Destroy the object when a trigger volume is entered.',
    source: `// trigger-kill — a hazard: anything standing in the volume dies.
// The event name comes from the trigger volume's own configuration.
const enterEvent = 'trigger.enter';

return {
  onEvent(api, event) {
    if (event === enterEvent) api.destroySelf();
  },
};
`,
  },
  {
    name: 'trigger-spawn',
    description: 'Spawn something when a trigger volume is entered.',
    source: `// trigger-spawn — drop a prefab entity when the volume is entered.
const enterEvent = 'trigger.enter';
const spawnName = 'debug_fireball';
const offsetY = 1.2;

let fired = false;

return {
  onEvent(api, event) {
    if (event !== enterEvent || fired) return;
    fired = true;
    const p = api.getPosition();
    api.spawnObject({
      name: spawnName,
      transform: { position: { x: p ? p.x : 0, y: (p ? p.y : 0) + offsetY, z: p ? p.z : 0 } },
    });
    api.log('spawned', spawnName);
  },
};
`,
  },
  {
    name: 'trigger-message',
    description: 'Log and emit a bus event when a trigger is entered.',
    source: `// trigger-message — the smallest useful script: prove the wiring works.
const enterEvent = 'trigger.enter';

return {
  onSpawn(api) {
    api.log('armed at', api.getTime().toFixed(2));
  },
  onEvent(api, event) {
    if (event !== enterEvent) return;
    api.log('entered');
    api.emit('script.triggerEntered', { at: api.getTime() });
  },
};
`,
  },
  {
    name: 'hit-flash',
    description: 'Shrink briefly when hit, then return to full size.',
    source: `// hit-flash — squash on damage without needing a material.
const params = { squash: 0.75, recoverSeconds: 0.15 };

let timer = 0;
let original = null;

return {
  params,
  onSpawn(api) {
    original = api.getScale();
  },
  onHit(api) {
    timer = params.recoverSeconds;
    if (original) api.setScale(original.x * params.squash, original.y * params.squash, original.z * params.squash);
  },
  onUpdate(api, dt) {
    if (timer <= 0) return;
    timer -= dt;
    if (timer <= 0 && original) api.setScale(original.x, original.y, original.z);
  },
};
`,
  },
  {
    name: 'waypoint-follower',
    description: 'Walk a loop of points — a patrol route or a travelling platform.',
    source: `// waypoint-follower — walk a loop of local-space points (offsets from the
// authored position). 3D, so ramps/vertical paths work; pingPong avoids the
// long snap back from the last point to the first.
const points = [
  { x: 0, y: 0, z: 0 },
  { x: 4, y: 0, z: 0 },
  { x: 4, y: 2, z: 4 },
  { x: 0, y: 2, z: 4 },
];
const params = { speed: 2.5, pingPong: true }; // metres/sec, 0->1->2->3->2->1->0

let base = null;
let index = 0;
let dir = 1;

return {
  params,
  onSpawn(api) {
    base = api.getPosition();
  },
  onUpdate(api, dt) {
    if (!base || points.length < 2) return;
    const p = api.getPosition();
    if (!p) return;
    const target = points[index];
    const tx = base.x + target.x;
    const ty = base.y + target.y;
    const tz = base.z + target.z;
    const dx = tx - p.x;
    const dy = ty - p.y;
    const dz = tz - p.z;
    const dist = Math.hypot(dx, dy, dz);
    const step = params.speed * dt;
    if (dist <= step) {
      api.setPosition(tx, ty, tz);
      if (params.pingPong) {
        if (index + dir >= points.length || index + dir < 0) dir = -dir;
        index += dir;
      } else {
        index = (index + 1) % points.length;
      }
      return;
    }
    api.setPosition(p.x + (dx / dist) * step, p.y + (dy / dist) * step, p.z + (dz / dist) * step);
  },
};
`,
  },
  {
    name: 'sway',
    description: 'Wind-blown foliage: rock a few degrees on a slow sine.',
    source: `// sway — wind-blown foliage/grass: rock around Z on a slow sine. Phase is
// seeded from the authored position so a forest of copies does not sway in unison.
const params = { amplitude: 0.08, period: 3.2 }; // radians (~4.5 deg), seconds

let elapsed = 0;
let baseZ = 0;
let phase = 0;

return {
  params,
  onSpawn(api) {
    const r = api.getRotation();
    if (r) baseZ = r.z;
    const p = api.getPosition();
    if (p) phase = p.x * 0.7 + p.z * 1.3;
  },
  onUpdate(api, dt) {
    elapsed += dt;
    const z = baseZ + Math.sin((elapsed / params.period) * Math.PI * 2 + phase) * params.amplitude;
    const r = api.getRotation();
    if (r) api.setRotation(r.x, r.y, z);
  },
};
`,
  },
  {
    name: 'pendulum',
    description: 'A hanging sign/lantern that swings from its top edge.',
    source: `// pendulum — a hanging sign/lantern that swings around its top edge.
// Period comes from length (a real pendulum), not a hand-tuned sine.
const params = { length: 1.2, amplitude: 0.35 }; // metres, radians (~20 deg)
const gravity = 9.8;

let elapsed = 0;
let baseZ = 0;

return {
  params,
  onSpawn(api) {
    const r = api.getRotation();
    if (r) baseZ = r.z;
  },
  onUpdate(api, dt) {
    elapsed += dt;
    const omega = Math.sqrt(gravity / Math.max(0.01, params.length));
    const z = baseZ + Math.sin(elapsed * omega) * params.amplitude;
    const r = api.getRotation();
    if (r) api.setRotation(r.x, r.y, z);
  },
};
`,
  },
  {
    name: 'elevator',
    description: 'A rising platform/lift: rises while occupied, lowers when clear.',
    source: `// elevator — a rising platform/lift: rises while occupied, lowers when the
// last actor leaves. Occupant counting keeps it up until the platform is clear.
// Also listens for 'activate' / 'deactivate' so a pressure-plate can drive it.
const params = { rise: 3.5, speed: 2 }; // metres up, metres per second

let base = null;
let occupants = 0;
let signal = false;

return {
  params,
  onSpawn(api) {
    base = api.getPosition();
  },
  onEvent(api, event) {
    if (event === 'trigger.enter') occupants += 1;
    else if (event === 'trigger.exit') occupants = Math.max(0, occupants - 1);
    else if (event === 'activate') signal = true;
    else if (event === 'deactivate') signal = false;
  },
  onUpdate(api, dt) {
    if (!base) return;
    const p = api.getPosition();
    if (!p) return;
    const targetY = base.y + (occupants > 0 || signal ? params.rise : 0);
    const diff = targetY - p.y;
    const step = params.speed * dt;
    if (Math.abs(diff) <= step) {
      api.setPosition(base.x, targetY, base.z);
      return;
    }
    api.setPosition(base.x, p.y + Math.sign(diff) * step, base.z);
  },
};
`,
  },
  {
    name: 'door',
    description: 'A door/gate: opens while occupied, closes when the last actor leaves.',
    source: `// door — a door/gate: opens while occupied, closes when the last actor
// leaves. Occupant counting means a second entity leaving does not close the
// door on someone still standing in the doorway. Also listens for 'activate' /
// 'deactivate' so a pressure-plate can drive it remotely.
const params = { lift: 2.5, speed: 3 }; // metres the door rises, metres per second

let base = null;
let occupants = 0;
let signal = false;

return {
  params,
  onSpawn(api) {
    base = api.getPosition();
  },
  onEvent(api, event) {
    if (event === 'trigger.enter') occupants += 1;
    else if (event === 'trigger.exit') occupants = Math.max(0, occupants - 1);
    else if (event === 'activate') signal = true;
    else if (event === 'deactivate') signal = false;
  },
  onUpdate(api, dt) {
    if (!base) return;
    const p = api.getPosition();
    if (!p) return;
    const targetY = base.y + (occupants > 0 || signal ? params.lift : 0);
    const diff = targetY - p.y;
    const step = params.speed * dt;
    if (Math.abs(diff) <= step) {
      api.setPosition(base.x, targetY, base.z);
      return;
    }
    api.setPosition(base.x, p.y + Math.sign(diff) * step, base.z);
  },
};
`,
  },
  {
    name: 'pressure-plate',
    description: 'Pressed while occupied: emits plate.pressed / plate.released on the 0->1 / 1->0 edges.',
    source: `// pressure-plate — pressed while occupied: emits plate.pressed on the
// 0->1 transition and plate.released on 1->0, so a crowd does not spam. Set
// targetId to also send 'activate' / 'deactivate' to a remote door/elevator.
const params = { targetId: '' };

let occupants = 0;

return {
  params,
  onEvent(api, event, data) {
    const d = data || {};
    const by = typeof d.entityId === 'string' ? d.entityId : null;
    if (event === 'trigger.enter') {
      occupants += 1;
      if (occupants === 1) {
        api.emit('plate.pressed', { by: by });
        if (params.targetId) api.sendEvent(params.targetId, 'activate', { by: by });
      }
    } else if (event === 'trigger.exit') {
      occupants = Math.max(0, occupants - 1);
      if (occupants === 0) {
        api.emit('plate.released', { by: by });
        if (params.targetId) api.sendEvent(params.targetId, 'deactivate', { by: by });
      }
    }
  },
};
`,
  },
  {
    name: 'wave-spawner',
    description: 'Spawn a ring of enemies once when a trigger is entered.',
    source: `// wave-spawner — spawn a ring of enemies when a trigger is entered (or a
// remote 'activate'). 'deactivate' re-arms it so it can fire again.
const params = { spawnName: 'enemy_dummy', count: 6, radius: 4 };

let fired = false;

return {
  params,
  onEvent(api, event) {
    if (event === 'deactivate') { fired = false; return; }
    if (event !== 'trigger.enter' && event !== 'activate') return;
    if (fired) return;
    fired = true;
    const p = api.getPosition();
    if (!p) return;
    for (let i = 0; i < params.count; i++) {
      const a = (i / params.count) * Math.PI * 2;
      api.spawnObject({
        name: params.spawnName,
        transform: { position: { x: p.x + Math.cos(a) * params.radius, y: p.y, z: p.z + Math.sin(a) * params.radius } },
      });
    }
    api.log('wave spawned', params.count);
  },
};
`,
  },
  {
    name: 'coin-pickup',
    description: 'A collectible: sound + score event, then despawn.',
    source: `// coin-pickup — a collectible: on trigger enter, play a sound, emit a
// score event the game/UI can read, and despawn.
const params = { value: 10 };

return {
  params,
  onEvent(api, event) {
    if (event !== 'trigger.enter') return;
    api.playAudio('pickup');
    api.emit('score', { amount: params.value, source: 'coin' });
    api.destroySelf();
  },
};
`,
  },
  {
    name: 'hazard',
    description: 'A damage volume: anything entering takes a hit.',
    source: `// hazard — a damage volume (lava, spikes): anything entering takes a hit.
const params = { damage: 25 };

return {
  params,
  onEvent(api, event, data) {
    if (event !== 'trigger.enter') return;
    const d = data || {};
    if (typeof d.entityId !== 'string') return;
    api.sendEvent(d.entityId, 'onHit', { damage: params.damage, source: 'hazard' });
  },
};
`,
  },
  {
    name: 'checkpoint',
    description: 'Emit a checkpoint event with the pad position when reached.',
    source: `// checkpoint — emit a checkpoint event with the pad's position when reached.
const enterEvent = 'trigger.enter';

return {
  onEvent(api, event) {
    if (event !== enterEvent) return;
    const p = api.getPosition();
    api.emit('checkpoint', { position: p ? { x: p.x, y: p.y, z: p.z } : null });
    api.log('checkpoint reached');
  },
};
`,
  },
  {
    name: 'turret',
    description: 'Aim at a target entity and fire a projectile on an interval.',
    source: `// turret — aim at a target and fire on an interval. Auto-acquires the first
// entity that enters its trigger zone; set targetId to lock one manually.
const params = { targetId: '', fireInterval: 1.2, turnSpeed: 4, range: 30 };
const projectile = 'debug_fireball';

let cooldown = 0;

return {
  params,
  onEvent(api, event, data) {
    if (params.targetId) return; // manually locked — ignore zone traffic
    const d = data || {};
    if (event === 'trigger.enter') {
      if (!api.getState('target') && typeof d.entityId === 'string') api.setState('target', d.entityId);
    } else if (event === 'trigger.exit') {
      if (d.entityId === api.getState('target')) api.setState('target', null);
    }
  },
  onUpdate(api, dt) {
    const p = api.getPosition();
    if (!p) return;

    const aimId = params.targetId || api.getState('target');
    if (!aimId) {
      api.rotate(0, dt, 0);
      return;
    }

    const t = api.getEntityPosition(aimId);
    if (!t) return;

    const dx = t.x - p.x;
    const dz = t.z - p.z;
    const desired = Math.atan2(dx, dz);
    const r = api.getRotation();
    if (r) {
      // Wrap to [-PI, PI] without a loop — NaN/Inf cannot hang the frame.
      const diff = Math.atan2(Math.sin(desired - r.y), Math.cos(desired - r.y));
      const step = params.turnSpeed * dt;
      const applied = Math.abs(diff) <= step ? diff : Math.sign(diff) * step;
      api.setRotation(r.x, r.y + applied, r.z);
    }

    cooldown -= dt;
    if (cooldown <= 0 && Math.hypot(dx, dz) < params.range) {
      cooldown = params.fireInterval;
      api.spawnObject({
        name: projectile,
        transform: { position: { x: p.x, y: p.y + 0.5, z: p.z } },
      });
    }
  },
};
`,
  },
  {
    name: 'wanderer',
    description: 'Pick a random nearby point, walk to it, repeat (ambient NPC).',
    source: `// wanderer — pick a random point within a radius, walk to it, repeat.
// A simple ambient critter / idle NPC.
const params = { radius: 5, speed: 1.5 };

let base = null;
let target = null;

function pickTarget() {
  const a = Math.random() * Math.PI * 2;
  const r = Math.random() * params.radius;
  return { x: Math.cos(a) * r, z: Math.sin(a) * r };
}

return {
  params,
  onSpawn(api) {
    base = api.getPosition();
    target = pickTarget();
  },
  onUpdate(api, dt) {
    if (!base) return;
    const p = api.getPosition();
    if (!p) return;
    if (!target) target = pickTarget();

    const tx = base.x + target.x;
    const tz = base.z + target.z;
    const dx = tx - p.x;
    const dz = tz - p.z;
    const dist = Math.hypot(dx, dz);
    const step = params.speed * dt;
    if (dist <= step) {
      api.setPosition(tx, base.y, tz);
      target = pickTarget();
      return;
    }
    api.setPosition(p.x + (dx / dist) * step, base.y, p.z + (dz / dist) * step);
  },
};
`,
  },
];

function now(): number {
  return Date.now();
}

function loadUserScripts(): Map<string, ScriptTemplate> {
  const map = new Map<string, ScriptTemplate>();
  let raw: string | null = null;
  try {
    raw = typeof localStorage !== 'undefined' ? localStorage.getItem(SCRIPT_LIBRARY_STORAGE_KEY) : null;
  } catch {
    // localStorage may be blocked or quota-exceeded; degrade to in-memory only.
    raw = null;
  }
  if (!raw) return map;
  try {
    const parsed = JSON.parse(raw) as ScriptTemplate[];
    if (!Array.isArray(parsed)) return map;
    for (const entry of parsed) {
      if (!entry || typeof entry.name !== 'string' || typeof entry.source !== 'string') continue;
      map.set(entry.name, {
        name: entry.name,
        source: entry.source,
        description: typeof entry.description === 'string' ? entry.description : '',
        builtIn: false,
        createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : now(),
        updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : now(),
      });
    }
  } catch {
    // Corrupt storage — start fresh rather than poisoning the session.
  }
  return map;
}

function saveUserScripts(map: Map<string, ScriptTemplate>): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SCRIPT_LIBRARY_STORAGE_KEY, JSON.stringify(Array.from(map.values())));
    }
  } catch {
    // Quota exceeded — silently drop persistence, keep in-memory.
  }
}

/**
 * Named script sources, built-ins first.
 *
 * A user script shadows a built-in of the same name for `get`/`list`/`has`,
 * but `resetToBuiltIn` restores the shipped source and `isBuiltIn` still
 * answers true for the name. That is the property that makes a template safe to
 * edit: the original is never the thing being overwritten.
 */
export class ScriptLibrary {
  private readonly userScripts: Map<string, ScriptTemplate>;
  private readonly builtIns: Map<string, ScriptTemplate>;

  constructor() {
    this.userScripts = loadUserScripts();
    this.builtIns = new Map();
    const stamp = now();
    for (const builtIn of BUILT_IN_SCRIPTS) {
      this.builtIns.set(builtIn.name, {
        name: builtIn.name,
        source: builtIn.source,
        description: builtIn.description,
        builtIn: true,
        createdAt: stamp,
        updatedAt: stamp,
      });
    }
  }

  /**
   * Every script, built-ins first then user scripts, each group alphabetical.
   * A user script shadowing a built-in appears once, with its user source.
   */
  list(): ScriptTemplate[] {
    const names = new Set<string>([...this.builtIns.keys(), ...this.userScripts.keys()]);
    const rows: ScriptTemplate[] = [];
    for (const name of names) {
      const user = this.userScripts.get(name);
      const builtIn = this.builtIns.get(name);
      const resolved = user ?? builtIn;
      if (!resolved) continue;
      rows.push({
        ...resolved,
        builtIn: builtIn !== undefined,
      });
    }
    return rows.sort((a, b) => {
      if (a.builtIn !== b.builtIn) return a.builtIn ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }

  get(name: string): ScriptTemplate | undefined {
    const user = this.userScripts.get(name);
    if (user) return { ...user, builtIn: this.builtIns.has(name) };
    const builtIn = this.builtIns.get(name);
    return builtIn ? { ...builtIn } : undefined;
  }

  has(name: string): boolean {
    return this.userScripts.has(name) || this.builtIns.has(name);
  }

  /** True when the NAME is a shipped template (even if the user shadowed it). */
  isBuiltIn(name: string): boolean {
    return this.builtIns.has(name);
  }

  /**
   * Create or update a user script.
   * Throws on an empty name — an unnamed script cannot be attached by name and
   * would silently accumulate as an unreachable row in the list.
   */
  save(name: string, source: string, description = ''): ScriptTemplate {
    const trimmed = name.trim();
    if (trimmed.length === 0) throw new Error('Script name cannot be empty.');
    const existing = this.userScripts.get(trimmed);
    const stamp = now();
    const entry: ScriptTemplate = {
      name: trimmed,
      source,
      description: description.trim() || existing?.description || '',
      builtIn: false,
      createdAt: existing?.createdAt ?? stamp,
      updatedAt: stamp,
    };
    this.userScripts.set(trimmed, entry);
    saveUserScripts(this.userScripts);
    return { ...entry, builtIn: this.builtIns.has(trimmed) };
  }

  /**
   * Remove a USER script. Returns false when the name is not a user script,
   * which is the observable answer for "you cannot delete a built-in".
   */
  delete(name: string): boolean {
    const existed = this.userScripts.delete(name);
    if (existed) saveUserScripts(this.userScripts);
    return existed;
  }

  /** Discard the user copy of a built-in name, restoring the shipped source. */
  resetToBuiltIn(name: string): boolean {
    if (!this.builtIns.has(name)) return false;
    const existed = this.userScripts.delete(name);
    if (existed) saveUserScripts(this.userScripts);
    return true;
  }

  /** Test hook: forget every user script without touching built-ins. */
  clearUserScripts(): void {
    this.userScripts.clear();
    saveUserScripts(this.userScripts);
  }
}
