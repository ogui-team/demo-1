// File: client/src/4-runtime/ui/NewsFeedClient.ts
//
// Fetches the main menu's "Latest Updates" feed from the game server.
// ================================================================
// The panel used to render three bullets hard-coded in the renderer, so it
// could only ever change by shipping a new client. Now the server owns the
// content (`server/data/news.json`, served at `/news`) and this module is the
// client half: ask once, parse strictly, and fall back to the bundled
// `DEFAULT_NEWS_FEED` on every failure path — because a menu that shows the
// wrong news is a bug, and a menu that shows NOTHING is a broken menu.
//
// THE CONTENT-TYPE GATE IS LOAD-BEARING, NOT PARANOIA.
// AGENTS.md §7: `historyApiFallback: true` means the webpack dev server answers
// ANY unknown path with `index.html` and HTTP 200. A plain `fetch().json()`
// against `/news` in dev therefore throws a parse error deep inside a promise —
// or, worse, a future refactor turns the throw into a silent catch and the dev
// menu shows a stale default with no clue why. Gating on the content type turns
// "the server is not a game server" into a named, logged branch.

import { DEFAULT_NEWS_FEED, NEWS_FEED_PATH, parseNewsFeed, type NewsFeed } from '@shared/contracts';

/**
 * The in-flight/completed request, shared by every renderer.
 *
 * `MainMenu` is constructed once per session, but the panel is cheap to
 * rebuild and a second construction must not become a second request. This is
 * a module-level PROMISE, not a value, so two callers in the same tick share
 * one fetch rather than racing two.
 */
let feedRequest: Promise<NewsFeed> | null = null;

/** Fetch the feed. Resolves with a usable feed on every path — never rejects. */
export function fetchNewsFeed(): Promise<NewsFeed> {
  feedRequest ??= requestFeed();
  return feedRequest;
}

async function requestFeed(): Promise<NewsFeed> {
  let response: Response;
  try {
    response = await fetch(NEWS_FEED_PATH, { cache: 'no-store' });
  } catch (error) {
    // No server, offline, DNS failure — all normal in dev. One line, not a
    // stack: this is a menu accessory, not a crash.
    console.info(`[News] ${NEWS_FEED_PATH} unreachable (${describe(error)}). Showing the bundled updates.`);
    return DEFAULT_NEWS_FEED;
  }

  if (!response.ok) {
    console.info(
      `[News] ${NEWS_FEED_PATH} answered ${response.status}. Showing the bundled updates.`,
    );
    return DEFAULT_NEWS_FEED;
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    // The `historyApiFallback` answer, or a proxy's error page. `index.html`
    // with a 200 is not a news feed.
    console.info(
      `[News] ${NEWS_FEED_PATH} answered "${contentType || 'no content-type'}" rather than JSON. Showing the bundled updates.`,
    );
    return DEFAULT_NEWS_FEED;
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    console.info(
      `[News] ${NEWS_FEED_PATH} body is not readable JSON (${describe(error)}). Showing the bundled updates.`,
    );
    return DEFAULT_NEWS_FEED;
  }

  const { feed, droppedEntries } = parseNewsFeed(payload);
  if (feed === null) {
    console.info(
      `[News] ${NEWS_FEED_PATH} payload is not a news feed. Showing the bundled updates.`,
    );
    return DEFAULT_NEWS_FEED;
  }
  if (droppedEntries > 0) {
    // Reported so a malformed edit is visible from the client too, not only
    // from the server log the operator may never open.
    console.info(`[News] Dropped ${droppedEntries} malformed/overflow entries from ${NEWS_FEED_PATH}.`);
  }
  return feed;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Test seam: forget the shared request.
 *
 * Without it the second test in a suite would inherit the first one's resolved
 * feed and assert against a cache rather than against the code under test —
 * the exact shape of a test that can no longer fail.
 */
export function resetNewsFeedCacheForTests(): void {
  feedRequest = null;
}
