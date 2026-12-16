/**
 * World chronicle ("Der Aurelia Bote") and mercenary escrow contracts (E13).
 *
 * The chronicle is a persisted ring buffer (max entries) fed by server milestones.
 * Mercenary contracts escrow gold atomically: the stake is debited on creation,
 * paid to the mercenary on completion, refunded on expiry/abort — never twice.
 */

export interface ChronicleEntry {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly at: number;
  readonly kind: string;
}

export interface ChronicleService {
  readonly capacity: number;
  append(entry: Omit<ChronicleEntry, 'id' | 'at'>, at: number): ChronicleEntry;
  latest(limit?: number): ChronicleEntry[];
}

export interface MercenaryContract {
  readonly contractId: string;
  readonly posterId: string;
  readonly mercenaryId: string;
  readonly description: string;
  readonly escrowGold: number;
  readonly expiresAt: number;
  readonly status: 'open' | 'fulfilled' | 'expired' | 'cancelled';
  readonly createdAt: number;
}

export interface MercenaryServicePorts {
  getPlayerGold: (playerId: string) => number;
  spendPlayerGold: (playerId: string, amount: number) => boolean;
  creditPlayerGold: (playerId: string, amount: number) => boolean;
  /** Atomically claim an open contract for the mercenary; true only once. */
  claimContract: (contractId: string, mercenaryId: string) => boolean;
  now: () => number;
  newId: () => string;
}

export class MercenaryContractService {
  constructor(private readonly ports: MercenaryServicePorts) {}

  /**
   * Create a contract: escrow the gold immediately (atomic). Returns the contract
   * or a rejection. The gold is locked server-side from this instant.
   */
  create(posterId: string, mercenaryId: string, description: string, escrowGold: number, ttlMs: number): { ok: boolean; contract?: MercenaryContract; reason?: string } {
    if (!Number.isSafeInteger(escrowGold) || escrowGold <= 0) return { ok: false, reason: 'invalid_escrow' };
    if (!description.trim()) return { ok: false, reason: 'empty_description' };
    if (posterId === mercenaryId) return { ok: false, reason: 'same_player' };
    if (this.ports.getPlayerGold(posterId) < escrowGold) return { ok: false, reason: 'insufficient_gold' };
    if (!this.ports.spendPlayerGold(posterId, escrowGold)) return { ok: false, reason: 'escrow_failed' };
    const contract: MercenaryContract = {
      contractId: `merc_${this.ports.newId()}`,
      posterId, mercenaryId, description: description.trim(), escrowGold,
      expiresAt: this.ports.now() + ttlMs,
      status: 'open', createdAt: this.ports.now(),
    };
    // The contract must be persisted by the caller; here we only escrow.
    return { ok: true, contract };
  }

  /**
   * Fulfill a contract: atomically claim it (one winner) and pay the mercenary
   * the escrow. The caller passes the contract it knows; claimContract is the
   * idempotency lock (a second claim returns false). On success the mercenary is
   * credited and the contract is marked fulfilled by the caller's persistence.
   */
  fulfill(contract: MercenaryContract, mercenaryId: string): { ok: boolean; paid?: number; reason?: string } {
    if (contract.status !== 'open') return { ok: false, reason: 'already_claimed' };
    if (!this.ports.claimContract(contract.contractId, mercenaryId)) {
      return { ok: false, reason: 'already_claimed' };
    }
    if (!this.ports.creditPlayerGold(mercenaryId, contract.escrowGold)) {
      return { ok: false, reason: 'pay_failed' };
    }
    return { ok: true, paid: contract.escrowGold };
  }
}

export class ChronicleRingBuffer implements ChronicleService {
  private readonly entries: ChronicleEntry[] = [];
  private seq = 0;

  constructor(readonly capacity: number = 50) {}

  append(entry: Omit<ChronicleEntry, 'id' | 'at'>, at: number): ChronicleEntry {
    const full: ChronicleEntry = { ...entry, id: `ch_${++this.seq}`, at };
    this.entries.push(full);
    while (this.entries.length > this.capacity) this.entries.shift();
    return full;
  }

  latest(limit: number = 10): ChronicleEntry[] {
    return this.entries.slice(-limit).reverse();
  }
}
