/**
 * download.mjs — the source-pluggable download layer for the CC0 import pipeline.
 *
 * THREE THINGS LIVE HERE, and nothing else:
 *
 *   1. The `SourceAdapter` contract every source file implements.
 *   2. Small, honest HTTP helpers (no silent `catch {}` — a failed request
 *      throws with the status and URL, because a swallowed download error is
 *      the "black-hole classifier" shape from AGENTS.md §3 wearing a network hat).
 *   3. `Store` — an on-disk cache + per-source cursor + provenance log, so a
 *      bulk import that spans hours is resumable and reproducible.
 *
 * WHY A CACHE AND A CURSOR
 * ------------------------
 * CC0 bulk is tens of GB and hours of signed-URL churn. The cache keys a raw
 * download by its content hash, so re-running the pipeline after a `--limit`
 * change does not re-download what is already on disk; the cursor records how
 * far each source was enumerated, so `--limit` is "the next N", not "the first
 * N" on every run.
 *
 * This module is OUTSIDE `client/src` on purpose: `validate:architecture` never
 * scans `scripts/`, so the pipeline may use Node built-ins and devDeps freely.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Repo root, resolved from this file's location (`scripts/cc0-import/`). */
export const REPO_ROOT = path.resolve(__dirname, '..', '..');

/** Where the pipeline keeps its cache, cursors and provenance log. Git-ignored. */
export const CACHE_DIR = path.join(__dirname, '.cache');

/** Where converted per-prop `.glb` bodies are written (served by webpack). */
export const MODELS_DIR = path.join(REPO_ROOT, 'client', 'public', 'assets', 'models');

/** Where the generated manifest + registry + overrides land. */
export const PROPS_DIR = path.join(REPO_ROOT, 'client', 'src', 'assets', 'props');

/* ------------------------------------------------------------------ *
 * SourceAdapter contract
 * ------------------------------------------------------------------ */

/**
 * @typedef {Object} SourceItem
 * @property {string} id       Stable id within the source (used for the slug).
 * @property {string} name     Human label.
 * @property {string} sourceUrl The page/API URL this item came from (provenance).
 * @property {string} license  SPDX-ish license id; MUST be CC0-family to pass the gate.
 * @property {boolean} [aiGenerated] Whether the source declares the asset AI-made.
 * @property {Record<string, unknown>} [meta] Free-form per-item hints (e.g. a
 *   direct download URL the adapter already resolved).
 */

/**
 * A source adapter. Two methods, both async:
 *
 *   list(cursor)        -> { items: SourceItem[], next: number }
 *     Enumerate from `cursor` (an opaque, source-defined offset). `next` is the
 *     cursor to resume from; return the same value when the source is exhausted.
 *
 *   fetchAsset(item)    -> { buffer: Buffer, filename: string, meta: object }
 *     Resolve the item to raw bytes (a `.glb`, or a ZIP the converter unpacks)
 *     plus provenance. THROWS on failure — never returns null, so a dead source
 *     is observable rather than silently empty.
 *
 * @typedef {Object} SourceAdapter
 * @property {string} id
 * @property {(cursor: number) => Promise<{ items: SourceItem[], next: number }>} list
 * @property {(item: SourceItem) => Promise<{ buffer: Buffer, filename: string, meta: Record<string, unknown> }>} fetchAsset
 */

/* ------------------------------------------------------------------ *
 * HTTP helpers
 * ------------------------------------------------------------------ */

/**
 * GET a URL and return the parsed JSON body.
 *
 * `historyApiFallback` is a dev-server concern, not a Node one, but the same
 * discipline applies: a 200 with `text/html` is NOT a JSON API answer, so we
 * refuse to parse it and say so. A bare `catch {}` around `JSON.parse` is the
 * exact shape that turns "the CDN returned an error page" into "no models".
 */
export async function fetchJson(url, { headers = {}, timeoutMs = 60000 } = {}) {
  const response = await fetchWithRetry(url, { headers, timeoutMs });
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json') && !contentType.includes('text/json')) {
    const text = await response.text();
    throw new Error(
      `fetchJson: ${url} returned content-type "${contentType}" (not JSON). ` +
        `First 120 chars: ${JSON.stringify(text.slice(0, 120))}`,
    );
  }
  return response.json();
}

/**
 * GET a URL and return the body as text.
 *
 * For HTML pages (poly.pizza model/bundle pages) where the markup itself is the
 * data. Distinct from `fetchBuffer`, which REFUSES text/html because for a binary
 * download an HTML 200 means "the SPA answered a missing path" — but for a page
 * scrape the HTML is exactly what we want.
 */
export async function fetchText(url, { headers = {}, timeoutMs = 60000 } = {}) {
  const response = await fetchWithRetry(url, { headers, timeoutMs });
  return response.text();
}

/**
 * GET a URL and return the raw bytes.
 *
 * A 200 `text/html` here means "the SPA answered a missing path with index.html"
 * — the same trap `GltfModelCache` documents. We surface it instead of handing
 * the caller HTML bytes that fail to parse as a GLB three layers later.
 */
export async function fetchBuffer(url, { headers = {}, timeoutMs = 120000 } = {}) {
  const response = await fetchWithRetry(url, { headers, timeoutMs });
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('text/html')) {
    throw new Error(`fetchBuffer: ${url} returned text/html (missing file or auth wall), not a binary.`);
  }
  const arrayBuffer = await response.arrayBuffer();
  return Buffer.from(arrayBuffer);
}

/**
 * fetch with bounded exponential backoff.
 *
 * 300 s signed URLs and rate limits make a single-shot fetch wrong: the honest
 * response to a 429/5xx is to wait and retry a fixed number of times, then
 * throw with the last status. The retry count is small on purpose — a bulk run
 * that hangs forever on one asset is worse than one that fails loudly.
 */
export async function fetchWithRetry(url, { headers = {}, timeoutMs = 120000, retries = 3 } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { headers, signal: controller.signal });
      if (response.ok) return response;
      // Retry only on transient statuses; a 404 is a permanent answer.
      if (response.status === 404 || response.status === 403) {
        throw new Error(`fetch: ${url} -> HTTP ${response.status} (permanent)`);
      }
      lastError = new Error(`fetch: ${url} -> HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    } finally {
      clearTimeout(timer);
    }
    if (attempt < retries) {
      const backoffMs = 500 * 2 ** attempt;
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
    }
  }
  throw lastError ?? new Error(`fetch: ${url} failed`);
}

/* ------------------------------------------------------------------ *
 * Store — cache + cursor + provenance
 * ------------------------------------------------------------------ */

/**
 * A tiny on-disk store. Three JSON files under `.cache/`:
 *
 *   hashes.json    contentHash -> { file, bytes }      (the raw-download cache index)
 *   cursors.json   sourceId   -> number                 (enumeration progress)
 *   provenance.jsonl  one JSON line per asset decided on (the audit log)
 *
 * The raw bytes live in `.cache/blobs/<hash>.<ext>`. A content hash is the
 * dedupe key the plan asks for: two URLs serving the same bytes collapse to one
 * cache entry, and a re-run never re-downloads.
 */
export class Store {
  constructor(baseDir = CACHE_DIR) {
    this.baseDir = baseDir;
    this.blobsDir = path.join(baseDir, 'blobs');
    this.hashesPath = path.join(baseDir, 'hashes.json');
    this.cursorsPath = path.join(baseDir, 'cursors.json');
    this.provenancePath = path.join(baseDir, 'provenance.jsonl');
    fs.mkdirSync(this.blobsDir, { recursive: true });
    this.hashes = readJson(this.hashesPath, {});
    this.cursors = readJson(this.cursorsPath, {});
  }

  /** Write raw bytes to the cache, keyed by content hash. Returns the hash. */
  putBlob(buffer, extension) {
    const hash = crypto.createHash('sha256').update(buffer).digest('hex');
    const file = path.join(this.blobsDir, `${hash}${extension}`);
    if (!fs.existsSync(file)) fs.writeFileSync(file, buffer);
    this.hashes[hash] = { file, bytes: buffer.length };
    return hash;
  }

  /** Read a cached blob by hash, or null. */
  getBlob(hash) {
    const entry = this.hashes[hash];
    if (!entry || !fs.existsSync(entry.file)) return null;
    return fs.readFileSync(entry.file);
  }

  getCursor(sourceId) {
    return this.cursors[sourceId] ?? 0;
  }

  setCursor(sourceId, value) {
    this.cursors[sourceId] = value;
    writeJson(this.cursorsPath, this.cursors);
  }

  /** Append one provenance line (the license/decision audit trail). */
  logProvenance(record) {
    fs.appendFileSync(this.provenancePath, `${JSON.stringify(record)}\n`);
  }

  save() {
    writeJson(this.hashesPath, this.hashes);
    writeJson(this.cursorsPath, this.cursors);
  }
}

/* ------------------------------------------------------------------ *
 * small fs helpers
 * ------------------------------------------------------------------ */

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** Slugify a label into a `node[0].name`-safe token (lower snake case). */
export function slugify(label) {
  return String(label)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_{2,}/g, '_');
}