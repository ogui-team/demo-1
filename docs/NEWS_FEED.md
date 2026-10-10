# Posting an update to the main menu

The main menu's **Latest Updates** panel is served by the game server, not baked
into the client. You post an update by editing a JSON file on the server — no
rebuild, no deploy, no restart.

---

## 1. Where the file is

```
<server data root>/news.json
```

The data root is `server/data/` in a dev tree, or whatever `$GAME_DATA_DIR`
points at in a deployment. It is the same folder that already holds
`characters.json` and `inventories/` — see
[LOCAL_SERVER_RUNBOOK.md](LOCAL_SERVER_RUNBOOK.md) §6.

**The file is created on the first `GET /news`** (i.e. the first time somebody
opens the menu), seeded from the bundled default, so it always exists on a box
that has ever served a player. Open it, edit it, save it. The next menu open
shows it.

## 2. What an update looks like

```json
{
  "title": "Latest Updates",
  "build": "v0.3.2",
  "updatedAt": "2026-10-12",
  "entries": [
    {
      "version": "v0.3.2",
      "date": "2026-10-12",
      "title": "Two new zones past the ridge",
      "tag": "zones",
      "items": [
        "Briar Reach and Elder Grove are open.",
        "Both districts carry their own mob roster."
      ]
    }
  ]
}
```

| Field | Required | Notes |
|---|---|---|
| `entries` | yes | Must be an array. An **empty** array is valid and renders "No updates posted yet." |
| `entries[].version` | yes | Free text — `v0.3.2`, `build 148`, whatever you like |
| `entries[].date` | yes | `YYYY-MM-DD`, shown verbatim |
| `entries[].title` | yes | One-line headline |
| `entries[].items` | yes | Array of bullets; at least one non-empty |
| `entries[].tag` | no | Category chip. Unknown values still render, as a neutral chip |
| `title`, `build`, `updatedAt` | no | Panel heading, build label, "Updated …" stamp |

Newest entry first. The panel is scrollable, and the server serves the
newest **12** — older entries are trimmed and the count is logged.

## 3. What happens when you get it wrong

Nothing breaks. A malformed file serves the **bundled** default (the notes that
shipped with the client) and writes one log line naming the file and the
problem. Fix the file and the next request serves it — the degradation is not
sticky, so no restart is needed after a fix.

Fields that are the wrong type are dropped **per entry** and counted in the log
(`dropped 2 malformed entries`), so a half-broken edit shows the half that
works instead of falling back entirely.

## 4. How it is wired

```
server/data/news.json                     the file you edit
  ↑ read per request (no cache)
server/src/news/NewsFeedStore.ts          loadNewsFeed(): parse, seed, degrade
  ↑ GET /news  (Cache-Control: no-store)
server/src/index.ts
  ↑ fetch('/news') once, when the menu is constructed
client/src/4-runtime/ui/NewsFeedClient.ts content-type gate + fallback
  ↑ renderNewsFeed(feed)
client/src/4-runtime/ui/MainMenuRenderer.ts  the panel (root screen, right column)
```

The schema, the parser (`parseNewsFeed`) and the seed content
(`DEFAULT_NEWS_FEED`) live in
`packages/shared-contracts/src/news/news-feed.ts`, because three readers have to
agree on one shape. `DEFAULT_NEWS_FEED` is both the server's seed and the
client's fallback — **it is what the client shows in dev**, where the webpack
dev server answers `/news` with `index.html` and the content-type gate rejects
it on purpose.

To change the bundled default (the notes a fresh box starts from), edit
`news-feed.ts`. Once a box has seeded `news.json`, players never see it again.

## 5. Tests

```
npx vitest run --config test/vitest.config.ts \
  test/shared/newsFeed.test.ts \
  test/server/NewsFeedStore.test.ts \
  test/client/engine/ui/MainMenuRenderer.newsFeed.test.ts
```

They cover the parser (including what it drops and counts), the file round trip
(seed → edit → serve → break → recover), and every client fallback path —
including the `historyApiFallback` case where `/news` answers 200 with
`index.html`. The district count and the weapon names in the bundled default are
pinned against `AURELIA_SPAWN_ZONES` and `WEAPON_PRESETS`, so a stale bullet
fails a test rather than sitting on the menu forever.
