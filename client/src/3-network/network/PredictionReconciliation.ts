export const FIXED_DELTA = 1 / 60;

export class FixedTimestepAccumulator {
  accumulator = 0
  fixedDelta: number
  constructor(fixedDelta = FIXED_DELTA) { this.fixedDelta = fixedDelta }
  step(renderDelta: number, simulate: (dt: number) => void): number {
    this.accumulator += renderDelta
    let ticks = 0
    while (this.accumulator >= this.fixedDelta - 1e-9) {
      simulate(this.fixedDelta)
      this.accumulator -= this.fixedDelta
      ticks += 1
      if (ticks > 1000) break
    }
    return ticks
  }
  reset() { this.accumulator = 0 }
}

export interface PredictedState { x: number; y: number; z: number; tick: number }
export interface AuthoritativeState { x: number; y: number; z: number; tick: number }

export function reconcilePrediction(predicted: PredictedState, authoritative: AuthoritativeState): { corrected: boolean; state: PredictedState } {
  const dx = predicted.x - authoritative.x
  const dy = predicted.y - authoritative.y
  const dz = predicted.z - authoritative.z
  const dist = Math.sqrt(dx*dx+dy*dy+dz*dz)
  const corrected = dist > 0.001
  const state = corrected ? { ...authoritative } : predicted
  return { corrected, state }
}

export interface InputSample { tick: number; dx: number; dy: number }

export class PredictionReconciliation {
  accumulator = new FixedTimestepAccumulator()
  unacked: InputSample[] = []
  latencyMs = 0
  private state: PredictedState = { x: 0, y: 0, z: 0, tick: 0 }

  setLatency(ms: number) { this.latencyMs = ms }

  pushInput(input: InputSample) { this.unacked.push(input) }

  predict(input: InputSample, apply: (s: PredictedState, i: InputSample) => void) {
    apply(this.state, input)
    this.pushInput(input)
    return { ...this.state }
  }

  reconcile(authoritative: AuthoritativeState, apply: (s: PredictedState, i: InputSample) => void): { corrected: boolean; replayed: number } {
    // drop acked inputs
    this.unacked = this.unacked.filter((i) => i.tick > authoritative.tick)
    // reset to authoritative
    this.state = { x: authoritative.x, y: authoritative.y, z: authoritative.z, tick: authoritative.tick }
    // replay unacked
    let replayed = 0
    for (const input of this.unacked) {
      apply(this.state, input)
      replayed += 1
    }
    const { corrected } = reconcilePrediction(this.state, authoritative)
    return { corrected: this.unacked.length > 0 ? true : corrected, replayed }
  }

  getState(): PredictedState { return { ...this.state } }
}
