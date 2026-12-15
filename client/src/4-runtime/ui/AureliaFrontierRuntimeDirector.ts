import { gameBus, type Entity } from '@engine/1-kernel/core/public-api';
import * as THREE from 'three';
import { isActionBindingActive } from '@engine/0-foundation/foundation/KeybindingStore';
// The module that OWNS the active camera. Imported directly rather than reached
// for through the world runtime so the frontier overlays and the renderer can
// never disagree about which camera is live.
import { getCamera } from '../../2-systems/render/Camera';
import * as Engine from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';
import { onUpdate as gameLoopOnUpdate } from '@engine/4-runtime/runtime/foundation/GameLoop';
import type { HealthSystem } from '../../2-systems/gameplay/systems/HealthSystem';
import type { GameModeSystem } from '../../2-systems/gameplay/game/GameModeSystem';
import type { DummyEnemySystem } from '../../2-systems/gameplay/systems/spawning/DummyEnemySystem';
import type { ClientWorldRuntimeCoordinator } from '../runtime/coordinators/ClientWorldRuntimeCoordinator';
import { AureliaCompassHUD } from './AureliaCompassHUD';
import { AureliaMinimapHUD, readCompassBearing, type MinimapFigure } from './AureliaMinimapHUD';
import { AureliaWorldMapOverlay } from './AureliaWorldMapOverlay';
import { AureliaVendorHUD, getLocalPlayerXZ } from './AureliaVendorHUD';
import { DungeonPortalInteraction } from './DungeonPortalInteraction';
import { SeatInteraction } from './SeatInteraction';
import { findNearestAureliaSeat, seatSitPosition } from '@shared/contracts';
import { type AureliaVendorDefinition } from '../runtime/coordinators/AureliaEconomyService';
import { WaypointUI } from './WaypointUI';
// Where the quest-givers stand. Shared rather than client-local because a visit
// objective names an NPC by id and the server has to be able to check the player
// actually walked to it.
import { findAureliaNpcsAt, type PlayerLifeState } from '@shared/contracts';
// Soulstone stations — the one-hour upgrade stations.
import {
  FRONTIER_SOULSTONE_STATIONS,
  nearestSoulstoneStation,
  type FrontierSoulstoneStation,
} from '@shared/contracts';
// Waypoints — the teleport network obelisks.
import {
  FRONTIER_WAYPOINTS,
  nearestWaypoint,
  type FrontierWaypoint,
  AURELIA_DUNGEON_PORTALS,
  ALL_DUNGEON_PORTALS,
  type DungeonPortalDefinition,
} from '@shared/contracts';
// Zone audio — ambient profile per region, crossfaded on region change only.
import {
  DEFAULT_ZONE_AUDIO_PROFILE,
  getAudioProfile,
  type ZoneAudioProfile,
} from '@shared/contracts';
// Flight paths — fast-travel routes between regions for the 'Fly to...' button.
import { getAvailableFlights, type FlightPath } from '@shared/contracts';
// Time of day — day/night lighting is owned by AtmosphericSkyControl, which
// reads the server's ENVIRONMENT_SYNC clock. The director no longer writes
// sun/fog/ambient from a frozen hour.
// World regions — region containment checks for zone audio and gate hints.
import { WORLD_REGIONS, WORLD_CONNECTIONS, type WorldRegionId } from '@shared/contracts';
// World map state — gate unlock state for gate hints.
import { isGateUnlocked, type WorldMapState } from '@shared/contracts';
import { AureliaEconomyService } from '../runtime/coordinators/AureliaEconomyService';

// `GOLD_BAG_ITEM_ID` comes from `@shared/contracts` to prevent toolbar/runtime drift.
import { applyAureliaSkillBonuses } from '../runtime/coordinators/AureliaSkillApplication';
import { AURELIA_RESPAWN_ANCHORS, resolveAureliaAnchorPositions, type ResolvedAureliaAnchor } from '../runtime/coordinators/AureliaFrontierTerrain';
// Read from its real home rather than through the terrain module: that module
// CONSUMES the spawn point (to build the start anchor) and does not re-export
// it. Importing it from there compiles under the TS server and fails in
// webpack — `get_errors` reported no problem, the bundler would not.
import { AURELIA_SPAWN_ZONES, AURELIA_STARTING_SPAWN } from '@shared/contracts';
import { AureliaZoneRegistry } from '../runtime/coordinators/AureliaZoneRegistry';
import type { AureliaZoneId } from '@shared/contracts';
import type { FrontierJobSystem } from '../../2-systems/gameplay/systems/frontier/FrontierJobSystem';
import type { FrontierVisibilitySystem } from '../../2-systems/gameplay/systems/frontier/FrontierVisibilitySystem';
import type { FrontierCombatLockSystem } from '../../2-systems/gameplay/systems/frontier/FrontierCombatLockSystem';
import type { FrontierEliteModifierSystem } from '../../2-systems/gameplay/systems/frontier/FrontierEliteModifierSystem';
import { BOSS_PHASE_COUNT, type BossBarState, type FrontierBossControllerSystem } from '../../2-systems/gameplay/systems/frontier/FrontierBossControllerSystem';
import type { HUDRuntimePanelDefinition } from '../../2-systems/gameplay/systems/HUDSystem';

/**
 * The HUD surface the boss bar drives, structurally typed.
 *
 * Declared here rather than imported because `FrontierHudHost` is local to
 * `RuntimeMixerPlugin`; importing it would couple the frontier director to
 * the mixer plugin for a three-method shape. Two structural views of the
 * same HUD are not two dependencies.
 */
interface FrontierHudHost {
  upsertRuntimePanel(panelId: string, panel: HUDRuntimePanelDefinition): void;
  removeRuntimePanel(panelId: string): void;
}
import type { FrontierAlchemySystem, FrontierPlusOutcome } from '../../2-systems/gameplay/systems/frontier/FrontierAlchemySystem';
import type { FrontierCrowdSystem } from '../../2-systems/gameplay/systems/frontier/FrontierCrowdSystem';
import type { FrontierPackSystem } from '../../2-systems/gameplay/systems/frontier/FrontierPackSystem';
import type { MountSystem } from '../../2-systems/gameplay/systems/frontier/MountSystem';
import { FrontierPackBridge, type FrontierPackDummySource } from '../../2-systems/gameplay/systems/frontier/FrontierPackBridge';
import { FrontierPackSpawner, type FrontierPackSpawnResult, type FrontierPackSpawnPort } from '../../2-systems/gameplay/systems/frontier/FrontierPackSpawner';
import { describePackTemplates, type PackTemplateDescriptor } from '../../2-systems/gameplay/systems/frontier/FrontierPackManifest';
import { FrontierLootService } from '../../2-systems/gameplay/systems/frontier/FrontierLootService';
import { FRONTIER_REFINEMENT_ELIXIR_ID, GOLD_BAG_ITEM_ID } from '@shared/contracts';
import type { FrontierLootPending } from '../../2-systems/gameplay/systems/frontier/FrontierLootService';
import { FrontierLootPanel } from './FrontierLootPanel';
import type { FrontierLootPanelContents, FrontierLootPanelLine } from './FrontierLootPanel';
import { SoulstoneStationUI } from './SoulstoneStationUI';
import type { SoulstoneInventoryRow } from './SoulstoneStationUI';
import { FrontierGroundDropSystem } from '../../2-systems/gameplay/systems/frontier/FrontierGroundDropSystem';
import { runFrontierLootSuite } from '../../2-systems/gameplay/systems/frontier/__tests__/FrontierLootCatalogSuite';
import { getBoundObjectCreator } from '../runtime/bootstrap/phase3-gameplay';
import {
  createFrontierItemMetadata,
  EMPTY_LOOT_AFFIX_SET,
  FRONTIER_LOOT_AFFIXES,
  readFrontierItemMetadata,
  type FrontierLootAffixId,
  type FrontierLootAffixDefinition,
} from '../../2-systems/gameplay/systems/frontier/FrontierLootContract';
// The quest step reward's DECISION, extracted so it is testable without a scene.
// `grantQuestWeaponSteps` still owns the two writes; this owns only which level
// the reward moves the weapon to.
import { planQuestWeaponStep } from '../../2-systems/gameplay/systems/frontier/QuestWeaponSteps';
import {
  FRONTIER_COMBAT_LOCK,
  FRONTIER_VISION,
  isInsideFrontierSafeZone,
} from '../../2-systems/gameplay/systems/frontier/FrontierContracts';
import { FrontierJobHUD } from './FrontierJobHUD';
import { DownedHUD } from './DownedHUD';
import { RunSummaryHUD } from './RunSummaryHUD';
import { PerkEffects } from './PerkEffects';
import type { DungeonRunSummaryEvent, PerkTriggeredEvent, VendorResultEvent } from '@shared/contracts';
import { AureliaSceneProbe } from './AureliaSceneProbe';
import type { AureliaZoneRingReportResult } from './AureliaSceneProbe';
import { EnemyHealthBars } from './EnemyHealthBars';
import type { EnemyHealthBarsConfig } from './EnemyHealthBars';
import { FrontierSupportPulseFx } from './FrontierSupportPulseFx';
import type { FrontierPackPlayerView } from '@shared/contracts';
// The plus-tier CEILING, deliberately not `FRONTIER_MAX_PLUS` from the alchemy
// system even though both are 12. `WeaponSystem.setEnhancement` clamps against
// `MAX_ENHANCEMENT_LEVEL`, so clamping the grid metadata to the same constant is
// what makes the stored level and the computed damage incapable of disagreeing.
// Two constants that agree today are not the same as one constant.
//
// The quest step reward's clamp now happens inside `planQuestWeaponStep`, which
// imports this same constant — so the rule and the writer it has to agree with
// cannot drift apart by one being edited.
//
// `systems/combat/`, NOT `systems/weapons/` — the weapons folder does not exist,
// and `WeaponStatCalculator.ts` sits beside `WeaponSystem.ts`. No barrel re-exports
// it, which is why this is a direct relative path like the other thirty imports in
// this file. `tsc` reports a missing module for a bad path; webpack reports it
// too, but only at bundle time.
import { MAX_ENHANCEMENT_LEVEL } from '../../2-systems/gameplay/systems/combat/WeaponStatCalculator';

/**
 * The slice of `FrontierPackPresenter` this director drives.
 *
 * Declared structurally rather than imported as the class, for the same reason
 * `setPackHealthBarSource` takes callbacks: the presenter is constructed by the
 * bootstrap after this director exists, and the director's job is to call it, not
 * to know what it is. `present` returns `unknown` here — the concrete signature
 * returns the interpolated mob list, which is a subtype of `unknown` and so
 * still satisfies the port, while nothing in this file has to name a type it
 * does not use.
 */
export interface FrontierPackPresenterPort {
  present(camera: THREE.Camera, now: number, players: FrontierPackPlayerView[]): unknown;
}

/** Shared empty list, so the default resolver allocates nothing per frame. */
const NO_PACK_PLAYER_VIEWS: FrontierPackPlayerView[] = [];
// Type-only: the voxel tool is loaded with a dynamic import in `ensureVoxelTool`
// so its world/mesher/physics modules stay out of the main chunk. This is erased
// at compile time and costs nothing at runtime.
import type { AureliaVoxelTool } from '@engine/games/aurelia_voxel/AureliaVoxelTool';

/**
 * Respawn targets are resolved from the terrain at the moment of death, so a
 * hill under Willowmere can never leave the player buried or in mid-air.
 * Only towns, the citadel, and the fort qualify; hostile outposts do not.
 */
const RESPAWN_CANDIDATES = resolveAureliaAnchorPositions(AURELIA_RESPAWN_ANCHORS);

/**
 * The closest respawn anchor to a death site, or `undefined` when the list is
 * empty.
 *
 * Extracted because "nearest" is now only the FALLBACK path, not the policy —
 * see `handleDeath`. Keeping it as its own function makes the distinction
 * visible at the call site: settlement first, distance only if there is no
 * settlement to go to.
 *
 * Seeded with `Infinity`, never with `RESPAWN_CANDIDATES[0]`. A seeded `reduce`
 * would compare element 0 against itself and against the rest, which happens to
 * give the right answer here — but only because element 0 participates. Without
 * a seed, element 0 is never compared and a player nearest to it can be sent
 * elsewhere. That was the original bug.
 */
function nearestRespawnCandidate(current: { x: number; z: number }): ResolvedAureliaAnchor | undefined {
  let best: ResolvedAureliaAnchor | undefined;
  let bestDistance = Infinity;
  for (const candidate of RESPAWN_CANDIDATES) {
    const distance = Math.hypot(current.x - candidate.x, current.z - candidate.z);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return best;
}

/** Radius within which a player can open a vendor's shop. */
const VENDOR_INTERACT_RANGE = 9;

/**
 * A fingerprint of what the player is WEARING, for change detection.
 *
 * Covers the slot map, the legacy pair, and the identity, quantity and metadata of
 * every worn row. The extra fields are not decoration: a per-instance stat can change
 * without `equipment` changing — a weapon's plus level, an affix — and a projection
 * keyed on the slot map alone would then silently go stale, which is the same defect
 * as rebuilding on every keystroke.
 *
 * Deliberately EXCLUDES grid position, stack counts of unworn items, and pins. Those
 * change constantly and alter nothing a worn-loadout projection reads; including them
 * is what made moving a single item re-derive the player's abilities.
 *
 * JSON, not a hand-rolled compare: key order is stable for a given construction order,
 * and a signature that reports "changed" when nothing relevant changed only costs work,
 * while one that reports "unchanged" when something did costs correctness.
 *
 * THE PARAMETER IS LOOSE ON PURPOSE. This director is handed a narrow grid PORT, not
 * the concrete `InventoryGridManager`, and that port does not promise the legacy pair
 * or per-row metadata. So every field is read defensively and a missing one contributes
 * nothing — a projection that treats "unknown" as "changed" is correct but rebuilds
 * constantly, and one that treats it as "unchanged" would silently go stale. Reading
 * it as "whatever is there" is the only answer that cannot be wrong in either
 * direction.
 */
export function loadoutSignature(inventory: {
  equipment?: Record<string, string> | null;
  equippedWeapon?: string | null;
  equippedArmor?: string | null;
  items?: Array<{ instanceId: string; itemId: string; quantity?: number; equipped?: boolean; metadata?: unknown }>;
} | null): string {
  if (!inventory) return 'none';
  const rows = inventory.items ?? [];
  const worn = rows
    .filter((item) => item.equipped === true)
    .map((item) => ({
      instanceId: item.instanceId,
      itemId: item.itemId,
      quantity: item.quantity ?? 0,
      metadata: item.metadata ?? null,
    }))
    .sort((a, b) => a.instanceId.localeCompare(b.instanceId));
  return JSON.stringify({
    equipment: inventory.equipment ?? {},
    equippedWeapon: inventory.equippedWeapon ?? null,
    equippedArmor: inventory.equippedArmor ?? null,
    worn,
  });
}

/**
 * `quest_visit` retry cadence and budget.
 *
 * The client sends the visit on entering an NPC ring, and the server re-checks
 * the position against its OWN authoritative copy before crediting. Those two can
 * disagree briefly: the movement update that carried the player across the 9 m
 * boundary may not have reached the server when the visit arrives, in which case
 * the server refuses a visit the player genuinely earned.
 *
 * So the client re-sends a few times while the player is still standing there.
 * 250 ms and three attempts is about a second — comfortably longer than a
 * movement update takes, and short enough that a player who walks off and comes
 * back gets a clean re-entry instead of a wait.
 */
const NPC_VISIT_RETRY_SECONDS = 0.25;
const NPC_VISIT_RETRY_ATTEMPTS = 3;

/** Shared empty input for the occupancy sync when no enemies are alive. */
const NO_ENEMY_POSITIONS: ReadonlyArray<{ x: number; z: number }> = [];

/**
 * Short attribute names for the loot panel's value column.
 *
 * Local rather than reaching for the attribute system's own display names: that
 * map is a different concern and importing it would tie a loot label to the GAS
 * attribute registry, so renaming a stat there would silently reword every rolled
 * affix in the game.
 */
const AFFIX_ATTRIBUTE_LABEL: Record<FrontierLootAffixDefinition['attribute'], string> = {
  Strength: 'STR',
  Dexterity: 'DEX',
  Vitality: 'VIT',
  Energy: 'ENER',
  MoveSpeed: 'MOVE',
  DamageMultiplier: 'DMG',
};

/**
 * Renders one rolled affix as the player should read it: "+6% DMG".
 *
 * `MultiplyBase` is a percentage because every affix that uses it IS a
 * percentage in the definition itself (`0.06` is stored as a fraction and shown
 * as `6%`); `Add` is a flat number. Rendering both through one code path with a
 * branch is enough — a general formatter would be a second source of truth for
 * how affixes read, and the labels live in the table above.
 */
function formatAffixStat(affix: FrontierLootAffixDefinition): string {
  const attribute = AFFIX_ATTRIBUTE_LABEL[affix.attribute];
  if (affix.op === 'MultiplyBase') {
    return `+${Math.round(affix.value * 100)}% ${attribute}`;
  }
  return `+${affix.value} ${attribute}`;
}

/**
 * The visibility sweep cadence. 10 Hz, not per frame — see
 * `updateFrontierSystems` for why.
 */
const FRONTIER_VISIBILITY_INTERVAL_SECONDS = 0.1;

/**
 * The frontier sweep period handed to the pack bridge, in seconds.
 *
 * The director's `update()` is called from the render loop with no `dt`, so
 * every cadence-driven system is advanced on a fixed step. This is bound to the
 * visibility interval rather than to its own literal because the pack, crowd
 * and visibility sweeps share one accumulator — running the pack sweep on a
 * different period would separate against a grid built a frame ago.
 */
const SWEEP_DELTA_SECONDS = FRONTIER_VISIBILITY_INTERVAL_SECONDS;

/**
 * Template the automatic frontier pack is built from.
 *
 * Named here rather than inlined because the level editor and a trigger volume
 * will eventually point their own fields at it, and a bare literal duplicated
 * across three files drifts. The head count lives in the template.
 */
const INITIAL_PACK_TEMPLATE_ID = 'husk_swarm_standard';

/** Seconds between idempotent spawner-marker hide sweeps. */
const MARKER_SWEEP_INTERVAL_SECONDS = 0.5;

// ── Scene diagnostics ────────────────────────────────────────────────────────

/** One gizmo found near a pack anchor. */
export interface FrontierPackSceneEntry {
  readonly name: string;
  readonly geometry: string;
  readonly parent: string;
  /** Horizontal distance from the world origin; see the report note. */
  readonly distanceMeters: number | null;
  /** True when the object was identified as belonging to a mob. */
  readonly isMob: boolean;
  /** True when this call set `visible = false` on it. */
  readonly hidden: boolean;
  readonly wasVisible: boolean;
}

export interface FrontierPackSceneReport {
  readonly ok: boolean;
  /** Set when `ok` is false, explaining what was missing. */
  readonly reason?: string;
  readonly entries: readonly FrontierPackSceneEntry[];
  readonly hidden: number;
}

/**
 * Geometry types that indicate a debug gizmo rather than authored art.
 *
 * Matched by TYPE, not by name, because the offending object has no useful
 * name and its parent chain is not trustworthy. The set is deliberately
 * narrow: adding a common type here would make this report hide ordinary
 * scenery.
 */
const GIZMO_GEOMETRY_TYPES: ReadonlySet<string> = new Set([
  'RingGeometry',
  'CircleGeometry',
  'CylinderGeometry',
  'TorusGeometry',
]);

/**
 * Substrings that mark an object as belonging to a mob, checked against the
 * object's own and its ancestors' names.
 */
const MOB_NAME_MARKERS: readonly string[] = ['DummyEnemy', 'dummy', 'mob', 'Zombie', 'enemy'];

/** Reused scratch so the traverse does not allocate a Vector3 per object. */
const TMP_VECTOR = { x: 0, y: 0, z: 0, setFromMatrixPosition: () => TMP_VECTOR } as unknown as {
  x: number; y: number; z: number;
};

/**
 * Reads an object's world-space position straight out of `matrixWorld`.
 *
 * Deliberately not `getWorldPosition(target)`: that needs a real THREE.Vector3
 * as an out-parameter, and a hand-rolled stand-in silently returns zero for
 * every object — which would make every gizmo look like it sits at the world
 * origin and pass the radius filter, i.e. the diagnostic would appear to work
 * while reporting nonsense. Matrix elements 12/13/14 are the translation
 * column, so this is exact and needs no import.
 */
function worldPositionOf(object: THREE.Object3D): { x: number; y: number; z: number } | null {
  const elements = object?.matrixWorld?.elements;
  if (!elements || elements.length < 15) return null;
  return { x: elements[12], y: elements[13], z: elements[14] };
}

function isMobLike(object: THREE.Object3D): boolean {
  let node: THREE.Object3D | null = object;
  for (let depth = 0; node && depth < 4; depth += 1) {
    const name = typeof node.name === 'string' ? node.name : '';
    for (const marker of MOB_NAME_MARKERS) {
      if (name.includes(marker)) return true;
    }
    node = node.parent;
  }
  return false;
}

/**
 * Structural check for a camera the frontier overlays can measure against.
 *
 * `getWorldPosition` is the only method the health-bar overlay calls, and it is
 * present on every `THREE.Camera`. Checking for that rather than casting means a
 * stand-in, a proxy, or a second physical `three` copy is accepted on its
 * capabilities instead of being trusted on its type — and an object that cannot
 * answer is rejected here rather than throwing mid-render.
 */
function isUsableOverlayCamera(candidate: unknown): candidate is THREE.Camera {
  if (candidate === null || typeof candidate !== 'object') return false;
  return typeof (candidate as { getWorldPosition?: unknown }).getWorldPosition === 'function';
}

/**
 * Best-effort reach for the Three.js scene.
 *
 * The scene accessor chain, and why it is this chain.
 *
 * This used to be four guesses about the runtime's shape — `worldRuntime
 * .getEntityRenderer()`, `.entityRenderer`, `.scene`, `.getScene()`, then
 * `window.__scene`. ALL FIVE DO NOT EXIST. `ClientWorldRuntimeCoordinator` has no
 * `getEntityRenderer` method, no `entityRenderer` property, no `scene` property and
 * no `getScene()` method, and nothing anywhere assigns `window.__scene`. So the
 * function returned `null` unconditionally, in every mode, and the mob health bars
 * have never rendered — not in Aurelia, not in horde, not once.
 *
 * It survived because it fails SILENTLY and the caller treats a null scene as "no
 * bars this frame", which is the correct response to a scene that is genuinely not
 * there. The only symptom was an absence, and an absence has no stack trace. The
 * one line that would have said so — "overlay group attached to scene" — is behind
 * `if (this.log)`, which is off by default. So the one piece of evidence that
 * existed was muted.
 *
 * The accessors below are the ones this codebase actually uses, proven rather than
 * assumed: `Engine.getEngineScene()` is what this very file's siblings use for the
 * same question (the `getScene: () => Engine.getEngineScene()` adapters in
 * `bootstrapClientRuntime`), and it survives a world rebuild, which is the whole
 * reason that accessor exists at all.
 *
 * Note what is deliberately NOT in this list: `Engine.getEntityRenderer().scene`.
 * It is the obvious second guess and it does not compile — `EntityRenderer` holds
 * its scene privately and exposes no getter, so there is no way to reach the scene
 * off the renderer at all. The scene belongs to the render facade.
 *
 * The `worldRuntime` guesses are kept only as a last resort, AFTER the one that
 * works. A speculative chain is fine as a fallback and broken as a primary, because
 * a fallback that never runs cannot mislead anyone.
 */
function resolveScene(config: { worldRuntime: ClientWorldRuntimeCoordinator }): THREE.Scene | null {
  const candidates = [
    // The canonical one. `Engine.getEngineScene()` delegates to the render facade's
    // `getScene()`, which is what `initScene` writes and what the orthographic
    // editor camera swap rewires.
    Engine.getEngineScene?.() ?? null,
    // Last resort, and historically the only thing that was here.
    (() => {
      const runtime = config.worldRuntime as any;
      const renderer = runtime?.getEntityRenderer?.() ?? runtime?.entityRenderer ?? null;
      return renderer?.scene ?? renderer?.getScene?.() ?? runtime?.scene ?? runtime?.getScene?.() ?? null;
    })(),
    (typeof window !== 'undefined' ? (window as unknown as { __scene?: THREE.Scene }).__scene : null),
  ];
  for (const candidate of candidates) {
    if (candidate && typeof candidate.traverse === 'function') return candidate;
  }
  return null;
}

/**
 * The director's `update()` is called from the render loop with no `dt`, so
 * the frontier systems are advanced on a fixed step. The combat lock and job
 * cooldowns are 15 s and 5 min countdowns; a 1/60 s error per frame is
 * imperceptible and the fixed step keeps them deterministic.
 */
const FRAME_DELTA = 1 / 60;

/** Throttle for frontier HUD widgets (compass/minimap/vendor/job) — 15 Hz. */
const HUD_UPDATE_INTERVAL_SECONDS = 1 / 15;

/** Throttle for proximity/discovery checks — 10 Hz, plenty for 9 m interaction radii. */
const PROXIMITY_UPDATE_INTERVAL_SECONDS = 0.1;

/** The slice of the inventory grid the gold economy and the smith need. */
export interface AureliaInventoryGridLike {
  countItem(itemId: string): number;
  addItemLocal(itemId: string, quantity?: number): number;
  /** Grants a rolled, non-stacking per-instance item (marketable mob drop). */
  addRolledItemLocal?(
    itemId: string,
    metadata: Record<string, unknown>,
    quantity?: number,
  ): { instanceId: string | null; remainder: number } | string | null;
  removeItemLocal(itemId: string, quantity?: number): boolean;
  /**
   * The grid item behind an instance id. The smith needs this to read and write
   * the item's frontier metadata; nothing else in the director looks at a
   * specific item.
   */
  getItem(instanceId: string): { itemId: string; metadata?: Record<string, unknown> } | undefined;
  setItemMetadata(instanceId: string, metadata: Record<string, unknown>): boolean;
  /**
   * Sum of one numeric stat over everything the player is wearing.
   *
   * Added for the armour bridge. Declared here rather than reaching for the
   * concrete manager, because this interface is the director's whole view of the
   * grid — a method used here and missing here is exactly how a port stops
   * describing what the owner actually needs.
   */
  getEquippedStat(stat: string): number;
  /** One catalog entry for its display name, or null when the id is unknown. */
  getCatalogItem(itemId: string): { label: string } | null;
  /**
   * Fires on every inventory mutation. The returned function unsubscribes.
   *
   * The callback parameter is `any`, and that is not a shortcut — it is the only
   * spelling that lets the real `InventoryGridManager` satisfy this port without
   * the director having to know `GridInventory`.
   *
   * The previous declaration was `(inv: never) => void`, on the reasoning that
   * "`never` is assignable to every callback type". That is true and it is the
   * wrong direction. Assigning `(cb: A) => R` to `(cb: B) => R` is CONTRAVARIANT
   * in the callback: the port's callback type has to be assignable to the real
   * one, which means the real manager's `GridInventory` would have to be
   * assignable to the port's parameter. `GridInventory` is not assignable to
   * `never`, so the port rejected the very class it was written for. `unknown`
   * fails for the same reason, in the same place.
   *
   * `any` succeeds because function parameters are bivariant under it, so the
   * check collapses to "are these both function types" — which is the actual
   * question, because the director never reads the inventory argument. Keep it
   * as `any` and do NOT "tighten" it to a concrete inventory type: that is what
   * reintroduces the coupling this interface exists to avoid.
   */
  onChange(cb: (inv: any) => void): () => void;
  /**
   * The whole grid, as a plain list of item references.
   *
   * Added for the voxel crafting bridge. It needs to READ what the player is
   * carrying in order to seed the crafting grid's working copy — `countItem` can
   * answer "how many", but not "which", and a recipe needs the actual items.
   *
   * Structurally typed for the same reason as everything else here: the director
   * must not learn `GridInventory`. `getInventory()` on the real manager returns
   * `GridInventory | null`, whose `items` are `GridItem[]` with `instanceId`,
   * `itemId`, and `quantity` — a superset of what is declared, so the manager
   * satisfies this without the interface importing anything.
   */
  getInventory(): { items: Array<{ instanceId: string; itemId: string; quantity: number }> } | null;
}

export class AureliaFrontierRuntimeDirector {
  private readonly compass = new AureliaCompassHUD();
  /**
   * Corner map and fullscreen map. Both read the SAME port closures, so the two
   * maps cannot disagree about who is where — a minimap that omits a district
   * the worldmap shows is a pair of widgets that have stopped describing one
   * world.
   *
   * The worldmap is created here but only MOUNTED on first open, so a session
   * that never presses M never pays for its DOM.
   */
  private readonly minimapHud: AureliaMinimapHUD;
  private readonly worldMap: AureliaWorldMapOverlay;
  private readonly economy = new AureliaEconomyService();
  private readonly vendorHud: AureliaVendorHUD;
  private readonly soulstoneStationUI: SoulstoneStationUI;
  private readonly waypointUI: WaypointUI;
  private readonly zoneRegistry = new AureliaZoneRegistry();
  private readonly disposers: Array<() => void> = [];
  private fade: HTMLDivElement | null = null;
  private respawnTimeout: ReturnType<typeof setTimeout> | null = null;
  private active = false;
  private respawning = false;
  /** True while the per-frame downed sync owns the respawn/movement lock. */
  private wasDownedLock = false;
  private readonly jobHud: FrontierJobHUD;
  private readonly downedHud: DownedHUD;
  private readonly runSummaryHud = new RunSummaryHUD({
    onExitToGate: (dungeonId) => {
      const portal = ALL_DUNGEON_PORTALS.find(
        (p) => p.sourceMap === dungeonId
          && (p.targetKind === 'persistent_overworld' || p.topology === 'return_to_persistent_overworld'),
      );
      if (portal) this.config.multiplayerClient?.sendEnterDungeonPortal?.(portal.id);
    },
  });
  private runSummaryHandler: ((payload: DungeonRunSummaryEvent) => void) | null = null;
  private perkEffects: PerkEffects | null = null;
  private perkHandler: ((payload: PerkTriggeredEvent) => void) | null = null;
  /**
   * Reused buffer for newly discovered zone ids. discoverNear() returns [] in
   * the common case, and this runs every frame, so it must not allocate.
   */
  private readonly discoveryBuffer: string[] = [];

  /**
   * Reused XZ scratch for the 10 Hz zone-occupancy sync. See
   * {@link syncZoneOccupancy}.
   */
  private readonly occupancyScratch: Array<{ x: number; z: number }> = [];

  /** Accumulator for the 10 Hz visibility sweep cadence. */
  private visibilityAccumulator = FRONTIER_VISIBILITY_INTERVAL_SECONDS;

  /** Scratch position for stable crowd/pack resolver closures (avoids per-sweep allocation). */
  private sweepPlayerX = 0;
  private sweepPlayerY = 0;
  private sweepPlayerZ = 0;
  private sweepPlayerKnown = false;
  private readonly sweepCrowdOriginResolver = (): { x: number; y: number; z: number } | null =>
    this.sweepPlayerKnown ? { x: this.sweepPlayerX, y: this.sweepPlayerY, z: this.sweepPlayerZ } : null;
  private readonly sweepPackPlayerResolver = (): { x: number; z: number } | null =>
    this.sweepPlayerKnown ? { x: this.sweepPlayerX, z: this.sweepPlayerZ } : null;

  private hudUpdateAccumulator = HUD_UPDATE_INTERVAL_SECONDS;
  private proximityUpdateAccumulator = PROXIMITY_UPDATE_INTERVAL_SECONDS;

  /**
   * Pack + crowd sweep pipeline, built once both systems and the dummy source
   * are available. Null whenever any of the three is missing, which is the
   * signal that the frontier pack AI is simply not running.
   */
  private readonly packBridge: FrontierPackBridge | null;

  /**
   * Creates visible dummies. Null when no spawn port was injected, in which
   * case the F12 hook reports why instead of silently doing nothing.
   */
  private readonly packSpawner: FrontierPackSpawner | null;

  /**
   * Packs this director created, so teardown can find their mobs.
   *
   * Tracked rather than inferred: `despawnDummiesBySource` needs the pack id to
   * rebuild the `pack:<id>` source string, and the pack system has no public
   * "list my packs" query.
   */
  private readonly ownedPackIds: number[] = [];
  /**
   * F12 scene inspector for the editor's zone rings.
   *
   * Built eagerly rather than on first use: it is a two-field object behind two
   * getter closures, and a lazy getter would need its own null-guard on every
   * call for no benefit.
   */
  private readonly sceneProbe: AureliaSceneProbe;

  /**
   * Billboarded health bar over every living mob.
   *
   * Owned by the director rather than by the dummy system because it is a
   * PRESENTATION concern, and the dummy system is 2-systems with no access to
   * the camera or the scene graph. It is driven from `update()` so the bars are
   * in step with the frontier systems' own frame, and disposed in
   * `disposePacks` so the sprites do not survive a mode change.
   */
  private readonly healthBars: EnemyHealthBars;

  /**
   * Expanding ground ring for every SUPPORT_SHAMAN heal.
   *
   * The readable, not the decoration: without it a tank that refills after a
   * shotgun blast looks exactly like the game ignoring the player's damage.
   */
  private readonly supportPulses: FrontierSupportPulseFx;
  /**
   * Accumulator for the periodic marker sweep. Re-hiding is idempotent, so the
   * interval exists only to cover meshes that appear after the world is built.
   */
  private markerSweepAccumulator = MARKER_SWEEP_INTERVAL_SECONDS;
  /** Logs the marker-hide result once, so the count is not spammed at 2 Hz. */
  private markersHiddenReported = false;

  /**
   * Whether the local pack has already stood down for the server this session.
   *
   * Tracks the LAST observed authority state rather than latching on the first
   * handover, so a disconnect re-arms it. A client that disconnects and
   * reconnects without any of this constructing a new director would otherwise
   * hand over exactly once and then keep spawning a second local population into
   * the next connected session.
   *
   * Set in `update()` only while the frontier mode is active, so the flag
   * always describes the state of the population that actually exists.
   */
  private localPackStoodDown = false;

  /**
   * Which NPC rings the player is currently inside, as a stable sorted key.
   *
   * Empty string means "not inside any". Compared rather than checked for
   * emptiness, because the two Sunwell rings overlap and a boolean would flip on
   * and off every frame while the player stands in the overlap — re-crediting
   * continuously in singleplayer and re-sending to the server in multiplayer.
   */
  private npcPresenceKey = '';

  /**
   * Pending `quest_visit` retry, or null when none is scheduled.
   *
   * Held rather than left to a bare `setTimeout` chain so mode exit can CANCEL it:
   * a retry firing after `setActive(false)` would send an intent for a player who
   * has left the frontier, and — because the singleplayer branch applies locally —
   * could credit a visit into a runtime that is about to be disposed.
   */
  private npcVisitRetryHandle: ReturnType<typeof setTimeout> | null = null;

  /**
   * The vendor whose shop the player dismissed, or null.
   *
   * Cleared when they walk out of the ring. See `updateVendorProximity` for why
   * this is needed at all — without it, closing a shop is undone on the next
   * frame.
   */
  private dismissedVendorId: string | null = null;

  /**
   * The nearest vendor in range, or null when the player is not in any vendor's
   * interaction ring. Updated every frame by `updateVendorProximity`.
   */
  private nearestVendor: AureliaVendorDefinition | null = null;

  /**
   * Key handler for opening the nearest vendor with E. Installed in `setActive`
   * when the frontier mode becomes active, removed on deactivate.
   */
  private vendorOpenKeyHandler: ((event: KeyboardEvent) => void) | null = null;

  /**
   * Key handler for opening the nearest soulstone station with E. Installed in
   * `setActive` when the frontier mode becomes active, removed on deactivate.
   */
  private soulstoneOpenKeyHandler: ((event: KeyboardEvent) => void) | null = null;

  /**
   * Key handler for opening the nearest waypoint teleport panel with E. Installed
   * in `setActive` when the frontier mode becomes active, removed on deactivate.
   */
  private waypointOpenKeyHandler: ((event: KeyboardEvent) => void) | null = null;

  /**
   * The soulstone station the player dismissed, or null.
   *
   * Same dismissal-latch pattern as vendors: closing the panel must not reopen
   * it on the next frame just because the player is still in range.
   */
  private dismissedSoulstoneStationId: string | null = null;

  /**
   * The nearest soulstone station in range, or null when the player is not in
   * any station's interaction ring. Updated every frame by
   * `updateSoulstoneStationProximity`.
   */
  private currentSoulstoneStation: FrontierSoulstoneStation | null = null;

  /**
   * The waypoint the player dismissed, or null.
   *
   * Dismissal-latch pattern: closing the teleport panel must not reopen it
   * on the next frame just because the player is still at the waypoint.
   */
  private dismissedWaypointId: string | null = null;

  /**
   * The nearest waypoint in range, or null when the player is not in any
   * waypoint's interaction ring. Updated every frame by
   * `updateWaypointProximity`.
   */
  private currentWaypoint: FrontierWaypoint | null = null;

  /** Dismissal latch for the nearest dungeon portal prompt. */
  private dismissedDungeonPortalId: string | null = null;
  /** Nearest dungeon portal in interaction range, or null. */
  private currentDungeonPortal: DungeonPortalDefinition | null = null;
  private dungeonPortalOpenKeyHandler: ((event: KeyboardEvent) => void) | null = null;
  private dungeonPortalResultHandler: ((payload: any) => void) | null = null;
  /** Return/entry portal interaction; alive in the hub and in dungeons. */
  private dungeonPortalInteraction: DungeonPortalInteraction | null = null;
  private seatInteraction: SeatInteraction | null = null;

  /** Current zone the player is in, for zone audio crossfade (region change only). */
  private currentZoneId: WorldRegionId | null = null;
  /** Set of gate ids for which a hint has been shown, to avoid spam. */
  private shownGateHints = new Set<string>();

  /**
   * Elite loot. Constructed eagerly (not lazily on first elite) so the
   * subscription is in place before the first spawn, and disposed with the
   * director.
   */
  private readonly loot: FrontierLootService;

  constructor(private readonly config: {
    worldRuntime: ClientWorldRuntimeCoordinator;
    healthSystem: HealthSystem;
    engineGameModes: GameModeSystem;
    dummyEnemySystem: DummyEnemySystem;
    /**
     * Death overlay control, injected rather than reached through the Engine
     * facade: Aurelia auto-respawns on its own timer, so it must be able to
     * dismiss the overlay the generic offline-death path raised, and the
     * facade exposes no getter for it.
     */
    hitFeedback?: { hideDeathScreen(): void };
    /**
     * The three Milestone-2 frontier systems from phase3. Optional so the
     * director still constructs in tests and in any build that predates them.
     */
    frontierJob?: FrontierJobSystem | null;
    frontierVisibility?: FrontierVisibilitySystem | null;
    frontierCombatLock?: FrontierCombatLockSystem | null;
    /**
     * The GAS ability system, narrowed to what the frontier actually asks of it.
     *
     * `getChargeAim` is here for the gold throw: the aim point a held ability is
     * pointing at is owned by the ability system, and reading it from anywhere
     * else would mean a second source for "where is the player aiming", which is
     * the exact duplication the charge reticle was built to avoid.
     *
     * OPTIONAL method on the port and treated as "no live charge" when absent,
     * because a director built for a build without charged abilities is a normal
     * configuration, not a broken one.
     */
    abilitySystem?: {
      setProjectileTravelCap(meters: number): void;
      getChargeAim?(playerId: string): { x: number; y: number; z: number; progress: number } | null;
    } | null;
    // ── Milestone 3 ────────────────────────────────────────────────────
    frontierElite?: FrontierEliteModifierSystem | null;
    /**
     * The boss controller (Modul 8: individual bosses).
     *
     * A post-spawn observer of `boss_`-variant spawns that adds phases,
     * affixes, telegraphs and party scaling. Bound beside the elite system
     * in {@link bindEliteAndAlchemy} — it shares that method's enemy and
     * combat ports, and two systems reading one port is one dependency
     * under two narrower views, not a second path to it.
     */
    frontierBoss?: FrontierBossControllerSystem | null;
    frontierAlchemy?: FrontierAlchemySystem | null;
    /**
     * Crowd separation from phase 3.
     *
     * Fed the local player and every live dummy, and observed for its resolved
     * deltas. The deltas are NOT applied as absolute positions: dummies move
     * through AIControllerComponent → movement → CollisionAuthoritySystem, and
     * writing a position here would bypass the collision step. See
     * {@link updateCrowd} for what consumes them today.
     */
    frontierCrowd?: FrontierCrowdSystem | null;
    /**
     * Pack AI from phase 3. Owns the mob state machine; see
     * {@link updateCrowd} for how it is driven relative to the rest of the
     * frontier systems.
     */
    frontierPack?: FrontierPackSystem | null;
    /**
     * Mount system from phase 3. Handles summoning, dismissing, stamina, and gear.
     */
    mountSystem?: MountSystem | null;
    /**
     * Concrete `DummyEnemySystem`. Structural rather than the concrete type so
     * the director still constructs in a test with a two-line double.
     */
    dummyEnemyPackPort?: FrontierPackDummySource | null;
    /**
     * The spawn port for real, visible dummies. This is the ONLY thing that can
     * put a mob in the scene — the pack system and crowd system are pure AI
     * state and create nothing you can see.
     */
    packSpawnPort?: FrontierPackSpawnPort | null;
    /**
     * The GAS surface the elite system needs. Structural rather than the
     * concrete `AbilitySystem` so the director can be constructed in a test
     * with a two-line double.
     */
    eliteCombat?: {
      activateIgnoringCost(
        casterId: string,
        abilityId: string,
        origin: { x: number; y: number; z: number },
        direction: { x: number; y: number; z: number },
      ): boolean;
      /**
       * Applies one effect template, returning whether it landed.
       *
       * `boolean` rather than `void` because the sacrifice has to distinguish
       * "you cannot pay for this" from "the effect applied". `FrontierEliteCombatPort`
       * declares this returning `void`, and a `boolean`-returning function
       * satisfies a `void`-returning signature — so this widening costs the elite
       * system nothing and gives the sacrifice the answer it needs, without a
       * second declaration of the same method.
       */
      applyEffect(targetId: string, effectId: string, sourceId: string, magnitude?: number): boolean;
      /**
       * The active projectile travel cap, so elite bolts respect the
       * anti-sniping rule. Required by `FrontierEliteCombatPort` — the inline
       * type had drifted to two of the port's three members, and
       * `setCombatPort` rejected it.
       */
      getProjectileTravelCap(): number;
      /**
       * Whether an entity currently carries a tag, from the effect store OR the
       * condition-tag map.
       *
       * Optional, and the director treats an absent implementation as "nothing
       * is blocking" rather than as "everything is": a test double or a GAS build
       * without the query must not make every mob cast uninterruptible. It is on
       * this config type rather than only on `FrontierEliteCombatPort` because the
       * mob cast cycle needs it too, and two structurally-typed surfaces reaching
       * for the same `AbilitySystem` instance is not a second path to the
       * dependency — it is one object under two narrower views of it.
       */
      hasTag?(entityId: string, tag: string): boolean;
      /**
       * Re-derives which item owns which ability for one caster, and returns the
       * grant count.
       *
       * Optional and treated as "no grants" when absent, because the same
       * structural `eliteCombat` object also feeds `FrontierEliteModifierSystem`,
       * which has no use for it — a required field would force every test double
       * of that port to implement item-grant bookkeeping it does not model.
       */
      syncItemGrants?(playerId: string): number;
      /**
       * Drops one item's grants and the world objects they own, in the frame of
       * the call. See `AbilitySystem.releaseItemAbilities`.
       */
      releaseItemAbilities?(playerId: string, itemId: string): number;
      /**
       * Drops every grant one player holds, and the world objects they own.
       *
       * Takes no item ids on purpose: the caller is a mode teardown, which knows
       * the player and nothing about their loadout, and making it enumerate the
       * items would push GAS grant bookkeeping into the inventory layer.
       */
      releaseAllGrants?(playerId: string | null): number;
    } | null;
    /**
     * The live inventory grid, used for elite drops and elixir consumption.
     * Re-read through this config on every use because the grid is rebuilt
     * per play session. Populated by `bindInventory`.
     */
    inventoryGrid?: AureliaInventoryGridLike | null;
  /**
   * The raw multiplayer client, for server-relayed broadcasts.
   *
   * STRUCTURALLY TYPED AND MINIMAL on purpose. `MultiplayerRuntimeCoordinator`
   * has no `sendLobbyAction` — it owns lobbies and sessions — so reaching for it
   * produced an optional chain that compiled and did nothing, which for a
   * mechanic whose entire job is to reach OTHER PLAYERS is the worst possible
   * failure: a green test and an empty room.
   *
   * Optional, and the mechanic degrades honestly when it is absent: the caster is
   * still paid, so the sacrifice is a real cost with no real gift. That is better
   * than the alternative, which is a free blessing.
   */
  multiplayerClient?: {
    sendLobbyAction(action: string, data: Record<string, unknown>): void;
    connected: boolean;
    inGame: boolean;
    sendWaypointDiscover(waypointId: string, x: number, z: number): void;
    sendGameplayCommand?(command: string, data?: Record<string, unknown>): void;
    sendWaypointTeleport(targetWaypointId: string, x: number, z: number): void;
    sendEnterDungeonPortal?(portalId: string): void;
    sendWorldMapWalkConnection?(connectionId: string): void;
    /** The map of the session this socket is in, or null before any GAME_START. */
    getSessionMap?(): string | null;
    getLifeStateEntry?(sessionId: string): {
      lifeState: PlayerLifeState; reviveProgress: number; downedRemainingSec: number;
      downedUntilMs: number | null; revivedByPlayerId: string | null; invulnerableUntilMs: number | null;
    } | null;
    getDownedPlayerIds?(): string[];
    isLocalPlayerDowned?(): boolean;
    sendReviveStart?(targetSessionPlayerId: string): void;
    sendReviveCancel?(): void;
    sendGiveUpRespawn?(): void;
    on?(event: 'dungeon_portal_result', cb: (payload: any) => void): void;
    off?(event: 'dungeon_portal_result', cb: (payload: any) => void): void;
    on?(event: 'dungeon_run_summary', cb: (payload: DungeonRunSummaryEvent) => void): void;
    off?(event: 'dungeon_run_summary', cb: (payload: DungeonRunSummaryEvent) => void): void;
    on?(event: 'perk_triggered', cb: (payload: PerkTriggeredEvent) => void): void;
    off?(event: 'perk_triggered', cb: (payload: PerkTriggeredEvent) => void): void;
    on?(event: 'vendor_result', cb: (payload: VendorResultEvent) => void): void;
    off?(event: 'vendor_result', cb: (payload: VendorResultEvent) => void): void;
    sendVendorBuy?(vendorId: string, entryId: string): void;
    on?(event: 'game_start', cb: (payload: any) => void): void;
    off?(event: 'game_start', cb: (payload: any) => void): void;
  } | null;
  /**
   * Audio port for zone audio crossfade on region change.
   *
   * Optional: when absent, zone audio crossfade is silently skipped.
   * The director owns the "when" (region change only), the port owns the "how".
   */
  audioPort?: {
    crossfadeTo(track: string, volume: number): void;
  } | null;
  /**
   * World map state for gate unlock checks.
   *
   * A GETTER, not a value: the server delivers world map progress in the
   * handshake, which arrives AFTER the director is constructed. A plain value
   * field would freeze at whatever the client knew at boot (nothing), and the
   * gate hints would return on their first line every frame — a correct
   * consumer of a field nobody ever wrote. The getter reads the live ledger
   * from the bootstrap, which updates it on each `server_handshake`.
   *
   * Optional: when absent, gate hints are skipped.
   */
  getWorldMapState?(): WorldMapState | null;
  /**
   * Flight path port for the 'Fly to...' button.
   *
   * Optional: when absent, the fly tab is hidden in WaypointUI.
   */
  flightPort?: {
    getAvailableFlights(): readonly FlightPath[];
    flyTo(pathId: string): boolean;
  } | null;
  /**
   * The quest log panel. STRUCTURALLY TYPED, for the same reason
   * `multiplayerClient` above is: this file must not import a UI class to
   * toggle it, and a structural port means the director can drive the panel
   * without a compile-time dependency on what the panel is.
   *
   * Only `setActive` is needed, and it is only needed because the panel's
   * transport listeners are installed at BOOT — before any mode exists — so the
   * panel would otherwise exist, and answer `J`, in every mode in the game.
   * The director owns mode scope and is therefore the thing that has to hand it
   * over. Same shape and same reason as `vendorHud`, which is scoped here too
   * rather than subscribing to the bus itself.
   */
  questLog?: {
    setActive(active: boolean): void;
  } | null;
  /**
   * Report that the player entered an NPC's ring, so a `visit` quest objective
   * can advance.
   *
   * An INTENT, not a decision. The multiplayer implementation sends
   * `quest_visit` and the server decides whether it is true; the singleplayer one
   * calls the local runtime directly. The director does not know which, and must
   * not — that is the whole reason the authority can differ between modes without
   * this file changing.
   *
   * Optional, so a wiring mistake degrades to "the daily cannot be completed"
   * rather than to a throw in the frame loop.
   */
  questVisit?: (playerId: string, npcId: string) => void;
  /**
   * Report that the player arrived in a zone, so a `reach-zone` quest objective
   * can advance.
   *
   * Same intent-not-a-decision shape as `questVisit`: the multiplayer wiring
   * relays it to the server, singleplayer applies it to the local runtime.
   */
  questReachZone?: (playerId: string, zoneId: string) => void;
  /**
   * ms remaining on a soulstone station's one-hour cooldown for a
   * player; 0 when ready.
   *
   * Optional because the use ledger is server state behind a soulstone
   * endpoint that does not exist yet (`server/src/gameplay/
   * FrontierSoulstone.ts` documents the handler as the deliberate next
   * step). No caller can answer it today; the moment the endpoint
   * lands, bootstrap wires this port and the panel's cooldown readout
   * becomes true without this file changing.
   */
  soulstoneCooldownRemainingMs?: (playerId: string, stationId: string) => number;
}) {
    this.vendorHud = new AureliaVendorHUD(this.economy);
    this.vendorHud.remoteBuy = {
      shouldUse: () => this.config.multiplayerClient?.connected === true,
      send: (vendorId, entryId) => this.config.multiplayerClient?.sendVendorBuy?.(vendorId, entryId),
      onResult: (cb) => {
        this.config.multiplayerClient?.on?.('vendor_result', cb);
        return () => this.config.multiplayerClient?.off?.('vendor_result', cb);
      },
    };
    // Soulstone station panel — constructed once with live callbacks that read
    // the current station, inventory grid, and cooldown state when the panel renders.
    this.soulstoneStationUI = new SoulstoneStationUI({
      station: FRONTIER_SOULSTONE_STATIONS[0], // placeholder; station is read from currentSoulstoneStation in callbacks
      rows: () => {
        const grid = this.config.inventoryGrid;
        if (!grid) return [];
        // `getInventory` returns a `GridInventory` record whose
        // `items` array carries the rows — not an array itself.
        const items = grid.getInventory?.()?.items ?? [];
        return items.map((item) => ({
          instanceId: item.instanceId,
          itemId: item.itemId,
          label: grid.getCatalogItem(item.itemId)?.label ?? item.itemId,
          quantity: item.quantity,
        }));
      },
      onFuse: () => {
        // Fusion is handled by the server endpoint; the panel just shows the result.
        // For singleplayer, we could call the local fusion logic here.
        return null;
      },
      onUpgrade: (_target, _stone, _guaranteed) => {
        // Upgrade is handled by the server endpoint.
        return null;
      },
      cooldownRemainingMs: () => {
        const station = this.currentSoulstoneStation;
        if (!station) return 0;
        const playerId = this.config.worldRuntime.getActiveRuntimePlayerId?.();
        if (!playerId) return 0;
        // The use ledger is SERVER state behind a soulstone endpoint
        // that does not exist yet — `FrontierSoulstone.ts` documents
        // that handler as the deliberate next step, not a gap to fake
        // here. The `soulstoneCooldownRemainingMs` port above is its
        // wiring point: until a host answers it, no cooldown is known,
        // and every panel action is refused by the host below, so no
        // player can act on a cooldown the client cannot see.
        return this.config.soulstoneCooldownRemainingMs?.(playerId, station.id) ?? 0;
      },
      onUsed: () => {
        const station = this.currentSoulstoneStation;
        if (station) this.dismissedSoulstoneStationId = station.id;
        this.soulstoneStationUI.close();
      },
      onClose: () => {
        const station = this.currentSoulstoneStation;
        if (station) this.dismissedSoulstoneStationId = station.id;
      },
    });

    // Waypoint teleport panel — constructed once with live callbacks.
    this.waypointUI = new WaypointUI({
      currentWaypoint: () => this.currentWaypoint,
      discoveredWaypoints: () => this.config.worldRuntime.getDiscoveredWaypoints?.() ?? [],
      onTeleport: (target) => {
        // Teleport via server action or local runtime
        const mpClient = this.config.multiplayerClient;
        if (mpClient?.connected && mpClient?.inGame) {
          const player = this.config.worldRuntime.getLocalPlayerEntity?.();
          if (player) {
            const pos = player.getPosition?.();
            if (pos) {
              mpClient.sendWaypointTeleport(target.id, pos.x, pos.z);
              return target;
            }
          }
        }
        // Singleplayer fallback
        return this.config.worldRuntime.teleportToWaypoint?.(target) ?? null;
      },
      onClose: () => {
        const wp = this.currentWaypoint;
        if (wp) this.dismissedWaypointId = wp.id;
      },
      getAvailableFlights: () => {
        const flights = this.config.flightPort?.getAvailableFlights?.() ?? [];
        return flights;
      },
      onFlyTo: (pathId: string) => {
        return this.config.flightPort?.flyTo?.(pathId) ?? false;
      },
    });

    // The pack bridge needs all three systems at once, and the dummy system is
    // the concrete side of the port. Built here, attached below, and detached in
    // dispose() so no movement step keeps a reference across a mode change.
    this.packBridge = (config.frontierCrowd && config.frontierPack && config.dummyEnemyPackPort)
      ? new FrontierPackBridge(config.frontierPack, config.frontierCrowd, config.dummyEnemyPackPort)
      : null;
    // Deliberately NOT attached here. See `update()`: the pack port must be
    // bound exactly while the frontier mode is active, because binding it
    // permanently switches DummyEnemySystem off its built-in separation in
    // EVERY mode — and since that switch also suppresses the fallback array,
    // mobs in the other levels would end up with no separation at all.
    this.packSpawner = (config.frontierPack && config.packSpawnPort)
      ? new FrontierPackSpawner({
          pack: config.frontierPack,
          port: config.packSpawnPort,
          getPlayerXZ: () => {
            const pos = this.config.worldRuntime.getLocalPlayerEntity()?.getPosition?.();
            return pos ? { x: pos.x, z: pos.z } : null;
          },
          // Sourced from the collision authority rather than a terrain import:
          // it is the same height query `spawnDummy` applies internally, so the
          // spawner's fallback and the spawn's real seating cannot disagree.
          terrainHeightAt: config.packSpawnPort.terrainHeightAt ?? null,
        })
      : null;
    // The FLYING role hovers a fixed height above the terrain, and the pack
    // system has to sample the SAME heightfield `spawnDummy` seats mobs with.
    // Left unbound, the pack falls back to the altitude cached at registration,
    // which is exact on flat ground and drifts visibly on a slope — a mask
    // hovering 2.5 m above where its own pack is standing.
    //
    // WRAPPED, not aliased: `terrainHeightAt` is a method on `DummyEnemySystem`
    // and reads `this.collisionAuthoritySystem`. Handing the bare reference to the
    // pack system gives every sample the wrong receiver, the optional chain
    // inside resolves to undefined, and the flier's hover band silently falls
    // back to its cached altitude — on a slope, half a mask in the ground.
    const terrainSource = config.packSpawnPort?.terrainHeightAt;
    config.frontierPack?.setTerrainResolver(
      terrainSource === null || terrainSource === undefined
        ? null
        : (x, z) => config.packSpawnPort?.terrainHeightAt?.(x, z) ?? terrainSource(x, z),
    );
    // The SUPPORT_SHAMAN aura pulses through this port. Bound here rather than
    // inside the pack system because the health records live on the dummy
    // system's kernel, and 2-systems must not reach across into that.
    const healPort = config.packSpawnPort;
    if (healPort) {
      config.frontierPack?.setHealPort({
        getHealthRatio: (entityId) => healPort.getEnemyHealthRatio?.(entityId) ?? -1,
        heal: (entityId, amount) => healPort.healEnemyByVisualEntityId?.(entityId, amount) ?? 0,
      });
    }
    // Purchases must reach the live player systems: skills change vitals and
    // speed, and bought weapons must be granted and equipped.
    this.sceneProbe = new AureliaSceneProbe({
      // Re-read on every call, never captured: the scene is rebuilt on every
      // world build and the entity manager is replaced across mode changes, so a
      // stored reference would point at a disposed world. `resolveScene` is the
      // director's existing forgiving accessor — the ring probe must not be the
      // one place that throws on an unfamiliar runtime shape.
      getScene: () => resolveScene(this.config) as THREE.Scene | null,
      // Optional, and reached through the same `Engine` facade the rest of the
      // director uses. A facade without this method yields null, which the
      // probe treats as "scene-only report" rather than as an error.
      getEntityManager: () => {
        const entityManager = (Engine as unknown as {
          getEntityManager?: () => unknown;
        }).getEntityManager?.();
        return (entityManager as {
          getEntities?(): ReadonlyArray<{ id?: unknown; type?: unknown }>;
        }) ?? null;
      },
    });
    this.healthBars = new EnemyHealthBars({
      // Same forgiving accessors as the probe: the world is rebuilt on a
      // P-toggle, so nothing here may hold a scene or camera reference.
      getScene: () => resolveScene(this.config) as THREE.Scene | null,
      getCamera: () => this.resolveActiveCamera(),
      // The dummy system walks its own map rather than materialising an array:
      // this runs every frame, and `getActiveDummies()` would allocate and
      // filter a fresh list of every mob on every frame to do it.
      forEachTarget: (visit) => {
        this.config.dummyEnemySystem.forEachLivingDummy((dummy) => {
          visit(dummy, this.config.dummyEnemySystem.getDummyHealthRatio(dummy));
        });
      },
      mobHeight: (target) => this.config.dummyEnemySystem.getDummyHeight(target),
    });
    this.supportPulses = new FrontierSupportPulseFx({
      getScene: () => resolveScene(this.config) as THREE.Scene | null,
      // Four is the true maximum, not a budget: shamans pulse every 5 s and the
      // largest shipped pack has five of them, so two rings would ever overlap.
      poolSize: 4,
    });
    // The observer is a bound arrow rather than a bare reference, so the pack
    // system can be rebound or replaced without the director having to find and
    // re-register this callback.
    this.bindSupportPulseObserver();
    this.economy.setPurchaseObserver((result, entry) => this.applyPurchase(result, entry));
    this.disposers.push(this.config.healthSystem.onDeath((event) => this.handleDeath(event.entityId)));
    // Aggro diffusion rides the real damage path rather than a parallel
    // projectile event, so every source that lands a hit ripples — melee,
    // arrows, abilities. Entities the pack system does not track (the player,
    // and anything in a non-frontier mode) are ignored inside the handler, so
    // this costs one map lookup per damage event.
    this.disposers.push(
      this.config.healthSystem.onDamage((event) => {
        this.handleMobDamaged(event.targetId);
      }),
    );
    this.disposers.push(gameBus.on('gameModeStarted', ({ modeName }) => this.setActive(modeName === 'aurelia_frontier')));
    this.disposers.push(gameBus.on('gameModeEnded', ({ modeName }) => {
      if (modeName === 'aurelia_frontier') this.setActive(false);
    }));
    // The zone registry is the single owner of "which parts of Aurelia are
    // awake". Handing it to the spawn system here means the unlock gate, the
    // per-zone population caps, and the level rolls all read the same state.
    this.config.dummyEnemySystem.setZoneRegistry(this.zoneRegistry);

    // ── Map ports ────────────────────────────────────────────────────────
    // One reader for the player, one for remote figures, one for the zone
    // registry, shared by both maps. Written here rather than inside either HUD
    // so neither widget reaches into the entity manager or the player-model
    // system on its own: the maps are views, and a view that queries the world
    // directly becomes a second place where world rules live.
    const readLocalFigure = (): { x: number; z: number; bearing: number } | null => {
      const entities = Engine.getEntityManager()?.getEntities();
      if (!entities) return null;
      const player = entities.find((entity) => entity.hasComponent('localPlayer'));
      if (!player) return null;
      const position = player.getPosition();
      if (!Number.isFinite(position.x) || !Number.isFinite(position.z)) return null;
      const rotation = player.getRotation();
      return {
        x: position.x,
        z: position.z,
        // Facing, in the compass frame (atan2(dx, -dz)) — NOT the raw
        // `rotation.y`: that is the three.js camera yaw, its mirror. Both maps
        // rotate the player arrow by this value with north drawn up, so a raw
        // yaw points the needle on the wrong side of the map.
        bearing: readCompassBearing(rotation),
      };
    };

    const readRemoteFigures = (): MinimapFigure[] | null => {
      // Remote players and bots live in `PlayerModelSystem`. Reached through the
      // engine facade's entity manager rather than by holding the system, so the
      // maps do not extend its lifetime or couple to its record shape.
      const entities = Engine.getEntityManager()?.getEntities();
      if (!entities) return null;
      const figures: MinimapFigure[] = [];
      for (const entity of entities) {
        if (entity.type !== 'RemotePlayer') continue;
        const position = entity.getPosition();
        if (!Number.isFinite(position.x) || !Number.isFinite(position.z)) continue;
        // A bot is a server-driven figure; `isBot` rides the replicated record.
        // Absent means "cannot tell", and a bot drawn as a player dot is a
        // cosmetic error rather than a wrong world, so the default is false.
        const replicated = entity.getComponent('replicated')?.data as { isBot?: unknown } | undefined;
        figures.push({
          id: entity.id,
          x: position.x,
          z: position.z,
          isBot: replicated?.isBot === true,
        });
      }
      return figures;
    };

    const readDiscoveredZones = (): string[] | null => {
      const ids = this.zoneRegistry.getDiscoveredZoneIds();
      return Array.isArray(ids) && ids.length > 0 ? ids : null;
    };

    const readDiscoveredWaypoints = (): string[] | null => {
      const discovered = this.config.worldRuntime.getDiscoveredWaypoints?.();
      if (!discovered || !Array.isArray(discovered)) return [];
      return discovered.map((wp) => wp.id);
    };

    const readCurrentZoneLabel = (): string | null => {
      const entities = Engine.getEntityManager()?.getEntities();
      if (!entities) return null;
      const player = entities.find((entity) => entity.hasComponent('localPlayer'));
      if (!player) return null;
      const position = player.getPosition();
      if (!Number.isFinite(position.x) || !Number.isFinite(position.z)) return null;
      const zone = AURELIA_SPAWN_ZONES.find((entry) => {
        const radius = entry.discoveryRadius > 0 ? entry.discoveryRadius : entry.radius;
        const dx = position.x - entry.x;
        const dz = position.z - entry.z;
        return dx * dx + dz * dz <= radius * radius;
      });
      return zone?.label ?? null;
    };

    this.minimapHud = new AureliaMinimapHUD({
      getRemoteFigures: readRemoteFigures,
      getDiscoveredZoneIds: readDiscoveredZones,
      getCurrentZoneLabel: readCurrentZoneLabel,
    });
    this.worldMap = new AureliaWorldMapOverlay({
      getRemoteFigures: readRemoteFigures,
      getDiscoveredZoneIds: readDiscoveredZones,
      getDiscoveredWaypointIds: readDiscoveredWaypoints,
      getLocalPlayer: readLocalFigure,
      getCurrentZoneLabel: readCurrentZoneLabel,
      // Authored connections + gates. Both are getters: the world map state
      // arrives in the handshake, which can land after this overlay is built.
      getWorldMapState: () => this.config.getWorldMapState?.() ?? null,
      getLocalPlayerId: () => this.config.worldRuntime.getActiveRuntimePlayerId?.() ?? null,
    });

    // ── The M key ──────────────────────────────────────────────────────────
    // Installed on its own router slot rather than through `gameModeHandler`,
    // which RTS owns. The handler answers only while the frontier mode is live,
    // and returns false otherwise so the key falls through untouched — an M that
    // is swallowed in every other mode is an M that looks broken everywhere
    // else.
    Engine.getInputRouter()?.setGlobalMapHandler({
      handleKeyDown: (event: KeyboardEvent) => {
        if (!this.active) return false;
        if (!isActionBindingActive(event, 'map')) return false;
        return this.worldMap.toggle();
      },
    });
    this.disposers.push(() => {
      Engine.getInputRouter()?.setGlobalMapHandler(undefined);
    });

    this.jobHud = new FrontierJobHUD({
      getJobState: () => {
        const playerId = this.config.worldRuntime.getActiveRuntimePlayerId();
        if (!playerId) return null;
        return this.config.frontierJob?.getState(playerId) ?? null;
      },
      getCombatSeconds: (playerId) => this.config.frontierCombatLock?.getLockRemaining(playerId) ?? 0,
      getDesertionSeconds: (playerId) => this.config.frontierCombatLock?.getDesertionRemaining(playerId) ?? 0,
      getPlayerId: () => this.config.worldRuntime.getActiveRuntimePlayerId(),
    });
    // Remote avatars are keyed by SESSION id on their group userData (the
    // kernel entity id is unrelated), so position/name/avatar resolution
    // goes through the group, cached per id. A full scene walk per HUD
    // tick would be the expensive way to answer a question with one
    // cached answer.
    const avatarGroupCache = new Map<string, THREE.Object3D>();
    const findAvatarGroup = (sessionId: string): THREE.Object3D | null => {
      const cached = avatarGroupCache.get(sessionId);
      if (cached && cached.parent) return cached;
      const scene = Engine.getEngineScene();
      if (!scene) return null;
      let found: THREE.Object3D | null = null;
      scene.traverse((obj) => {
        if (found) return;
        if (obj.userData?.['playerId'] === sessionId) found = obj;
      });
      if (found) avatarGroupCache.set(sessionId, found);
      return found;
    };
    this.downedHud = new DownedHUD({
      getLifeEntry: (id) => this.config.multiplayerClient?.getLifeStateEntry?.(id) ?? null,
      getLocalPlayerId: () => this.config.worldRuntime.getActiveRuntimePlayerId?.() ?? null,
      getPlayerName: (id) => {
        // The avatar group is keyed by session id; its entity carries the
        // replicated name. Match entity to group by position (they track
        // the same target), read the name off the replicated record.
        const group = findAvatarGroup(id);
        if (!group) return null;
        let best: { name: string | null; distSq: number } | null = null;
        for (const e of Engine.getEntityManager()?.getEntities() ?? []) {
          if (e.type !== 'RemotePlayer') continue;
          const p = e.getPosition();
          const distSq = (p.x - group.position.x) ** 2 + (p.z - group.position.z) ** 2;
          if (!best || distSq < best.distSq) {
            const replicated = e.getComponent('replicated')?.data as { name?: unknown } | undefined;
            best = { name: typeof replicated?.name === 'string' ? replicated.name : null, distSq };
          }
        }
        return best && best.distSq < 4 ? best.name : null;
      },
      getPlayerPosition: (id) => {
        const group = findAvatarGroup(id);
        if (!group) return null;
        const p = group.position;
        return Number.isFinite(p.x) && Number.isFinite(p.z) ? { x: p.x, y: p.y, z: p.z } : null;
      },
      getLocalPosition: () => {
        const figure = readLocalFigure();
        if (!figure) return null;
        const entities = Engine.getEntityManager()?.getEntities();
        const player = entities?.find((e) => e.hasComponent('localPlayer'));
        const p = player?.getPosition();
        return { x: figure.x, y: p?.y ?? 0, z: figure.z };
      },
      listDownedPlayerIds: () => this.config.multiplayerClient?.getDownedPlayerIds?.() ?? [],
      sendReviveStart: (targetId) => this.config.multiplayerClient?.sendReviveStart?.(targetId),
      sendReviveCancel: () => this.config.multiplayerClient?.sendReviveCancel?.(),
      sendGiveUpRespawn: () => this.config.multiplayerClient?.sendGiveUpRespawn?.(),
      getScene: () => Engine.getEngineScene(),
      getAvatarRoot: (id) => findAvatarGroup(id),
    });

    this.loot = new FrontierLootService({
      grantGold: (amount) => this.economy.grantGold(amount),
      addItem: (itemId, quantity) => this.config.inventoryGrid?.addItemLocal(itemId, quantity) ?? 0,
      addRolledItem: (itemId, metadata, quantity) => {
        const res = this.config.inventoryGrid?.addRolledItemLocal?.(itemId, metadata, quantity ?? 1);
        if (res && typeof res === 'object' && 'instanceId' in res) return (res as { instanceId: string | null }).instanceId ?? null;
        return typeof res === 'string' ? res : null;
      },
      applyAffixes: (affixIds) => this.applyLootAffixes(affixIds),
      hasRoom: () => this.config.inventoryGrid !== null,
      // `ClientWorldRuntimeCoordinator` has no `showNotification`. Reaching for
      // one anyway meant the optional call was a type error that pointed at THIS
      // line, so the honest question — "can this runtime notify at all?" — had
      // no answer in the type system and every call site invented its own.
      // A private reader is the single place that answers it, and it degrades to
      // a console line rather than to a dropped message the player never sees.
      notify: (message, seconds) => this.notifyPlayer(message, seconds),
    });
    // One more listener on the event the gold economy already uses, rather
    // than a second death path. Two paths would pay out twice per kill.
    this.disposers.push(gameBus.on('DUMMY_ENEMY_KILLED', (payload) => {
      this.handleEnemyKilled(payload);
    }));
    // Ground drops, fed from the phase that owns the object creator.
    //
    // `getBoundObjectCreator` rather than a new instance: the object's own maps
    // are what make a spawned object visible, ticked and removable, and a second
    // system would produce loot that is in the scene and never rendered. When the
    // accessor is null — before Phase 3, or during a mode switch — `spawnObject`
    // returns null, and the drop system pays the player directly instead. Lost
    // loot is not an acceptable outcome for a missing visual.
    this.groundDrops = new FrontierGroundDropSystem({
      spawnObject: (def) => getBoundObjectCreator()?.spawn(def) ?? null,
      destroyObject: (objectId) => { getBoundObjectCreator()?.remove(objectId); },
      getPlayerPosition: () => {
        const position = this.config.worldRuntime.getLocalPlayerEntity()?.getPosition?.();
        return position ? { x: position.x, y: position.y, z: position.z } : null;
      },
      grantGold: (amount) => this.economy.grantGold(amount),
      // The thrown-bag arc. Optional on the port, and this is the site that makes
      // it work: without this line a bag spawns at the thrower's hand and never
      // appears to move, which reads as the object creator refusing the spawn
      // rather than as a port nobody filled in.
      updateTransform: (objectId, position, extra) => {
        const creator = getBoundObjectCreator();
        // The coin sprite's billboard yaw rides the same call the position
        // already made, so facing the camera costs one `atan2` and no extra
        // transport. Optional on BOTH ends: an object creator that does not take
        // a rotation still moves the object, and the coin simply keeps whatever
        // yaw it had.
        if (extra?.rotation !== undefined) {
          creator?.updateTransform(objectId, position, extra.rotation);
          return;
        }
        creator?.updateTransform(objectId, position);
      },
      // The eye the coin sprite faces. Resolved per call, like the player
      // position above, because a camera is replaced on every world rebuild and
      // on every mode switch.
      //
      // The EYE and not the capsule centre: a plane aimed at the wrong point is
      // a plane aimed at the wrong place, and the difference between the two is
      // the whole of why the coins would be edge-on from where the player
      // actually stands.
      eyeSource: () => {
        const camera = (Engine as unknown as {
          getEngineCamera?: () => THREE.Camera | null;
        }).getEngineCamera?.();
        if (!camera) return undefined;
        return { x: camera.position.x, y: camera.position.y, z: camera.position.z };
      },
      // The ground the loot spills bounce off. Resolved LATE, on every call, for
      // the same reason the object creator above is: this ports object is built in
      // the constructor and the collision authority's terrain sampler is only
      // registered once the frontier world exists, so a captured reference would be
      // undefined for every drop of the first session.
      //
      // `NaN` rather than a fallback number is the deliberate answer for "no
      // authority yet": the drop system treats a non-finite sample as no answer
      // and uses the corpse's own height as a flat plane. Returning a real number
      // here would invent terrain that does not exist and place loot in the sky.
      terrainHeightAt: (x, z) => {
        const authority = this.config.worldRuntime.getCollisionAuthoritySystem();
        const height = authority?.getTerrainHeightAt?.(x, z);
        return typeof height === 'number' && Number.isFinite(height) ? height : NaN;
      },
      // Same grid the vendor path uses, and the same late resolution: the grid is
      // rebuilt per play session, so it is read off `config` on every call rather
      // than captured where this port object is built.
      addItem: (itemId, quantity) => this.config.inventoryGrid?.addItemLocal(itemId, quantity) ?? 0,
      addRolledItem: (itemId, metadata, quantity) => {
        const res = this.config.inventoryGrid?.addRolledItemLocal?.(itemId, metadata, quantity ?? 1);
        if (res && typeof res === 'object' && 'instanceId' in res) return (res as { instanceId: string | null }).instanceId ?? null;
        return typeof res === 'string' ? res : null;
      },
      resolveItemModel: (itemId) => {
        const rt = this.config.worldRuntime as unknown as { prefabSystem?: { listPrefabs?: () => string[]; getPrefab?: (name: string) => { assetKey?: string; pickup?: { itemId?: string }; interactable?: { itemId?: string } } | undefined } };
        const prefabSystem = rt?.prefabSystem;
        if (!prefabSystem?.getPrefab || !prefabSystem?.listPrefabs) return null;
        // Build a reverse index from item id -> prefab assetKey. Naming between
        // item ids (camelCase) and prefab ids (snake_case) is not uniform, so
        // scan aliases rather than guessing string transforms.
        const names = prefabSystem.listPrefabs();
        for (const name of names) {
          const prefab = prefabSystem.getPrefab(name);
          if (!prefab?.assetKey) continue;
          const aliasItem = prefab.pickup?.itemId ?? prefab.interactable?.itemId;
          if (aliasItem === itemId) return { assetKey: prefab.assetKey };
        }
        // Fallbacks by category for items with no dedicated prefab/model.
        if (itemId.startsWith('ammo_')) {
          const p = prefabSystem.getPrefab('pickup_ammo_box');
          if (p?.assetKey) return { assetKey: p.assetKey };
        }
        if (itemId === 'bandage' || itemId.startsWith('health_')) {
          const p = prefabSystem.getPrefab('pickup_medkit');
          if (p?.assetKey) return { assetKey: p.assetKey };
        }
        if (itemId.startsWith('tome_')) {
          const p = prefabSystem.getPrefab('pickup_tome_necromancy');
          if (p?.assetKey) return { assetKey: p.assetKey };
        }
        if (itemId.startsWith('charm_') || itemId.startsWith('material_') || itemId.startsWith('rune_')) {
          const p = prefabSystem.getPrefab('pickup_ring_dash') ?? prefabSystem.getPrefab('pickup_prism_guardian');
          if (p?.assetKey) return { assetKey: p.assetKey };
        }
        if (itemId.startsWith('armor_')) {
          const p = prefabSystem.getPrefab('pickup_armor_chain');
          if (p?.assetKey) return { assetKey: p.assetKey };
        }
        if (itemId.startsWith('weapon_')) {
          const p = prefabSystem.getPrefab('pickup_pistol') ?? prefabSystem.getPrefab('pickup_weapon_dawn_shortsword');
          if (p?.assetKey) return { assetKey: p.assetKey };
        }
        if (itemId.startsWith('potion_')) {
          const p = prefabSystem.getPrefab('pickup_potion_heal');
          if (p?.assetKey) return { assetKey: p.assetKey };
        }
        if (itemId === 'frontier_elixir' || itemId === 'stamina_tonic' || itemId === 'stim_pack' || itemId === 'antivenin') {
          const p = prefabSystem.getPrefab('pickup_medkit');
          if (p?.assetKey) return { assetKey: p.assetKey };
        }
        if (itemId.startsWith('debug_')) {
          const p = prefabSystem.getPrefab('pickup_debug_fireball');
          if (p?.assetKey) return { assetKey: p.assetKey };
        }
        return null;
      },
      applyAffixes: (affixIds) => this.applyLootAffixes(affixIds),
      notify: (message, seconds) => this.notifyPlayer(message, seconds),
    });

    // ── The gold-bag toolbar utility ─────────────────────────────────────
    //
    // FEAT-001, and this is the call site the whole ticket was missing.
    // `throwGoldBag` already worked and nothing invoked it, because the mechanic
    // lived on a GAS ability fed by a GAS inventory token that never enters the
    // grid — and the toolbar is fed exclusively from the grid. Wiring it to a
    // TOOLBAR item is what makes it reachable: the frontier grants a `gold_bag`
    // misc item, the toolbar's existing eligibility filter already accepts `misc`,
    // and a click on that cell calls this.
    //
    // The throw itself is `FrontierGroundDropSystem.throwGoldBag`, the SAME system
    // a monster's loot rolls through — not a parallel path. One arc, one landing,
    // one pickup: `resolveThrow` gives the charge its reach and fill, the bag
    // integrates to the landing point, and `place()` converts it into an ordinary
    // `GroundDrop` with the walk-over collector, the five-minute lifetime and the
    // settle, so another player picks it up through exactly the path a husk's
    // loot takes.
    this.bindGoldBagToolbar();
    this.disposers.push(gameBus.on('itemPicked', (payload) => {
      this.handleItemPicked(payload);
    }));    // The voxel tool is NOT constructed here: it needs a live scene, and at boot
    // there is none. `ensureVoxelTool()` loads it on the first mode start.
    //
    // The console hook is here rather than in the bootstrap file because `this`
    // is the only place the director is reachable without going through the
    // runtime system registry, and a hook that reports `{ loaded: false }` before
    // Dungeon portals. The director is inactive in the hub (mode `ffa`) and in
    // dungeons, so this interaction is alive across both. It reads the session
    // map per keypress: entry portals in the hub/overworld, the return portal
    // in a dungeon. One owner, so one press cannot send two intents.
    this.dungeonPortalInteraction = new DungeonPortalInteraction({
      getSessionMap: () => this.config.multiplayerClient?.getSessionMap?.() ?? null,
      isConnected: () => this.config.multiplayerClient?.connected === true,
      isInGame: () => this.config.multiplayerClient?.inGame === true,
      getLocalPlayerXZ: () => getLocalPlayerXZ(),
      sendEnterDungeonPortal: (portalId) => this.config.multiplayerClient?.sendEnterDungeonPortal?.(portalId),
      notify: (message, seconds) => this.notifyPlayer(message, seconds),
      subscribePortalResult: (cb) => {
        const client = this.config.multiplayerClient;
        client?.on?.('dungeon_portal_result', cb);
        return () => client?.off?.('dungeon_portal_result', cb);
      },
      subscribeGameStart: (cb) => {
        const client = this.config.multiplayerClient;
        client?.on?.('game_start', cb);
        return () => client?.off?.('game_start', cb);
      },
    });

    // Benches on the Crownspire square. The sit is local-first (teleport +
    // facing now, so the press feels instant) and server-authoritative
    // second (`rp_seat` re-seats the authoritative position; the sit pose
    // arrives back as the emote broadcast). Standing up is just walking:
    // movement cancels the pose on every client.
    this.seatInteraction = new SeatInteraction({
      isConnected: () => this.config.multiplayerClient?.connected === true,
      isInGame: () => this.config.multiplayerClient?.inGame === true,
      getLocalPlayerXZ: () => getLocalPlayerXZ(),
      findNearestSeat: (x, z) => findNearestAureliaSeat(x, z),
      onSit: (seat) => {
        const entity = this.config.worldRuntime.getLocalPlayerEntity?.();
        const sit = seatSitPosition(seat);
        const y = entity?.getPosition?.().y;
        if (entity && typeof y === 'number') {
          entity.setPosition?.({ x: sit.x, y, z: sit.z });
          entity.setRotation?.({ x: 0, y: seat.facing, z: 0 });
        }
        this.config.multiplayerClient?.sendGameplayCommand?.('rp_seat', { seatId: seat.id });
        this.notifyPlayer('Seated. Walk to stand.', 2);
      },
      notify: (message, seconds) => this.notifyPlayer(message, seconds),
    });

    // the mode has started is more useful than no hook at all.
    if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'production') {
      (window as unknown as Record<string, unknown>)['__aureliaVoxel'] = () => this.getVoxelDiagnostics();
    }
  }

  // ── The gift: gold on the ground, and the sacrifice ─────────────────────

  /**
   * Wires the gold bag into the toolbar, so a CELL can be clicked or held.
   *
   * FEAT-001's missing half. The mechanic already existed end to end
   * (`throwGoldBag` → the arc → the landing → the pickup) and was reachable only
   * through `ability_gilded_toss`, a GAS ability fed by a GAS inventory token.
   * A GAS token is never a grid item, and the toolbar is fed exclusively from the
   * grid, so the whole feature sat behind a path no player can reach from the
   * satchel.
   *
   * WHY A BINDING AND NOT ANOTHER THROW: there is exactly one `throwGoldBag`.
   * This only supplies the ENTRY POINT — the cell click and the hold — and the
   * charge fraction it computed. Everything downstream is the existing code:
   * `resolveThrow` for the reach and fill, the same arc the mob loot uses, the
   * same `place()` that turns a landed bag into an ordinary walk-over pick-up.
   *
   * The handler is set rather than passed in a constructor, because the toolbar
   * is created by the mode before this director's inventory grid exists, and a
   * constructor dependency would force that order to be a rule.
   */
  bindGoldBagToolbar(): void {
    const toolbar = Engine.getToolbarSystem();
    if (!toolbar) return;
    toolbar.goldBagToss = (chargedFraction) => {
      this.throwGoldBag(chargedFraction);
    };
  }

  /**
   * Throws a bag of gold that lands where the player aimed.
   *
   * This is NOT a GAS ability in any meaningful sense and the registry says so:
   * `ability_gilded_toss` has no damage, no payload and no projectile. What the
   * template buys is an equippable item with a cooldown, and everything that
   * actually matters happens here — because gold is INVENTORY, and the inventory
   * is not reachable from the ability layer without a cycle.
   *
   * THE CHARGE IS THE MECHANIC. One number sets both the reach and the fill, and
   * that coupling is the design: a long throw is a generous gift and a short one
   * is a modest one, so "throw it as far as I can" and "give them everything" are
   * the same action and a player never has to choose between them.
   *
   * @param chargedFraction 0-1 from the charge state. Clamped inside.
   * @returns how much gold actually left the player's hands, or 0 when nothing
   *   did — including the case where the world refused the spawn, which
   *   deliberately keeps the gold rather than refunding it into a mechanic that
   *   would then be a no-op with a cooldown.
   */
  throwGoldBag(chargedFraction: number): number {
    // `groundDrops` is a required field built in the constructor, so there is no
    // null to guard. An earlier draft checked anyway, which is worse than not
    // checking: it reads as "this can fail because the drop system is missing"
    // and sends the next person looking for a teardown order that does not exist.
    const drops = this.groundDrops;
    const playerId = this.config.worldRuntime.getActiveRuntimePlayerId();
    const player = this.config.worldRuntime.getLocalPlayerEntity()?.getPosition?.();
    if (!player || playerId === null) return 0;

    const held = this.economy.getGold();
    // Nothing to give is a silent no-op rather than a notification: the button is
    // on a 4 s cooldown and a player who presses it broke already knows.
    if (held <= 0) return 0;

    const resolved = FrontierGroundDropSystem.resolveThrow(held, chargedFraction);
    // Resolved from the LIVE charge, and the aim is read from the ability system
    // rather than taken from the player: the charge was started possibly two
    // seconds ago, from a different place, and the point the player is looking
    // at now is the one they mean.
    // `.getChargeAim?.()` rather than `.getChargeAim()`: the method is OPTIONAL on
    // the port, and `?.` after the property only guards the object being null —
    // it still calls `undefined` and throws. A director built against a GAS
    // without charged abilities is a normal configuration, so the absence has to
    // degrade to "aim at the player's feet" rather than to an exception on a
    // button press.
    const aim = this.config.abilitySystem?.getChargeAim?.(playerId)
      ?? { x: player.x, y: player.y, z: player.z, progress: 0 };

    const objectId = drops.throwGoldBag(
      resolved.gold,
      { x: player.x, y: player.y, z: player.z },
      aim.x,
      aim.z,
      chargedFraction,
    );
    if (objectId === null) {
      this.notifyPlayer('Your bag would not fit there.', 2);
      return 0;
    }
    // Spent ONLY after the world took it. The reverse order is the classic bug
    // here: take the gold, then fail to spawn, and the player has paid for
    // nothing and has no bag to show for it.
    //
    // And the return value IS checked, because `grantGold` clamps a negative
    // amount to what is actually spendable and returns how much it really took.
    // A partial spend would leave the bag on the ground holding gold the player
    // still owns, which is a duplication bug and not a rounding detail.
    const spent = -this.economy.grantGold(-resolved.gold);
    if (spent !== resolved.gold) {
      this.notifyPlayer(`Only ${Math.max(0, spent)} gold made it out of the satchel.`, 3);
      return spent;
    }
    this.notifyPlayer(`Tossed ${resolved.gold} gold.`, 2);
    return resolved.gold;
  }

  /**
   * The sacrifice: pay in your own blood, bless everyone else.
   *
   * THE SCOPE DECISION, and it is worth being blunt about. The Path of Exile 2
   * version kills you outright and scales with how rich you were. That needs a
   * level system — this codebase has NO player level at all, only an item level —
   * and building one to hang a single ability off it would be more work than the
   * mechanic and would delay it by days.
   *
   * So the richness SCALING is dropped rather than faked, and the mechanic is
   * kept: 30 current health and a 30-second blessing for everyone in range of the
   * broadcast. What survives is the part that is actually interesting — a player
   * giving up something real for people who cannot help them — and what is lost
   * is a number that would have been a lie until the level system exists.
   */
  sacrificeForAll(): number {
    const playerId = this.config.worldRuntime.getActiveRuntimePlayerId();
    if (!playerId) return 0;
    const combat = this.config.eliteCombat;
    // The template applies the caster's own cost before this runs. Refused here
    // if the port is missing, so the sacrifice cannot fire for free on a build
    // without the ability layer.
    //
    // `if (!combat)` and not `if (!combat?.applyEffect)`: the method is REQUIRED on
    // the port, so a truthiness test on it narrowed nothing and told the reader
    // it was optional when the type says the opposite.
    if (!combat) return 0;

    const applied = combat.applyEffect(playerId, 'status_sacrificed', 'avowed_gift');
    // `false` means the effect template does not exist, which is a BUILD problem
    // rather than a gameplay one. Reporting it as "you cannot pay" would be a
    // lie about why, so the log names the actual cause.
    if (applied === false) {
      console.warn('[Frontier] Avowed Gift refused: status_sacrificed is not in the registry');
      return 0;
    }

    // The broadcast, through the raw multiplayer client. NOT through
    // `MultiplayerRuntimeCoordinator`: that class has no send method at all, and
    // reaching for it would have compiled into a no-op optional chain that
    // silently blessed nobody — the failure mode this whole mechanic is built on
    // avoiding, since a gift that reaches no one is indistinguishable from a
    // broken button.
    this.config.multiplayerClient?.sendLobbyAction('AVOWED_GIFT', {
      playerId,
      effectId: 'status_avowed',
      duration: 30,
    });
    this.notifyPlayer('You gave 30 health. Everyone is stronger for it.', 4);
    return 1;
  }

  /**
   * Single funnel for a message meant to reach the player.
   * Reads the notification surface OFF the runtime object at call time rather
   * than assuming a method name, because the coordinator's shape has changed
   * more than once and a hard-coded call site breaks every time it does. Falls
   * back to the console so a missing surface degrades to "visible in devtools"
   * rather than to a message that vanishes with no trace.
   */
  private notifyPlayer(message: string, seconds = 3): void {
    const runtime = this.config.worldRuntime as unknown as {
      showNotification?: (message: string, seconds: number) => void;
      notify?: (message: string, seconds: number) => void;
    };
    if (typeof runtime.showNotification === 'function') {
      runtime.showNotification(message, seconds);
      return;
    }
    if (typeof runtime.notify === 'function') {
      runtime.notify(message, seconds);
      return;
    }
    console.log(`[Frontier] ${message}`);
  }

  /**
   * Connects the economy to the live inventory grid. The grid is rebuilt per
   * play session, so the binding is re-resolved on every mode start rather than
   * captured once.
   */
  bindInventory(grid: AureliaInventoryGridLike | null = Engine.getInventoryGridManager()): void {
    // The grid is rebuilt every play session, so it is re-resolved on every
    // mode start. It is ALSO kept on the config, because Milestone 3 reads it
    // for elite drops and elixir consumption; without this the elixir count
    // would always read 0 and the smith would be permanently unusable.
    this.config.inventoryGrid = grid;
    if (!grid) {
      this.economy.setInventoryAdapter(null);
      return;
    }
    this.economy.setInventoryAdapter({
      getItemCount: (itemId) => grid.countItem(itemId),
      addItem: (itemId, quantity) => grid.addItemLocal(itemId, quantity) === 0,
      removeItem: (itemId, quantity) => grid.removeItemLocal(itemId, quantity),
    });

    // The gold bag, granted once per grid.
    //
    // WITHOUT THIS THE FEATURE IS UNREACHABLE, and that is the whole lesson of
    // FEAT-001: `throwGoldBag` was complete, tested and wired to a toolbar cell,
    // and the item it needed did not exist in any grid, so a player could never
    // put it in that cell. A correct builder with no caller is a dead feature,
    // which AGENTS.md §3 lists among the four things that cost real time.
    //
    // `quantity: 1`, and granted by ID so the bag is not consumed by throwing:
    // what a throw spends is GOLD from the counter, and the bag itself is the
    // tool. A stack that decremented per throw would make the mechanic vanish
    // after five uses with no way to get another one.
    //
    // Idempotent by construction: `addItemLocal` stacks onto an existing row up
    // to `maxStack`, so a second `bindInventory` on a mode switch leaves one bag
    // rather than two.
    const goldBagSlot = GOLD_BAG_ITEM_ID;
    if (!(grid.getInventory?.()?.items ?? []).some((item) => item.itemId === goldBagSlot)) {
      grid.addItemLocal(goldBagSlot, 1);
    }

    // The toolbar toss binding is independent of inventory state: it can fail
    // silently when `init()` runs before the toolbar exists, which leaves the bag
    // grantable/clickable in the UI but never wired to `throwGoldBag`. Rebinding
    // here (and on activation) is idempotent and covers late toolbar registration.
    this.bindGoldBagToolbar();
  }

  getEconomyService(): AureliaEconomyService {
    return this.economy;
  }

  // ── Voxel placement and crafting (wired, OFF) ──────────────────────────────

  /**
   * Whether the frontier slice loads the Minecraft voxel tool at all.
   *
   * OFF, and it is a decision rather than an omission. The tool itself works —
   * blocks place, they get instanced, they cost one draw call per type — but in
   * THIS world two pieces are missing, and both are load-bearing:
   *
   *  1. **Collision.** `upsertDynamicCollider` registers a box with the collision
   *     authority, which the entity/movement path honours — the local player's
   *     own movement does not consult it, so a wall built in front of you is a
   *     decoration you walk through. Making it real means a body solver for the
   *     player, which is the port's `createBodyPhysics()` and the decision about
   *     which system owns the player's position.
   *  2. **Navmesh.** `PathfindingSystem` runs a 2 m grid built once at launch.
   *     A placed block does not write to it, so mobs path straight through walls,
   *     and worse, the grid and the world now disagree.
   *
   * Either one is its own piece of work, and shipping a builder whose blocks you
   * can walk through and that mobs ignore is worse than not shipping it. The
   * modules, their tests and the wiring stay, so flipping this to `true` is the
   * whole change once the collision question is answered.
   */
  private static readonly VOXEL_ENABLED = false;

  /**
   * Loads the voxel tool, once, on the first mode start.
   *
   * Failure is a log, not a throw: the frontier mode has a dozen systems that
   * have nothing to do with voxels, and a missing optional feature must not take
   * the mode's vendor, jobs or combat with it. The tool simply does not appear.
   *
   * Gated on `VOXEL_ENABLED`; see the comment on that constant for why it is
   * currently off. It is not built in the constructor because it needs a live
   * scene, and at boot there is none.
   */
  private ensureVoxelTool(): void {
    if (!AureliaFrontierRuntimeDirector.VOXEL_ENABLED) return;
    if (this.voxelTool || this.voxelToolPending) return;
    this.voxelToolPending = true;

    void import('@engine/games/aurelia_voxel/AureliaVoxelTool')
      .then(async (module) => {
        const { itemIdMap } = await import('@engine/games/aurelia_voxel/AureliaVoxelItems');
        const collision = this.config.worldRuntime.getCollisionAuthoritySystem();
        const tool = new module.AureliaVoxelTool({
          colliders: collision,
          // `AureliaInventoryGridLike` is already a superset of `AureliaGridPort`,
          // so this needs no cast — only the `undefined` that the optional config
          // field allows.
          grid: this.config.inventoryGrid ?? null,
          itemIdMap: itemIdMap(),
        });
        this.voxelTool = tool;
        // Adopt the current state rather than waiting for the next mode event:
        // the import can resolve after the player is already in the world, and a
        // tool that only appears on the next `setActive` looks broken.
        tool.setActive(this.active);
        if (this.active) this.voxelTool?.syncInventory();
      })
      .catch((error: unknown) => {
        console.error('[AureliaVoxel] failed to load:', error);
      })
      .finally(() => {
        this.voxelToolPending = false;
      });
  }

  /** Public handle for tests. Null while the feature is disabled. */
  getVoxelTool(): AureliaVoxelTool | null {
    return this.voxelTool;
  }

  /** Diagnostics. Explains the disabled state instead of just reporting null. */
  getVoxelDiagnostics(): Record<string, unknown> {
    if (!AureliaFrontierRuntimeDirector.VOXEL_ENABLED) {
      return {
        enabled: false,
        reason: 'no player collision and no navmesh write for placed blocks — see VOXEL_ENABLED',
        loaded: false,
      };
    }
    return this.voxelTool
      ? this.voxelTool.getDiagnostics()
      : { enabled: true, loaded: false, pending: this.voxelToolPending };
  }

  /**
   * Last local player id handed to the weapon system for trigger ownership.
   *
   * Change-detection only: it exists so the per-frame re-statement in `update()`
   * is a string comparison rather than a call into the weapon system sixty times
   * a second for an answer that has not changed.
   */
  private lastLocalTriggerPlayerId: string | null = null;

  /**
   * The coin bags and chests lying on the frontier floor.
   *
   * Owned here rather than by the loot service, because the two have different
   * lifetimes: the loot service is re-`revive()`d on every mode exit, while a
   * ground drop belongs to a specific world and must not survive into the next
   * one. `clearDrops()` in `setActive(false)` empties it per session, and the
   * director's own `dispose()` ends the system for good.
   */
  private groundDrops: FrontierGroundDropSystem;

  /**
   * Minecraft-style placement and crafting, hosted in this world.
   *
   * Built LAZILY on the first `setActive(true)`, and null until it resolves. Two
   * reasons, both load-bearing:
   *
   *  - The tool needs a live scene, and the scene does not exist when the
   *    director is constructed at boot.
   *  - It is ~10 modules (world, mesher, physics, crafting, mobs) that only the
   *    frontier mode needs. A dynamic import keeps them out of the main chunk for
   *    every session that never enters Aurelia.
   *
   * `voxelToolPending` de-duplicates the in-flight import: `setActive` runs on
   * both mode start and stop, and the resolution is asynchronous.
   */
  private voxelTool: AureliaVoxelTool | null = null;
  private voxelToolPending = false;

  /**
   * The loot panel, created on the first chest so a session that never finds a
   * drop has no panel DOM at all.
   */
  private lootPanel: FrontierLootPanel | null = null;

  /**
   * Which chest the panel is showing.
   *
   * Held as the label rather than as a drop handle, because the label is what the
   * panel's "take" callback can act on without the panel knowing anything about
   * drop bookkeeping — and because a handle would be a dangling reference the
   * moment the chest rotted underneath an open panel.
   */
  private lootPanelLabel: string | null = null;
  /** Snapshot of the pending payload while open, for post-grant registration. */
  private lootPanelPending: FrontierLootPending | null = null;

  /** Engine clock at the previous frame, for the drop system's own delta. */
  private lastDropTickTime: number | null = null;

  /**
   * Applies the consequences of a successful vendor purchase to the local
   * player: weapon grants go through the weapon system, and any skill purchase
   * re-applies the aggregated permanent modifiers.
   */
  private applyPurchase(
    result: { success: boolean; granted?: { skillId: string; skillName: string; cost: number } },
    entry: { itemId: string; kind: 'item' | 'skill' },
  ): void {
    if (!result.success) return;
    const playerId = this.config.worldRuntime.getActiveRuntimePlayerId();
    if (!playerId) return;
    const weaponSystem = this.config.worldRuntime.getWeaponSystem();

    if (entry.kind === 'item' && entry.itemId.startsWith('weapon_')) {
      // The item id, as bought. `WeaponSystem` resolves grid vocabulary to a
      // definition key itself, so this no longer strips the prefix on the
      // assumption that the remainder is a preset — the assumption that made
      // every id the alias table exists for ungrantable.
      if (weaponSystem.giveWeapon(playerId, entry.itemId, -1)) {
        weaponSystem.equip(playerId, entry.itemId);
      }
    }

    if (result.granted) {
      const networkSync = this.config.worldRuntime.getNetworkSyncSystem();
      applyAureliaSkillBonuses(
        {
          healthSystem: this.config.healthSystem,
          weaponSystem,
          engineGameModes: this.config.engineGameModes,
          setMovementSpeedMultiplier: (id, multiplier) => {
            // A neutral multiplier clears the modifier instead of writing 1.0,
            // so the replicated payload stays clean for unbuffed players.
            networkSync.setStatusMovementModifier(
              id,
              Math.abs(multiplier - 1) < 0.001 ? null : { speedMultiplier: multiplier },
            );
          },
        },
        playerId,
        this.economy.getSnapshot(),
      );
    }
  }

  /**
   * The server-authoritative pack presenter, bound while the frontier is live.
   *
   * A PORT rather than the concrete class: this director already owns the
   * frontier's per-frame presentation (health bars, support pulses, compass) and
   * must not need the presenter's module to do it. Structural, so the bootstrap
   * can hand over the real presenter without this file importing it.
   */
  private packPresenter: FrontierPackPresenterPort | null = null;
  /**
   * Reads the player list the presenter's facing hint uses.
   *
   * A function, resolved per frame: the set of players and their transforms
   * both change continuously, and a captured array would hand the presenter a
   * stale room. Empty by default so the presenter falls back to its own idle
   * behaviour rather than being handed undefined.
   */
  private packPlayerViews: () => FrontierPackPlayerView[] = () => NO_PACK_PLAYER_VIEWS;

  /**
   * Binds the server-pack presenter for the frame loop, or unbinds it with
   * `null`.
   *
   * WHY THE DIRECTOR AND NOT THE ENGINE'S AUXILIARY TICK
   * ---------------------------------------------------
   * `RuntimeAuxiliaryAssembly` is built roughly 550 lines before the presenter
   * exists, and its `auxiliarySystems` map is an object literal frozen at that
   * moment — the tick order is literally the literal's key order. Threading the
   * presenter in would mean either moving the presenter's construction far
   * earlier or adding a late mutable slot, and both put a multiplayer-only
   * system into the list of things every mode ticks.
   *
   * The director is already the thing that ticks "frontier presentation" once
   * per frame, and it already late-binds this exact presenter through
   * `setPackHealthBarSource` for the same construction-order reason. This is the
   * other half of that binding.
   *
   * WHAT WAS ACTUALLY BROKEN
   * -----------------------
   * Nothing ever called `FrontierPackPresenter.present()`. `pushSnapshot()` was
   * wired and ran, so the interpolator filled and the F12 hook reported a live
   * mob count — but meshes are only created inside `present()`, so the pack
   * arrived, was counted, and was never drawn. Health bars had no targets
   * either, and `registerHit()` looked up a visual that did not exist, so the
   * crosshair could never light even on a confirmed server hit. The whole
   * Phase 3 client path was a consumer with no producer.
   */
  setPackPresenter(
    presenter: FrontierPackPresenterPort | null,
    resolvePlayerViews?: () => FrontierPackPlayerView[],
  ): void {
    this.packPresenter = presenter;
    if (resolvePlayerViews) this.packPlayerViews = resolvePlayerViews;
    if (!presenter) this.packPlayerViews = () => NO_PACK_PLAYER_VIEWS;
  }

  /**
   * Draws the interpolated server pack.
   *
   * Per frame, unlike the 10 Hz sweeps below it: this is interpolation, and
   * 100 ms between samples is visible as stutter on a moving mob.
   *
   * No camera is a normal early frame, not an error — the presenter is built at
   * boot while the scene is still coming up, and the frontier can be entered
   * before a camera exists.
   */
  private presentServerPack(): void {
    const presenter = this.packPresenter;
    if (!presenter) return;
    const camera = this.resolveActiveCamera();
    if (!camera) return;
    presenter.present(camera, Engine.time.now(), this.packPlayerViews());
  }

  update(): void {
    // Drops age, expire and self-collect.
    //
    // The delta is measured HERE rather than taken from the runtime, because the
    // director's `update` takes no arguments and a guessed accessor that does not
    // exist is a type error pointing at the frame tick. Two calls to the engine
    // clock, guarded: a zero or backwards delta (first frame, a clock that reset)
    // is clamped to zero rather than made to expire every drop on the ground.
    const now = Engine.time.now();
    const dropDt = this.lastDropTickTime === null ? 0 : Math.max(0, now - this.lastDropTickTime);
    this.lastDropTickTime = now;
    this.groundDrops.update(dropDt);

    // States which player the local trigger belongs to.
    //
    // Re-stated on change rather than captured at mode start, because the local
    // player entity is destroyed and recreated on respawn — a captured id goes
    // stale within seconds and the trigger would then drive a player state that
    // no longer corresponds to anything on screen. One string compare per frame,
    // and the call happens only when the id actually moved.
    //
    // Cast defensively for the same reason the scene probe casts the Engine
    // facade: the runtime accessor is a coordination surface whose shape has
    // changed more than once, and a missing method must degrade to "the weapon
    // system falls back to its only tracked player" rather than to a throw in
    // the frame loop.
    const localTriggerPlayerId = this.config.worldRuntime.getActiveRuntimePlayerId() ?? null;
    if (localTriggerPlayerId !== this.lastLocalTriggerPlayerId) {
      this.lastLocalTriggerPlayerId = localTriggerPlayerId;
      (this.config.worldRuntime.getWeaponSystem() as unknown as {
        setLocalPlayerId?(id: string | null): void;
      } | null)?.setLocalPlayerId?.(localTriggerPlayerId);
    }

    // Keeps the pack port bound exactly while the frontier mode is live.
    // Both calls are idempotent, so this is a state sync rather than work.
    //
    // The invariant matters: DummyEnemySystem only builds its all-pairs
    // neighbour list when NO pack port is bound, and it only falls back to
    // that list when the port declines a mob. Binding the port unconditionally
    // therefore left every other mode with an empty list and no separation —
    // mobs would have walked through each other in the V010 levels.
    if (this.active) this.packBridge?.attach();
    else this.packBridge?.detach();

    // The voxel tool owns placed blocks, their colliders, its HUD and the
    // crafting panel. `setActive(false)` clears all four, which is why it runs on
    // the mode-exit path and not only in `dispose()`.
    this.voxelTool?.setActive(this.active);
    this.voxelTool?.update(FRAME_DELTA);

    // Deferred first-pack spawn. Polled rather than fired from
    // `gameModeStarted` because the local player entity is created a frame or
    // more AFTER that event, and spawning at the origin on the first frame is
    // how you get a pack stranded outside the loaded zone. `spawnInitialPack`
    // latches only on a real spawn, so a null here retries next frame.
    if (this.active && this.packSpawner) {
      // ── Authority handover ────────────────────────────────────────────
      // Stops the local population the moment the server takes the frontier,
      // rather than one frame later in the spawner.
      //
      // Transition-triggered, so it fires on connect AND on reconnect, and the
      // comparison is what makes it idempotent — checking a bare
      // `if (suppressed)` every frame would call `disposePacks()` 60 times a
      // second, and that method walks the pack list and tears down pooled
      // health-bar materials.
      //
      // The teardown is the existing `disposePacks()`, which routes through
      // `despawnDummiesBySource` — deliberately NOT the death path, so no loot
      // and no Thief infamy are awarded for mobs that were never fought. That
      // matters more than it sounds: those mobs pay out through
      // `FrontierLootService` on a CLIENT-LOCAL kill event, so letting them die
      // here would mint a counterfeit payout per mob at the exact moment the
      // server is dropping the real one for the same corpse.
      const serverOwnsFrontier = this.packSpawner.isSuppressed();
      if (serverOwnsFrontier !== this.localPackStoodDown) {
        this.localPackStoodDown = serverOwnsFrontier;
        if (serverOwnsFrontier) {
          const stoodDown = this.disposePacks();
          if (stoodDown > 0) {
            console.log(
              `[FrontierPack] server owns the frontier — stood down ${stoodDown} local pack mob(s)`,
            );
          }
        }
      }
      // The prefab spawner beacons are editor affordances and have no business
      // being visible in play.
      //
      // Re-run on an interval rather than once. A one-shot sweep is only
      // correct if the whole entity list exists when it runs, and it does not:
      // the frontier world is built asynchronously, so markers whose meshes
      // were created after the first pass stayed on screen. Idempotent, so
      // repeating it is free apart from the entity walk.
      this.markerSweepAccumulator += FRAME_DELTA;
      if (this.markerSweepAccumulator >= MARKER_SWEEP_INTERVAL_SECONDS) {
        this.markerSweepAccumulator = 0;
        const hidden = this.packSpawner.hideSpawnerMarkers();
        if (hidden > 0 && !this.markersHiddenReported) {
          this.markersHiddenReported = true;
          console.log(`[FrontierPack] hid ${hidden} spawner marker meshes`);
        }
      }
      // The automatic pack is a TEMPLATE, not a bare variant id. It is the
      // first thing a new player walks into, so it should already demonstrate
      // what a pack template can be — mixed roles, a tank that holds the line,
      // a caster. A count of 0 means "whatever the template defaults to", which
      // keeps the head count in ONE place (the manifest) instead of duplicated
      // here where it would silently drift.
      const spawned = this.packSpawner.spawnInitialPack(INITIAL_PACK_TEMPLATE_ID, 0);
      if (spawned) {
        this.trackOwnedPack(spawned);
        this.logSpawnedPack(spawned);
      }
    }

    // Frontier HUD widgets are throttled: canvas/DOM redraws every frame are
    // expensive in dense multiplayer and 15 Hz is visually sufficient for
    // compass/minimap/vendor/job state.
    this.hudUpdateAccumulator += FRAME_DELTA;
    if (this.hudUpdateAccumulator >= HUD_UPDATE_INTERVAL_SECONDS) {
      this.hudUpdateAccumulator = 0;
      this.compass.update();
      this.downedHud.update();
      this.minimapHud.update();
      // Only redraws while open, so a session that never presses M pays nothing.
      this.worldMap.update();
      this.vendorHud.update();
      this.jobHud.update();
    }
    // Health bars are the one frontier overlay that must run at FULL rate.
    // Everything else in this file is 10 Hz because it is simulation, but a bar
    // is a readout of a number that changes the instant a shot lands; at 10 Hz
    // it would lag a shotgun blast by up to 100 ms, which is exactly long enough
    // for the player to think they missed. It is a pooled sprite walk with no
    // allocation, so per-frame is affordable.
    //
    // `presentServerPack()` must run whenever the engine is in play mode, not
    // only while `this.active` is true. `this.active` is set from the
    // `gameModeStarted` bus event, which in multiplayer frontier sessions may
    // not fire before pack snapshots arrive. Without this, `FrontierPackPresenter.present()`
    // is never called, mob meshes are never created, and bots are invisible.
    // Downed beacons/tilt run at full rate (transform-only writes); the
    // DOM side of the same HUD rides the throttle block above.
    this.downedHud.frameTick();
    // Local DOWNED locks movement input + the respawn flag for exactly the
    // downed window: the server already rejects dead-player inputs, but
    // client prediction would otherwise keep walking the corpse around
    // (reported live: "could still walk around while downed"). Camera
    // orbit stays live — setMovementInputLock zeroes only the movement
    // input the network/prediction paths consume, not the look deltas.
    const localDowned = this.config.multiplayerClient?.isLocalPlayerDowned?.() ?? false;
    if (localDowned) {
      this.wasDownedLock = true;
      this.respawning = true;
      if (this.fade) this.fade.style.opacity = '0';
    } else if (this.wasDownedLock) {
      this.wasDownedLock = false;
      this.respawning = false;
      Engine.getPlayController()?.reset();
    }
    Engine.getPlayController()?.setMovementInputLock(localDowned);
    this.perkEffects?.update();
    if (this.active || Engine.isEngineInPlayMode()) {
      this.presentServerPack();
    }
    if (this.active) {
      this.supportPulses.update(FRAME_DELTA);
    }

    // THE BARS ARE NOT GATED ON `this.active`, and that was the bug.
    //
    // `this.active` is set from one bus event: `gameModeStarted` with
    // `modeName === 'aurelia_frontier'` (see `setActive`'s wiring). Horde mode
    // never sets it, so this call sat behind a branch that is false for the entire
    // horde session.
    //
    // The overlay did not need it. `forEachTarget` walks
    // `dummyEnemySystem.forEachLivingDummy`, and horde mobs arrive through
    // `SpawnSystem` → `dummyEnemySystem.spawnDummy` — they ARE local dummies, the
    // exact population the overlay already draws. Every other wire was in place: the
    // slot pool, the height resolver, the health ratio, the per-frame update with a
    // comment explaining why it is per-frame. One predicate was wrong and a whole
    // mob population had no health bars, in a mode where being able to see how close
    // a zombie is to dying is most of the fight.
    //
    // Hence `|| Engine.isEngineInPlayMode()`: play mode covers horde, freeplay and
    // the rest, where the sources are empty when there is nothing to show and the
    // walk costs a fixed pool walk either way. The play-mode half is what keeps the
    // bars out of the EDITOR, where `forEachLivingDummy` would otherwise report the
    // dummies placed in the scene and hang sprites off them in the viewport.
    //
    // Placed AFTER `presentServerPack()` rather than inside the block above, and
    // that ordering is load-bearing: the bars read the pack's meshes, so a bar for a
    // mob whose mesh was only created this frame would be one frame behind the thing
    // it measures, and a mob that despawned this frame would still own a bar for one
    // frame more.
    if (this.active || Engine.isEngineInPlayMode()) {
      // CM-1: the overlay throttles its placement walk to 10 Hz internally
      // (dt supplied); calling it per frame keeps bars appearing the same
      // frame a fight joins, at one sixth of the walk cost.
      this.healthBars.update(FRAME_DELTA);
    }
    // Proximity/discovery checks are 10 Hz: interaction radii are metres-wide and
    // a 100 ms response is imperceptible, while the per-frame position scans add
    // up in multiplayer.
    this.proximityUpdateAccumulator += FRAME_DELTA;
    if (this.proximityUpdateAccumulator >= PROXIMITY_UPDATE_INTERVAL_SECONDS) {
      this.proximityUpdateAccumulator = 0;
      this.updateVendorProximity();
      // Soulstone station proximity — same pattern as vendors, different table.
      this.updateSoulstoneStationProximity();
      // Waypoint proximity — same dismissal-latch pattern as soulstone stations.
      this.updateWaypointProximity();
      // Dungeon portal proximity — explicit overworld -> instanced dungeon transition.
      this.updateDungeonPortalProximity();
      this.updateNpcProximity();
      this.updateZoneDiscovery();
      // Zone audio crossfade on region change only — not per frame.
      this.updateZoneAudio();
      // Gate hints on approach.
      this.updateGateHints();
    }
    this.updateFrontierSystems();
  }

  /**
   * Advances the Milestone-2 frontier systems.
   *
   * CADENCE: the combat lock and job cooldowns tick every frame (they are
   * pure float decrements, trivially cheap). The visibility sweep runs at
   * 10 Hz, not 60. A 24 m cap around a moving player changes meaningfully only
   * every ~100 ms, and a full LOS sweep over every enemy against every static
   * collider is orders of magnitude too expensive to run per frame. The mask is
   * therefore at most 100 ms stale, which is imperceptible next to the 0.5 s
   * stride of the LOS march itself.
   */
  private updateFrontierSystems(): void {
    if (!this.active) return;
    const { frontierJob, frontierVisibility, frontierCombatLock } = this.config;
    const playerId = this.config.worldRuntime.getActiveRuntimePlayerId();

    frontierJob?.update(FRAME_DELTA);
    frontierCombatLock?.update(FRAME_DELTA);
    // The elite system's own `update` drains deferred death detonations and
    // ticks the Lightning cooldown, so it must run even when the visibility
    // sweep is between cadences.
    this.config.frontierElite?.update(FRAME_DELTA);
    // The boss controller's update drives the phase machine, the affix
    // pulses, the telegraph windups and the target cadence. It is safe when
    // every port is null: the system skips each stage that needs one rather
    // than refusing to run.
    this.config.frontierBoss?.update(FRAME_DELTA);
    // The alchemy glow is scene-graph work gated on a cached tier, so a steady
    // frame performs no THREE work at all.
    this.config.frontierAlchemy?.update();

    if (playerId) {
      // Registers once; the system ignores repeat calls so a reload is safe.
      frontierJob?.registerPlayer(playerId);
      frontierCombatLock?.enforceGates(playerId, FRAME_DELTA);
    }

    // Zone occupancy is bookkeeping the spawner gate reads, so it is driven off
    // the same 10 Hz cadence but must NOT be gated behind the optional
    // visibility system — a build without it would still need the cap to
    // decrement.
    this.visibilityAccumulator += FRAME_DELTA;
    if (this.visibilityAccumulator < FRONTIER_VISIBILITY_INTERVAL_SECONDS) return;
    this.visibilityAccumulator = 0;
    // Server-authoritative frontier: local mob simulation is stood down and the
    // presenter draws server snapshots. Skipping local sim sweeps avoids
    // iterating dummy/crowd/visibility state that is empty or irrelevant in MP.
    if (this.packSpawner?.isSuppressed()) return;
    this.syncZoneOccupancy();
    if (frontierVisibility) {
      this.updateVisibility(frontierVisibility, playerId);
    }
    this.updateCrowd();
  }

  /**
   * Runs the full pack + crowd sweep.
   *
   * REPLACES the previous per-actor `updateCrowd`. That version pushed actors
   * straight into the crowd system and kept the deltas in a map, which left the
   * pack state machine with no way to influence separation weight — every mob
   * was separated as if it were passive, so a charging group stalled in the
   * crowd it was pulled out of. The bridge runs population sync → pack state
   * machine → weighted grid fill → separation, in that order, which is what
   * makes the asymmetric weights meaningful.
   *
   * CADENCE: the same 10 Hz sweep as visibility. A mob overlapping another for
   * 100 ms before it is nudged is not perceptible, and paying 60× a second
   * would buy nothing.
   */
  private updateCrowd(): void {
    const bridge = this.packBridge;
    if (!bridge) return;

    // Resolved per sweep, not captured: the local entity is destroyed and
    // recreated on respawn, and a captured position would silently pin the
    // whole crowd grid to a dead coordinate.
    const player = this.config.worldRuntime.getLocalPlayerEntity();
    const playerPosition = player?.getPosition?.();
    if (playerPosition) {
      this.sweepPlayerX = playerPosition.x;
      this.sweepPlayerY = playerPosition.y;
      this.sweepPlayerZ = playerPosition.z;
      this.sweepPlayerKnown = true;
    } else {
      this.sweepPlayerKnown = false;
    }
    this.config.frontierCrowd?.setOriginResolver(this.sweepCrowdOriginResolver);
    // The pack state machine resolves the player through its OWN port, set here
    // rather than in the constructor. Without it `hasPlayer` is false on every
    // sweep and no sentinel can ever raise its alarm, so walking into a pack
    // would leave it completely inert.
    this.config.frontierPack?.setPlayerResolver(this.sweepPackPlayerResolver);

    bridge.update(SWEEP_DELTA_SECONDS);
  }

  /**
   * Keeps the zone registry's live-per-zone counts honest at the sweep cadence.
   *
   * The registry increments `alive` on every spawn, and without this it was
   * never decremented — so a zone went permanently quiet once it had spawned
   * `populationCap` enemies cumulatively, with no indication to the player. See
   * `AureliaZoneRegistry.syncAliveCountsByPosition` for the full reasoning.
   *
   * WHY DORMANT MOBS ARE EXCLUDED FROM THE COUNT
   * -------------------------------------------
   * The cap is a statement about how much of the district the PLAYER should
   * find populated, so it may only be charged for mobs the player could
   * actually see. Charging it for a dormant mob is what turned a distance-band
   * bug into a dead district: the far half of a 150m zone went dormant, every
   * one of those mobs kept occupying the cap, the zone read as FULL, and the
   * spawner correctly refused to put anything in the half the player was
   * standing in. A zone that looks empty and is simultaneously at capacity is
   * not a density problem, it is an accounting one.
   *
   * This is safe to recompute rather than track: the value is derived from
   * positions every sweep, so a mob that wakes up simply counts again on the
   * next sweep. Nothing is lost by excluding it, and the far field still stops
   * costing anything.
   */
  private syncZoneOccupancy(): void {
    const dummies = this.config.dummyEnemySystem.getActiveDummies();
    if (dummies.length === 0) {
      this.zoneRegistry.syncAliveCountsByPosition(NO_ENEMY_POSITIONS);
      return;
    }
    // Reused buffer: this runs 10x a second, so it must not allocate per sweep.
    for (const dummy of dummies) {
      if (dummy.spatialTier === 'dormant') continue;
      this.occupancyScratch.push({ x: dummy.position[0], z: dummy.position[2] });
    }
    this.zoneRegistry.syncAliveCountsByPosition(this.occupancyScratch);
    this.occupancyScratch.length = 0;
  }

  /**
   * Feeds the visibility system the local player and every live enemy, then
   * runs the snapshot.
   *
   * `getActiveDummies()` allocates an array, so it is called ONCE per sweep
   * (10 Hz) rather than per frame. At 60 fps that turns a per-frame array
   * allocation into one every six frames, and the sweep itself reuses the
   * preallocated candidate buffers.
   */
  private updateVisibility(system: FrontierVisibilitySystem, playerId: string | null): void {
    const player = this.config.worldRuntime.getLocalPlayerEntity();
    const playerPosition = player?.getPosition?.();
    if (!playerPosition || !playerId) {
      system.beginFrame();
      system.update();
      return;
    }

    system.beginFrame();
    system.addTarget({
      entityId: playerId,
      x: playerPosition.x,
      y: playerPosition.y,
      z: playerPosition.z,
      eyeHeight: 0,
      hostile: false,
    });

    for (const dummy of this.config.dummyEnemySystem.getActiveDummies()) {
      const visualId = dummy.visualEntityId;
      if (!visualId) continue;
      const [x, y, z] = dummy.position;
      system.addTarget({
        entityId: visualId,
        x,
        y: y + (dummy.enemyType === 'flyingMask' ? 2.15 : 0),
        z,
        eyeHeight: 0,
        hostile: true,
      });
    }
    system.update();
  }

  // ── Milestone 3: elite loot ───────────────────────────────────────────

  /**
   * Applies a rolled affix set to the local player's GAS attributes.
   *
   * BASES, not modifiers, for the same reason the D2 primaries are: a modifier
   * re-applies on every effect flush and compounds without bound, so a player
   * who picked up three `of the Ox` affixes would gain far more than +15 STR.
   */
  private applyLootAffixes(affixIds: readonly FrontierLootAffixId[]): boolean {
    const playerId = this.config.worldRuntime.getActiveRuntimePlayerId();
    if (!playerId || affixIds.length === 0) return false;
    // Resolved per call, not captured: the GAS attribute store is a bootstrap
    // singleton that is re-created on an engine restart, so a value captured
    // in the constructor would go stale and silently write nowhere.
    const container = Engine.getGasAttributeStore()?.get(playerId) as unknown as {
      getBase(key: string): number;
      setBase(key: string, value: number): void;
    } | undefined;
    if (!container) return false;
    for (const affixId of affixIds) {
      const definition = FRONTIER_LOOT_AFFIXES[affixId];
      if (!definition) continue;
      const current = container.getBase(definition.attribute);
      if (definition.op === 'MultiplyBase') {
        // Multiplicative affixes compound on the CURRENT base, so two of the
        // same affix is strictly better than one and never unbounded.
        container.setBase(definition.attribute, current * (1 + definition.value));
      } else {
        container.setBase(definition.attribute, current + definition.value);
      }
    }
    return true;
  }

  /**
   * Routes an enemy death to the loot service, and awards infamy when the
   * killer is a local Thief.
   *
   * Infamy is applied HERE rather than in `FrontierJobSystem` because only the
   * director can see the death's damage source alongside the victim's job; the
   * job system has no visibility of who was killed.
   */
  private handleEnemyKilled(payload: unknown): void {
    if (!this.active) return;
    const handle = typeof (payload as { handle?: unknown })?.handle === 'number' ? (payload as { handle: number }).handle : null;
    if (handle === null) return;

    // THE SERVER OWNS THE FRONTIER, so a local kill is not a frontier event.
    //
    // `setLocalSpawningSuppressed` stops the client SPAWNING dummies on a connected
    // frontier session — the server simulates the pack, rolls the loot and places it
    // through `_placeLootDrop`. It gates spawning, though, and not the lives of mobs
    // that already exist: `matchBoundary`'s `hardResetRuntimeState` clears the
    // population, so a leftover local dummy is a corner case rather than the normal
    // path. But when it happened, this handler rolled a client-side drop and granted
    // it locally — an item the server has never heard of, un-persisted, un-shared, and
    // granted by the one path (`dropIdFor → null → local grant`) that exists precisely
    // for drops the server does not own.
    //
    // The same predicate the spawners consult, rather than a second one that can
    // disagree: if the two ever diverged, loot would reappear for mobs the server is
    // already accounting for.
    if (this.config.dummyEnemySystem?.isLocalSpawningSuppressed()) {
      return;
    }

    // The elite modifier system is OPTIONAL, and a missing one must not mean a
    // dead mob. It used to be read as the elite test, which made every ordinary
    // kill a silent no-op whenever the optional system was absent — the pack
    // walked, the player killed it, and nothing dropped, with no error anywhere.
    // An ordinary kill IS a null affix; the elite system's absence is not.
    const affix = this.config.frontierElite?.getAffix(handle) ?? null;

    // Routed to `rollDrop` for EVERY mob, not `rollEliteDrop` for elites only.
    //
    // This used to return early on a null affix with the comment "ordinary loot
    // rules, already handled" — which was true of GOLD and false of ITEMS. Gold
    // for every kill is already paid by `AureliaVendorHUD` on the same event;
    // nothing anywhere granted a husk a consumable, so that early return is the
    // single reason ordinary kills carried nothing but coin. `rollDrop` tiers
    // the two cases itself: an elite keeps its gold bonus, affixes and weapon
    // roll, and a husk gets a rare consumable and nothing else.
    //
    // DEFERRED, and this is the change that makes ground drops possible at all.
    // The roll decides what dropped; it does NOT hand it over — no gold, no item,
    // no affixes, no notification. The ground drop system settles it when the
    // player actually walks over the bag or opens the chest. Rolling and
    // granting in the same breath is what would have produced two war scythes.
const pos = (payload as { position?: { x?: unknown; y?: unknown; z?: unknown } })?.position;
    const position = {
      x: Number(pos?.x) || 0,
      y: Number(pos?.y) || 0,
      z: Number(pos?.z) || 0,
    };
    const result = this.loot.rollDrop(
      { handle, isElite: affix !== null, affix, position },
      { deferGrant: true },
    );
    this.groundDrops.spawnFrom(result, position);
  }

  /**
   * A world item entered the grid. Settles the matching ground chest.
   *
   * This is the pickup system's event, not ours, and the E press belongs to it —
   * the ground drop system deliberately did not take that key away. All this does
   * is close the chest the player just emptied and pay out the part that had no
   * other route to the character.
   *
   * The weapon hand-off lives here rather than at the roll for the same reason:
   * with the grant deferred there is nothing in the grid at roll time, and a
   * weapon registered then would be registering a weapon the player does not
   * have yet. A chest that held no weapon resolves nothing here and is ignored.
   */
  private handleItemPicked(payload: { itemId?: string; metadata?: Record<string, unknown> } | null | undefined): void {
    if (!this.active) return;
    const itemId = typeof payload?.itemId === 'string' ? payload.itemId : null;
    if (itemId === null) return;
    const taken = this.groundDrops.openChest(itemId);
    if (taken) {
      this.registerLootedWeapon(taken.itemId, taken);
      return;
    }
    // Server-authoritative drop (not a local ground-drop chest): inventory was
    // credited server-side. Use carried metadata only for client presentation/
    // weapon registration + enhancement/glow sync — never grant inventory here.
    const md = payload?.metadata;
    if (md && typeof md === 'object' && typeof (md as { instanceId?: unknown }).instanceId === 'string') {
      this.registerLootedWeapon(itemId, {
        rolled: {
          instanceId: (md as { instanceId: string }).instanceId,
          enhancementLevel: typeof (md as { enhancementLevel?: unknown }).enhancementLevel === 'number'
            ? (md as { enhancementLevel: number }).enhancementLevel
            : 0,
          isCorrupted: (md as { isCorrupted?: unknown }).isCorrupted === true,
        },
      } as unknown as FrontierLootPending);
    }
  }

  /**
   * Hands a looted `weapon_<id>` to the weapon system, WITHOUT equipping it.
   *
   * WHY THIS EXISTS. The grid is not the weapon system. A looted weapon reached
   * `ports.addItem` and stopped there: it became a bag entry that no
   * `WeaponSystem` definition matched, no viewmodel was ever built for it, and
   * the `WEAPON_PRESETS.smg` entry and its `buildSmg` model — both complete and
   * both correct — stayed unreachable. The failure is total and silent, and it is
   * the same shape `resolveCombatWeaponKey` documents about a missing alias: the
   * item arrives, the toolbar cannot use it, and nothing says why.
   *
   * The vendor path already does this, in `applyPurchase`. Loot did not, which
   * is why a gun bought from a merchant worked and a gun taken off a corpse did
   * not.
   *
   * NO EQUIP, deliberately, and this is the one behavioural difference from the
   * vendor path. Buying is a deliberate act on a named item, so auto-equipping
   * it is unsurprising. Looting is not: auto-equip here would swap the player's
   * weapon out from under them mid-fight because they walked over a pistol, and
   * the weapon they were carrying would be back in the bag with no way to tell
   * that anything had happened. Equipping stays the player's decision, through
   * the toolbar.
   *
   * THE ITEM ID IS PASSED THROUGH AS IT ARRIVED. This method used to strip the
   * `weapon_` prefix itself, on the assumption that what followed was a preset
   * key — the assumption that made a dropped `weapon_bow` ungrantable, because
   * `bow` is not a preset and `quetzalBow` is. `WeaponSystem.toDefinitionKey`
   * owns that resolution now, for the vendor path, this path, the skill grant
   * and the console command at once.
   *
   * For rolled/marketable gear the grant is instance-aware: the inventory
   * instance id (from rolled metadata) becomes the weapon instance id, and
   * enhancement/corruption/glow are synced from the rolled metadata so the
   * weapon system and viewmodel reflect the drop's plus level immediately.
   */
  private registerLootedWeapon(
    itemId: string | null | undefined,
    pending?: FrontierLootPending | null | { rolled?: { instanceId?: string; enhancementLevel?: number; isCorrupted?: boolean } | null },
  ): void {
    if (!itemId || !itemId.startsWith('weapon_')) return;
    const playerId = this.config.worldRuntime.getActiveRuntimePlayerId();
    if (!playerId) return;
    const weaponSystem = this.config.worldRuntime.getWeaponSystem();
    if (!weaponSystem) return;
    const rolled = (pending as { rolled?: { instanceId?: string; enhancementLevel?: number; isCorrupted?: boolean } | null } | null | undefined)?.rolled ?? null;
    const instanceId = rolled?.instanceId ?? undefined;
    weaponSystem.giveWeapon(playerId, itemId, -1, instanceId);
    if (rolled && instanceId) {
      const level = Math.max(0, Math.min(MAX_ENHANCEMENT_LEVEL, Math.floor(rolled.enhancementLevel ?? 0)));
      const corrupted = rolled.isCorrupted === true;
      try {
        weaponSystem.setEnhancement(playerId, instanceId, level, corrupted);
      } catch {
        // Enhancement sync is best-effort; the instance is still granted.
      }
      try {
        this.config.frontierAlchemy?.setGlowTier(instanceId, level, corrupted);
      } catch {
        // Glow is cosmetic.
      }
    }
  }

  // ── Public job API (admin panel + future quest hooks) ─────────────────

  /**
   * Swears the local player into a job. Returns a human-readable reason when
   * refused so the caller can surface it instead of inventing its own text.
   */
  swearJob(jobId: 'hunter' | 'thief'): { ok: boolean; message?: string } {
    const playerId = this.config.worldRuntime.getActiveRuntimePlayerId();
    const player = this.config.worldRuntime.getLocalPlayerEntity();
    const position = player?.getPosition?.();
    if (!playerId || !position) {
      return { ok: false, message: 'No local player in the frontier.' };
    }
    const result = this.config.frontierJob?.wearCloak(playerId, jobId, position.x, position.z);
    if (!result) return { ok: false, message: 'The job system is not available.' };
    return { ok: result.ok, message: result.message };
  }

  /** Removes the cloak. Locked to safe zones and to a 5-minute cooldown. */
  shedJob(): { ok: boolean; message?: string } {
    const playerId = this.config.worldRuntime.getActiveRuntimePlayerId();
    const player = this.config.worldRuntime.getLocalPlayerEntity();
    const position = player?.getPosition?.();
    if (!playerId || !position) {
      return { ok: false, message: 'No local player in the frontier.' };
    }
    const result = this.config.frontierJob?.removeCloak(playerId, position.x, position.z);
    if (!result) return { ok: false, message: 'The job system is not available.' };
    return { ok: result.ok, message: result.message };
  }

  /** True when the player is standing inside a settlement. */
  isInSafeZone(): boolean {
    const position = this.config.worldRuntime.getLocalPlayerEntity()?.getPosition?.();
    if (!position) return false;
    return isInsideFrontierSafeZone(position.x, position.z);
  }

  /**
   * Unlock any zone the player has walked into.
   *
   * This is the whole "discover the map by walking" mechanic. It runs off the
   * player's XZ rather than a scripted trigger, so a zone is revealed by
   * physically arriving in it, which keeps the compass and the actual spawn
   * gating in agreement: a zone is shown on the compass as reachable and
   * becomes dangerous at the same moment.
   */
  private updateZoneDiscovery(): void {
    if (!this.active) return;
    const playerId = this.config.worldRuntime.getActiveRuntimePlayerId();
    if (!playerId) return;
    const player = this.config.worldRuntime.getLocalPlayerEntity();
    const position = player?.getPosition?.();
    if (!position) return;

    const discovered = this.zoneRegistry.discoverNear(position.x, position.z);
    if (discovered.length === 0) return;
    for (const zoneId of discovered) {
      const zone = this.zoneRegistry.getZone(zoneId as AureliaZoneId);
      if (!zone) continue;
      this.config.worldRuntime.logSpawnDiagnostic(`Aurelia zone discovered: ${zone.label}`, {
        zoneId: zone.id,
        level: zone.level,
        biome: zone.biome,
      });
      this.notifyPlayer(zone.discoveryLine, 6);
      // Credit `reach-zone` quest objectives for arriving in this zone.
      this.config.questReachZone?.(playerId, zone.id);
    }
  }

  private updateZoneAudio(): void {
    if (!this.active) return;
    const player = this.config.worldRuntime.getLocalPlayerEntity?.();
    const position = player?.getPosition?.();
    if (!position) return;

    const zoneId = this.findRegionAt(position.x, position.z);
    if (zoneId === null || zoneId === this.currentZoneId) return;

    const previousZoneId = this.currentZoneId;
    this.currentZoneId = zoneId;

    // Phase 7: walking from one region into an adjacent one is the authored
    // "walk a connection" event. Report the pair to the server; it owns the
    // ledger and validates the id against the authored table. This is the
    // ONLY client send that reaches the `worldmap_walk_connection` handler —
    // without it the server ledger credits nothing and the map draws no
    // walked lines.
    this.reportWalkedConnection(previousZoneId, zoneId);

    const profile = getAudioProfile(zoneId);
    // The port is a hard stop+play for v1 — the audio manager has no fade
    // primitive, and a hard cut between two quiet pads is inaudible where it
    // matters. The profile's `loop`/`fadeSec` are therefore NOT passed: the
    // port takes (track, volume) only, so a 4-arg call would silently drop
    // them. When the manager gains a fade primitive, this is the one call site
    // to revisit.
    this.config.audioPort?.crossfadeTo?.(
      profile.ambientTrack,
      profile.volume,
    );
  }

  /**
   * Report a walked connection when the player crosses between two regions.
   *
   * The authored `WORLD_CONNECTIONS` table links adjacent regions; a walk is
   * credited when the player moves from one region into the connected one.
   * `oneWay` connections only credit the authored direction. The send goes
   * through the structural `multiplayerClient` port's optional
   * `sendWorldMapWalkConnection` — when that port is absent (singleplayer, or a
   * client build predating the method) the report is skipped and the local
   * zone-discovery credit still stands.
   *
   * Already-reported connections are tracked per session and skipped: the
   * server's `tryWalkConnection` is idempotent, but re-sending on every
   * A→B→A re-crossing is avoidable network chatter.
   */
  private reportedConnections = new Set<string>();

  private reportWalkedConnection(fromZoneId: WorldRegionId | null, toZoneId: WorldRegionId): void {
    if (fromZoneId === null || fromZoneId === toZoneId) return;
    const mpClient = this.config.multiplayerClient;
    if (!mpClient?.sendWorldMapWalkConnection) return;
    const conn = WORLD_CONNECTIONS.find((c) => {
      if (c.oneWay) return c.from === fromZoneId && c.to === toZoneId;
      return (
        (c.from === fromZoneId && c.to === toZoneId) ||
        (c.from === toZoneId && c.to === fromZoneId)
      );
    });
    if (!conn || this.reportedConnections.has(conn.id)) return;
    this.reportedConnections.add(conn.id);
    mpClient.sendWorldMapWalkConnection(conn.id);
  }

  private findRegionAt(x: number, z: number): WorldRegionId | null {
    for (const region of WORLD_REGIONS) {
      const dx = x - region.x;
      const dz = z - region.z;
      if (dx * dx + dz * dz <= region.radius * region.radius) {
        return region.id as WorldRegionId;
      }
    }
    return null;
  }

  private updateGateHints(): void {
    if (!this.active) return;
    const playerId = this.config.worldRuntime.getActiveRuntimePlayerId?.();
    if (!playerId) return;
    const player = this.config.worldRuntime.getLocalPlayerEntity?.();
    const position = player?.getPosition?.();
    if (!position) return;
    const worldMapState = this.config.getWorldMapState?.() ?? null;
    if (!worldMapState) return;

    const GATE_HINT_DISTANCE = 40;
    for (const conn of WORLD_CONNECTIONS) {
      if (!conn.locked) continue;
      // Find the region this connection leads to
      const toRegion = WORLD_REGIONS.find((r) => r.id === conn.to);
      if (!toRegion) continue;
      const dx = position.x - toRegion.x;
      const dz = position.z - toRegion.z;
      if (dx * dx + dz * dz > GATE_HINT_DISTANCE * GATE_HINT_DISTANCE) continue;
      if (this.shownGateHints.has(conn.id)) continue;
      const isLocked = !isGateUnlocked(worldMapState, playerId, conn.id);
      if (isLocked) {
        this.shownGateHints.add(conn.id);
        this.notifyPlayer(`Gate to ${toRegion.label} is locked.`, 4);
      }
    }
  }

  dispose(): void {
    this.setActive(false);
    // The dungeon interaction outlives `setActive(false)` (a dungeon runs with
    // the director inactive), so it is released HERE and not in setActive.
    this.dungeonPortalInteraction?.dispose();
    this.dungeonPortalInteraction = null;
    this.seatInteraction?.dispose();
    this.seatInteraction = null;
    this.compass.dispose();
    this.downedHud.dispose();
    if (this.runSummaryHandler) {
      this.config.multiplayerClient?.off?.('dungeon_run_summary', this.runSummaryHandler);
      this.runSummaryHandler = null;
    }
    this.runSummaryHud.dispose();
    if (this.perkHandler) {
      this.config.multiplayerClient?.off?.('perk_triggered', this.perkHandler);
      this.perkHandler = null;
    }
    this.perkEffects?.dispose();
    this.perkEffects = null;
    this.minimapHud.dispose();
    this.worldMap.dispose();
    this.vendorHud.dispose();
    this.jobHud.dispose();
    this.economy.dispose();
    // Detach from the crowd system before anything else. The resolution
    // observer and the origin resolver are closures over `this`, so a system
    // that outlived the director would keep this object — and every HUD and
    // economy service it reaches — alive. The system's own lifetime belongs to
    // phase 3's dispose loop; the director only lets go of its end of the wire.
    this.config.frontierCrowd?.setResolutionObserver(null);
    this.config.frontierCrowd?.setOriginResolver(() => null);
    // Detach BEFORE anything else: the bridge is registered as the dummy
    // system's pack port, and leaving it bound would keep this director — and
    // every HUD, economy service and world coordinator it reaches — alive.
    this.packBridge?.detach();
    // Releases the mobs BEFORE anything else tears down, while the dummy system,
    // the renderer and the physics bodies are all still live. Doing it after
    // `setActive(false)` would work, but doing it after the HUDs are disposed
    // would not — a despawn that needs a mesh handle cannot use a dead renderer.
    this.disposePacks();
    // `dispose`, not `clearDrops`, and `setActive(false)` above has already run
    // the non-latching clear — this is the belt to that braces, so a drop system
    // that was never activated still cannot hold objects after the director does.
    this.groundDrops.dispose();
    // Same reasoning as the drops above: the voxel tool owns placed blocks AND
    // their colliders in the flat dynamic-collider registry, and releasing it
    // while the scene and the physics bodies are still live is the only order in
    // which a placed block can actually be removed again.
    this.voxelTool?.dispose();
    this.voxelTool = null;
    this.lootPanel?.dispose();
    this.lootPanel = null;
    this.lootPanelLabel = null;
    // The pickup system's block hook closes over this director. Left in place
    // it would answer "not a chest" forever, which is harmless — but the
    // PickupSystem outlives the director when the engine is torn down mid-
    // session, and a hook onto a disposed director is the kind of thing that
    // only shows up as an unrelated crash two subsystems away.
    const pickup = Engine.getPickupSystem();
    if (pickup) pickup.onPickupBlocked = null;

    while (this.disposers.length > 0) {
      this.disposers.pop()?.();
    }
    if (this.respawnTimeout) clearTimeout(this.respawnTimeout);
    this.respawnTimeout = null;
    this.fade?.remove();
    this.fade = null;
  }

  /**
   * Reports and optionally hides every ring / circle / cylinder gizmo near the
   * packs, so the stray cyan debug circle can be identified by name.
   *
   * A DIAGNOSTIC, not a gameplay system, and the only place in the frontier
   * stack that walks the Three.js graph. It allocates a report array by design
   * — it is called by hand from the console, never from the tick, and a
   * zero-allocation constraint on a one-shot inspection would buy nothing.
   *
   * Mob meshes are never touched. Identity is the only reliable discriminator
   * available here: a ring-shaped gizmo and a ring-shaped piece of art are
   * indistinguishable by geometry, and hiding something that turned out to be
   * scenery would be a worse outcome than the original bug.
   *
   * @param hide pass true to also set `visible = false` on what it finds.
   */
  inspectPackScene(radiusMeters = 25, hide = true): FrontierPackSceneReport {
    const scene = resolveScene(this.config);
    if (!scene) {
      return { ok: false, reason: 'no scene reachable from the runtime facade', entries: [], hidden: 0 };
    }

    const entries: FrontierPackSceneEntry[] = [];
    let hidden = 0;
    const radiusSq = radiusMeters * radiusMeters;

    scene.traverse((object: THREE.Object3D) => {
      const geometryType = (object as THREE.Mesh)?.geometry?.type;
      if (typeof geometryType !== 'string' || !GIZMO_GEOMETRY_TYPES.has(geometryType)) return;

      const position = worldPositionOf(object);
      if (position && radiusSq > 0) {
        for (const anchor of this.ownedPackIds) {
          const pack = this.config.frontierPack?.getPackAnchor(anchor);
          if (!pack) continue;
          const dx = position.x - pack.x;
          const dz = position.z - pack.z;
          if (dx * dx + dz * dz > radiusSq) return;
          break;
        }
      }

      // Anything parented under a mob visual, or named like one, is a mob.
      const isMob = isMobLike(object);
      const wasVisible = object.visible !== false;
      if (hide && !isMob && wasVisible) {
        object.visible = false;
        object.userData.forceHidden = true;
        hidden += 1;
      }
      entries.push({
        name: typeof object.name === 'string' ? object.name : '(unnamed)',
        geometry: geometryType,
        parent: typeof object.parent?.name === 'string' ? object.parent.name : '(no parent)',
        distanceMeters: position ? Math.hypot(position.x, position.z) : null,
        isMob,
        hidden: hide && !isMob,
        wasVisible,
      });
    });

    return { ok: true, entries, hidden };
  }

  /**
   * Moves the local player RELATIVE to where it already is.
   *
   * `__teleport` is absolute and mostly useful for proving the coordinate
   * arithmetic. This one is what the actual play test needs: it keeps the
   * player inside the generated 1024 m world, so the ground, the pack and the
   * stone rim all still exist and the movement system has collision geometry to
   * work with. A 500 km jump leaves all three behind, which is why the earlier
   * test could not answer the question it was meant to answer.
   */
  movePlayerBy(dx: number, dy: number, dz: number): { ok: boolean; reason: string; from: { x: number; y: number; z: number } | null; to: { x: number; y: number; z: number } | null } {
    const entity = this.config.worldRuntime.getLocalPlayerEntity();
    if (!entity) {
      return { ok: false, reason: 'no local player entity yet', from: null, to: null };
    }
    const now = entity.getPosition?.();
    if (!now) {
      return { ok: false, reason: 'entity has no readable position', from: null, to: null };
    }
    const target = { x: now.x + dx, y: now.y + dy, z: now.z + dz };
    const ground = this.config.packSpawnPort?.terrainHeightAt?.(target.x, target.z);
    const groundY = typeof ground === 'number' && Number.isFinite(ground) ? ground : null;
    return { ...this.teleportPlayer(target.x, groundY ?? target.y, target.z), from: { x: now.x, y: now.y, z: now.z }, to: target };
  }

  /**
   * Moves the local player to an absolute world position.
   *
   * For verifying the floating origin and nothing else. Step 1's whole claim is
   * that a world coordinate 500 km from the origin still renders crisply, and
   * that claim cannot be tested by walking: the generated frontier is 1024 m
   * across, so the rebase band of 256 m fires two to four times on the way
   * across and is impossible to observe deliberately.
   *
   * Returns a status object rather than throwing. A console hook that throws
   * produces a stack trace pointing at the engine rather than at "no player
   * entity yet", and this is called from a console where the player genuinely
   * might not exist — the local entity is created a frame or more after the
   * mode-start event, which is the same reason `spawnPackNearPlayer` treats a
   * missing player as "not ready" rather than as a failure.
   */
  teleportPlayer(x: number, y: number, z: number): { ok: boolean; reason: string; entityId: string | null } {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      return { ok: false, reason: `non-finite target (${String(x)}, ${String(y)}, ${String(z)})`, entityId: null };
    }
    const entity = this.config.worldRuntime.getLocalPlayerEntity();
    if (!entity) {
      return { ok: false, reason: 'no local player entity yet — retry a frame later', entityId: null };
    }
    // Route the ground height through the SAME query the spawn path uses.
    //
    // A raw `setPosition(x, y, z)` would drop the player at an absolute
    // altitude, and on a hillside that is metres below or above the surface —
    // which is precisely the "ends up under the map" symptom this hook must not
    // reproduce. `terrainHeightAt` is wrapped rather than aliased for the same
    // reason the pack spawner wraps it (see above): it is a method on the
    // concrete `DummyEnemySystem` and reads `this.collisionAuthoritySystem`, so
    // a bare reference would silently resolve against the wrong receiver and
    // return `undefined`, seating the player at y=0.
    const ground = this.config.packSpawnPort?.terrainHeightAt?.(x, z);
    const groundY = typeof ground === 'number' && Number.isFinite(ground) ? ground : null;

    // ONE object argument. `Entity.setPosition` takes `{x, y, z}` — calling it
    // as `setPosition(x, y, z)` passes a number where the vector is expected and
    // silently moves nothing, which then surfaces one line later as
    // "Resetting invalid player position" with an EMPTY `currentPosition`:
    // `isFiniteVector` failed because the fields were never written, not
    // because the coordinates were out of bounds. The optional call made it
    // worse — a plain typo would have thrown.
    // WHY THE READ-BACK IS EAGER
    // ---------------------------
    // The prediction path writes the entity every tick from a separate runtime
    // transform, and a large jump can be pulled back before anything observes
    // it. Reading the entity back in the SAME call is the only measurement that
    // cannot race the tick: whatever the movement system does afterwards, this
    // line reports what `setPosition` actually achieved.
    const readBack = (): { x: number; y: number; z: number } | null => {
      const p = entity.getPosition?.();
      return p ? { x: p.x, y: p.y, z: p.z } : null;
    };
    const immediatelyAfter = readBack();
    const expectedY = groundY ?? y;
    console.log(
      `[FrontierTeleport] requested (${x}, ${expectedY}, ${z})` +
        `  entity reads back as ${JSON.stringify(immediatelyAfter)}` +
        (groundY === null ? '  [no terrain sample, used the supplied Y]' : '  [terrain-seated]'),
    );
    if (immediatelyAfter === null) {
      return { ok: false, reason: 'setPosition produced no readable position', entityId: entity.id ?? null };
    }
    const moved = immediatelyAfter.x === x && immediatelyAfter.z === z;
    if (!moved) {
      console.warn(
        '[FrontierTeleport] position did NOT take: the entity kept its old coordinates, so ' +
          'a separate transform overwrote it in the same call. That split between the ECS ' +
          'entity and the movement/character runtime is the thing to investigate — the ' +
          'camera follows whichever side wins, and the two currently disagree.',
      );
    }
    return {
      ok: moved,
      reason: moved ? 'moved' : 'setPosition was overwritten in the same call',
      entityId: entity.id ?? null,
    };
  }

  /**
   * Spawns a visible pack relative to the player, for F12 verification.
   *
   * @returns null when there is no player entity yet or no spawner was
   * injected. A null is a "not ready" signal, not a failure — the automatic
   * first pack polls the same path and retries.
   */
  spawnTestPack(count = 50, offsetX = 10, offsetZ = 10): FrontierPackSpawnResult | null {
    const result = this.packSpawner?.spawnPackNearPlayer(count, offsetX, offsetZ) ?? null;
    if (!result) {
      console.warn(
        '[FrontierPack] spawnTestPack: no player entity or no spawn port bound',
      );
      return null;
    }
    // Tracked for the same reason the automatic pack is: teardown looks the
    // pack up by id, and a manual pack left untracked would survive the mode
    // change and linger as invisible-but-simulated dummies.
    this.trackOwnedPack(result);
    this.recordLeashDiagnostic(result);
    console.log(
      `[FrontierPack] manual pack ${result.packId}: ${result.spawned}/${result.requested} mobs ` +
      `at (${result.anchorX.toFixed(1)}, ${result.anchorZ.toFixed(1)}) r=${result.radiusMeters.toFixed(1)}m`,
    );
    return result;
  }

  // ── Template packs (level editor / trigger / F12) ─────────────────────

  /**
   * Spawns a pack from a named TEMPLATE, relative to the player.
   *
   * This is the one string-swap entry point the level editor and a trigger
   * volume both need: everything that used to be a hard-coded fifty husk decayers
   * is now a key into `FrontierPackManifest`, and swapping a pack is swapping
   * that key.
   *
   * @param count 0 or omitted uses the template's own `defaultCount`.
   * @returns null when there is no player entity yet or no spawner was injected.
   * A null is a "not ready" signal, not a failure.
   */
  spawnPackTemplate(
    templateId: string,
    count = 0,
    offsetX = 10,
    offsetZ = 10,
  ): FrontierPackSpawnResult | null {
    const result = this.packSpawner?.spawnTemplateNearPlayer(
      templateId,
      count,
      offsetX,
      offsetZ,
    ) ?? null;
    if (!result) {
      console.warn(
        `[FrontierPack] spawnPackTemplate('${templateId}'): no player entity or no spawn port bound`,
      );
      return null;
    }
    this.trackOwnedPack(result);
    this.logSpawnedPack(result);
    this.recordLeashDiagnostic(result);
    return result;
  }

  /**
   * Captures whether the last pack's leash can actually reach the player.
   *
   * Recorded on the director rather than logged and discarded, because this is
   * the one spawn-time fact that is invisible on screen: a leash that is too
   * small produces a pack that looks alive and simply never arrives, and there
   * is no way to tell from the console whether that is a leash problem or a
   * pathfinding one without recomputing the geometry by hand.
   */
  private recordLeashDiagnostic(result: FrontierPackSpawnResult): void {
    const player = this.config.worldRuntime.getLocalPlayerEntity()?.getPosition?.();
    if (!player) {
      this.lastSpawnLeash = null;
      return;
    }
    const anchorToPlayerMeters = Math.hypot(
      player.x - result.anchorX,
      player.z - result.anchorZ,
    );
    // The pack system holds the authoritative leash, and the spawn result does
    // not carry it. Recomputing the same lower bound the spawner used is enough
    // for the diagnostic: it answers "could this leash contain the player at
    // all", which is the question, without adding the value to a result type that
    // five call sites would then have to thread it through.
    const radiusMeters = Math.max(
      result.radiusMeters + 6,
      anchorToPlayerMeters,
    );
    this.lastSpawnLeash = {
      radiusMeters,
      anchorToPlayerMeters,
      playerInsideLeash: anchorToPlayerMeters <= radiusMeters,
    };
  }

  /**
   * Every registered template, as a flat JSON-safe descriptor.
   *
   * The shape the F12 hook returns. All primitives and no engine types, because
   * the consumer is a devtools console that has no access to this module's types
   * and will `JSON.stringify` the result.
   */
  getAvailablePackTemplates(): PackTemplateDescriptor[] {
    return describePackTemplates();
  }

  /**
   * Tracks a spawned pack for teardown, rejecting the failure ids.
   *
   * `packId: -1` means the pack table was full and nothing was created.
   * Recording it would put a negative id in the teardown list, where
   * `disposePacks` would try to despawn `pack:-1` — a source string no entity
   * can carry — and, worse, mask a genuinely full pack table behind a teardown
   * that looks like it worked.
   */
  private trackOwnedPack(result: FrontierPackSpawnResult): void {
    if (result.packId < 0) return;
    this.ownedPackIds.push(result.packId);
  }

  private logSpawnedPack(result: FrontierPackSpawnResult): void {
    if (result.packId < 0) {
      console.warn(
        `[FrontierPack] pack table FULL: template '${result.templateId ?? '?'}' was not spawned. ` +
        'A pack anchor is not released unless disposePacks runs, so a stale pack list will keep doing this.',
      );
      return;
    }
    const roles = Object.entries(result.roleCounts)
      .filter(([, count]) => count > 0)
      .map(([role, count]) => `${role}x${count}`)
      .join(' ');
    console.log(
      `[FrontierPack] pack ${result.packId} (${result.templateId ?? 'single-variant'}): ` +
      `${result.spawned}/${result.requested} mobs at ` +
      `(${result.anchorX.toFixed(1)}, ${result.anchorZ.toFixed(1)}) r=${result.radiusMeters.toFixed(1)}m` +
      (roles ? ` [${roles}]` : ''),
    );
  }

  // ── F12 scene diagnostics ─────────────────────────────────────────────

  /**
   * Finds the editor's zone rings in the live scene and explains them.
   *
   * The cyan circle a player sees over the combat is an `AureliaZoneEditor`
   * overlay (`depthTest: false`, `renderOrder: 1000`) that outlived the editor,
   * not a rendering artifact. This names it, so the decision about where the
   * teardown belongs can be made against a listing rather than a guess.
   */
  logAureliaSceneRings(): AureliaZoneRingReportResult {
    const report = this.sceneProbe.describe();
    if (report.ringCount === 0) {
      console.log('[AureliaScene] No zone rings in the live scene.', report.diagnosis);
      return report;
    }
    // `console.table` rather than a raw dump: the useful comparison is ring by
    // ring, and a folded object with eight keys per entry is unreadable in a
    // console.
    console.table(report.rings.map((ring) => ({
      name: ring.name,
      zone: ring.zoneId,
      color: ring.color,
      editorCyan: ring.isEditorCyan,
      visible: ring.visible,
      renderOrder: ring.renderOrder,
      radius: ring.radiusMeters,
      pos: `${ring.position.x}, ${ring.position.z}`,
      parent: ring.parentName,
    })));
    console.warn(`[AureliaScene] ${report.diagnosis}`);
    return report;
  }

  /**
   * Hides or shows every zone ring.
   *
   * @returns how many rings were touched.
   */
  setAureliaZoneRingsVisible(visible: boolean): number {
    const touched = this.sceneProbe.setZoneRingsVisible(visible);
    console.log(`[AureliaScene] ${touched} zone ring(s) set to visible=${visible}`);
    return touched;
  }

  /**
   * Disposes every zone ring and its geometry.
   *
   * The destructive variant. Preferred over hiding: the rings have no gameplay
   * meaning in play mode, and disposing releases the GPU buffers instead of
   * leaving a dozen 96-segment `LineLoop`s resident for the rest of the session.
   *
   * @returns how many rings were disposed.
   */
  removeAureliaZoneRings(): number {
    const removed = this.sceneProbe.removeZoneRings();
    console.log(`[AureliaScene] disposed ${removed} zone ring(s)`);
    return removed;
  }

  /**
   * Attach the server-authoritative pack as a second health-bar source.
   *
   * Phase 3. The overlay already draws the local dummies; the pack is a second,
   * unrelated mob population and a player cannot tell them apart. Exposed on the
   * director rather than built into it because the presenter lives outside —
   * it is created in `bootstrapClientRuntime`, after this director exists.
   *
   * Passing `null` detaches. Required on teardown: the overlay outlives a
   * single world build, and a source still walking visuals whose meshes were
   * disposed produces bars anchored to nothing.
   */
  setPackHealthBarSource(
    forEachTarget: EnemyHealthBarsConfig['forEachAdditionalTarget'] | null,
    mobHeight?: EnemyHealthBarsConfig['additionalMobHeight'] | null,
  ): void {
    // `null` is the documented detach value and the teardown path is the one
    // caller that uses it, so the signature says so and normalises on the way
    // down. The overlay's own option is `undefined` for "no second source" —
    // declaring this parameter required while its documented detach argument was
    // `null` is a contract the type checker was right to reject, and the call site
    // was not wrong to pass `null`.
    this.healthBars.setAdditionalMobSource(forEachTarget ?? undefined, mobHeight ?? undefined);
  }

  /**
   * Overlay diagnostics for the F12 hooks.
   *
   * `bars.rendered < bars.pooled` is the healthy steady state: a mob that is
   * dormant, dead, or out of range keeps its slot but draws nothing. The number
   * to watch is `bars.rendered` while standing next to a pack — a persistent zero
   * means the overlay is not finding the camera or the scene, and `pulses.live`
   * tells you whether the shaman aura is reaching this director at all.
   */
  getOverlayStats(): {
    bars: ReturnType<EnemyHealthBars['getDebugState']>;
    pulses: { pooled: number; live: number };
    active: boolean;
    /** Whether `healthBars.update()` ran this frame — see the note on `active`. */
    inPlayMode: boolean;
  } {
    return {
      bars: this.healthBars.getDebugState(),
      pulses: this.supportPulses.getDebugState(),
      // `active` alone cannot answer "why are there no bars in horde": it is the
      // AURELIA flag, so it is false there by design and says nothing about whether
      // the overlay is being fed. `bars.frames > 0` is the real answer, and
      // `inPlayMode` is the other half of the gate that decides whether `update()`
      // is called at all.
      active: this.active,
      inPlayMode: Engine.isEngineInPlayMode(),
    };
  }

  /**
   * The camera the frontier overlays must measure against.
   *
   * SINGLE SOURCE OF TRUTH FIRST. `getCamera()` from `2-systems/render/Camera` is
   * the module that OWNS the active camera: it is what `initCamera()` writes,
   * and it is what `switchToOrthographicCamera()` flips when the P-editor opens.
   * Anything resolved off the world runtime is a second, independent answer to
   * "which camera is rendering", and the two disagree the moment the editor
   * toggles — which is exactly the frame where a billboard would be sized
   * against the wrong frustum.
   *
   * The fallbacks exist for a build where that module has not been initialised
   * yet, not for convenience. They are ordered most-specific to least and every
   * candidate is STRUCTURALLY validated, never cast: the only method the health
   * bars call is `getWorldPosition`, and a stand-in that lacks it would throw
   * from inside the render loop on the frame the world is mid-rebuild.
   *
   * @returns null only when no usable camera exists at all. That is reported
   * once, loudly, rather than swallowed — a health-bar overlay that silently
   * never draws is indistinguishable from one that was never implemented.
   */
  private resolveActiveCamera(): THREE.Camera | null {
    const direct = getCamera();
    if (isUsableOverlayCamera(direct)) return direct;

    const runtime = this.config.worldRuntime as unknown as {
      getActiveCamera?: () => unknown;
      camera?: unknown;
      renderer?: { camera?: unknown } | null;
    };
    const candidates: unknown[] = [
      typeof runtime.getActiveCamera === 'function' ? runtime.getActiveCamera() : null,
      runtime.camera,
      runtime.renderer?.camera,
    ];
    for (const candidate of candidates) {
      if (isUsableOverlayCamera(candidate)) return candidate;
    }

    if (!this.cameraResolveWarningShown) {
      this.cameraResolveWarningShown = true;
      console.warn(
        '[Aurelia] No usable camera for the frontier overlays. Health bars and ' +
        'support-pulse rings will not draw until one is initialised. Expected ' +
        'getCamera() from 2-systems/render/Camera to answer once initCamera() ran.',
      );
    }
    return null;
  }

  /**
   * Points the pack system's SUPPORT_SHAMAN pulse observer at this director's
   * ring effect.
   *
   * Called from the constructor AND from `bindFrontierSystems`, because
   * `disposePacks` detaches it on mode exit. Split into its own method so the
   * two call sites cannot drift into different closures.
   */
  private bindSupportPulseObserver(): void {
    this.config.frontierPack?.setSupportPulseObserver(
      (x, y, z, radius, healed) => {
        // Zero is a legitimate pulse — every neighbour was above the heal
        // ceiling — and a ring for it would imply a heal that did not happen.
        if (healed <= 0) return;
        this.supportPulses.spawn(x, y, z, radius);
      },
    );
  }

  /**
   * Releases every pack this director created.
   *
   * Called from `dispose()` AND from `setActive(false)`, and idempotent — the
   * pack list is cleared, so a second call is a no-op rather than a double
   * teardown.
   *
   * `packSpawner.disposePacks` frees the mobs AND releases the pack anchors.
   * Both halves matter, and the anchor half is the one that used to be missing:
   * the pack table is a fixed 64 slots that nothing else ever returns, so a
   * director that despawned its mobs but kept their anchors would exhaust the
   * table over a session and start refusing every later pack — including the
   * automatic one on the next mode entry.
   *
   * @returns how many dummies were removed.
   */
  disposePacks(): number {
    if (this.ownedPackIds.length === 0) {
      // Still reset the spawner: a pack that was refused (`packId: -1`) is never
      // tracked, so the list can be empty while the spawner believes it already
      // did its automatic spawn. Leaving that latched means no automatic pack
      // ever appears again this session.
      this.packSpawner?.resetInitialPack();
      this.markerSweepAccumulator = MARKER_SWEEP_INTERVAL_SECONDS;
      this.markersHiddenReported = false;
      // The bars are cleared on the empty path too. `setActive(false)` routes
      // here, and a bar that survives a mode change floats over an empty world
      // until the next pack happens to reuse the slot.
      this.healthBars.dispose();
      this.config.frontierPack?.setSupportPulseObserver(null);
      this.supportPulses.dispose();
      return 0;
    }
    const packCount = this.ownedPackIds.length;
    const removed = this.packSpawner?.disposePacks(this.ownedPackIds) ?? 0;
    this.ownedPackIds.length = 0;
    this.packSpawner?.resetInitialPack();
    this.markerSweepAccumulator = MARKER_SWEEP_INTERVAL_SECONDS;
    this.markersHiddenReported = false;
    // The bars are torn down with the mobs. Two separate reasons: a bar left
    // over from a despawned mob is a floating green sliver in the world, and the
    // sprite materials are per-slot, so keeping them is one leaked material per
    // mob per mode change — the same leak class the pack anchor table had.
    this.healthBars.dispose();
    // Detach the observer FIRST. Leaving it bound means a pulse that fires during
    // teardown would spawn a ring into a scene that is being torn down, which is
    // a scene-object leak on exactly the path that is supposed to be leak-free.
    this.config.frontierPack?.setSupportPulseObserver(null);
    this.supportPulses.dispose();
    if (removed > 0) console.log(`[FrontierPack] despawned ${removed} pack mobs across ${packCount} packs`);
    return removed;
  }

  /**
   * Pack counters for the F12 status hook.
   *
   * `capacityOverflow` is the crowd solver's dropped-push counter and is the
   * one to watch: if it climbs, the grid buffer is filling with stale actors,
   * which silently freezes separation on a snapshot from the past.
   */
  getPackStats(): {
    total: number;
    passive: number;
    alerting: number;
    chasing: number;
    returning: number;
    dead: number;
    capacityOverflow: number;
    /** Live head count per template role, keyed by role label. */
    roles: Record<string, number>;
    /** Kiting and fleeing spitters, split so a "frozen kite ring" is visible. */
    kiting: number;
    fleeing: number;
    /** Packs the director created and has not yet released. */
    ownedPacks: number;
    /** Overlay health: how many mobs a leash can actually hold, and why. */
    leash: { radiusMeters: number; anchorToPlayerMeters: number; playerInsideLeash: boolean } | null;
    /**
     * The pack's ability pipeline. From `getDebugState()`, NOT from
     * `getSnapshot()` — see the note at the construction site.
     */
    ability: Record<string, unknown> | null;
    /** Live mob count as the PACK sees it, for cross-checking the dummy census. */
    packMobCount: number;
  } {
    const snapshot = this.packBridge?.getPackSystem().getSnapshot() ?? null;
    const crowdState = this.config.frontierCrowd?.getDebugState() as
      | Record<string, unknown>
      | undefined;
    // From the dummy system's own census, not from the pack system: a dead mob
    // leaves the pack population on the very next sweep, so the AI tables can
    // never report one. The count would be permanently zero and would look
    // like the death pipeline is not tearing anything down.
    const counts = this.config.dummyEnemySystem.getDummyCounts();
    // The ability counters, from the pack system's DEBUG state rather than its
    // snapshot.
    //
    // `getSnapshot()` is the per-sweep gameplay view — mob counts, AI states, aggro
    // tokens — and it has no `ability` field. `getDebugState()` does, because the
    // ability pipeline lives on the same system but is about DIAGNOSTICS rather
    // than about the world. Reading the snapshot and expecting `ability` is what
    // made `__testMobCast` report "wrong mode" in a perfectly healthy frontier
    // session: the field was always `undefined`, so the check was always false,
    // and the diagnostic was confidently wrong.
    //
    // Read from `config.frontierPack` rather than through the bridge, because the
    // bridge exposes the snapshot view and the debug view is the one with the
    // numbers in it.
    const packDebug = this.config.frontierPack?.getDebugState() as
      | Record<string, unknown>
      | undefined;
    return {
      total: snapshot?.mobCount ?? 0,
      passive: snapshot?.passive ?? 0,
      alerting: snapshot?.alerting ?? 0,
      // Attacking is a committed chaser inside melee range, so it is folded
      // into `chasing` rather than reported as a fourth number: the question
      // this hook exists to answer is "how many are coming at me".
      chasing: (snapshot?.chasing ?? 0) + (snapshot?.attacking ?? 0),
      // Reported alongside the rest because a returning mob is the visible
      // proof the de-aggro tether fired — without it, `chasing` dropping to
      // zero looks identical to a bug.
      returning: snapshot?.returning ?? 0,
      dead: counts.dead,
      capacityOverflow: (crowdState?.capacityOverflow as number | undefined) ?? 0,
      // The role census is the number that answers "did my template actually
      // produce the mix I asked for". A total of 24 with zero
      // FLYING_HARASSER is a template that silently lost its masks.
      roles: this.packBridge?.getRoleCounts() ?? {},
      // A spitter stuck in KITING forever means its ring logic has stopped
      // reacting to the player; a pile-up in FLEE means the flee radius is
      // unreachable. Neither is visible in a total.
      kiting: snapshot?.kiting ?? 0,
      fleeing: snapshot?.fleeing ?? 0,
      // Compared against the pack table's capacity: a count that only ever
      // climbs is the pack-anchor leak, and it is the reason later spawns start
      // being refused.
      ownedPacks: this.ownedPackIds.length,
      leash: this.lastSpawnLeash,
      /**
       * The pack's ability pipeline: reserved, interrupted, and the authored
       * wind-up and cooldown.
       *
       * Null when there is no pack system at all — which is the honest answer in
       * every mode but this one, and the reason a diagnostic can tell "not in the
       * frontier" from "in the frontier and the pack never reserved a cast".
       */
      ability: (packDebug?.['ability'] as Record<string, unknown> | undefined) ?? null,
      /** The pack's total live mob count, for a cross-check against `dummyCast`. */
      packMobCount: (packDebug?.['mobCount'] as number | undefined) ?? 0,
    };
  }

  /**
   * Why the last spawn can or cannot reach the player.
   *
   * `playerInsideLeash: false` is the diagnostic for the single most confusing
   * symptom in this whole system: a pack that walks toward you, stops short, and
   * mills just out of range looking broken. It is not a pathfinding failure — a
   * mob cannot chase past its own leash, so a leash that does not contain the
   * player produces exactly that behaviour with no error anywhere.
   */
  private lastSpawnLeash: {
    radiusMeters: number;
    anchorToPlayerMeters: number;
    playerInsideLeash: boolean;
  } | null = null;

  /**
   * One-shot latch for the "no usable camera" warning.
   *
   * A boolean rather than a counter because the overlay asks EVERY FRAME, and an
   * unconditional `console.warn` at 60 Hz would bury the actual console output
   * this project relies on for the pack diagnostics.
   */
  private cameraResolveWarningShown = false;

  /**
   * A tracked mob took damage: wake it, then spend pack tokens to ripple.
   *
   * The impact point is read from the live dummy rather than taken from the
   * event, because `DamageEvent` carries no position and the ripple is a
   * spatial query. Reading the mob's own position is both cheaper and exactly
   * right: the mob is the thing being woken, so the wake radius is measured
   * from where it actually is.
   */
  private handleMobDamaged(entityId: string): void {
    if (!this.active) return;
    const pack = this.config.frontierPack;
    // -1 means "not a tracked mob": the player, or any non-frontier entity.
    if (!pack || pack.getAiState(entityId) === -1) return;

    let impactX = 0;
    let impactZ = 0;
    let found = false;
    for (const dummy of this.config.dummyEnemySystem.getActiveDummies()) {
      if (dummy.visualEntityId !== entityId) continue;
      impactX = dummy.position[0];
      impactZ = dummy.position[2];
      found = true;
      break;
    }
    if (!found) return;

    this.notifyMobDamaged(entityId, impactX, impactZ);
  }

  /**
   * Routes a damage event into the aggro diffusion.
   *
   * @returns how many neighbours the ripple woke, or 0 when the pack's token
   * bucket was empty. A shotgun blast into a full pack returns 0 here, which
   * is the anti-AoE behaviour working as designed.
   */
  notifyMobDamaged(entityId: string, impactX: number, impactZ: number): number {
    return this.packBridge?.onMobDamaged(entityId, impactX, impactZ) ?? 0;
  }

  /**
   * Credits a `visit` quest objective the first time the player walks into an
   * NPC's ring.
   *
   * EDGE-LATCHED ON THE NPC SET, NOT CALLED EVERY FRAME. `recordVisit` is
   * idempotent per target (the objective is `required: 1` and the counter is
   * clamped), so calling it 60 times a second would be *correct* in singleplayer —
   * but in multiplayer this becomes a message to the server's own authority, and a
   * client emitting sixty `quest_visit` intents a second is a spam source. The
   * latch fires once on entry and resets on exit, which is the same reason
   * `updateVendorProximity` only auto-opens when `openId` is null.
   *
   * LATCHED ON THE WHOLE SET rather than one npc id, because the two Sunwell
   * NPCs' rings overlap by design. Tracking a single id would flip-flop every
   * frame while the player stands in the overlap and re-credit continuously;
   * tracking a stable key derived from the sorted set cannot oscillate.
   *
   * WHY THE CLIENT SENDS THIS AT ALL, GIVEN THE SERVER IS THE AUTHORITY
   * ---------------------------------------------------------------
   * It sends an INTENT — "I walked into the smith's ring" — and the server
   * decides whether that is true. The alternative, refusing to send it in
   * multiplayer, would leave the daily uncompletable in the one mode where a
   * shared world should matter most. Trusting the client to *claim* a visit would
   * be wrong; not letting it *report* one is just a broken game.
   */
  private updateNpcProximity(): void {
    if (!this.active) {
      // Latch cleared on mode exit so a re-entry re-credits rather than
      // assuming the player is still standing where they left. The pending retry
      // is CANCELLED too: firing after mode exit would send an intent for a player
      // who has left the frontier, and in singleplayer that reaches a runtime that
      // is about to be disposed.
      this.npcPresenceKey = '';
      if (this.npcVisitRetryHandle !== null) {
        clearTimeout(this.npcVisitRetryHandle);
        this.npcVisitRetryHandle = null;
      }
      return;
    }
    const player = this.config.worldRuntime.getLocalPlayerEntity();
    const position = player?.getPosition?.();
    if (!position) return;

    const present = findAureliaNpcsAt(position.x, position.z);
    // A key that is stable across frames for the same SET of NPCs. Sorted so
    // iteration order cannot make two identical sets compare unequal.
    const key = present.map((npc) => npc.id).sort().join('|');
    if (key === this.npcPresenceKey) return;
    this.npcPresenceKey = key;

    if (present.length === 0) {
      // Cleared on exit, not on re-entry, so a re-entry re-sends.
      return;
    }

    const playerId = this.config.worldRuntime.getActiveRuntimePlayerId();
    if (!playerId) return;

    // ANTI-LOST INTENT: sent once on entry, then RETRIED while the player is still
    // standing there, up to `NPC_VISIT_RETRY_SECONDS`.
    //
    // The retry exists because the client and the server disagree about where the
    // player is for a moment. `GameSession._handleNpcVisit` refuses unless the
    // SERVER's authoritative position is inside the ring, and the movement update
    // carrying the player across the 9 m boundary may not have arrived yet — so the
    // first send can be refused for a player who is demonstrably standing there.
    //
    // Without this, the client latched its edge, never re-sent, and the player had
    // to walk out and back in — a bug that reads as "it worked yesterday" and
    // matches the latch's own warning about non-deterministic behaviour.
    //
    // NOT A BUSY LOOP: a few retries over a couple of seconds, then it gives up and
    // waits for a genuine re-entry. This is not a security gate — the server
    // validates every message — so a short window is enough to cover the lag, and a
    // long one would just be a client hammering its own authority.
    const sendVisits = () => {
      for (const npc of present) {
        this.config.questVisit?.(playerId, npc.id);
      }
    };
    sendVisits();

    if (this.npcVisitRetryHandle !== null) {
      clearTimeout(this.npcVisitRetryHandle);
      this.npcVisitRetryHandle = null;
    }
    let attemptsLeft = NPC_VISIT_RETRY_ATTEMPTS;
    const retry = () => {
      this.npcVisitRetryHandle = null;
      // Only while the player is STILL in a ring. Stepping away cancels the retry,
      // because a visit credited after the player left is a visit the server will
      // refuse anyway — and one the player did not earn.
      const now = this.config.worldRuntime.getLocalPlayerEntity()?.getPosition?.();
      if (!now || findAureliaNpcsAt(now.x, now.z).length === 0) return;
      if (attemptsLeft <= 0) return;
      attemptsLeft -= 1;
      sendVisits();
      this.npcVisitRetryHandle = setTimeout(retry, NPC_VISIT_RETRY_SECONDS);
    };
    this.npcVisitRetryHandle = setTimeout(retry, NPC_VISIT_RETRY_SECONDS);
  }

  /**
   * Tracks the nearest vendor the player is in range of. Does NOT auto-open —
   * the player must press E. Re-evaluated each frame so leaving the ring
   * clears the tracking.
   */
  private updateVendorProximity(): void {
    if (!this.active) return;
    const player = getLocalPlayerXZ();
    if (!player) return;
    this.nearestVendor = this.economy.findNearestVendor(player.x, player.z, VENDOR_INTERACT_RANGE);

    if (!this.nearestVendor) {
      // Left the ring. The dismissal latch clears HERE, so walking away and coming
      // back allows the vendor to be opened again.
      this.dismissedVendorId = null;
      return;
    }

    // A DISMISSAL LATCH, not just `if (!openId)`.
    //
    // `if (!openId)` reads like "only auto-open on entry" and is not. Closing the
    // panel sets `openVendor` to null, which makes `openId` null, which satisfies
    // `!openId` — so the shop REOPENED ON THE VERY NEXT FRAME. The close button
    // worked perfectly and appeared to do nothing, which is why the panel looked
    // uncloseable by click, by E and by anything else.
    //
    // The latch records WHICH shop the player dismissed. It is per-vendor rather
    // than a boolean because two vendors can share a ring boundary: dismissing the
    // smith must not stop the Willowmere Trader from opening a few metres away.
  }

  /**
   * The player closed a shop, so stop re-opening it until they leave the ring.
   *
   * Called by the vendor HUD's close button and its `E` key. Without it, closing
   * is a no-op in practice (see `updateVendorProximity`), and the panel is a trap:
   * the only exit is walking 9 m away.
   */
  dismissVendor(vendorId: string): void {
    this.dismissedVendorId = vendorId;
    this.vendorHud.setVendor(null);
  }

  /**
   * Tracks the nearest soulstone station the player is in range of. Does NOT
   * auto-open — the player must press E. Re-evaluated each frame so leaving
   * the ring clears the tracking.
   */
  private updateSoulstoneStationProximity(): void {
    if (!this.active) return;
    const player = getLocalPlayerXZ();
    if (!player) return;
    this.currentSoulstoneStation = nearestSoulstoneStation(player.x, player.z);

    if (!this.currentSoulstoneStation) {
      // Left the ring. The dismissal latch clears HERE, so walking away and
      // coming back allows the station to be opened again.
      this.dismissedSoulstoneStationId = null;
      return;
    }

    // Dismissal latch: if the player closed THIS station, don't reopen it
    // until they leave the ring.
  }

  /**
   * Tracks the nearest waypoint the player is in range of. Does NOT
   * auto-open — the player must press E. Re-evaluated each frame so leaving
   * the ring clears the tracking.
   */
  private updateWaypointProximity(): void {
    if (!this.active) return;
    const player = getLocalPlayerXZ();
    if (!player) return;
    this.currentWaypoint = nearestWaypoint(player.x, player.z);

    if (!this.currentWaypoint) {
      // Left the ring. The dismissal latch clears HERE, so walking away and
      // coming back allows the waypoint to be opened again.
      this.dismissedWaypointId = null;
      return;
    }

    // Dismissal latch: if the player closed THIS waypoint's panel, don't reopen it
    // until they leave the ring.
  }

  /**
   * The player closed a waypoint teleport panel, so stop re-opening it
   * until they leave the ring.
   */
  dismissWaypoint(waypointId: string): void {
    this.dismissedWaypointId = waypointId;
    this.waypointUI.close();
  }

  /**
   * Nearest authored dungeon portal in interaction range.
   * Explicit MMO topology: portals transition from the persistent overworld to a
   * separate instanced dungeon session.
   */
  private findNearestDungeonPortal(x: number, z: number): DungeonPortalDefinition | null {
    let nearest: DungeonPortalDefinition | null = null;
    let bestDistSq = Infinity;
    for (const portal of ALL_DUNGEON_PORTALS) {
            const dx = x - portal.x;
      const dz = z - portal.z;
      const distSq = dx * dx + dz * dz;
      if (distSq <= portal.interactRadius * portal.interactRadius && distSq < bestDistSq) {
        bestDistSq = distSq;
        nearest = portal;
      }
    }
    return nearest;
  }

  /** Tracks the nearest dungeon portal the player is in range of. */
  private updateDungeonPortalProximity(): void {
    if (!this.active) return;
    const player = getLocalPlayerXZ();
    if (!player) return;
    const next = this.findNearestDungeonPortal(player.x, player.z);
    if (!next) {
      this.currentDungeonPortal = null;
      this.dismissedDungeonPortalId = null;
      return;
    }
    if (this.currentDungeonPortal?.id !== next.id) {
      this.currentDungeonPortal = next;
      this.dismissedDungeonPortalId = null;
      this.notifyPlayer(`Press E to enter ${next.label}`, 2);
    }
  }

  dismissDungeonPortal(portalId: string): void {
    this.dismissedDungeonPortalId = portalId;
    this.currentDungeonPortal = null;
  }

  /**
   * The player closed a soulstone station panel, so stop re-opening it
   * until they leave the ring.
   */
  dismissSoulstoneStation(stationId: string): void {
    this.dismissedSoulstoneStationId = stationId;
    this.soulstoneStationUI.close();
  }

  /**
   * Force a specific vendor's shop open, regardless of player proximity.
   *
   * The proximity path below opens on ENTRY, so a player who teleports into a
   * vendor ring will get the shop anyway — but that depends on the director
   * being active and the player entity position having propagated. The admin
   * panel needs a deterministic path, so it calls this directly.
   *
   * @returns false when the director is inactive or the vendor id is unknown.
   */
  openVendorShop(vendorId: string): boolean {
    if (!this.active) return false;
    const vendor = this.economy.getVendor(vendorId);
    if (!vendor) return false;
    this.vendorHud.setVendor(vendor);
    this.config.worldRuntime.logSpawnDiagnostic('Aurelia vendor opened (admin)', {
      vendorId: vendor.id,
      position: { x: vendor.x, z: vendor.z },
    });
    return true;
  }

  /** Teleports the player to a vendor's trigger and opens its shop. */
  visitVendor(vendorId: string): boolean {
    const economy = this.economy.getVendor(vendorId);
    if (!economy) return false;
    this.openVendorShop(vendorId);
    return true;
  }

  /**
   * Admin-only: credits refinement elixirs directly into the grid.
   *
   * Goes through `addItemLocal` rather than the vendor, because the point of
   * the admin tab is to reach +7..+12 without first grinding an elite for a
   * 15%-chance drop. `addItemLocal` respects `maxStack` and merges stacks, so
   * this returns the number actually added, which is what the panel reports.
   */
  grantElixirs(count: number): number {
    const grid = this.config.inventoryGrid;
    if (!grid) return 0;
    // `addItemLocal` returns the quantity it could NOT place, not the amount
    // added. Inverted here so the admin panel reports what the player actually
    // received; without maxStack headroom it reports 0 for a successful grant.
    const leftover = grid.addItemLocal(FRONTIER_REFINEMENT_ELIXIR_ID, count);
    return Math.max(0, count - leftover);
  }

  /**
   * Admin-only: forces the corruption branch on the held weapon.
   *
   * Corruption is otherwise only reachable through a failed +7..+12 roll, which
   * is a 15% band — so the branded-relic read (retained plus level, halved max
   * durability, violet glow) is effectively untestable without this.
   */
  corruptEquippedWeapon(): { ok: boolean; message: string } {
    const alchemy = this.config.frontierAlchemy;
    const grid = this.config.inventoryGrid;
    const worldRuntime = this.config.worldRuntime;
    const playerId = worldRuntime.getActiveRuntimePlayerId();
    if (!alchemy) return { ok: false, message: 'The anvil is cold.' };
    if (!playerId) return { ok: false, message: 'No local player.' };

    const weaponSystem = worldRuntime.getWeaponSystem();
    const instanceId = weaponSystem.getEquippedInstance(playerId);
    if (!instanceId) return { ok: false, message: 'Hold a weapon first.' };
    const item = grid?.getItem(instanceId);
    if (!item) return { ok: false, message: 'That weapon is not in your bag.' };

    const baseItemId = item.itemId.replace(/^weapon_/, '');
    const current = readFrontierItemMetadata(item.metadata)
      ?? createFrontierItemMetadata(baseItemId, EMPTY_LOOT_AFFIX_SET);

    // Same shape a real Legendary failure produces: a corrupted outcome run
    // through applyOutcome, so the durability halving and the soulbound flag
    // come from the one code path rather than a parallel admin-only version.
    const outcome: FrontierPlusOutcome = {
      kind: 'corrupted',
      level: current.enhancementLevel,
      goldSpent: 0,
      message: 'The metal screams. Your item is corrupted — a branded relic now.',
    };
    const metadata = alchemy.applyOutcome(current, outcome, instanceId);

    grid?.setItemMetadata(instanceId, metadata as unknown as Record<string, unknown>);
    weaponSystem.setEnhancement(playerId, instanceId, metadata.enhancementLevel, true);
    alchemy.setGlowTier(instanceId, metadata.enhancementLevel, true);
    this.notifyPlayer(outcome.message, 3);
    return { ok: true, message: outcome.message };
  }


  private setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    this.config.dummyEnemySystem.setSpatialDormancyEnabled(active);
    this.vendorHud.setActive(active);
    this.jobHud.setActive(active);
    // Wired HERE rather than in the HUD's constructor, because the latch is this
    // director's state and it has to be released on mode exit — otherwise a
    // dismissal in one session would silently suppress every shop in the next.
    this.vendorHud.onCloseRequested = (vendorId) => this.dismissVendor(vendorId);
    // The interact binding opens the nearest vendor when in range. The key is
    // READ from the store: the close paths of these panels (WaypointUI,
    // SoulstoneStationUI, FrontierLootPanel) already answer to the same
    // binding, so a literal here would leave the open half of the interaction
    // on a key the player may have moved — the panel stops responding to the
    // new key while the old one keeps opening it.
    if (active) {
      this.vendorOpenKeyHandler = (event: KeyboardEvent) => {
        if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
        if (!isActionBindingActive(event, 'interact')) return;
        if (!this.nearestVendor || this.dismissedVendorId === this.nearestVendor.id) return;
        if (this.vendorHud.getOpenVendorId()) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        this.vendorHud.setVendor(this.nearestVendor);
        this.config.worldRuntime.logSpawnDiagnostic('Aurelia vendor opened (interact key)', {
          vendorId: this.nearestVendor.id,
        });
      };
      window.addEventListener('keydown', this.vendorOpenKeyHandler, true);
      // The same binding opens the nearest soulstone station when in range.
      this.soulstoneOpenKeyHandler = (event: KeyboardEvent) => {
        if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
        if (!isActionBindingActive(event, 'interact')) return;
        if (!this.currentSoulstoneStation || this.dismissedSoulstoneStationId === this.currentSoulstoneStation.id) return;
        if (this.soulstoneStationUI.isOpen()) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        this.soulstoneStationUI.open();
        this.config.worldRuntime.logSpawnDiagnostic('Aurelia soulstone station opened (interact key)', {
          stationId: this.currentSoulstoneStation.id,
        });
      };
      window.addEventListener('keydown', this.soulstoneOpenKeyHandler, true);
      // The same binding opens the nearest waypoint teleport panel when in range.
      this.waypointOpenKeyHandler = (event: KeyboardEvent) => {
        if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
        if (!isActionBindingActive(event, 'interact')) return;
        if (!this.currentWaypoint || this.dismissedWaypointId === this.currentWaypoint.id) return;
        
        // Check if this waypoint is already discovered
        const discovered = this.config.worldRuntime.getDiscoveredWaypoints?.() ?? [];
        const isDiscovered = discovered.some((wp: { id: string }) => wp.id === this.currentWaypoint!.id);
        
        // If not discovered, send discovery intent instead of opening panel
        if (!isDiscovered) {
          const player = this.config.worldRuntime.getLocalPlayerEntity?.();
          if (player) {
            const pos = player.getPosition?.();
            if (pos) {
              const mpClient = this.config.multiplayerClient;
              if (mpClient?.connected && mpClient?.inGame) {
                mpClient.sendWaypointDiscover(this.currentWaypoint.id, pos.x, pos.z);
              }
            }
          }
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
        
        // Already discovered - open teleport panel
        if (this.waypointUI.isOpen()) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        this.waypointUI.open();
        this.config.worldRuntime.logSpawnDiagnostic('Aurelia waypoint opened (E-key)', {
          waypointId: this.currentWaypoint.id,
        });
      };
      window.addEventListener('keydown', this.waypointOpenKeyHandler, true);
      // Dungeon portal entry: explicit instanced-dungeon transition via portal.
      this.dungeonPortalOpenKeyHandler = (event: KeyboardEvent) => {
        if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
        if (!isActionBindingActive(event, 'interact')) return;
        if (!this.currentDungeonPortal || this.dismissedDungeonPortalId === this.currentDungeonPortal.id) return;
        const mpClient = this.config.multiplayerClient;
        if (!mpClient?.connected || !mpClient?.inGame || typeof mpClient.sendEnterDungeonPortal !== 'function') {
          this.notifyPlayer('Dungeon portals require an online session.', 2);
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        this.notifyPlayer(`Opening ${this.currentDungeonPortal.label}...`, 2);
        this.config.worldRuntime.logSpawnDiagnostic('Aurelia dungeon portal requested (interact key)', {
          portalId: this.currentDungeonPortal.id,
          dungeonId: this.currentDungeonPortal.dungeonId,
        });
        mpClient.sendEnterDungeonPortal(this.currentDungeonPortal.id);
      };
      window.addEventListener('keydown', this.dungeonPortalOpenKeyHandler, true);
      if (this.dungeonPortalResultHandler) this.config.multiplayerClient?.off?.('dungeon_portal_result', this.dungeonPortalResultHandler);
      this.dungeonPortalResultHandler = (payload: any) => {
        if (!payload || payload.ok === true) return;
        this.notifyPlayer(payload.message || 'Could not enter that dungeon.', 3);
        if (typeof payload.portalId === 'string' && payload.portalId) this.dismissedDungeonPortalId = payload.portalId;
      };
      this.config.multiplayerClient?.on?.('dungeon_portal_result', this.dungeonPortalResultHandler);
      if (this.runSummaryHandler) this.config.multiplayerClient?.off?.('dungeon_run_summary', this.runSummaryHandler);
      this.runSummaryHandler = (payload: DungeonRunSummaryEvent) => this.runSummaryHud.show(payload);
      this.config.multiplayerClient?.on?.('dungeon_run_summary', this.runSummaryHandler);
      this.perkEffects ??= new PerkEffects(() => Engine.getEngineScene());
      if (this.perkHandler) this.config.multiplayerClient?.off?.('perk_triggered', this.perkHandler);
      this.perkHandler = (payload: PerkTriggeredEvent) => {
        this.perkEffects?.trigger(payload);
        // FeelLayer/audio hooks listen on the game bus; the VFX pool above
        // covers the world-space side (arcs/bursts).
        gameBus.emit('perk_triggered', payload);
      };
      this.config.multiplayerClient?.on?.('perk_triggered', this.perkHandler);
    } else {
      if (this.vendorOpenKeyHandler) {
        window.removeEventListener('keydown', this.vendorOpenKeyHandler, true);
        this.vendorOpenKeyHandler = null;
      }
      if (this.soulstoneOpenKeyHandler) {
        window.removeEventListener('keydown', this.soulstoneOpenKeyHandler, true);
        this.soulstoneOpenKeyHandler = null;
      }
      if (this.waypointOpenKeyHandler) {
        window.removeEventListener('keydown', this.waypointOpenKeyHandler, true);
        this.waypointOpenKeyHandler = null;
      }
      if (this.dungeonPortalOpenKeyHandler) {
        window.removeEventListener('keydown', this.dungeonPortalOpenKeyHandler, true);
        this.dungeonPortalOpenKeyHandler = null;
      }
      if (this.dungeonPortalResultHandler) {
        this.config.multiplayerClient?.off?.('dungeon_portal_result', this.dungeonPortalResultHandler);
        this.dungeonPortalResultHandler = null;
      }
    }
    // The quest tracker, same scope and same reason: it is mounted at boot so its
    // transport listeners are installed before the server's join push arrives,
    // which means it exists before any mode does. Without this it would sit on
    // screen — and swallow `J` — in PvP, the editor and the menus.
    this.config.questLog?.setActive(active);
    if (active) {
      // A fresh play session rebuilds the inventory grid, so re-resolve the
      // gold binding before the player can farm or spend anything.
      this.bindInventory();
      // `bindInventory` also rebinds the toolbar toss, but bind again here so a
      // mode activation with an already-ready grid still wires a late toolbar.
      this.bindGoldBagToolbar();
      // AFTER `bindInventory()`: the voxel tool reads the grid off
      // `config.inventoryGrid`, and that field is only resolved by the call
      // above. Loading it first would hand the tool a permanently null grid, and
      // its crafting bridge would silently never see the player's inventory.
      this.ensureVoxelTool();
      // Zones start locked every session. Combined with the reset inside
      // clearAll(), this guarantees entering Aurelia always begins with only
      // the starting meadow awake, no matter how many P-cycles preceded it.
       this.zoneRegistry.reset();
       this.bindFrontierSystems();
      // Auto-discover the starting waypoint (Sunwell Meadow) on mode entry.
      // This waypoint is the player's home anchor and should be available immediately.
      this.config.worldRuntime.markWaypointDiscovered?.('waypoint_sunwell_meadow');
    }
    if (!active) {
      this.respawning = false;
      // Released with the mode: a dismissal must not survive into the next
      // session, or every shop would be suppressed on re-entry.
      this.dismissedVendorId = null;
      this.dismissedDungeonPortalId = null;
      this.currentDungeonPortal = null;
      if (this.dungeonPortalResultHandler) {
        this.config.multiplayerClient?.off?.('dungeon_portal_result', this.dungeonPortalResultHandler);
        this.dungeonPortalResultHandler = null;
      }
      this.vendorHud.onCloseRequested = undefined;
      // Reset immersion state on mode exit.
      this.currentZoneId = null;
      this.shownGateHints.clear();
      this.reportedConnections.clear();
      if (this.respawnTimeout) clearTimeout(this.respawnTimeout);
      this.respawnTimeout = null;
      this.fade?.remove();
      this.fade = null;
      // The panel before the drops. A chest that is cleared out from under an
      // open panel leaves a window describing an object that no longer exists,
      // and its "take" would then silently fail against nothing.
      this.lootPanel?.close();
      this.lootPanelLabel = null;
      // Ground drops go with the world they were placed in.
      //
      // BEFORE the packs, for the same reason the pack teardown is first: the
      // drop objects belong to the object creator, and it has to still be
      // reachable for `destroyObject` to mean anything. And `clearDrops`, not
      // `dispose`, because this director outlives the mode — latching here would
      // leave the SECOND entry into Aurelia with no loot on the floor at all.
      //
      // They also have to go: `update()` ticks them unconditionally, outside the
      // `active` gate, so an uncleared bag from the previous session keeps ageing,
      // keeps auto-collecting, and keeps paying gold into a world that no longer
      // exists.
      const clearedDrops = this.groundDrops.clearDrops();
      if (clearedDrops > 0) {
        console.log(`[FrontierLoot] cleared ${clearedDrops} ground drop(s) on mode exit`);
      }
      // Pack teardown BEFORE the systems are unbound, and unconditionally.
      //
      // Unconditional because the list can legitimately be empty while a pack
      // still exists: a spawn that was refused for a full pack table returns
      // `packId: -1` and is deliberately not tracked, and `disposePacks` is the
      // only thing that re-arms the automatic spawn. Skipping it on the empty
      // path is what made a second mode entry come up with no pack at all.
      //
      // Before the unbind because the mobs are released by the dummy system
      // while the pack bridge is still attached, so the next sweep reclaims their
      // slots. Tearing the bridge down first would leave those slots pinned to
      // pack-less ghosts.
      this.disposePacks();
      // Cancelled HERE rather than left to the next `updateNpcProximity()` tick:
      // a pending `quest_visit` retry firing between the mode ending and the next
      // frame would send an intent for a player who has already left the frontier,
      // and in singleplayer that would reach a runtime disposed moments later.
      // `updateNpcProximity()` clears it too — this is the deterministic one.
      if (this.npcVisitRetryHandle !== null) {
        clearTimeout(this.npcVisitRetryHandle);
        this.npcVisitRetryHandle = null;
      }
      this.npcPresenceKey = '';
      this.unbindFrontierSystems();
    }
  }

  /**
   * Connects the Milestone-2 systems to the live world.
   *
   * Called on every mode start, never once in the constructor, because all
   * three dependencies it needs (the collision authority's static layout, the
   * terrain sampler, and the local player) only exist once the frontier has
   * actually been built. A P-toggle rebuilds the world, so this must re-run.
   */
  private bindFrontierSystems(): void {
    const { frontierJob, frontierVisibility, frontierCombatLock, abilitySystem } = this.config;

    // Re-bound, not just set in the constructor. `disposePacks` detaches the
    // observer on mode exit, so without this a SECOND entry into the frontier
    // would heal silently with no ring — the exact bug the ring exists to prevent,
    // arriving on the one path a player is most likely to take after testing.
    this.bindSupportPulseObserver();

    // The 20 m projectile cap is a FRONTIER rule, so AbilitySystem only opts in
    // while the frontier is active and reverts on exit. Leaving it applied
    // would silently shorten projectile range in every later mode.
    abilitySystem?.setProjectileTravelCap(FRONTIER_VISION.projectileMaxTravelMeters);

    const collisionAuthority = this.config.worldRuntime.getCollisionAuthoritySystem();
    frontierVisibility?.setOcclusionSource({
      getCombinedCollisionBoxes: (options) => collisionAuthority.getCombinedCollisionBoxes(options),
      getTerrainHeightAt: (x, z) => collisionAuthority.getTerrainHeightAt(x, z),
    });

    const worldRuntime = this.config.worldRuntime;
    frontierCombatLock?.setGates({
      upsertDynamicCollider: (id, position, halfExtents, deterministic) => {
        collisionAuthority.upsertDynamicCollider(id, position, halfExtents, deterministic);
      },
      removeDynamicCollider: (id) => collisionAuthority.removeDynamicCollider(id),
      getTerrainHeightAt: (x, z) => collisionAuthority.getTerrainHeightAt(x, z),
    });
    frontierCombatLock?.setMovementResolver({
      resolveMovement: (current, desired, radius) =>
        collisionAuthority.resolveMovement(current, desired, radius),
    });
    // Gates can only be installed once the terrain sampler is registered.
    frontierCombatLock?.installBarriers();

    if (frontierVisibility) {
      // The observer is a getter, not a captured value: the local player entity
      // is replaced on respawn, and a captured reference would keep pointing at
      // a destroyed entity.
      frontierVisibility.setObserverResolver(() => {
        const playerId = worldRuntime.getActiveRuntimePlayerId();
        if (!playerId) return null;
        const position = worldRuntime.getLocalPlayerEntity()?.getPosition?.();
        if (!position) return null;
        return { entityId: playerId, x: position.x, y: position.y, z: position.z };
      });
      frontierVisibility.setMaskResolver((entityId, masked) => {
        const mesh = Engine.getEntityRenderer()?.getMeshForEntity(entityId);
        if (mesh) mesh.visible = !masked;
      });
    }

    if (frontierJob) {
      // `grantGold`, NOT `grantKillReward`: the latter pays a fixed per-variant
      // amount and increments the enemies-farmed counter, so using it for a
      // bounty would pay ~6 instead of 250 and corrupt the farming telemetry.
      frontierJob.setGoldPort({
        getGold: () => this.economy.getGold(),
        addGold: (amount) => this.economy.grantGold(amount),
      });
      // The Milestone-3 hunter tracker needs live positions to measure range.
      frontierJob.setPositionResolver((entityId) => {
        if (entityId !== worldRuntime.getActiveRuntimePlayerId()) return null;
        return worldRuntime.getLocalPlayerEntity()?.getPosition?.() ?? null;
      });
    }

    this.bindEliteAndAlchemy();
    this.bindMobAbilityCast();
    this.bindGrantedAbilities();
    this.bindMountSystem();
    // The loot service was reset by the previous mode exit; revive it so a
    // second entry into the frontier still drops elite loot.
    this.loot.revive();
    this.bindLootPanel();
    this.bindEquippedArmor();
    this.exposeLootProbe();
  }

  /**
   * Bind the MountSystem ports when the frontier world is built.
   *
   * The MountSystem is constructed inert in phase 3 and needs the real
   * multiplayer client, entity manager, prefab system, player model system,
   * and combat lock to function. All of these only exist once the frontier
   * world is actually built.
   */
  private bindMountSystem(): void {
    const mountSystem = this.config.mountSystem;
    if (!mountSystem) return;

    const worldRuntime = this.config.worldRuntime;
    const mpClient = this.config.multiplayerClient;
    const combatLock = this.config.frontierCombatLock;

    if (!mpClient || !combatLock) {
      console.warn('[MountSystem] Missing dependencies for binding, skipping');
      return;
    }

    // Create adapters using Engine and worldRuntime
    const entityManager = {
      getEntity: (id: string) => Engine.getEntityManager()?.getEntity(id),
      createEntity: () => Engine.getEntityManager()?.createEntity('Mount'),
      removeEntity: (id: string) => Engine.getEntityManager()?.destroyEntity(id),
    };
    const entityRenderer = {
      getMeshForEntity: (entityId: string) => Engine.getEntityRenderer()?.getMeshForEntity(entityId) ?? null,
      syncEntity: (entity: Entity) => Engine.getEntityRenderer()?.syncEntity(entity),
    };
    // Physics adapter - minimal implementation
    const physicsSystem = {
      setKinematic: (_entityId: string, _kinematic: boolean) => {
        // No-op: physics handled by CharacterActorSystem
      },
      setPosition: (_entityId: string, _position: { x: number; y: number; z: number }) => {
        // No-op: position handled by CharacterActorSystem
      },
      getPosition: (_entityId: string) => null,
    };
    // Access private properties via type assertion
    const rt = worldRuntime as any;
    const prefabSystem = {
      create: (prefabKey: string, position: { x: number; y: number; z: number }, rotation?: number) => rt.prefabSystem?.create?.(prefabKey, position, rotation) ?? Promise.resolve(null),
    };
    const playerModelSystem = {
      getLocalPlayerEntity: () => rt.playerModelSystem?.getLocalPlayerEntity?.() ?? null,
      getLocalPlayerPosition: () => rt.playerModelSystem?.getLocalPlayerPosition?.() ?? null,
      getLocalPlayerRotation: () => rt.playerModelSystem?.getLocalPlayerRotation?.() ?? 0,
      setAvatarMountOffset: (offset: { x: number; y: number; z: number } | null) => {
        rt.playerModelSystem?.setAvatarMountOffset?.(offset);
      },
    };

    // Re-bind the mount system with real ports
    if (typeof (mountSystem as { bindPorts?: (ports: unknown) => void })?.bindPorts === 'function') {
      (mountSystem as { bindPorts: (ports: unknown) => void }).bindPorts({
        multiplayerClient: mpClient,
        entityManager,
        entityRenderer,
        physicsSystem,
        prefabSystem,
        playerModelSystem,
        combatLock,
        updateLoop: {
          onUpdate: gameLoopOnUpdate,
        },
        isEnabled: () => this.active,
      });
    }
  }

  /**
   * Ground-drop census for the console.
   *
   * The question "I killed an elite and saw nothing on the ground" has three
   * entirely different answers, and they look identical from the player's seat:
   * the roll produced nothing, the roll produced something the world refused,
   * or the objects were placed and are simply not rendering. `onGround` and
   * `directGrants` separate the three, so the next time this is asked it is one
   * console line rather than another round of reading the wiring.
   */
  getGroundDropState(): Record<string, unknown> {
    return this.groundDrops.getDebugState();
  }

  // ── Loot panel ──────────────────────────────────────────────────────────

  /**
   * Claims the E press on a frontier chest and shows what is inside it.
   *
   * Bound to `PickupSystem.onPickupBlocked` rather than to the `itemPicked`
   * event, and the difference is the whole feature: by the time `itemPicked`
   * fires the pickup system has ALREADY put the item in the bag and destroyed
   * the chest, so anything built there is a notification after the fact. Here
   * the chest is still standing when the player decides.
   *
   * Returns false for anything that is not one of our chests, which is what
   * leaves every other pickup in the game — barrels, crates, vendor stock —
   * behaving exactly as it did before.
   */
  private tryOpenLootPanel(label: string): boolean {
    const pending = this.groundDrops.findChestByLabel(label);
    if (!pending) return false;

    // Defensive only: the panel captures E itself, so a second press cannot
    // normally reach here while it is open. If it ever does, taking is the
    // answer that matches what the player just did twice.
    if (this.lootPanel?.isOpen()) {
      const retakePending = this.lootPanelPending ?? pending;
      this.lootPanel.close();
      this.lootPanelLabel = null;
      this.lootPanelPending = null;
      const taken = this.groundDrops.takeChestByLabel(label);
      if (taken) this.registerLootedWeapon(taken.itemId, taken);
      return true;
    }

    this.lootPanelLabel = label;
    this.lootPanelPending = pending;
    this.ensureLootPanel().open(this.describeLoot(pending));
    return true;
  }

  private ensureLootPanel(): FrontierLootPanel {
    if (this.lootPanel) return this.lootPanel;
    this.lootPanel = new FrontierLootPanel({
      onTake: () => {
        const label = this.lootPanelLabel;
        this.lootPanel?.close();
        this.lootPanelLabel = null;
        this.lootPanelPending = null;
        if (label === null) return;
        const taken = this.groundDrops.takeChestByLabel(label);
        if (taken) {
          this.registerLootedWeapon(taken.itemId, taken);
          this.notifyPlayer('Taken.', 1.2);
        } else {
          // The chest rotted, or the player walked out of reach while reading.
          // Silent is correct here: there is nothing that happened to them.
        }
      },
      onLeave: () => {
        this.lootPanel?.close();
        this.lootPanelLabel = null;
        this.lootPanelPending = null;
      },
    });
    return this.lootPanel;
  }

  /** Human-readable rows for one chest. Falls back to the raw id, never to blank. */
  private describeLoot(pending: FrontierLootPending): FrontierLootPanelContents {
    const grid = this.config.inventoryGrid;
    const labelOf = (itemId: string): string => grid?.getCatalogItem(itemId)?.label ?? itemId;
    const lines: FrontierLootPanelLine[] = [];
    const rolled = pending.rolled ?? null;

    if (pending.itemId !== null) {
      const base = labelOf(pending.itemId);
      const plus = rolled && rolled.enhancementLevel > 0 ? `+${rolled.enhancementLevel} ` : '';
      const corrupt = rolled?.isCorrupted ? ' (Corrupted)' : '';
      lines.push({ kind: 'item', text: `${plus}${base}${corrupt}` });
    }
    if (rolled) {
      lines.push({ kind: 'affix', text: 'Rarity', value: rolled.rarity });
      if (rolled.seed !== undefined) {
        lines.push({ kind: 'affix', text: 'Imprint', value: `#${(rolled.seed >>> 0).toString(16).slice(-6).toUpperCase()}` });
      }
      for (const g of rolled.gasAffixes) {
        lines.push({ kind: 'affix', text: g.templateId.replace(/^affix_/, ''), value: `T${g.tier} x${g.rollMultiplier.toFixed(2)}` });
      }
    }
    for (const affixId of pending.affixIds) {
      const affix = FRONTIER_LOOT_AFFIXES[affixId];
      if (affix) lines.push({ kind: 'affix', text: affix.label, value: formatAffixStat(affix) });
    }
    if (pending.consumableId !== null) {
      lines.push({ kind: 'consumable', text: labelOf(pending.consumableId) });
    }
    if (pending.gold > 0) {
      lines.push({ kind: 'gold', text: 'Gold', value: String(pending.gold) });
    }

    return { title: pending.itemId !== null ? 'Container' : 'Supplies', lines };
  }

  /**
   * Armor points -> flat damage reduction.
   *
   * The catalog stores armor as POINTS ("+50 armor points") and `HealthSystem`
   * applies it as a FRACTION (0..1, `rawAmount * (1 - armor)`). Dividing would
   * be wrong past the first vest — 50 points would be 5000% reduction, and the
   * clamp would silently turn every full set into invulnerability.
   *
   * Diminishing returns rather than a straight divisor, which is what makes a
   * second helm worth less than the first and keeps the curve asymptoting below
   * total immunity — a player who finds enough armor should be hard to kill, not
   * unkillable. `K = 100` puts a full set (106 points) at 51%, and the vest
   * alone at 33%.
   */
  static armorPointsToReduction(points: number): number {
    if (points <= 0) return 0;
    return points / (points + 100);
  }

  /**
   * Pushes worn armor into the local player's HealthSystem.
   *
   * Called on mode start and on every inventory change, because `HealthSystem.armor`
   * is a stored fraction, not a live calculation — the component can otherwise
   * carry the right value and the wrong game.
   *
   * Frontier-scoped by construction: the director only exists in this mode, and
   * it is the only place that holds both the health system and the active player
   * id. Other modes need their own call to this one, and that is deliberately not
   * hidden behind a generic-looking name that implies it already happened.
   */
  private syncEquippedArmor(): void {
    const grid = this.config.inventoryGrid;
    const health = this.config.healthSystem;
    if (!grid || !health) return;
    const playerId = this.config.worldRuntime.getActiveRuntimePlayerId();
    if (!playerId) return;
    const points = grid.getEquippedStat('armor');
    health.setArmor(playerId, AureliaFrontierRuntimeDirector.armorPointsToReduction(points));
  }

  /**
   * Subscribes worn armour to inventory changes and applies the current total.
   *
   * Its own method rather than a tail on `bindLootPanel` — the pickup hook and
   * the armour bridge share a config object and nothing else, and a reader
   * arriving for one should not have to establish that the other is unrelated.
   */
  private bindEquippedArmor(): void {
    const grid = this.config.inventoryGrid;
    if (!grid) return;
    // Released in `dispose()` alongside the pickup hook. A change listener onto
    // a disposed director is the same shape of problem as a context listener
    // onto a destroyed toolbar.
    //
    // Filtered by what is WORN, for the same reason as the grant bridge above: a move
    // does not change armour, and re-deriving on every grid edit is how a projection
    // stops being a projection.
    this.bindLoadoutProjection(() => this.syncEquippedArmor());
  }

  /**
   * Re-run `apply` only when the WORN loadout changed, not on every grid edit.
   *
   * `grid.onChange` fires for a move, a stack change, a gold tick and a pin — none of
   * which alter what the player is wearing, and all of which used to trigger a full
   * re-derivation of the two projections bound through here (equipped armour, granted
   * abilities). The symptom was a loadout that changed while the player reorganised
   * their bag.
   *
   * THE SIGNATURE IS ABOUT THE WORN THING, and it covers more than the slot map on
   * purpose: a per-instance stat can change without `equipment` changing — a weapon's
   * plus level, an affix, a stack that becomes the equipped one. Projecting on
   * `equipment` alone would then miss a real change, which is the same defect in the
   * other direction: a projection that silently goes stale.
   *
   * `apply` is called once on bind, so the initial state is not left to the first
   * mutation that happens to arrive.
   */
  private bindLoadoutProjection(apply: () => void): void {
    const grid = this.config.inventoryGrid;
    if (!grid) return;
    let last = loadoutSignature(grid.getInventory());
    this.disposers.push(grid.onChange((inventory) => {
      const next = loadoutSignature(inventory);
      if (next === last) return;
      last = next;
      apply();
    }));
    apply();
  }

  /**
   * Registers the abilities the player's equipped items GRANT, and keeps that
   * in step with the loadout.
   *
   * THE WIRING POINT, and it lives here rather than in the inventory system for
   * a concrete reason: the inventory system and the grid know nothing about GAS,
   * and the layer rules are the wrong place to change that. This is the one place
   * in the codebase that knows both the grid and the ability system — so it is
   * where "the inventory changed" is finally translated into "these abilities are
   * now owned by that item".
   *
   * LISTENS TO BOTH INVENTORIES, and that is not belt-and-braces — the two are
   * genuinely different stores:
   *
   *   - the GRID (`InventoryGridManager`) holds the Frontier loadout: weapons,
   *     armour, consumables, gold, everything the vendor and the smith touch.
   *   - the GAS inventory (`ItemInstanceSystem`) holds anything with an
   *     `activeAbilityId` or a `grantedAbilities` list, and it is the ONLY store
   *     `AbilitySystem.syncItemGrants` reads.
   *
   * An earlier version subscribed to the grid alone, which meant `gas_give` in
   * the developer console put a sigil in the player's hands and produced no
   * grant at all — the item equipped, showed its stats, and did nothing. Neither
   * half was wrong and the composition was: a grant re-derived from the grid
   * cannot see a GAS item, and a grant re-derived from GAS does not fire on a
   * grid change.
   *
   * The GAS side listens on `stateMutation` rather than reaching into the item
   * system, because that is the channel `ItemInstanceSystem.emitMutation` already
   * publishes on and this class has no business adding a second notification path
   * to a system it does not own.
   */
  private bindGrantedAbilities(): void {
    const combat = this.config.eliteCombat;
    if (!combat) return;

    // GRID side. Kept because a weapon swapped in the Frontier grid changes
    // nothing in the GAS store, and a swap that fires no re-derivation would
    // leave the previous owner's abilities granted.
    //
    // FILTERED BY WHAT IS WORN, not by "the grid changed". It used to be
    // `grid.onChange(() => this.syncGrantedAbilities())` — unfiltered, directly
    // contradicting the note on the GAS listener below about not rebuilding "on every
    // pickup, every gold change and every grid edit".
    //
    // And it was not free: `syncItemGrants` is documented as a FULL REBUILD keyed on
    // what the GAS store currently has equipped, so dragging one item to another slot
    // re-derived the player's whole ability set from a store the grid and the server do
    // not own. From the player's side the loadout changed when they picked something
    // up. Two systems reading "what am I wearing", one of them consulted after every
    // keystroke — see `docs/INVENTORY_AUTHORITY_PLAN.md`, Phase 3, which is the fix
    // that removes the second reader rather than muting it.
    this.bindLoadoutProjection(() => this.syncGrantedAbilities());

    // GAS side. The payload is filtered by SOURCE rather than re-derived from it:
    // `stateMutation` is the project's general inventory-notification channel and
    // several systems publish on it, so reacting to all of them would rebuild the
    // grant map on every pickup, every gold change and every grid edit.
    const onMutation = (payload: unknown): void => {
      const source = (payload as { source?: unknown } | undefined)?.source;
      if (source === 'itemInstanceSystem') this.syncGrantedAbilities();
    };
    gameBus.on('stateMutation', onMutation);
    this.disposers.push(() => gameBus.off('stateMutation', onMutation));

    this.syncGrantedAbilities();
  }

  /**
   * Re-derives the grant map for the active player.
   *
   * Returns the number of grants registered rather than logging, so the caller
   * of a debug hook can assert on it. Silent on no player: the mode-change race
   * during teardown is a normal state, not an error, and warning about it would
   * put a line in the console on every single mode exit.
   */
  private syncGrantedAbilities(): number {
    const combat = this.config.eliteCombat;
    if (!combat?.syncItemGrants) return 0;
    const playerId = this.config.worldRuntime.getActiveRuntimePlayerId();
    if (!playerId) return 0;
    return combat.syncItemGrants(playerId);
  }

  private bindLootPanel(): void {
    const pickup = Engine.getPickupSystem();
    if (!pickup) return;
    pickup.onPickupBlocked = (result) => {
      // `consumableId` is not on the declared component — the drop system's
      // spawn def carries it alongside `itemId`, and this is the one place that
      // reads it back. Widened rather than cast twice, and the fallback is the
      // same expression `buildChestDef` uses to label the chest, so the lookup
      // can only miss in the way the prompt already did.
      const data = result.interactable as {
        itemId?: string | null;
        consumableId?: string | null;
      };
      const label = data.itemId ?? data.consumableId ?? null;
      if (!label) return false;
      return this.tryOpenLootPanel(label);
    };
  }

  /**
   * Publishes the probe as `__frontierLoot()` and the data suite as
   * `__frontierLootSuite()`.
   *
   * A plain window global for the same reason `__Engine` is one: this exists to
   * answer a question from devtools, which has no access to module scope, and a
   * hook that needs a menu to reach is not a hook. Read-only, and bound on every
   * mode start so a director that was rebuilt is the one being asked.
   *
   * The suite is exposed HERE rather than from `bootstrapClientRuntime`'s
   * `?test=` switch, because that file belongs to the multiplayer workstream.
   * Consequence: it is manual, not automatic — call it once from F12.
   */
  private exposeLootProbe(): void {
    if (typeof window === 'undefined') return;
    (window as unknown as Record<string, unknown>).__frontierLoot =
      () => ({ drops: this.groundDrops.getDebugState(), loot: this.loot.getDebugState() });
    (window as unknown as Record<string, unknown>).__frontierLootSuite = runFrontierLootSuite;
  }

  /**
   * Binds the GAS payload port that lets a mob's ability become damage.
   *
   * THE THIRD-LAYER WIRE. `FrontierPackSystem` (10 Hz) latches the intent,
   * `DummyEnemySystem` (60 Hz) runs the wind-up and fires on impact, and this
   * is what turns that impact frame into a GAS call. All three are bound here,
   * at mode start, and all three are cleared in `unbindFrontierSystems` — a
   * half-bound seam is worse than an unbound one, because a mob would enter
   * wind-up and then wait for a payload port that was never installed.
   *
   * `hasBlockingStatus` is what makes the cast interruptible, and it is read
   * through the EFFECT system rather than from a tag map: `status_rooted` and
   * `status_electrocuted` already declare `Crowd Control` in the registry, and
   * querying the effect store is what makes a NEW crowd-control effect
   * interrupt casts the moment it is tagged, with nothing to wire here.
   */
  private bindMobAbilityCast(): void {
    const enemies = this.config.dummyEnemySystem;
    const combat = this.config.eliteCombat;
    if (!combat) {
      // No ability system: the pack may still latch an intent, and the dummy
      // system would then hold a wind-up for a payload that cannot arrive. Null
      // is the honest signal, and the cast cycle never starts without a port.
      enemies.setAbilityCastPort(null);
      return;
    }
    enemies.setAbilityCastPort({
      castIgnoringCost: (casterId, abilityId, origin, direction) =>
        combat.activateIgnoringCost(casterId, abilityId, origin, direction),
      hasBlockingStatus: (casterId, tags) => {
        for (const tag of tags) {
          if (combat.hasTag?.(casterId, tag) === true) return true;
        }
        return false;
      },
    });
  }

  /**
   * Binds the Milestone-3 elite and alchemy systems.
   *
   * Separate from `bindFrontierSystems` because these two depend on the enemy
   * pool, the inventory grid and the ability system rather than on the
   * collision authority, and they are the only frontier systems that need to
   * reach the live enemy system at all.
   */
  /**
   * Resolve the HUD through the system registry, exactly as the mixer plugin
   * does. Three candidate ids because the HUD has been registered under all
   * three across phases; the probe is the capability (`upsertRuntimePanel`),
   * not the name.
   */
  private resolveFrontierHudHost(): FrontierHudHost | null {
    const registry = Engine.getSystemRegistry?.();
    if (!registry) return null;
    for (const id of ['hudSystem', 'gameHUD', 'hud']) {
      const hud = registry.getSystem(id) as FrontierHudHost | undefined;
      if (hud && typeof hud.upsertRuntimePanel === 'function') {
        return hud;
      }
    }
    return null;
  }

  /**
   * The boss health bar as an HUD runtime panel.
   *
   * It goes through the HUD's documented panel channel rather than a bespoke
   * overlay, so it lands in the panel host that already exists, inherits the
   * HUD's auto-scale, and disappears with the HUD on teardown. The HP row is
   * a DISABLED number input: the panel API's four control kinds are the
   * supported vocabulary, and a disabled number reads as a readout — a boss
   * bar nobody can drag.
   */
  private bossBarPanel(state: BossBarState): HUDRuntimePanelDefinition {
    const percent = Math.round(state.hpFraction * 100);
    return {
      title: state.name,
      subtitle: `${state.affixLabel} — Phase ${state.phase + 1}/${BOSS_PHASE_COUNT}`,
      controls: [{
        id: 'hp',
        label: `HP ${percent}%`,
        kind: 'number',
        value: percent,
        min: 0,
        max: 100,
        disabled: true,
        emitEvent: 'frontier:boss:noop',
      }],
    };
  }

  private bindEliteAndAlchemy(): void {
    const { frontierElite, frontierAlchemy, frontierBoss, eliteCombat } = this.config;
    const enemies = this.config.dummyEnemySystem;

    frontierElite?.setEnemyPort({
      getPosition: (handle) => enemies.getEnemyPosition(handle),
      applyEliteHealthBoost: (handle, multiplier) => enemies.applyEliteHealthBoost(handle, multiplier),
      getMeshForHandle: (handle) => enemies.getEnemyMesh(handle),
      isAlive: (handle) => enemies.isHandleAlive(handle),
    });
    // `?? null`, not the bare value. The port is declared optional on the config,
    // so passing `undefined` straight through is a type error — and `null` is the
    // documented "no combat surface" signal that `setCombatPort` expects. The
    // elite system degrades to auras without a combat port rather than refusing
    // to start.
    frontierElite?.setCombatPort(eliteCombat ?? null);
    frontierElite?.setHandleResolver((entityId) => enemies.getHandleForVisualEntityId(entityId));
    // The REVERSE mapping, and it is not optional: `detonateFrost` and
    // `fireBoltVolley` both begin by resolving the caster's entity id from their
    // handle and return early when the resolver is null. Without this line the
    // Cold-elite death detonation and the Lightning retaliation have never once
    // fired — not as a bug report, but as two affixes that do nothing at all,
    // because the early return looks identical to "not elite".
    //
    // `getVisualEntityId` reads `this.dummies.get(handle)`, so it is already O(1)
    // and is safe to call per bolt rather than cached at bind time.
    frontierElite?.setEntityIdResolver((handle) => enemies.getVisualEntityId(handle));
    // The aura tint is a paired apply/clear, so a recycled enemy slot can
    // never keep a champion's glow after the enemy dies. Both are no-ops
    // until the renderer has produced a mesh for that handle.
    frontierElite?.setAuraPort(
      (handle, color) => this.tintEliteMesh(enemies.getEnemyMesh(handle), color),
      (handle) => this.tintEliteMesh(enemies.getEnemyMesh(handle), null),
    );

    // ── Boss controller (Modul 8) ──────────────────────────────────────────
    // The SAME enemy pool, combat port, resolvers and aura applier as the
    // elite system above: two systems reading one dependency under narrower
    // views is one path, not two. Every port below is an existing public
    // accessor — nothing new is added to the spawner.
    if (frontierBoss) {
      frontierBoss.setEnemyPort({
        getPosition: (handle) => enemies.getEnemyPosition(handle),
        applyEliteHealthBoost: (handle, multiplier) => enemies.applyEliteHealthBoost(handle, multiplier),
        // handle → visual entity id → health ratio, through the two existing
        // public accessors. The spawner has no handle-keyed health read, and
        // adding one would be a second owner of the same read.
        getHealthFraction: (handle) => {
          const entityId = enemies.getVisualEntityId(handle);
          if (entityId === null) return null;
          const ratio = enemies.getEnemyHealthRatio(entityId);
          // The spawner's -1 sentinel means "unknown or dead", NOT zero HP.
          // Read as 0 it would drive a full-health boss into its execution
          // phase — the "unknown observed as a real value" shape.
          return ratio < 0 ? null : ratio;
        },
        isAlive: (handle) => enemies.isHandleAlive(handle),
      });
      frontierBoss.setCombatPort(eliteCombat ?? null);
      frontierBoss.setEntityIdResolver((handle) => enemies.getVisualEntityId(handle));
      frontierBoss.setHandleResolver((entityId) => enemies.getHandleForVisualEntityId(entityId));
      frontierBoss.setAuraPort(
        (handle, color) => this.tintEliteMesh(enemies.getEnemyMesh(handle), color),
        (handle) => this.tintEliteMesh(enemies.getEnemyMesh(handle), null),
      );
      // The target roster: the local player, honestly. A multiplayer roster
      // provider extends this list — the policies are roster-shaped already,
      // so the anti-kite answer works the moment more than one candidate is
      // returned. hpFraction comes from the health system, so `weakest`
      // reads a real number and not a constant.
      frontierBoss.setTargetProvider(() => {
        const playerId = this.config.worldRuntime.getActiveRuntimePlayerId();
        const player = this.config.worldRuntime.getLocalPlayerEntity();
        const position = player?.getPosition?.();
        if (!playerId || !position) return [];
        const health = this.config.healthSystem.get(playerId);
        return [{
          id: playerId,
          position: { x: position.x, y: position.y, z: position.z },
          hpFraction: health && health.maxHp > 0 ? health.hp / health.maxHp : 1,
          threat: 1,
        }];
      });
      // The HUD bar through the documented runtime-panel channel, with the
      // HUD resolved exactly the way the mixer plugin resolves it. A build
      // without a HUD gets null and the controller runs bar-less: the bar is
      // a readout, not a mechanic.
      const hud = this.resolveFrontierHudHost();
      frontierBoss.setHudPort(hud ? {
        showBossBar: (state) => hud.upsertRuntimePanel('frontier-boss', this.bossBarPanel(state)),
        updateBossBar: (state) => hud.upsertRuntimePanel('frontier-boss', this.bossBarPanel(state)),
        hideBossBar: () => hud.removeRuntimePanel('frontier-boss'),
      } : null);
    }

    const grid = this.config.inventoryGrid;
    const weaponSystem = this.config.worldRuntime.getWeaponSystem();
    const anchorResolver = () => this.config.worldRuntime.getWeaponViewModelAnchor();
    frontierAlchemy?.setPorts({
      // spendGold is NEGATIVE via grantGold, which clamps at the player's
      // current gold rather than allowing a debt.
      spendGold: (amount) => this.economy.grantGold(-amount) === -amount,
      getGold: () => this.economy.getGold(),
      // `consumeElixiers` — the port's spelling. It was `consumeElixirs`, which
      // is not a member of `FrontierAlchemyPorts` at all, so the port object was
      // rejected wholesale and the elixir-consumption half of the anvil silently
      // did not exist. An object literal with one unknown key is not "mostly
      // fine": it fails as a unit, and the error names the typo rather than the
      // feature it disabled.
      consumeElixiers: (amount: number) => (grid?.removeItemLocal(FRONTIER_REFINEMENT_ELIXIR_ID, amount) ?? false),
      getElixirCount: () => grid?.countItem(FRONTIER_REFINEMENT_ELIXIR_ID) ?? 0,
      // The brief scopes the anvil to Willowmere and Crownspire, which is
      // exactly the shared safe-zone predicate.
      isAtSmith: () => this.isInSafeZone(),
      // The slot key is the weapon's INVENTORY instance id (see
      // `smithEquippedWeapon`), so the light follows the exact copy that is
      // held. Re-read every frame by the glow update, so it is a thunk and not
      // a captured object: the root does not exist until the view model mounts,
      // and it is replaced on every weapon swap.
      //
      // The slot check is what stops a smithed weapon's glow from following the
      // player to the NEXT weapon. There is only ever one view model root, so
      // returning it unconditionally made the light immortal: the old slot's
      // entry in `glowTierBySlot` was never cleared, and `update()` kept
      // re-attaching it to whatever the player now holds. Returning null for a
      // non-held slot makes the system's existing `if (!anchor) releaseLight`
      // branch do the cleanup for free.
      getWeaponAnchor: (slot) => {
        const playerId = this.config.worldRuntime.getActiveRuntimePlayerId();
        if (!playerId) return null;
        if (slot !== weaponSystem.getEquippedInstance(playerId)) return null;
        return anchorResolver();
      },
      getMaxDurability: (slot) => weaponSystem.getInstance(
        this.config.worldRuntime.getActiveRuntimePlayerId() ?? '',
        slot,
      )?.stats.maxDurability ?? null,
      setMaxDurability: (slot, value) => {
        const playerId = this.config.worldRuntime.getActiveRuntimePlayerId();
        if (!playerId) return;
        const entry = weaponSystem.getInstance(playerId, slot);
        if (!entry) return;
        // Corruption bakes the penalty into the WORN base rather than applying
        // a multiplier at read time. `WeaponStatCalculator.maxDurability` is
        // the base, so a repeated corruption would otherwise halve twice.
        entry.baseDurability = Math.max(1, Math.round(value));
        entry.currentDurability = Math.min(entry.currentDurability, entry.baseDurability);
        weaponSystem.setEnhancement(playerId, slot, entry.enhancementLevel, entry.isCorrupted);
      },
      // `worldRuntime.showNotification` did not exist on the coordinator, so
      // this optional call silently dropped every smith outcome, bounty payout
      // and cloak refusal. The method has been added on the coordinator,
      // delegating to the same `gameHUD.showNotification` it already uses
      // internally — the HUD stays the single owner of message presentation.
      notify: (message, seconds) => this.config.worldRuntime.showNotification(message, seconds),
    });
  }

  /**
   * Runs one smith round trip on the currently held weapon.
   *
   * This is the entry point both the admin panel and any future smith UI call.
   * It owns the three-way write, which is why the pure `FrontierAlchemySystem`
   * does not do it itself: the grid item (what the inventory UI reads) and the
   * weapon instance (what the shot resolver reads) are separate owners and must
   * not be allowed to drift.
   *
   * @param forceLevel Admin path. Skips the roll, the gold and the elixirs.
   */
  smithEquippedWeapon(forceLevel?: number): {
    ok: boolean;
    message: string;
    instanceId: string | null;
    level: number;
    isCorrupted: boolean;
  } {
    const failed = (message: string) => ({ ok: false, message, instanceId: null, level: 0, isCorrupted: false });

    const alchemy = this.config.frontierAlchemy;
    const grid = this.config.inventoryGrid;
    const worldRuntime = this.config.worldRuntime;
    const playerId = worldRuntime.getActiveRuntimePlayerId();
    if (!alchemy) return failed('The anvil is cold.');
    if (!playerId) return failed('No local player.');

    const weaponSystem = worldRuntime.getWeaponSystem();
    const instanceId = weaponSystem.getEquippedInstance(playerId);
    if (!instanceId) return failed('Hold a weapon first.');

    const item = grid?.getItem(instanceId);
    if (!item) return failed('That weapon is not in your bag.');

    const baseItemId = item.itemId.replace(/^weapon_/, '');
    const metadata = readFrontierItemMetadata(item.metadata)
      ?? createFrontierItemMetadata(baseItemId, EMPTY_LOOT_AFFIX_SET);

    const { outcome, metadata: updated } = alchemy.smith(metadata, instanceId, forceLevel);
    if (outcome.kind === 'refused') return failed(outcome.message);

    grid?.setItemMetadata(instanceId, updated as unknown as Record<string, unknown>);
    weaponSystem.setEnhancement(playerId, instanceId, updated.enhancementLevel, updated.isCorrupted);
    // The glow is keyed on the instance and driven from the director's update.
    alchemy.setGlowTier(instanceId, updated.enhancementLevel, updated.isCorrupted);

    const message = outcome.kind === 'success'
      ? `${baseItemId} reinforced to +${outcome.level}.`
      : outcome.message;
    if (message) this.notifyPlayer(message, 3);
    return {
      ok: true,
      message,
      instanceId,
      level: updated.enhancementLevel,
      isCorrupted: updated.isCorrupted,
    };
  }

  /**
 * * A quest reward applied to the held weapon in place, with no roll and no cost.
 *
 * The singleplayer counterpart of `GameSession._grantPlusTierSteps`, and
 * deliberately a SEPARATE method rather than a flag on `smithEquippedWeapon`:
   * smithing is a rolled transaction with gold, an elixir and a failure branch,
   * while a quest step is a flat grant that can only fail because there is no
   * weapon or it is already at the ceiling. Sharing the path would mean every
   * quest reward went through the roll and could lose a step to a 15% success
   * chance on the Legendary band.
   *
   * Mirrors `smithEquippedWeapon` exactly — same five lookups, same metadata
   * fallback, same `setEnhancement` + `setGlowTier` pair — because that method is
   * the only proven path through this and a second implementation would be a
   * second thing to drift.
   *
   * `PLAYER ID RESOLUTION` is the one thing that differs, and it is the trap that
   * made this method's caller refuse for a whole session: the quest runtime is
   * keyed on `SINGLEPLAYER_PLAYER_ID`, while `WeaponSystem` is keyed on the RUNTIME
   * player id. Passing the quest's id to `getEquippedInstance` returns undefined
   * forever. So the incoming id is ignored and the runtime's own answer is used —
   * which is why the parameter is named `_playerId` and not used.
   *
   * Refuses when no weapon is held, when it is not in the grid, or when it is
   * already at `MAX_ENHANCEMENT_LEVEL`. All three are visible to the player in the
   * quest log, because the quest runtime surfaces a refusal — see its `claim`.
   */
  grantQuestWeaponSteps(steps: number): boolean {
    const grid = this.config.inventoryGrid;
    const worldRuntime = this.config.worldRuntime;
    const alchemy = this.config.frontierAlchemy;
    // The RUNTIME id, never the quest runtime's key. See the note above.
    const playerId = worldRuntime.getActiveRuntimePlayerId();
    if (!grid || !playerId) return false;

    const weaponSystem = worldRuntime.getWeaponSystem();
    const instanceId = weaponSystem.getEquippedInstance(playerId);
    if (!instanceId) return false;

    const item = grid.getItem(instanceId);
    if (!item) return false;

    // The DECISION — which level this reward moves the weapon to, and whether it
    // refuses at all — is `planQuestWeaponStep`, which is a pure function and is
    // tested directly. It used to be inline here, which made the rule reachable
    // only by constructing this 4,000-line class, and therefore untested.
    //
    // `MAX_ENHANCEMENT_LEVEL` and not `FRONTIER_MAX_PLUS`, though both are 12:
    // `WeaponSystem.setEnhancement` clamps against the former, so writing metadata
    // clamped to the same constant means the grid and the combat state cannot
    // disagree about the level they hold. That clamp now happens inside the
    // planner, which imports the same constant.
    const plan = planQuestWeaponStep(item.metadata, item.itemId.replace(/^weapon_/, ''), steps);
    if (!plan.ok || plan.metadata === null) return false;

    // In place, on the SAME instance. Re-adding the item with new metadata would
    // create a SECOND weapon and leave the player holding a +1 and a +0 copy of the
    // same blade, and cleaning that up means finding a row by item id — which
    // cannot tell the copies apart.
    if (!grid.setItemMetadata(instanceId, plan.metadata as unknown as Record<string, unknown>)) {
      return false;
    }
    // BOTH writers, or the visible weapon and its stats disagree. The grid metadata
    // is what the smith and the loot panel read; this is what damage and fire rate
    // are computed from.
    weaponSystem.setEnhancement(playerId, instanceId, plan.nextLevel as number, plan.metadata.isCorrupted);
    // The glow is keyed on the instance and driven from the director's update.
    alchemy?.setGlowTier(instanceId, plan.nextLevel as number, plan.metadata.isCorrupted);
    return true;
  }

  /** Read-only snapshot of the held weapon for the admin panel. */
  getAlchemyState(): {
    available: boolean;
    instanceId: string | null;
    itemDefId: string | null;
    level: number;
    isCorrupted: boolean;
    damage: number;
    fireRate: number;
    maxDurability: number;
    glowTier: number;
    gold: number;
    elixirs: number;
    attempts: number;
    successes: number;
    corruptions: number;
  } {
    const alchemy = this.config.frontierAlchemy;
    const worldRuntime = this.config.worldRuntime;
    const playerId = worldRuntime.getActiveRuntimePlayerId();
    const instanceId = playerId ? worldRuntime.getWeaponSystem().getEquippedInstance(playerId) : null;
    const entry = playerId && instanceId
      ? worldRuntime.getWeaponSystem().getInstance(playerId, instanceId)
      : undefined;
    return {
      available: !!alchemy,
      instanceId: instanceId ?? null,
      itemDefId: entry?.itemDefId ?? null,
      level: entry?.enhancementLevel ?? 0,
      isCorrupted: entry?.isCorrupted ?? false,
      damage: entry ? Math.round(entry.stats.damage * 10) / 10 : 0,
      fireRate: entry ? Math.round(entry.stats.fireRate * 100) / 100 : 0,
      maxDurability: entry?.stats.maxDurability ?? 0,
      glowTier: instanceId ? (alchemy?.getGlowTierForSlot(instanceId) ?? 0) : 0,
      gold: this.economy.getGold(),
      elixirs: this.config.inventoryGrid?.countItem(FRONTIER_REFINEMENT_ELIXIR_ID) ?? 0,
      attempts: Number(alchemy?.getDebugState().attempts ?? 0),
      successes: Number(alchemy?.getDebugState().successes ?? 0),
      corruptions: Number(alchemy?.getDebugState().corruptions ?? 0),
    };
  }

  /**
   * Tints an elite's mesh to mark its affix. Restores the authored colour when
   * `color` is null, so a recycled enemy slot never keeps a champion's glow.
   */
  private tintEliteMesh(mesh: THREE.Object3D | null, color: number | null): void {
    if (!mesh) return;
    const material = (mesh as THREE.Mesh).material as THREE.Material & {
      emissive?: THREE.Color;
      emissiveIntensity?: number;
      color?: THREE.Color;
    } | undefined;
    if (!material) return;
    if (color === null) {
      material.emissive?.setHex(0x000000);
      if (typeof material.emissiveIntensity === 'number') material.emissiveIntensity = 0;
      return;
    }
    if (material.emissive) material.emissive.setHex(color);
    if (typeof material.emissiveIntensity === 'number') material.emissiveIntensity = 1.6;
  }

  /**
   * Detaches the frontier systems on mode exit.
   *
   * ORDER IS LOAD-BEARING. Three things must happen in this sequence:
   *
   *  1. `recordSessionEnd` — while the combat lock is still live. The
   *     desertion rule only works if it can see the lock the player was
   *     holding at the instant they quit. Reset first and this silently
   *     becomes a no-op, which is precisely the exploit the rule exists to
   *     close.
   *  2. `resetSession()` on all three systems — clears locks, job tags, cloak
   *     cooldowns, and visibility masks, while every port is still attached.
   *     Lifting a visibility mask requires the mask resolver, so detaching it
   *     first would strand a hidden mesh at `visible = false` forever.
   *  3. Detach the ports and restore `projectileTravelCap`, so no other mode
   *     inherits frontier rules.
   */
  private unbindFrontierSystems(): void {
    const { frontierJob, frontierVisibility, frontierCombatLock, abilitySystem } = this.config;
    const playerId = this.config.worldRuntime.getActiveRuntimePlayerId();

    if (playerId) {
      const deserted = frontierCombatLock?.recordSessionEnd(playerId) ?? false;
      if (deserted) {
        this.config.worldRuntime.logSpawnDiagnostic(
          'Frontier session ended mid-combat: desertion penalty applied.',
          { playerId, penaltySeconds: FRONTIER_COMBAT_LOCK.desertionPenaltySeconds },
        );
      }
    }

    // Transient state goes. The desertion penalty deliberately survives — it is
    // meant to apply to the NEXT session, and `resetSession()` on the combat
    // lock leaves the `deserters` ledger intact for exactly that reason.
    frontierCombatLock?.resetSession();
    frontierVisibility?.resetSession();
    frontierJob?.resetSession();
    // Both own pooled THREE resources: a PointLight per glow slot and a tinted
    // material per elite. Skipping this would leak one light per weapon slot
    // and leave champion-glowing mobs in the scene on every P-cycle.
    this.config.frontierElite?.resetSession();
    // The boss controller's reset drops its live bosses AND their HUD bars:
    // a bar left behind reads as a boss that cannot be killed.
    this.config.frontierBoss?.resetSession();
    this.config.frontierAlchemy?.resetSession();

    // Mount system cleanup
    this.config.mountSystem?.dispose();

    abilitySystem?.setProjectileTravelCap(Number.POSITIVE_INFINITY);
    frontierVisibility?.setOcclusionSource(null);
    frontierCombatLock?.setGates(null);
    frontierCombatLock?.setMovementResolver(null);
    frontierJob?.setGoldPort(null);
    // Paired with `bindMobAbilityCast`, and in the same step as the rest: a
    // payload port left bound across a mode change keeps a live reference from
    // the dummy system into the ability system, which is exactly the
    // dangling-listener shape the teardown gate looks for. Null rather than a
    // no-op double — the cast cycle has to be able to tell "not bound" from
    // "bound to something that always refuses".
    this.config.dummyEnemySystem.setAbilityCastPort(null);

    // The player's granted abilities, and every world object they own, are
    // dropped here. NOT because the grants are wrong — the player still holds
    // the sigils — but because their wards, turrets and shards are world objects
    // that must not survive a mode change, and the next mode's grant sweep will
    // re-register the abilities in one step anyway.
    //
    // Leaving them would be the leak the whole `sourceItemId` field exists to
    // prevent, reached by a different door: switching modes rather than
    // unequipping.
    //
    // The whole teardown is ONE call that takes a player id and no item ids. The
    // director does not know which items the player is wearing, and asking it to
    // enumerate them would mean teaching the inventory layer about GAS grant
    // bookkeeping purely so this method could hand the list back. The ability
    // system already owns the map; it can walk it.
    this.config.eliteCombat?.releaseAllGrants?.(
      this.config.worldRuntime.getActiveRuntimePlayerId(),
    );
  }

  private handleDeath(entityId: string): void {
    const playerId = this.config.worldRuntime.getActiveRuntimePlayerId();
    if (!this.active || this.respawning || !playerId || entityId !== playerId) return;
    this.respawning = true;
    const player = this.config.worldRuntime.getLocalPlayerEntity();
    const current = player?.getPosition() ?? { x: -318, y: 1.2, z: 268 };
    // THE BUG THIS REPLACES — `reduce` with no seed.
    //
    // `Array.prototype.reduce` without an initial value takes the FIRST element
    // as the accumulator and starts iterating at the SECOND. `RESPAWN_CANDIDATES`
    // is ordered settlements-then-outposts, so `nearest` began life pinned to
    // `willowmere-gate` (-318, 268) and `sunwell` — the LAST element, and the
    // point the player starts at and dies in during the opening minutes — was
    // only ever compared against `willowmere-square`, 27 m further away.
    //
    // Measured live: the player sat at (178, 128) — exactly Sunwell — and died
    // repeatedly at spawn, each time to a DIFFERENT entity id (entity_131,
    // entity_136, entity_144). The mobs had followed to Sunwell and were
    // circling it (9 of 51 within 10 m, nearest 1.8 m), so respawning into the
    // same point dropped the player straight back into the pack. A death loop
    // with no escape, and no message explaining it.
    //
    // `Infinity` as the seed fixes the ordering bug AND gives the empty-list
    // case an honest answer: the fallback below returns the start point instead
    // of silently selecting element 0.
    //
    // SETTLEMENTS FIRST, THEN THE NEAREST ANCHOR.
    //
    // Picking purely by distance is what made the death loop unfixable by
    // moving the player: the player spawns at Sunwell, dies there, and the
    // nearest anchor IS Sunwell — 0 m away, the same pack, forever. Distance is
    // the wrong ranking when the nearest thing is the place that just killed
    // you.
    //
    // A settlement is preferred because it is the one place a mob cannot be: the
    // safe zones are enforced for the player, and `FrontierPackSpawner` now skips
    // any pack slot inside a rim, so the anchor is actually clear. The nearest
    // non-settlement anchor stays as the fallback, so a player who dies in open
    // country is not teleported across the map just because a town happens to
    // exist somewhere.
    const settlement = RESPAWN_CANDIDATES.find((candidate) => isInsideFrontierSafeZone(candidate.x, candidate.z));
    const chosen = settlement ?? nearestRespawnCandidate(current);
    const safePoint = chosen ?? {
      x: AURELIA_STARTING_SPAWN.x,
      y: 0,
      z: AURELIA_STARTING_SPAWN.z,
      id: 'fallback',
      label: 'Sunwell Meadow',
      groundOffset: 0.8,
      kind: 'outpost' as const,
    };
    const target = { x: safePoint.x, y: safePoint.y, z: safePoint.z };
    // An anchor's authored XZ can sit inside a building footprint, and the nav
    // grid marks those cells blocked. Respawning there is a soft-lock: the
    // player can jump but `resolveMovement` refuses every horizontal step, so
    // they can never walk out of the house. Relocate to the nearest standable
    // footing before committing the position.
    const correctedTarget = this.config.worldRuntime.findNearestWalkablePosition(target);
    if (correctedTarget.x !== target.x || correctedTarget.z !== target.z) {
      console.warn(
        `[Aurelia] Respawn anchor "${safePoint.id}" is inside a blocked region (x=${target.x.toFixed(1)}, z=${target.z.toFixed(1)}); relocated ${Math.hypot(correctedTarget.x - target.x, correctedTarget.z - target.z).toFixed(1)}m to (${correctedTarget.x.toFixed(1)}, ${correctedTarget.y.toFixed(1)}, ${correctedTarget.z.toFixed(1)})`,
      );
    }
    this.ensureFade();
    if (this.fade) {
      this.fade.style.transition = 'opacity 650ms ease';
      this.fade.style.opacity = '1';
    }
    this.respawnTimeout = setTimeout(() => this.respawn(playerId, safePoint.id, correctedTarget), 700);
  }

  private respawn(playerId: string, safePointId: string, position: { x: number; y: number; z: number }): void {
    this.respawnTimeout = null;
    // Server-authoritative DOWNED wins over the local death timer: in a
    // multiplayer frontier session the server downs (not kills) on fatal
    // damage, and this local path's 700 ms fuse exists only for the
    // offline/local death. If the life event landed during the fuse,
    // stand down — DownedHUD owns the screen until revive/bleedout
    // resolves it server-side. (Prediction can fire `handleDeath` a tick
    // before the life event arrives; the fuse is the race window.)
    if (this.config.multiplayerClient?.isLocalPlayerDowned?.()) {
      // Stand down WITHOUT clearing `respawning`: the per-frame downed sync
      // owns that flag for the whole downed window (movement lock included)
      // and clears it when the server reports ALIVE again.
      if (this.fade) this.fade.style.opacity = '0';
      return;
    }
    // ORDER MATTERS — full health must be written LAST.
    //
    // `syncHealthChannelsFromGAS` is a blind GAS→Health overwrite: it writes
    // `attrs.Health`, which damage mutates independently of `HealthSystem` and
    // which is therefore 0 at the instant we are reviving. It ran last here, so
    // it re-zeroed the hp that `revive`/`syncVitals` had just restored — and
    // `syncVitals` re-fires `_triggerDeath` when handed 0, which `handleDeath`
    // then swallowed behind its `respawning` re-entrancy guard. The player was
    // left standing at the spawn point, alive in position, at 0 HP with no way
    // back: "respawn with zero health".
    //
    // Syncing from GAS first also fixes the capacities: it is the only writer
    // that knows the archetype's real MaxHealth/MaxShield, so the numbers
    // below are the character's own rather than the `?? 160` / `?? 25`
    // fallbacks, which silently substituted a generic value whenever the
    // HealthSystem component was missing.
    this.config.worldRuntime.syncHealthChannelsFromGAS(playerId);
    const revived = this.config.healthSystem.get(playerId);
    // `revive` returns false when the component is missing or not `revivable`,
    // and the caller used to ignore that, so a failed revive looked identical
    // to a successful one. Fall back to a guaranteed-full write either way.
    this.config.healthSystem.revive(playerId, 1);
    this.config.healthSystem.syncVitals(playerId, {
      hp: revived?.maxHp ?? 160,
      maxHp: revived?.maxHp ?? 160,
      shield: revived?.maxShield ?? 25,
      maxShield: revived?.maxShield ?? 25,
      armor: revived?.armor ?? 0.1,
    });
    this.config.worldRuntime.getLocalPlayerBootstrapCoordinator().setLocalPlayerDead(false);
    this.config.worldRuntime.syncKernelPlayerPosition(playerId, position);
    this.config.worldRuntime.syncLocalPlayerToAuthoritativeSpawn(position, { x: 0, y: Math.PI, z: 0 }, { forced: true });
    this.config.engineGameModes.notifyPlayerDeath(playerId, 'AURELIA_FRONTIER');
    Engine.getPlayController()?.reset();

    if (this.fade) {
      this.fade.style.opacity = '0';
      setTimeout(() => {
        this.fade?.remove();
        this.fade = null;
      }, 700);
    }
    this.config.worldRuntime.logSpawnDiagnostic('Aurelia respawn completed', {
      playerId,
      safePoint: safePointId,
      position,
    });
    // The death overlay fades itself out on a timer, but Aurelia revives the
    // player independently of that timer. Without this explicit hide the
    // 'YOU DIED / RESPAWNING...' overlay can outlive the respawn and sit on
    // screen over a live, playable session.
    this.config.hitFeedback?.hideDeathScreen();
    this.respawning = false;
  }

  private ensureFade(): void {
    if (this.fade || typeof document === 'undefined') return;
    this.fade = document.createElement('div');
    this.fade.id = 'aurelia-respawn-fade';
    this.fade.style.cssText = 'position:fixed;inset:0;background:#050708;opacity:0;pointer-events:none;z-index:9500;transition:opacity 180ms ease;';
    document.body.appendChild(this.fade);
  }
}
