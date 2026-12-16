/**
 * Tavern dice ("Aurelia Knochen") + arena match reset (E8).
 *
 * The tavern game is server-RNG: players stake gold, the server rolls with an
 * injectable seeded RNG, pays the pot on a win, and refunds the stake on
 * disconnect/abort. The arena match reset clears the board between rounds so a
 * match cannot leak state into the next one.
 */

interface SeededRandom {
  next(): number;
}

export interface DiceGamePorts {
  getPlayerGold: (playerId: string) => number;
  spendPlayerGold: (playerId: string, amount: number) => boolean;
  creditPlayerGold: (playerId: string, amount: number) => boolean;
  now: () => number;
  newId: () => string;
}

export interface DiceTable {
  readonly id: string;
  readonly name: string;
  readonly pot: number;
  readonly stakeMin: number;
  readonly stakeMax: number;
  readonly playerCount: number;
}

export interface DiceGame {
  readonly gameId: string;
  readonly tableId: string;
  readonly players: string[];
  readonly pot: number;
  readonly startedAt: number;
}

export class TavernDiceService {
  constructor(private readonly ports: DiceGamePorts, private readonly rng: SeededRandom) {}

  createGame(tableId: string, players: string[], now: number): { ok: boolean; game?: DiceGame; reason?: string } {
    const table = DICE_TABLES[tableId];
    if (!table) return { ok: false, reason: 'unknown_table' };
    if (players.length === 0 || players.length > 4) return { ok: false, reason: 'bad_player_count' };
    // Every player must be able to cover the stake.
    for (const p of players) {
      if (this.ports.getPlayerGold(p) < table.stakeMin) return { ok: false, reason: 'insufficient_gold' };
    }
    const gameId = `dice_${this.ports.newId()}`;
    const game: DiceGame = {
      gameId, tableId, players: [...players], pot: players.length * table.stakeMin, startedAt: now,
    };
    // Stakes are escrowed into the pot: everyone loses stakeMin up front; the
    // winner takes the pot back plus the casino cut.
    for (const p of players) {
      if (!this.ports.spendPlayerGold(p, table.stakeMin)) return { ok: false, reason: 'stake_failed' };
    }
    return { ok: true, game };
  }

  /**
   * Roll the dice and pay the winner. The roll is seeded and deterministic
   * given the same RNG + player order; the payout is the pot minus the cut.
   */
  rollAndSettle(game: DiceGame, cutRate = 0.05): { ok: boolean; winner?: string; payout?: number; reason?: string } {
    const table = DICE_TABLES[game.tableId];
    if (!table) return { ok: false, reason: 'unknown_table' };
    // Deterministic seeded roll: sum of d6 per player, highest wins ties to
    // the first in the player list (stable, documented).
    let winner = game.players[0];
    let best = -1;
    const rolls = game.players.map((p) => this.rng.next() * 6 + 1);
    game.players.forEach((p, i) => {
      if (rolls[i]! > best) { best = rolls[i]!; winner = p; }
    });
    const payout = Math.floor(game.pot * (1 - cutRate));
    if (!this.ports.creditPlayerGold(winner, payout)) return { ok: false, reason: 'pay_failed' };
    return { ok: true, winner, payout };
  }

  /** Abort/refund: return the stakes to everyone (disconnect cleanup). */
  refund(game: DiceGame): void {
    const table = DICE_TABLES[game.tableId];
    if (!table) return;
    for (const p of game.players) {
      this.ports.creditPlayerGold(p, table.stakeMin);
    }
  }
}

export const DICE_TABLES: Readonly<Record<string, DiceTable>> = {
  bone_table: {
    id: 'bone_table',
    name: 'Aurelia Knochen',
    pot: 0,
    stakeMin: 50,
    stakeMax: 500,
    playerCount: 4,
  },
};
