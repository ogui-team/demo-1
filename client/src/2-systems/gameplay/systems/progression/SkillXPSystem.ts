/**
 * SkillXPSystem — verbindet Server-Skill-Progress mit dem lokalen SkillProgression.
 *
 * Hört auf `ability_state_sync` Events (vom MultiplayerClient) und überschreibt
 * den lokalen Skill-Progress mit dem server-bestätigten Wert. So bleibt der
 * Client immer im Einklang mit der Server-Authority.
 *
 * This module is the SINGLE owner of the gameplay-facing `SkillProgression`
 * instance. `skillDebug` and the SkillPanel must read through
 * `getSkillProgression()` rather than constructing a second store.
 *
 * Layer: 2-systems/gameplay.
 */

import { gameBus } from '@engine/1-kernel/core/public-api';
import { SkillProgression } from './SkillProgression';
import type { SkillId, SkillProgress } from '@shared/contracts';

const progression = new SkillProgression({ pointsPerLevel: 1, masteryPerLevel: 10 });

let _started = false;

/** Holt den gemeinsamen SkillProgression (Singleton). */
export function getSkillProgression(): SkillProgression {
  return progression;
}

/** The shape the server attaches to a successful `use_ability` event. */
export interface ServerSkillUpdate {
  readonly skillId: string;
  readonly newLevel?: number;
  readonly newPoints?: number;
  readonly newXp?: number;
}

/**
 * Apply one server-confirmed skill-XP delta to the one gameplay store.
 *
 * Exported so the live multiplayer coordinator can call it directly — the
 * gameBus listener below is kept for other emitters, but relying on it alone
 * left this whole bridge unwired. `setProgress` is idempotent for an unchanged
 * delta, so a caller may safely deliver the same update twice.
 */
export function applyServerSkillProgress(update: ServerSkillUpdate | null | undefined): boolean {
  if (!update || typeof update.skillId !== 'string' || update.skillId.length === 0) return false;
  const skillId = update.skillId as SkillId;
  const current = progression.getOrCreate(skillId);
  progression.setProgress(skillId, {
    ...current,
    level: update.newLevel ?? current.level,
    allocatedPoints: update.newPoints ?? current.allocatedPoints,
    experience: update.newXp ?? current.experience,
  });
  return true;
}

/** Startet das System und registriert den Event-Listener. Einmal aufrufbar. */
export function startSkillXPSystem(): void {
  if (_started) return;
  _started = true;

  gameBus.on('ability_state_sync' as any, (payload: unknown) => {
    const ev = payload as { skillProgress?: ServerSkillUpdate };
    applyServerSkillProgress(ev.skillProgress);
  });
}

export { progression };
export type { SkillProgress };
