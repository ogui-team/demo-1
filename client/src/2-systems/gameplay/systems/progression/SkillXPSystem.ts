/**
 * SkillXPSystem — verbindet Server-Skill-Progress mit dem lokalen SkillProgression.
 *
 * Hört auf `ability_state_sync` Events (vom MultiplayerClient) und überschreibt
 * den lokalen Skill-Progress mit dem server-bestätigten Wert. So bleibt der
 * Client immer im Einklang mit der Server-Authority.
 *
 * Layer: 2-systems/gameplay.
 */

import { gameBus } from '@engine/1-kernel/core/public-api';
import { SkillProgression } from './SkillProgression';
import type { SkillProgress } from '@shared/contracts';

const progression = new SkillProgression({ pointsPerLevel: 1, masteryPerLevel: 10 });

let _started = false;

/** Holt den gemeinsamen SkillProgression (Singleton). */
export function getSkillProgression(): SkillProgression {
  return progression;
}

/** Startet das System und registriert den Event-Listener. Einmal aufrufbar. */
export function startSkillXPSystem(): void {
  if (_started) return;
  _started = true;

  gameBus.on('ability_state_sync' as any, (payload: unknown) => {
    const ev = payload as { playerId?: string; abilityId?: string; skillProgress?: { skillId: string; newLevel?: number; newPoints?: number; newXp?: number } };
    if (!ev.skillProgress) return;

    const current = progression.get(ev.skillProgress.skillId as any);
    if (!current) return;

    progression.setProgress(ev.skillProgress.skillId as any, {
      ...current,
      level: ev.skillProgress.newLevel ?? current.level,
      allocatedPoints: ev.skillProgress.newPoints ?? current.allocatedPoints,
      experience: ev.skillProgress.newXp ?? current.experience,
    });
  });
}

export { progression };
export type { SkillProgress };
