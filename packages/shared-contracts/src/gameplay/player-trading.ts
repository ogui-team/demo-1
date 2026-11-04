/**
 * Player-to-player trading: trade request / offer / accept flow.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Caravans exist (NPC caravans) but there is no player<->player trade
 * request/offer/accept/claim flow. This module owns the trade state
 * machine and the atomic completion check: both sides must hold what
 * they're offering, and a completed trade applies both inventory deltas
 * or neither.
 *
 * Import-free: no engine, no THREE, no inventory import. The actual
 * inventory lives behind injected `TradePorts` (`hasItems` /
 * `applyDelta`), so the server validates against its authoritative
 * inventory and the client against its local grid, from one shared
 * state machine.
 */

export interface TradeOfferedItem {
  readonly itemId: string;
  /** Positive count. */
  readonly count: number;
}

export type TradeRequestState =
  | 'pending'
  | 'accepted'
  | 'declined'
  | 'completed'
  | 'cancelled';

export interface TradeRequest {
  readonly tradeId: string;
  readonly fromPlayerId: string;
  readonly toPlayerId: string;
  /** What `fromPlayerId` offers to give. */
  readonly offeredItems: readonly TradeOfferedItem[];
  /** What `fromPlayerId` wants in return (what `toPlayerId` gives). */
  readonly requestedItems: readonly TradeOfferedItem[];
  readonly state: TradeRequestState;
}

export interface TradePorts {
  /** True when the player holds at least these items. */
  readonly hasItems: (playerId: string, items: readonly TradeOfferedItem[]) => boolean;
  /**
   * Atomically apply a delta to one player's inventory: positive counts
   * add, negative counts remove. Returns false when it cannot honour the
   * full delta (then nothing is removed for that player).
   */
  readonly applyDelta: (
    playerId: string,
    delta: readonly { readonly itemId: string; readonly count: number }[],
  ) => boolean;
}

export type TradeRejection =
  | 'unknown-trade'
  | 'not-pending'
  | 'self-trade'
  | 'invalid-offer'
  | 'insufficient-items';

export interface TradeActionResult {
  readonly ok: boolean;
  readonly reason?: TradeRejection;
  readonly trade?: TradeRequest;
}

/**
 * The full trade ledger: every trade by id, and a per-player index of
 * their pending trades. One `TradeState` per session/world.
 */
export interface TradeState {
  readonly trades: Map<string, TradeRequest>;
  /** playerId -> tradeIds of pending trades they are a party to. */
  readonly pendingByPlayer: Map<string, Set<string>>;
}

/** Empty trade state. */
export function createTradeState(): TradeState {
  return { trades: new Map(), pendingByPlayer: new Map() };
}

/** The pending trades one player is a party to. */
export function getPending(state: TradeState, playerId: string): readonly TradeRequest[] {
  const ids = state.pendingByPlayer.get(playerId);
  if (!ids) return [];
  const out: TradeRequest[] = [];
  for (const id of ids) {
    const trade = state.trades.get(id);
    if (trade) out.push(trade);
  }
  return out;
}

function registerPending(state: TradeState, playerId: string, tradeId: string): TradeState {
  const ids = state.pendingByPlayer.get(playerId);
  const nextIds = ids ? new Set<string>(ids) : new Set<string>();
  nextIds.add(tradeId);
  const nextPendingByPlayer = new Map(state.pendingByPlayer);
  nextPendingByPlayer.set(playerId, nextIds);
  return { ...state, pendingByPlayer: nextPendingByPlayer };
}

function unregisterPending(state: TradeState, playerId: string, tradeId: string): TradeState {
  const ids = state.pendingByPlayer.get(playerId);
  if (!ids) return state;
  const remaining = new Set<string>(ids);
  remaining.delete(tradeId);
  const nextPendingByPlayer = new Map(state.pendingByPlayer);
  if (remaining.size === 0) nextPendingByPlayer.delete(playerId);
  else nextPendingByPlayer.set(playerId, remaining);
  return { ...state, pendingByPlayer: nextPendingByPlayer };
}

function totalCount(items: readonly TradeOfferedItem[]): number {
  return items.reduce((sum, item) => sum + item.count, 0);
}

/** Create a pending trade offer. A duplicate tradeId is refused. */
export function createTrade(
  state: TradeState,
  tradeId: string,
  fromPlayerId: string,
  toPlayerId: string,
  offeredItems: readonly TradeOfferedItem[],
  requestedItems: readonly TradeOfferedItem[],
): { result: TradeActionResult; nextState: TradeState } {
  if (fromPlayerId === toPlayerId) {
    return { result: { ok: false, reason: 'self-trade' }, nextState: state };
  }
  if (totalCount(offeredItems) === 0 && totalCount(requestedItems) === 0) {
    return { result: { ok: false, reason: 'invalid-offer' }, nextState: state };
  }
  for (const item of [...offeredItems, ...requestedItems]) {
    if (!Number.isFinite(item.count) || item.count <= 0 || Math.floor(item.count) !== item.count) {
      return { result: { ok: false, reason: 'invalid-offer' }, nextState: state };
    }
  }
  if (state.trades.has(tradeId)) {
    return { result: { ok: false, reason: 'unknown-trade' }, nextState: state };
  }

  const trade: TradeRequest = {
    tradeId,
    fromPlayerId,
    toPlayerId,
    offeredItems: [...offeredItems],
    requestedItems: [...requestedItems],
    state: 'pending',
  };
  let next = state;
  next = registerPending(next, fromPlayerId, tradeId);
  next = registerPending(next, toPlayerId, tradeId);
  const nextTrades = new Map(next.trades);
  nextTrades.set(tradeId, trade);
  const nextState: TradeState = { ...next, trades: nextTrades };
  return { result: { ok: true, trade }, nextState };
}

/** Accept a pending trade: both sides must hold what they offer, then both deltas apply or neither. */
export function acceptTrade(
  state: TradeState,
  tradeId: string,
  ports: TradePorts,
): { result: TradeActionResult; nextState: TradeState } {
  const trade = state.trades.get(tradeId);
  if (!trade) return { result: { ok: false, reason: 'unknown-trade' }, nextState: state };
  if (trade.state !== 'pending') {
    return { result: { ok: false, reason: 'not-pending', trade }, nextState: state };
  }

  // Both sides must hold what they are offering, before anything moves.
  if (!ports.hasItems(trade.fromPlayerId, trade.offeredItems)) {
    return { result: { ok: false, reason: 'insufficient-items', trade }, nextState: state };
  }
  if (!ports.hasItems(trade.toPlayerId, trade.requestedItems)) {
    return { result: { ok: false, reason: 'insufficient-items', trade }, nextState: state };
  }

  // Atomic: remove what each side offers, add what each side receives.
  const fromOut: { readonly itemId: string; readonly count: number }[] = [];
  const toOut: { readonly itemId: string; readonly count: number }[] = [];
  for (const item of trade.offeredItems) fromOut.push({ itemId: item.itemId, count: -item.count });
  for (const item of trade.requestedItems) toOut.push({ itemId: item.itemId, count: -item.count });
  for (const item of trade.requestedItems) fromOut.push({ itemId: item.itemId, count: item.count });
  for (const item of trade.offeredItems) toOut.push({ itemId: item.itemId, count: item.count });

  if (!ports.applyDelta(trade.fromPlayerId, fromOut)) {
    return { result: { ok: false, reason: 'insufficient-items', trade }, nextState: state };
  }
  if (!ports.applyDelta(trade.toPlayerId, toOut)) {
    // Roll back from's side so the trade applies to both or neither.
    const fromBack: { readonly itemId: string; readonly count: number }[] = [];
    for (const item of fromOut) fromBack.push({ itemId: item.itemId, count: -item.count });
    ports.applyDelta(trade.fromPlayerId, fromBack);
    return { result: { ok: false, reason: 'insufficient-items', trade }, nextState: state };
  }

  const completed: TradeRequest = { ...trade, state: 'completed' };
  let next = state;
  next = unregisterPending(next, trade.fromPlayerId, tradeId);
  next = unregisterPending(next, trade.toPlayerId, tradeId);
  const nextTrades = new Map(next.trades);
  nextTrades.set(tradeId, completed);
  const nextState: TradeState = { ...next, trades: nextTrades };
  return { result: { ok: true, trade: completed }, nextState };
}

/** Decline a pending trade. Either party may decline. */
export function declineTrade(
  state: TradeState,
  tradeId: string,
): { result: TradeActionResult; nextState: TradeState } {
  return closeTrade(state, tradeId, 'declined');
}

/** Cancel a pending trade. Either party may cancel. */
export function cancelTrade(
  state: TradeState,
  tradeId: string,
): { result: TradeActionResult; nextState: TradeState } {
  return closeTrade(state, tradeId, 'cancelled');
}

function closeTrade(
  state: TradeState,
  tradeId: string,
  nextStateValue: TradeRequestState,
): { result: TradeActionResult; nextState: TradeState } {
  const trade = state.trades.get(tradeId);
  if (!trade) return { result: { ok: false, reason: 'unknown-trade' }, nextState: state };
  if (trade.state !== 'pending') {
    return { result: { ok: false, reason: 'not-pending', trade }, nextState: state };
  }
  const closed: TradeRequest = { ...trade, state: nextStateValue };
  let next = unregisterPending(state, trade.fromPlayerId, tradeId);
  next = unregisterPending(next, trade.toPlayerId, tradeId);
  const nextTrades = new Map(next.trades);
  nextTrades.set(tradeId, closed);
  return {
    result: { ok: true, trade: closed },
    nextState: { ...next, trades: nextTrades },
  };
}
