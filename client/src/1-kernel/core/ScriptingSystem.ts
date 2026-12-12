/**
 * ScriptingSystem
 * ===============
 * Event-driven, sandboxed scripting layer for EngineObjects.
 *
 * Each Script is a plain object with optional lifecycle hooks:
 *   onSpawn, onUpdate, onHit, onDestroy
 *
 * Scripts are given a restricted ScriptAPI — they cannot reach the global
 * engine, only the verbs exposed by the ScriptingSystem at registration time.
 *
 * Usage
 * ─────
 * // 1. Create and register the system
 * const scripting = new ScriptingSystem();
 *
 * // 2. Provide the sandbox API (called once after engine init)
 * scripting.setAPI({
 *   spawnObject: (def) => objectCreator.spawn(def),
 *   getTransform: (id)  => objectCreator.get(id)?.transform,
 *   sendEvent:    (e,d) => scripting.dispatch(id, e, d),
 *   playAudio:    (key) => audioEngine.play(key),
 * });
 *
 * // 3. Attach a script to an object
 * const scriptId = scripting.attach(objectId, {
 *   onSpawn() { this.api.spawnObject({ name: 'Bullet', ... }); },
 *   onUpdate(dt) { ... },
 * });
 *
 * // 4. Drive the system from the engine update loop
 * engine.onEngineUpdate((dt) => scripting.update(dt));
 *
 * // 5. Forward game events into scripts
 * scripting.dispatch(targetObjectId, 'onHit', { damage: 10, sourceId: '...' });
 */

// ─── Sandbox API ──────────────────────────────────────────────────────────────

export interface SpawnDef {
  name: string;
  transform?: Partial<{ position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number }; scale: { x: number; y: number; z: number } }>;
  components?: unknown[];
}

/**
 * The HOST side of the sandbox.
 *
 * Deliberately not `ScriptAPI`: scripts address "the object I am attached to"
 * with no arguments, while the host has to be told which object — it is the
 * only side that knows whether an id names an entity, a prefab instance or
 * something the editor invented. Two shapes for two callers, so neither has to
 * pretend to be the other.
 *
 * Every verb except the original four is optional, so a host that cannot move
 * objects still works; the script-side verb then resolves to `undefined` and a
 * transform write is a no-op rather than a crash.
 */
export interface ScriptHostAPI {
  spawnObject(def: SpawnDef): string;
  getTransform(objectId: string): { position: ScriptVec3 } | undefined;
  sendEvent(targetObjectId: string, event: ScriptEventType | string, data?: unknown): void;
  playAudio?: ((key: string, volume?: number) => void) | undefined;

  getPosition?(objectId: string): ScriptVec3 | undefined;
  setPosition?(objectId: string, x: number, y: number, z: number): void;
  translate?(objectId: string, x: number, y: number, z: number): void;
  getRotation?(objectId: string): ScriptVec3 | undefined;
  setRotation?(objectId: string, x: number, y: number, z: number): void;
  rotate?(objectId: string, x: number, y: number, z: number): void;
  getScale?(objectId: string): ScriptVec3 | undefined;
  setScale?(objectId: string, x: number, y: number, z: number): void;
}

/** A plain xyz triple. Kept structural so the kernel does not import three.js. */
export interface ScriptVec3 {
  x: number;
  y: number;
  z: number;
}

/** The restricted API provided to every running script. */
export interface ScriptAPI {
  /** Spawn a new EngineObject. Returns the new object's id. */
  spawnObject(def: SpawnDef): string;
  /** Read the transform of any object by id (read-only copy). */
  getTransform(objectId: string): { position: ScriptVec3 } | undefined;
  /** Dispatch an event to another object's script (or any topic listener). */
  sendEvent(targetObjectId: string, event: ScriptEventType | string, data?: unknown): void;
  /** Set a numeric / boolean state value scoped to the owning object. */
  setState(key: string, value: unknown): void;
  /** Read back a state value set via setState. */
  getState(key: string): unknown;
  /** Destroy the owning object. */
  destroySelf(): void;
  /** Play an audio cue by key (no-op if audio engine not available). */
  playAudio?: ((key: string, volume?: number) => void) | undefined;

  // ── The owning object's transform ─────────────────────────────────────
  //
  // These exist because the first version of this API could READ a transform
  // and not WRITE one. `SpinScript` shipped anyway, writing a `spin_delta`
  // state key that no reader in the tree ever looked at — a verb that looked
  // implemented and moved nothing. A scripting API that cannot move the object
  // it is attached to is a state bag with a lifecycle.
  /** The owning entity's position, or undefined when it is gone. */
  getPosition(): ScriptVec3 | undefined;
  /** Move the owning entity to an absolute position. */
  setPosition(x: number, y: number, z: number): void;
  /** Add a delta to the owning entity's position. */
  translate(x: number, y: number, z: number): void;
  /** The owning entity's rotation, in radians. */
  getRotation(): ScriptVec3 | undefined;
  /** Set the owning entity's rotation, in radians. */
  setRotation(x: number, y: number, z: number): void;
  /** Add to the owning entity's rotation, in radians. */
  rotate(x: number, y: number, z: number): void;
  /** The owning entity's scale. */
  getScale(): ScriptVec3 | undefined;
  /** Set the owning entity's scale. */
  setScale(x: number, y: number, z: number): void;

  // ── World ─────────────────────────────────────────────────────────────
  /** Seconds since the scripting system was created. */
  getTime(): number;
  /** Write to the engine log, tagged with the script's object id. */
  log(...args: unknown[]): void;
  /** Emit a game-bus event (observable by every system, not just scripts). */
  emit(event: string, data?: unknown): void;
  /** Another entity's position, or undefined when it is gone. */
  getEntityPosition(objectId: string): ScriptVec3 | undefined;
}

// ─── Script definition ────────────────────────────────────────────────────────

export type ScriptEventType = 'onSpawn' | 'onUpdate' | 'onHit' | 'onDestroy' | 'onDeath' | string;

export interface Script {
  /** Called once when the object is spawned or the script is first attached. */
  onSpawn?(api: ScriptAPI): void;
  /** Called every frame while the object is alive. */
  onUpdate?(api: ScriptAPI, dt: number): void;
  /** Called when the object receives a hit event. */
  onHit?(api: ScriptAPI, data: unknown): void;
  /** Called when the object is about to be destroyed. */
  onDestroy?(api: ScriptAPI): void;
  /** Optional: handle any arbitrary dispatched event. */
  onEvent?(api: ScriptAPI, event: string, data: unknown): void;
  /** Script-level state bag (persists across frames). */
  state?: Record<string, unknown>;
  /**
   * Optional per-instance tunables. The script body declares a `params` object
   * of defaults and returns it; the host merges per-instance overrides into it
   * (the hooks close over the SAME object, so a live `setParam` is seen at once).
   * The editor renders a control per key — no code editing to tune a placed prop.
   */
  params?: Record<string, unknown>;
  /** Optional unique id for this script template (for serialisation). */
  scriptId?: string | undefined;
}

import { gameBus } from './EventBus';
import type { SystemCapabilities, SystemContext } from './SystemContract';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';
import { compileScriptSource } from './ScriptSource';

// ─── Runtime instance ────────────────────────────────────────────────────────

interface ScriptInstance {
  id: string;            // unique instance id
  objectId: string;
  /** Author-facing name (library name or template id). Shown in the editor. */
  name: string;
  script: Script;
  active: boolean;
  spawned: boolean;
  stateBag: Map<string, unknown>;
  /** Effective tunables (defaults merged with per-instance overrides). */
  params?: Record<string, unknown>;
}

/** What `attachSource` tells the caller. Errors are returned, never swallowed. */
export interface AttachSourceResult {
  ok: boolean;
  instanceId?: string;
  /** Compile or shape error, present when `ok` is false. */
  error?: string;
  /** 1-based line in the author's source, when the compiler could locate one. */
  line?: number | null;
  /** Non-fatal authoring problems (unknown hooks, no hooks at all). */
  warnings: string[];
}

// ─── ScriptingSystem ──────────────────────────────────────────────────────────

export class ScriptingSystem {
  private instances: Map<string, ScriptInstance[]> = new Map(); // objectId → instances
  private instanceById: Map<string, ScriptInstance> = new Map();
  private apiImpl: ScriptHostAPI | null = null;
  private pendingDestroy: Set<string> = new Set(); // objectIds to destroy after update
  private idCounter = 0;
  private systemContext: SystemContext | null = null;
  /** Seconds accumulated by `update`, readable from scripts via `api.getTime()`. */
  private elapsedSeconds = 0;
  /** Count of script throws since construction. Exposed in debug state. */
  private errorCount = 0;
  /** Most recent script throw, in the form `objectId: message`. */
  private lastError: string | null = null;

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: true,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: false,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: 'active',
      active: true,
      metrics: {
        objectScriptCount: this.instances.size,
        instanceCount: this.instanceById.size,
        pendingDestroyCount: this.pendingDestroy.size,
        hasApi: this.apiImpl !== null,
        hasSystemContext: this.systemContext !== null,
        elapsedSeconds: this.elapsedSeconds,
        errorCount: this.errorCount,
        lastError: this.lastError,
      },
    };
  }

  // ─── Setup ────────────────────────────────────────────────────────────

  /**
   * Provide the concrete implementations for the sandbox API.
   * Call this once after all engine systems are initialised.
   */
  setAPI(impl: ScriptHostAPI): void {
    // We wrap impl so each instance gets its own setState/getState/destroySelf
    this.apiImpl = impl;
  }

  // ─── Lifecycle ────────────────────────────────────────────────────────

  /**
   * Attach a script to an object and immediately call onSpawn.
   * Returns the instance id (use to detach later).
   *
   * `name` is the author-facing label (library name / template id). It is
   * optional so existing object-literal call sites keep working, and defaults
   * to the script's own `scriptId` so an instance always has something to show.
   */
  attach(objectId: string, script: Script, name?: string, overrides?: Record<string, unknown>): string {
    const id = `si_${this.idCounter++}`;
    const stateBag = new Map<string, unknown>(
      script.state ? Object.entries(script.state) : [],
    );
    const instance: ScriptInstance = {
      id,
      objectId,
      name: name ?? script.scriptId ?? 'script',
      script,
      active: true,
      spawned: false,
      stateBag,
    };

    // Tunables: the script's `params` object is the closure the hooks read, so
    // merging overrides into THAT object (not a copy) makes them live — a later
    // `setParam` is seen on the next frame without re-attaching.
    if (script.params && typeof script.params === 'object' && !Array.isArray(script.params)) {
      instance.params = script.params;
      if (overrides) Object.assign(instance.params, overrides);
    }

    if (!this.instances.has(objectId)) this.instances.set(objectId, []);
    this.instances.get(objectId)!.push(instance);
    this.instanceById.set(id, instance);

    // Fire onSpawn immediately
    if (script.onSpawn) {
      this._safeCall(instance, () => script.onSpawn!(this._buildAPI(instance)));
      instance.spawned = true;
    } else {
      instance.spawned = true;
    }

    gameBus.emit('stateMutation', {
      source: 'scriptingSystem',
      path: `scripts.objects.${objectId}`,
      changedCount: 1,
    });

    return id;
  }

  /**
   * Compile author-written source and attach it to an object.
   *
   * Every failure is RETURNED, never thrown and never silently dropped:
   *  - a syntax error comes back with its line number,
   *  - a body that does not return hooks comes back as a shape error,
   *  - unknown hook names come back as warnings while the script still attaches,
   * because the rest of it is usually what the author meant.
   *
   * This is the one path the editor uses. It exists so that "compile, then
   * attach, then report" is one call that cannot be half-done.
   */
  attachSource(objectId: string, source: string, name?: string, overrides?: Record<string, unknown>): AttachSourceResult {
    const compiled = compileScriptSource(source);
    if (!compiled.ok) {
      return { ok: false, error: compiled.error, line: compiled.line, warnings: [] };
    }

    let created: { script: Script; warnings: string[] };
    try {
      created = compiled.compiled.create();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, error: message, line: null, warnings: [] };
    }

    const instanceId = this.attach(objectId, { ...created.script, scriptId: name ?? created.script.scriptId }, name, overrides);
    return { ok: true, instanceId, warnings: created.warnings };
  }

  /** Detach a specific script instance by its instance id. Calls onDestroy. */
  detach(instanceId: string): void {
    const instance = this.instanceById.get(instanceId);
    if (!instance) return;
    this._callDestroy(instance);
    instance.active = false;
    this.instanceById.delete(instanceId);
    const list = this.instances.get(instance.objectId);
    if (list) {
      const idx = list.indexOf(instance);
      if (idx !== -1) list.splice(idx, 1);
    }
    gameBus.emit('stateMutation', {
      source: 'scriptingSystem',
      path: `scripts.objects.${instance.objectId}`,
      changedCount: 1,
    });
  }

  /** Remove and destroy all scripts attached to an object. */
  detachAll(objectId: string): void {
    const list = this.instances.get(objectId) ?? [];
    for (const inst of [...list]) this.detach(inst.id);
    this.instances.delete(objectId);
  }

  /**
   * The scripts currently attached to an object, in attach order.
   *
   * Returns a COPY: the editor renders this list and must not be able to
   * mutate the live instance map by accident.
   */
  listInstances(objectId: string): Array<{ id: string; name: string; active: boolean }> {
    return (this.instances.get(objectId) ?? []).map((inst) => ({
      id: inst.id,
      name: inst.name,
      active: inst.active,
    }));
  }

  /** Whether anything is attached to this object. */
  hasScripts(objectId: string): boolean {
    return (this.instances.get(objectId) ?? []).length > 0;
  }

  /**
   * The effective tunables of a named instance on an object, or null when that
   * script declares none / is not attached. Returns a copy — callers cannot
   * mutate the live params map by accident (use {@link setParam}).
   */
  getParams(objectId: string, name: string): Record<string, unknown> | null {
    const inst = this._findInstance(objectId, name);
    return inst?.params ? { ...inst.params } : null;
  }

  /**
   * Live-update one tunable on a named instance. The hooks read the same object,
   * so the new value applies on the next frame with no re-attach (no onSpawn
   * re-run, no state reset). Returns false when the key is not a declared param.
   */
  setParam(objectId: string, name: string, key: string, value: unknown): boolean {
    const inst = this._findInstance(objectId, name);
    if (!inst?.params || !(key in inst.params)) return false;
    inst.params[key] = value;
    return true;
  }

  private _findInstance(objectId: string, name: string): ScriptInstance | undefined {
    return (this.instances.get(objectId) ?? []).find((inst) => inst.active && inst.name === name);
  }

  /** Drop every script everywhere. Used on teardown and by editor "clear". */
  dispose(): void {
    for (const objectId of [...this.instances.keys()]) this.detachAll(objectId);
    this.pendingDestroy.clear();
    this.apiImpl = null;
    this.systemContext = null;
  }

  // ─── Update ───────────────────────────────────────────────────────────

  /**
   * Advance all active scripts by dt seconds.
   * Call from the engine's fixed-step or RAF loop.
   */
  update(dt: number): void {
    // A NaN/Infinity dt from a stalled tab would poison every accumulator a
    // script keeps. Clamp at the boundary rather than trusting every author.
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
    this.elapsedSeconds += safeDt;

    for (const [, list] of this.instances) {
      for (const inst of list) {
        if (!inst.active || !inst.script.onUpdate) continue;
        this._safeCall(inst, () => inst.script.onUpdate!(this._buildAPI(inst), safeDt));
      }
    }

    // Flush pending destroys
    for (const objectId of this.pendingDestroy) {
      this.detachAll(objectId);
      // Notify via destroy event — caller should clean up the object
      this.dispatch(objectId, 'onDestroy', {});
    }
    this.pendingDestroy.clear();
  }

  // ─── Event dispatch ───────────────────────────────────────────────────

  /**
   * Dispatch a named event to all scripts on a specific object.
   * Known hooks: 'onHit', 'onDestroy', 'onDeath'.
   * Unknown events are routed through 'onEvent'.
   */
  dispatch(objectId: string, event: ScriptEventType | string, data: unknown = {}): void {
    const list = this.instances.get(objectId);
    if (!list) return;
    gameBus.emit('stateMutation', {
      source: 'scriptingSystem',
      path: `scripts.events.${String(event)}`,
      changedCount: 1,
    });
    for (const inst of list) {
      if (!inst.active) continue;
      const api = this._buildAPI(inst);
      switch (event) {
        case 'onHit':
          if (inst.script.onHit) this._safeCall(inst, () => inst.script.onHit!(api, data));
          break;
        case 'onDestroy':
          this._callDestroy(inst);
          break;
        case 'onDeath':
          if (inst.script.onEvent) this._safeCall(inst, () => inst.script.onEvent!(api, event, data));
          break;
        default:
          if (inst.script.onEvent) this._safeCall(inst, () => inst.script.onEvent!(api, event, data));
          break;
      }
    }
  }

  // ─── Script registry ──────────────────────────────────────────────────

  private scriptTemplates: Map<string, Script> = new Map();

  /** Register a named script template for use in prefabs / JSON. */
  registerTemplate(scriptId: string, template: Script): void {
    this.scriptTemplates.set(scriptId, { ...template, scriptId });
  }

  /** Attach a script by its registered template id. */
  attachByTemplateId(objectId: string, scriptId: string, overrides?: Partial<Script>): string {
    const template = this.scriptTemplates.get(scriptId);
    if (!template) throw new Error(`[ScriptingSystem] Template not found: ${scriptId}`);
    return this.attach(objectId, { ...template, ...overrides });
  }

  listTemplates(): string[] {
    return [...this.scriptTemplates.keys()];
  }

  // ─── Private ──────────────────────────────────────────────────────────

  private _buildAPI(instance: ScriptInstance): ScriptAPI {
    const base = this.apiImpl;
    const self = instance.objectId;
    return {
      spawnObject: (def) => base?.spawnObject(def) ?? '',
      getTransform: (id) => base?.getTransform(id),
      sendEvent: (targetId, evt, data) => {
        base?.sendEvent(targetId, evt, data);
        this.dispatch(targetId, evt, data);
      },
      setState: (key, value) => { instance.stateBag.set(key, value); },
      getState: (key) => instance.stateBag.get(key),
      destroySelf: () => { this.pendingDestroy.add(instance.objectId); },
      playAudio: base?.playAudio?.bind(base),

      // The owning transform. Delegated to the host implementation because
      // only it knows whether an "object id" is an entity, a prefab instance
      // or something the editor invented — the kernel must not guess.
      getPosition: () => base?.getPosition?.(self),
      setPosition: (x, y, z) => base?.setPosition?.(self, x, y, z),
      translate: (x, y, z) => base?.translate?.(self, x, y, z),
      getRotation: () => base?.getRotation?.(self),
      setRotation: (x, y, z) => base?.setRotation?.(self, x, y, z),
      rotate: (x, y, z) => base?.rotate?.(self, x, y, z),
      getScale: () => base?.getScale?.(self),
      setScale: (x, y, z) => base?.setScale?.(self, x, y, z),

      getTime: () => this.elapsedSeconds,
      log: (...args) => getEngineLogger().debug('ScriptingSystem', `[${instance.name}@${self}]`, ...args),
      emit: (event, data) => { gameBus.emit(event as never, data as never); },
      getEntityPosition: (id) => base?.getPosition?.(id),
    };
  }

  private _callDestroy(instance: ScriptInstance): void {
    if (!instance.active) return;
    if (instance.script.onDestroy) {
      this._safeCall(instance, () => instance.script.onDestroy!(this._buildAPI(instance)));
    }
  }

  private _safeCall(instance: ScriptInstance, fn: () => void): void {
    try {
      fn();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.errorCount += 1;
      this.lastError = `${instance.name}@${instance.objectId}: ${message}`;
      getEngineLogger().error('ScriptingSystem', `Error in script on object "${instance.objectId}":`, err);
      // Deactivate broken script so it doesn't keep throwing
      instance.active = false;
    }
  }
}

// ─── Built-in script templates ────────────────────────────────────────────────

/** Register these with scripting.registerTemplate() for quick use. */

/** Destroys the object after `lifetimeSec` seconds. */
export const LifetimeScript = (lifetimeSec: number): Script => ({
  scriptId: 'lifetime',
  onSpawn(api) { api.setState('remaining', lifetimeSec); },
  onUpdate(api, dt) {
    const rem = (api.getState('remaining') as number ?? lifetimeSec) - dt;
    api.setState('remaining', rem);
    if (rem <= 0) api.destroySelf();
  },
});

/**
 * Rotates the object around Y by `speed` radians/sec.
 *
 * This used to write a `spin_delta` state key that no reader in the tree ever
 * looked at, because the API had no transform setter to call. It now calls
 * `api.rotate`, which is the verb the script always meant.
 */
export const SpinScript = (speed = 1): Script => ({
  scriptId: 'spin',
  onUpdate(api, dt) {
    api.rotate(0, speed * dt, 0);
  },
});
