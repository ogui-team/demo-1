/**
 * WHAT THE SERVER SAYS ABOUT ITSELF
 * ==================================
 *
 * Two endpoints, two very different kinds of evidence:
 *
 *   · `/status`  — the server's own JSON diagnostics. It exists today, it is
 *                  unauthenticated, and it carries the session's tick rate, the mob
 *                  population, the pack sender's bytes per second and the snapshot
 *                  byte counters.
 *   · `/metrics` — the Prometheus-text route. It is being built by another worker on
 *                  another branch, so the harness SCRAPES IT IF IT EXISTS and does not
 *                  require it. When it is missing, the harness says so and measures
 *                  what it can measure from the wire instead.
 *
 * THE PROMETHEUS SCRAPER, AND WHY IT IS SHAPED THE WAY IT IS
 * ---------------------------------------------------------
 * A metric-name predicate has to state the shape it matches, because a predicate that
 * quietly matches nothing is a guard that passes on any input. `findTickDurationMetrics`
 * therefore takes a NAME, not a text blob, and it reports:
 *
 *   · every metric whose name contains "tick" AND one of the duration words,
 *   · how many metrics the body carried in total (so a reader can tell "no tick
 *     metric" from "an empty body"),
 *   · the names it found.
 *
 * A body that parses to zero metrics is reported as an EMPTY body, not as "no tick
 * metric" — the two are different failures and only one of them is a missing route.
 *
 * THE SEMANTICS ARE NOT GUESSED
 * ------------------------------
 * A Prometheus metric named `..._tick_duration_ms` could be a gauge holding the last
 * value, a summary with `quantile` labels, or a histogram with `le` buckets. The
 * scraper handles all three and SAYS which one it found. It never presents a gauge as
 * a p95, because a reader who is told "p95 = 4.2 ms" and is actually looking at "the
 * last tick took 4.2 ms" will put the wrong number in a capacity document.
 */

import { bytesPerSecond } from './stats.mjs';

/**
 * Fetch a URL and return its text, or a structured failure.
 *
 * @param {string} url
 * @returns {Promise<{ok: boolean, status: number|null, text: string|null, contentType: string|null, reason: string|null}>}
 */
export async function fetchText(url) {
  try {
    const response = await fetch(url, { headers: { accept: 'text/plain' } });
    const text = await response.text();
    return {
      ok: response.ok,
      status: response.status,
      text,
      contentType: response.headers.get('content-type'),
      reason: response.ok ? null : `HTTP ${response.status}`,
    };
  } catch (error) {
    return { ok: false, status: null, text: null, contentType: null, reason: error.message };
  }
}

/**
 * Fetch a URL and parse it as JSON.
 *
 * @param {string} url
 * @returns {Promise<{ok: boolean, status: number|null, body: object|null, reason: string|null}>}
 */
export async function fetchJson(url) {
  try {
    const response = await fetch(url, { headers: { accept: 'application/json' } });
    const text = await response.text();
    if (!response.ok) {
      return { ok: false, status: response.status, body: null, reason: `HTTP ${response.status}` };
    }
    try {
      return { ok: true, status: response.status, body: JSON.parse(text), reason: null };
    } catch (error) {
      return { ok: false, status: response.status, body: null, reason: `not JSON: ${error.message}` };
    }
  } catch (error) {
    return { ok: false, status: null, body: null, reason: error.message };
  }
}

/**
 * Parse Prometheus text exposition into samples.
 *
 * @param {string} text
 * @returns {Map<string, Array<{labels: Record<string, string>, value: number}>>}
 */
export function parsePrometheusText(text) {
  const samples = new Map();
  if (typeof text !== 'string' || text.trim().length === 0) return samples;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const match = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{(.*)\})?\s+([^\s]+)(\s+\d+)?$/.exec(line);
    if (!match) continue;
    const [, name, , labelText, valueText] = match;
    const value = Number(valueText);
    if (!Number.isFinite(value)) continue;
    const labels = parseLabels(labelText);
    const list = samples.get(name) ?? [];
    list.push({ labels, value });
    samples.set(name, list);
  }
  return samples;
}

/**
 * Parse a Prometheus label set.
 *
 * @param {string|undefined} labelText
 * @returns {Record<string, string>}
 */
export function parseLabels(labelText) {
  const labels = {};
  if (typeof labelText !== 'string' || labelText.length === 0) return labels;
  const pattern = /([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g;
  let match = pattern.exec(labelText);
  while (match) {
    labels[match[1]] = match[2].replace(/\\"/g, '"').replace(/\\\\/g, '\\').replace(/\\n/g, '\n');
    match = pattern.exec(labelText);
  }
  return labels;
}

/** The words that mark a metric as a duration, in the names this engine uses. */
const DURATION_WORDS = ['duration', 'latency', 'elapsed', 'time_ms', 'ms'];

/**
 * Find the metrics that look like a tick duration.
 *
 * THE SHAPE: a metric NAME (not a body) that contains "tick" and one of the duration
 * words. The name is matched case-insensitively. A name with a "tick" but no duration
 * word — `game_tick_total`, a counter of ticks — is deliberately NOT a duration, and
 * the function says which names it considered so a reader can see the exclusion.
 *
 * @param {Map<string, Array<{labels: Record<string, string>, value: number}>>} samples
 * @returns {{candidates: Array<{name: string, samples: Array<{labels: Record<string, string>, value: number}>}>, totalMetricNames: number, considered: string[]}}
 */
export function findTickDurationMetrics(samples) {
  const candidates = [];
  const considered = [];
  for (const [name, entries] of samples.entries()) {
    const lowered = name.toLowerCase();
    if (!lowered.includes('tick')) continue;
    considered.push(name);
    const isDuration = DURATION_WORDS.some((word) => lowered.includes(word));
    if (!isDuration) continue;
    candidates.push({ name, samples: entries });
  }
  return {
    candidates,
    totalMetricNames: samples.size,
    considered,
  };
}

/**
 * Read a duration metric family into p50 / p95 / max.
 *
 * The three shapes:
 *   · a SUMMARY — `name{quantile="0.5"}` — read the quantiles directly;
 *   · a HISTOGRAM — `name_bucket{le="…"}` — read the buckets;
 *   · a GAUGE — `name` with no labels — ONE number, whose meaning is not knowable from
 *     the wire. It is reported as `single`, never as a percentile.
 *
 * @param {Array<{name: string, samples: Array<{labels: Record<string, string>, value: number}>}>} candidates
 * @returns {{p50: number|null, p95: number|null, max: number|null, shape: 'summary'|'histogram'|'gauge'|'unknown', metricNames: string[], note: string}}
 */
export function readTickDuration(candidates) {
  if (!candidates || candidates.length === 0) {
    return {
      p50: null,
      p95: null,
      max: null,
      shape: 'unknown',
      metricNames: [],
      note: 'no metric in the /metrics body carries a tick duration',
    };
  }

  const names = candidates.map((candidate) => candidate.name);
  const summaryCandidate = candidates.find((candidate) => candidate.samples.some((entry) => entry.labels.quantile !== undefined));
  if (summaryCandidate) {
    const byQuantile = new Map();
    for (const entry of summaryCandidate.samples) {
      const quantile = Number(entry.labels.quantile);
      if (Number.isFinite(quantile)) byQuantile.set(quantile, entry.value);
    }
    return {
      p50: byQuantile.get(0.5) ?? null,
      p95: byQuantile.get(0.95) ?? null,
      max: byQuantile.get(1) ?? null,
      shape: 'summary',
      metricNames: names,
      note: 'read from the summary quantiles the server published',
    };
  }

  const bucketName = names.find((name) => name.endsWith('_bucket'));
  if (bucketName) {
    const candidate = candidates.find((entry) => entry.name === bucketName);
    const buckets = candidate.samples
      .map((entry) => ({ le: parseBucketEdge(entry.labels.le), value: entry.value }))
      .filter((entry) => entry.le !== null)
      .sort((left, right) => left.le - right.le);
    if (buckets.length > 0) {
      return {
        p50: quantileFromBuckets(buckets, 0.5),
        p95: quantileFromBuckets(buckets, 0.95),
        // A histogram publishes no maximum. The largest finite bucket edge is a BOUND,
        // not an observed sample, and reporting it as `max` would be a number nothing
        // measured — so it is left null and the note says why.
        max: null,
        shape: 'histogram',
        metricNames: names,
        note: 'read from the cumulative histogram buckets the server published; each percentile is the closest published bucket edge, not an observed sample, and the maximum is not published at all',
      };
    }
  }

  const candidate = candidates[0];
  if (candidate.samples.length === 1 && Object.keys(candidate.samples[0].labels).length === 0) {
    return {
      p50: null,
      p95: null,
      max: candidate.samples[0].value,
      shape: 'gauge',
      metricNames: names,
      note: 'the server published a single unlabeled number; whether it is a p50, a p95 or the last tick is not knowable from the wire, so it is reported as a single value and NOT as a percentile',
    };
  }

  return {
    p50: null,
    p95: null,
    max: null,
    shape: 'unknown',
    metricNames: names,
    note: 'a tick-shaped metric was found but its shape is not one this reader understands',
  };
}

/**
 * A quantile estimated from cumulative histogram buckets.
 *
 * @param {Array<{le: number, value: number}>} buckets
 * @param {number} quantile
 * @returns {number|null}
 */
export function quantileFromBuckets(buckets, quantile) {
  if (!Array.isArray(buckets) || buckets.length === 0) return null;
  const total = buckets[buckets.length - 1].value;
  if (!Number.isFinite(total) || total <= 0) return null;
  const target = total * quantile;
  for (const bucket of buckets) {
    if (bucket.value >= target) return bucket.le;
  }
  return null;
}

/**
 * A bucket edge. `+Inf` is the cumulative total's edge, and it is a real edge even
 * though it is not a finite number.
 *
 * @param {string|undefined} text
 * @returns {number|null}
 */
export function parseBucketEdge(text) {
  if (text === undefined) return null;
  if (text === '+Inf' || text === 'Inf' || text === 'inf') return Infinity;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

/**
 * Scrape the server's own metrics, if it has any.
 *
 * @param {string} baseUrl The server's HTTP root.
 * @returns {Promise<{route: {available: boolean, status: number|null, bodyBytes: number, reason: string|null}, tickDuration: object, metricNames: string[]}>}
 */
export async function scrapeMetrics(baseUrl) {
  const url = `${baseUrl.replace(/\/$/, '')}/metrics`;
  const response = await fetchText(url);
  if (!response.ok) {
    return {
      route: {
        available: false,
        status: response.status,
        bodyBytes: 0,
        reason: `the server published no /metrics route (${response.reason})`,
      },
      tickDuration: {
        p50: null,
        p95: null,
        max: null,
        shape: 'unknown',
        metricNames: [],
        note: 'not measured: the server has no /metrics route, so the tick DURATION is unknown from here',
      },
      metricNames: [],
    };
  }
  const body = response.text ?? '';
  const samples = parsePrometheusText(body);
  const found = findTickDurationMetrics(samples);
  const tickDuration = readTickDuration(found.candidates);
  if (found.totalMetricNames === 0) {
    return {
      route: { available: true, status: response.status, bodyBytes: body.length, reason: null },
      tickDuration: {
        p50: null,
        p95: null,
        max: null,
        shape: 'unknown',
        metricNames: [],
        note: 'not measured: the /metrics route answered, but its body carried NO parsable metric — an empty body is not a reading of zero',
      },
      metricNames: [],
    };
  }
  return {
    route: { available: true, status: response.status, bodyBytes: body.length, reason: null },
    tickDuration,
    metricNames: [...samples.keys()].slice(0, 60),
  };
}

/**
 * Read the server's `/status` and pick out the session this run created.
 *
 * @param {string} baseUrl
 * @param {string|null} roomId The room the harness hosted, when it knows one.
 * @returns {Promise<{available: boolean, reason: string|null, clients: number|null, sessions: number|null, session: object|null, tickRate: number|null, snapshotBytes: object|null, frontierPack: object|null, packSender: object|null}>}
 */
export async function readStatus(baseUrl, roomId) {
  const url = `${baseUrl.replace(/\/$/, '')}/status`;
  const response = await fetchJson(url);
  if (!response.ok || !response.body) {
    return {
      available: false,
      reason: response.reason ?? 'the server answered /status with something unreadable',
      clients: null,
      sessions: null,
      session: null,
      tickRate: null,
      snapshotBytes: null,
      frontierPack: null,
      packSender: null,
    };
  }
  const diagnostics = Array.isArray(response.body.sessionDiagnostics) ? response.body.sessionDiagnostics : [];
  const session = roomId
    ? (diagnostics.find((entry) => entry?.sessionId === roomId) ?? null)
    : (diagnostics[0] ?? null);
  return {
    available: true,
    reason: null,
    clients: typeof response.body.clients === 'number' ? response.body.clients : null,
    sessions: typeof response.body.sessions === 'number' ? response.body.sessions : null,
    session,
    tickRate: typeof session?.tickRate === 'number' ? session.tickRate : null,
    snapshotBytes: session
      ? {
        lastSnapshotBytes: session.lastSnapshotBytes ?? null,
        averageSnapshotBytes: session.averageSnapshotBytes ?? null,
        peakSnapshotBytes: session.peakSnapshotBytes ?? null,
        lastBytesPerSnapshot: session.lastBytesPerSnapshot ?? null,
        averageBytesPerSnapshot: session.averageBytesPerSnapshot ?? null,
        peakBytesPerSnapshot: session.peakBytesPerSnapshot ?? null,
        samples: session.samples ?? null,
      }
      : null,
    frontierPack: session?.frontierPack ?? null,
    packSender: session?.frontierPackSender ?? null,
  };
}

/**
 * The server's own bandwidth reading, converted to a rate where it is one.
 *
 * @param {object|null} packSender
 * @returns {{bytesPerSecond: number|null, sent: number|null, note: string}}
 */
export function packSenderRate(packSender) {
  if (!packSender || typeof packSender !== 'object') {
    return { bytesPerSecond: null, sent: null, note: 'the server published no pack-sender diagnostics' };
  }
  const bytesPerSecond = typeof packSender.bytesPerSecond === 'number' ? packSender.bytesPerSecond : null;
  const sent = typeof packSender.sent === 'number' ? packSender.sent : null;
  const note = 'the server\'s own count of what the pack sender wrote; it is the egress of ONE shared stream, not the per-client cost'
    + (bytesPerSecond === 0
      ? ' — and it reads ZERO while the per-player AoI router is on, because the router bypasses this sender entirely. The bytes the clients actually received are the number to read.'
      : '');
  return { bytesPerSecond, sent, note };
}

/**
 * A rate from a byte count over a window.
 *
 * @param {number} bytes
 * @param {number} seconds
 * @returns {number|null}
 */
export { bytesPerSecond };
