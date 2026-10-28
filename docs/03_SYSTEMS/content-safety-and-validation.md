# Content Safety and Validation

- News feed parsed via `parseNewsFeed` (lenient per entry, strict per shape).
- Mod bundles validated by `scripts/validate-mod-bundle.mjs`.
- Production content validated by `scripts/validate-production-content.mjs`.
- Operator-editable files (`server/data/news.json`) are untrusted; parsed defensively.
