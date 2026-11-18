// The chat slash-command contract.
//
// `/me` is the RP emote. It is resolved on the SERVER (`ChatSystem.handleChatSend`)
// from the pure `parseChatCommand` in shared contracts, so this suite pins the
// parse itself — the half both sides are allowed to know — and the server suite
// (`test/server/ChatEmote.test.ts`) pins what the authority does with the result.
//
// The edge cases here are not decoration. Each one is a way a player could lose a
// message or leak one to the wrong audience:
//
//   `/method`      must NOT become an emote (a sentence starting with a word that
//                  happens to begin with "/me")
//   `/ME`          must work (people type caps)
//   `/me` alone    must be reported as an EMPTY COMMAND, not as ordinary speech —
//                  otherwise the literal text "/me" is broadcast instead
//   `  /me  waves` must trim, or the action reads as ` waves `

import { describe, expect, it } from 'vitest';
import { CHAT_EMOTE_COMMAND, parseChatCommand } from '@shared/contracts';

describe('parseChatCommand — /me', () => {
  it('turns a /me line into an action with the token stripped', () => {
    expect(parseChatCommand('/me sits by the fire')).toEqual({
      type: 'emote',
      action: 'sits by the fire',
    });
  });

  it('is case-insensitive on the command token', () => {
    expect(parseChatCommand('/ME waves')).toEqual({ type: 'emote', action: 'waves' });
    expect(parseChatCommand('/Me waves')).toEqual({ type: 'emote', action: 'waves' });
  });

  it('trims the padding around the action', () => {
    expect(parseChatCommand('   /me    waves slowly   ')).toEqual({
      type: 'emote',
      action: 'waves slowly',
    });
  });

  it('reports a command with no action as empty, not as speech', () => {
    // THE DISTINCTION THAT MATTERS. `not-a-command` means "broadcast this text";
    // `empty-command` means "the player asked for an emote and gave it nothing".
    // Collapsing them broadcasts the literal line "/me" to the local channel.
    expect(parseChatCommand('/me')).toEqual({ type: 'empty-command', command: '/me' });
    expect(parseChatCommand('/me    ')).toEqual({ type: 'empty-command', command: '/me' });
    expect(parseChatCommand('/me\t')).toEqual({ type: 'empty-command', command: '/me' });
  });

  it('does not treat a word that merely starts with /me as a command', () => {
    // The command is a WHOLE TOKEN. `/method acting` is a sentence about
    // acting, and the player who typed it did not ask for it to be whispered
    // to 64 metres.
    expect(parseChatCommand('/method acting is hard')).toEqual({ type: 'not-a-command' });
    expect(parseChatCommand('/message')).toEqual({ type: 'not-a-command' });
    expect(parseChatCommand('/memes')).toEqual({ type: 'not-a-command' });
  });

  it('leaves ordinary speech alone', () => {
    expect(parseChatCommand('hello there')).toEqual({ type: 'not-a-command' });
    expect(parseChatCommand('')).toEqual({ type: 'not-a-command' });
    expect(parseChatCommand('   ')).toEqual({ type: 'not-a-command' });
  });

  it('does not decide the channel — that is the authority\u2019s job', () => {
    // The parse answers "what did they type". The server answers "who hears it".
    // Keeping the range rule out of the parse is what stops a second copy of
    // `CHAT_LOCAL_RANGE_M`'s audience from existing here.
    const parsed = parseChatCommand('/me bows');
    expect(parsed).not.toHaveProperty('channel');
    expect(JSON.stringify(parsed)).not.toContain('local');
  });

  it('exposes the command token so no caller hardcodes the string', () => {
    // `ChatWindow`'s hint text and any future help entry read this. A literal
    // '/me' in a second place is a second owner of the spelling.
    expect(CHAT_EMOTE_COMMAND).toBe('/me');
    expect(parseChatCommand(`${CHAT_EMOTE_COMMAND} kneels`)).toEqual({
      type: 'emote',
      action: 'kneels',
    });
  });
});
