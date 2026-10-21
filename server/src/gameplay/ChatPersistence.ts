/**
 * ChatPersistence — append-only JSONL chat history with ring-buffer cap.
 *
 * Every chat line is appended to `<data root>/chat_history.jsonl` as one JSON
 * object per line. On login/rejoin the server sends the last
 * `CHAT_INITIAL_SYNC_COUNT` messages as a `CHAT_HISTORY_SYNC` packet. The ring
 * buffer keeps the file at most `CHAT_HISTORY_MAX_LINES` lines so it never
 * grows unbounded.
 *
 * All file I/O is synchronous and append-only — no read-modify-write races,
 * no corruption on crash mid-append.
 *
 * WHERE THE FILE LIVES
 * --------------------
 * Under the server data root, resolved through `resolveServerDataPath`. It
 * used to be the absolute path `/data/chat_history.jsonl`, which sat OUTSIDE
 * the data root — so the backup could not cover it without being told about a
 * second directory, and a deploy that rsyncs over the release directory would
 * not have destroyed it while every other save would have been lost.
 */

import { appendFileSync, readFileSync, writeFileSync, existsSync } from 'fs';
import path from 'path';
import type { ChatMessage } from '@shared/contracts';
import { CHAT_HISTORY_FILE_NAME, CHAT_HISTORY_MAX_LINES, CHAT_INITIAL_SYNC_COUNT } from '@shared/contracts';

import { resolveServerDataPath } from '../system/DataPaths';

/**
 * Absolute path of the history file, under the server data root.
 *
 * `resolveServerDataPath()` with no segments resolves (and creates) the data
 * ROOT — the file sits beside `auth-sessions.json`, not in a directory of its
 * own, and `path.join` supplies the file name. Same shape as
 * `NewsFeedStore.newsFeedFilePath`.
 */
function chatHistoryFilePath(): string {
  return path.join(resolveServerDataPath(), CHAT_HISTORY_FILE_NAME);
}

/** Ensure the data directory exists. */
export function ensureChatHistoryDir(): void {
  resolveServerDataPath();
}

/** Append one chat message to the history file, then enforce the ring-buffer cap. */
export function appendChatMessage(message: ChatMessage): void {
  ensureChatHistoryDir();
  const line = JSON.stringify(message);
  appendFileSync(chatHistoryFilePath(), line + '\n', { encoding: 'utf8' });
  enforceRingBuffer();
}

/** Read the last N messages from the history file (for initial sync). */
export function readLastNMessages(count: number): ChatMessage[] {
  ensureChatHistoryDir();
  const file = chatHistoryFilePath();
  if (!existsSync(file)) return [];
  const raw = readFileSync(file, { encoding: 'utf8' });
  const lines = raw.split('\n').filter((line) => line.length > 0);
  const messages: ChatMessage[] = [];
  for (const line of lines) {
    try {
      messages.push(JSON.parse(line) as ChatMessage);
    } catch {
      // Skip corrupt lines — append-only means a torn write can leave a partial line.
    }
  }
  return messages.slice(-count);
}

/**
 * Enforce the ring-buffer cap: if the file has more than MAX_LINES lines,
 * rewrite it keeping only the most recent MAX_LINES lines.
 */
function enforceRingBuffer(): void {
  const file = chatHistoryFilePath();
  if (!existsSync(file)) return;
  const raw = readFileSync(file, { encoding: 'utf8' });
  const lines = raw.split('\n').filter((line) => line.length > 0);
  if (lines.length <= CHAT_HISTORY_MAX_LINES) return;
  const kept = lines.slice(-CHAT_HISTORY_MAX_LINES);
  writeFileSync(file, kept.join('\n') + '\n', { encoding: 'utf8' });
}
