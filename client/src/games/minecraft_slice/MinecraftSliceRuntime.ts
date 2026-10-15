/**
 * MinecraftSliceRuntime
 * =====================
 * The playable slice: a voxel world you can walk through, mine and build in,
 * with blocky mobs that use the same collision solver.
 *
 * How it takes over the camera — and why that is not a fight
 * -----------------------------------------------------------
 * The engine's first-person camera is written through `CameraStateAdapter`
 * with the 'game' authority, from `syncCameraToLocalPlayerEntity`, which runs
 * inside the engine's per-frame system update. The slice therefore does NOT
 * run its own `requestAnimationFrame` loop: it registers as an ENGINE
 * auxiliary system, and auxiliary systems are updated LAST in
 * `EngineController.update()`. So every frame the engine writes position and
 * rotation, and then the slice overwrites the position only. Mouse look
 * survives (the engine owns the rotation), the voxel solver owns where the
 * body is, and the render pipeline — which runs before all of it — picks the
 * result up on the next frame.
 *
 * Deliberately not integrated: the engine's own player entity keeps being moved
 * by the PlayController, so in third person the body mesh will not match the
 * camera. First person is the slice's target and the body is behind the camera
 * anyway; wiring the body to the voxel position is the follow-up.
 */

import * as THREE from 'three';

import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { isActionBindingActive } from '@engine/0-foundation/foundation/KeybindingStore';
import { getCamera } from '@engine/2-systems/render/Camera';
import { getScene } from '@engine/2-systems/render/Scene';

import {
  AIR,
  BLOCK,
  getBlockDef,
  HOTBAR_BLOCKS,
  type BlockId,
} from './VoxelBlocks';
import {
  DEFAULT_PLAYER_PHYSICS,
  VoxelBodyPhysics,
  createBody,
  type MoveIntent,
  type VoxelBody,
} from './VoxelBodyPhysics';
import { VoxelMob } from './VoxelMob';
import {
  CHUNK_HEIGHT,
  VoxelWorld,
  boxFromBody,
  type Box3,
  type SafeStand,
  type VoxelRaycastHit,
} from './VoxelWorld';
import { VoxelBlockHighlight, VoxelWorldRenderer } from './VoxelWorldRenderer';
import {
  getItemDef,
  ITEM,
  itemLabel,
  miningRuleFor,
  type ItemId,
  type ToolKind,
} from './VoxelItems';
import {
  VoxelInventory,
  breakSecondsFor,
  heldPlaceBlock,
  rollBlockDrop,
  type ItemStack,
} from './VoxelInventory';
import {
  applyCraft,
  emptyGrid,
  previewCraft,
  type CraftCell,
} from './VoxelCrafting';

/**
 * The subset of the engine's `HealthSystem` the slice uses.
 *
 * Declared structurally rather than imported: the slice must not depend on the
 * concrete class, only on the six calls it makes. HP, damage, healing, death and
 * revive are ALL the engine's — the slice has no second health counter, and no
 * second one is allowed to grow back in here.
 *
 * Every member below is used. That is the point of keeping the list this short:
 * an untyped port has no compiler checking the other direction, so a member that
 * is declared but never called is an unverified claim about the real class.
 */
interface SliceHealthSystem {
  applyDamage(targetId: string, opts: { amount: number; type?: string }): number;
  /** 0 for an unknown id, which is how a wrong player id is detected. */
  getHp(entityId: string): number;
  getMaxHp(entityId: string): number;
  /**
   * The engine's intended healing API: clamps to maxHp, fires its own heal
   * callbacks, and returns how much it ACTUALLY restored.
   */
  heal(entityId: string, amount: number): number;
  revive(entityId: string, hpPercent?: number): boolean;
  onDeath(cb: (event: { entityId: string }) => void): () => void;
}

export interface MinecraftSliceOptions {
  /**
   * World seed. Also seeds the drop rolls, so the same seed always yields the
   * same world AND the same ores.
   */
  seed?: number;
  /** Half-extent in chunks. 4 => 144 x 144 blocks. */
  radiusInChunks?: number;
  mobCount?: number;
  /** Block interaction distance in metres. */
  reach?: number;
  /** Meshes built per frame after install. */
  chunkBuildBudget?: number;
  playerWidth?: number;
  playerHeight?: number;
  eyeHeight?: number;
  /**
   * Start with a wooden pickaxe and a crafting table instead of bare hands.
   * On by default so a reviewer sees the tool tier and the crafting table inside
   * the first minute; turn it off to play the loop from a log.
   */
  starterKit?: boolean;
  /**
   * Dispose the slice when the app state leaves `in_game` for a moment.
   *
   * Set for the menu launch: the slice owns meshes in the shared scene, so
   * walking back to the main menu would otherwise leave a block world hovering
   * over the menu preview. Explicit installs (console, `?slice=minecraft`) leave
   * this off — the caller asked for a world, not for a session.
   */
  autoExitWithPlayMode?: boolean;
}

/**
 * Health, damage, death and revive all belong to the engine's HealthSystem. The
 * slice only keeps the respawn DELAY, because where a dead player comes back to
 * is a voxel-world question and not a health question.
 */
const PLAYER_RESPAWN_SECONDS = 3;
/**
 * The slice has one selectable tool: block placement. The count is a constant so
 * the wheel and the future "add a second tool" path share one modulo.
 */
const TOOL_COUNT = 1;
const BLOCK_SPAWNER_TOOL = 0;
/** How far from the death column a respawn searches for a safe stand. */
const RESPAWN_SEARCH_RADIUS = 16;
/** A respawn never lands closer than this to a living mob. */
const RESPAWN_MIN_MOB_DISTANCE = 10;
/**
 * The offline freeplay player id.
 *
 * The engine's own rule is `getActiveRuntimePlayerId()`: the multiplayer id while
 * connected, otherwise this constant while `in_game`. `Engine.getRuntimePlayerId()`
 * is the facade's equivalent, and this is the fallback for the window between
 * the launch and the first context resolution.
 */
const LOCAL_FREEPLAY_PLAYER_ID = 'local_freeplay_player';
const MOB_HIT_DAMAGE = 4;
const KNOCKBACK_STRENGTH = 5.5;

// Break times and tool requirements live in `VoxelItems.BLOCK_MINING` and are
// resolved by `VoxelInventory.breakSecondsFor`. They used to be a second table
// here, which is how the two drifted: the local copy knew nothing about tools.

function hexCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, '0')}`;
}

const CRAFT_CELL_STYLE = [
  'width:48px',
  'height:48px',
  'position:relative',
  'box-sizing:border-box',
  'background:rgba(255,255,255,.06)',
  'border:1px solid rgba(255,255,255,.18)',
  'border-radius:3px',
  'cursor:pointer',
].join(';');

/**
 * Writes a stack into a DOM cell.
 *
 * One renderer for the grid, the result and the inventory, because a panel where
 * the three sections draw stacks slightly differently is a panel nobody can read
 * at a glance. Rebuilding the cell's children is fine: a click handler lives on
 * the cell itself, not on the children.
 */
function renderItemCell(cell: HTMLElement, itemId: ItemId | null, count?: number): void {
  cell.textContent = '';
  if (itemId === null) return;

  const def = getItemDef(itemId);
  const swatch = document.createElement('div');
  swatch.style.cssText = [
    'position:absolute',
    'left:50%',
    'top:50%',
    'transform:translate(-50%,-50%)',
    'width:26px',
    'height:26px',
    `background:${hexCss(def?.color ?? 0xffffff)}`,
    'border:1px solid rgba(0,0,0,.55)',
    'border-radius:2px',
  ].join(';');
  cell.appendChild(swatch);

  if (count !== undefined && count > 1) {
    const text = document.createElement('div');
    text.style.cssText = 'position:absolute;right:2px;bottom:1px;font-size:10px;font-weight:700;line-height:1;';
    text.textContent = String(count);
    cell.appendChild(text);
  }

  cell.title = def?.label ?? 'Unknown';
}

export class MinecraftSliceRuntime {
  readonly world: VoxelWorld;
  readonly renderer: VoxelWorldRenderer;
  readonly group: THREE.Group;

  /**
   * The rendered camera. Re-resolved every frame on purpose — see
   * `resolveCamera()`. A play launch rebinds the camera, and a camera captured
   * before that rebind still accepts writes that nobody ever renders.
   */
  private camera: THREE.Camera;
  /** Re-resolved per frame for the same reason as `camera`. */
  private scene: THREE.Scene;
  private readonly physics: VoxelBodyPhysics;
  private readonly player: VoxelBody;
  private readonly mobs: VoxelMob[] = [];
  private readonly highlight: VoxelBlockHighlight;

  private readonly eyeHeight: number;
  private readonly reach: number;
  private readonly autoExitWithPlayMode: boolean;
  /** Seconds spent outside `in_game` while the app is not booting. */
  private outsidePlaySeconds = 0;

  private readonly pressed = new Set<string>();
  private breaking = false;
  private breakProgress = 0;
  private breakTargetKey = '';
  /** Tool kind the targeted block needs, or 'none' when it can be broken. */
  private breakBlockedBy: ToolKind = 'none';
  /** Block the player was last told they cannot mine. */
  private lastToolWarning = '';
  private target: VoxelRaycastHit | null = null;
  private readonly respawnQueue: Array<{ mob: VoxelMob; delay: number }> = [];

  // ── Inventory and crafting ────────────────────────────────────────────────
  /**
   * The slice's own storage.
   *
   * Deliberately NOT the engine's inventory grid: that one is a multiplayer-
   * synced ECS system with its own item catalogue, and coupling the sandbox to it
   * would mean the slice's stacks travel to the server.
   *
   * `hotbarSize: 0` on purpose. The slice has NO bar of its own — the engine
   * toolbar stays the only one on screen. This is pure storage, which is also the
   * shape a port wants: ingredients in, results out, no second hotbar to
   * reconcile with the engine's.
   */
  readonly inventory = new VoxelInventory({ rows: 3, columns: 9, hotbarSize: 0 });
  private craftGrid: CraftCell[][] = emptyGrid(3, 3);
  /** Stack held by the mouse while moving items around the crafting panel. */
  private craftCursor: ItemStack | null = null;
  private craftOpen = false;
  /** Set by any change; the panel only re-renders when it is set. */
  private craftDirty = true;
  private rngState = 1;
  /** Separate stream for mob loot — see `rollMobRandom`. */
  private mobRngState = 1;

  // ── Tool slot (the "object weapon") ─────────────────────────────────────
  /**
   * One selectable tool, the way the physgun is one: not a row of nine, a single
   * slot you pick. Selecting it is what arms block placement.
   */
  private toolIndex = 0;
  /**
   * Every block the placement tool can spawn, cycled with the arrows.
   *
   * Seeded from the block catalogue's own list so adding a block there shows up
   * here without a second edit; `registerPlaceableBlock` appends the ones that
   * only exist once crafted.
   */
  private readonly placeableBlocks: BlockId[] = [...HOTBAR_BLOCKS];
  private placeableIndex = 0;

  // ── Health: read from the engine, never stored here ─────────────────────
  /**
   * False while the engine's HealthSystem says the local player is dead. The
   * engine owns HP, regen, armour and the death screen; this flag only says
   * "the voxel body is waiting to be put back somewhere".
   */
  private alive = true;
  private respawnTimer = 0;
  private healthSystem: SliceHealthSystem | null = null;
  private unsubscribeDeath: (() => void) | null = null;

  private hud: HTMLElement | null = null;
  private hudInfo: HTMLElement | null = null;
  private hudToolSlot: HTMLElement | null = null;
  private hudToolSwatch: HTMLElement | null = null;
  private hudToolBlockName: HTMLElement | null = null;
  private craftPanel: HTMLElement | null = null;
  private craftGridCells: HTMLElement[] = [];
  private craftInventoryCells: HTMLElement[] = [];
  private craftResultEl: HTMLElement | null = null;
  private craftHintEl: HTMLElement | null = null;
  private toastEl: HTMLElement | null = null;
  private toastTimer = 0;

  private readonly disposers: Array<() => void> = [];
  private readonly lookDirection = new THREE.Vector3();
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');

  private disposed = false;
  private frameCount = 0;
  private lastFlushCount = 0;
  /** How often `getCamera()` handed us a different camera (renderer rebinds). */
  private cameraSwaps = 0;
  /** How often `getScene()` handed us a different scene (renderer re-inits). */
  private sceneSwaps = 0;
  /** Frames in which the slice actually moved the camera. */
  private cameraWrites = 0;
  private frameErrors = 0;
  private lastFrameError: string | null = null;
  private wasPlayerActive = false;

  /**
   * Not private: a `private constructor` cannot be called from the module-level
   * factory below, and `installMinecraftSlice()` is the documented entry point
   * rather than a hard guarantee.
   */
  constructor(options: MinecraftSliceOptions) {
    const scene = getScene();
    const camera = getCamera();
    if (!scene) {
      throw new Error('[MinecraftSlice] Scene not initialised — enter play mode before installing the slice.');
    }
    if (!camera) {
      throw new Error('[MinecraftSlice] Camera not initialised — enter play mode before installing the slice.');
    }
    this.camera = camera;
    this.scene = scene;

    const seed = options.seed ?? 20260929;
    this.world = new VoxelWorld({
      seed,
      radiusInChunks: options.radiusInChunks ?? 4,
    });
    this.renderer = new VoxelWorldRenderer(this.world, scene, {
      chunkBuildBudget: options.chunkBuildBudget ?? 2,
      // The slice owns when the world enters a scene — see `ensureAttached`.
      attach: false,
    });

    this.group = new THREE.Group();
    this.group.name = 'minecraft_slice';
    // Parented here so the slice is complete and disposable even if the caller
    // never ticks it, and GATED so the very first frame of a menu install does
    // not paint a block world over the front end. The render pipeline runs BEFORE
    // the system update, so an ungated add here is one visible frame in a mode the
    // slice does not belong to. `ensureAttached()` adds both groups on the first
    // active frame.
    if (this.isPlayerActive()) scene.add(this.group);

    this.highlight = new VoxelBlockHighlight();
    this.group.add(this.highlight.object);

    this.physics = new VoxelBodyPhysics(this.world, DEFAULT_PLAYER_PHYSICS);
    const width = options.playerWidth ?? 0.6;
    const height = options.playerHeight ?? 1.8;
    this.eyeHeight = options.eyeHeight ?? 1.62;
    this.reach = options.reach ?? 5;
    this.autoExitWithPlayMode = options.autoExitWithPlayMode ?? false;
    this.rngState = (Math.imul(seed ^ 0x9e3779b9, 2654435761) >>> 0) || 1;
    this.mobRngState = (Math.imul(seed ^ 0x85ebca6b, 2246822519) >>> 0) || 1;

    this.player = createBody(
      {
        x: this.world.spawn.x,
        y: this.world.spawn.y,
        z: this.world.spawn.z,
      },
      width,
      height,
    );
    // Same invariant as a respawn: whatever the world decided, the body does not
    // start inside a block. Plus the numbers, because "spawned in a hole" is not
    // something the code can see.
    this.movePlayerTo({
      x: Math.floor(this.world.spawn.x),
      y: this.world.spawn.y,
      z: Math.floor(this.world.spawn.z),
    });
    console.log('[MinecraftSlice] spawn:', this.world.describeSpawn());

    if (options.starterKit !== false) {
      // The shovel is not a luxury: dirt, grass, sand and gravel all require one,
      // so a kit without it leaves the player punching the ground with nothing
      // happening — the single most confusing first minute a sandbox can have.
      this.inventory.add(ITEM.WOODEN_PICKAXE, 1);
      this.inventory.add(ITEM.WOODEN_SHOVEL, 1);
      this.inventory.add(ITEM.CRAFTING_TABLE, 1);
      this.inventory.add(ITEM.APPLE, 3);
    }

    this.spawnMobs(options.mobCount ?? 6, seed);
    this.connectHealthSystem();
    this.installInput();
    this.installHud();
    this.refreshHud();
  }

  // ─── Health (engine-owned) ─────────────────────────────────────────────────

  /**
   * Binds to the engine's HealthSystem.
   *
   * There is deliberately no local HP counter. The engine's system already does
   * damage, armour, regen, the death screen and multiplayer sync; a second one in
   * the slice meant the HUD could disagree with the thing that actually kills the
   * player. The two registry keys are both tried because the established name has
   * been spelled both ways — see AdminPanelController, which does the same.
   */
  private connectHealthSystem(): void {
    this.healthSystem = Engine.getKernelRegisteredSystem<SliceHealthSystem>('health')
      ?? Engine.getKernelRegisteredSystem<SliceHealthSystem>('healthSystem');

    if (!this.healthSystem) {
      console.warn(
        '[MinecraftSlice] Engine HealthSystem not registered — the slice will not take or apply damage.',
      );
      return;
    }

    // Death arrives as a callback, not as a poll: the engine already reacts to it
    // (death screen, pointer reset), and the slice only has to decide WHERE the
    // voxel body comes back to.
    this.unsubscribeDeath = this.healthSystem.onDeath((event) => {
      if (event.entityId !== this.localPlayerId()) return;
      // Gated, and not over-cautiously. The frontier uses the SAME HealthSystem
      // and the same player id, so an ungated callback let a death in another
      // mode mark the slice dead — and the next time the player entered a play
      // session the slice would immediately "respawn" them, calling
      // `health.revive` and `PlayController.reset()` for a death it never saw.
      if (!this.isPlayerActive()) return;
      this.alive = false;
      this.respawnTimer = PLAYER_RESPAWN_SECONDS;
      this.breaking = false;
      this.breakProgress = 0;
      this.refreshHud();
    });
  }

  private localPlayerId(): string | null {
    const fromRuntime = Engine.getRuntimePlayerId();
    if (fromRuntime) return fromRuntime;
    return this.isPlayerActive() ? LOCAL_FREEPLAY_PLAYER_ID : null;
  }

  /**
   * The player's HP, read from the engine for the diagnostics readout.
   *
   * Not a HUD element: the engine's HUD already draws the health bar, and two
   * bars is the display-side twin of "which health system is real?". This exists
   * so `getDiagnostics()` can answer "am I actually connected to the player's
   * health" — which is the question the `health.system` field below reports.
   */
  private playerHp(): { hp: number; maxHp: number } | null {
    const health = this.healthSystem;
    const id = this.localPlayerId();
    if (!health || !id) return null;
    return { hp: health.getHp(id), maxHp: health.getMaxHp(id) };
  }

  /** Deterministic 0..1, so a seed always produces the same drops. */
  private random(): number {
    this.rngState = (Math.imul(this.rngState, 1664525) + 1013904223) >>> 0;
    return this.rngState / 4294967296;
  }

  /**
   * A second, independent stream for mob loot.
   *
   * Separate on purpose. One shared LCG made the mining order change what the next
   * mob dropped, which broke the promise the `seed` option makes in its own
   * docblock — and it made the drop table impossible to reason about, because the
   * value you got depended on how many rocks you had broken first.
   */
  private rollMobRandom(): number {
    this.mobRngState = (Math.imul(this.mobRngState, 1664525) + 1013904223) >>> 0;
    return this.mobRngState / 4294967296;
  }

  // ─── Construction helpers ────────────────────────────────────────────────

  private spawnMobs(count: number, seed: number): void {
    let state = (seed ^ 0x9e3779b9) >>> 0;
    const random = (): number => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };

    for (let i = 0; i < count; i++) {
      const angle = random() * Math.PI * 2;
      const radius = 7 + random() * 14;
      const x = Math.floor(this.world.spawn.x + Math.cos(angle) * radius);
      const z = Math.floor(this.world.spawn.z + Math.sin(angle) * radius);
      const y = this.world.heightAt(x, z) + 1;
      if (y < 1) continue;

      const mob = new VoxelMob({
        world: this.world,
        position: { x: x + 0.5, y, z: z + 0.5 },
        color: i % 3 === 0 ? 0x7a5c9e : 0x5f9e5f,
        speedScale: 0.9 + random() * 0.5,
        aggroRange: 16 + random() * 8,
      });
      this.mobs.push(mob);
      this.group.add(mob.group);
    }
  }

  // ─── Input ───────────────────────────────────────────────────────────────

  private installInput(): void {
    // These listeners live on `window` for the whole session, because the shim
    // does. That makes them the single biggest bleed risk in the slice: without
    // the gate below, pressing E in the frontier mode opened THIS panel over it,
    // F ate a slice apple, and the arrow keys re-aimed a block spawner nobody
    // could see. One `isPlayerActive()` at the top of each handler closes all of
    // it, and it is the same predicate the frame loop uses — so the input and the
    // simulation can never disagree about whether the slice is in charge.
    const onKeyDown = (event: KeyboardEvent): void => {
      if (this.disposed || !this.isPlayerActive()) return;

      // While the craft panel is open only its own keys get through. WASD must
      // not walk the player around behind a modal screen, and Escape is left to
      // the engine so it still opens the menu.
      const isPanelKey = isActionBindingActive(event, 'interact');
      if (this.craftOpen && !isPanelKey) return;

      this.pressed.add(event.code);

      // Arrows change the block inside the placement tool. Left/Right is the
      // primary axis; Up/Down is accepted as well because players reach for both
      // and a tool that answers to one of them feels broken.
      if (event.code === 'ArrowLeft') { this.cycleBlock(-1); return; }
      if (event.code === 'ArrowRight') { this.cycleBlock(1); return; }
      if (event.code === 'ArrowUp') { this.cycleBlock(-1); return; }
      if (event.code === 'ArrowDown') { this.cycleBlock(1); return; }

      // Eat. Without this the food items — two apples in the starter kit, bread
      // off the recipe list — are items that exist and do nothing, which is worse
      // than not having them.
      if (event.code === 'KeyF') { this.eatBestFood(); return; }
      if (isActionBindingActive(event, 'interact')) {
        this.toggleCraftPanel();
        return;
      }
      if (event.code === 'Space' && this.isPointerLocked()) {
        event.preventDefault();
      }
    };

    const onKeyUp = (event: KeyboardEvent): void => {
      this.pressed.delete(event.code);
    };

    const onMouseDown = (event: MouseEvent): void => {
      if (this.disposed || !this.isPlayerActive()) return;
      if (this.craftOpen) return;
      if (!this.canInteract(event.target)) return;
      if (event.button === 0) this.breaking = true;
      if (event.button === 2) this.placeBlock();
    };

    // `onMouseUp` is deliberately NOT gated on `isPlayerActive`. It only ever
    // clears state, and if it were gated, a mode switch while the left button was
    // held down would leave `breaking` latched true for the next session.
    const onMouseUp = (event: MouseEvent): void => {
      if (event.button === 0) {
        this.breaking = false;
        this.breakProgress = 0;
        this.breakTargetKey = '';
      }
    };

    const onWheel = (event: WheelEvent): void => {
      if (this.disposed || !this.isPlayerActive()) return;
      if (!this.isPointerLocked() || this.craftOpen) return;
      event.preventDefault();
      // The wheel picks the tool, not a block. One tool today, so this is a no-op
      // until a second one exists — but it is the slot the physgun would use.
      this.selectTool((this.toolIndex + (event.deltaY > 0 ? 1 : -1) + TOOL_COUNT) % TOOL_COUNT);
    };

    const onContextMenu = (event: Event): void => {
      // Gated like the rest. Unconditional, this suppressed the browser menu in
      // EVERY mode, including the frontier rifle, where right click is a weapon.
      if (this.disposed || !this.isPlayerActive()) return;
      if (this.isPointerLocked()) event.preventDefault();
    };

    const onBlur = (): void => {
      this.pressed.clear();
      this.breaking = false;
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('blur', onBlur);
    window.addEventListener('contextmenu', onContextMenu);

    this.disposers.push(
      () => window.removeEventListener('keydown', onKeyDown),
      () => window.removeEventListener('keyup', onKeyUp),
      () => window.removeEventListener('mousedown', onMouseDown),
      () => window.removeEventListener('mouseup', onMouseUp),
      () => window.removeEventListener('wheel', onWheel),
      () => window.removeEventListener('blur', onBlur),
      () => window.removeEventListener('contextmenu', onContextMenu),
    );
  }

  private isPointerLocked(): boolean {
    return typeof document !== 'undefined' && document.pointerLockElement !== null;
  }

  private isDown(code: string): boolean {
    return this.pressed.has(code);
  }

  private resolveCamera(): THREE.Camera {
    const live = getCamera();
    if (live && live !== this.camera) {
      this.camera = live;
      this.cameraSwaps++;
      // Gated, and this gate matters. A camera rebind happens on renderer re-init
      // AND when the editor switches to its orthographic camera — and a slice
      // that wrote the voxel player's eye position there would snap the editor
      // view to the block-world spawn. The next ACTIVE frame re-applies the
      // position on its own, so nothing is lost by not doing it here.
      if (this.isPlayerActive()) this.snapCameraToPlayer();
    }
    return this.camera;
  }

  /** Writes the player's eye position to the camera. */
  private snapCameraToPlayer(): void {
    this.camera.position.set(
      this.player.position.x,
      this.player.position.y + this.eyeHeight,
      this.player.position.z,
    );
    this.cameraWrites++;
  }

  // ─── Engine frame entry point ────────────────────────────────────────────

  /**
   * True while the engine is in a state where the player may act.
   */
  isPlayerActive(): boolean {
    const controller = Engine.getEngineController();
    if (!controller) return false;
    return controller.is('in_game') && controller.getRuntimeMode() === 'play';
  }

  /**
   * Whether a click should reach the slice.
   *
   * Pointer lock alone is the wrong test. The engine requests it, but a click
   * that lands on the canvas before the lock has engaged — or while the browser
   * drops it for any reason — silently did nothing at all, and "left click does
   * not mine" is indistinguishable from "mining is broken". So a click on the
   * canvas counts even without the lock; anything else (HUD, panels, the
   * engine's own UI) does not.
   */
  private canInteract(target: EventTarget | null): boolean {
    if (this.isPointerLocked()) return true;
    if (target instanceof HTMLElement && target.tagName === 'CANVAS') return true;
    return false;
  }

  update(dt: number): void {
    if (this.disposed) return;
    const step = Math.min(Math.max(dt, 0), 0.05);
    this.frameCount++;
    this.resolveCamera();
    this.ensureAttached();

    const active = this.isPlayerActive();
    if (active !== this.wasPlayerActive) {
      this.wasPlayerActive = active;
      if (active) {
        // Log the resolved camera position on entry to play: if the player is on
        // the flat map, this line is where it goes wrong, and it says which
        // camera object the slice believes it is driving.
        this.snapCameraToPlayer();
        console.log('[MinecraftSlice] Play session active — camera now at', {
          camera: this.camera.uuid,
          position: this.camera.position.toArray().map((value) => Number(value.toFixed(2))),
          player: { ...this.player.position },
          cameraSwaps: this.cameraSwaps,
        });
      } else {
        // Refresh on the TRANSITION, not on the 10-frame cadence. Otherwise the
        // tool slot, the info block and the hint stay `display: block` for up to
        // nine frames after leaving play — long enough to be seen.
        this.refreshHud();
      }
    }

    // Everything that costs anything is gated on `active`. The shim stays
    // registered for the whole session (EngineController has no removal path),
    // so ticking the mob AI in the editor or the menu would have them cluster
    // around a player who cannot move, and raycast a camera nobody is looking
    // through. Outside play the slice only keeps its chunk meshes up to date.
    // ── Everything below this line is world content, and the gate is the whole
    // point of this method. The shim stays registered for the whole session
    // (EngineController has no removal path), so anything the slice touches
    // outside a play session is bleeding into whatever mode the player just
    // switched to: mobs walking in an editor session, ground drops sinking
    // through a menu, a craft panel re-rendering over someone else's UI.
    //
    // The one thing that runs unconditionally is the chunk flush, which is
    // content-free bookkeeping and is what keeps the world rendering correctly if
    // the player re-enters play.
    if (active) {
      if (this.alive) {
        this.updatePlayer(step);
      } else {
        // Keep holding the camera while dead. Releasing it hands the view back to
        // the engine, which is still standing on the flat map, so a three-second
        // death screen would show the player teleported out of the block world.
        this.snapCameraToPlayer();
        this.respawnTimer -= step;
        if (this.respawnTimer <= 0) this.respawnPlayer();
      }
      this.updateTargeting();
      this.updateBreaking(step);
      this.updateMobs(step);
      this.updateGroundDrops(step);
      this.updateToast(step);
      this.refreshCraftPanel();
    } else {
      this.highlight.clear();
      this.breaking = false;
      this.breakProgress = 0;
      // A block left in `this.target` from the last play frame is a loaded gun:
      // a right-click in another mode would place a block against it. The input
      // handlers are gated too, and both gates are deliberate.
      this.target = null;
      if (this.craftOpen) this.closeCraftPanel();
    }

    this.lastFlushCount = this.renderer.flushDirty();
    if (this.frameCount % 10 === 0) this.refreshHud();
    this.checkAutoExit(step);
  }

  /**
   * Menu launches own a session, so they end with it. `post_game` and `lobby`
   * are transient states a launch passes through, hence the grace period: a
   * three-second tolerance means a mode switch does not tear the world down
   * between two play sessions, while ESC-to-menu does.
   *
   * `play_in_editor` belongs with the grace states, not with `menu`: it is what
   * the P toggle enters while the SAME session is still open, and tearing the
   * world down there would make the slice vanish on the first toggle — and never
   * come back, since the toggle back does not reinstall it.
   */
  private checkAutoExit(dt: number): void {
    if (!this.autoExitWithPlayMode) return;
    const controller = Engine.getEngineController();
    if (!controller) return;

    const state = controller.state;
    if (state === 'in_game') {
      this.outsidePlaySeconds = 0;
      return;
    }
    if (state === 'boot' || state === 'starting' || state === 'play_in_editor') {
      // A launch in progress, or the editor toggle of the running session:
      // not a reason to throw the world away.
      this.outsidePlaySeconds = 0;
      return;
    }
    if (state === 'menu') {
      // The main menu is where the HUD bleed would be visible, so this state
      // does not get the grace period. A quarter of a second is enough to survive
      // a mode switch that routes through the menu, and short enough that nobody
      // ever sees the slice's tool slot over the front end.
      this.outsidePlaySeconds += dt * 12;
    } else {
      // `lobby` and `post_game` are transient and pass through in well under a
      // second, so the full tolerance applies.
      this.outsidePlaySeconds += dt;
    }

    if (this.outsidePlaySeconds >= 3) {
      console.log('[MinecraftSlice] Left the play session — uninstalling the slice.');
      uninstallMinecraftSlice();
    }
  }

  /**
   * A play/editor cycle calls `replaceSceneRoot`, which empties the scene and
   * re-adds a cloned world — the slice's groups are simply gone from it, while
   * the slice itself is still registered and ticking. Re-attaching is two
   * pointer checks, and it is the difference between "the world vanished after
   * one P press" and the slice surviving the session.
   */
  private ensureAttached(): void {
    // Same reasoning as the camera: never trust a scene reference captured at
    // install time. A renderer re-init replaces the Scene object, and a slice
    // parented to the old one renders nothing at all.
    const liveScene = getScene();
    if (liveScene && liveScene !== this.scene) {
      this.scene = liveScene;
      this.sceneSwaps++;
    }

    // ── The visible part ────────────────────────────────────────────────────
    // Re-attaching unconditionally is what puts the block world into every other
    // mode. A mode switch calls `clearScene()`, which strips these two groups,
    // and the very next slice frame put them straight back: nine chunk meshes,
    // six mobs and every ground drop rendered over the main menu, the editor and
    // the frontier. The simulation is gated on `isPlayerActive()` elsewhere, but
    // VISIBILITY was not, and a frozen mob is still a visible mob.
    //
    // So the groups are gated here, and detach rather than merely hide — a
    // `visible = false` group still sits in the scene graph for
    // `snapshotAuthoredSceneRoot` to clone into the play↔editor snapshot.
    const wanted = this.isPlayerActive();
    if (wanted) {
      if (this.group.parent !== this.scene) this.scene.add(this.group);
      if (this.renderer.group.parent !== this.scene) this.scene.add(this.renderer.group);
    } else {
      this.group.removeFromParent();
      this.renderer.group.removeFromParent();
    }
  }

  private updatePlayer(dt: number): void {
    const intent: MoveIntent = {
      forward: (this.isDown('KeyW') ? 1 : 0) - (this.isDown('KeyS') ? 1 : 0),
      strafe: (this.isDown('KeyD') ? 1 : 0) - (this.isDown('KeyA') ? 1 : 0),
      jump: this.isDown('Space'),
      sprint: this.isDown('ShiftLeft') || this.isDown('ShiftRight'),
    };

    const yaw = this.getViewYaw();
    this.physics.integrate(this.player, dt, intent, yaw);
    this.snapCameraToPlayer();
  }

  private getViewYaw(): number {
    this.euler.setFromQuaternion(this.camera.quaternion, 'YXZ');
    return this.euler.y;
  }

  // ─── Targeting, mining, building ─────────────────────────────────────────

  /**
   * Tools the player can select, in slot order.
   *
   * Index 0 is the block placement tool — the "object weapon", the equivalent of
   * the physgun slot. There is deliberately no second bar: the engine toolbar is
   * the only bar on screen, and this is the slice's single entry in it.
   */
  private selectTool(index: number): void {
    const clamped = ((index % TOOL_COUNT) + TOOL_COUNT) % TOOL_COUNT;
    if (clamped === this.toolIndex) return;
    this.toolIndex = clamped;
    this.refreshHud();
  }

  isBlockSpawnerSelected(): boolean {
    return this.toolIndex === BLOCK_SPAWNER_TOOL;
  }

  private updateTargeting(): void {
    this.camera.getWorldDirection(this.lookDirection);
    this.target = this.world.raycast(
      {
        x: this.camera.position.x,
        y: this.camera.position.y,
        z: this.camera.position.z,
      },
      {
        x: this.lookDirection.x,
        y: this.lookDirection.y,
        z: this.lookDirection.z,
      },
      this.reach,
    );

    if (this.target) {
      this.highlight.setTarget(this.target.x, this.target.y, this.target.z);
    } else {
      this.highlight.clear();
    }
  }

  /**
   * The best tool in the inventory for a given block.
   *
   * Auto-tool, not a hand-picked slot: the slice has no bar to pick from, so the
   * alternative is a second "which tool am I holding" state that would have to
   * be kept in sync with the engine's toolbar. Every tool in the inventory counts,
   * and the strongest one for the block at hand wins. Returns null for bare hands.
   */
  private bestToolFor(blockId: number): ItemId | null {
    const required = miningRuleFor(blockId).requiredTool;
    if (required === 'none') return null;

    let bestId: ItemId | null = null;
    let bestTier = -1;
    for (let index = 0; index < this.inventory.size; index++) {
      const stack = this.inventory.getSlot(index);
      if (!stack) continue;
      const def = getItemDef(stack.itemId);
      if (!def || def.tool !== required) continue;
      if (def.tier > bestTier) {
        bestTier = def.tier;
        bestId = def.id;
      }
    }
    return bestId;
  }

  /**
   * One explanation per block, not one per frame.
   *
   * `updateBreaking` runs 60 times a second while the button is held, so an
   * unguarded toast would fire 60 times — which reads as a flicker, not as
   * information.
   */
  private warnToolOnce(target: VoxelRaycastHit, message: string): void {
    const key = `${target.x},${target.y},${target.z}`;
    if (key === this.lastToolWarning) return;
    this.lastToolWarning = key;
    this.notify(message, 3);
  }

  /**
   * Break time for the targeted block with the best tool in the bag.
   *
   * `Infinity` is a real answer, not a division accident: stone cannot be broken
   * bare-handed. Dividing by it would yield 0 and turn the block into an
   * instant-break, so it is clamped here and the HUD shows the requirement
   * instead of a progress bar that never moves.
   */
  private currentBreakSeconds(blockId: number): number {
    const seconds = breakSecondsFor(blockId, {
      heldItemId: this.bestToolFor(blockId),
      inventory: this.inventory,
    });
    if (!Number.isFinite(seconds)) return -1;
    return Math.max(seconds, 0.05);
  }

  private updateBreaking(dt: number): void {
    const target = this.target;
    if (!this.breaking || !target) {
      // Reset the "needs a pickaxe" line too, or it keeps naming the requirement
      // of whatever block the player looked at last.
      this.breakBlockedBy = 'none';
      if (!this.breaking) {
        this.breakProgress = 0;
        this.breakTargetKey = '';
      }
      return;
    }

    const key = `${target.x},${target.y},${target.z}`;
    if (key !== this.breakTargetKey) {
      this.breakTargetKey = key;
      this.breakProgress = 0;
      // A new block is a new question, so it may warn again.
      this.lastToolWarning = '';
    }

    const seconds = this.currentBreakSeconds(target.block);
    if (seconds < 0) {
      // Wrong tool, a tier that is too low, or a block that cannot be broken at
      // all. The last case must not be phrased as a tool request — bedrock has
      // `requiredTool: 'none'`, which produced "Bedrock needs a none".
      const rule = miningRuleFor(target.block);
      this.breakBlockedBy = rule.requiredTool;
      this.warnToolOnce(
        target,
        Number.isFinite(rule.seconds)
          ? `${getBlockDef(target.block).label} needs a ${rule.requiredTool} — craft one (E) or mine something else`
          : `${getBlockDef(target.block).label} cannot be broken`,
      );
      return;
    }
    this.breakBlockedBy = 'none';

    this.breakProgress += dt / seconds;
    if (this.breakProgress < 1) return;

    this.breakProgress = 0;
    this.breakBlock(target);
  }

  /** Removes the targeted block and hurts any mob standing in it. */
  breakBlock(target: VoxelRaycastHit): void {
    const { x, y, z, block } = target;
    // -1 is `currentBreakSeconds`'s "impossible with what we have" answer. The
    // check has to be `< 0`, not `!Number.isFinite(...)`, because -1 is finite.
    if (this.currentBreakSeconds(block) < 0) return;
    if (!this.world.setBlock(x, y, z, AIR)) return;

    // The block becomes an item in the player's inventory — the whole reason
    // mining and building are two halves of one loop.
    const drop = rollBlockDrop(block, y, () => this.random());
    if (drop) {
      const stored = this.inventory.add(drop.itemId, drop.count);
      if (stored < drop.count) {
        // Inventory full: the rest would vanish. Say so rather than deleting
        // minerals, and drop the remainder on the ground next to the player.
        this.spawnDroppedStack({ itemId: drop.itemId, count: drop.count - stored });
        this.notify('Inventory full — some drops fell on the ground');
      }
    }

    for (const mob of this.mobs) {
      if (!mob.isAlive) continue;
      const bounds = mob.getBounds();
      const cell: Box3 = { minX: x, minY: y, minZ: z, maxX: x + 1, maxY: y + 1, maxZ: z + 1 };
      if (
        bounds.minX < cell.maxX && bounds.maxX > cell.minX &&
        bounds.minY < cell.maxY && bounds.maxY > cell.minY &&
        bounds.minZ < cell.maxZ && bounds.maxZ > cell.minZ
      ) {
        const killed = mob.applyDamage(MOB_HIT_DAMAGE);
        mob.applyImpulse(x + 0.5 - mob.body.position.x, z + 0.5 - mob.body.position.z, KNOCKBACK_STRENGTH);
        if (killed) {
          this.grantMobLoot(mob);
          this.respawnMobLater(mob);
        }
      }
    }
    this.refreshHud();
  }

  /**
   * What a killed mob leaves behind.
   *
   * The missing half of the loop. Without it, mining feeds the crafting table but
   * fighting does not, so the only progression in the slice is "hit a tree
   * forever" — the half a reviewer is least likely to notice is missing, because
   * nothing looks broken.
   *
   * The drop is a physical stack at the mob's position, not an instant grant. That
   * is the Minecraft rule and it also solves the "inventory full" case for free:
   * a full bag leaves the loot lying there, and the player picks it up after they
   * have room instead of losing it.
   */
  private grantMobLoot(mob: VoxelMob): void {
    const drop = this.rollMobDrop();
    if (!drop) return;

    // Spawn it where the mob stood, not in the bag, and let the existing pickup
    // path decide whether the player can actually take it.
    this.spawnDroppedStackAt(
      { itemId: drop.itemId, count: drop.count },
      mob.body.position.x,
      mob.body.position.y + 0.4,
      mob.body.position.z,
    );
  }

  /**
   * The mob drop table.
   *
   * Weighted, and the weights are what make a kill worth something — and what
   * keep the progression honest. The first version of this table handed out
   * diamonds 45% of the time, which meant a diamond pickaxe after two kills and
   * skipped the wood → stone → iron → diamond ladder the whole slice exists to
   * demonstrate. Mining is the primary diamond source and gates it behind depth;
   * a mob kill may only ever be the lucky shortcut.
   *
   * `rollMobRandom` is a SEPARATE stream from the block drops. Sharing one LCG
   * meant that the order you mined in changed the loot the next mob dropped, and
   * "the same seed yields the same world" stopped being true.
   */
  private rollMobDrop(): { itemId: ItemId; count: number } | null {
    const roll = this.rollMobRandom();
    // 8% nothing, so a kill is not guaranteed to pay out and the table stays a
    // table rather than a flat tax.
    if (roll < 0.08) return null;
    if (roll < 0.48) return { itemId: ITEM.COAL, count: 1 + (this.rollMobRandom() < 0.4 ? 1 : 0) };
    if (roll < 0.80) return { itemId: ITEM.IRON_INGOT, count: 1 + (this.rollMobRandom() < 0.3 ? 1 : 0) };
    if (roll < 0.95) return { itemId: ITEM.STICK, count: 2 };
    return { itemId: ITEM.DIAMOND, count: 1 };
  }

  private respawnMobLater(mob: VoxelMob): void {
    this.respawnQueue.push({ mob, delay: 6 });
  }

  /**
   * Eats the best food in the bag and heals through the engine's HealthSystem.
   *
   * Two things make this more than a `+5 HP` line:
   *
   *  - The HEAL goes through the engine, not through a counter. The slice has no
   *    HP of its own any more, so it cannot heal "itself"; it asks the
   *    established system to, which is also what the engine HUD then shows.
   *  - The food is only consumed if the heal actually landed. `heal` returns what
   *    it really restored, so "do not waste an apple at full health" falls out of
   *    the return value rather than out of a duplicated health check.
   */
  private eatBestFood(): void {
    const health = this.healthSystem;
    const playerId = this.localPlayerId();
    if (!health || !playerId) {
      this.notify('No health system — cannot eat');
      return;
    }

    let bestIndex = -1;
    let bestNutrition = 0;
    for (let index = 0; index < this.inventory.size; index++) {
      const stack = this.inventory.getSlot(index);
      if (!stack) continue;
      const nutrition = getItemDef(stack.itemId)?.nutrition ?? 0;
      if (nutrition > bestNutrition) {
        bestNutrition = nutrition;
        bestIndex = index;
      }
    }
    if (bestIndex < 0) {
      this.notify('Nothing to eat');
      return;
    }

    const maxHp = health.getMaxHp(playerId);
    if (!Number.isFinite(maxHp) || maxHp <= 0) {
      this.notify('No health record for this player');
      return;
    }

    // Heal FIRST, then decide whether the food was worth it.
    //
    // `heal` clamps to maxHp and returns what it really restored, so healing
    // before consuming is what makes "do not waste an apple at full health" fall
    // out for free — a duplicated health check ahead of this meant a player one
    // hit from full ate the food and got nothing, which reads as a dead key.
    //
    // `maxHp <= 0` is guarded above, so this cannot be `0 * fraction` for an
    // unregistered player.
    const healed = health.heal(playerId, maxHp * (bestNutrition / 20));
    if (healed <= 0) {
      this.notify('Already at full health');
      return;
    }

    const eatenId = this.inventory.getSlot(bestIndex)?.itemId ?? ITEM.APPLE;
    this.inventory.consumeAt(bestIndex, 1);
    this.notify(`Ate ${itemLabel(eatenId)} — +${Math.round(healed)} HP`);
    this.refreshHud();
  }

  private updateRespawns(dt: number): void {
    for (let i = this.respawnQueue.length - 1; i >= 0; i--) {
      const entry = this.respawnQueue[i];
      entry.delay -= dt;
      if (entry.delay > 0) continue;
      this.respawnQueue.splice(i, 1);
      this.recycleMob(entry.mob);
    }
  }

  private recycleMob(mob: VoxelMob): void {
    // Seeded, like every other roll in this file. `Math.random()` here was the one
    // place that bypassed both LCG streams, so a respawn position was the only
    // part of a seeded session that would not repeat.
    const angle = this.rollMobRandom() * Math.PI * 2;
    const radius = 12 + this.rollMobRandom() * 10;
    const x = Math.floor(this.world.spawn.x + Math.cos(angle) * radius);
    const z = Math.floor(this.world.spawn.z + Math.sin(angle) * radius);
    const y = this.world.heightAt(x, z) + 1;
    if (y < 1) return;
    mob.revive({ x: x + 0.5, y, z: z + 0.5 });
  }

  private placeBlock(): void {
    const target = this.target;
    if (!target) return;
    if (this.toolIndex !== BLOCK_SPAWNER_TOOL) return;

    const blockToPlace = this.selectedBlock();
    const cell = this.world.getPlacementCell(target);
    if (!this.world.canPlaceAt(cell.x, cell.y, cell.z, this.getBodyBoxes())) return;
    if (!this.world.setBlock(cell.x, cell.y, cell.z, blockToPlace)) return;

    this.breakProgress = 0;
    this.breakTargetKey = '';
  }

  /** The block the placement tool currently spawns. */
  selectedBlock(): BlockId {
    return this.placeableBlocks[this.placeableIndex] ?? BLOCK.STONE;
  }

  selectedBlockIndex(): number {
    return this.placeableIndex;
  }

  blockLabel(blockId: BlockId): string {
    return getBlockDef(blockId).label;
  }

  /**
   * Cycles the block inside the placement tool.
   *
   * Wraps in both directions, and never leaves the tool in a state where the
   * arrows do nothing: with a single placeable block the index clamps instead of
   * spinning, which would look broken.
   */
  cycleBlock(delta: number): void {
    const count = this.placeableBlocks.length;
    if (count <= 1) return;
    this.placeableIndex = (this.placeableIndex + delta + count) % count;
    this.refreshHud();
  }

  /** Adds a block type to the placement tool, e.g. right after crafting it. */
  registerPlaceableBlock(blockId: BlockId): boolean {
    if (this.placeableBlocks.includes(blockId)) return false;
    this.placeableBlocks.push(blockId);
    return true;
  }

  /**
   * The stack on the ground.
   *
   * A full inventory must not silently destroy minerals, so the overflow becomes
   * a pickup the player can walk over. It is deliberately a plain group in the
   * slice's own group — no engine entity, nothing networked.
   */
  private spawnDroppedStack(stack: ItemStack): void {
    this.spawnDroppedStackAt(
      stack,
      this.player.position.x,
      this.player.position.y + 0.6,
      this.player.position.z,
    );
  }

  private spawnDroppedStackAt(stack: ItemStack, x: number, y: number, z: number): void {
    const def = getItemDef(stack.itemId);
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.32, 0.32, 0.32),
      new THREE.MeshLambertMaterial({ color: def?.color ?? 0xffffff }),
    );
    mesh.position.set(x, y, z);
    mesh.name = 'voxel_drop';
    mesh.userData.stack = { ...stack };
    this.group.add(mesh);
    this.groundDrops.push(mesh);
  }

  private readonly groundDrops: THREE.Mesh[] = [];

  /** How long a drop may lie on the ground, in seconds. */
  private static readonly DROP_LIFETIME = 300;

  private removeDropAt(index: number): void {
    const mesh = this.groundDrops[index];
    this.groundDrops.splice(index, 1);
    this.group.remove(mesh);
    mesh.geometry.dispose();
    // The material is per-drop, so the geometry alone leaks one shader object per
    // pickup for the rest of the session.
    (mesh.material as THREE.Material).dispose();
  }

  /** Walks drops into the player and picks them up. */
  private updateGroundDrops(dt: number): void {
    for (let i = this.groundDrops.length - 1; i >= 0; i--) {
      const mesh = this.groundDrops[i];
      mesh.rotation.y += dt * 1.4;
      mesh.position.y -= dt * 0.4;

      // Despawn, so a full inventory or a player who walks away cannot leave a
      // trail of meshes growing forever.
      const age = (mesh.userData.age as number | undefined) ?? 0;
      const age2 = age + dt;
      mesh.userData.age = age2;
      if (age2 > MinecraftSliceRuntime.DROP_LIFETIME) {
        this.removeDropAt(i);
        continue;
      }

      const stack = mesh.userData.stack as ItemStack;
      const dx = this.player.position.x - mesh.position.x;
      const dy = this.player.position.y + 0.9 - mesh.position.y;
      const dz = this.player.position.z - mesh.position.z;
      const distance = Math.hypot(dx, dy, dz);

      if (distance < 1.6) {
        const stored = this.inventory.add(stack.itemId, stack.count);
        if (stored >= stack.count) {
          this.removeDropAt(i);
          continue;
        }
        stack.count -= stored;
        mesh.userData.stack = { ...stack };
      }

      // `heightAt` is the index of the topmost SOLID block, so the surface the
      // item rests on is one above it. Clamping to `heightAt` itself buried the
      // cube inside the ground: invisible, and — because the pickup test measures
      // from the player's chest — far enough below that no standing position
      // could ever reach it. Half the box height keeps it sitting on the surface.
      const surface = this.world.heightAt(mesh.position.x, mesh.position.z) + 1;
      if (mesh.position.y < surface + 0.16) {
        mesh.position.y = surface + 0.16;
      }
    }
  }

  private getBodyBoxes(): Box3[] {
    const boxes: Box3[] = [
      boxFromBody(this.player.position, this.player.width, this.player.height),
    ];
    for (const mob of this.mobs) {
      if (mob.isAlive) boxes.push(mob.getBounds());
    }
    return boxes;
  }

  // ─── Mobs ─────────────────────────────────────────────────────────────────

  private updateMobs(dt: number): void {
    this.updateRespawns(dt);

    const target = this.alive
      ? { x: this.player.position.x, y: this.player.position.y, z: this.player.position.z }
      : null;

    for (const mob of this.mobs) {
      if (!mob.isAlive) continue;
      const hit = mob.update(dt, target, this.alive);
      if (hit) this.damagePlayer(mob.damage, mob.body.position);
    }
  }

  /**
   * Applies mob damage through the engine's HealthSystem.
   *
   * `applyDamage` respects invulnerability and refuses to damage a dead player,
   * so it also decides when the death callback fires — the slice never writes an
   * HP value here, it never had one.
   */
  private damagePlayer(amount: number, from: { x: number; z: number }): void {
    const health = this.healthSystem;
    const id = this.localPlayerId();
    if (health && id) {
      const applied = health.applyDamage(id, { amount, type: 'generic' });
      // `applyDamage` returns 0 for an unknown id, a dead player, or an
      // invulnerable one. The first two mean the slice is not actually connected
      // to the player's health, and that must not be a silent no-op.
      if (applied === 0 && health.getHp(id) <= 0 && this.alive) {
        this.warnHealthOnce(id);
      }
    }

    // Knockback stays here: it moves the voxel body, which is the slice's to
    // move. The health system has no opinion about it.
    if (!this.alive) return;
    const dx = this.player.position.x - from.x;
    const dz = this.player.position.z - from.z;
    const length = Math.hypot(dx, dz) || 1;
    this.player.velocity.x += (dx / length) * 4.5;
    this.player.velocity.z += (dz / length) * 4.5;
    if (this.player.onGround) {
      this.player.velocity.y = 3.4;
      this.player.onGround = false;
    }
  }

  private healthWarned = false;

  private warnHealthOnce(id: string): void {
    if (this.healthWarned) return;
    this.healthWarned = true;
    console.warn(
      `[MinecraftSlice] Damage on "${id}" had no effect (HealthSystem.getHp = `
      + `${this.healthSystem?.getHp(id) ?? 'n/a'}). The slice is fighting a player id the `
      + 'engine did not register — the player would be invulnerable.',
    );
    this.notify('Damage has no effect — player id mismatch');
  }

  private respawnPlayer(): void {
    this.alive = true;
    this.respawnTimer = 0;

    const stand = this.pickRespawnStand();
    this.movePlayerTo(stand);
    this.breakProgress = 0;
    this.breakTargetKey = '';

    // Put the engine's player back on its feet. `revive` needs the component to
    // be registered as revivable (it is, for the local player) and returns false
    // otherwise — hence the branch, so a silent failure is not mistaken for a
    // successful respawn.
    const health = this.healthSystem;
    const id = this.localPlayerId();
    if (health && id) {
      const revived = health.revive(id, 1);
      if (!revived) {
        console.warn('[MinecraftSlice] HealthSystem.revive() refused — the player stays dead until the engine respawns.');
      }
    }
    // The engine's offline death handler leaves stale input held down.
    Engine.getPlayController()?.reset();

    // The engine owns the camera again the moment we stop writing it, and its
    // player is still standing wherever the freeplay spawn put it. Without this
    // the first frame after a respawn renders the flat map, which is what made
    // the respawn look like it had dropped the player under the world.
    this.resolveCamera();
    this.snapCameraToPlayer();
    this.refreshHud();
  }

  /**
   * Moves the voxel body onto a stand, guaranteeing it is not inside a block.
   *
   * The stand comes from `isSafeStand`, which is a height heuristic. This is the
   * invariant behind it: whatever the heuristic decided, the body never ends up
   * buried. The search climbs to the top of the world, so it is bounded by the
   * data rather than by a guess — `isSolidAt` reports air above the build limit,
   * so a free cell always exists. Anything beyond a two-block lift means the
   * terrain and the heuristic disagree, and that is worth seeing in a log.
   */
  private movePlayerTo(stand: SafeStand): void {
    const x = stand.x + 0.5;
    const z = stand.z + 0.5;
    let y = stand.y;

    for (let lift = 0; lift <= CHUNK_HEIGHT; lift++) {
      const probe = { x, y: y + lift, z };
      if (!this.world.isBoxSolid(boxFromBody(probe, this.player.width, this.player.height))) {
        if (lift > 2) {
          console.warn(
            `[MinecraftSlice] Stand ${stand.x}/${stand.y}/${stand.z} was solid; `
            + `lifted the player ${lift} blocks to ${y + lift}.`,
          );
        }
        y += lift;
        break;
      }
      if (lift === CHUNK_HEIGHT) {
        // Unreachable: above CHUNK_HEIGHT the world is air by definition.
        console.error('[MinecraftSlice] No free cell above the stand — leaving the body where it was.');
      }
    }

    this.player.position.x = x;
    this.player.position.y = y;
    this.player.position.z = z;
    this.player.velocity.x = 0;
    this.player.velocity.y = 0;
    this.player.velocity.z = 0;
  }

  /**
   * Respawn point: a safe stand, as far from the living mobs as the map allows.
   *
   * Reusing the death position is the bug this replaces — you wake up inside the
   * mob that killed you, or at the bottom of the hole you died in. The world
   * supplies the safe columns; the mob distance is a rule only the runtime knows.
   */
  private pickRespawnStand(): SafeStand {
    const deathX = Math.floor(this.player.position.x);
    const deathZ = Math.floor(this.player.position.z);

    const candidates = this.world.findSafeStands(deathX, deathZ, RESPAWN_SEARCH_RADIUS);
    if (candidates.length === 0) {
      // Nothing qualifies nearby. The home spawn is a flat plateau by
      // construction, so it is the last thing that can fail.
      return { x: Math.floor(this.world.spawn.x), y: this.world.spawn.y, z: Math.floor(this.world.spawn.z) };
    }

    const clear = candidates.filter((stand) => this.mobDistanceSq(stand) >= RESPAWN_MIN_MOB_DISTANCE ** 2);
    return clear[0] ?? candidates[candidates.length - 1];
  }

  private mobDistanceSq(stand: SafeStand): number {
    let nearest = Number.POSITIVE_INFINITY;
    for (const mob of this.mobs) {
      if (!mob.isAlive) continue;
      const dx = mob.body.position.x - (stand.x + 0.5);
      const dz = mob.body.position.z - (stand.z + 0.5);
      nearest = Math.min(nearest, dx * dx + dz * dz);
    }
    return nearest;
  }

  // ─── HUD ─────────────────────────────────────────────────────────────────

  private installHud(): void {
    if (typeof document === 'undefined' || !document.body) return;

    const root = document.createElement('div');
    root.id = 'minecraft-slice-hud';
    root.style.cssText = [
      'position:fixed',
      'inset:0',
      'pointer-events:none',
      // Above the canvas and the gameplay HUD, below the engine's own overlays
      // (the viewport context menu sits at 9999). The opacity fade below covers
      // the rest: while the pointer is unlocked the engine owns the screen.
      'z-index:900',
      'font-family:ui-monospace,SFMono-Regular,Menlo,monospace',
      'color:#f4f4f4',
      'text-shadow:0 1px 2px rgba(0,0,0,.85)',
      'transition:opacity .18s linear',
      'display:none',
    ].join(';');

    // No crosshair and no health bar on purpose, and for the same reason: the
    // engine's gameplay HUD already draws both in play mode. Two crosshairs sit
    // on the same pixel, and two health bars is exactly the "which one is real?"
    // question that came up when the slice still had its own HP counter.
    //
    // Neither can be switched off from here. `EngineController.setHudMode` is
    // last-writer-wins and `syncRuntimeMode` re-applies the HUD on every state
    // transition, so a 'hidden' request is reverted by the next P toggle. The
    // established display is the one that stays. The block highlight is the
    // slice's own aiming feedback and is unambiguous.
    //
    // Built hidden. `installMinecraftSlice` is callable from the console while the
    // main menu is up, and an element that starts visible paints the slice's tool
    // slot over the front end until the first `refreshHud()` — `update()` is what
    // calls that, and the shim is the only thing that does.

    // One tool slot, not a hotbar row. The engine toolbar stays the only bar on
    // screen; this is the slice's single "object weapon" slot, in the same spirit
    // as the physgun slot: you select it, and the arrows change what it spawns.
    const toolSlot = document.createElement('div');
    toolSlot.id = 'minecraft-slice-tool';
    toolSlot.style.cssText = [
      'position:absolute',
      'left:50%',
      'bottom:20px',
      'transform:translateX(-50%)',
      'min-width:150px',
      'padding:6px 14px 7px',
      'display:flex',
      'flex-direction:column',
      'align-items:center',
      'gap:3px',
      'background:rgba(0,0,0,.5)',
      'border:2px solid #f4f4f4',
      'border-radius:4px',
      'box-sizing:border-box',
    ].join(';');

    const toolName = document.createElement('div');
    toolName.style.cssText = 'font-size:9px;letter-spacing:2px;opacity:.7;';
    toolName.textContent = 'BLOCK SPAWNER';

    const toolBlock = document.createElement('div');
    toolBlock.style.cssText = 'display:flex;align-items:center;gap:8px;font-size:13px;';

    const swatch = document.createElement('div');
    swatch.style.cssText = 'width:24px;height:24px;border:1px solid rgba(0,0,0,.6);';

    const blockName = document.createElement('div');
    blockName.style.cssText = 'font-size:12px;line-height:1;';

    const arrows = document.createElement('div');
    arrows.style.cssText = 'font-size:9px;opacity:.55;line-height:1;';
    arrows.textContent = '◀ ▶ change block';

    toolBlock.appendChild(swatch);
    toolBlock.appendChild(blockName);
    toolSlot.appendChild(toolName);
    toolSlot.appendChild(toolBlock);
    toolSlot.appendChild(arrows);
    root.appendChild(toolSlot);
    this.hudToolSlot = toolSlot;
    this.hudToolSwatch = swatch;
    this.hudToolBlockName = blockName;

    // The engine's HUD owns the bottom corners (health, ammo) and stacks them
    // 46px apart, so the slice's corner text sits above that stack. The bottom
    // CENTRE is free — PanelAnchor has no bottomCenter — which is where the tool
    // slot and the health bar live.
    const info = document.createElement('div');
    info.style.cssText = 'position:absolute;left:16px;bottom:124px;font-size:11px;line-height:1.5;opacity:.9;';
    root.appendChild(info);

    const hint = document.createElement('div');
    hint.style.cssText = 'position:absolute;right:16px;bottom:124px;font-size:11px;line-height:1.5;text-align:right;opacity:.75;';
    hint.textContent = 'LMB minen · RMB platzieren · ◀ ▶ Block wechseln · F essen · E crafting · WASD · Space · Shift sprinten';
    root.appendChild(hint);

    const toast = document.createElement('div');
    toast.style.cssText = [
      'position:absolute',
      'left:50%',
      'top:12%',
      'transform:translateX(-50%)',
      'padding:6px 12px',
      'background:rgba(0,0,0,.72)',
      'border:1px solid rgba(255,255,255,.22)',
      'border-radius:4px',
      'font-size:12px',
      'opacity:0',
      'transition:opacity .2s linear',
    ].join(';');
    root.appendChild(toast);

    document.body.appendChild(root);
    this.hud = root;
    this.hudInfo = info;
    this.toastEl = toast;
    this.installCraftPanel();
  }

  /** Short status line, e.g. a wrong tool or a full inventory. */
  private notify(message: string, seconds = 2.4): void {
    if (!this.toastEl) return;
    this.toastEl.textContent = message;
    this.toastEl.style.opacity = '1';
    this.toastTimer = seconds;
  }

  private updateToast(dt: number): void {
    if (this.toastTimer <= 0) return;
    this.toastTimer -= dt;
    if (this.toastTimer <= 0 && this.toastEl) {
      this.toastEl.style.opacity = '0';
    }
  }

  // ─── Crafting panel ──────────────────────────────────────────────────────

  /**
   * The crafting screen: a 3x3 grid, the result, and the inventory below.
   *
   * Interaction is click-based rather than drag-based on purpose. A craft panel
   * that works with a single click per cell is testable by hand, works while the
   * pointer lock is off, and needs no cursor-management code — the thing that
   * actually breaks in a panel like this.
   */
  private installCraftPanel(): void {
    if (typeof document === 'undefined' || !document.body) return;

    const panel = document.createElement('div');
    panel.id = 'minecraft-slice-craft';
    panel.style.cssText = [
      'position:fixed',
      'inset:0',
      'display:none',
      'align-items:center',
      'justify-content:center',
      'background:rgba(0,0,0,.55)',
      // Above the HUD (900) so the panel is not dimmed by the pointer-lock fade,
      // below the engine's own menus (zMenu + 50).
      'z-index:950',
      'font-family:ui-monospace,SFMono-Regular,Menlo,monospace',
      'color:#f4f4f4',
    ].join(';');

    const window_ = document.createElement('div');
    window_.style.cssText = [
      'display:flex',
      'flex-direction:column',
      'gap:12px',
      'padding:18px',
      'background:rgba(14,14,16,.96)',
      'border:1px solid rgba(255,255,255,.22)',
      'border-radius:6px',
      'box-shadow:0 10px 40px rgba(0,0,0,.8)',
    ].join(';');

    const title = document.createElement('div');
    title.textContent = 'CRAFTING  ·  E schließt';
    title.style.cssText = 'font-size:12px;letter-spacing:2px;opacity:.8;';
    window_.appendChild(title);

    // Grid + result, side by side — the D2 arrangement the colleague asked for,
    // applied to the slice's own panel.
    const top = document.createElement('div');
    top.style.cssText = 'display:flex;align-items:center;gap:16px;';

    const grid = document.createElement('div');
    grid.style.cssText = 'display:grid;grid-template-columns:repeat(3,48px);gap:4px;';
    for (let y = 0; y < 3; y++) {
      for (let x = 0; x < 3; x++) {
        const cell = document.createElement('div');
        cell.className = 'mcs-craft-cell';
        cell.style.cssText = CRAFT_CELL_STYLE;
        cell.addEventListener('mousedown', (event) => {
          if (!this.craftCellClickable()) return;
          event.preventDefault();
          this.onCraftGridClick(y * 3 + x);
        });
        grid.appendChild(cell);
        this.craftGridCells.push(cell);
      }
    }
    top.appendChild(grid);

    const arrow = document.createElement('div');
    arrow.textContent = '→';
    arrow.style.cssText = 'font-size:20px;opacity:.6;';
    top.appendChild(arrow);

    const result = document.createElement('div');
    result.style.cssText = `${CRAFT_CELL_STYLE};width:56px;height:56px;`;
    result.addEventListener('mousedown', (event) => {
      if (!this.craftCellClickable()) return;
      event.preventDefault();
      this.onCraftResultClick();
    });
    top.appendChild(result);
    this.craftResultEl = result;
    window_.appendChild(top);

    const label = document.createElement('div');
    label.textContent = 'INVENTORY';
    label.style.cssText = 'font-size:10px;letter-spacing:2px;opacity:.6;';
    window_.appendChild(label);

    const bag = document.createElement('div');
    bag.style.cssText = 'display:grid;grid-template-columns:repeat(9,48px);gap:4px;';
    for (let index = 0; index < this.inventory.size; index++) {
      const cell = document.createElement('div');
      cell.style.cssText = CRAFT_CELL_STYLE;
      cell.addEventListener('mousedown', (event) => {
        if (!this.craftCellClickable()) return;
        event.preventDefault();
        this.onInventoryClick(index);
      });
      bag.appendChild(cell);
      this.craftInventoryCells.push(cell);
    }
    window_.appendChild(bag);

    const hint = document.createElement('div');
    hint.style.cssText = 'font-size:10px;opacity:.6;';
    hint.textContent = 'Klick auf Raster = Item aufnehmen/ablegen · Klick auf Ergebnis = craften';
    window_.appendChild(hint);
    this.craftHintEl = hint;

    panel.appendChild(window_);
    document.body.appendChild(panel);
    this.craftPanel = panel;
  }

  private toggleCraftPanel(): void {
    this.craftOpen = !this.craftOpen;
    if (!this.craftOpen) {
      this.closeCraftPanel();
      return;
    }
    if (this.craftPanel) {
      this.craftPanel.style.display = 'flex';
    }
    // A panel that swallows clicks must not also aim the camera.
    if (document.pointerLockElement !== null) {
      document.exitPointerLock();
    }
    this.breaking = false;
    this.breakProgress = 0;
    this.craftDirty = true;
    this.refreshCraftPanel();
  }

  /**
   * Closes the panel and puts everything back.
   *
   * The cursor goes back to the bag, the grid is emptied, AND the element is
   * hidden — this method is what `update()` calls when the session ends, so it has
   * to do the hiding itself. A close that only flipped the flag would leave a
   * `position:fixed; inset:0` dark modal stranded over whatever mode the player
   * switched to, swallowing every click.
   */
  private closeCraftPanel(): void {
    this.craftOpen = false;
    this.returnCursorToInventory();
    this.craftGrid = emptyGrid(3, 3);
    if (this.craftPanel) this.craftPanel.style.display = 'none';
    this.breaking = false;
    this.breakProgress = 0;
    this.breakTargetKey = '';
    this.craftDirty = true;
  }

  /**
   * Whether a click on the craft panel should do anything.
   *
   * The panel being `display: none` is the primary defence, and this is the
   * second one. A stranded panel is a `position: fixed; inset: 0` modal: one
   * stray click would mutate the grid, the cursor and the inventory, and
   * `event.preventDefault()` would eat a click meant for whatever is underneath.
   */
  private craftCellClickable(): boolean {
    if (this.disposed || !this.craftOpen) return false;
    return this.isPlayerActive();
  }

  /**
   * Grid cell click.
   *
   * The grid holds ONE item per cell, so moving a stack in means the remainder
   * has to go somewhere. It stays on the cursor — that is the only place a
   * partial stack can live in this design, and putting it anywhere else is how
   * 63 planks end up deleted.
   */
  private onCraftGridClick(index: number): void {
    const y = Math.floor(index / 3);
    const x = index % 3;
    const cell = this.craftGrid[y][x];
    const cursor = this.craftCursor;

    if (cursor) {
      if (cell === null) {
        this.craftGrid[y][x] = cursor.itemId;
        const rest = cursor.count - 1;
        this.craftCursor = rest > 0 ? { itemId: cursor.itemId, count: rest } : null;
      } else if (cell === cursor.itemId) {
        // Cell already holds this item and the grid cannot stack. Swap is a
        // no-op, so keep the cursor rather than destroying the stack.
      } else {
        // Different items: put ours in the cell and take what was there.
        this.craftGrid[y][x] = cursor.itemId;
        this.craftCursor = { itemId: cell, count: 1 };
      }
    } else if (cell !== null) {
      this.craftGrid[y][x] = null;
      this.craftCursor = { itemId: cell, count: 1 };
    }

    this.craftDirty = true;
    this.refreshCraftPanel();
  }

  /**
   * Anything still on the cursor goes back to the bag.
   *
   * Called when the panel closes and on dispose. Without it, closing the panel
   * with a stack on the cursor deletes it — the cursor is UI state, not storage.
   */
  private returnCursorToInventory(): void {
    if (!this.craftCursor) return;
    const stored = this.inventory.add(this.craftCursor.itemId, this.craftCursor.count);
    if (stored < this.craftCursor.count) {
      this.spawnDroppedStack({
        itemId: this.craftCursor.itemId,
        count: this.craftCursor.count - stored,
      });
    }
    this.craftCursor = null;
  }

  private onInventoryClick(index: number): void {
    const slot = this.inventory.getSlot(index);
    if (this.craftCursor) {
      this.craftCursor = this.inventory.mergeAt(index, this.craftCursor);
    } else if (slot) {
      this.inventory.setSlot(index, null);
      this.craftCursor = slot;
    }
    this.craftDirty = true;
    this.refreshCraftPanel();
  }

  private onCraftResultClick(): void {
    const preview = previewCraft(this.craftGrid);
    if (!preview) {
      this.notify('No recipe for that layout');
      return;
    }
    const applied = applyCraft(this.craftGrid);
    if (!applied) return;

    // The result goes to the inventory, and anything that does not fit stays on
    // the grid as a stack rather than vanishing.
    const stored = this.inventory.add(applied.result, applied.count);
    const leftover = applied.count - stored;
    this.craftGrid = emptyGrid(3, 3);
    if (leftover > 0) {
      // The bag is full. The result stays on the cursor so the player can place
      // it by hand, and the message states the real remainder instead of "1x".
      this.craftCursor = { itemId: applied.result, count: leftover };
      this.notify(`Inventory full — ${leftover}x ${itemLabel(applied.result)} on the cursor`);
    } else {
      this.notify(`Crafted ${applied.count}x ${itemLabel(applied.result)}`);
    }

    // A crafted block joins the placement tool's cycle, so the arrow keys can
    // reach it. That is the whole point of crafting bricks and glass.
    const block = heldPlaceBlock(applied.result);
    if (block !== null && this.registerPlaceableBlock(block)) {
      this.notify(`${itemLabel(applied.result)} added to the block spawner`);
    }
    this.craftDirty = true;
    this.refreshCraftPanel();
    this.refreshHud();
  }

  private refreshCraftPanel(): void {
    // Only when something changed. The panel is not rebuilt per frame: 36 cells
    // of DOM churn at 60 Hz is a garbage-collection problem for a static screen.
    if (!this.craftDirty) return;
    this.craftDirty = false;

    this.craftGridCells.forEach((cell, index) => {
      const itemId = this.craftGrid[Math.floor(index / 3)][index % 3];
      renderItemCell(cell, itemId);
    });

    this.craftInventoryCells.forEach((cell, index) => {
      const slot = this.inventory.getSlot(index);
      renderItemCell(cell, slot?.itemId ?? null, slot?.count);
    });

    const match = previewCraft(this.craftGrid);
    if (this.craftResultEl) {
      // `previewCraft` returns `{ match, consumed }` — the result id and count
      // live on `match`, one level in.
      renderItemCell(this.craftResultEl, match?.match.result ?? null, match?.match.count);
    }
    if (this.craftHintEl && this.craftCursor) {
      this.craftHintEl.textContent = `Holding ${this.craftCursor.count}x ${itemLabel(this.craftCursor.itemId)} — click a cell to place it`;
    } else if (this.craftHintEl) {
      this.craftHintEl.textContent = 'Click a grid cell to take/place an item · click the result to craft';
    }
  }

  private refreshHud(): void {
    if (!this.hud) return;

    // The HUD belongs to a PLAY session, not to the slice.
    //
    // `display: none` outside one, not a dimmed version of it: the whole point of
    // the auto-exit is that leaving play tears the slice down, but the uninstall
    // is delayed by its grace period, and for those seconds this element would
    // otherwise sit on top of the main menu or over the frontier's own HUD. The
    // gate and the element hiding are the same predicate, so they cannot drift.
    const active = this.isPlayerActive();
    this.hud.style.display = active ? 'block' : 'none';
    if (this.craftPanel) {
      this.craftPanel.style.display = this.craftOpen && active ? 'flex' : 'none';
    }
    if (!active) return;

    // Mouse input needs the pointer lock anyway, so an unlocked pointer means
    // the engine has the screen (menu, pause, focus lost). Dim rather than hide:
    // the tool slot stays readable while a menu is open.
    this.hud.style.opacity = this.isPointerLocked() ? '1' : '0.28';

    const selected = this.selectedBlock();
    if (this.hudToolSlot) {
      this.hudToolSlot.style.borderColor = this.isBlockSpawnerSelected() ? '#f4f4f4' : 'rgba(255,255,255,.25)';
      this.hudToolSlot.style.opacity = this.isBlockSpawnerSelected() ? '1' : '0.6';
    }
    if (this.hudToolSwatch) {
      this.hudToolSwatch.style.background = hexCss(getBlockDef(selected).colorSide);
    }
    if (this.hudToolBlockName) {
      this.hudToolBlockName.textContent = `${getBlockDef(selected).label}  (${this.placeableIndex + 1}/${this.placeableBlocks.length})`;
    }

    if (this.hudInfo) {
      const stats = this.renderer.getStats();
      this.hudInfo.textContent = [
        `slice seed ${this.world.seed}`,
        `pos ${this.player.position.x.toFixed(1)} / ${this.player.position.y.toFixed(1)} / ${this.player.position.z.toFixed(1)}`,
        `mobs ${this.mobs.filter((mob) => mob.isAlive).length}`,
        `tool ${this.isBlockSpawnerSelected() ? 'Block Spawner' : '—'} · block ${getBlockDef(selected).label}`,
        `chunks ${stats.chunkMeshes} · ${stats.triangles} tris · ${stats.pendingChunks} pending`,
        this.alive ? '' : 'respawning…',
        this.breakBlockedBy !== 'none' ? `needs a ${this.breakBlockedBy}` : '',
        getCamera() === this.camera ? '' : 'camera rebound — re-acquiring',
        this.group.parent === getScene() ? '' : 'world detached from scene',
        this.frameErrors > 0 ? `frame errors: ${this.frameErrors} (${this.lastFrameError})` : '',
      ].filter(Boolean).join('\n');
      this.hudInfo.style.whiteSpace = 'pre';
    }
  }

  /**
   * Records a per-frame failure. Called by the engine shim, which swallows the
   * error so that one bad frame cannot get the slice disabled for the session.
   */
  noteFrameError(error: unknown): void {
    if (!error) {
      this.frameErrors = 0;
      this.lastFrameError = null;
      return;
    }
    this.frameErrors++;
    this.lastFrameError = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    if (this.frameErrors === 1) {
      console.error(
        `[MinecraftSlice] Frame ${this.frameCount} failed; continuing. `
        + 'The slice stays registered, so this is recoverable — getDiagnostics() '
        + `reports ${this.frameErrors} error(s), last: ${this.lastFrameError}`,
        error,
      );
    }
  }

  // ─── Diagnostics ─────────────────────────────────────────────────────────

  getDiagnostics(): Record<string, unknown> {
    return {
      active: !this.disposed,
      playerActive: this.isPlayerActive(),
      frames: this.frameCount,
      /**
       * The three numbers that answer "why am I standing on the flat map?":
       * cameraWrites stays 0 => the slice never had the rendered camera,
       * playerActive false => it is holding back on purpose, and
       * frameErrors > 0 names the frame that threw.
       */
      camera: {
        writes: this.cameraWrites,
        swaps: this.cameraSwaps,
        isRenderedCamera: getCamera() === this.camera,
        position: {
          x: Number(this.camera.position.x.toFixed(3)),
          y: Number(this.camera.position.y.toFixed(3)),
          z: Number(this.camera.position.z.toFixed(3)),
        },
      },
      scene: { swaps: this.sceneSwaps, attached: this.group.parent === getScene() },
      frameErrors: this.frameErrors,
      lastFrameError: this.lastFrameError,
      seed: this.world.seed,
      spawn: { ...this.world.spawn },
      player: {
        position: { ...this.player.position },
        onGround: this.player.onGround,
        inLiquid: this.player.inLiquid,
        alive: this.alive,
      },
      health: {
        // All engine-owned; the slice stores no HP of its own.
        system: this.healthSystem ? 'engine' : 'missing',
        playerId: this.localPlayerId(),
        hp: this.playerHp(),
      },
      mobs: this.mobs.map((mob) => ({
        alive: mob.isAlive,
        health: Number(mob.healthFraction.toFixed(2)),
        position: { ...mob.body.position },
      })),
      target: this.target
        ? { x: this.target.x, y: this.target.y, z: this.target.z, block: this.target.block }
        : null,
      tool: {
        index: this.toolIndex,
        blockSpawnerSelected: this.isBlockSpawnerSelected(),
        block: this.selectedBlock(),
        blockIndex: this.placeableIndex,
        placeableBlocks: this.placeableBlocks.length,
      },
      inventory: {
        size: this.inventory.size,
        items: this.inventory.usedSlotCount,
        cursor: this.craftCursor ? { ...this.craftCursor } : null,
        craftOpen: this.craftOpen,
      },
      renderer: this.renderer.getStats(),
      chunksFlushedLastFrame: this.lastFlushCount,
    };
  }

  /** Console helper: `__minecraftSlice().teleport(x, y, z)`. */
  teleport(x: number, y: number, z: number): void {
    this.player.position.x = x;
    this.player.position.y = y;
    this.player.position.z = z;
    this.player.velocity.x = 0;
    this.player.velocity.y = 0;
    this.player.velocity.z = 0;
    // The camera is the engine's, so moving the body is not enough — the view
    // would stay where it was until the next update. Gated for the same reason
    // every other write is: this is public and reachable from the console hook,
    // and an ungated write here would move the EDITOR's orthographic camera too.
    this.resolveCamera();
    if (this.isPlayerActive()) this.snapCameraToPlayer();
    this.refreshHud();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const dispose of this.disposers.splice(0)) dispose();
    this.pressed.clear();
    this.unsubscribeDeath?.();
    this.unsubscribeDeath = null;
    // The bag dies with the runtime, so the cursor is simply dropped — returning
    // it would spawn a pickup into a group that is about to be removed.
    this.craftCursor = null;

    for (const mob of this.mobs) mob.dispose();
    this.mobs.length = 0;

    // A separate loop rather than `removeDropAt`, because that one mutates the
    // array it iterates.
    for (const drop of this.groundDrops) {
      drop.geometry.dispose();
      (drop.material as THREE.Material).dispose();
    }
    this.groundDrops.length = 0;

    this.highlight.dispose();
    this.renderer.dispose();
    this.world.dispose();
    this.group.removeFromParent();
    this.hud?.remove();
    this.hud = null;
    this.craftPanel?.remove();
    this.craftPanel = null;
    this.craftGridCells = [];
    this.craftInventoryCells = [];
  }
}

let activeRuntime: MinecraftSliceRuntime | null = null;

/**
 * The engine only ever holds this shim, never a runtime instance.
 *
 * `EngineController.registerSystems` has no removal path, so registering the
 * runtime itself would leave a disposed slice referenced (and ticking) for the
 * rest of the session. The shim dereferences the module-level `activeRuntime`,
 * so `dispose()` genuinely releases everything.
 *
 * The try/catch is not defensive boilerplate. `EngineController._safeUpdate`
 * responds to a single thrown error by calling `disableSystem(name)` — the slice
 * would then never tick again, with nothing on screen but a frozen world and a
 * player standing at the flat map's spawn, and the only clue a stray
 * `console.error` in the middle of someone else's frame. Log the first failure
 * with its frame number, stay quiet afterwards, keep running.
 */
const engineShim = {
  update: (dt: number): void => {
    const runtime = activeRuntime;
    if (!runtime) return;
    try {
      runtime.update(dt);
      runtime.noteFrameError(null);
    } catch (error) {
      runtime.noteFrameError(error);
    }
  },
};

function registerSliceWithEngine(): void {
  const engineController = Engine.getEngineController();
  if (!engineController) {
    console.warn('[MinecraftSlice] EngineController unavailable — the slice renders but will not tick.');
    return;
  }
  // Auxiliary systems are updated LAST in EngineController.update(), i.e. after
  // the engine has written the camera. That ordering is what lets the slice own
  // the player position without fighting the character controller.
  engineController.registerSystems({ auxiliarySystems: { minecraftSlice: engineShim } });
}

export function getMinecraftSliceRuntime(): MinecraftSliceRuntime | null {
  return activeRuntime;
}

/**
 * Installs the slice. Safe to call twice: the second call disposes the first.
 * Throws (with a readable message) when the engine has no camera or scene yet.
 */
export function installMinecraftSlice(options: MinecraftSliceOptions = {}): MinecraftSliceRuntime {
  if (typeof document === 'undefined') {
    throw new Error('[MinecraftSlice] Browser only — no document.');
  }
  if (!getScene()) {
    throw new Error('[MinecraftSlice] Scene not initialised yet. Enter play mode first.');
  }
  if (!getCamera()) {
    throw new Error('[MinecraftSlice] Camera not initialised yet. Enter play mode first.');
  }

  activeRuntime?.dispose();
  activeRuntime = new MinecraftSliceRuntime(options);
  registerSliceWithEngine();
  console.log(
    '[MinecraftSlice] Installed. WASD to move, LMB mine, RMB place, arrows change the block, E opens crafting.',
  );
  return activeRuntime;
}

export function uninstallMinecraftSlice(): void {
  activeRuntime?.dispose();
  activeRuntime = null;
}
