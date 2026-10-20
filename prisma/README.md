# prisma — the auth persistence schema (DESIGN, NOT IMPLEMENTED)

`schema.prisma` is the intended database schema for the auth domain:
`User`, `UserIdentity`, `Session` and `PlayerProfile`.

**It is not wired to anything.** There is no `prisma` dependency in any
`package.json`, no generated client, and no migration. The server's auth
repositories are INTERFACES with no implementation behind them:

```ts
// server/src/auth/repositories/PlayerProfileRepository.ts
export interface PlayerProfileRecord {
  userId: string;
  displayName: string;
  avatarUrl?: string;
  progressionBlob?: Record<string, unknown>;
  updatedAt: number;
}

export interface PlayerProfileRepository extends BaseRepository<PlayerProfileRecord, string> {}
```

The field names line up with the Prisma model exactly (`PlayerProfile.userId`,
`displayName`, `avatarUrl`, `progressionBlob`), which is the evidence that
this schema is the design those interfaces were written against — and not an
unrelated leftover.

## Why it was recovered

The auth stack itself was restored in M0.3 (from `2193809e`), and this schema
is its other half. Without it, the restored `server/src/auth/repositories/**`
is three interfaces with no statement of what they are for.

## Current status, stated plainly

| Layer | Status |
|---|---|
| The schema | present, here |
| The interfaces | present, `server/src/auth/repositories/**` |
| The Prisma client | **absent** — no dependency, no generator output |
| A repository implementation | **absent** — the interfaces have no implementation |
| A migration | **absent** |

The auth stack that is live on the server persists through the file-backed
stores in `server/src/auth/` (`session-store.ts`, `user-identity-store.ts`,
`player-profile-store.ts`), not through a database. This schema is the shape
that was planned for a database-backed version.

Do not read the presence of this file as the presence of a database layer.
