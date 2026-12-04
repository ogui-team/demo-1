// W1.3 — the shared emote contract: ids, durations, command parsing.
//
// The parse is the whole client/server agreement: the server acts on it and
// the client only ever sends raw text, so a parser that accepts `/wave2` as
// `/wave` would emote on a word the player typed as speech. Unknown input
// must stay observable (null → speech), never silently coerce.

import { describe, expect, it } from 'vitest';
import {
  AVATAR_EMOTE_COMMANDS,
  AVATAR_EMOTE_DURATIONS_MS,
  AVATAR_EMOTE_IDS,
  AVATAR_EMOTE_MESSAGE,
  isAvatarEmoteId,
  parseAvatarEmoteCommand,
} from '@shared/contracts';

describe('avatar emotes — the shared contract', () => {
  it('recognises every command exactly once, lowercase', () => {
    const commands = Object.keys(AVATAR_EMOTE_COMMANDS);
    expect(commands).toHaveLength(AVATAR_EMOTE_IDS.length);
    for (const id of AVATAR_EMOTE_IDS) {
      expect(commands).toContain(`/${id}`);
      expect(AVATAR_EMOTE_COMMANDS[`/${id}`]).toBe(id);
    }
  });

  it('gives every emote a positive, finite duration', () => {
    for (const id of AVATAR_EMOTE_IDS) {
      const ms = AVATAR_EMOTE_DURATIONS_MS[id];
      expect(Number.isFinite(ms)).toBe(true);
      expect(ms).toBeGreaterThan(0);
    }
    // The transient poses are short; the held poses are long but finite (the
    // safety expiry, not "forever").
    expect(AVATAR_EMOTE_DURATIONS_MS.wave).toBeLessThan(10_000);
    expect(AVATAR_EMOTE_DURATIONS_MS.sit).toBeGreaterThan(60_000);
  });

  it('parses exact commands, case- and whitespace-insensitively', () => {
    expect(parseAvatarEmoteCommand('/wave')).toBe('wave');
    expect(parseAvatarEmoteCommand('/WAVE')).toBe('wave');
    expect(parseAvatarEmoteCommand('  /dance  ')).toBe('dance');
    expect(parseAvatarEmoteCommand('/sit')).toBe('sit');
  });

  it('refuses near-misses and non-commands — they stay speech', () => {
    // The black-hole trap: a parse that returns 'wave' for anything starting
    // with '/w' would emote on '/wonderful'. Unknown input is null.
    expect(parseAvatarEmoteCommand('/wave2')).toBeNull();
    expect(parseAvatarEmoteCommand('/waves')).toBeNull();
    expect(parseAvatarEmoteCommand('wave')).toBeNull();
    expect(parseAvatarEmoteCommand('/meeting')).toBeNull();
    expect(parseAvatarEmoteCommand('')).toBeNull();
    expect(parseAvatarEmoteCommand('/me sits down')).toBeNull();
  });

  it('guards the id type, because the wire is untyped JSON', () => {
    // The wire hands this function whatever JSON held, so the non-string cases
    // are cast back to the declared parameter type: that is the input the guard
    // exists to refuse.
    const asWire = (value: unknown): string => value as string;
    expect(isAvatarEmoteId('wave')).toBe(true);
    expect(isAvatarEmoteId(' Wave ')).toBe(false);
    expect(isAvatarEmoteId('wave2')).toBe(false);
    expect(isAvatarEmoteId(asWire(undefined))).toBe(false);
    expect(isAvatarEmoteId(asWire(42))).toBe(false);
    expect(isAvatarEmoteId(asWire(null))).toBe(false);
  });

  it('names the wire message after itself', () => {
    expect(AVATAR_EMOTE_MESSAGE).toBe('AVATAR_EMOTE');
  });
});