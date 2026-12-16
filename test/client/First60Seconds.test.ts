import { describe, expect, it } from 'vitest';
import {
  CODE_OF_CONDUCT,
  buildChatReport,
  filterChatMessage,
  spawnHintText,
} from '../../client/src/2-systems/gameplay/systems/feel/First60Seconds';

describe('spawnHintText', () => {
  it('says sunwell meadow only for the Sunwell starting zone', () => {
    expect(spawnHintText({ archetypeId: 'vanguard', sunwellSpawn: true })).toBe('arriving at sunwell meadow');
    expect(spawnHintText({ archetypeId: 'vanguard' })).toBe('your journey begins here');
  });
});

describe('Code of Conduct', () => {
  it('ships both locales with non-empty rules', () => {
    expect(CODE_OF_CONDUCT['de-DE'].lines.length).toBeGreaterThan(0);
    expect(CODE_OF_CONDUCT['en-US'].lines.length).toBeGreaterThan(0);
    expect(CODE_OF_CONDUCT['de-DE'].title).not.toBe(CODE_OF_CONDUCT['en-US'].title);
  });
});

describe('filterChatMessage', () => {
  it('allows normal chatter and redacts invites/urls/pings', () => {
    expect(filterChatMessage('hello fellow adventurer').allowed).toBe(true);
    const invite = filterChatMessage('join discord.gg/abc');
    expect(invite.allowed).toBe(false);
    expect(invite.reason).toBe('invite_link');
    const url = filterChatMessage('see http://example.com/x');
    expect(url.allowed).toBe(false);
    expect(url.reason).toBe('url');
    const ping = filterChatMessage('hey @everyone');
    expect(ping.allowed).toBe(false);
    expect(ping.reason).toBe('mention_ping');
  });
});

describe('buildChatReport', () => {
  it('builds a bug report with the context and a bounded description', () => {
    const r = buildChatReport('x'.repeat(5000), { messageId: 'm1', fromAccountId: 'p2', reason: 'harassment' }, 'p1');
    expect(r.kind).toBe('bug');
    expect(r.severity).toBe('medium');
    expect(r.context.reason).toBe('harassment');
    expect(r.description.length).toBe(1000);
  });
});
