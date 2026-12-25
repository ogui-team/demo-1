// File: packages/shared-contracts/src/news/news-feed.ts
//
// THE MAIN MENU'S "LATEST UPDATES" FEED — schema, parser, seed content.
// ================================================================
// The panel in the main menu used to render three bullets hard-coded in
// `MainMenuRenderer`'s constructor, describing a build nobody was running. It
// could not be updated without shipping a new client, which meant it was never
// updated — a field that claims to tell you what changed and does not.
//
// WHY THE SCHEMA LIVES HERE. Three readers have to agree on one shape:
//
//   · the server, which serves `server/data/news.json` over `GET /news` so an
//     operator can post an update on the box WITHOUT a rebuild;
//   · the client, which fetches it when the menu is constructed;
//   · the bundled `DEFAULT_NEWS_FEED` below, which is BOTH the server's seed
//     (the first request writes the editable file) and the client's fallback
//     when there is no server — a dev session, an offline menu, a 200 whose
//     body is `index.html` from `historyApiFallback`.
//
// One copy of the content, one parser, one path constant. A second copy of
// either is the `duplicate-mapping-ownership` bug waiting for a session.
//
// WHY THE PARSER RETURNS A COUNT RATHER THAN TRIMMING SILENTLY. A feed whose
// entries are dropped one by one with no report is the `black-hole-classifier`
// shape: the caller receives something that looks fine and cannot tell that
// half of it is missing. Every drop is counted and the caller logs it.

/** One release entry — the header line plus its bullets. */
export interface NewsEntry {
  /** Release label, e.g. `v0.3.2`. Rendered in the entry header. */
  version: string;
  /** `YYYY-MM-DD`, displayed verbatim. Deliberately not a timestamp: the menu shows a date, not a log line. */
  date: string;
  /** One-line headline. */
  title: string;
  /**
   * Free-form category chip (`zones`, `weapons`, `multiplayer`, `fix`…).
   *
   * A `string`, not a union, on purpose: an operator editing JSON on a server
   * box is not a compiler. An unknown tag still RENDERS — as a neutral chip
   * carrying the raw text — rather than being dropped or silently recoloured,
   * so a typo is visible on screen instead of invisible everywhere.
   */
  tag?: string;
  /** Bullets, in display order. */
  items: string[];
}

/** The whole feed. */
export interface NewsFeed {
  /** Panel heading. */
  title: string;
  /** Build label for the panel header, e.g. `v0.3.2`. */
  build?: string;
  /** `YYYY-MM-DD` the feed file was last edited, if the operator set it. */
  updatedAt?: string;
  /** Newest first by convention. An empty array is a VALID, served answer. */
  entries: NewsEntry[];
}

/** Result of parsing an untrusted payload — the feed plus what could not be used. */
export interface NewsFeedParseResult {
  /** `null` only when the payload is not a feed at all. */
  feed: NewsFeed | null;
  /**
   * Entries discarded because a required field was missing or the wrong type,
   * or because the feed exceeds `NEWS_MAX_ENTRIES`. Callers log this; it is
   * never thrown away, because a silently shortened feed reads as a complete
   * one.
   */
  droppedEntries: number;
}

/** Where the feed is served. Relative: the client is served by the same origin. */
export const NEWS_FEED_PATH = '/news';

/**
 * Hard cap on entries served and rendered.
 *
 * The file on the box is operator-editable and therefore unbounded; the panel
 * is a menu accessory. Trimming to the newest entries keeps a five-year-old
 * changelog from pushing the menu off screen, and the trimmed count is reported
 * through `droppedEntries` so the trim is still visible in the log.
 */
export const NEWS_MAX_ENTRIES = 12;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function requiredString(value: unknown): string | null {
  return optionalString(value) ?? null;
}

function parseEntry(raw: unknown): NewsEntry | null {
  if (!isRecord(raw)) return null;
  const version = requiredString(raw.version);
  const date = requiredString(raw.date);
  const title = requiredString(raw.title);
  if (version === null || date === null || title === null) return null;
  if (!Array.isArray(raw.items)) return null;

  const items: string[] = [];
  for (const item of raw.items) {
    const text = optionalString(item);
    if (text !== undefined) items.push(text);
  }
  // An entry with a header and no bullets is a headline with nothing under it.
  // Dropped rather than rendered as a bare line — and counted, like every
  // other drop, so the operator sees it.
  if (items.length === 0) return null;

  const entry: NewsEntry = { version, date, title, items };
  const tag = optionalString(raw.tag);
  if (tag !== undefined) entry.tag = tag;
  return entry;
}

/**
 * Validate an untrusted payload into a feed.
 *
 * LENIENT PER ENTRY, STRICT PER SHAPE: one malformed entry costs that entry
 * (and increments `droppedEntries`); a payload without an `entries` array is
 * not a feed and returns `feed: null`, which sends the caller to its bundled
 * default. An empty `entries` array IS a feed — "no updates posted" is a real
 * answer and the menu says so, rather than showing stale notes because the
 * operator cleared the file.
 */
export function parseNewsFeed(raw: unknown): NewsFeedParseResult {
  if (!isRecord(raw) || !Array.isArray(raw.entries)) {
    return { feed: null, droppedEntries: 0 };
  }

  const title = optionalString(raw.title) ?? 'Latest Updates';
  const build = optionalString(raw.build);
  const updatedAt = optionalString(raw.updatedAt);

  const entries: NewsEntry[] = [];
  let droppedEntries = 0;
  for (const candidate of raw.entries) {
    const entry = parseEntry(candidate);
    if (entry === null) {
      droppedEntries += 1;
      continue;
    }
    entries.push(entry);
  }

  // Cap AFTER parsing, over VALID entries: the cap is about volume, not
  // correctness, and it must not be able to hide a malformed file.
  const overflow = entries.length - NEWS_MAX_ENTRIES;
  if (overflow > 0) {
    entries.length = NEWS_MAX_ENTRIES;
    droppedEntries += overflow;
  }

  const feed: NewsFeed = { title, entries };
  if (build !== undefined) feed.build = build;
  if (updatedAt !== undefined) feed.updatedAt = updatedAt;
  return { feed, droppedEntries };
}

/**
 * What the menu shows when there is no server answer, and what the first
 * `GET /news` writes to `server/data/news.json` so the box has an editable
 * file.
 *
 * EVERY CLAIM HERE IS ABOUT THIS TREE, not about a roadmap: the district count
 * is `AURELIA_ZONES.length`, the weapons are `WEAPON_PRESETS` keys, and the
 * fixes are commits from this repository. Editing this file is how you correct
 * it — and once the server has seeded `news.json`, this file stops mattering
 * for players, so it can be stale without anyone seeing it.
 */
export const DEFAULT_NEWS_FEED: NewsFeed = {
  title: 'Latest Updates',
  build: 'v0.3.2',
  updatedAt: '2026-12-25',
  entries: [
    {
      version: 'v0.3.2',
      date: '2026-12-25',
      title: 'Weapon & Tome SFX',
      tag: 'audio',
      items: [
        'Procedural fire sounds for every weapon — swords, pistols, shotguns, SMGs, rifles, bows and staffs — synthesized per-shot with per-family tone parameters.',
        'Item pickup and drop sounds — a bright chime when loot enters your bag, a low thud when you drop it.',
        'Spawn fanfare jingle — a short arrival tone plays when you first enter the frontier.',
        'Tome cast sounds — each element (fire, frost, poison, arcane, shadow) casts with its own distinct pitch.',
      ],
    },
    {
      version: 'v0.3.2',
      date: '2026-11-05',
      title: 'Main menu — accounts and news sidebar',
      tag: 'features',
      items: [
        'Account sign-in on the main menu — PLAY ONLINE opens the login screen with Google, Discord and Guest providers.',
        'Latest Updates panel on the right-hand side of the menu, showing live server news with a bundled feed when offline.',
      ],
    },
    {
      version: 'v0.3.1',
      date: '2026-10-16',
      title: 'Sprint features — chat, NPCs, tomes and more',
      tag: 'features',
      items: [
        'Persistent chat — global, local (64 m AOI) and system channels, history sync on rejoin, pointer-lock trap.',
        'NPC conversation — talk to King Aldric at Castle Gate (press E), accept and turn in quests.',
        'Questline — "An Audience with the King" and "Provisions for the Road"; caravan departures are gated behind the King.',
        'Caravan system — Silkroad convoy from Castle Gate to Aurelia Frontier, contested state, wagon HP and loot crates.',
        '70s Tropical Horror skills — 7 skills as tome items (It Follows, Crash-Zoom, Voodoo Coconut, and more).',
        'Social meme tomes — Distress Rocket, Ego Banner, Cursed Bait, Soul Tether, Herd Rodeo.',
        'Dropped tomes roll random affixes — unique tradeable commodities.',
        'Projectile archetypes — linear, ballistic, homing, sine, piercing, ricochet, sticky and cluster projectiles.',
      ],
    },
    {
      version: 'v0.3.1',
      date: '2026-10-10',
      title: 'Aurelia Frontier is live',
      tag: 'zones',
      items: [
        'Open-world frontier mode — 23 districts, from Sunwell Meadow to Grey Harbour.',
        'Per-zone mob packs, loot tables and difficulty tiers. No round timer; just explore.',
        'Quest-givers, waypoints and soulstone stations across the districts.',
      ],
    },
    {
      version: 'v0.3.1',
      date: '2026-10-09',
      title: 'Expanded arsenal',
      tag: 'weapons',
      items: [
        'Longbranch Repeater, Ember Jet, Ritual Glaive, Bonewright Nailgun, Serrated Karambit and more.',
        'Melee, ranged, elemental and spirit weapons all resolve from one shared preset table.',
        'Plus-tier upgrades and smith rolls let a good drop go further.',
      ],
    },
    {
      version: 'v0.3.1',
      date: '2026-10-05',
      title: 'Online servers',
      tag: 'multiplayer',
      items: [
        'Server browser, accounts, and characters held on the server — your inventory survives a redeploy.',
        'Expired sessions reconnect cleanly instead of dropping you back to the menu.',
        'Spawn corrections no longer snap you across the map when a match starts.',
      ],
    },
  ],
};
