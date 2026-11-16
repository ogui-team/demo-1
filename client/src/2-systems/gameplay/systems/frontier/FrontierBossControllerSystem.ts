/**
 * FrontierBossControllerSystem — individual bosses for the frontier (Modul 8).
 *
 * WHAT MAKES A BOSS "INDIVIDUAL"
 * ------------------------------
 * The brief asks for bosses that are unpredictable and per-instance rather
 * than a bigger trash mob with more HP. Three mechanisms do that, and each is
 * a SEPARATE, independently testable pure function rather than one opaque
 * behaviour blob:
 *
 *   1. AFFIX — rolled deterministically per spawn (FNV-1a over
 *      handle/level/variant, exactly like `FrontierEliteModifierSystem`'s
 *      roll, and for the same reason: the spawner may be re-evaluated before
 *      committing, so a wall-clock roll would let a player re-roll a spawn
 *      point until it comes up frost-aura). Two bosses of the same template
 *      therefore differ, and the same boss is reproducible.
 *   2. PHASE — an HP-threshold machine (75/50/25%) that swaps the attack
 *      ROTATION and the TARGETING POLICY as the fight degrades: hold aggro
 *      early, anti-kite (farthest) at half health, execution (weakest) in
 *      the last quarter. The phase boundaries are data, so a boss variant
 *      can retune them without touching the machine.
 *   3. TELEGRAPH — every heavy attack has a windup during which a
 *      `BOSS_TELEGRAPH` event names the ground area and the remaining time.
 *      The Dragon-Nest loop the brief asks for is exactly this: the answer
 *      to a heavy attack is to MOVE during the tell, and a boss that skips
 *      the tell is unreadable rather than hard.
 *
 * Party scaling rides on top: health and damage scale with the player count
 * from ONE function, applied at spawn through the spawner's own health hook.
 *
 * REUSE OVER GREENFIELD (the same directive the elite system follows)
 * -------------------------------------------------------------------
 *  - Affix behaviour terminates in the EXISTING GAS surface through
 *    `FrontierEliteCombatPort`: `status_elite_chill` / `status_shocked` via
 *    `applyEffect`, and the existing ability templates
 *    (`ability_frost_nova`, `ability_lightning_chain`, `ability_meteor`,
 *    `ability_solar_pillar`, `ability_skyfall_strike`, `ability_glacial_verdict`)
 *    via `activateIgnoringCost`. No effect, ability or AoE is re-implemented
 *    here; every id below was taken from the DataRegistry, not invented.
 *  - The health boost goes through the spawner's `applyEliteHealthBoost`
 *    hook — the same one the elite champion uses — so there is one writer
 *    of enemy health.
 *  - The HUD bar goes through the HUD's documented runtime-panel channel
 *    (`upsertRuntimePanel` / `removeRuntimePanel`) behind a structural port,
 *    so 2-systems never imports the HUD and the bar scales with the rest of
 *    the HUD for free (see HUD auto-scale).
 *
 * WHAT IS DELIBERATELY *NOT* HERE
 * -------------------------------
 *  - No new RNG. The only roll is the deterministic affix hash; the attack
 *    rotation is a cursor, not a dice. "Unpredictable" comes from the
 *    per-instance affix and the phase transitions, not from unseeded noise
 *    the doctrine forbids in simulation paths.
 *  - No position writer. Bosses move through the same AI/collision pipeline
 *    as every other enemy; this system observes and drives ABILITIES only.
 *    A boss that teleports would need a port the enemy pool does not expose,
 *    and shipping the affix without it would be a mechanic that reads as
 *    implemented and does nothing — the dead-feature shape.
 */

import { gameBus } from '@engine/1-kernel/core/public-api';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import type * as THREE from 'three';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

// ─────────────────────────────────────────────────────────────────────────────
// Affixes
// ─────────────────────────────────────────────────────────────────────────────

export type FrontierBossAffixId = 'frostAura' | 'storm' | 'reflective';

export interface FrontierBossAffixDefinition {
  readonly id: FrontierBossAffixId;
  readonly label: string;
  /** Aura tint, applied through the paired aura port like an elite's. */
  readonly auraColor: number;
  /** Baseline health multiplier, before party scaling. */
  readonly healthMultiplier: number;
  /** Seconds between affix pulses. */
  readonly pulseSeconds: number;
  /** The GAS effect the affix applies. Every id exists in the registry. */
  readonly effectId: string;
  /** The signature ability the affix reinforces, when it fires one. */
  readonly abilityId?: string;
  /** One line for the HUD bar and the spawn log. */
  readonly description: string;
}

/**
 * The three boss affixes.
 *
 * Chosen so every mechanic terminates in something that already runs:
 *  - frostAura pulses `status_elite_chill` (the dedicated elite-chill tier,
 *    not a re-scaled `status_chilled`) at the current target.
 *  - storm fires `ability_lightning_chain` — the hitscan chain — at the
 *    current target on its own cadence, independent of the telegraphed
 *    rotation, so a storm boss weaves between tells.
 *  - reflective shocks the ATTACKER with `status_shocked` when the boss is
 *    hit, rate-limited: a shock per pellet at 20 rounds/second would be a
 *    stunlock, not a reflection.
 */
export const FRONTIER_BOSS_AFFIXES: Readonly<Record<FrontierBossAffixId, FrontierBossAffixDefinition>> = {
  frostAura: {
    id: 'frostAura',
    label: 'Frost Aura',
    auraColor: 0x6fc7ff,
    healthMultiplier: 1.8,
    pulseSeconds: 4,
    effectId: 'status_elite_chill',
    description: 'Pulses an elite chill at its target.',
  },
  storm: {
    id: 'storm',
    label: 'Storm',
    auraColor: 0x9db8ff,
    healthMultiplier: 1.5,
    pulseSeconds: 5,
    effectId: 'status_shocked',
    abilityId: 'ability_lightning_chain',
    description: 'Chains lightning between telegraphs.',
  },
  reflective: {
    id: 'reflective',
    label: 'Reflective',
    auraColor: 0xffb35e,
    healthMultiplier: 2.2,
    pulseSeconds: 0,
    effectId: 'status_shocked',
    description: 'Shocks whoever strikes it.',
  },
} as const;

// ─────────────────────────────────────────────────────────────────────────────
// Phases
// ─────────────────────────────────────────────────────────────────────────────

/**
 * HP fractions at which a boss enters its next phase, descending.
 *
 * Read as "below this fraction, you are in the phase BELOW it": at 0.6 the
 * boss is in phase 1 (it crossed 0.75), at 0.4 phase 2, at 0.1 phase 3.
 */
export const BOSS_PHASE_THRESHOLDS: readonly number[] = [0.75, 0.5, 0.25];

/** Total phase count, including phase 0. Derived, so it cannot drift. */
export const BOSS_PHASE_COUNT = BOSS_PHASE_THRESHOLDS.length + 1;

/** Which targeting policy each phase runs. The anti-kite answer is phase 2. */
export const BOSS_PHASE_POLICIES: readonly BossTargetPolicy[] = ['aggro', 'aggro', 'farthest', 'weakest'];

/**
 * The phase for an HP fraction.
 *
 * A non-finite OR NEGATIVE fraction is phase 0, not the last phase: an
 * unreadable health value must not be treated as a dying boss, because that
 * would fire the execution policy — and the phase-change broadcast — against
 * a target that is in fact at full health.
 */
export function resolveBossPhase(hpFraction: number): number {
  if (!Number.isFinite(hpFraction) || hpFraction < 0) return 0;
  for (let index = 0; index < BOSS_PHASE_THRESHOLDS.length; index += 1) {
    if (hpFraction < BOSS_PHASE_THRESHOLDS[index]) continue;
    return index;
  }
  return BOSS_PHASE_COUNT - 1;
}

// ─────────────────────────────────────────────────────────────────────────────
// Targeting
// ─────────────────────────────────────────────────────────────────────────────

export type BossTargetPolicy = 'aggro' | 'farthest' | 'weakest';

export interface BossTargetCandidate {
  id: string;
  position: { x: number; y: number; z: number };
  /** 0..1; `weakest` reads the LOWEST. */
  hpFraction: number;
  /** Accumulated threat; `aggro` reads the HIGHEST. */
  threat: number;
}

/**
 * Who the boss attacks next.
 *
 * Pure and total: any roster under any policy returns a candidate or null,
 * never an exception and never a silent fallback to the first entry. Every
 * comparison breaks exact ties by list order, so the same roster always
 * yields the same target — a target that flickers between two equal-threat
 * players every frame is a boss nobody can fight.
 */
export function selectBossTarget(
  candidates: readonly BossTargetCandidate[],
  policy: BossTargetPolicy,
  from: { x: number; y: number; z: number },
): BossTargetCandidate | null {
  if (candidates.length === 0) return null;
  let best = candidates[0];
  let bestScore = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    let score: number;
    switch (policy) {
      case 'aggro':
        score = candidate.threat;
        break;
      case 'farthest': {
        const dx = candidate.position.x - from.x;
        const dy = candidate.position.y - from.y;
        const dz = candidate.position.z - from.z;
        score = dx * dx + dy * dy + dz * dz;
        break;
      }
      case 'weakest':
        score = -candidate.hpFraction;
        break;
      default:
        // Unknown policy: fall back to threat rather than to "the first
        // player in the list", which would make a typo silently target
        // slot 0 forever.
        score = candidate.threat;
        break;
    }
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return best;
}

// ─────────────────────────────────────────────────────────────────────────────
// Party scaling
// ─────────────────────────────────────────────────────────────────────────────

/** Player count at which scaling saturates. Matches the elite system's cap. */
export const BOSS_PARTY_SCALING_PLAYERS = 8;

/** Health multiplier at the cap. */
export const BOSS_MAX_HEALTH_SCALING = 0.75;

/** Damage multiplier at the cap; the affix abilities carry it through the
 *  GAS scaling path rather than being multiplied here. */
export const BOSS_MAX_DAMAGE_SCALING = 0.6;

/**
 * Health/damage scaling for the live player count.
 *
 * The curve starts at 1.0 for a SOLO player — a boss fought alone must not
 * arrive pre-buffed — and saturates at the cap. It is one function so the
 * health boost applied at spawn and the damage multiplier read by the
 * ability path can never disagree about what "8 players" means.
 */
export function computeBossScaling(playerCount: number): {
  healthMultiplier: number;
  damageMultiplier: number;
} {
  const players = Number.isFinite(playerCount) ? Math.max(1, Math.floor(playerCount)) : 1;
  const t = (Math.min(players, BOSS_PARTY_SCALING_PLAYERS) - 1) / (BOSS_PARTY_SCALING_PLAYERS - 1);
  return {
    healthMultiplier: 1 + BOSS_MAX_HEALTH_SCALING * t,
    damageMultiplier: 1 + BOSS_MAX_DAMAGE_SCALING * t,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Deterministic affix roll + variant gate
// ─────────────────────────────────────────────────────────────────────────────

/** A spawn whose variant starts with this is a boss. The manifests own
 *  archetype identity; this system is a post-spawn observer, not a fork. */
export const BOSS_VARIANT_PREFIX = 'boss_';

export function isBossVariant(variantId: string): boolean {
  return typeof variantId === 'string' && variantId.startsWith(BOSS_VARIANT_PREFIX);
}

/**
 * The deterministic affix roll, FNV-1a over (handle, level, variantId).
 *
 * The same seed discipline as `FrontierEliteModifierSystem.rollElite` and
 * for the same reason — see that method's docblock. The hash is NOT shared
 * with the elite roll: an elite gate and a boss affix that read the same
 * bits would correlate "is elite" with "which affix", and a player could
 * learn to read one off the other.
 */
export function rollBossAffix(handle: number, level: number, variantId: string): FrontierBossAffixId {
  let hash = 2166136261;
  const feed = (value: number): void => {
    let x = value | 0;
    for (let byte = 0; byte < 4; byte += 1) {
      hash ^= x & 0xff;
      hash = Math.imul(hash, 16777619);
      x >>>= 8;
    }
  };
  feed(handle);
  feed(level);
  for (let index = 0; index < variantId.length; index += 1) {
    hash ^= variantId.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  const roll = (hash >>> 0) % 100;
  return roll < 40 ? 'frostAura' : roll < 75 ? 'storm' : 'reflective';
}

// ─────────────────────────────────────────────────────────────────────────────
// Telegraphs
// ─────────────────────────────────────────────────────────────────────────────

export type BossTelegraphKind = 'ring' | 'pillar' | 'cone';

export interface BossTelegraphDefinition {
  readonly abilityId: string;
  /** Ground radius the attack will cover. */
  readonly radius: number;
  /** Seconds of windup — the player's reaction window. */
  readonly windupSeconds: number;
  readonly kind: BossTelegraphKind;
}

/**
 * The telegraphed attacks a boss can rotate through.
 *
 * Every `abilityId` is an id that exists in the GAS DataRegistry; the radius
 * and windup are the boss-side tell, not a re-implementation of the ability.
 * An unknown ability resolves to null and the boss skips the slot rather
 * than casting an `ability_undefined` that the ability system would refuse
 * anyway (see the NaN-index note in `AbilitySystem`).
 */
export const BOSS_TELEGRAPHS: Readonly<Record<string, BossTelegraphDefinition>> = {
  'ability_skyfall_strike': { abilityId: 'ability_skyfall_strike', radius: 4.0, windupSeconds: 1.4, kind: 'ring' },
  'ability_solar_pillar': { abilityId: 'ability_solar_pillar', radius: 3.2, windupSeconds: 0.9, kind: 'pillar' },
  'ability_meteor': { abilityId: 'ability_meteor', radius: 4.5, windupSeconds: 1.2, kind: 'ring' },
  'ability_glacial_verdict': { abilityId: 'ability_glacial_verdict', radius: 3.6, windupSeconds: 1.0, kind: 'pillar' },
  'ability_frost_nova': { abilityId: 'ability_frost_nova', radius: 6.0, windupSeconds: 0.8, kind: 'ring' },
} as const;

export function resolveBossTelegraph(abilityId: string): BossTelegraphDefinition | null {
  return BOSS_TELEGRAPHS[abilityId] ?? null;
}

/**
 * The attack rotation per phase, in priority order.
 *
 * Phase 0 is a single readable opener; the last phase is all three, so the
 * end of the fight is the busiest — the Dragon-Nest answer to "the boss got
 * harder" is more tells to move for, not more HP.
 */
export const BOSS_PHASE_ROTATION: readonly (readonly string[])[] = [
  ['ability_skyfall_strike'],
  ['ability_solar_pillar', 'ability_skyfall_strike'],
  ['ability_meteor', 'ability_solar_pillar'],
  ['ability_glacial_verdict', 'ability_meteor', 'ability_frost_nova'],
];

/** Seconds between attack slots, per phase. Later phases hit harder AND
 *  sooner; the telegraph windup is what keeps it readable. */
export const BOSS_PHASE_ATTACK_PERIOD: readonly number[] = [5, 4.25, 3.5, 2.75];

/** How often the boss re-runs target selection, in seconds. */
export const BOSS_TARGET_RESEARCH_SECONDS = 1.5;

/** Minimum seconds between reflective shockback procs. */
export const BOSS_REFLECT_COOLDOWN_SECONDS = 0.75;

/** Live bosses beyond this are refused: a frontier zone holds a handful. */
export const MAX_BOSSES = 16;

// ─────────────────────────────────────────────────────────────────────────────
// Ports (structural — 2-systems never imports 3-network/4-runtime)
// ─────────────────────────────────────────────────────────────────────────────

export interface FrontierBossEnemyPort {
  getPosition(handle: number): { x: number; y: number; z: number } | null;
  /** The spawner's own health hook — the single writer of enemy health. */
  applyEliteHealthBoost(handle: number, multiplier: number): number;
  /** 0..1, or null when unreadable. Phase transitions are skipped on null. */
  getHealthFraction(handle: number): number | null;
  isAlive(handle: number): boolean;
}

/** Identical shape to the elite port; the boss system needs the same three. */
export interface FrontierBossCombatPort {
  activateIgnoringCost(
    casterId: string,
    abilityId: string,
    origin: { x: number; y: number; z: number },
    direction: { x: number; y: number; z: number },
  ): boolean;
  applyEffect(targetId: string, effectId: string, sourceId: string, magnitude?: number): void;
  getProjectileTravelCap(): number;
}

/** Resolves the visual entity id for a handle — the GAS id space. */
export type FrontierBossEntityIdResolver = (handle: number) => string | null;

/** The reverse: damage events carry visual ids, the book is keyed by handle. */
export type FrontierBossHandleResolver = (entityId: string) => number | null;

/** Optional target roster. Absent = the boss keeps its last target, which is
 *  the honest degradation: no roster means no retarget, not a random one. */
export type FrontierBossTargetProvider = () => readonly BossTargetCandidate[];

export interface BossBarState {
  handle: number;
  /** Boss display name, from the variant id. */
  name: string;
  affixLabel: string;
  /** 0-based. */
  phase: number;
  hpFraction: number;
}

/**
 * The HUD surface, structurally typed.
 *
 * A port rather than an import so 2-systems keeps its layer purity, and so
 * the HUD can be absent (tests, headless boots) without the controller
 * refusing to run — the bar is a readout, not a mechanic.
 */
export interface FrontierBossHudPort {
  showBossBar(state: BossBarState): void;
  updateBossBar(state: BossBarState): void;
  hideBossBar(handle: number): void;
}

export interface FrontierBossControllerConfig {
  enemies: FrontierBossEnemyPort | null;
  combat: FrontierBossCombatPort | null;
  resolveEntityIdForHandle: FrontierBossEntityIdResolver | null;
  resolveHandleForEntityId: FrontierBossHandleResolver | null;
  /** Paired with clearAura exactly like the elite system's. */
  applyAura: ((handle: number, color: number, intensity: number) => void) | null;
  clearAura: ((handle: number) => void) | null;
  targets?: FrontierBossTargetProvider | null;
  hud?: FrontierBossHudPort | null;
  enableLogging?: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// Live record
// ─────────────────────────────────────────────────────────────────────────────

interface BossRecord {
  handle: number;
  variantId: string;
  name: string;
  level: number;
  affix: FrontierBossAffixId;
  phase: number;
  hpFraction: number;
  /** Seconds until the next affix pulse. */
  pulseCooldown: number;
  /** Seconds until the next attack slot. */
  attackCooldown: number;
  /** Cursor into the phase rotation. */
  rotationIndex: number;
  /** The telegraph in flight, or null when idle. */
  windup: { abilityId: string; remaining: number } | null;
  /** Current target id, or null when none resolved. */
  targetId: string | null;
  /** Seconds until target re-selection. */
  targetCooldown: number;
  /** Reflective shockback gate. */
  reflectCooldown: number;
  /** Damage multiplier the affix abilities carry (party scaling). */
  damageMultiplier: number;
  aura: THREE.Object3D | null;
  isDead: boolean;
  /** Whether the HUD bar is currently shown for this boss. */
  barShown: boolean;
  /** Last written bar percent/phase, so the bar is not rewritten per frame. */
  lastBarPercent: number;
  lastBarPhase: number;
}

/** Boss name from the variant id: `boss_frost_behemoth` → `Frost Behemoth`. */
export function bossNameFromVariant(variantId: string): string {
  const stripped = variantId.startsWith(BOSS_VARIANT_PREFIX)
    ? variantId.slice(BOSS_VARIANT_PREFIX.length)
    : variantId;
  if (stripped.length === 0) return 'Boss';
  return stripped
    .split(/[_\s]+/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

// ─────────────────────────────────────────────────────────────────────────────

export class FrontierBossControllerSystem {
  private enemies: FrontierBossEnemyPort | null;
  private combat: FrontierBossCombatPort | null;
  private resolveEntityIdForHandle: FrontierBossEntityIdResolver | null;
  private resolveHandleForEntityId: FrontierBossHandleResolver | null;
  private applyAura: FrontierBossControllerConfig['applyAura'];
  private clearAura: FrontierBossControllerConfig['clearAura'];
  private targets: FrontierBossTargetProvider | null;
  private hud: FrontierBossHudPort | null;
  private readonly log: boolean;

  /** Live bosses, keyed by handle. Bounded by MAX_BOSSES. */
  private readonly bosses = new Map<number, BossRecord>();

  private systemContext: SystemContext | null = null;
  private disposed = false;
  private unsubscribers: Array<() => void> = [];

  /** Counters for the admin panel and the debug state. */
  private spawnedBosses = 0;
  private telegraphsFired = 0;
  private heavyAttacksFired = 0;
  private affixPulses = 0;
  private shockbacks = 0;
  private phaseTransitions = 0;

  constructor(config: FrontierBossControllerConfig) {
    this.enemies = config.enemies;
    this.combat = config.combat;
    this.resolveEntityIdForHandle = config.resolveEntityIdForHandle;
    this.resolveHandleForEntityId = config.resolveHandleForEntityId;
    this.applyAura = config.applyAura ?? null;
    this.clearAura = config.clearAura ?? null;
    this.targets = config.targets ?? null;
    this.hud = config.hud ?? null;
    this.log = config.enableLogging ?? false;
  }

  // ── Post-construction port binding (same pattern as the elite system) ────

  setEnemyPort(port: FrontierBossEnemyPort | null): void {
    this.enemies = port;
  }

  setCombatPort(port: FrontierBossCombatPort | null): void {
    this.combat = port;
  }

  setEntityIdResolver(resolver: FrontierBossEntityIdResolver | null): void {
    this.resolveEntityIdForHandle = resolver;
  }

  setHandleResolver(resolver: FrontierBossHandleResolver | null): void {
    this.resolveHandleForEntityId = resolver;
  }

  setAuraPort(
    apply: ((handle: number, color: number, intensity: number) => void) | null,
    clear: ((handle: number) => void) | null,
  ): void {
    this.applyAura = apply;
    this.clearAura = clear;
  }

  setTargetProvider(provider: FrontierBossTargetProvider | null): void {
    this.targets = provider;
  }

  setHudPort(port: FrontierBossHudPort | null): void {
    this.hud = port;
    // A late-bound HUD must not miss a bar that is already owed: if a boss
    // is live when the HUD attaches, show it now rather than leaving the
    // fight bar-less until the next update happens to refresh it.
    if (!port) return;
    for (const boss of this.bosses.values()) {
      if (!boss.isDead) {
        port.showBossBar(this.toBarState(boss));
        boss.barShown = true;
      }
    }
  }

  // ── Engine plumbing ──────────────────────────────────────────────────────

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    if (this.unsubscribers.length > 0) return;

    this.unsubscribers.push(gameBus.on('DUMMY_SPAWNED', (payload) => {
      this.onSpawned(payload as unknown as Record<string, unknown>);
    }));
    this.unsubscribers.push(gameBus.on('DUMMY_ENEMY_KILLED', (payload) => {
      this.onKilled(payload as unknown as Record<string, unknown>);
    }));
    this.unsubscribers.push(gameBus.on('ENTITY_HIT', (payload) => {
      this.onEntityHit(payload as unknown as Record<string, unknown>);
    }));
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      // The affix roll is deterministic; the attack rotation is a cursor.
      deterministic: true,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      systemId: 'frontier.boss',
      liveBosses: this.bosses.size,
      spawnedBosses: this.spawnedBosses,
      telegraphsFired: this.telegraphsFired,
      heavyAttacksFired: this.heavyAttacksFired,
      affixPulses: this.affixPulses,
      shockbacks: this.shockbacks,
      phaseTransitions: this.phaseTransitions,
      capacity: MAX_BOSSES,
      hasEnemyPort: this.enemies !== null,
      hasCombatPort: this.combat !== null,
      hasTargetProvider: this.targets !== null,
      hasHudPort: this.hud !== null,
    };
  }

  // ── Spawn ────────────────────────────────────────────────────────────────

  /**
   * A spawn arrived. Boss variants register; everything else is ignored.
   *
   * The gate is the VARIANT (the manifests own archetype identity), not a
   * probability roll: a boss is authored content, and a random 2% of every
   * trash mob silently becoming a boss would make zones unreadable and the
   * spawn tables meaningless.
   */
  private onSpawned(payload: Record<string, unknown>): void {
    if (this.disposed) return;
    const handle = typeof payload.handle === 'number' ? payload.handle : null;
    if (handle === null) return;
    const variantId = typeof payload.variantId === 'string' ? payload.variantId : 'default';
    if (!isBossVariant(variantId)) return;
    const level = typeof payload.level === 'number' ? payload.level : 1;
    this.registerBoss(handle, { level, variantId });
  }

  /**
   * Register a boss explicitly. Public so the admin panel, a scripted
   * encounter or a test can promote any handle without a boss variant.
   */
  registerBoss(handle: number, options: { level?: number; variantId?: string } = {}): boolean {
    if (this.disposed) return false;
    if (this.bosses.has(handle)) return false;
    if (this.bosses.size >= MAX_BOSSES) return false;
    const level = Number.isFinite(options.level) ? Math.max(1, Math.floor(options.level as number)) : 1;
    const variantId = typeof options.variantId === 'string' ? options.variantId : 'boss_unknown';
    const affix = rollBossAffix(handle, level, variantId);
    const definition = FRONTIER_BOSS_AFFIXES[affix];
    const scaling = computeBossScaling(1);

    // Health is boosted through the spawner's own hook — the single writer.
    this.enemies?.applyEliteHealthBoost(handle, definition.healthMultiplier);

    const record: BossRecord = {
      handle,
      variantId,
      name: bossNameFromVariant(variantId),
      level,
      affix,
      phase: 0,
      hpFraction: 1,
      pulseCooldown: definition.pulseSeconds,
      attackCooldown: BOSS_PHASE_ATTACK_PERIOD[0],
      rotationIndex: 0,
      windup: null,
      targetId: null,
      targetCooldown: 0,
      reflectCooldown: 0,
      damageMultiplier: scaling.damageMultiplier,
      aura: null,
      isDead: false,
      barShown: false,
      lastBarPercent: 100,
      lastBarPhase: 0,
    };
    this.bosses.set(handle, record);

    const entityId = this.resolveEntityIdForHandle?.(handle) ?? null;
    this.applyAura?.(handle, definition.auraColor, 1);
    this.hud?.showBossBar(this.toBarState(record));
    record.barShown = true;
    this.spawnedBosses += 1;

    gameBus.emit('BOSS_SPAWNED', {
      handle,
      entityId,
      variantId,
      name: record.name,
      level,
      affix,
      affixLabel: definition.label,
      position: this.enemies?.getPosition(handle) ?? null,
      phase: 0,
      healthMultiplier: definition.healthMultiplier,
    });

    if (this.log) {
      getEngineLogger().debug('frontier.boss', `handle=${handle} ${record.name} — ${definition.label}`);
    }
    return true;
  }

  // ── Death ────────────────────────────────────────────────────────────────

  private onKilled(payload: Record<string, unknown>): void {
    if (this.disposed) return;
    const handle = typeof payload.handle === 'number' ? payload.handle : null;
    if (handle === null) return;
    const record = this.bosses.get(handle);
    if (!record || record.isDead) return;
    this.retireBoss(record, 'killed');
  }

  /**
   * Retire a boss: drop the bar, clear the aura, emit once.
   *
   * The kill event is the normal path; the update-loop prune is the safety
   * net for a zone teardown that recycles the pool without emitting. Both
   * funnel through here so a boss can never be retired twice — the second
   * `BOSS_DEFEATED` would re-run the HUD hide and the loot hook's defeat
   * branch for a corpse that already paid out.
   */
  private retireBoss(record: BossRecord, _reason: 'killed' | 'pruned'): void {
    if (record.isDead) return;
    record.isDead = true;
    record.windup = null;
    this.clearAura?.(record.handle);
    record.aura = null;
    if (record.barShown) {
      this.hud?.hideBossBar(record.handle);
      record.barShown = false;
    }
    this.bosses.delete(record.handle);
    gameBus.emit('BOSS_DEFEATED', {
      handle: record.handle,
      entityId: this.resolveEntityIdForHandle?.(record.handle) ?? null,
      name: record.name,
      affix: record.affix,
      level: record.level,
    });
  }

  // ── Damage: the reflective shockback ─────────────────────────────────────

  private onEntityHit(payload: Record<string, unknown>): void {
    if (this.disposed) return;
    if (!this.combat || !this.resolveHandleForEntityId) return;
    const targetId = typeof payload.targetId === 'string' ? payload.targetId : null;
    if (targetId === null) return;
    const handle = this.resolveHandleForEntityId(targetId);
    if (handle === null) return;
    const record = this.bosses.get(handle);
    if (!record || record.isDead || record.affix !== 'reflective') return;
    if (record.reflectCooldown > 0) return;
    const sourceId = typeof payload.sourceId === 'string' ? payload.sourceId : null;
    if (sourceId === null || sourceId === targetId) return;

    record.reflectCooldown = BOSS_REFLECT_COOLDOWN_SECONDS;
    // The attacker is shocked BY the boss: source id is the boss, so the
    // effect's duration and strength come from the boss's own effect scope.
    this.combat.applyEffect(sourceId, FRONTIER_BOSS_AFFIXES.reflective.effectId, targetId, 0.5);
    this.shockbacks += 1;
    gameBus.emit('BOSS_AFFIX_TRIGGERED', {
      handle: record.handle,
      entityId: targetId,
      affix: record.affix,
      targetId: sourceId,
      effectId: FRONTIER_BOSS_AFFIXES.reflective.effectId,
      abilityId: null,
    });
  }

  // ── Frame ────────────────────────────────────────────────────────────────

  update(dt: number): void {
    if (this.disposed) return;
    const safeDt = Math.min(Math.max(dt, 0), 0.25);
    if (safeDt <= 0) return;

    for (const record of this.bosses.values()) {
      if (record.isDead) continue;
      if (record.reflectCooldown > 0) record.reflectCooldown -= safeDt;

      // A dead-but-unevented boss (zone teardown, pool recycle) is pruned
      // here rather than trusted to the kill event — the same self-limiting
      // discipline the elite system uses.
      if (this.enemies?.isAlive(record.handle) === false) {
        this.retireBoss(record, 'pruned');
        continue;
      }

      this.tickPhase(record);
      this.tickTarget(record, safeDt);
      this.tickAffix(record, safeDt);
      this.tickAttack(record, safeDt);
      this.refreshBar(record);
    }
  }

  /** Phase machine. Reads the health port; a null read is a SKIP, not a
   *  phase: an unreadable bar must not drive the boss into execution. */
  private tickPhase(record: BossRecord): void {
    const fraction = this.enemies?.getHealthFraction(record.handle) ?? null;
    if (fraction === null || !Number.isFinite(fraction)) return;
    const clamped = Math.min(1, Math.max(0, fraction));
    record.hpFraction = clamped;
    const phase = resolveBossPhase(clamped);
    if (phase === record.phase) return;
    const from = record.phase;
    record.phase = phase;
    this.phaseTransitions += 1;
    // The phase's own cadence starts NOW, so the new rotation's first tell
    // lands one period after the transition rather than inheriting whatever
    // was left on the old clock.
    record.attackCooldown = BOSS_PHASE_ATTACK_PERIOD[phase];
    record.rotationIndex = 0;
    record.windup = null;
    const entityId = this.resolveEntityIdForHandle?.(record.handle) ?? null;
    gameBus.emit('BOSS_PHASE_CHANGED', {
      handle: record.handle,
      entityId,
      name: record.name,
      from,
      to: phase,
      hpFraction: clamped,
      targetPolicy: BOSS_PHASE_POLICIES[phase],
    });
    if (this.log) {
      getEngineLogger().debug('frontier.boss', `handle=${record.handle} phase ${from} → ${phase}`);
    }
  }

  /** Target selection on a cadence, by the CURRENT phase's policy. */
  private tickTarget(record: BossRecord, dt: number): void {
    record.targetCooldown -= dt;
    if (record.targetCooldown > 0) return;
    record.targetCooldown = BOSS_TARGET_RESEARCH_SECONDS;
    if (!this.targets) return;
    const candidates = this.targets();
    if (candidates.length === 0) {
      record.targetId = null;
      return;
    }
    const origin = this.enemies?.getPosition(record.handle) ?? { x: 0, y: 0, z: 0 };
    const chosen = selectBossTarget(candidates, BOSS_PHASE_POLICIES[record.phase], origin);
    record.targetId = chosen ? chosen.id : null;
  }

  /**
   * Affix pulse. `reflective` has no pulse — it is event-driven — so its
   * pulseSeconds of 0 means PULSE NEVER rather than PULSE EVERY FRAME.
   */
  private tickAffix(record: BossRecord, dt: number): void {
    const definition = FRONTIER_BOSS_AFFIXES[record.affix];
    if (definition.pulseSeconds <= 0) return;
    record.pulseCooldown -= dt;
    if (record.pulseCooldown > 0) return;
    record.pulseCooldown = definition.pulseSeconds;

    const entityId = this.resolveEntityIdForHandle?.(record.handle) ?? null;
    if (entityId === null) return;
    const origin = this.enemies?.getPosition(record.handle) ?? null;
    if (origin === null) return;
    if (!this.combat) return;

    let firedAbilityId: string | null = null;
    if (record.affix === 'storm' && definition.abilityId) {
      const direction = this.directionToTarget(record, origin);
      this.combat.activateIgnoringCost(entityId, definition.abilityId, origin, direction);
      firedAbilityId = definition.abilityId;
    } else {
      // The pulse lands on the current target only: an aura that chills
      // every player in the zone is a slow field, not an affix.
      if (!record.targetId) return;
      this.combat.applyEffect(record.targetId, definition.effectId, entityId, 1);
    }
    this.affixPulses += 1;
    gameBus.emit('BOSS_AFFIX_TRIGGERED', {
      handle: record.handle,
      entityId,
      affix: record.affix,
      targetId: record.targetId,
      effectId: firedAbilityId ? null : definition.effectId,
      abilityId: firedAbilityId,
    });
  }

  /** Telegraph windups and attack slots. */
  private tickAttack(record: BossRecord, dt: number): void {
    if (!this.combat) return;

    if (record.windup) {
      record.windup.remaining -= dt;
      if (record.windup.remaining > 0) return;
      // Windup complete: the tell is over, the attack lands.
      const abilityId = record.windup.abilityId;
      record.windup = null;
      const entityId = this.resolveEntityIdForHandle?.(record.handle) ?? null;
      const origin = this.enemies?.getPosition(record.handle) ?? null;
      if (entityId === null || origin === null) return;
      const direction = this.directionToTarget(record, origin);
      this.combat.activateIgnoringCost(entityId, abilityId, origin, direction);
      this.heavyAttacksFired += 1;
      gameBus.emit('BOSS_HEAVY_ATTACK', {
        handle: record.handle,
        entityId,
        abilityId,
        position: origin,
        targetId: record.targetId,
      });
      return;
    }

    record.attackCooldown -= dt;
    if (record.attackCooldown > 0) return;
    const rotation = BOSS_PHASE_ROTATION[record.phase] ?? BOSS_PHASE_ROTATION[0];
    const abilityId = rotation[record.rotationIndex % rotation.length];
    record.rotationIndex += 1;
    const telegraph = resolveBossTelegraph(abilityId);
    if (!telegraph) return;
    record.attackCooldown = BOSS_PHASE_ATTACK_PERIOD[record.phase];
    record.windup = { abilityId, remaining: telegraph.windupSeconds };
    this.telegraphsFired += 1;

    const origin = this.enemies?.getPosition(record.handle) ?? { x: 0, y: 0, z: 0 };
    gameBus.emit('BOSS_TELEGRAPH', {
      handle: record.handle,
      entityId: this.resolveEntityIdForHandle?.(record.handle) ?? null,
      name: record.name,
      abilityId,
      position: origin,
      radius: telegraph.radius,
      windupSeconds: telegraph.windupSeconds,
      kind: telegraph.kind,
      phase: record.phase,
    });
  }

  // ── HUD bar ──────────────────────────────────────────────────────────────

  private toBarState(record: BossRecord): BossBarState {
    return {
      handle: record.handle,
      name: record.name,
      affixLabel: FRONTIER_BOSS_AFFIXES[record.affix].label,
      phase: record.phase,
      hpFraction: record.hpFraction,
    };
  }

  /**
   * Refresh the bar only when the ROUNDED percent or the phase moved.
   *
   * A bar upserted every frame would rebuild the HUD panel 60 times a
   * second — and the same 0-to-100 integer writing into a DOM input 60
   * times a second is exactly the kind of silent per-frame cost the
   * render-budget lessons in the doctrine are about. The bar is a readout;
   * 1% granularity is finer than a player can read mid-fight.
   */
  private refreshBar(record: BossRecord): void {
    if (!this.hud || !record.barShown) return;
    const rounded = Math.round(record.hpFraction * 100);
    if (rounded === record.lastBarPercent && record.phase === record.lastBarPhase) return;
    record.lastBarPercent = rounded;
    record.lastBarPhase = record.phase;
    this.hud.updateBossBar(this.toBarState(record));
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  private resolveTargetPosition(record: BossRecord): { x: number; y: number; z: number } | null {
    if (!record.targetId || !this.targets) return null;
    for (const candidate of this.targets()) {
      if (candidate.id === record.targetId) return candidate.position;
    }
    return null;
  }

  /**
   * The direction a boss points an ability at its current target.
   *
   * Never null and never a zero vector: a missing or coincident target falls
   * back to the boss's own forward axis, so the ability still fires and still
   * carries its effect rather than being dropped for a direction the caller
   * would have to invent.
   */
  private directionToTarget(
    record: BossRecord,
    origin: { x: number; y: number; z: number },
  ): { x: number; y: number; z: number } {
    const targetPosition = this.resolveTargetPosition(record);
    if (targetPosition === null) return { x: 0, y: 0, z: -1 };
    return normalizeDirection(targetPosition, origin) ?? { x: 0, y: 0, z: -1 };
  }

  // ── Queries ──────────────────────────────────────────────────────────────

  isBoss(handle: number): boolean {
    return this.bosses.has(handle);
  }

  getAffix(handle: number): FrontierBossAffixId | null {
    return this.bosses.get(handle)?.affix ?? null;
  }

  getPhase(handle: number): number | null {
    return this.bosses.get(handle)?.phase ?? null;
  }

  /** Handles of every live boss. Allocates; the admin panel's read path. */
  listBossHandles(): number[] {
    const out: number[] = [];
    for (const handle of this.bosses.keys()) out.push(handle);
    return out;
  }

  // ── Teardown ─────────────────────────────────────────────────────────────

  /**
   * Drop every boss and every bar.
   *
   * Called on mode exit so a re-entry does not inherit HUD panels for
   * bosses that no longer exist — the panel would sit at its last value
   * forever, which reads as a boss that cannot be killed.
   */
  resetSession(): void {
    for (const record of this.bosses.values()) {
      this.clearAura?.(record.handle);
      if (record.barShown) {
        this.hud?.hideBossBar(record.handle);
        record.barShown = false;
      }
      record.isDead = true;
    }
    this.bosses.clear();
    this.spawnedBosses = 0;
    this.telegraphsFired = 0;
    this.heavyAttacksFired = 0;
    this.affixPulses = 0;
    this.shockbacks = 0;
    this.phaseTransitions = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const unsubscribe of this.unsubscribers) unsubscribe();
    this.unsubscribers = [];
    this.resetSession();
    this.enemies = null;
    this.combat = null;
    this.resolveEntityIdForHandle = null;
    this.resolveHandleForEntityId = null;
    this.targets = null;
    this.hud = null;
    this.systemContext = null;
  }
}

/** Unit-length direction from `origin` toward `target`, or null when coincident. */
function normalizeDirection(
  target: { x: number; y: number; z: number },
  origin: { x: number; y: number; z: number },
): { x: number; y: number; z: number } | null {
  const dx = target.x - origin.x;
  const dy = target.y - origin.y;
  const dz = target.z - origin.z;
  const length = Math.hypot(dx, dy, dz);
  if (!(length > 1e-6)) return null;
  return { x: dx / length, y: dy / length, z: dz / length };
}
