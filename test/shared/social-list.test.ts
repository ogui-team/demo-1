/**
 * Friends list / ignore list — social state, pure data.
 *
 * THE GUARD THIS FILE IS
 * ------------------------
 * A target is a friend or an ignore, never both; adding oneself is
 * refused; duplicate add is idempotent; remove only removes its own kind;
 * and entries are per-owner (never shared across players).
 */

import { describe, expect, it } from 'vitest';
import {
  addFriend,
  addIgnore,
  createSocialListState,
  getFriends,
  getIgnores,
  isFriend,
  isIgnored,
  listEntries,
  removeFriend,
  removeIgnore,
  type SocialListState,
} from '@shared/contracts';

const OWNER = 'player_alice';
const FRIEND = 'player_bob';
const IGNORE = 'player_carol';

describe('social lists', () => {
  it('starts empty for every owner', () => {
    const state = createSocialListState();
    expect(listEntries(state, OWNER)).toHaveLength(0);
    expect(getFriends(state, OWNER)).toHaveLength(0);
    expect(getIgnores(state, OWNER)).toHaveLength(0);
  });

  it('add friend then list contains it', () => {
    const state = createSocialListState();
    const added = addFriend(state, OWNER, FRIEND, 1_000, 'met in town');
    expect(added.ok).toBe(true);
    expect(added.entry).toEqual({ kind: 'friend', playerId: FRIEND, addedOn: 1_000, note: 'met in town' });

    const next = added.nextState;
    expect(isFriend(next, OWNER, FRIEND)).toBe(true);
    expect(isIgnored(next, OWNER, FRIEND)).toBe(false);
    expect(getFriends(next, OWNER)).toHaveLength(1);
  });

  it('add ignore then list contains it', () => {
    const state = createSocialListState();
    const added = addIgnore(state, OWNER, IGNORE, 1_000);
    expect(added.ok).toBe(true);
    expect(isIgnored(added.nextState, OWNER, IGNORE)).toBe(true);
    expect(getIgnores(added.nextState, OWNER)).toHaveLength(1);
  });

  it('a target is a friend or an ignore, never both', () => {
    const state = createSocialListState();
    const friended = addFriend(state, OWNER, IGNORE, 1_000);
    expect(friended.ok).toBe(true);

    const ignored = addIgnore(friended.nextState, OWNER, IGNORE, 2_000);
    expect(ignored.ok).toBe(false);
    expect(ignored.reason).toBe('already-friend');

    // Friending an ignored target is also refused.
    const state2 = createSocialListState();
    const ignoredFirst = addIgnore(state2, OWNER, FRIEND, 1_000);
    expect(ignoredFirst.ok).toBe(true);
    const friendedAgain = addFriend(ignoredFirst.nextState, OWNER, FRIEND, 2_000);
    expect(friendedAgain.ok).toBe(false);
    expect(friendedAgain.reason).toBe('already-ignored');
  });

  it('adding oneself is refused on both lists', () => {
    const state = createSocialListState();
    expect(addFriend(state, OWNER, OWNER, 1_000).reason).toBe('self');
    expect(addIgnore(state, OWNER, OWNER, 1_000).reason).toBe('self');
  });

  it('duplicate add is idempotent (updates the note)', () => {
    const state = createSocialListState();
    const first = addFriend(state, OWNER, FRIEND, 1_000, 'old note');
    const second = addFriend(first.nextState, OWNER, FRIEND, 2_000, 'new note');
    expect(second.ok).toBe(true);
    const next = second.nextState;
    expect(getFriends(next, OWNER)).toHaveLength(1); // not duplicated
    expect(isFriend(next, OWNER, FRIEND)).toBe(true);
    const entry = getFriends(next, OWNER)[0];
    expect(entry.note).toBe('new note');
    expect(entry.addedOn).toBe(2_000); // refreshed timestamp
  });

  it('does not mutate the input state while adding entries', () => {
    const state = createSocialListState();
    const first = addFriend(state, OWNER, FRIEND, 1_000);
    const second = addIgnore(first.nextState, OWNER, IGNORE, 2_000);

    expect(listEntries(state, OWNER)).toHaveLength(0);
    expect(getFriends(first.nextState, OWNER)).toHaveLength(1);
    expect(getIgnores(first.nextState, OWNER)).toHaveLength(0);
    expect(getIgnores(second.nextState, OWNER)).toHaveLength(1);
    expect(getIgnores(first.nextState, OWNER)).toHaveLength(0);
  });

  it('remove friend removes only the friend entry', () => {
    const state = createSocialListState();
    const friended = addFriend(state, OWNER, FRIEND, 1_000);
    const removed = removeFriend(friended.nextState, OWNER, FRIEND);
    expect(removed.ok).toBe(true);
    expect(isFriend(removed.nextState, OWNER, FRIEND)).toBe(false);
    expect(listEntries(removed.nextState, OWNER)).toHaveLength(0);
  });

  it('remove ignore removes only the ignore entry', () => {
    const state = createSocialListState();
    const ignored = addIgnore(state, OWNER, IGNORE, 1_000);
    const removed = removeIgnore(ignored.nextState, OWNER, IGNORE);
    expect(removed.ok).toBe(true);
    expect(isIgnored(removed.nextState, OWNER, IGNORE)).toBe(false);
    expect(listEntries(removed.nextState, OWNER)).toHaveLength(0);
  });

  it('removing a non-present entry is refused', () => {
    const state = createSocialListState();
    expect(removeFriend(state, OWNER, FRIEND).reason).toBe('not-present');
    expect(removeIgnore(state, OWNER, IGNORE).reason).toBe('not-present');
  });

  it('lists are per-owner, never shared across players', () => {
    const state = createSocialListState();
    const a = addFriend(state, 'a', FRIEND, 1_000);
    const b = addIgnore(a.nextState, 'b', IGNORE, 1_000);
    expect(getFriends(b.nextState, 'a')).toHaveLength(1);
    expect(getIgnores(b.nextState, 'a')).toHaveLength(0);
    expect(getFriends(b.nextState, 'b')).toHaveLength(0);
    expect(getIgnores(b.nextState, 'b')).toHaveLength(1);
  });
});
