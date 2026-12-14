/**
 * SkillCastNetworkAdapter — verbindet Skill-Build-Resolution mit dem
 * bestehenden AbilitySystem-Cast und dem Netzwerk-Transport.
 *
 * Flow:
 *   1. Client baut einen CastSkillIntent (skillId, Ziel)
 *   2. Adapter löst den ResolvedSkill aus Definition + Progression auf
 *   3. Adapter ruft AbilitySystem.activateResolvedSkill() auf (lokaler Cast)
 *   4. Adapter sendet den Intent über gameBus + optionalen Transport an den Server
 *   5. Server validiert (Authority) und antwortet mit CastSkillResult
 *
 * Layer: 2-systems/gameplay. Keine 3-network oder 4-runtime Imports.
 */

import { gameBus } from '@engine/1-kernel/core/public-api';
import type {
  CastSkillIntent,
  CastSkillResult,
  EvolutionNode,
  EvolutionMilestone,
  ResolvedSkill,
  SkillDefinition,
  SkillId,
  SkillProgress,
  TomeEligibilityResult,
} from '@shared/contracts';
import { resolveBuild } from './SkillBuildResolver';
import { describeTomeEligibilityFailure, resolveEvolutionGraph, resolveSkillDefinition } from '@shared/contracts';

/**
 * Callbacks, die der Adapter benötigt, um in bestehende Systeme zu greifen.
 * Wird vom Bootstrap injiziert — der Adapter selbst kennt keine konkreten
 * System-Implementierungen (keine Layer-Verstöße).
 */
export interface SkillCastNetworkAdapterDeps {
  /** Holt den Skill-Progress für einen Charakter. */
  getSkillProgress: (skillId: SkillId) => SkillProgress | undefined;
  /** Holt die Skill-Definition aus der DataRegistry. */
  getSkillDefinition: (skillId: SkillId) => SkillDefinition | null;
  /** Holt den Evolutionsgraph für einen Skill. */
  getEvolutionGraph: (skillId: SkillId) => { readonly nodes: readonly EvolutionNode[]; readonly milestones: readonly EvolutionMilestone[] } | null;
  /** Führt den Cast im AbilitySystem aus. Gibt true bei Erfolg. */
  activateResolvedSkill: (
    casterId: string,
    resolved: ResolvedSkill,
    origin: { x: number; y: number; z: number },
    direction: { x: number; y: number; z: number },
    layerMask?: string[],
  ) => boolean;
  /** Sendet den Intent an den Server (optional — für Offline/SP bleibt null). */
  sendIntent?: (intent: CastSkillIntent) => void;
  /** Vergibt Skill-XP nach einem erfolgreichen Cast (wird vom Besitzer injiziert). */
  grantSkillXp?: (skillId: SkillId, xp: number) => void;
  /**
   * Tome eligibility gate (possession + level + Frontier attributes), via the
   * shared `evaluateTomeEligibility` rule. Null/absent = skill not tome-gated
   * (or no bridge wired) → cast proceeds. A refused result blocks the cast
   * BEFORE execution with the first failure as the reason.
   */
  getTomeEligibility?: (skillId: SkillId) => TomeEligibilityResult | null;
  /**
   * Bend the resolved build by the held tome's rank + purchased upgrades
   * (damage / cooldown / mana / range / AoE). Applied after `resolveBuild`,
   * before execution — the same ResolvedSkill then drives local casting,
   * the network intent, and the resolved-cast event.
   */
  applyTomeModifiers?: (skillId: SkillId, resolved: ResolvedSkill) => ResolvedSkill;
  /** Die ID des lokalen Spielers/Charakters. */
  casterId: string;
}

/**
 * Ergebnis eines Cast-Versuchs (lokal + server-validiert).
 */
export interface CastOutcome {
  readonly result: CastSkillResult;
  readonly locallyFired: boolean;
}

/**
 * Führt einen Skill-Cast durch: lokaler Build-Resolver, lokaler Cast,
 * optionaler Netzwerk-Send. Gibt das Ergebnis zurück.
 */
export function castSkill(
  deps: SkillCastNetworkAdapterDeps,
  intent: CastSkillIntent,
  origin: { x: number; y: number; z: number },
  direction: { x: number; y: number; z: number },
): CastOutcome {
  const definition = deps.getSkillDefinition(intent.skillId);
  if (!definition) {
    return {
      result: {
        skillId: intent.skillId,
        success: false,
        reason: 'Unknown skill.',
        cooldownUntilMs: 0,
      },
      locallyFired: false,
    };
  }

  const progress = deps.getSkillProgress(intent.skillId);
  if (!progress) {
    return {
      result: {
        skillId: intent.skillId,
        success: false,
        reason: 'No skill progress for this character.',
        cooldownUntilMs: 0,
      },
      locallyFired: false,
    };
  }

  const graph = deps.getEvolutionGraph(intent.skillId);
  const { skill, error } = resolveBuild(
    definition,
    progress,
    graph?.nodes ?? [],
    graph?.milestones ?? [],
  );
  if (error) {
    return {
      result: {
        skillId: intent.skillId,
        success: false,
        reason: error,
        cooldownUntilMs: 0,
      },
      locallyFired: false,
    };
  }

  // ── Tome gate: possession + level + Frontier attributes ──
  // The shared eligibility rule (SpellTomeProgression). The server enforces
  // the identical check; refusal here is prediction, so a locked cast never
  // reaches execution or the wire.
  const tomeEligibility = deps.getTomeEligibility?.(intent.skillId) ?? null;
  if (tomeEligibility && !tomeEligibility.ok) {
    const firstFailure = tomeEligibility.failures[0];
    return {
      result: {
        skillId: intent.skillId,
        success: false,
        reason: firstFailure ? describeTomeEligibilityFailure(firstFailure) : 'Tome requirements not met.',
        cooldownUntilMs: 0,
      },
      locallyFired: false,
    };
  }

  // ── Tome bend: rank + purchased upgrades onto the resolved build ──
  // One bent skill from here on: execution, intent and the resolved event all
  // read the same numbers, so tome investment cannot show in one place and
  // vanish in another.
  const tomeBentSkill = deps.applyTomeModifiers ? deps.applyTomeModifiers(intent.skillId, skill) : skill;

  // Lokaler Cast durch das AbilitySystem (Mana, Cooldown, Delivery).
  const locallyFired = deps.activateResolvedSkill(
    deps.casterId,
    tomeBentSkill,
    origin,
    direction,
  );

  if (!locallyFired) {
    return {
      result: {
        skillId: intent.skillId,
        success: false,
        reason: 'Cast refused (cooldown, mana, or gate).',
        cooldownUntilMs: 0,
      },
      locallyFired: false,
    };
  }

  // Netzwerk-Send an den Server (Server-Authority validiert den Cast).
  if (deps.sendIntent) {
    deps.sendIntent(intent);
  }

  // Skill-XP für erfolgreichen Cast (client-seitiger Preview-Fortschritt).
  // Der Server bestätigt oder korrigiert den Wert über das Cast-Ergebnis.
  if (deps.grantSkillXp) {
    deps.grantSkillXp(intent.skillId, 10);
  }

  // Event für andere Systeme (HUD, VFX, etc.).
  gameBus.emit('skillBuildCastResolved', {
    entityId: deps.casterId,
    skillId: intent.skillId,
    skill: tomeBentSkill,
    intent,
    locallyFired,
  });

  return {
    result: {
      skillId: intent.skillId,
      success: true,
      cooldownUntilMs: 0, // Der Server antwortet mit dem echten Cooldown.
    },
    locallyFired: true,
  };
}

/**
 * Verarbeitet eine Server-Antwort auf einen Cast (Server-Authority).
 * Gibt true zurück, wenn der Server den Cast bestätigt hat.
 */
export function handleCastResult(
  result: CastSkillResult,
): { readonly confirmed: boolean; readonly reason?: string } {
  if (result.success) {
    return { confirmed: true };
  }
  return { confirmed: false, reason: result.reason };
}

/**
 * Serialisiert einen CastSkillIntent für den Wire-Transport (vereinfacht,
 * da CastSkillIntent bereits plain data ist).
 */
export function serializeIntent(intent: CastSkillIntent): CastSkillIntent {
  return {
    skillId: intent.skillId,
    targetPosition: intent.targetPosition
      ? { x: intent.targetPosition.x, y: intent.targetPosition.y, z: intent.targetPosition.z }
      : undefined,
    targetEntityId: intent.targetEntityId,
  };
}
