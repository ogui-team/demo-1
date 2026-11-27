import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import * as AssetLoader from '../../../2-systems/gameplay/systems/assets/AssetLoader';
import { setContext } from '@engine/1-kernel/core/public-api';
import { logEvent } from '@engine/1-kernel/core/public-api';
import { CommandHistory, defineCommand, type ICommand, type IEditorCommand } from '@engine/1-kernel/core/public-api';
import { EditorPluginRegistry, EditorShell, WORKSPACE_PRESETS } from '@engine/1-kernel/core/public-api';
import { EditorShellMount } from '../../editor/shell/EditorShellMount';
import { EditorSelectionStore } from '../../ui/docking/EditorSelectionStore';
import { InfiniteGrid } from '../../../2-systems/render/InfiniteGrid';
import { createDefaultAgent } from '@engine/1-kernel/core/public-api';
import type { StatusMovementDebugState } from '../../runtime/RuntimeAuxiliaryAssembly';
import type { Vector3 as Vec3 } from '@shared/contracts';
// Type-only, so this erases at compile time. The mob-pose row shape is imported
// rather than restated here: this file held the third copy of it, and a shape kept
// in three places is a shape that will be updated in two of them.
import type { ArmPoseDebugReport } from '../../../2-systems/gameplay/systems/spawning/DummyEnemySystem';

interface SpawnableEntity {
  id: string;
  type: string;
  getComponent(name: string): { data?: { type?: string } } | undefined;
}

interface SpawnSystemConsoleAdapter {
  spawnPrefab(prefabName: string, options: { position: Vec3; clearance: number; tag: string }): SpawnableEntity | null;
}

interface WorldObjectAuthorityConsoleAdapter {
  sendPlacedEntity(entity: SpawnableEntity, entityType: string): void;
}

interface InventoryConsoleAdapter {
  initPlayer(playerId: string): void;
  showInventory(playerId: string): string;
}

/**
 * One call, and the row shape is imported rather than restated.
 *
 * This adapter carried the third copy of the mob-pose row literal. All three had
 * to be edited when the walk-cycle work added its diagnostics, and only two were,
 * so the class stopped satisfying a contract it was in fact satisfying at runtime.
 * Importing the type is compile-time only and adds no runtime edge.
 */
interface DummyEnemyConsoleAdapter {
  getArmPoseDebug(): ArmPoseDebugReport;
}

interface WeaponConsoleAdapter {
  ensurePlayer(playerId: string): void;
  giveWeapon(playerId: string, weaponName: string, reserveAmmo: number): boolean;
  equip(playerId: string, weaponName: string): void;
  /** Every registered weapon id. Backs `giveall`. */
  listWeapons(): string[];
}

interface UndoRedoConsoleAdapter {
  undo(): boolean;
  redo(): boolean;
}

/**
 * The mount system, structurally.
 *
 * Structural rather than the concrete class because this file is in layer 4
 * and the mount system is in layer 2 — importing the class here would be a
 * layer-order violation for the sake of one call each to three methods. The
 * shapes are the ones `MountSystem` actually exposes (`toggle`, `summon`,
 * `dismiss`, `isMounted`, `getVariant`).
 */
interface MountConsoleAdapter {
  toggle(): 'summon' | 'dismiss' | 'disabled' | 'refused';
  summon(): boolean;
  dismiss(): boolean;
  isMounted(): boolean;
  getVariant(): string | null;
}

/**
 * The `/mount` handler, on its own so it can be tested without a browser.
 *
 * WHY IT IS SEPARATE from `register()`: the console itself needs a live
 * `Engine.getConsole()`, a DOM and a window, none of which a unit test has.
 * The decision this handler encodes — which verb, what to do when the system
 * is unbound, and what it reports — is the part worth pinning, so it lives in
 * a pure function of (adapter, args) and `register` only wires it up.
 *
 * INDEPENDENT OF THE KEY EVENT, on purpose. The Z key goes through the input
 * router's context and `isEnabled`; this reaches the same guard chain through
 * the system's own public methods, so a developer can summon a mount from the
 * console while debugging a keybinding, and a keybinding regression cannot
 * take the console route down with it.
 */
export function createMountConsoleHandler(mount: MountConsoleAdapter | null | undefined) {
  return (args: string[]): string => {
    if (!mount) return 'Mount system not bound (frontier world not built?)';
    const verb = (args[0] ?? '').toLowerCase();
    if (verb === 'summon') {
      const summoned = mount.summon();
      return summoned ? 'Mount summoned.' : 'Summon refused (mounted, in combat, or on cooldown).';
    }
    if (verb === 'dismiss') {
      const dismissed = mount.dismiss();
      return dismissed ? 'Mount dismissed.' : 'Nothing to dismiss.';
    }
    if (verb !== '') return 'Usage: mount [summon|dismiss]';
    const action = mount.toggle();
    if (action === 'disabled') return 'Mount system disabled outside the frontier.';
    if (action === 'refused') return 'Refused (mounted, in combat, on cooldown, or no mount ports).';
    return action === 'summon'
      ? `Mount summoned (${mount.getVariant() ?? 'unknown variant'}).`
      : 'Mount dismissed.';
  };
}

interface PrefabConsoleAdapter {
  validateAllPrefabs(): Record<string, string[]>;
  hotReloadBuiltinPrefabs(): void;
}

interface SaveLoadConsoleAdapter {
  serializeWorld(): unknown;
}

interface EditorMenuConsoleAdapter {
  refreshSelectedEntity(): void;
  getSelectedEntity(): { id: string } | null;
}

interface NetGraphConsoleAdapter {
  toggle(): void;
  isVisible(): boolean;
}

interface RuntimeIssueInspectorConsoleAdapter {
  toggle(): void;
}

interface ReplayConsoleAdapter {
  startRecording(sessionId: string): void;
  stopRecording(): { events: unknown[]; durationMs: number };
}

interface EngineGameModesConsoleAdapter {
  getMode(name: string): unknown;
  activate(name: string): void;
}

interface RegisterDeveloperConsoleCommandsOptions {
  spawnSystem: SpawnSystemConsoleAdapter;
  worldObjectAuthorityService: WorldObjectAuthorityConsoleAdapter;
  inventorySystem: InventoryConsoleAdapter;
  weaponSystem: WeaponConsoleAdapter;
  dummyEnemySystem: DummyEnemyConsoleAdapter;
  undoRedoSystem: UndoRedoConsoleAdapter;
  prefabSystem: PrefabConsoleAdapter;
  saveLoadManager: SaveLoadConsoleAdapter | null;
  setLastEditorSnapshot(snapshot: unknown): void;
  syncEditorPrefabLibrary(): void;
  getActiveRuntimePlayerId(): string | null;
  syncLocalPlayerToAuthoritativeSpawn(position: Vec3, rotation: Vec3): void;
  editorMenu: EditorMenuConsoleAdapter | null;
  netGraph: NetGraphConsoleAdapter;
  runtimeIssueInspector: RuntimeIssueInspectorConsoleAdapter;
  buildRuntimeIssueSnapshot(): Record<string, unknown>;
  replaySystem: ReplayConsoleAdapter;
  getReplaySessionId(): string;
  engineGameModes: EngineGameModesConsoleAdapter;
  /**
   * The mount system, for `/mount`. Optional because every non-frontier mode
   * runs without one bound, and a command that printed an error there would be
   * noise — it prints its own "not bound" line instead of failing the whole
   * registration.
   */
  mountSystem?: MountConsoleAdapter | null;
  networkSyncSystem?: unknown;
  statusMovementDebug: {
    togglePanel(): void;
    getState(): StatusMovementDebugState;
    setConfig(patch: {
      rooted?: boolean;
      chilled?: boolean;
      electrocuted?: boolean;
      speedMultiplier?: number;
      impulseMagnitude?: number;
      feelSpeedMultiplier?: number;
      feelAccelerationMultiplier?: number;
      feelFrictionMultiplier?: number;
      feelFloatiness?: number;
      feelAirControlEnabled?: boolean;
      networkSimulation?: boolean;
      logEachFrame?: boolean;
    }): unknown;
    reset(): unknown;
  };
}

export function registerDeveloperConsoleCommands(options: RegisterDeveloperConsoleCommandsOptions): void {
  const devConsole = Engine.getConsole();
  if (!devConsole) return;

  const {
    spawnSystem,
    worldObjectAuthorityService,
    inventorySystem,
    weaponSystem,
    undoRedoSystem,
    prefabSystem,
    saveLoadManager,
    setLastEditorSnapshot,
    syncEditorPrefabLibrary,
    getActiveRuntimePlayerId,
    syncLocalPlayerToAuthoritativeSpawn,
    editorMenu,
    netGraph,
    runtimeIssueInspector,
    buildRuntimeIssueSnapshot,
    replaySystem,
    getReplaySessionId,
    engineGameModes,
    statusMovementDebug,
    mountSystem,
  } = options;

  devConsole.register('list_entities', 'List current ECS entities', () => {
    const em = Engine.getEntityManager();
    if (!em) return 'EntityManager unavailable';
    const entities = em.getEntities();
    if (entities.length === 0) return 'No entities';
    return entities
      .slice(0, 40)
      .map((entity) => `${entity.id}  ${entity.type}`)
      .join('\n');
  });

  devConsole.register('inspect', 'Inspect entity: inspect <id>', (args) => {
    const id = args[0];
    if (!id) return 'Usage: inspect <id>';
    const entity = Engine.getEntityManager()?.getEntity(id);
    if (!entity) return `Entity not found: ${id}`;
    return JSON.stringify(entity.toJSON(), null, 2);
  });

  devConsole.register('spawn', 'Spawn prefab-ish entity: spawn <cube|sphere|capsule>', (args) => {
    const meshType = (args[0] ?? 'cube').toLowerCase();
    const menu = Engine.getEditorMenu();
    if (!menu) return 'Editor spawn system unavailable';
    const entity = menu.spawnObject(meshType);
    if (!entity) return `Unsupported spawn type: ${meshType}`;
    logEvent('engine', `Spawned entity ${entity.id} (${meshType})`);
    return `Spawned ${entity.id}`;
  });

  devConsole.register('spawn_proxy_demo', 'Spawn a rotating source entity and a billboard proxy plane', () => {
    const entityManager = Engine.getEntityManager();
    if (!entityManager) return 'EntityManager unavailable';

    const camera = Engine.getEngineCamera();
    const forward = camera ? camera.getWorldDirection(new THREE.Vector3()) : new THREE.Vector3(0, 0, -1);
    const spawnPosition = camera
      ? {
          x: camera.position.x + forward.x * 3,
          y: Math.max(0.5, camera.position.y - 0.5 + forward.y * 3),
          z: camera.position.z + forward.z * 3,
        }
      : { x: 0, y: 1, z: -3 };

    const source = entityManager.createEntity('ProxySource', {
      position: spawnPosition,
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    });

    source.addComponent({
      name: 'render',
      data: {
        meshType: 'box',
        color: 0x4b8cff,
        emissive: 0x33445e,
        emissiveIntensity: 0.6,
        geometry: { width: 1.2, height: 1.2, depth: 1.2 },
      },
    });

    source.addComponent({
      name: 'proxy2d_source_anim',
      data: {},
      update(deltaTime, entity) {
        const transform = entity.getTransform();
        transform.rotation.y += deltaTime * 0.9;
        if (transform.rotation.y > Math.PI * 2) {
          transform.rotation.y -= Math.PI * 2;
        }
        entity.touch();
      },
    });

    const proxy = entityManager.createEntity('ProxyDisplay', {
      position: { x: spawnPosition.x + 3, y: spawnPosition.y, z: spawnPosition.z },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    });

    proxy.addComponent({
      name: 'proxy2d',
      data: {
        enabled: true,
        width: 2,
        height: 2,
        resolution: 512,
        billboard: true,
        sourceEntityId: source.id,
        dirty: true,
        renderInterval: 2,
      },
    });

    logEvent('engine', `Spawned proxy-demo source=${source.id} proxy=${proxy.id}`);
    return `Spawned proxy demo source=${source.id} proxy=${proxy.id}`;
  });

  devConsole.register('spawnPrefab', 'Spawn registered prefab: spawnPrefab <name>', (args) => {
    const prefabName = args[0];
    if (!prefabName) return 'Usage: spawnPrefab <name>';

    const camera = Engine.getEngineCamera();
    const forward = camera ? camera.getWorldDirection(new THREE.Vector3()) : new THREE.Vector3(0, 0, -1);
    const spawnPosition = camera
      ? {
          x: camera.position.x + forward.x * 3,
          y: Math.max(0, camera.position.y - 1.2 + forward.y * 3),
          z: camera.position.z + forward.z * 3,
        }
      : { x: 0, y: 0, z: -3 };

    const entity = spawnSystem.spawnPrefab(prefabName, { position: spawnPosition, clearance: 1.5, tag: 'prefab' });
    if (!entity) return `Unknown prefab: ${prefabName}`;
    worldObjectAuthorityService.sendPlacedEntity(entity, entity.getComponent('tag')?.data?.type || entity.type);

    logEvent('engine', `Spawned prefab ${prefabName} as ${entity.id}`);
    return `Spawned prefab ${prefabName} as ${entity.id}`;
  });

  /**
   * Hand the player one instance of every registered GAS item, auto-equipping the
   * first one that lands in each empty slot.
   *
   * Returns the ids granted, or an error string when the GAS systems are not up —
   * which is the common case outside a running game, and is why `giveall` reports
   * it as "skipped" instead of failing outright.
   *
   * Lives up here rather than in the GAS block below because `giveall` needs it,
   * and a handler that reaches two hundred lines down for its helper is a handler
   * the next reader has to trace.
   */
  const grantAllGasItems = (playerId: string): string[] | string => {
    const registry = Engine.getGasDataRegistry();
    const gasItems = Engine.getGasItemSystem();
    const gasAttrs = Engine.getGasAttributeStore();
    if (!registry || !gasItems || !gasAttrs) return 'GAS systems unavailable';
    gasItems.initPlayer(playerId);
    gasAttrs.ensure(playerId);
    const given: string[] = [];
    for (const template of registry.listItems()) {
      const instance = gasItems.createInstance(template.id);
      if (!instance) continue;
      gasItems.addToBackpack(playerId, instance.uuid);
      const slot = template.equipSlot;
      if (slot && slot !== 'None') {
        const inv = gasItems.getInventory(playerId);
        if (inv && !inv.equipped[slot as keyof typeof inv.equipped]) {
          gasItems.equip(playerId, instance.uuid, slot as Parameters<typeof gasItems.equip>[2]);
        }
      }
      given.push(template.id);
    }
    return given;
  };

  devConsole.register('giveWeapon', 'Give weapon to player: giveWeapon <weaponName> [playerId]', (args) => {
    const weaponName = args[0];
    const targetPlayerId = args[1] ?? getActiveRuntimePlayerId();
    if (!weaponName) return 'Usage: giveWeapon <weaponName> [playerId]';
    if (!targetPlayerId) return 'No player available';

    inventorySystem.initPlayer(targetPlayerId);
    weaponSystem.ensurePlayer(targetPlayerId);
    const granted = weaponSystem.giveWeapon(targetPlayerId, weaponName, 48);
    if (!granted) return `Unknown weapon: ${weaponName}`;
    weaponSystem.equip(targetPlayerId, weaponName);
    logEvent('engine', `Granted ${weaponName} to ${targetPlayerId}`);
    return `Granted ${weaponName} to ${targetPlayerId}`;
  });

  devConsole.register('giveall', 'Give every weapon and item: giveall [playerId]', (args) => {
    const targetPlayerId = args[0] ?? getActiveRuntimePlayerId();
    if (!targetPlayerId) return 'No player available';

    inventorySystem.initPlayer(targetPlayerId);
    weaponSystem.ensurePlayer(targetPlayerId);

    // Deliberately no `equip` here, unlike `giveWeapon`. Equipping as we went
    // would leave whichever weapon happened to be last in the list equipped, and
    // an alphabetical walk ending on some rifle is a worse default than whatever
    // the player was already holding. The point is the inventory, not the loadout.
    const weaponIds = weaponSystem.listWeapons();
    const granted: string[] = [];
    const skipped: string[] = [];
    for (const weaponId of weaponIds) {
      if (weaponSystem.giveWeapon(targetPlayerId, weaponId, 48)) granted.push(weaponId);
      else skipped.push(weaponId);
    }

    // Items come from the GAS registry, which is a different system with its own
    // idea of what exists. Reported rather than assumed: outside a running game it
    // is simply not up, and that is not a reason to withhold the weapons.
    const gasResult = grantAllGasItems(targetPlayerId);
    const gasLine = typeof gasResult === 'string'
      ? `items skipped (${gasResult})`
      : `+ ${gasResult.length} items`;

    logEvent('engine', `giveall: ${granted.length} weapons, ${skipped.length} skipped ? ${targetPlayerId}`);
    const lines = [`Gave ${granted.length}/${weaponIds.length} weapons to ${targetPlayerId} (${gasLine}).`];
    if (granted.length > 0) lines.push(granted.join(', '));
    // Only worth saying when something actually failed — otherwise this is noise
    // on a command whose whole job is a long list.
    if (skipped.length > 0) lines.push(`Could not give: ${skipped.join(', ')}`);
    return lines.join('\n');
  });

  devConsole.register('hbdebug', 'Mob health-bar overlay diagnostics', () => {
    // WHY THIS GOES THROUGH THE WINDOW HOOK
    // -------------------------------------
    // The overlay lives on `AureliaFrontierRuntimeDirector`, which is not part of
    // this file's dependency surface, and the hook at `window.__getOverlayStats` is
    // already the F12 path to the same object. One function, two consumers, and no
    // new plumbing through a coordinator config that exists for a different reason.
    // Replaced rather than added to, so a director that is torn down makes this
    // report honestly instead of reading a stale one.
    const hook = (globalThis as { __getOverlayStats?: () => unknown }).__getOverlayStats;
    if (typeof hook !== 'function') {
      return 'Overlay hook not installed — the director has been torn down.';
    }
    const stats = hook() as {
      bars?: Record<string, number | boolean>;
      pulses?: Record<string, number>;
      active?: boolean;
      inPlayMode?: boolean;
    } | null;
    if (!stats?.bars) return 'Overlay hook returned nothing.';

    const bars = stats.bars;
    const num = (key: string): string => String(bars[key] ?? 0);

    // The whole point is to answer "why no bars" in one read, so the interpretation
    // is computed here rather than left to whoever is reading six numbers.
    let verdict: string;
    const frames = Number(bars.frames ?? 0);
    if (frames === 0) {
      verdict = 'update() was NEVER called in this mode — the caller gate is wrong.';
    } else if (bars.sceneResolved !== true) {
      verdict = 'the scene accessor returned null, so the overlay never attached.';
    } else if (bars.cameraResolved !== true) {
      verdict = 'scene is fine but no camera — the overlay has nothing to project against.';
    } else if (Number(bars.targetsOffered ?? 0) === 0) {
      verdict = 'the source offered NO targets — the mobs are not reaching the overlay.';
    } else if (Number(bars.rendered ?? 0) === 0) {
      const filters: Array<[string, string]> = [
        ['skippedDormant', 'dormant spatial tier'],
        ['skippedDeadRatio', 'health ratio <= 0'],
        ['skippedTooFar', 'beyond maxDistance'],
        ['skippedNoSlot', 'slot pool exhausted'],
        ['skippedNoVisualId', 'no visualEntityId'],
      ];
      const why = filters
        .filter(([key]) => Number(bars[key] ?? 0) > 0)
        .map(([key, label]) => `${label} x${num(key)}`)
        .join(', ');
      verdict = `all ${num('targetsOffered')} targets were filtered out (${why || 'no filter matched — see the tallies'})`;
    } else {
      verdict = `${num('rendered')} bar(s) drawn — the overlay is working.`;
    }

    return [
      verdict,
      '',
      `update frames   ${num('frames')}   (0 means update() is not being called)`,
      `in play mode   ${stats.inPlayMode === true}   aurelia active: ${stats.active === true}`,
      `scene resolved ${bars.sceneResolved === true}   camera resolved: ${bars.cameraResolved === true}   group attached: ${bars.groupAttached === true}`,
      `targets offered ${num('targetsOffered')}`,
      `  skipped: noVisualId ${num('skippedNoVisualId')}  dormant ${num('skippedDormant')}  deadRatio ${num('skippedDeadRatio')}  tooFar ${num('skippedTooFar')}  noSlot ${num('skippedNoSlot')}`,
      `rendered        ${num('rendered')} / pooled ${num('pooled')}`,
      `support pulses  ${stats.pulses ? `${stats.pulses.live ?? 0} live of ${stats.pulses.pooled ?? 0}` : 'n/a'}`,
    ].join('\n');
  });

  devConsole.register('posedebug', 'Mob pose census: pivots, aggro, walk speed, leg angle', () => {
    // WHY THIS COMMAND EXISTS
    // ----------------------
    // `DummyEnemySystem.getArmPoseDebug()` was written to answer exactly one
    // question — "why do the zombies glide at me instead of walking" — and it had
    // no callers at all. That question has three indistinguishable causes, and
    // telling them apart by reading the code is an archaeology dig across
    // `EntityRenderer`, `DummyEnemySystem` and `DummyEnemyVisualSync`:
    //
    //   legPivot false           the mesh never exposed `leftLegPivot`
    //   speed 0, tier `full`     the mob genuinely is not moving
    //   speed 0, tier `reduced`  that tier integrates once per 0.2 s, so this frame
    //                            simply was not an integration frame
    //   speed > threshold, angle 0  `poseLegs` is not being reached at all
    //
    // The method's own doc comment states that reading these apart is a five-second
    // job WITH the table and a dig without it. So the table is now reachable, and
    // the verdict is computed here rather than left to the reader, because a table
    // of eleven columns still requires the reader to apply the decision tree by
    // hand every time.
    const census = options.dummyEnemySystem.getArmPoseDebug();
    if (census.total === 0) {
      return 'No live mobs. Start a horde wave first.';
    }

    // The same threshold `poseLegs` gates on. Duplicated as a named constant
    // rather than imported from the visual sync, which does not export it: this is
    // a read-only report, and a private tuning constant is not worth widening a
    // module's surface to echo. If the two ever disagree, the verdict line is the
    // thing that shows it — the raw columns are printed underneath either way.
    const LEG_SPEED_THRESHOLD = 0.12;

    /**
     * A number, or an honest `-` for "never measured".
     *
     * `planarSpeed` and `legAngleL` are both `undefined` until the visual sync
     * computes them, and a formatter that collapses that into `0` destroys the one
     * distinction this census exists to make: `0` means "the kernel position did
     * not change", while `undefined` means "the visual sync never reached this mob
     * at all". Those have opposite fixes, and both printed as `0.000` — which is
     * how a question that took two round trips to narrow down was made to look
     * answered when it was not.
     */
    const measured = (value: number | null): string =>
      value === null || value === undefined ? '-' : value.toFixed(3);

    const verdict = (row: (typeof census.rows)[number]): string => {
      // The two skip gates come FIRST, because they are the only cause that also
      // explains `legAngleL` never having a value. A mob that is merely
      // stationary has a leg pose from the last frame it did move; a mob the
      // visual sync never reached has never had one at all.
      if (!row.hasVisualEntity) {
        return 'NO visualEntity — the visual sync skips this mob entirely';
      }
      if (!row.hasKernelRow) {
        return 'NO kernel row (denseIndex < 0) — positioned by something other than the local kernel';
      }
      if (row.planarSpeed === null) {
        return 'planarSpeed never measured — sync() is not reaching this mob';
      }
if (row.legAngleL === null) {
        return 'leg angle never measured — poseLegs() has never run';
      }
      if (row.planarSamples === 0) {
        // The baseline is missing or the delta is zero, and those are now separable:
        // `lastLeanDt` is recorded for every dummy on every frame, so a zero here is
        // the clock's own value rather than a field nobody wrote. An earlier version
        // wrote it only when a sample ran, which made this verdict report a stopped
        // clock off an ambiguous zero — a conclusion the number could not support.
        return row.lastLeanDt === null
          ? 'never differenced — no baseline and no delta recorded yet'
          : `never differenced — lastLeanDt was ${row.lastLeanDt.toFixed(5)}s`;
      }
      if (row.lastVisX === null || row.lastVisZ === null) {
        return 'sampled position is still unset';
      }
      if (!row.legPivotL && !row.legPivotR) {
        return 'NO LEG PIVOT — the mesh never exposed them';
      }
      const speed = row.planarSpeed;
      if (speed > LEG_SPEED_THRESHOLD && row.legAngleL === 0) {
        return 'moving but legAngle is 0 — poseLegs is not being reached';
      }
      if (speed <= LEG_SPEED_THRESHOLD && row.spatialTier === 'reduced') {
        // Checked BEFORE the "transform not moving" branch below, because a `reduced`
        // tier reporting no movement eleven frames out of twelve is CORRECT and must
        // not be reported as a frozen transform. This row existed to stop that
        // false positive and it does no good behind a branch that catches everything.
        return `speed ${speed.toFixed(3)} on the reduced tier — integration frame, not a bug`;
      }
      if (speed <= LEG_SPEED_THRESHOLD) {
        // Differenced many times and still zero, so the transform itself is not
        // moving between frames: whatever draws this mob is not the transform the
        // sync reads. The sampled coordinate is printed so a position can be checked
        // against the ground truth by eye.
        return `TRANSFORM NOT MOVING at ${row.lastVisX.toFixed(2)}, ${row.lastVisZ.toFixed(2)} over ${row.planarSamples} samples`;
      }
      return `walking, legAngle ${row.legAngleL.toFixed(3)}`;
    };

    // Counts first: with a full wave on screen the per-row table is 40+ lines, and
    // the answer is usually in the distribution, not in any one mob.
    const withLegPivots = census.rows.filter((row) => row.legPivotL || row.legPivotR).length;
    const measured_ = census.rows.filter((row) => row.planarSpeed !== null).length;
    const moving = census.rows.filter((row) => (row.planarSpeed ?? 0) > LEG_SPEED_THRESHOLD).length;
    const swinging = census.rows.filter((row) => (row.legAngleL ?? 0) !== 0).length;

    const lines = [
      `Mobs: ${census.total} live, ${withLegPivots} with leg pivots, ${measured_} measured by the sync, ${moving} moving, ${swinging} with a non-zero leg angle.`,
      `Override: ${census.override === null ? 'none' : census.override}   Pack AI bound: ${census.packAiBound ? 'yes' : 'no'}`,
      '',
      'handle  legPivot  speed    angle    tier      sampled-pos      samples  verdict',
    ];
    for (const row of census.rows) {
      lines.push(
        [
          String(row.handle).padEnd(7),
          `${row.legPivotL ? 'L' : '-'}${row.legPivotR ? 'R' : '-'}`.padEnd(9),
          measured(row.planarSpeed).padEnd(8),
          measured(row.legAngleL).padEnd(8),
          String(row.spatialTier ?? '-').padEnd(9),
          (row.lastVisX === null || row.lastVisZ === null
            ? '-'
            : `${row.lastVisX.toFixed(2)},${row.lastVisZ.toFixed(2)}`
          ).padEnd(16),
          String(row.planarSamples).padEnd(9),
          verdict(row),
        ].join(''),
      );
    }
    return lines.join('\n');
  });

  devConsole.register('showInventory', 'Show player inventory: showInventory [playerId]', (args) => {
    const targetPlayerId = args[0] ?? getActiveRuntimePlayerId();
    if (!targetPlayerId) return 'No player available';
    inventorySystem.initPlayer(targetPlayerId);
    return inventorySystem.showInventory(targetPlayerId);
  });

  devConsole.register('teleport', 'Teleport camera or runtime player: teleport <x> <y> <z>', (args) => {
    if (args.length < 3) return 'Usage: teleport <x> <y> <z>';
    const [x, y, z] = args.map(Number);
    if ([x, y, z].some(Number.isNaN)) return 'Coordinates must be numbers';
    syncLocalPlayerToAuthoritativeSpawn({ x, y, z }, { x: 0, y: 0, z: 0 });
    return `Teleported to ${x}, ${y}, ${z}`;
  });

  devConsole.register('undo', 'Undo last editor action', () => {
    return undoRedoSystem.undo() ? 'Undo applied' : 'Nothing to undo';
  });

  devConsole.register('redo', 'Redo last editor action', () => {
    return undoRedoSystem.redo() ? 'Redo applied' : 'Nothing to redo';
  });

  devConsole.register('validate_prefabs', 'Validate all registered prefabs', () => {
    const results = prefabSystem.validateAllPrefabs();
    return Object.entries(results)
      .map(([name, issues]) => `${name}: ${issues.length === 0 ? 'ok' : issues.join(', ')}`)
      .join('\n');
  });

  devConsole.register('hot_reload_prefabs', 'Hot reload builtin prefabs and asset templates', () => {
    prefabSystem.hotReloadBuiltinPrefabs();
    syncEditorPrefabLibrary();
    return 'Builtin prefabs reloaded';
  });

  devConsole.register('save_state', 'Save full engine state: save_state <name>', (args) => {
    const name = args[0] ?? 'autosave';
    return Engine.saveMap(name) ? `Saved ${name}` : `Failed to save ${name}`;
  });

  devConsole.register('load_state', 'Load full engine state: load_state <name>', (args) => {
    const name = args[0] ?? 'autosave';
    const result = Engine.loadMap(name);
    if (result.success) {
      setLastEditorSnapshot(saveLoadManager?.serializeWorld() ?? null);
      return `Loaded ${name}`;
    }
    return `Failed to load ${name}`;
  });

  devConsole.register('parent', 'Parent entity to another: parent <childId> <parentId>', (args) => {
    const childId = args[0];
    const parentId = args[1];
    if (!childId || !parentId) return 'Usage: parent <childId> <parentId>';
    const sceneGraph = Engine.getSceneGraph();
    if (!sceneGraph) return 'SceneGraph unavailable';
    sceneGraph.reparent(childId, parentId);
    editorMenu?.refreshSelectedEntity();
    return `Parented ${childId} -> ${parentId}`;
  });

  devConsole.register('unparent', 'Unparent entity: unparent <entityId>', (args) => {
    const entityId = args[0] ?? editorMenu?.getSelectedEntity()?.id;
    if (!entityId) return 'Usage: unparent <entityId>';
    const sceneGraph = Engine.getSceneGraph();
    if (!sceneGraph) return 'SceneGraph unavailable';
    sceneGraph.reparent(entityId, undefined);
    editorMenu?.refreshSelectedEntity();
    return `Unparented ${entityId}`;
  });

  devConsole.register('list_systems', 'List runtime systems and status', () => {
    return (Engine.getEngineDiagnostics()?.getDiagnostics().activeSystems ?? []).join('\n') || 'No active systems';
  });

  devConsole.register('kill', 'Destroy entity: kill <id>', (args) => {
    const id = args[0];
    if (!id) return 'Usage: kill <id>';
    const ok = Engine.getEntityManager()?.destroyEntity(id) ?? false;
    if (ok) logEvent('engine', `Destroyed entity ${id}`);
    return ok ? `Destroyed ${id}` : `Entity not found: ${id}`;
  });

  devConsole.register('set_context', 'Force input context: set_context <editor|game|ui>', (args) => {
    const ctx = (args[0] ?? '').toLowerCase();
    if (ctx !== 'editor' && ctx !== 'game' && ctx !== 'ui') return 'Usage: set_context <editor|game|ui>';
    setContext(ctx);
    logEvent('engine', `Input context forced to ${ctx}`);
    return `Input context set to ${ctx}`;
  });

  // Mount summon/dismiss from the console, INDEPENDENT of the Z key event.
  //
  // The keybinding goes through `InputRouter` → `MountSystem.toggle` behind the
  // frontier director's `isEnabled`; when either half of that chain is broken
  // there has to be a second route into the same guards, or the console is
  // just as dead as the key and a keybinding bug is indistinguishable from a
  // broken mount.
  devConsole.register('mount', 'Summon or dismiss your mount: mount [summon|dismiss]', createMountConsoleHandler(mountSystem));

  devConsole.register('toggle_debug', 'Toggle master debug overlay', () => {
    Engine.getDebugOverlay()?.toggle();
    return `Debug overlay ${Engine.getDebugOverlay()?.isVisible() ? 'enabled' : 'disabled'}`;
  });

  devConsole.register('toggle_netgraph', 'Toggle multiplayer netgraph overlay', () => {
    netGraph.toggle();
    return `Netgraph ${netGraph.isVisible() ? 'enabled' : 'disabled'}`;
  });

  devConsole.register('toggle_issue_inspector', 'Toggle the runtime issue inspector overlay', () => {
    runtimeIssueInspector.toggle();
    return 'Issue inspector toggled';
  });

  devConsole.register('toggle_status_movement_debug', 'Toggle the status movement debug panel [F7]', () => {
    statusMovementDebug.togglePanel();
    return 'Status movement debug panel toggled';
  });

  devConsole.register('status_movement_state', 'Dump current movement intent and status modifier state', () => {
    return JSON.stringify(statusMovementDebug.getState(), null, 2);
  });

  devConsole.register('status_movement_probe', 'Dump local player transform plus movement authority probe data', () => {
    const report = buildRuntimeIssueSnapshot();
    return JSON.stringify({
      localPlayer: report['localPlayer'] ?? null,
      networkSync: report['networkSync'] ?? null,
      statusMovement: statusMovementDebug.getState(),
    }, null, 2);
  });

  devConsole.register('status_movement_flag', 'Set debug status flag: status_movement_flag <rooted|chilled|electrocuted> <on|off>', (args) => {
    const key = (args[0] ?? '').toLowerCase();
    const value = (args[1] ?? '').toLowerCase();
    if (!['rooted', 'chilled', 'electrocuted'].includes(key)) {
      return 'Usage: status_movement_flag <rooted|chilled|electrocuted> <on|off>';
    }
    if (value !== 'on' && value !== 'off') {
      return 'Usage: status_movement_flag <rooted|chilled|electrocuted> <on|off>';
    }
    statusMovementDebug.setConfig({ [key]: value === 'on' } as {
      rooted?: boolean;
      chilled?: boolean;
      electrocuted?: boolean;
    });
    return JSON.stringify(statusMovementDebug.getState(), null, 2);
  });

  devConsole.register('status_movement_speed', 'Set chilled speed multiplier: status_movement_speed <0..1>', (args) => {
    const value = Number(args[0]);
    if (!Number.isFinite(value)) return 'Usage: status_movement_speed <0..1>';
    statusMovementDebug.setConfig({ speedMultiplier: value });
    return JSON.stringify(statusMovementDebug.getState(), null, 2);
  });

  devConsole.register('status_movement_impulse', 'Set electrocuted impulse magnitude: status_movement_impulse <magnitude>', (args) => {
    const value = Number(args[0]);
    if (!Number.isFinite(value)) return 'Usage: status_movement_impulse <magnitude>';
    statusMovementDebug.setConfig({ impulseMagnitude: value });
    return JSON.stringify(statusMovementDebug.getState(), null, 2);
  });

  devConsole.register('status_movement_network', 'Toggle authoritative multiplayer simulation: status_movement_network <on|off>', (args) => {
    const value = (args[0] ?? '').toLowerCase();
    if (value !== 'on' && value !== 'off') return 'Usage: status_movement_network <on|off>';
    statusMovementDebug.setConfig({ networkSimulation: value === 'on' });
    return JSON.stringify(statusMovementDebug.getState(), null, 2);
  });

  devConsole.register('status_movement_reset', 'Reset all status movement debug settings', () => {
    statusMovementDebug.reset();
    return JSON.stringify(statusMovementDebug.getState(), null, 2);
  });

  devConsole.register('issue_report', 'Dump the current runtime issue report as JSON', () => {
    return JSON.stringify(buildRuntimeIssueSnapshot(), null, 2);
  });

  devConsole.register('reload_assets', 'Clear the asset registry', () => {
    AssetLoader.dispose();
    prefabSystem.hotReloadBuiltinPrefabs();
    logEvent('engine', 'Asset registry cleared');
    return 'Asset registry cleared';
  });

  devConsole.register('replay_start', 'Start local replay recording', () => {
    replaySystem.startRecording(getReplaySessionId());
    logEvent('engine', 'Replay recording started');
    return 'Replay recording started';
  });

  devConsole.register('replay_stop', 'Stop replay recording', () => {
    const recording = replaySystem.stopRecording();
    logEvent('engine', `Replay recording stopped (${recording.events.length} events)`);
    return `Replay stopped - ${recording.events.length} events, ${Math.round(recording.durationMs)} ms`;
  });

  devConsole.register('gamemode', 'Set active mode name: gamemode <freeplay|sandbox|round|ffa>', (args) => {
    const mode = (args[0] ?? '').toLowerCase();
    if (!mode) return 'Usage: gamemode <freeplay|sandbox|round|ffa>';
    if (!engineGameModes.getMode(mode)) return `Unsupported mode: ${mode}`;
    Engine.getEngineController()?.setGameMode(mode, 'dev-console');
    logEvent('engine', `Gamemode set to ${mode}`);
    return `Gamemode set to ${mode}`;
  });

  // -- GAS debug commands ------------------------------------------------------

  const resolveDebugPlayerId = (args: string[]): string | null => {
    if (args[1]) {
      return args[1];
    }

    const active = getActiveRuntimePlayerId();
    if (active) {
      return active;
    }

    const inventoryGridManager = Engine.getInventoryGridManager();
    if (inventoryGridManager) {
      return inventoryGridManager.getPlayerId();
    }

    return null;
  };

  devConsole.register('gas_list', 'List all GAS item IDs (use with gas_give / gas_spawn)', () => {
    const registry = Engine.getGasDataRegistry();
    if (!registry) return 'GAS registry unavailable';
    const items = registry.listItems();
    if (!items.length) return 'No GAS items registered';
    return items.map((i) => `${i.id}  [${i.category ?? i.equipSlot}]  ${i.label}`).join('\n');
  });

  devConsole.register('gas_give', 'Give GAS item to player: gas_give <itemId> [playerId]', (args) => {
    const itemId = args[0];
    if (!itemId) return 'Usage: gas_give <itemId> [playerId]  (use gas_list to see all IDs)';
    const playerId = resolveDebugPlayerId(args);
    if (!playerId) return 'No active player. Start freeplay or specify a playerId.';
    const registry = Engine.getGasDataRegistry();
    const gasItems = Engine.getGasItemSystem();
    const gasAttrs = Engine.getGasAttributeStore();
    if (!registry || !gasItems || !gasAttrs) return 'GAS systems unavailable';
    const template = registry.getItem(itemId);
    if (!template) return `Unknown GAS item: ${itemId}  (use gas_list to see all IDs)`;
    gasItems.initPlayer(playerId);
    gasAttrs.ensure(playerId);
    const instance = gasItems.createInstance(itemId);
    if (!instance) return `Failed to create instance of ${itemId}`;
    gasItems.addToBackpack(playerId, instance.uuid);
    const slot = template.equipSlot;
    if (slot && slot !== 'None') {
      const inv = gasItems.getInventory(playerId);
      if (inv && !inv.equipped[slot as keyof typeof inv.equipped]) {
        gasItems.equip(playerId, instance.uuid, slot as Parameters<typeof gasItems.equip>[2]);
      }
    }
    logEvent('engine', `gas_give: ${itemId} ? ${playerId}`);
    return `Gave "${template.label}" (slot: ${slot ?? 'none'}) to ${playerId}`;
  });

  devConsole.register('gas_give_all', 'Give every GAS item to player: gas_give_all [playerId]', (args) => {
    const playerId = resolveDebugPlayerId(args);
    if (!playerId) return 'No active player. Start freeplay or specify a playerId.';
    const given = grantAllGasItems(playerId);
    if (typeof given === 'string') return given;
    logEvent('engine', `gas_give_all: ${given.length} items ? ${playerId}`);
    return `Gave ${given.length} items: ${given.join(', ')}`;
  });

  devConsole.register('gas_spawn', 'Spawn GAS item pickup in world: gas_spawn <itemId>', (args) => {
    const itemId = args[0];
    if (!itemId) return 'Usage: gas_spawn <itemId>  (use gas_list to see all IDs)';
    const prefabName = `pickup_${itemId}`;
    const camera = Engine.getEngineCamera();
    const forward = camera
      ? camera.getWorldDirection(new THREE.Vector3())
      : new THREE.Vector3(0, 0, -1);
    const spawnPos = camera
      ? {
          x: camera.position.x + forward.x * 3,
          y: Math.max(0, camera.position.y - 1 + forward.y * 3),
          z: camera.position.z + forward.z * 3,
        }
      : { x: 0, y: 0, z: -3 };
    const entity = spawnSystem.spawnPrefab(prefabName, { position: spawnPos, clearance: 1.5, tag: 'pickup' });
    if (!entity) return `No prefab for "${prefabName}". Use gas_give instead.`;
    worldObjectAuthorityService.sendPlacedEntity(entity, 'pickup');
    logEvent('engine', `gas_spawn: ${prefabName} at (${spawnPos.x.toFixed(1)}, ${spawnPos.y.toFixed(1)}, ${spawnPos.z.toFixed(1)})`);
    return `Spawned ${prefabName} at (${spawnPos.x.toFixed(1)}, ${spawnPos.y.toFixed(1)}, ${spawnPos.z.toFixed(1)})`;
  });

  // Milestone 1 self-test: exercises the transaction kernel (execute, drag
  // coalescing, undo/redo, memory accounting) with a numeric context and prints
  // a summary. Read-only against the live scene — safe to run any time.
  devConsole.register('editor_kernel_selftest', 'Exercise the M1 transaction kernel (execute/coalesce/undo/redo) and print a summary', () => {
    interface Ctx { value: number }
    const makeAdd = (amount: number, mergeable: boolean): IEditorCommand<Ctx, number> => {
      const cmd: IEditorCommand<Ctx, number> & { amount: number; mergeable: boolean } = {
        label: `add ${amount}`,
        amount,
        mergeable,
        execute: (ctx) => { const before = ctx.value; ctx.value += cmd.amount; return before; },
        undo: (ctx, data) => { ctx.value = data; },
        redo: (ctx) => { const before = ctx.value; ctx.value += cmd.amount; return before; },
        merge: (next) => {
          if (!mergeable) return false;
          const other = next as { amount?: number; mergeable?: boolean };
          // Absorb only a following command that is itself mergeable — a
          // non-mergeable command starts a new undo entry.
          if (typeof other.amount !== 'number' || other.mergeable === false) return false;
          cmd.amount += other.amount;
          return true;
        },
        byteSize: () => 8,
      };
      return cmd;
    };

    const ctx: Ctx = { value: 0 };
    const history = new CommandHistory<Ctx, number>({ coalesce: { shouldCoalesce: () => true } });
    history.execute(ctx, makeAdd(1, true));
    history.execute(ctx, makeAdd(2, true)); // coalesces into the first
    history.execute(ctx, makeAdd(4, false)); // not mergeable → new entry
    const afterExec = ctx.value;
    history.undo(ctx);
    const afterUndo = ctx.value;
    history.redo(ctx);
    const afterRedo = ctx.value;

    return JSON.stringify({
      afterExec,
      afterUndo,
      afterRedo,
      undoDepth: history.getUndoDepth(),
      redoDepth: history.getRedoDepth(),
      memoryBytes: history.getMemoryBytes(),
      branches: history.getBranches().length,
    }, null, 2);
  });

  // Contracts self-test: exercises the ICommand/defineCommand contract against
  // the M1 history synchronously (the async ICommandBus is unit-tested), and
  // prints a summary. Read-only against the live scene.
  devConsole.register('editor_contracts_selftest', 'Exercise the editor contract types (defineCommand + history) and print a summary', () => {
    interface Ctx { value: number }
    const ctx: Ctx = { value: 0 };
    const history = new CommandHistory<Ctx, void>();
    const add = (n: number): ICommand<Ctx> => defineCommand<Ctx>(`add ${n}`, {
      execute: (c) => { c.value += n; },
      undo: (c) => { c.value -= n; },
      redo: (c) => { c.value += n; },
      byteSize: () => 8,
    });
    const push = (command: ICommand<Ctx>): void => {
      const editorCmd: IEditorCommand<Ctx, void> = {
        label: command.name,
        execute: () => {},
        undo: (c) => { command.undo(c); },
        redo: (c) => { command.redo(c); },
        merge: () => false,
        byteSize: () => command.byteSize(),
      };
      command.execute(ctx);
      history.pushCompleted(editorCmd, undefined);
    };

    push(add(3));
    push(add(4));
    const afterExec = ctx.value;
    history.undo(ctx);
    const afterUndo = ctx.value;
    history.redo(ctx);
    const afterRedo = ctx.value;

    return JSON.stringify({
      afterExec,
      afterUndo,
      afterRedo,
      history: history.getHistoryLabels(),
      memoryBytes: history.getMemoryBytes(),
    }, null, 2);
  });

  // Milestone 2: infinite procedural grid. Toggles a single camera-following
  // shader plane (dual-level AA grid + distance fade) into the engine scene.
  let grid: InfiniteGrid | null = null;
  let gridUnsub: (() => void) | null = null;
  devConsole.register('grid_infinite_toggle', 'Toggle the infinite procedural editor grid', () => {
    if (grid) {
      const scene = Engine.getEngineScene();
      if (scene) scene.remove(grid.mesh);
      gridUnsub?.();
      gridUnsub = null;
      grid.dispose();
      grid = null;
      return 'Infinite grid: OFF';
    }
    const scene = Engine.getEngineScene();
    const camera = Engine.getEngineCamera();
    if (!scene || !camera) return 'Infinite grid: no scene/camera yet';
    grid = new InfiniteGrid();
    scene.add(grid.mesh);
    grid.update(camera);
    gridUnsub = Engine.onEngineUpdate(() => { if (grid) grid.update(camera); });
    return 'Infinite grid: ON';
  });

  // Milestone 24: UI shell DOM mount. Binds the headless EditorShell/DockLayout
  // view-model to a live DOM layer, feeds it a live EditorSelectionStore, and
  // attaches the InfiniteGrid to the `viewport` panel body. Toggle: first call
  // mounts, second call tears down. Dev-console only; the boot path is untouched.
  let shellMount: EditorShellMount | null = null;
  let shellHost: HTMLDivElement | null = null;
  let shellGrid: InfiniteGrid | null = null;
  let shellGridUnsub: (() => void) | null = null;
  devConsole.register('editor_shell_toggle', 'Toggle the M24 editor UI shell (dock layout + inspector + infinite grid viewport)', () => {
    if (shellMount) {
      const scene = Engine.getEngineScene();
      if (scene && shellGrid) scene.remove(shellGrid.mesh);
      shellGridUnsub?.();
      shellGridUnsub = null;
      shellGrid?.dispose();
      shellGrid = null;
      shellMount.destroy();
      shellMount = null;
      shellHost?.remove();
      shellHost = null;
      return 'Editor shell: OFF';
    }
    const scene = Engine.getEngineScene();
    const camera = Engine.getEngineCamera();
    const registry = new EditorPluginRegistry();
    registry.registerToolbarAction({ id: 'grid', icon: '#', tooltip: 'Toggle infinite grid', execute: () => {} });
    const shell = new EditorShell(registry, 'level');
    const selectionStore = new EditorSelectionStore();
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:12px;top:12px;width:640px;height:420px;z-index:99999;border:1px solid #333;';
    document.body.appendChild(host);
    shellHost = host;
    shellMount = new EditorShellMount({
      shell,
      layout: WORKSPACE_PRESETS.level,
      selectionStore,
      resolveComponents: (state) => (state.type === 'entity' ? [{ speed: { key: 'speed', type: 'number' } }] : []),
    });
    shellMount.mount(host);
    if (scene && camera) {
      shellGrid = new InfiniteGrid();
      scene.add(shellGrid.mesh);
      shellGrid.update(camera);
      shellGridUnsub = Engine.onEngineUpdate(() => { if (shellGrid) shellGrid.update(camera); });
    }
    selectionStore.selectEntity('preview', 'Preview');
    return 'Editor shell: ON';
  });

  // Curious Agent: run the chain of property/fuzz probes over the real modules
  // and print any findings. Read-only; deterministic for a given seed.
  devConsole.register('agent_selftest', 'Run the Curious Agent probe chain (fuzz/invariant tests) and print findings', () => {
    const findings = createDefaultAgent().run(1);
    if (findings.length === 0) return 'Curious Agent: no findings across the probe chain';
    return `Curious Agent: ${findings.length} finding(s)\n` + findings.map((f) => `[${f.severity}] ${f.probe}: ${f.message}`).join('\n');
  });

  // Curious Agent "Epoch": run the probe chain across a range of seeds against
  // the live hub (deferred item from the M24 handoff). Deterministic for a given
  // seed, so `agent_epoch 16` is reproducible. Read-only.
  devConsole.register('agent_epoch', 'Run the Curious Agent across N seeds (default 8) and aggregate findings: agent_epoch [n]', (args) => {
    const requested = Number(args[0]);
    const epochs = Number.isFinite(requested) && requested > 0 ? Math.min(Math.floor(requested), 256) : 8;
    const agent = createDefaultAgent();
    const byProbe = new Map<string, number>();
    let total = 0;
    for (let seed = 1; seed <= epochs; seed++) {
      for (const finding of agent.run(seed)) {
        total++;
        byProbe.set(finding.probe, (byProbe.get(finding.probe) ?? 0) + 1);
      }
    }
    if (total === 0) return `Curious Agent: no findings across ${epochs} epoch(s)`;
    const lines = Array.from(byProbe.entries()).map(([probe, count]) => `[${count}] ${probe}`);
    return `Curious Agent: ${total} finding(s) across ${epochs} epoch(s)\n` + lines.join('\n');
  });
}