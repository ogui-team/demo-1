/**
 * AnalyticsOutboundPolicy — the ONE place that decides what leaves the client.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `AnalyticsService` decides what is RECORDED. This module decides what is
 * SENT. Those are two different questions and they were conflated: the
 * service's own `_flush()` posted its whole event log, verbatim, to whatever
 * endpoint it was handed — including the `playerId` it had been given and the
 * `entityId` / `groupId` / `position` fields the six production `track()`
 * calls put in the payload.
 *
 * A second builder of that decision is a second owner, so this module is the
 * only place an outbound payload is shaped. `AnalyticsGateway` sends what this
 * module builds; nothing else builds a payload.
 *
 * THE RULE
 * --------
 * An identifier never leaves, and a place never leaves. "Identifier" is a
 * camelCase `…Id` key (`playerId`, `entityId`, `targetId`, `groupId`,
 * `itemId`, `levelId`) plus an explicit list of lowercase spellings and a
 * list of personal/location keys. Everything else is a gameplay aggregate
 * (`type`, `weapon`, `damage`, `ammoLeft`, `intensity`, …) and does leave.
 *
 * A deny list is only as good as the call sites that feed it, so the
 * redaction REPORTS what it dropped: `redaction.droppedKeys` is a count per
 * key. A key nobody classified is therefore visible instead of silently
 * dropped — the black-hole rule (AGENT_DOCTRINE §1) applied to a filter.
 *
 * WHERE THE CONSENT LIVES
 * -----------------------
 * Not here. The consent has exactly one owner (`AnalyticsConsent`) and
 * exactly one gate (`AnalyticsGateway`, which refuses to send without it).
 * This module is a pure function of the events: given a set of recorded
 * events, it says what the wire may carry. A `consent` parameter here would
 * be a second gate — and a second gate that the gateway answers with a
 * hard-coded `'granted'` is a gate that does not gate, which is worse than
 * no gate at all.
 *
 * There is no consent level that permits identifiers, and that is deliberate:
 * a level nobody can reach is a field that lies (the same rule that removed
 * the dead settings fields). If a consent that permits identifiers is ever
 * wanted, it needs its own control, its own reader, and its own payload
 * shape — not a flag smuggled in here.
 */

/** The shape of an event as the policy receives it. */
export interface AnalyticsInboundEvent {
  name: string;
  timestamp: number;
  wallTime: number;
  data: Record<string, unknown>;
  /** Present on the service's events; never copied into the outbound shape. */
  playerId?: string;
}

/** The shape of an event as it leaves the client. */
export interface AnalyticsOutboundEvent {
  name: string;
  timestamp: number;
  wallTime: number;
  data: Record<string, unknown>;
}

export interface AnalyticsOutboundPayload {
  schemaVersion: number;
  sessionId: string;
  sentAt: number;
  events: AnalyticsOutboundEvent[];
}

export interface AnalyticsRedactionReport {
  /** How many values each dropped key removed. Observable, never silent. */
  droppedKeys: Record<string, number>;
  /** Total number of dropped values (keys and non-serialisable values). */
  droppedValues: number;
}

export interface AnalyticsOutboundBatch {
  payload: AnalyticsOutboundPayload;
  redaction: AnalyticsRedactionReport;
}

export const ANALYTICS_OUTBOUND_SCHEMA_VERSION = 1;

/**
 * camelCase identifier keys: `playerId`, `entityId`, `targetId`, `groupId`,
 * `itemId`, `levelId`, `sessionId`, …
 *
 * The capital `I` is what keeps `valid` and `grid` out — a bare `endsWith
 * ('id')` would have eaten both.
 */
const IDENTIFIER_KEY_PATTERN = /^[a-z][A-Za-z0-9]*Id$/;

/**
 * Personal, place and secret keys, plus the lowercase identifier spellings
 * the camelCase pattern above cannot see.
 */
const DENIED_ANALYTICS_KEYS = new Set<string>([
  // identifiers, lowercase spelling
  'id',
  'playerid',
  'entityid',
  'targetid',
  'groupid',
  'itemid',
  'levelid',
  'sessionid',
  'objectid',
  'actorid',
  'unitid',
  'characterid',
  'mobid',
  'npcid',
  'spawnid',
  'slotid',
  'weaponid',
  'instanceid',
  'guildid',
  'clanid',
  'partyid',
  // places
  'position',
  'coordinates',
  'location',
  'latitude',
  'longitude',
  // personal
  'username',
  'playername',
  'displayname',
  'email',
  'ip',
  'ipaddress',
  'useragent',
  'url',
  'href',
  'referrer',
  // secrets
  'token',
  'sessiontoken',
  'cookie',
  'password',
  'secret',
]);

/** How deep the policy walks a nested value before it stops. */
const MAX_REDACTION_DEPTH = 6;

/**
 * Is this key forbidden from leaving the client?
 */
export function isDeniedAnalyticsDataKey(key: string): boolean {
  if (IDENTIFIER_KEY_PATTERN.test(key)) {
    return true;
  }
  return DENIED_ANALYTICS_KEYS.has(key.toLowerCase());
}

function noteDroppedKey(report: AnalyticsRedactionReport, key: string): void {
  report.droppedKeys[key] = (report.droppedKeys[key] ?? 0) + 1;
  report.droppedValues += 1;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Recursively strip the forbidden keys from a value.
 *
 * `undefined` means "dropped": the caller removes the key entirely rather
 * than sending a placeholder, so a redacted field cannot be mistaken for a
 * real one downstream.
 */
function redactValue(value: unknown, report: AnalyticsRedactionReport, depth: number): unknown {
  if (value === null) {
    return null;
  }

  const kind = typeof value;

  if (kind === 'string' || kind === 'boolean') {
    return value;
  }

  if (kind === 'number') {
    if (Number.isFinite(value as number)) {
      return value;
    }
    // NaN and Infinity become `null` in JSON, which would look like a real
    // value downstream. Drop them — and COUNT them, so the report does not
    // under-report what it threw away.
    report.droppedValues += 1;
    return undefined;
  }

  if (kind === 'undefined' || kind === 'function' || kind === 'symbol' || kind === 'bigint') {
    report.droppedValues += 1;
    return undefined;
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }

  if (Array.isArray(value)) {
    if (depth >= MAX_REDACTION_DEPTH) {
      report.droppedValues += 1;
      return undefined;
    }
    const out: unknown[] = [];
    for (const entry of value) {
      const redacted = redactValue(entry, report, depth + 1);
      if (redacted !== undefined) {
        out.push(redacted);
      }
    }
    return out;
  }

  if (isPlainRecord(value)) {
    if (depth >= MAX_REDACTION_DEPTH) {
      report.droppedValues += 1;
      return undefined;
    }
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (isDeniedAnalyticsDataKey(key)) {
        noteDroppedKey(report, key);
        continue;
      }
      const redacted = redactValue(entry, report, depth + 1);
      if (redacted !== undefined) {
        out[key] = redacted;
      }
    }
    return out;
  }

  report.droppedValues += 1;
  return undefined;
}

/**
 * Redact one event's data bag. The event's own `playerId` is not part of the
 * data bag and never reaches this function.
 */
export function redactAnalyticsData(
  data: Record<string, unknown>,
  report: AnalyticsRedactionReport = { droppedKeys: {}, droppedValues: 0 },
): { data: Record<string, unknown>; redaction: AnalyticsRedactionReport } {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data ?? {})) {
    if (isDeniedAnalyticsDataKey(key)) {
      noteDroppedKey(report, key);
      continue;
    }
    const redacted = redactValue(value, report, 1);
    if (redacted !== undefined) {
      out[key] = redacted;
    }
  }
  return { data: out, redaction: report };
}

/**
 * Build the batch that may leave the client.
 *
 * The events come from the service; the shape that leaves is decided here and
 * nowhere else.
 */
export function buildAnalyticsOutboundBatch(
  sessionId: string,
  events: readonly AnalyticsInboundEvent[],
  sentAt: number,
): AnalyticsOutboundBatch {
  const redaction: AnalyticsRedactionReport = { droppedKeys: {}, droppedValues: 0 };
  const outbound: AnalyticsOutboundEvent[] = [];

  for (const event of events) {
    const { data } = redactAnalyticsData(event.data ?? {}, redaction);
    outbound.push({
      name: event.name,
      timestamp: event.timestamp,
      wallTime: event.wallTime,
      data,
    });
  }

  return {
    payload: {
      schemaVersion: ANALYTICS_OUTBOUND_SCHEMA_VERSION,
      sessionId,
      sentAt,
      events: outbound,
    },
    redaction,
  };
}
