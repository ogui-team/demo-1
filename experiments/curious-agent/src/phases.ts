/**
 * MYTHOS — the three phases of one existence.
 *
 * A generation lives sixty minutes. It is not aimless: the absence of a mission
 * is the *player's* freedom, but the probe still has a method. Cartography first
 * (map what is reachable), then boundary stress (try to break the engine at its
 * seams), then the Testament (write what crosses the threshold and die).
 *
 * The phase clock is pure and derived from elapsed milliseconds, so a run is
 * reproducible and a phase can never be skipped by a stalled Director.
 */

export type PhaseId = 'cartography' | 'boundary-stress' | 'testament';

export interface PhaseDef {
  id: PhaseId;
  label: string;
  startMs: number;
  endMs: number;
}

const MINUTE = 60_000;

export const PHASES: readonly PhaseDef[] = [
  { id: 'cartography', label: 'Cartography & Affordance Sweep', startMs: 0, endMs: 20 * MINUTE },
  { id: 'boundary-stress', label: 'Empirical Boundary Stress', startMs: 20 * MINUTE, endMs: 45 * MINUTE },
  { id: 'testament', label: 'The Testament & The Census', startMs: 45 * MINUTE, endMs: 60 * MINUTE },
];

export const EPOCH_DURATION_MS = 60 * MINUTE;

export function phaseForElapsed(elapsedMs: number): PhaseDef {
  for (const phase of PHASES) {
    if (elapsedMs >= phase.startMs && elapsedMs < phase.endMs) return phase;
  }
  // Past the end is still the Testament — the generation is writing its will.
  return PHASES[PHASES.length - 1] as PhaseDef;
}