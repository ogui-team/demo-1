export class IdPool {
  private free: number[] = []
  private next = 1
  private readonly max: number

  constructor(max = 1 << 30) {
    this.max = max
  }

  acquire(): number {
    if (this.free.length > 0) {
      return this.free.pop()!
    }
    if (this.next > this.max) {
      throw new Error(`IdPool exhausted (max=${this.max})`)
    }
    const id = this.next++
    return id
  }

  release(id: number): void {
    if (id < 1) return
    this.free.push(id)
  }

  /** Reset the pool so ids are re-minted from 1. Used by test harnesses. */
  reset(): void {
    this.free = []
    this.next = 1
  }

  used(): number {
    return this.next - 1 - this.free.length
  }
}









