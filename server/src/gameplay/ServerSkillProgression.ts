/**
 * ServerSkillProgression — server-seitige Skill-XP-Progression pro Spieler.
 *
 * Speichert pro Spieler und Skill: xp, level, allocatedPoints.
 * Wird von GameplayCommands.use_ability nach erfolgreichem Cast aufgerufen.
 * Server-Authority: Der Client darf keinen Skill-XP selbst vergeben.
 */

import type { SkillId } from '@shared/contracts';

interface PlayerSkillProgress {
  skillId: SkillId;
  xp: number;
  level: number;
  allocatedPoints: number;
}

interface PlayerSkillState {
  [skillId: string]: PlayerSkillProgress;
}

const XP_PER_CAST = 10;
const XP_PER_LEVEL = 100;

/**
 * Einfache in-Memory Speicherung. Später durch DB/Persistenz ersetzbar.
 */
class ServerSkillProgression {
  private readonly state = new Map<string, PlayerSkillState>();

  /** Gibt den aktuellen Progress für einen Spieler/Skill zurück. */
  getProgress(playerId: string, skillId: SkillId): PlayerSkillProgress | null {
    const playerState = this.state.get(playerId);
    if (!playerState) return null;
    return playerState[skillId] ?? null;
  }

  /**
   * Vergibt XP nach einem erfolgreichen Cast.
   * Gibt { newLevel, newPoints, newXp } zurück oder null wenn kein Level-Up.
   */
  grantXP(playerId: string, skillId: SkillId, xp: number): {
    newLevel: number;
    newPoints: number;
    newXp: number;
  } | null {
    let playerState = this.state.get(playerId);
    if (!playerState) {
      playerState = {};
      this.state.set(playerId, playerState);
    }

    let progress = playerState[skillId];
    if (!progress) {
      progress = { skillId, xp: 0, level: 1, allocatedPoints: 0 };
      playerState[skillId as string] = progress;
    }

    const beforeLevel = progress.level;
    progress.xp += xp;
    const newLevel = 1 + Math.floor(progress.xp / XP_PER_LEVEL);
    const gainedLevels = newLevel - beforeLevel;

    if (gainedLevels > 0) {
      progress.level = newLevel;
      progress.allocatedPoints += gainedLevels;
      return {
        newLevel,
        newPoints: progress.allocatedPoints,
        newXp: progress.xp,
      };
    }

    return null;
  }

  /** Gibt alle Skills eines Spielers zurück. */
  getAllForPlayer(playerId: string): PlayerSkillProgress[] {
    const playerState = this.state.get(playerId);
    if (!playerState) return [];
    return Object.values(playerState);
  }

  /** Löscht den Fortschritt eines Spielers (z. B. bei Logout/Reset). */
  reset(playerId: string): void {
    this.state.delete(playerId);
  }
}

export const serverSkillProgression = new ServerSkillProgression();
export type { PlayerSkillProgress };
