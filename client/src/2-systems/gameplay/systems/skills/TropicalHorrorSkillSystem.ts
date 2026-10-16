/**
 * TropicalHorrorSkillSystem — 70s Tropical Horror skill activation.
 *
 * Manages skill cooldowns, activation validation, visual effect triggers, and
 * audio stings for the seven Tropical Horror skills. Client-side prediction
 * with server authority via gameplay commands.
 *
 * Layer: 2-systems. Imports only from 1-kernel and @shared/contracts.
 */

import { gameBus } from '@engine/1-kernel/core/public-api';
import type { TropicalHorrorSkillId, TropicalHorrorSkill, SkillActivationRequest, SkillActivationResult } from '@shared/contracts';
import { resolveSkill, isValidSkillId, TROPICAL_HORROR_SKILLS } from '@shared/contracts';

interface SkillPostProcessAdapter {
  /** Enable a visual effect on the post-processing pipeline. */
  enableEffect(effect: 'sepia' | 'contrast' | 'letterbox' | 'mirror' | 'vhs_glitch' | 'film_grain' | 'none'): void;
  /** Disable the current visual effect. */
  disableEffect(): void;
  /** Set effect intensity (0..1). */
  setEffectIntensity(intensity: number): void;
}

interface SkillAudioAdapter {
  /** Play an audio sting. */
  playSting(sting: 'synth_sting' | 'vhs_glitch' | 'numbers_station' | 'coconut_thud' | 'none'): void;
}

interface SkillNetworkAdapter {
  /** Send a skill activation command to the server. */
  sendSkillCommand(command: string, data: Record<string, unknown>): void;
}

/** Per-player skill cooldown state. */
interface PlayerSkillState {
  playerId: string;
  /** skillId → cooldown expiry timestamp (ms). */
  cooldowns: Map<TropicalHorrorSkillId, number>;
  /** Currently active skill (if any duration-based skill is active). */
  activeSkill: TropicalHorrorSkillId | null;
  activeUntil: number;
}

export interface SkillDiagnostics {
  trackedPlayers: number;
  activations: number;
  rejections: number;
}

export class TropicalHorrorSkillSystem {
  private readonly players = new Map<string, PlayerSkillState>();
  private readonly postProcess: SkillPostProcessAdapter;
  private readonly audio: SkillAudioAdapter;
  private readonly network: SkillNetworkAdapter;
  private activationsCount = 0;
  private rejectionsCount = 0;

  constructor(
    postProcess: SkillPostProcessAdapter,
    audio: SkillAudioAdapter,
    network: SkillNetworkAdapter,
  ) {
    this.postProcess = postProcess;
    this.audio = audio;
    this.network = network;
  }

  /** Register a player for skill tracking. */
  registerPlayer(playerId: string): void {
    if (this.players.has(playerId)) return;
    this.players.set(playerId, {
      playerId,
      cooldowns: new Map(),
      activeSkill: null,
      activeUntil: 0,
    });
  }

  /** Unregister a player (teardown). */
  unregisterPlayer(playerId: string): void {
    const state = this.players.get(playerId);
    if (!state) return;
    if (state.activeSkill) {
      this.postProcess.disableEffect();
      state.activeSkill = null;
    }
    this.players.delete(playerId);
  }

  /** Check whether a skill is on cooldown for a player. */
  getRemainingCooldown(playerId: string, skillId: TropicalHorrorSkillId): number {
    const state = this.players.get(playerId);
    if (!state) return 0;
    const expiry = state.cooldowns.get(skillId) ?? 0;
    return Math.max(0, expiry - Date.now());
  }

  /** Check whether a skill is currently active for a player. */
  getActiveSkill(playerId: string): TropicalHorrorSkillId | null {
    const state = this.players.get(playerId);
    if (!state) return null;
    if (state.activeSkill && Date.now() >= state.activeUntil) {
      state.activeSkill = null;
      this.postProcess.disableEffect();
    }
    return state.activeSkill;
  }

  /** Activate a skill for a player. Returns the activation result. */
  activateSkill(playerId: string, skillId: TropicalHorrorSkillId, options: { targetX?: number; targetZ?: number } = {}): SkillActivationResult {
    const skill = resolveSkill(skillId);
    if (!skill) {
      return { skillId, playerId, success: false, reason: 'Unknown skill', cooldownUntil: 0 };
    }

    const state = this.players.get(playerId);
    if (!state) {
      return { skillId, playerId, success: false, reason: 'Player not registered', cooldownUntil: 0 };
    }

    const remaining = this.getRemainingCooldown(playerId, skillId);
    if (remaining > 0) {
      this.rejectionsCount += 1;
      return { skillId, playerId, success: false, reason: `On cooldown for ${Math.ceil(remaining / 1000)}s`, cooldownUntil: state.cooldowns.get(skillId)! };
    }

    // Apply the skill effect.
    this.applySkillEffect(playerId, skill);

    // Set cooldown.
    const cooldownUntil = Date.now() + skill.cooldownSeconds * 1000;
    state.cooldowns.set(skillId, cooldownUntil);

    // If duration-based, track the active skill.
    if (skill.durationSeconds > 0) {
      state.activeSkill = skillId;
      state.activeUntil = Date.now() + skill.durationSeconds * 1000;
    }

    this.activationsCount += 1;

    const result: SkillActivationResult = {
      skillId,
      playerId,
      success: true,
      cooldownUntil,
    };

    gameBus.emit('SKILL_ACTIVATION', {
      skillId,
      playerId,
      success: true,
      cooldownUntil,
    });

    this.network.sendSkillCommand('SKILL_ACTIVATE', {
      skillId,
      playerId,
      targetX: options.targetX,
      targetZ: options.targetZ,
    });

    return result;
  }

  /** Tick the skill system — expires duration-based skills. */
  update(dt: number): void {
    const now = Date.now();
    for (const state of this.players.values()) {
      if (state.activeSkill && now >= state.activeUntil) {
        const expiredSkill = state.activeSkill;
        state.activeSkill = null;
        this.postProcess.disableEffect();
        gameBus.emit('SKILL_EXPIRED', { skillId: expiredSkill, playerId: state.playerId });
      }
    }
  }

  private applySkillEffect(playerId: string, skill: TropicalHorrorSkill): void {
    // Visual effect.
    this.postProcess.enableEffect(skill.visualEffect);
    this.postProcess.setEffectIntensity(0.6);

    // Audio sting.
    this.audio.playSting(skill.audioSting);
  }

  /** List all registered skill ids. */
  listSkills(): TropicalHorrorSkillId[] {
    return TROPICAL_HORROR_SKILLS.map((s) => s.id);
  }

  /** Get skill definition by id. */
  getSkill(skillId: TropicalHorrorSkillId): TropicalHorrorSkill | null {
    return resolveSkill(skillId);
  }

  /** Get diagnostics. */
  getDiagnostics(): SkillDiagnostics {
    return {
      trackedPlayers: this.players.size,
      activations: this.activationsCount,
      rejections: this.rejectionsCount,
    };
  }

  /** Clear all player state (teardown). */
  clearAll(): void {
    for (const playerId of this.players.keys()) {
      this.unregisterPlayer(playerId);
    }
    this.activationsCount = 0;
    this.rejectionsCount = 0;
  }
}
