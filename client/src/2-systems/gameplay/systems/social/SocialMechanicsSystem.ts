/**
 * SocialMechanicsSystem — social / meme mechanic activation.
 *
 * Manages cooldowns, activation validation, and effect triggers for the five
 * social mechanics (distress rocket, ego banner, cursed bait, soul-tether,
 * herd rodeo). Client-side prediction with server authority via gameplay
 * commands.
 *
 * Layer: 2-systems. Imports only from 1-kernel and @shared/contracts.
 */

import { gameBus } from '@engine/1-kernel/core/public-api';
import type { SocialMechanic, SocialMechanicId, SocialMechanicActivationRequest, SocialMechanicActivationResult } from '@shared/contracts';
import { resolveSocialMechanic, isValidSocialMechanicId, SOCIAL_MECHANICS } from '@shared/contracts';

interface SocialVisualAdapter {
  /** Spawn a visual effect at (x, z). */
  spawnEffect(effectKey: string, x: number, z: number, durationSeconds: number): void;
}

interface SocialAudioAdapter {
  /** Play an audio sting. */
  playSting(stingId: string): void;
}

interface SocialNetworkAdapter {
  /** Send a social mechanic command to the server. */
  sendSocialCommand(command: string, data: Record<string, unknown>): void;
}

/** Per-player social mechanic cooldown state. */
interface PlayerSocialState {
  playerId: string;
  /** mechanicId → cooldown expiry timestamp (ms). */
  cooldowns: Map<SocialMechanicId, number>;
}

export interface SocialMechanicActivatedEvent {
  mechanicId: SocialMechanicId;
  playerId: string;
  success: boolean;
  reason?: string;
  cooldownUntil: number;
  x: number;
  z: number;
  range: number;
  durationSeconds: number;
}

export interface SocialMechanicDiagnostics {
  trackedPlayers: number;
  activations: number;
  rejections: number;
}

export class SocialMechanicsSystem {
  private readonly players = new Map<string, PlayerSocialState>();
  private readonly visual: SocialVisualAdapter;
  private readonly audio: SocialAudioAdapter;
  private readonly network: SocialNetworkAdapter;
  private activationsCount = 0;
  private rejectionsCount = 0;

  constructor(
    visual: SocialVisualAdapter,
    audio: SocialAudioAdapter,
    network: SocialNetworkAdapter,
  ) {
    this.visual = visual;
    this.audio = audio;
    this.network = network;
  }

  /** Register a player for social mechanic tracking. */
  registerPlayer(playerId: string): void {
    if (this.players.has(playerId)) return;
    this.players.set(playerId, { playerId, cooldowns: new Map() });
  }

  /** Unregister a player (teardown). */
  unregisterPlayer(playerId: string): void {
    this.players.delete(playerId);
  }

  /** Get remaining cooldown for a mechanic. */
  getRemainingCooldown(playerId: string, mechanicId: SocialMechanicId): number {
    const state = this.players.get(playerId);
    if (!state) return 0;
    const expiry = state.cooldowns.get(mechanicId) ?? 0;
    return Math.max(0, expiry - Date.now());
  }

  /** Activate a social mechanic. Returns the activation result. */
  activateMechanic(playerId: string, mechanicId: SocialMechanicId, x: number, z: number): SocialMechanicActivationResult {
    const mechanic = resolveSocialMechanic(mechanicId);
    if (!mechanic) {
      return { mechanicId, playerId, success: false, reason: 'Unknown mechanic', cooldownUntil: 0 };
    }

    const state = this.players.get(playerId);
    if (!state) {
      return { mechanicId, playerId, success: false, reason: 'Player not registered', cooldownUntil: 0 };
    }

    const remaining = this.getRemainingCooldown(playerId, mechanicId);
    if (remaining > 0) {
      this.rejectionsCount += 1;
      return { mechanicId, playerId, success: false, reason: `On cooldown for ${Math.ceil(remaining / 1000)}s`, cooldownUntil: state.cooldowns.get(mechanicId)! };
    }

    // Set cooldown.
    const cooldownUntil = Date.now() + mechanic.cooldownSeconds * 1000;
    state.cooldowns.set(mechanicId, cooldownUntil);

    // Apply visual + audio effects.
    this.visual.spawnEffect(mechanic.visualEffect, x, z, mechanic.durationSeconds);
    this.audio.playSting(mechanic.audioSting);

    this.activationsCount += 1;

    const result: SocialMechanicActivationResult = {
      mechanicId,
      playerId,
      success: true,
      cooldownUntil,
    };

    gameBus.emit('SOCIAL_MECHANIC_ACTIVATED', {
      mechanicId,
      playerId,
      success: true,
      cooldownUntil,
      x,
      z,
      range: mechanic.range,
      durationSeconds: mechanic.durationSeconds,
    });

    this.network.sendSocialCommand('SOCIAL_MECHANIC_ACTIVATE', {
      mechanicId,
      playerId,
      x,
      z,
    });

    return result;
  }

  /** List all registered mechanic ids. */
  listMechanics(): SocialMechanicId[] {
    return SOCIAL_MECHANICS.map((m) => m.id);
  }

  /** Get mechanic definition by id. */
  getMechanic(mechanicId: SocialMechanicId): SocialMechanic | null {
    return resolveSocialMechanic(mechanicId);
  }

  /** Get diagnostics. */
  getDiagnostics(): SocialMechanicDiagnostics {
    return {
      trackedPlayers: this.players.size,
      activations: this.activationsCount,
      rejections: this.rejectionsCount,
    };
  }

  /** Clear all player state (teardown). */
  clearAll(): void {
    this.players.clear();
    this.activationsCount = 0;
    this.rejectionsCount = 0;
  }
}
