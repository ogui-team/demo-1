/**
 * Persistent chat & LFG — shared contracts.
 *
 * One mapping: client and server agree on the chat message shape, the channel
 * set, and the history-sync packet. The server owns persistence and channel
 * gating; the client owns rendering and input focus.
 */

export type ChatChannel = 'global' | 'local' | 'lfg' | 'system';

export interface ChatMessage {
  readonly id: string;
  readonly sender: string;
  readonly channel: ChatChannel;
  readonly text: string;
  readonly timestamp: number;
}

export interface ChatMessageSendRequest {
  readonly channel: ChatChannel;
  readonly text: string;
}

export interface ChatHistorySyncPacket {
  readonly type: 'CHAT_HISTORY_SYNC';
  readonly messages: ChatMessage[];
}

/** Packet type sent on login/rejoin with the last N messages. */
export const CHAT_HISTORY_SYNC = 'CHAT_HISTORY_SYNC';

/**
 * Server appends every chat line to this append-only JSONL file.
 *
 * A FILE NAME, not a path. The absolute location is the server's data root
 * (`GAME_DATA_DIR`), and the server resolves it through
 * `resolveServerDataPath` — the same way `NewsFeedStore` does it.
 *
 * It used to be the absolute path `/data/chat_history.jsonl`, which put the
 * file OUTSIDE the data root. That is not a cosmetic difference: a backup
 * that covers the data root could not cover the chat history without being
 * told about a second directory, and a backup that has to be told about a
 * second directory is a backup that will eventually miss it.
 */
export const CHAT_HISTORY_FILE_NAME = 'chat_history.jsonl';

/** Initial sync sends the last N messages on login/rejoin. */
export const CHAT_INITIAL_SYNC_COUNT = 50;

/** Ring buffer cap — never grow the file beyond this many lines. */
export const CHAT_HISTORY_MAX_LINES = 1000;

/** Local / Say channel only reaches players within this radius (metres). */
export const CHAT_LOCAL_RANGE_M = 64;

export function isChatChannel(channel: string): channel is ChatChannel {
  return channel === 'global' || channel === 'local' || channel === 'lfg' || channel === 'system';
}

export function htmlEscape(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
