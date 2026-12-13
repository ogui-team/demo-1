/**
 * Phase 3: Gameplay Runtime
 * 
 * Creates all gameplay systems:
 * - Physics, Health, Weapons, Abilities
 * - Character actors, Player models
 * - Prefabs, Spawning, Object creation
 * 
 * Returns PhaseResult with all systems + dispose method
 * 
 * NOTE: Designed to be called after Phase 1 & 2, with mpClient passed separately during integration
 */

import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import type { BootstrapPhaseContext } from './phase1-core';
import { EntityRenderer } from '../../../2-systems/render/EntityRenderer';
import { resolveEntityRoot } from '../../../2-systems/render/world/EntityRootOriginOffset';
import { PlayerModelSystem } from '../../../2-systems/gameplay/game/PlayerModelSystem';
import { MenuIdentitySystem } from '../../ui/MenuIdentitySystem';
import { CharacterActorSystem } from '../../../2-systems/gameplay/game/CharacterActorSystem';
import { PhysicsSystem } from '../../../2-systems/gameplay/systems/physics/PhysicsSystem';
import { HealthSystem } from '../../../2-systems/gameplay/systems/HealthSystem';
import { WeaponSystem } from '../../../2-systems/gameplay/systems/combat/WeaponSystem';
import { PrefabSystem } from '../../../2-systems/gameplay/systems/spawning/PrefabSystem';
import { bindEnginePrefabSystem } from '../foundation/EngineRuntimeApi';
import { SpawnSystem } from '../../../2-systems/gameplay/systems/spawning/SpawnSystem';
import { ObjectCreatorSystem } from '../../../2-systems/gameplay/game/ObjectCreatorSystem';
import { AbilitySystem } from '../../../2-systems/gameplay/systems/gas/AbilitySystem';
import { StatusTagGasBridge } from '../../../2-systems/gameplay/systems/combat/StatusTagGasBridge';
import { FoliageSystem } from '../../../2-systems/gameplay/systems/2d/FoliageSystem';
import { FoliageEntityBridgeSystem } from '../../../2-systems/gameplay/systems/2d/FoliageEntityBridgeSystem';
import { BlockoutTriggerRuntimeSystem } from '../../../2-systems/gameplay/systems/world/BlockoutTriggerRuntimeSystem';
import { FrontierJobSystem } from '../../../2-systems/gameplay/systems/frontier/FrontierJobSystem';
import { FrontierVisibilitySystem } from '../../../2-systems/gameplay/systems/frontier/FrontierVisibilitySystem';
import { FrontierCombatLockSystem } from '../../../2-systems/gameplay/systems/frontier/FrontierCombatLockSystem';
import { FrontierEliteModifierSystem } from '../../../2-systems/gameplay/systems/frontier/FrontierEliteModifierSystem';
import { FrontierBossControllerSystem } from '../../../2-systems/gameplay/systems/frontier/FrontierBossControllerSystem';
import { FrontierAlchemySystem } from '../../../2-systems/gameplay/systems/frontier/FrontierAlchemySystem';
import { FrontierCrowdSystem } from '../../../2-systems/gameplay/systems/frontier/FrontierCrowdSystem';
import { FrontierPackSystem } from '../../../2-systems/gameplay/systems/frontier/FrontierPackSystem';
import { MountSystem } from '../../../2-systems/gameplay/systems/frontier/MountSystem';
import { isInsideFrontierSafeZone } from '../../../2-systems/gameplay/systems/frontier/FrontierContracts';
import { FeelCoordinator } from '../../../2-systems/gameplay/systems/feel/FeelCoordinator';
import { appEventBus } from '@engine/0-foundation/foundation/AppEventBus';
import {
  AnimationSystem,
  type FootstepSink,
} from '../../../2-systems/gameplay/systems/animation/AnimationSystem';
import { getAuthoredAnimationClips } from '../../../2-systems/gameplay/systems/assets/GltfModelCache';
import type { GameAudioManager } from '../../../2-systems/gameplay/systems/audio/GameAudioManager';
import {
  getInterpolatedSimulationTime,
  getRenderAlpha,
  onUpdate,
} from '@engine/4-runtime/runtime/foundation/GameLoop';

export interface PhaseResult {
  systems: Record<string, any>
  dispose(): void
}

/**
 * The gameplay phase's `ObjectCreatorSystem`, once that phase has run.
 *
 * Null before Phase 3 and null again after teardown, which is the honest answer:
 * anything that asks during a mode switch gets "no object creator" and must cope
 * rather than receive a dead instance whose maps still hold every object the
 * previous world created.
 */
let boundObjectCreator: ObjectCreatorSystem | null = null;

export function getBoundObjectCreator(): ObjectCreatorSystem | null {
  return boundObjectCreator;
}

/**
 * The combat-feel coordinator, once this phase has run.
 *
 * Exposed through an accessor rather than as an entry in the `systems` map for
 * the same reason `getBoundObjectCreator` exists above: the systems map is
 * handed to the generic registry, which drives every entry it finds. The
 * coordinator must be pumped by exactly one caller per frame, and being driven
 * twice — or driven with the registry's frame delta instead of the caller's —
 * is exactly the kind of invisible double-drive that makes a camera effect feel
 * wrong in a way nobody can reproduce.
 *
 * Null before Phase 3 and null again after teardown, so anything that asks
 * during a mode switch gets a null to cope with rather than a dead instance
 * still holding every trauma value and camera channel from the last world.
 */
let boundFeelCoordinator: FeelCoordinator | null = null;

export function getBoundFeelCoordinator(): FeelCoordinator | null {
  return boundFeelCoordinator;
}

export function Phase3_GameplayRuntime(
  ctx: BootstrapPhaseContext,
  mpClient?: any
): PhaseResult {  const stateManager = ctx.stateManager;
  
  // Physics and damage systems (dependencies for many others)
  const physicsSystem = new PhysicsSystem();
  const healthSystem = new HealthSystem(stateManager);
  const blockoutTriggerRuntimeSystem = new BlockoutTriggerRuntimeSystem(
    physicsSystem,
    healthSystem,
    stateManager,
  );

  // Object creation and prefab systems
  const objectCreator = new ObjectCreatorSystem(
    Engine.getEngineScene()!,
    Engine.getEntityManager()! as any,
    Engine.getEntityRenderer()! as any,
    stateManager,
  );
  // Published so the frontier loot system can spawn ground drops through the
  // object that OWNS them.
  //
  // A second `ObjectCreatorSystem` would be the tempting shortcut and it is
  // wrong: each instance keeps its own `objects` and `groups` maps, so meshes it
  // builds are added to the scene but never ticked, never rendered by whatever
  // drives the real instance, and never removed on a mode change. Ground drops
  // would be invisible and immortal — which is a far worse failure than having
  // no ground drops at all, because it looks like a rendering bug.
  //
  // Exposed from the phase rather than bound on `Engine` because this is the
  // phase that OWNS the lifetime, and the accessor follows the owner.
  boundObjectCreator = objectCreator;
  
  const prefabSystem = new PrefabSystem({
    scene: Engine.getEngineScene()!,
    entityManager: Engine.getEntityManager()!,
    stateManager,
    objectFactory: objectCreator,
    sceneGraph: Engine.getSceneGraph(),
    enableLogging: false,
  });

  // Bind the prefab system to the engine context so it can be accessed
  // via Engine.getPrefabSystem() (e.g. by the prefab export feature).
  bindEnginePrefabSystem(prefabSystem);

  // Pass the prefab system to the PrefabPlacementSystem so it can create
  // prefabs when placing them in the editor.
  const prefabPlacementSystem = Engine.getPrefabPlacementSystem();
  if (prefabPlacementSystem) {
    prefabPlacementSystem.setRuntimeServices({ prefabSystem });
  }

  // Spawn system depends on prefabs
  const spawnSystem = new SpawnSystem(Engine.getEntityManager()!, prefabSystem);

  // Weapon system depends on physics and health
  const weaponSystem = new WeaponSystem(physicsSystem, healthSystem, stateManager, {
    entityManager: Engine.getEntityManager()!,
    prefabSystem,
    multiplayer: mpClient || null,
    enableLogging: false,
  });

  // Ability system (GAS framework)
  const abilitySystem = new AbilitySystem({
    registry: Engine.getGasDataRegistry()!,
    attributes: Engine.getGasAttributeStore()!,
    effects: Engine.getGasEffectSystem()!,
    items: Engine.getGasItemSystem()!,
    physics: physicsSystem,
    health: healthSystem,
    entityManager: Engine.getEntityManager()!,
    multiplayer: mpClient || null,
    enableLogging: false,
    runtime: {
      getEntityRenderer: () => Engine.getEntityRenderer(),
    },
  });

  // ── StatusTagGasBridge (M3) ─────────────────────────────────────────────
  // Wires GAS Effect tags (OnFire, Poisoned, Rooted, ...) into StatusTagSystem
  // so combat systems can query status tags per-hit without importing DataRegistry.
  const statusTagGasBridge = new StatusTagGasBridge(Engine.getGasEffectSystem()!);

  // Character and player model systems
  const characterActorSystem = new CharacterActorSystem({
    entityManager: Engine.getEntityManager()!,
    entityRenderer: Engine.getEntityRenderer()!,
    getPlayerEntity: () => null,
    isEnabled: () => true,
    worldObjectAuthority: null,
    spatialPartition: Engine.getSpatialPartitionSystem(),
    profiles: [],
  });

  const playerModelSystem = new PlayerModelSystem(
    Engine.getEngineScene()!,
    Engine.getEntityManager()!,
    Engine.getEntityRenderer()!,
    stateManager,
    (Engine.getEntityRenderer() as any)?.scene as THREE.Group | undefined,
    // Resolve the LIVE entity root: `replaceSceneRoot` detaches the boot
    // reference on every editor↔play transition, and the mounted clone keeps
    // the name (AGENTS.md §3, 2026-10-29).
    () => resolveEntityRoot(Engine.getEngineScene()!),
  );
  playerModelSystem.setSnapshotInterpolationDelayMs(50);

  const menuIdentitySystem = new MenuIdentitySystem(
    stateManager,
    Engine.getModeManger?.(),
  );

  const foliageSystem = new FoliageSystem();
  const foliageEntityBridgeSystem = new FoliageEntityBridgeSystem(foliageSystem);

  // ── Animation ──────────────────────────────────────────────────────────────
  //
  // ONE mixer per entity, cross-fading between clips, with the footstep
  // markers in a clip driving the footstep sound.
  //
  // THE CLOCK. The clip time is the SIMULATION clock, read through the game
  // loop's own accessors: `getInterpolatedSimulationTime()` is the loop's
  // `TickManager` instance (`GameLoop.ts:118` — the only one in the client
  // that anything advances) sampled with the accumulator's interpolation
  // alpha, and `getRenderAlpha()` is that alpha. It is NOT `performance.now()`
  // and NOT `Engine.time.now()`; the first diverges from the simulation the
  // moment a frame is dropped, and the second is frozen at zero in the live
  // client, so a clip driven by it would never move at all.
  //
  // THE FLAG. The feature flag is OFF by default, and it gates the WHOLE
  // system: with it off the system creates no mixer, plays no clip and fires
  // no footstep. Every model in this repository is procedural and carries no
  // authored clip, so there is nothing for it to play yet; the system is
  // REGISTERED and TICKED either way, so the wiring is proven before the
  // feature is switched on.
  //
  // The footstep sink resolves the audio manager LAZILY, at call time: the
  // audio manager is constructed later in the bootstrap than this phase, so a
  // sink that captured it here would capture `null` forever.
  const animationSystem = new AnimationSystem({
    // Both accessors are resolved LAZILY, at call time. The entity manager is
    // replaced on a mode change, and a system holding the instance it was
    // built with would keep driving a manager that is no longer the live one
    // — the same "a second owner of one thing" shape the loader has.
    entities: {
      entitiesWithComponent: (name: string) => Engine.getEntityManager()?.getEntitiesWithComponent(name) ?? [],
    },
    objects: {
      objectFor: (entityId: string) => Engine.getEntityRenderer()?.getMeshForEntity(entityId),
    },
    clock: {
      now: () => getInterpolatedSimulationTime(),
      alpha: () => getRenderAlpha(),
    },
    clips: {
      clipsForObject: (object) => getAuthoredAnimationClips(object),
    },
    footstepSink: ((entityId: string, position: { x: number; y: number; z: number }) => {
      const audio = Engine.getKernelRegisteredSystem<GameAudioManager>('gameAudioManager');
      audio?.playFootstep(position, entityId);
    }) satisfies FootstepSink,
  });

  // ── Aurelia Frontier: job, vision, combat lock ───────────────────────────
  // These are registered here (phase 3) but constructed INERT: the collision
  // authority, the world geometry and the local player do not exist yet at
  // bootstrap time. `AureliaFrontierRuntimeDirector` binds their runtime ports
  // when the frontier world is actually built, and `dispose()` here tears them
  // down. The tag store is the real AbilitySystem, so `Job.*` and
  // `State.InCombat` land in the same store ability `requiredTags` reads.
  const frontierJobSystem = new FrontierJobSystem({
    tags: abilitySystem,
    isInSafeZone: isInsideFrontierSafeZone,
  });
  const frontierVisibilitySystem = new FrontierVisibilitySystem({
    getObserver: () => null,
    occlusion: null,
    tags: abilitySystem,
    setMasked: null,
  });
  const frontierCombatLockSystem = new FrontierCombatLockSystem({
    tags: abilitySystem,
    gates: null,
    movement: null,
    getPosition: null,
  });

  // ── Aurelia Frontier: elite champions and Silkroad alchemy ──────────────
  // Both constructed inert for the same reason as above: the enemy pool, the
  // inventory grid and the view model do not exist at bootstrap time. The
  // director binds their ports on mode start and `resetSession()` on exit.
  const frontierEliteSystem = new FrontierEliteModifierSystem({
    enemies: null,
    combat: null,
    applyAura: null,
    clearAura: null,
    resolveHandleForEntityId: null,
    applySpeedMultiplier: null,
    applyRecoveryMultiplier: null,
  });
  const frontierAlchemySystem = new FrontierAlchemySystem({
    spendGold: () => false,
    getGold: () => 0,
    consumeElixiers: () => false,
    getElixirCount: () => 0,
    isAtSmith: () => false,
    getWeaponAnchor: () => null,
    getMaxDurability: () => null,
    setMaxDurability: () => { /* no inventory wired yet */ },
  });

  // ── Aurelia Frontier: crowd separation ─────────────────────────────────
  // Constructed INERT, like its milestone-2/3 siblings above: no local player
  // and no live enemies exist yet at bootstrap time.
  //
  // NO position writer is installed, and that is deliberate rather than
  // unfinished. Dummies are moved by AIControllerComponent → movement →
  // CollisionAuthoritySystem; writing an absolute position from here would skip
  // the collision step and shove mobs through walls. The director instead
  // installs the resolution observer and folds the delta into the steering
  // pipeline. See `AureliaFrontierRuntimeDirector.updateCrowd`.
  const frontierCrowdSystem = new FrontierCrowdSystem({
    getOrigin: () => null,
    setPositionWriter: null,
  });

  // ── Aurelia Frontier: pack AI ──────────────────────────────────────────
  // Also INERT. The origin resolver returns null until the director binds the
  // live player, and until the bridge attaches, the dummy movement step has no
  // pack port at all and keeps its original all-pairs separation — so a boot
  // that never reaches the frontier behaves exactly as it did before.
  const frontierPackSystem = new FrontierPackSystem({
    getPlayer: () => null,
  });

  // Frontier: boss controller (Modul 8).
  //
  // Constructed INERT like its siblings: the enemy pool, the GAS combat port
  // and the HUD do not exist at bootstrap time. The director binds the ports
  // on mode start, alongside the elite system's, and `resetSession()` on exit.
  //
  // A post-spawn OBSERVER, not a spawner: it gates on the `boss_` variant
  // prefix the manifests own, so authoring a boss is a manifest entry, and
  // this system adds the phases, affixes, telegraphs and party scaling.
  const frontierBossSystem = new FrontierBossControllerSystem({
    enemies: null,
    combat: null,
    resolveEntityIdForHandle: null,
    resolveHandleForEntityId: null,
    applyAura: null,
    clearAura: null,
  });

  // ── Frontier: Mount system ──────────────────────────────────────
  // Constructed INERT. The multiplayer client, entity manager, prefab system,
  // player model system, and combat lock do not exist at bootstrap time.
  // The runtime director binds these ports when the frontier world
  // is actually built, and `dispose()` here tears it down.
  const mountSystem = new MountSystem({
    multiplayerClient: undefined,
    entityManager: undefined,
    entityRenderer: undefined,
    physicsSystem: undefined,
    prefabSystem: undefined,
    playerModelSystem: undefined,
    combatLock: undefined,
    updateLoop: undefined,
    isEnabled: () => false,
  });

  // ── Combat feel: hitstop, trauma shake, FOV impulse, audio ducking ───────
  //
  // Constructed here, wired to the ability system in ONE line, because
  // `AbilitySystem.setShakeSink` is an existing port that `_spawnImpactVFX`
  // already calls with a damage-scaled magnitude. The trauma model replaces the
  // old white-noise shake behind that port without touching the 4924-line
  // ability system.
  //
  // NOT registered in the systems map below, on purpose. That map is consumed by
  // the generic system registry, which calls `update(dt, entity)` on every entry
  // — the coordinator's `update` takes elapsed time and is deliberately shaped
  // for one caller, one place, rather than being double-driven by a generic
  // sweep. It is disposed explicitly below instead.
  const feelCoordinator = new FeelCoordinator({
    hitFlashPort: {
      resolve: (entityId: string) => Engine.getEntityRenderer()?.getMeshForEntity(entityId) ?? null,
    },
  });

  /**
   * The general damage mount point.
   *
   * This, and not `AbilitySystem.setShakeSink`, is what makes a weapon hit feel
   * like anything. `_spawnImpactVFX` only runs on the GAS ability path, so with
   * that as the sole sink a plain pistol shot produced no impact feedback at
   * all — the shake, the FOV impulse, the ducking and the hitstop were all
   * wired to a path that most damage never touches.
   *
   * `HealthSystem.applyDamage` is where all three damage paths meet, so one hook
   * covers GAS, weapons and the server-authoritative hitscan alike. The GAS sink
   * is deliberately NOT also wired: two sinks would double-count every ability
   * hit. What that costs is the per-damage-type shake weighting that
   * `_spawnImpactVFX` had (`Physical .35` … `Explosion .85`), so the curve below
   * is damage-magnitude based only.
   *
   * ⚠ AND IT COSTS MORE THAN THAT — the flag that used to be a literal `false`
   * below now comes from upstream, and it reports a crit that was ALREADY being
   * rolled: `AbilitySystem._applyCrit` draws `CritChance` through the
   * `engineRandom` determinism shim and applies `CritDamage` to the very number
   * it then hands `applyDamage`. The damage was multiplied; the BOOLEAN that
   * said so was computed and thrown away, which is why `classify` could only
   * ever return Light, Heavy or Finisher and every Crit-gated branch in
   * `FeelCoordinator` — the killing-crit bullet time, the non-killing hit splat,
   * the 5-tick hitstop and the 34-point poise cost — was dead in the live game.
   * It is threaded through now. No new randomness and no new multiplier was
   * introduced, so neither balance nor authority moved: this is a report of a
   * draw that already happened, not a new draw.
   *
   * WHAT IS STILL NOT WIRED, deliberately: weapon hits. `WeaponSystem` applies
   * `stats.damage` flat and `WeaponDefinition` carries no `critChance` on any
   * preset, so a bullet reaching this sink is never a crit while an ability
   * sometimes is. That asymmetry already existed in the DAMAGE — abilities have
   * always multiplied, weapons have never — and it now shows in the feel to
   * match. Closing it means deciding the chance, the multiplier, and whether the
   * SERVER rolls it, because `getAuthoritativeWeaponRule` returns a flat
   * `damage` and a client-side roll that changes the number would desync every
   * authoritative hit. That is a gameplay and netcode decision, not a bootstrap
   * edit. Full analysis in the feel layer's INTEGRATION.md.
   *
   * Magnitude is `sqrt(damage / 60)` clamped to 1, not linear. A linear scale
   * makes a shotgun blast slam the trauma to its ceiling while a pistol tap
   * barely registers, and the square root is what puts a rifle shot in the
   * middle where it belongs.
   */
  const feelZero = { x: 0, y: 0, z: 0 };
  healthSystem.setImpactSink((targetId, sourceId, effective, isKill, isCrit) => {
    const entityManager = Engine.getEntityManager();

    // Read through the PUBLIC `getPosition()`, not `transform`.
    //
    // `Entity.transform` is private to `Entity`, so reaching for it does not
    // type-check — and it should not: an impact's position is a read-only
    // observation, not a reason for the bootstrap to know how a transform is
    // stored internally. The structural cast keeps this working for any entity
    // that exposes `getPosition` (the shape `InteractionManager` already
    // requires of the same entities) and degrades to the origin instead of
    // throwing when the entity is gone or mid-teardown.
    //
    // The fallback is harmless rather than merely defensive: positions only feed
    // the finisher's framing vector and the transient's panner, and neither of
    // those is allowed to interrupt the shake, which is computed from damage
    // alone.
    const toVec = (id: string | undefined) => {
      if (!id) return feelZero;
      const entity = entityManager?.getEntity(id) as unknown as {
        getPosition?: () => { x: number; y: number; z: number };
      } | null | undefined;
      if (!entity || typeof entity.getPosition !== 'function') return feelZero;
      return entity.getPosition() ?? feelZero;
    };
    const from = toVec(sourceId);
    const to = toVec(targetId);

    // Published on the AppEventBus instead of calling the FeelCoordinator
    // directly: the feel layer subscribes below and owns classification, so
    // this sink carries only the raw hit facts. Positions are copied into
    // plain objects — `getPosition()` may hand back a live vector, and an
    // event payload must be a snapshot, not a window into the entity.
    appEventBus.emit('combat:hit', {
      attackerId: sourceId ?? '',
      targetId,
      weaponId: '',
      attackerPos: { x: from.x, y: from.y, z: from.z },
      targetPos: { x: to.x, y: to.y, z: to.z },
      damage: effective,
      isCrit,
      isKill,
    });
  });

  // The feel adapter: bus -> coordinator. Classification stays here-adjacent
  // (it is FeelCoordinator knowledge) while transport is the bus, so the feel
  // layer has no dependency on HealthSystem or the network client — it only
  // ever sees CombatHitEvent facts. Unsubscribed in dispose below, beside
  // `unsubscribeFeel`, and the sink is cleared there too: a disposed phase
  // must not keep emitting into a destroyed coordinator.
  const unsubscribeCombatHit = appEventBus.on('combat:hit', (hit) => {
    feelCoordinator.publishImpact(
      FeelCoordinator.classify(hit.damage, hit.isCrit, hit.isKill),
      hit.attackerId,
      hit.targetId,
      hit.weaponId,
      hit.attackerPos.x, hit.attackerPos.y, hit.attackerPos.z,
      hit.targetPos.x, hit.targetPos.y, hit.targetPos.z,
      hit.damage,
      hit.isCrit,
      hit.isKill,
    );
  });

  boundFeelCoordinator = feelCoordinator;

  // Pumped from the engine loop's update phase, which hands out
  // `deltaTime * timeScale`. Two consequences that are correct rather than
  // incidental: pausing the engine (timeScale 0) also freezes the shake, and
  // frame-stepping feeds this a deterministic 1/60 instead of wall clock.
  //
  // The closure captures THIS coordinator, not the module variable, so a second
  // Phase 3 run cannot make the live one drive a dead one — and the unsubscribe
  // returned below is what stops a disposed coordinator from being pumped.
  const unsubscribeFeel = onUpdate((updateDelta: number) => {
    feelCoordinator.update(updateDelta);
  });

  const createdSystems = {
    physics: physicsSystem,
    health: healthSystem,
    blockoutTriggerRuntime: blockoutTriggerRuntimeSystem,
    objectCreator: objectCreator,
    prefab: prefabSystem,
    spawn: spawnSystem,
    weapon: weaponSystem,
    ability: abilitySystem,
    characterActor: characterActorSystem,
    playerModel: playerModelSystem,
    menuIdentity: menuIdentitySystem,
    foliageEntityBridge: foliageEntityBridgeSystem,
    foliage: foliageSystem,
    // The animation system. Feature-flagged OFF, so it is registered and
    // ticked but does nothing until the flag is on.
    animation: animationSystem,
    // Aurelia Frontier milestone-2 systems. Keyed so the runtime director and
    // the admin panel can resolve them by name off the context.
    frontierJob: frontierJobSystem,
    frontierVisibility: frontierVisibilitySystem,
    frontierCombatLock: frontierCombatLockSystem,
    frontierElite: frontierEliteSystem,
    frontierBoss: frontierBossSystem,
    frontierAlchemy: frontierAlchemySystem,
    frontierCrowd: frontierCrowdSystem,
    frontierPack: frontierPackSystem,
    mount: mountSystem,
  };

  // Collect all systems with stable IDs
  const systems = {
    ...createdSystems,
  };

  // Derived, so the line cannot drift out of step with the map above again —
  // it read 19 while the phase built 20.
  console.log(`[Phase 3] ✓ Gameplay runtime created (${Object.keys(systems).length} systems)`);

  return {
    systems,
    dispose: () => {
      console.log('[Phase 3] Disposing gameplay runtime systems');
      // Released FIRST, before the systems below are torn down. Every consumer of
      // `getBoundObjectCreator` reaches through it to place world objects — the
      // frontier ground drops most of all — and the promise this accessor makes
      // is that it answers null once the phase is gone. It used to keep
      // answering with the dead instance, whose `objects` and `groups` maps still
      // held every object the finished world created, and that is the exact
      // failure the comment above this binding rules out: drops spawned into it
      // would be in a map nothing ticks and a scene nothing renders.
      //
      // Identity-checked rather than assigned unconditionally, because a second
      // Phase 3 run may already have rebound the module variable. Clearing it
      // then would disarm the LIVE phase and send its drops down the direct-grant
      // path instead.
      if (boundObjectCreator === objectCreator) boundObjectCreator = null;
      // Same identity check, same reason: a second Phase 3 run may already have
      // rebound the module variable, and clearing it then would disarm the LIVE
      // coordinator while the finished one released its camera channels.
      if (boundFeelCoordinator === feelCoordinator) boundFeelCoordinator = null;
      // Released explicitly, because it is deliberately absent from
      // `createdSystems` — and it has to be released BEFORE the ability system,
      // which still holds its `shakeSink` reference at this point.
      // Unsubscribed first, so the loop cannot tick a destroyed coordinator
      // between this line and the end of the function.
      unsubscribeFeel();
      // The combat:hit bus subscription and the health sink feeding it are
      // released before destroy for the same reason: the sink used to keep
      // calling into the coordinator after teardown (nothing cleared it),
      // which only stayed harmless because the whole phase was disposed in
      // the same pass. Clearing both makes the teardown order-independent.
      unsubscribeCombatHit();
      healthSystem.setImpactSink(null);
      feelCoordinator.destroy();
      // StatusTagGasBridge: tear down EffectSystem → StatusTagSystem subscriptions
      // before the systems below are disposed.
      statusTagGasBridge.dispose();
      Object.values(createdSystems).forEach((sys) => {
        const candidate = sys as {
          dispose?: () => void;
          destroy?: () => void;
          clearAll?: () => void;
          clearRuntimeState?: () => void;
          clear?: () => void;
        };
        candidate.dispose?.();
        if (!candidate.dispose && candidate.destroy) {
          candidate.destroy();
        }
        if (!candidate.dispose && !candidate.destroy && candidate.clearAll) {
          candidate.clearAll();
        }
        if (!candidate.dispose && !candidate.destroy && !candidate.clearAll && candidate.clearRuntimeState) {
          candidate.clearRuntimeState();
        }
        if (!candidate.dispose && !candidate.destroy && !candidate.clearAll && !candidate.clearRuntimeState && candidate.clear) {
          candidate.clear();
        }
      });
    }
  };
}
