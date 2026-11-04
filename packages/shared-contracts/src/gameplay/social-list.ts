/**
 * Friends list / ignore list — social state, pure data.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `chat.ts` has channels but no friends/ignore list: no concept of "this
 * player is my friend" or "never show me this player again". This module
 * owns that state: per-player lists where a target is either a friend or
 * an ignore, never both.
 *
 * Import-free: no engine, no THREE, no clock. `addedOn` is injected by the
 * caller (the server's clock or the client's local time), so the module
 * stays deterministic and host-agnostic.
 */

export interface FriendEntry {
  readonly kind: 'friend';
  /** The target player this entry is about. */
  readonly playerId: string;
  readonly addedOn: number;
  /** Optional note the owner attached when adding the friend. */
  readonly note?: string;
}

export interface IgnoreEntry {
  readonly kind: 'ignore';
  /** The target player this entry is about. */
  readonly playerId: string;
  readonly addedOn: number;
}

export type SocialListEntry = FriendEntry | IgnoreEntry;

/**
 * One player's social lists. `lists[ownerId][targetId]` holds exactly one
 * entry: a friend or an ignore, never both. Adding a target that is already
 * on the other list moves it (a player cannot be both friended and ignored).
 */
export interface SocialListState {
  readonly lists: Map<string, Map<string, SocialListEntry>>;
}

export function createSocialListState(): SocialListState {
  return { lists: new Map() };
}

/** Every entry owned by `ownerId`, as a stable array. */
export function listEntries(state: SocialListState, ownerId: string): readonly SocialListEntry[] {
  const list = state.lists.get(ownerId);
  if (!list) return [];
  return [...list.values()];
}

/** The owner's friends. */
export function getFriends(state: SocialListState, ownerId: string): readonly FriendEntry[] {
  return listEntries(state, ownerId).filter((entry): entry is FriendEntry => entry.kind === 'friend');
}

/** The owner's ignores. */
export function getIgnores(state: SocialListState, ownerId: string): readonly IgnoreEntry[] {
  return listEntries(state, ownerId).filter((entry): entry is IgnoreEntry => entry.kind === 'ignore');
}

export function isFriend(state: SocialListState, ownerId: string, targetId: string): boolean {
  const entry = state.lists.get(ownerId)?.get(targetId);
  return entry?.kind === 'friend';
}

export function isIgnored(state: SocialListState, ownerId: string, targetId: string): boolean {
  const entry = state.lists.get(ownerId)?.get(targetId);
  return entry?.kind === 'ignore';
}

type AddFriendResult =
  | { ok: true; entry: FriendEntry; nextState: SocialListState }
  | { ok: false; reason: 'self' | 'already-ignored'; nextState: SocialListState };

/**
 * Add a friend. Refuses adding oneself, and refuses when the target is
 * already ignored (a target is a friend or an ignore, never both).
 * Duplicate add is idempotent: re-adding a friend updates the note.
 */
export function addFriend(
  state: SocialListState,
  ownerId: string,
  friendId: string,
  addedOn: number,
  note?: string,
): AddFriendResult {
  if (ownerId === friendId) {
    return { ok: false, reason: 'self', nextState: state };
  }
  const existing = state.lists.get(ownerId)?.get(friendId);
  if (existing?.kind === 'ignore') {
    return { ok: false, reason: 'already-ignored', nextState: state };
  }
  const nextLists = new Map(state.lists);
  const list = new Map(nextLists.get(ownerId));
  const entry: FriendEntry = {
    kind: 'friend',
    playerId: friendId,
    addedOn,
    ...(note === undefined ? {} : { note }),
  };
  list.set(friendId, entry);
  nextLists.set(ownerId, list);
  return { ok: true, entry, nextState: { ...state, lists: nextLists } };
}

type AddIgnoreResult =
  | { ok: true; entry: IgnoreEntry; nextState: SocialListState }
  | { ok: false; reason: 'self' | 'already-friend'; nextState: SocialListState };

/** Block a target: adds to the ignore list, removing any friend entry. */
export function addIgnore(
  state: SocialListState,
  ownerId: string,
  targetId: string,
  addedOn: number,
): AddIgnoreResult {
  if (ownerId === targetId) {
    return { ok: false, reason: 'self', nextState: state };
  }
  const existing = state.lists.get(ownerId)?.get(targetId);
  if (existing?.kind === 'friend') {
    return { ok: false, reason: 'already-friend', nextState: state };
  }
  const entry: IgnoreEntry = { kind: 'ignore', playerId: targetId, addedOn };

  const nextLists = new Map(state.lists);
  const list = new Map(nextLists.get(ownerId));
  list.set(targetId, entry);
  nextLists.set(ownerId, list);
  return { ok: true, entry, nextState: { ...state, lists: nextLists } };
}

type RemoveResult = { ok: true; nextState: SocialListState } | { ok: false; reason: 'not-present'; nextState: SocialListState };

/** Remove a friend. No-op (refused) when the target is not a friend. */
export function removeFriend(
  state: SocialListState,
  ownerId: string,
  friendId: string,
): RemoveResult {
  const list = state.lists.get(ownerId);
  if (!list || !list.has(friendId) || list.get(friendId)?.kind !== 'friend') {
    return { ok: false, reason: 'not-present', nextState: state };
  }
  const nextLists = new Map(state.lists);
  const nextList = new Map(list);
  nextList.delete(friendId);
  if (nextList.size === 0) nextLists.delete(ownerId);
  else nextLists.set(ownerId, nextList);
  return { ok: true, nextState: { ...state, lists: nextLists } };
}

/** Remove an ignore. No-op (refused) when the target is not ignored. */
export function removeIgnore(
  state: SocialListState,
  ownerId: string,
  targetId: string,
): RemoveResult {
  const list = state.lists.get(ownerId);
  if (!list || !list.has(targetId) || list.get(targetId)?.kind !== 'ignore') {
    return { ok: false, reason: 'not-present', nextState: state };
  }
  const nextLists = new Map(state.lists);
  const nextList = new Map(list);
  nextList.delete(targetId);
  if (nextList.size === 0) nextLists.delete(ownerId);
  else nextLists.set(ownerId, nextList);
  return { ok: true, nextState: { ...state, lists: nextLists } };
}
