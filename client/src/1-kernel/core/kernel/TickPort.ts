// Sprint 1 — TickManager cycle break (c6)
export interface TickPort {
  tick(delta: number): number;
  getAccumulator(): number;
}
