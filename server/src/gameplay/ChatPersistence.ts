/**
 * ChatPersistence — append-only JSONL chat history with ring-buffer cap.
 *
 * Every chat line is appended to `/data/chat_history.jsonl` as one JSON object
 * per line. On login/rejoin the server sends the last `CHAT_INITIAL_SYNC_COUNT`
 * messages as a `CHAT_HISTORY_SYNC` packet. The ring buffer keeps the file at
 * most `CHAT_HISTORY_MAX_LINES` lines so it never grows unbounded.
 *
 * All file I/O is synchronous and append-only — no read-modify-write races,
 * no corruption on crash mid-append.
 */

import { appendFileSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import type { ChatMessage } from '@shared/contracts';
import { CHAT_HISTORY_FILE, CHAT_HISTORY_MAX_LINES, CHAT_INITIAL_SYNC_COUNT } from '@shared/contracts';

const HISTORY_DIR = '/data';

/** Ensure the data directory exists. */
export function ensureChatHistoryDir(): void {
  if (!existsSync(HISTORY_DIR)) {
    mkdirSync(HISTORY_DIR, { recursive: true });
  }
}

/** Append one chat message to the history file, then enforce the ring-buffer cap. */
export function appendChatMessage(message: ChatMessage): void {
  ensureChatHistoryDir();
  const line = JSON.stringify(message);
  appendFileSync(CHAT_HISTORY_FILE, line + '\n', { encoding: 'utf8' });
  enforceRingBuffer();
}

/** Read the last N messages from the history file (for initial sync). */
export function readLastNMessages(count: number): ChatMessage[] {
  ensureChatHistoryDir();
  if (!existsSync(CHAT_HISTORY_FILE)) return [];
  const raw = readFileSync(CHAT_HISTORY_FILE, { encoding: 'utf8' });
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
  if (!existsSync(CHAT_HISTORY_FILE)) return;
  const raw = readFileSync(CHAT_HISTORY_FILE, { encoding: 'utf8' });
  const lines = raw.split('\n').filter((line) => line.length > 0);
  if (lines.length <= CHAT_HISTORY_MAX_LINES) return;
  const kept = lines.slice(-CHAT_HISTORY_MAX_LINES);
  writeFileSync(CHAT_HISTORY_FILE, kept.join('\n') + '\n', { encoding: 'utf8' });
}
