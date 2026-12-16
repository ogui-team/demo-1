/**
 * Persistent chat & LFG — shared contracts.
 *
 * One mapping: client and server agree on the chat message shape, the channel
 * set, and the history-sync packet. The server owns persistence and channel
 * gating; the client owns rendering and input focus.
 */

export type ChatChannel = 'global' | 'local' | 'lfg' | 'guild' | 'system';

/**
 * The RP proximity channels — a SEPARATE vocabulary from `ChatChannel` above,
 * on purpose. `ChatChannel` is the persistent lobby/history routing (global
 * reaches the room, local reaches 64 m, everything lands in the JSONL file).
 * These six are the in-world speech ranges, decided per line by the server:
 * `whisper` only the person beside you hears, `party`/`raid` follow the group
 * roster, `ooc` is room-wide but marked out-of-character.
 *
 * Mapping onto the wire: `say` rides the existing `local` channel (its range
 * narrows from 64 m to `RP_CHAT_RANGES_M.say` — one range rule, moved here,
 * rather than a second `say` test beside the `local` test). `emote` stays a
 * `ChatMessageKind`, not a channel, for the reason documented there.
 */
export type RPChatChannel = 'say' | 'whisper' | 'shout' | 'party' | 'raid' | 'ooc';

/**
 * Reach of each RP channel in metres. `Infinity` means "not distance-gated":
 * party/raid are roster-gated and ooc is room-gated, and encoding that as a
 * huge number would silently become a distance rule the day someone compares
 * against it. The check is `range === Infinity || dist <= range`.
 */
export const RP_CHAT_RANGES_M: Readonly<Record<RPChatChannel, number>> = {
  whisper: 4,
  say: 25,
  shout: 60,
  party: Number.POSITIVE_INFINITY,
  raid: Number.POSITIVE_INFINITY,
  ooc: Number.POSITIVE_INFINITY,
};

export function isRPChatChannel(channel: string): channel is RPChatChannel {
  return channel === 'say' || channel === 'whisper' || channel === 'shout'
    || channel === 'party' || channel === 'raid' || channel === 'ooc';
}

/**
 * How a line is MEANT TO BE READ, as opposed to who may read it.
 *
 *   `say`   someone said it              — Alice: Hello
 *   `emote` someone did it               — * Alice sits by the fire *
 *
 * WHY THIS IS NOT A CHANNEL
 * -------------------------
 * An emote is LOCAL-RANGE SPEECH: same 64 m, same routing, same history file,
 * same ring buffer. Only the rendering differs, and only the rendering reads
 * this field. Adding an `emote` channel would have put a second copy of the
 * range rule in `broadcastLocal`'s `channel === 'local'` test, and the two
 * copies would disagree the first time one of them was changed.
 *
 * WHY IT IS OPTIONAL
 * ------------------
 * Absent means `say`, and that is not a convenience: every line already written
 * to `chat_history.jsonl` predates this field. A record from before emotes
 * existed has to read as the behaviour it actually had, so the absence is
 * data, not a missing value to be defaulted somewhere downstream.
 */
export type ChatMessageKind = 'say' | 'emote';

export interface ChatMessage {
  readonly id: string;
  readonly senderId: string;
  readonly senderName: string;
  readonly channel: ChatChannel;
  /** The RP channel this line was spoken on, when the server routed it by
   *  range (`say` = 25 m local, `whisper` = 4 m). Absent on legacy lines. */
  readonly rpChannel?: RPChatChannel;
  readonly text: string;
  readonly timestamp: number;
  /** Absent = `say` (see `ChatMessageKind` prose — legacy history lines). */
  readonly kind?: ChatMessageKind;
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

/** The slash command that turns a chat line into an emote. */
export const CHAT_EMOTE_COMMAND = '/me';

/**
 * What a raw chat line turned out to be. THREE outcomes, not two.
 *
 * `not-a-command`  ordinary speech. `/method acting` is a sentence.
 * `emote`          a real action, with the token stripped.
 * `empty-command`  the player typed a command that needs an action and gave it
 *                  none.
 *
 * WHY `empty-command` IS NOT `not-a-command`
 * ------------------------------------------
 * Collapsing it into "not a command" means the raw text `/me` takes the
 * ordinary speech path and is broadcast as the literal line "/me" — an action
 * that vanished plus a stray token in everyone's chat log. Two different
 * failures (unrecognised text, recognised-but-incomplete command) that read the
 * same way is the defect class AGENTS.md §3 calls out; the caller cannot respond
 * differently, so it does not try.
 *
 * The `channel` rule lives here too: an emote is something done in front of the
 * people standing near you, so the command FORCES `local` rather than inheriting
 * the sender's selected channel.
 */
export type ChatCommandParse =
  | { readonly type: 'not-a-command' }
  | { readonly type: 'emote'; readonly action: string }
  | { readonly type: 'empty-command'; readonly command: string };

/**
 * Parse a raw chat input line, or report that it held no action.
 *
 * WHERE THIS RUNS: on the SERVER, inside `ChatSystem.handleChatSend`. The client
 * sends exactly what the player typed on the channel button they had selected,
 * and the server decides that `/me` means "local emote". Parsing on the client
 * would let a client choose its own channel, and a client that chooses its own
 * channel is a client that can put a whisper in global.
 *
 * A command is a WHOLE TOKEN: `/method` and `/message` are ordinary speech, not
 * malformed emotes. That is what stops a player typing `/me` at the start of a
 * sentence from silently losing their channel.
 */
export function parseChatCommand(rawText: string): ChatCommandParse {
  const trimmed = rawText.trim();
  if (!trimmed.toLowerCase().startsWith(CHAT_EMOTE_COMMAND)) return { type: 'not-a-command' };
  const rest = trimmed.slice(CHAT_EMOTE_COMMAND.length);
  // The character after the token must be whitespace (or nothing, handled as an
  // empty command below). `/method` is not an emote.
  if (rest.length > 0 && !/^\s/.test(rest)) return { type: 'not-a-command' };
  const action = rest.trim();
  if (action.length === 0) return { type: 'empty-command', command: CHAT_EMOTE_COMMAND };
  return { type: 'emote', action };
}

export function htmlEscape(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
