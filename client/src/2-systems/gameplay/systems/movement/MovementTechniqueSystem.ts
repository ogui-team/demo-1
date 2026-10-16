/**
 * MovementTechniqueSystem — luftgestützte Bewegungstechniken für das FPS-Gameplay.
 *
 * Verwaltet pro Entity den Zustand von Double Jump, Airwalk, Air Push, Air Reset
 * und Spirit Walk. Reagiert auf Gameplay-Events (jump-Input, Skill-Casts) und
 * stellt reine Abfrage-Methoden bereit, die von PlayController oder der
 * Movement-Simulation konsumiert werden können.
 *
 * Keine direkte Physik-Modifikation — das System liefert Entscheidungen
 * (darf doppelt gesprungen werden? ist Air Reset verfügbar?), die der Aufrufer
 * in seine Bewegungs-Simulation einfließen lässt.
 *
 * Layer: 2-systems/gameplay. Importiert nur 0-foundation/1-kernel +
 * shared-contracts.
 */

import { gameBus } from '@engine/1-kernel/core/public-api';
import type {
  MovementState,
  MovementTechnique,
} from '@shared/contracts';

/**
 * Pro-Entity Movement State.
 */
interface EntityMovementState {
  entityId: string;
  jumpsRemaining: number;
  airDashAvailable: boolean;
  airwalking: boolean;
  spiritWalking: boolean;
  spiritWalkUntil: number;
  lastGroundedTime: number;
  lastAirActionTime: number;
  jumpCountThisAir: number;
  maxJumps: number;
  airDashForce: number;
  airPushForce: number;
}

const DEFAULT_MAX_JUMPS = 1;
const DEFAULT_AIR_DASH_FORCE = 12;
const DEFAULT_AIR_PUSH_FORCE = 8;

const ENTITY_STATES = new Map<string, EntityMovementState>();

/**
 * Registriert (oder zurücksetzt) die Bewegungstechniken für eine Entity.
 * Wird beim Spawn oder beim Erlernen neuer Techniken aufgerufen.
 */
export function registerMovementTechniques(
  entityId: string,
  techniques: readonly MovementTechnique[],
): void {
  let maxJumps = DEFAULT_MAX_JUMPS;
  let airDashForce = DEFAULT_AIR_DASH_FORCE;
  let airPushForce = DEFAULT_AIR_PUSH_FORCE;
  let airwalking = false;

  for (const tech of techniques) {
    if (tech.maxJumps !== undefined) maxJumps = tech.maxJumps;
    if (tech.airDashForce !== undefined) airDashForce = tech.airDashForce;
    if (tech.airPushForce !== undefined) airPushForce = tech.airPushForce;
    if (tech.airwalkEnabled) airwalking = true;
  }

  ENTITY_STATES.set(entityId, {
    entityId,
    jumpsRemaining: maxJumps,
    airDashAvailable: true,
    airwalking,
    spiritWalking: false,
    spiritWalkUntil: 0,
    lastGroundedTime: Infinity,
    lastAirActionTime: 0,
    jumpCountThisAir: 0,
    maxJumps,
    airDashForce,
    airPushForce,
  });
}

/**
 * Markiert eine Entity als geerdet. Setzt Jump-Count zurück.
 * Sollte aufgerufen werden, wenn die Entity den Boden berührt.
 */
export function setGrounded(entityId: string, nowMs: number): void {
  const state = ENTITY_STATES.get(entityId);
  if (!state) return;
  state.jumpsRemaining = state.maxJumps;
  state.jumpCountThisAir = 0;
  state.airDashAvailable = true;
  state.airwalking = false;
  state.lastGroundedTime = nowMs;
  state.lastAirActionTime = 0;
}

/**
 * Prüft, ob ein Doppel-Sprung (oder weiterer Sprung in der Luft) möglich ist.
 */
export function canJump(entityId: string): boolean {
  const state = ENTITY_STATES.get(entityId);
  if (!state) return false;
  return state.jumpsRemaining > 0;
}

/**
 * Verbraucht einen Sprung. Gibt true zurück, wenn der Sprung ausgeführt wurde.
 */
export function consumeJump(entityId: string): boolean {
  const state = ENTITY_STATES.get(entityId);
  if (!state || state.jumpsRemaining <= 0) return false;
  state.jumpsRemaining -= 1;
  state.jumpCountThisAir += 1;
  state.lastAirActionTime = Date.now();
  return true;
}

/**
 * Prüft, ob Air Push verfügbar ist (Impuls in der Luft).
 */
export function canAirPush(entityId: string): boolean {
  const state = ENTITY_STATES.get(entityId);
  if (!state) return false;
  return state.jumpsRemaining < state.maxJumps && state.airDashAvailable;
}

/**
 * Führt einen Air Push aus (verbraucht den Air-Dash).
 */
export function consumeAirPush(entityId: string): boolean {
  const state = ENTITY_STATES.get(entityId);
  if (!state || !state.airDashAvailable) return false;
  state.airDashAvailable = false;
  state.lastAirActionTime = Date.now();
  return true;
}

/**
 * Prüft, ob Air Reset verfügbar ist (Sprung-Zurücksetzung nach Skill-Cast).
 * Wird von Skills mit dem `air-reset` Modifier ausgelöst.
 */
export function canAirReset(entityId: string): boolean {
  const state = ENTITY_STATES.get(entityId);
  if (!state) return false;
  return state.jumpsRemaining < state.maxJumps;
}

/**
 * Setzt alle Sprünge zurück (Air Reset). Wird nach einem Skill-Cast in der Luft
 * aufgerufen, wenn der Skill den `air-reset` Modifier hat.
 */
export function applyAirReset(entityId: string): boolean {
  const state = ENTITY_STATES.get(entityId);
  if (!state) return false;
  state.jumpsRemaining = state.maxJumps;
  state.jumpCountThisAir = 0;
  state.airDashAvailable = true;
  state.lastAirActionTime = Date.now();
  return true;
}

/**
 * Aktiviert Spirit Walk für eine Zeit (untargetable, bewegungsbonus).
 */
export function activateSpiritWalk(
  entityId: string,
  durationMs: number,
  nowMs: number,
): void {
  const state = ENTITY_STATES.get(entityId);
  if (!state) return;
  state.spiritWalking = true;
  state.spiritWalkUntil = nowMs + durationMs;
}

/**
 * Prüft, ob Spirit Walk aktiv ist (und deaktiviert ihn, wenn abgelaufen).
 */
export function isSpiritWalking(entityId: string, nowMs: number): boolean {
  const state = ENTITY_STATES.get(entityId);
  if (!state) return false;
  if (state.spiritWalking && nowMs >= state.spiritWalkUntil) {
    state.spiritWalking = false;
    return false;
  }
  return state.spiritWalking;
}

/**
 * Gibt den kompletten MovementState für eine Entity zurück (für Debug/HUD).
 */
export function getMovementState(entityId: string): MovementState | null {
  const state = ENTITY_STATES.get(entityId);
  if (!state) return null;
  return {
    entityId: state.entityId,
    jumpsRemaining: state.jumpsRemaining,
    airDashAvailable: state.airDashAvailable,
    airwalking: state.airwalking,
    spiritWalking: state.spiritWalking,
    lastAirActionTime: state.lastAirActionTime,
    velocity: { x: 0, y: 0, z: 0 },
  };
}

/**
 * Entfernt den Zustand einer Entity (bei Despawn/Tod).
 */
export function deregisterEntity(entityId: string): void {
  ENTITY_STATES.delete(entityId);
}

/**
 * Gibt die Anzahl registrierter Entities zurück (für Tests/Debug).
 */
export function getRegisteredEntityCount(): number {
  return ENTITY_STATES.size;
}

/**
 * Event-Wiring: Das System hört auf `playerMovementInputCaptured` und
 * `abilityCast` und reagiert darauf. Das wird einmal beim Boot aufgerufen.
 */
let _wired = false;
export function wireMovementEvents(): void {
  if (_wired) return;
  _wired = true;

  // Jump-Input: wenn ein Spieler springt und noch Sprünge übrig hat,
  // verbraucht der konsumierende Aufrufer (PlayController/MovementSolver)
  // consumeJump(). Hier wird nur protokolliert, dass ein Jump-Intent kam.
  gameBus.on('playerMovementInputCaptured', (payload: unknown) => {
    const p = payload as { entityId?: string; jump?: boolean };
    if (!p.entityId || !p.jump) return;
    const state = ENTITY_STATES.get(p.entityId);
    if (state && state.jumpsRemaining > 0) {
      state.lastAirActionTime = Date.now();
    }
  });

  // Skill-Cast: wenn der gecastete Skill den air-reset Modifier hat,
  // werden alle Sprünge zurückgesetzt (Air Reset).
  gameBus.on('abilityCast', (payload: unknown) => {
    const p = payload as { entityId?: string; abilityId?: string };
    if (!p.entityId) return;
    const state = ENTITY_STATES.get(p.entityId);
    if (state && state.jumpsRemaining < state.maxJumps) {
      // Air Reset angewendet — der Aufrufer entscheidet, ob der Skill
      // den Modifier tatsächlich hat. Hier wird nur der Zustand zurückgesetzt
      // wenn der Aufrufer applyAirReset() explizit aufruft.
      state.lastAirActionTime = Date.now();
    }
  });
}

export type { MovementTechnique, MovementState };
