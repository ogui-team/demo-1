/**
 * 2-systems/gameplay/systems/simulation/CellularAutomaton.ts
 * Seeded cellular automaton step — fire spread with deterministic replays.
 *
 * Used by: Spread Fire (q2_spread_fire) — fire spread is a seeded CA step.
 *
 * A 2D grid of cells, each in a state (empty/burning/burnt). Each step applies
 * CA rules: burning cells spread to neighbours with a probability, then burn out.
 * Seeded RNG makes replays deterministic.
 */

export interface CellularAutomatonConfig {
  width: number;
  height: number;
  /** Probability [0,1] that a burning cell spreads to a neighbour per step. */
  spreadProbability: number;
  /** Steps a cell stays burning before burning out. */
  burnDuration: number;
}

export const DEFAULT_CELLULAR_AUTOMATON_CONFIG: CellularAutomatonConfig = {
  width: 16,
  height: 16,
  spreadProbability: 0.4,
  burnDuration: 3,
};

export type CellState = 'empty' | 'burning' | 'burnt';

export interface CellularAutomatonState {
  grid: CellState[];
  burnTimers: number[];
}

export class CellularAutomaton {
  private readonly config: Required<CellularAutomatonConfig>;
  private grid: CellState[];
  private burnTimers: number[];
  private seed: number;

  constructor(config: CellularAutomatonConfig = DEFAULT_CELLULAR_AUTOMATON_CONFIG, seed = 12345) {
    this.config = { ...DEFAULT_CELLULAR_AUTOMATON_CONFIG, ...config };
    this.seed = seed;
    this.grid = new Array(this.config.width * this.config.height).fill('empty');
    this.burnTimers = new Array(this.config.width * this.config.height).fill(0);
  }

  /** Seeded random [0,1). */
  private random(): number {
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    return (this.seed >>> 0) / 0xffffffff;
  }

  getIndex(x: number, y: number): number | null {
    if (x < 0 || x >= this.config.width || y < 0 || y >= this.config.height) return null;
    return y * this.config.width + x;
  }

  getState(x: number, y: number): CellState | null {
    const idx = this.getIndex(x, y);
    if (idx === null) return null;
    return this.grid[idx];
  }

  setState(x: number, y: number, state: CellState): boolean {
    const idx = this.getIndex(x, y);
    if (idx === null) return false;
    this.grid[idx] = state;
    if (state === 'burning') this.burnTimers[idx] = this.config.burnDuration;
    return true;
  }

  /** Start a fire at a cell. */
  ignite(x: number, y: number): boolean {
    return this.setState(x, y, 'burning');
  }

  /** Advance one CA step. Returns the set of cells that changed state. */
  step(): { x: number; y: number; state: CellState }[] {
    const changes: { x: number; y: number; state: CellState }[] = [];
    const next = [...this.grid];
    const nextTimers = [...this.burnTimers];

    for (let y = 0; y < this.config.height; y++) {
      for (let x = 0; x < this.config.width; x++) {
        const idx = y * this.config.width + x;
        const state = this.grid[idx];

        if (state === 'burning') {
          // Decrement burn timer
          nextTimers[idx]--;
          if (nextTimers[idx] <= 0) {
            next[idx] = 'burnt';
            changes.push({ x, y, state: 'burnt' });
          }

          // Spread to neighbours
          const neighbours = [
            [x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1],
          ];
          for (const [nx, ny] of neighbours) {
            const nIdx = this.getIndex(nx, ny);
            if (nIdx !== null && this.grid[nIdx] === 'empty' && this.random() < this.config.spreadProbability) {
              next[nIdx] = 'burning';
              nextTimers[nIdx] = this.config.burnDuration;
              changes.push({ x: nx, y: ny, state: 'burning' });
            }
          }
        }
      }
    }

    this.grid = next;
    this.burnTimers = nextTimers;
    return changes;
  }

  getGrid(): CellState[] {
    return [...this.grid];
  }

  reset(): void {
    this.grid = new Array(this.config.width * this.config.height).fill('empty');
    this.burnTimers = new Array(this.config.width * this.config.height).fill(0);
  }
}
