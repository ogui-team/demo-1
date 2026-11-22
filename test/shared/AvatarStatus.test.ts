// W1.7 — the /afk /rp /ooc contract: parsing and formatting.
//
// The parse is exact-match by design (like the emote commands): `/afk` and
// `/afk back at six` are statuses, `/aframe` is speech. The formatter is the
// ONE place the nameplate line is built, so the server's broadcast and the
// client's debug state can never disagree.

import { describe, expect, it } from 'vitest';
import {
  AVATAR_STATUS_DURATIONS_MS,
  AVATAR_STATUS_KINDS,
  AVATAR_STATUS_MESSAGE,
  formatAvatarStatus,
  isAvatarStatusKind,
  parseAvatarStatusCommand,
} from '@shared/contracts';

describe('avatar statuses — the shared contract', () => {
  it('parses the bare command, case- and whitespace-insensitively', () => {
    expect(parseAvatarStatusCommand('/afk')).toEqual({ kind: 'afk', text: '' });
    expect(parseAvatarStatusCommand('/AFK')).toEqual({ kind: 'afk', text: '' });
    expect(parseAvatarStatusCommand('  /rp  ')).toEqual({ kind: 'rp', text: '' });
    expect(parseAvatarStatusCommand('/ooc')).toEqual({ kind: 'ooc', text: '' });
  });

  it('takes the trailing note as the status text', () => {
    expect(parseAvatarStatusCommand('/afk back at six')).toEqual({ kind: 'afk', text: 'back at six' });
    expect(parseAvatarStatusCommand('/rp Laurels of the Old Faith')).toEqual({
      kind: 'rp',
      text: 'Laurels of the Old Faith',
    });
  });

  it('refuses near-misses — they stay speech', () => {
    // The black-hole trap: a prefix match would turn `/aframe` into AFK.
    expect(parseAvatarStatusCommand('/aframe')).toBeNull();
    expect(parseAvatarStatusCommand('/afk2')).toBeNull();
    expect(parseAvatarStatusCommand('afk')).toBeNull();
    expect(parseAvatarStatusCommand('')).toBeNull();
    expect(parseAvatarStatusCommand('/me sits down')).toBeNull();
  });

  it('formats the line: the kind, then the note', () => {
    expect(formatAvatarStatus('afk', '')).toBe('AFK');
    expect(formatAvatarStatus('afk', 'back at six')).toBe('AFK — back at six');
    expect(formatAvatarStatus('rp', 'Laurels of the Old Faith')).toBe('RP — Laurels of the Old Faith');
    // A whitespace note formats as the bare kind, never a dangling dash.
    expect(formatAvatarStatus('ooc', '   ')).toBe('OOC');
  });

  it('holds every kind for a finite, positive duration', () => {
    for (const kind of AVATAR_STATUS_KINDS) {
      const ms = AVATAR_STATUS_DURATIONS_MS[kind];
      expect(Number.isFinite(ms)).toBe(true);
      expect(ms).toBeGreaterThan(0);
    }
    expect(AVATAR_STATUS_MESSAGE).toBe('PLAYER_STATUS');
    expect(isAvatarStatusKind('afk')).toBe(true);
    expect(isAvatarStatusKind('AFK')).toBe(false);
    expect(isAvatarStatusKind('busy')).toBe(false);
  });
});