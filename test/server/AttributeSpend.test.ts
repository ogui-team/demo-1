/**
 * `spendAttributePoint` — the server route behind in-game attribute spending.
 *
 * WHAT THIS GUARDS
 * ----------------
 * The spend is a PROGRESSION action, not a sheet edit, and that distinction is
 * the whole authority shape:
 *  - The played lock (`playedAt`) freezes the CREATE sheet against a stale
 *    browser re-post — and a stale re-post must NOT roll a spend back (the
 *    sheet in localStorage is one spend behind forever, which is precisely why
 *    the stats screen reads the server record instead).
 *  - The budget is level-scaled and stateless; a level-up through `awardXp`
 *    grows it without any balance bookkeeping.
 *  - A refusal is a reason string the client displays, not a thrown error —
 *    and a prototyped stat name (`toString`) must be refused by the exact-set
 *    membership, not accepted by an `in` check.
 *
 * MUTATION-CHECKED: relaxing the played lock (accepting a createOrFetch sheet
 * write after playing) fails the stale-roll-back test; replacing the exact-set
 * with `stat in allocation` fails the prototype test; capping at the creation
 * budget fails the two level-scaled tests.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const routeRegistry = vi.hoisted(() => ({
  get: [] as Array<{ pattern: string; handler: unknown }>,
  post: [] as Array<{ pattern: string; handler: unknown }>,
  delete: [] as Array<{ pattern: string; handler: unknown }>,
}));

// The express surface is route-capture only: this suite exercises the handler
// functions, never a listener.
vi.mock('express', () => {
  const router = {
    use: vi.fn(),
    get: vi.fn((pattern: string, ...handlers: unknown[]) => {
      routeRegistry.get.push({ pattern, handler: handlers[handlers.length - 1] });
    }),
    post: vi.fn((pattern: string, ...handlers: unknown[]) => {
      routeRegistry.post.push({ pattern, handler: handlers[handlers.length - 1] });
    }),
    delete: vi.fn(),
    put: vi.fn(),
  };
  return { default: vi.fn(), Router: vi.fn(() => router) };
});

vi.mock('node:https', async () => ({
  request: () => { throw new Error('[attributes-spend] https is blocked in this suite') },
}));
vi.mock('node:http', async () => ({
  request: () => { throw new Error('[attributes-spend] http is blocked in this suite') },
}));
vi.mock('node:net', () => ({
  Socket: class { constructor() { throw new Error('sockets are disabled in this suite') } },
  TLSSocket: class { constructor() { throw new Error('sockets are disabled in this suite') } },
  createConnection: () => { throw new Error('sockets are disabled in this suite') },
  connect: () => { throw new Error('sockets are disabled in this suite') },
}));

// File-backed singletons → in-memory instances per module, mirroring
// AuthRoutes.test.ts. The captured instance is what the ROUTE handlers read;
// the store-level describe mints its own stores directly.
const routeStoreRef = vi.hoisted(() => ({ store: null as unknown }));
vi.mock('../../server/src/auth/character-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../server/src/auth/character-store')>();
  const store = new actual.InMemoryCharacterStore();
  routeStoreRef.store = store as unknown;
  return { ...actual, characterStore: store };
});

import { oauthRouter } from '../../server/src/auth/oauth-routes';
import { InMemoryCharacterStore, type CharacterRecord } from '../../server/src/auth/character-store';
import { FRONTIER_ARCHETYPES, FRONTIER_ATTRIBUTE_POINTS } from '@shared/contracts';

const VANGUARD_BASE = FRONTIER_ARCHETYPES.vanguard.baseAllocation;

function sheet(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'Sheet Holder',
    archetypeId: 'vanguard',
    allocation: { ...VANGUARD_BASE },
    ...overrides,
  };
}

interface TestStore {
  createOrFetch(owner: string, request: unknown, now?: number): { character: CharacterRecord; created: boolean; locked: boolean; updated: boolean };
  markPlayed(id: string, now?: number): boolean;
  awardXp(id: string, amount: number, now?: number): { character: CharacterRecord; levelsGained: number; creditsEarned: number } | null;
  spendAttributePoint(owner: string, id: string, stat: string, now?: number): { character: CharacterRecord } | { refused: string };
  findById(id: string): CharacterRecord | null;
  clear(): void;
}

const store = () => new InMemoryCharacterStore() as unknown as TestStore;

const OWN_A = 'usr_owner_a';

function createPlayedCharacter(target: TestStore = store(), owner = OWN_A, xp = 0): CharacterRecord {
  const created = target.createOrFetch(owner, sheet());
  target.markPlayed(created.character.characterId, 1_000);
  expect(created.locked).toBe(false);
  if (xp > 0) {
    const awarded = target.awardXp(created.character.characterId, xp, 1_001);
    expect(awarded).not.toBeNull();
    return awarded!.character;
  }
  return created.character;
}

describe('CharacterStore.spendAttributePoint (store level)', () => {
  let target: TestStore;

  beforeEach(() => {
    target = store();
  });

  it('spends one point on a primary and recomputes the balance from the record', () => {
    const played = createPlayedCharacter(target);
    const before = played.allocation.strength;
    const result = target.spendAttributePoint(OWN_A, played.characterId, 'strength');
    if (!('character' in result)) throw new Error(`expected a spend, got refusal ${JSON.stringify(result)}`);
    expect(result.character.allocation.strength).toBe(before + 1);
    // Determinism: everything else on the record is untouched, notably the
    // level/exp pair that OWNS the budget.
    expect(result.character.level).toBe(played.level);
    expect(result.character.exp).toBe(played.exp);
    expect(result.character.skills).toEqual(played.skills);
  });

  it('refuses with a reason on an unknown stat — including prototype names', () => {
    const played = createPlayedCharacter(target);
    for (const bad of ['charisma', 'toString', '__proto__', 'constructor', '']) {
      const result = target.spendAttributePoint(OWN_A, played.characterId, bad);
      expect(result, `stat ${JSON.stringify(bad)}`).toEqual({ refused: 'Unknown attribute.' });
    }
    // Nothing was spent anywhere by the failed attempts.
    expect(target.findById(played.characterId)?.allocation.strength).toBe(played.allocation.strength);
  });

  it('refuses on an unknown character and on a stranger’s character', () => {
    const played = createPlayedCharacter(target);
    expect(target.spendAttributePoint(OWN_A, 'chr_nosuchcharacter', 'strength')).toEqual({ refused: 'Unknown character.' });
    expect(target.spendAttributePoint('usr_other', played.characterId, 'strength')).toEqual({ refused: 'Unknown character.' });
  });

  it('level-ups grow the budget with no separate balance: XP then spends, five per level', () => {
    const played = createPlayedCharacter(target);
    // Enough XP to jump several levels; FRONTIER_ATTRIBUTE_POINTS × 10 is the
    // rounding-free jump the existing auth suite uses.
    const leveled = target.awardXp(played.characterId, FRONTIER_ATTRIBUTE_POINTS * 10, 1_002);
    expect(leveled).not.toBeNull();
    const level = leveled!.character.level;
    // Spend until refusal: every level-earned point plus the creation fifteen
    // must be available, and the NEXT one must refuse with a reason.
    let spent = 0;
    let last: { character: CharacterRecord } | { refused: string };
    do {
      last = target.spendAttributePoint(OWN_A, played.characterId, 'vitality');
      if ('character' in last) spent += 1;
    } while ('character' in last);
    expect(spent).toBe(5 * (level - 1) + FRONTIER_ATTRIBUTE_POINTS); // creation fifteen included
    expect((last as { refused: string }).refused).toBe('No attribute points to spend.');
  });

  it('a played character’s sheet cannot be rolled back by a stale createOrFetch re-post', () => {
    const played = createPlayedCharacter(target);
    const id = played.characterId;
    const first = target.spendAttributePoint(OWN_A, id, 'strength');
    if (!('character' in first)) throw new Error('expected first spend to succeed');
    // The browser re-post joins with the sheet it still holds, one spend behind.
    const rejoined = target.createOrFetch(OWN_A, sheet());
    // The stale sheet is RECOGNISED as a different (stale) intention: the lock
    // refuses to overwrite, and the STORED allocation keeps the spend.
    expect(rejoined.updated).toBe(false);
    const after = target.findById(id);
    expect(after?.allocation.strength).toBe(first.character.allocation.strength);
  });
});

 // ── Route level ───────────────────────────────────────────────────────────────

type RouteEntry = { pattern: string; handler: (req: unknown, res: unknown) => void };
type Handler = (req: unknown, res: FakeResponse) => void;

interface FakeResponse {
  statusCode: number;
  payload: Record<string, unknown> | undefined;
  status(code: number): FakeResponse;
  json(body: Record<string, unknown>): FakeResponse;
}

function makeResponse(): FakeResponse {
  const res: FakeResponse = {
    statusCode: 200,
    payload: undefined,
    status(code: number) { res.statusCode = code; return res; },
    json(body: Record<string, unknown>) { res.payload = body; return res; },
  };
  return res;
}

function matchRoute(entries: RouteEntry[], path: string): Handler {
  const sorted = [...entries].sort((a, b) => b.pattern.length - a.pattern.length);
  for (const { pattern, handler } of sorted) {
    const prefix = pattern.split('/:')[0];
    if (path.startsWith(prefix + '/') || (path === prefix && !pattern.includes(':'))) {
      return handler as Handler;
    }
  }
  throw new Error(`no handler for ${path} (registered: ${entries.map((e) => e.pattern).join(', ')})`);
}

const routeStore = () => routeStoreRef.store as {
  createOrFetch(owner: string, request: unknown, now?: number): { character: { characterId: string } };
  markPlayed(id: string, now?: number): boolean;
};

describe('POST /auth/characters/:id/attributes (route level)', () => {
  let ownerId: string;

  beforeEach(() => {
    process.env.GOOGLE_CLIENT_ID = 'google-client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'google-client-secret';
    process.env.DISCORD_CLIENT_ID = 'discord-client-id';
    process.env.DISCORD_CLIENT_SECRET = 'discord-client-secret';
    process.env.SERVER_HTTP_URL = 'https://example.test';
    process.env.RENDER_EXTERNAL_URL = '';
    expect(oauthRouter).toBeTruthy();
    ownerId = `usr_route_${Math.floor(Math.random() * 1e9).toString(16)}`;
  });

  function spent(): { characterId: string; ownerId: string } {
    const created = routeStore().createOrFetch(ownerId, sheet());
    routeStore().markPlayed(created.character.characterId, 1_000);
    return { characterId: created.character.characterId, ownerId };
  }

  function post(body: Record<string, unknown>, characterId: string, userId = ownerId, withIdentity = true): FakeResponse {
    const handler = matchRoute(routeRegistry.post as RouteEntry[], `/characters/${characterId}/attributes`);
    const res = makeResponse();
    handler({
      body,
      params: { id: characterId },
      authContext: withIdentity ? {
        identitySnapshot: {
          userId,
          isGuest: false,
          permissions: ['play'],
          provider: 'google',
          sessionId: 'sess_1',
        },
      } : null,
      headers: {},
    }, res);
    return res;
  }

  it('spends and answers the server-truth balance with the sheet', () => {
    const { characterId } = spent();
    const res = post({ stat: 'strength' }, characterId);
    expect(res.statusCode).toBe(200);
    expect(res.payload?.ok).toBe(true);
    const character = res.payload?.character as { allocation?: Record<string, number>; archetypeId?: string; level?: number } | undefined;
    expect(character?.allocation?.strength).toBe(VANGUARD_BASE.strength + 1);
    // The balance is answered FROM the response, as the screen consumes it —
    // the panel re-renders from this number, never from its own arithmetic.
    expect(typeof res.payload?.pointsRemaining).toBe('number');
    expect(res.payload?.pointsRemaining).toBeGreaterThan(0);
  });

  it('a game refusal is 200-with-reason, and a malformed body is 400', () => {
    const { characterId } = spent();
    const refused = post({ stat: 'spear_skill' }, characterId);
    expect(refused.statusCode).toBe(200);
    expect(refused.payload?.ok).toBe(false);
    expect(typeof refused.payload?.refused).toBe('string');
    const malformed = post({}, characterId);
    expect(malformed.statusCode).toBe(400);
    const noIdentity = post({ stat: 'strength' }, characterId, '', false);
    expect(noIdentity.statusCode).toBe(401);
  });
});
