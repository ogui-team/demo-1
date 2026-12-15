/**
 * RP interactions — the Fantasy-FiveM wire vocabulary between client intent
 * and server authority: emote state, begging donations, constable actions,
 * campfires and the notice board.
 *
 * Every message here is an INTENT. The server validates distance, vocation,
 * gold and cooldowns before anything happens; the client sends and renders
 * what the server answers. Amounts and durations are constants HERE (one
 * definition) because a price spelled twice — client promise, server charge —
 * is exactly how a "5 gold" bowl becomes a 50-gold dupe.
 */

import type { EmoteId } from './avatar-emote';

/** Set (or clear, with `'none'`) the local player's persistent RP emote. */
export interface RPEmoteSetMessage {
  readonly type: 'RP_EMOTE_SET';
  readonly emoteId: EmoteId;
}

/** The fixed bowl amount. The server re-checks it; the field exists so a future
 *  tiered bowl changes the wire, not the validation code. */
export const RP_BEG_DONATE_GOLD = 5;

/** Donate to a begging player. Server checks: target in beg-emote, in range,
 *  donor balance, per-donor cooldown. Gold moves atomically or not at all. */
export interface RPBegDonateMessage {
  readonly type: 'RP_BEG_DONATE';
  readonly targetSessionPlayerId: string;
  readonly amountGold: number;
}

/** Constable actions against a wanted player. `arrest` cuffs for
 *  `WANTED_ARREST_DURATION_MS`; `ticket` fines `ticketGold` (server clamps). */
export type RPWantedActionKind = 'arrest' | 'ticket';

export interface RPWantedActionMessage {
  readonly type: 'RP_WANTED_ACTION';
  readonly targetSessionPlayerId: string;
  readonly action: RPWantedActionKind;
}

/** How long a placed campfire burns, and the one-per-player cap. */
export const RP_CAMPFIRE_DURATION_MS = 60_000;
export const RP_CAMPFIRE_MAX_PER_PLAYER = 1;

/** Place the placer's (single) campfire at their current position. */
export interface RPCampfirePlaceMessage {
  readonly type: 'RP_CAMPFIRE_PLACE';
}

/** Pilgrim blessing: radius and lifetime of the `/pray` boon. */
export const RP_PILGRIM_BLESSING_RANGE_M = 12;
export const RP_PILGRIM_BLESSING_DURATION_MS = 10 * 60 * 1000;

/** Notice-board text limits — enforced server-side, mirrored here so the
 *  client's input maxlength and the server's refusal agree. */
export const RP_NOTICE_BOARD_MAX_TEXT_LENGTH = 140;
export const RP_NOTICE_BOARD_MAX_ENTRIES = 25;

export interface RPNoticeBoardEntry {
  readonly authorSessionPlayerId: string;
  readonly authorName: string;
  readonly text: string;
  readonly postedAtMs: number;
}

export interface RPNoticeBoardPostMessage {
  readonly type: 'RP_NOTICE_BOARD_POST';
  readonly text: string;
}

export interface RPNoticeBoardListMessage {
  readonly type: 'RP_NOTICE_BOARD_LIST';
}

export type RPClientMessage =
  | RPEmoteSetMessage
  | RPBegDonateMessage
  | RPWantedActionMessage
  | RPCampfirePlaceMessage
  | RPNoticeBoardPostMessage
  | RPNoticeBoardListMessage;
