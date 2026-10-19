// File: server/src/news/NewsFeedStore.ts
//
// `GET /news` — the main menu's update feed, read from an operator-editable file.
// ================================================================
// The panel is the first thing a joining player reads, and it used to be three
// bullets hard-coded into the client bundle, so it said whatever the last
// deploy said. Now the server owns it:
//
//   · `server/data/news.json` (or `$GAME_DATA_DIR/news.json`) is the source of
//     truth. Edit it on the box and reload the menu — NO REBUILD, no deploy.
//   · The first request SEEDED it, from `DEFAULT_NEWS_FEED`, so the operator
//     always has a real file to edit rather than a format to memorise.
//   · A missing, unreadable or malformed file serves `DEFAULT_NEWS_FEED` and
//     says so in the log. The menu never fails to open over a news typo.
//
// READ PER REQUEST, NOT CACHED. A single small JSON file per menu open is
// nothing next to a 60 Hz snapshot loop, and reading it per request is what
// makes "edit the file, hit reload" true. A cache with a TTL would make the
// feature feel broken for its one user.
//
// WHERE THE FILE LIVES — see `DataPaths`. NOT `__dirname`: the compiled layout
// is two levels deeper, and a `__dirname` path silently writes into `dist/`,
// which the next `npm run build` deletes. That already cost every player's
// inventory once; this store does not repeat it.

import * as fs from 'fs';
import * as path from 'path';

import { DEFAULT_NEWS_FEED, parseNewsFeed, type NewsFeed } from '@shared/contracts';

import { resolveServerDataPath } from '../system/DataPaths';

/** File name under the server data root. */
const NEWS_FILE_NAME = 'news.json';

/** Absolute path of the editable feed file. */
export function newsFeedFilePath(): string {
  // `resolveServerDataPath()` with no segments resolves (and creates) the data
  // ROOT — the file sits beside `auth-sessions.json`, not in a directory of its
  // own, and `path.join` supplies the file name.
  return path.join(resolveServerDataPath(), NEWS_FILE_NAME);
}

function writeSeedFile(file: string): void {
  try {
    fs.writeFileSync(file, `${JSON.stringify(DEFAULT_NEWS_FEED, null, 2)}\n`, 'utf8');
    console.log(
      `[News] Seeded ${file}. Edit it and reload the menu — no rebuild needed.`,
    );
  } catch (error) {
    // Not fatal: the feed still serves. A read-only filesystem is a real
    // deployment, and refusing to serve updates over it would be the worse
    // outcome.
    console.warn(
      `[News] Could not seed ${file} (${describeError(error)}). Serving the bundled default.`,
    );
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The feed to serve right now.
 *
 * Never throws: every failure path lands on the bundled default with a log
 * line naming the file, because this runs inside an HTTP handler and a 500 on
 * `/news` would take the main menu's content down with it.
 */
export function loadNewsFeed(): NewsFeed {
  const file = newsFeedFilePath();

  let contents: string;
  try {
    if (!fs.existsSync(file)) {
      writeSeedFile(file);
      return DEFAULT_NEWS_FEED;
    }
    contents = fs.readFileSync(file, 'utf8');
  } catch (error) {
    console.warn(
      `[News] Could not read ${file} (${describeError(error)}). Serving the bundled default.`,
    );
    return DEFAULT_NEWS_FEED;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(contents);
  } catch (error) {
    console.warn(
      `[News] ${file} is not valid JSON (${describeError(error)}). Serving the bundled default.`,
    );
    return DEFAULT_NEWS_FEED;
  }

  const { feed, droppedEntries } = parseNewsFeed(payload);
  if (feed === null) {
    console.warn(
      `[News] ${file} has no "entries" array — it is not a news feed. Serving the bundled default.`,
    );
    return DEFAULT_NEWS_FEED;
  }
  if (droppedEntries > 0) {
    // Reported, not swallowed. A feed that quietly loses half its entries is
    // indistinguishable from a complete one, which is the whole reason
    // `parseNewsFeed` counts them.
    console.warn(
      `[News] ${file}: dropped ${droppedEntries} malformed/overflow entr${droppedEntries === 1 ? 'y' : 'ies'}.`,
    );
  }
  return feed;
}
