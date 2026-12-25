#!/usr/bin/env node
/**
 * scripts/agent-board.mjs — the durable, append-only agent board.
 *
 * WHAT THIS IS
 * ------------
 * The runtime board (`board_post` / `board_read`) lives outside the repo and is
 * session-scoped: its contents vanish when the session ends. This script is the
 * bridge that persists board activity INTO the repository so it survives
 * session boundaries, worktree merges and CI runs.
 *
 * THE ONE DESIGN RULE (why this file exists)
 * ------------------------------------------
 * The store is APPEND-ONLY. Nothing is ever rewritten, reordered or deleted.
 * "Clearing the board" is expressed by appending a CLEAR boundary entry, never
 * by touching previous entries — so no agent's post can be silently undone by
 * a later pass, which is exactly the failure shape AGENTS.md §3 guards against
 * ("the builder did the right thing, a later pass silently undid it").
 *
 * FILE FORMAT
 * -----------
 * One JSON object per line (JSONL), default path `docs/agent-board.jsonl`:
 *   {"id":"post_...","author":"ses_...","kind":"INFO","message":"...","timestamp":"2026-...Z"}
 * kind is INFO | ASK | RESULT | HOLD | VETO (matching the runtime board's post
 * types) plus CLEAR (a boundary marker, NOT a post kind).
 *
 * OPEN vs CLEARED is DERIVED, not stored: entries after the newest CLEAR are
 * open, entries before it are cleared. A per-entry status field would invite
 * mutation; a boundary keeps every line immutable forever.
 *
 * USAGE
 * -----
 *   node scripts/agent-board.mjs append --author main --kind INFO --message "..."
 *   node scripts/agent-board.mjs list [--open|--cleared]
 *   node scripts/agent-board.mjs clear [--note "..."]
 *   node scripts/agent-board.mjs clear --file /some/path.jsonl   (temp/demo store)
 */

import fs from 'fs';
import path from 'path';

const DEFAULT_FILE = path.join(process.cwd(), 'docs', 'agent-board.jsonl');
const VALID_KINDS = new Set(['INFO', 'ASK', 'RESULT', 'HOLD', 'VETO']);

function parseFlags(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const name = token.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      out[name] = next;
      i++;
    } else {
      out[name] = true;
    }
  }
  return out;
}

function resolveFile(flags) {
  return flags.file ? path.resolve(flags.file) : DEFAULT_FILE;
}

function ensureStore(filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, '');
}

/** The ONLY write path. Appends one JSON line. Never rewrites, never truncates. */
function appendLine(filePath, entry) {
  ensureStore(filePath);
  fs.appendFileSync(filePath, JSON.stringify(entry) + '\n');
}

/** Parse every line, skipping blank lines and malformed JSON.
 *  Only objects that look like board entries (id + kind) are kept, so a bad
 *  line never poisons the rest of the store.
 */
function readEntries(filePath) {
  ensureStore(filePath);
  if (fs.statSync(filePath).size === 0) return [];
  return fs.readFileSync(filePath, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .flatMap((line) => {
      let obj;
      try { obj = JSON.parse(line); } catch { return []; }
      if (!obj || typeof obj !== 'object' || !obj.id || !obj.kind) return [];
      return [obj];
    });
}

/** Index of the newest CLEAR entry, or -1 if the board was never cleared. */
function lastClearIndex(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].kind === 'CLEAR') return i;
  }
  return -1;
}

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function cmdAppend(flags) {
  const kind = String(flags.kind ?? '').toUpperCase();
  if (!VALID_KINDS.has(kind)) {
    console.error(`Error: --kind must be one of ${[...VALID_KINDS].join('|')} (got '${flags.kind ?? ''}').`);
    console.error('Use "clear" to mark the board handled — CLEAR is a boundary, not a post kind.');
    process.exit(1);
  }
  const message = String(flags.message ?? '');
  if (!message) {
    console.error('Error: --message is required.');
    process.exit(1);
  }

  const entry = {
    id: newId('post'),
    author: String(flags.author ?? 'unknown'),
    kind,
    message,
    timestamp: new Date().toISOString(),
  };
  const filePath = resolveFile(flags);
  appendLine(filePath, entry);
  console.log(`appended [${kind}] ${entry.id} by ${entry.author} -> ${path.relative(process.cwd(), filePath)}`);
}

function cmdList(flags) {
  const filePath = resolveFile(flags);
  const entries = readEntries(filePath);
  const clearIdx = lastClearIndex(entries);
  const openStart = clearIdx + 1;

  const visible = entries.map((entry, i) => ({ ...entry, open: i >= openStart }))
    .filter((e) => (flags.open ? e.open : flags.cleared ? !e.open : true));

  if (visible.length === 0) {
    console.log('(board empty — no matching entries)');
    return;
  }

  for (const e of visible) {
    if (e.kind === 'CLEAR') {
      console.log(`── CLEAR @ ${e.timestamp}${e.message ? ` — ${e.message}` : ''} ──`);
      continue;
    }
    const state = e.open ? 'OPEN    ' : 'cleared ';
    console.log(`[${state}] [${e.kind}] ${e.author} @ ${e.timestamp}`);
    for (const line of String(e.message).split('\n')) {
      console.log(`            ${line}`);
    }
  }

  const openCount = entries.length - openStart;
  console.log(`\n${entries.length} entry(ies), ${openCount} open (after newest CLEAR), ${entries.length - openCount} cleared.`);
}

function cmdClear(flags) {
  const entry = {
    id: newId('clear'),
    author: String(flags.author ?? 'system'),
    kind: 'CLEAR',
    message: String(flags.note ?? 'board cleared'),
    timestamp: new Date().toISOString(),
  };
  const filePath = resolveFile(flags);
  appendLine(filePath, entry);
  console.log(`appended CLEAR boundary ${entry.id} -> ${path.relative(process.cwd(), filePath)}`);
  console.log('Nothing was rewritten — every earlier entry stays exactly as posted.');
}

function printUsage(exitCode) {
  console.log(`Usage: node scripts/agent-board.mjs <command> [flags]

Commands:
  append   --author <name> --kind INFO|ASK|RESULT|HOLD|VETO --message <text> [--file <path>]
  list     [--open | --cleared] [--file <path>]
  clear    [--note <text>] [--author <name>] [--file <path>]

Default store: docs/agent-board.jsonl (append-only; nothing is ever overwritten).`);
  process.exit(exitCode);
}

const [command, ...rest] = process.argv.slice(2);
const flags = parseFlags(rest);

switch (command) {
  case 'append':
    cmdAppend(flags);
    break;
  case 'list':
    cmdList(flags);
    break;
  case 'clear':
    cmdClear(flags);
    break;
  case undefined:
  case 'help':
  case '--help':
  case '-h':
    printUsage(0);
    break;
  default:
    console.error(`Unknown command: '${command}'`);
    printUsage(1);
}
