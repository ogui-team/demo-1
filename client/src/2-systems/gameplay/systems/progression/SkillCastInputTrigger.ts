/**
 * SkillCastInputTrigger — übersetzt linken Mausklick (mit aktiver Tome im
 * Toolbar-Slot) in einen `castSkill()`-Aufruf.
 *
 * Der PlayController (4-runtime) ruft `tryCastFromPointer()` in seinem
 * `handlePointerDown` auf. Der Trigger selbst bleibt in 2-systems und kennt
 * nur Callbacks für Toolbar, AbilitySystem und Netzwerk — keine Layer-Verstöße.
 */

import type { CastSkillIntent, EvolutionGraph, ResolvedSkill, SkillDefinition, SkillDefinitionEntry, SkillId, SkillProgress, TomeEligibilityResult } from '@shared/contracts';
import { TOME_TAG_TO_SKILL_ID, describeTomeEligibilityFailure } from '@shared/contracts';
import { resolveBuild } from './SkillBuildResolver';
import { castSkill } from './SkillCastNetworkAdapter';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

export interface SkillCastInputTriggerDeps {
  /** Holt den lokalen Skill-Progress. */
  getSkillProgress: (skillId: SkillId) => SkillProgress | undefined;
  /** Holt die Skill-Definition (aus shared-contracts SKILL_DEFINITIONS). */
  getSkillDefinition: (skillId: SkillId) => SkillDefinitionEntry | null;
  /** Holt den Evolutionsgraph. */
  getEvolutionGraph: (skillId: SkillId) => EvolutionGraph | null;
  /** Führt den Cast im AbilitySystem aus. Gibt true bei Erfolg. */
  activateResolvedSkill: (
    casterId: string,
    resolved: ResolvedSkill,
    origin: { readonly x: number; readonly y: number; readonly z: number },
    direction: { readonly x: number; readonly y: number; readonly z: number },
    layerMask?: string[],
  ) => boolean;
  /** Sendet den Intent an den Server (optional, für SP bleibt null). */
  sendIntent?: (intent: CastSkillIntent) => void;
  /** Vergibt Skill-XP nach einem erfolgreichen Cast (level by use). */
  grantSkillXp?: (skillId: SkillId, xp: number) => void;
  /**
   * Tome eligibility (possession + level + attributes). When wired, a locked
   * tome refuses BEFORE any cast channel starts; `castSkill` re-checks as the
   * authoritative client gate. Null = not tome-gated / no bridge.
   */
  getTomeEligibility?: (skillId: SkillId) => TomeEligibilityResult | null;
  /** Bend the resolved build by held-tome rank + upgrades (see adapter). */
  applyTomeModifiers?: (skillId: SkillId, resolved: ResolvedSkill) => ResolvedSkill;
  /** Sperrt/gibt WASD-Bewegung frei (wird während eines Cast-Kanals genutzt). */
  setMovementInputLock: (locked: boolean) => void;
  /** Wird am Beginn eines Cast-Kanals aufgerufen (zeigt den Cast-Bar). */
  onCastChannelStart: (castTimeMs: number) => void;
  /** Wird am Ende eines Cast-Kanals aufgerufen (blendet den Cast-Bar aus). */
  onCastChannelEnd: () => void;
  /** Entity-ID des lokalen Spielers (getter, da sich bei Rebind ändert). */
  getCasterId: () => string;
  /** Liefert den aktuell aktiven Toolbar-Slot (itemId). */
  getActiveToolbarSlot: () => { readonly itemId: string | null } | null;
  /** Kameraposition als Cast-Origin. */
  getOrigin: () => { readonly x: number; readonly y: number; readonly z: number };
  /** Kamerarichtung als Cast-Direction. */
  getDirection: () => { readonly x: number; readonly y: number; readonly z: number };
}

export class SkillCastInputTrigger {
  private readonly deps: SkillCastInputTriggerDeps;
  private channelTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(deps: SkillCastInputTriggerDeps) {
    this.deps = deps;
  }

  /**
   * Versucht, den Skill der im aktiven Toolbar-Slot liegenden Tome zu casten.
   * Gibt true zurück, wenn ein Cast ausgelöst wurde (lokal abgefeuert).
   */
  tryCastFromPointer(): boolean {
    const slot = this.deps.getActiveToolbarSlot();
    if (!slot?.itemId) return false;

    const skillId = TOME_TAG_TO_SKILL_ID[slot.itemId as any];
    if (!skillId) return false; // Keine Tome im aktiven Slot → kein Cast

    const definition = this.deps.getSkillDefinition(skillId);
    if (!definition) return false;

    const progress = this.deps.getSkillProgress(skillId);
    if (!progress) return false;

    const graph = this.deps.getEvolutionGraph(skillId);
    const { skill, error } = resolveBuild(definition as SkillDefinition, progress, graph?.nodes ?? [], graph?.milestones ?? []);

    if (error) {
      getEngineLogger().debug('SkillCastInputTrigger', `${skillId}: ${error}`);
      return false;
    }

    // ── Tome gate (UX half) ──
    // A locked tome must not start a cast channel: the player would stand
    // still for castTimeMs over a cast the adapter will refuse. The adapter
    // re-checks before execution; this check only spares the channel.
    const tomeEligibility = this.deps.getTomeEligibility?.(skillId) ?? null;
    if (tomeEligibility && !tomeEligibility.ok) {
      const firstFailure = tomeEligibility.failures[0];
      const reason = firstFailure ? describeTomeEligibilityFailure(firstFailure) : 'Tome requirements not met.';
      getEngineLogger().debug('SkillCastInputTrigger', `${skillId}: locked — ${reason}`);
      return false;
    }

    const origin = this.deps.getOrigin();
    const direction = this.deps.getDirection();

    // ── INSTANT CAST ──
    // Keine Cast-Zeit oder 'cast-while-moving' → sofort feuern, kein Kanal.
    if (skill.castTimeMs <= 0 || skill.behaviorIds.includes('cast-while-moving')) {
      const result = castSkill(
        {
          casterId: this.deps.getCasterId(),
          getSkillDefinition: () => definition,
          getSkillProgress: () => progress,
          getEvolutionGraph: () => graph ?? null,
          activateResolvedSkill: this.deps.activateResolvedSkill,
          sendIntent: this.deps.sendIntent,
          grantSkillXp: this.deps.grantSkillXp,
          getTomeEligibility: this.deps.getTomeEligibility,
          applyTomeModifiers: this.deps.applyTomeModifiers,
        },
        { skillId },
        origin,
        direction,
      );
      return result.locallyFired;
    }

    // ── TIMED CAST (Kanal) ──
    // Spieler steht still, Cast-Bar wird angezeigt, nach castTimeMs feuert der Skill.
    // 'cast-while-moving' wäre oben abgefangen; hier steht der Spieler still.
    this.deps.setMovementInputLock(true);
    this.deps.onCastChannelStart(skill.castTimeMs);

    this.channelTimer = setTimeout(() => {
      this.deps.setMovementInputLock(false);
      this.deps.onCastChannelEnd();
      this.channelTimer = null;

      const result = castSkill(
        {
          casterId: this.deps.getCasterId(),
          getSkillDefinition: () => definition,
          getSkillProgress: () => progress,
          getEvolutionGraph: () => graph ?? null,
          activateResolvedSkill: this.deps.activateResolvedSkill,
          sendIntent: this.deps.sendIntent,
          grantSkillXp: this.deps.grantSkillXp,
          getTomeEligibility: this.deps.getTomeEligibility,
          applyTomeModifiers: this.deps.applyTomeModifiers,
        },
        { skillId },
        origin,
        direction,
      );

      if (!result.locallyFired) {
        getEngineLogger().debug('SkillCastInputTrigger', `${skillId} channel completed but cast refused: ${result.result.reason}`);
      }
    }, skill.castTimeMs);

    return true; // Kanal gestartet
  }

  /** Bricht einen laufenden Kanal ab: Cast-Bar aus, Bewegung entsperren, kein Cast. */
  cancelChannel(): void {
    if (this.channelTimer) {
      clearTimeout(this.channelTimer);
      this.channelTimer = null;
    }
    this.deps.setMovementInputLock(false);
    this.deps.onCastChannelEnd();
  }
}
