// @vitest-environment node

// File: test/server/AuthRoutes.test.ts
//
// INTEGRATION COVER FOR THE AUTH HTTP ROUTES
// ==========================================
// `oauth-routes.ts` mounts POST/GET/DELETE /auth/characters, POST /auth/refresh,
// POST /auth/logout and GET /auth/snapshot. The unit tests cover the stores and
// the JWT in isolation, but no test drives these handlers as handlers: a route
// that reads `req.body.ownerUserId` instead of `req.authContext` would pass
// every store test and still hand one player's character to another.
//
// The handlers are extracted from a mocked express router (the same pattern as
// OAuthCallbackGuards.test.ts), then invoked with fake request/response objects.
// The auth stores are replaced with in-memory instances so nothing touches disk
// and no two tests share state through the file-backed singletons.

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

const routeRegistry = vi.hoisted(() => ({
  get: new Array<RouteEntry>(),
  post: new Array<RouteEntry>(),
  delete: new Array<RouteEntry>(),
}))

const characterStoreRef = vi.hoisted(() => ({
  store: null as { markPlayed: (id: string, now?: number) => boolean; awardXp: (id: string, amount: number, now?: number) => { character: { characterId: string } | null; levelsGained: number; creditsEarned: number } | null; count: () => number; clear: () => void; findById: (id: string) => { characterId: string; name: string; archetypeId: string; playedAt: number | null } | null } | null,
}))

vi.mock('express', () => {
  const router = {
    use: vi.fn(),
    get: vi.fn((path: string, ...handlers: never[]) => {
      routeRegistry.get.push({ pattern: path, handler: handlers[handlers.length - 1] })
      return router
    }),
    post: vi.fn((path: string, ...handlers: never[]) => {
      routeRegistry.post.push({ pattern: path, handler: handlers[handlers.length - 1] })
      return router
    }),
    delete: vi.fn((path: string, ...handlers: never[]) => {
      routeRegistry.delete.push({ pattern: path, handler: handlers[handlers.length - 1] })
      return router
    }),
    put: vi.fn(),
  }
  return { default: vi.fn(), Router: vi.fn(() => router) }
})

// Nothing here speaks to the network; block every socket surface so a
// future provider URL on http cannot become a live call.
vi.mock('node:https', async () => ({
  request: () => { throw new Error('[auth-routes] https is blocked in this suite') },
}))
vi.mock('node:http', async () => ({
  request: () => { throw new Error('[auth-routes] http is blocked in this suite') },
}))
vi.mock('node:net', () => {
  const blocked = (): never => {
    throw new Error('[auth-routes] node:net is mocked — outbound sockets are disabled in this suite')
  }
  class BlockedSocket {
    constructor() {
      blocked()
    }
  }
  const stub = { Socket: BlockedSocket, TLSSocket: BlockedSocket, createConnection: blocked, connect: blocked }
  return { ...stub, default: stub }
})

// File-backed singletons → in-memory instances per module. The character store
// instance is captured so tests can mark sheets played / award XP on the exact
// store the handlers read from.
vi.mock('../../server/src/auth/user-identity-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../server/src/auth/user-identity-store')>()
  return { ...actual, userIdentityStore: new actual.InMemoryUserIdentityStore() }
})
vi.mock('../../server/src/auth/session-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../server/src/auth/session-store')>()
  return { ...actual, sessionStore: new actual.InMemorySessionStore() }
})
vi.mock('../../server/src/auth/character-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../server/src/auth/character-store')>()
  const store = new actual.InMemoryCharacterStore()
  characterStoreRef.store = store as never
  return { ...actual, characterStore: store }
})

import { oauthRouter } from '../../server/src/auth/oauth-routes'
import {
  FRONTIER_ARCHETYPES,
  FRONTIER_ATTRIBUTE_POINTS,
  resolveAuthoritativeCharacter,
} from '@shared/contracts'

const VANGUARD_BASE = FRONTIER_ARCHETYPES.vanguard.baseAllocation

function sheet(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'Aurelia',
    archetypeId: 'vanguard',
    allocation: { ...VANGUARD_BASE },
    ...overrides,
  }
}

interface CharacterRecord {
  characterId: string
  ownerUserId?: string
  name?: string
  archetypeId?: string
  hardcore?: boolean
  jobId?: string
  gender?: string
  skills?: Record<string, unknown>
  [key: string]: unknown
}

interface AuthPayload {
  ok?: boolean
  created?: boolean
  locked?: boolean
  updated?: boolean
  deleted?: string
  character?: CharacterRecord | null
  characters?: unknown[]
  error?: unknown
  field?: unknown
  refused?: unknown
  gameApiJwt?: unknown
  expiresInSeconds?: number
  identitySnapshot?: unknown
  [key: string]: unknown
}

interface FakeResponse {
  statusCode: number
  payload: AuthPayload | undefined
  setHeader: (key: string, value: string) => void
  status: (code: number) => FakeResponse
  json: (body: unknown) => FakeResponse
}

function makeResponse(): FakeResponse {
  const res: FakeResponse = {
    statusCode: 200,
    payload: undefined,
    setHeader: () => undefined,
    status(code: number) { res.statusCode = code; return res },
    json(body: unknown) { res.payload = body as AuthPayload; return res },
  }
  return res
}

type RouteEntry = { pattern: string; handler: (...args: never[]) => unknown }
type Handler = (req: unknown, res: FakeResponse) => unknown | Promise<unknown>

// Turn an express path like /characters/:id into a matcher that also accepts
// concrete paths like /characters/chr_abc.... Longer (more specific) patterns
// win, so /characters/:id/spend is tried before /characters.
// Parameterized routes (containing ":") match segment-by-segment, so two
// routes sharing a prefix (`/characters/:id/spend` and `/characters/:id/
// attributes`) cannot shadow each other: the old prefix + length sort
// returned whichever pattern was LONGEST, which silently pointed every
// `/spend` request at the attributes handler the moment that route landed.
function matchRoute(entries: RouteEntry[], path: string): Handler | null {
  const pathParts = path.split('/').filter(Boolean)
  for (const { pattern, handler } of entries) {
    const patternParts = pattern.split('/').filter(Boolean)
    if (patternParts.length !== pathParts.length) continue
    const matches = patternParts.every((part, index) =>
      part.startsWith(':') || part === pathParts[index],
    )
    if (matches) return handler as unknown as Handler
  }
  return null
}

function handlerFor(method: 'get' | 'post' | 'delete', path: string): Handler {
  const entries = method === 'get' ? routeRegistry.get : method === 'post' ? routeRegistry.post : routeRegistry.delete
  const found = matchRoute(entries, path)
  if (!found) {
    const listed = entries.map((e) => e.pattern).join(', ')
    throw new Error(`no ${method.toUpperCase()} handler registered for ${path} (registered: ${listed})`)
  }
  return found
}

function authContext(userId: string, isGuest = false) {
  return {
    authState: isGuest ? 'guest' : 'authenticated',
    sessionId: isGuest ? null : 'sess_1',
    identitySnapshot: {
      userId,
      isGuest,
      permissions: ['play'],
      provider: isGuest ? 'guest' : 'google',
      sessionId: isGuest ? null : 'sess_1',
    },
    gameApiJwt: 'test-token',
  }
}

function makeRequest(overrides: {
  query?: Record<string, unknown>
  body?: Record<string, unknown>
  params?: Record<string, string>
  authContext?: ReturnType<typeof authContext> | null
} = {}): unknown {
  return {
    query: overrides.query ?? {},
    body: overrides.body ?? {},
    params: overrides.params ?? {},
    authContext: overrides.authContext ?? null,
    headers: {},
  }
}

beforeEach(() => {
  process.env.GOOGLE_CLIENT_ID = 'google-client-id'
  process.env.GOOGLE_CLIENT_SECRET = 'google-client-secret'
  process.env.DISCORD_CLIENT_ID = 'discord-client-id'
  process.env.DISCORD_CLIENT_SECRET = 'discord-client-secret'
  process.env.SERVER_HTTP_URL = 'https://example.test'
  process.env.RENDER_EXTERNAL_URL = ''
  expect(oauthRouter).toBeTruthy()
  characterStoreRef.store!.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('POST /auth/characters — create-or-fetch bound to the caller', () => {
  it('creates a character on the first call and reports created', () => {
    const res = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet(),
      authContext: authContext('usr_abc'),
    }), res)

    expect(res.statusCode).toBe(201)
    expect(res.payload?.ok).toBe(true)
    expect(res.payload?.created).toBe(true)
    expect(res.payload?.locked).toBe(false)
    expect(res.payload?.character?.characterId).toMatch(/^chr_[0-9a-f]{32}$/)
    expect(res.payload?.character?.ownerUserId).toBe('usr_abc')
    expect(characterStoreRef.store!.count()).toBe(1)
  })

  it('does not let a second unnamed call replace a played sheet', () => {
    const res1 = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet({ name: 'Aurelia' }),
      authContext: authContext('usr_abc'),
    }), res1)
    const firstId = res1.payload?.character?.characterId as string

    // Mark it played (simulating the join path) on the store the handlers read.
    characterStoreRef.store!.markPlayed(firstId, 1_000)

    const res2 = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet({ name: 'Cheater', archetypeId: 'arcanist' }),
      authContext: authContext('usr_abc'),
    }), res2)

    expect(res2.statusCode).toBe(201)
    expect(res2.payload?.created).toBe(true)
    expect(res2.payload?.character?.characterId).not.toBe(firstId)
    const played = characterStoreRef.store!.findById(firstId)
    expect(played?.name).toBe('Aurelia')
    expect(played?.archetypeId).toBe('vanguard')
    expect(characterStoreRef.store!.count()).toBe(2)
  })

  it('names a played character and returns it locked, unreplaced', () => {
    const res1 = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet({ name: 'Aurelia' }),
      authContext: authContext('usr_abc'),
    }), res1)
    const firstId = res1.payload?.character?.characterId as string

    // Mark it played (simulating the join path) on the store the handlers read.
    expect(characterStoreRef.store!.markPlayed(firstId, 1_000)).toBe(true)

    const res2 = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet({
        characterId: firstId,
        name: 'Cheater',
        archetypeId: 'arcanist',
        allocation: { ...FRONTIER_ARCHETYPES.arcanist.baseAllocation },
      }),
      authContext: authContext('usr_abc'),
    }), res2)

    expect(res2.statusCode).toBe(200)
    expect(res2.payload?.locked).toBe(true)
    expect(res2.payload?.updated).toBe(false)
    expect(res2.payload?.character?.characterId).toBe(firstId)
    expect(res2.payload?.character?.name).toBe('Aurelia')
  })

  it('refuses another player\'s characterId — the claim is powerless', () => {
    const victimRes = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet({ name: 'Victim', hardcore: true }),
      authContext: authContext('usr_victim'),
    }), victimRes)
    const victimId = victimRes.payload?.character?.characterId as string

    const attackerRes = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet({ characterId: victimId, name: 'Attacker', hardcore: false }),
      authContext: authContext('usr_attacker'),
    }), attackerRes)

    expect(attackerRes.statusCode).toBe(201)
    expect(attackerRes.payload?.created).toBe(true)
    expect(attackerRes.payload?.character?.characterId).not.toBe(victimId)
    expect(attackerRes.payload?.character?.name).toBe('Attacker')
    expect(attackerRes.payload?.character?.hardcore).toBe(false)
  })

  it('keeps hardcore, jobId and gender on the record', () => {
    const res = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet({ hardcore: true, jobId: 'thief', gender: 'feminine' }),
      authContext: authContext('usr_abc'),
    }), res)

    expect(res.statusCode).toBe(201)
    expect(res.payload?.character?.hardcore).toBe(true)
    expect(res.payload?.character?.jobId).toBe('thief')
    expect(res.payload?.character?.gender).toBe('feminine')
  })

  it('rejects an unknown class and names the field', () => {
    const res = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet({ archetypeId: 'wizard' }),
      authContext: authContext('usr_abc'),
    }), res)

    expect(res.statusCode).toBe(400)
    expect(res.payload?.ok).toBe(false)
    expect(String(res.payload?.error)).toMatch(/archetypeId must be a known class/)
    expect(res.payload?.field).toMatch(/archetypeId/)
  })

  it('rejects an over-budget allocation rather than clamping it', () => {
    const res = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet({ allocation: { strength: 999, dexterity: 10, vitality: 22, energy: 8 } }),
      authContext: authContext('usr_abc'),
    }), res)

    expect(res.statusCode).toBe(400)
    expect(res.payload?.field).toMatch(/archetypeId\/allocation/)
  })

  it('treats a non-boolean hardcore as false, never true', () => {
    const resA = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet({ hardcore: 'no' }),
      authContext: authContext('usr_a'),
    }), resA)
    expect(resA.payload?.character?.hardcore).toBe(false)

    const resB = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet({ hardcore: 1 }),
      authContext: authContext('usr_b'),
    }), resB)
    expect(resB.payload?.character?.hardcore).toBe(false)

    const resC = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet({ hardcore: true }),
      authContext: authContext('usr_c'),
    }), resC)
    expect(resC.payload?.character?.hardcore).toBe(true)
  })

  it('coerces an unknown job and gender instead of refusing the whole sheet', () => {
    const res = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet({ jobId: 'assassin', gender: 'other' }),
      authContext: authContext('usr_abc'),
    }), res)

    expect(res.statusCode).toBe(201)
    expect(res.payload?.character?.jobId).toBe('neutral')
    expect(res.payload?.character?.gender).toBe('neutral')
  })

  it('refuses a request with no identity', () => {
    const res = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet(),
      authContext: null,
    }), res)

    expect(res.statusCode).toBe(401)
    expect(res.payload?.ok).toBe(false)
  })
})

describe('GET /auth/characters — list the caller\'s characters', () => {
  it('returns the list most-recently-updated first, with the latest under `character`', () => {
    // Control time so the two characters get distinct updatedAt values.
    let now = 1_700_000_000_000
    const dateSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)

    const r1 = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet({ name: 'Aurelia' }),
      authContext: authContext('usr_abc', false),
    }), r1)
    now += 1000

    const r2 = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet({ name: 'Bastian' }),
      authContext: authContext('usr_abc', false),
    }), r2)

    const list = makeResponse()
    handlerFor('get', '/characters')(makeRequest({
      authContext: authContext('usr_abc', false),
    }), list)

    dateSpy.mockRestore()

    expect(list.statusCode).toBe(200)
    expect(list.payload?.ok).toBe(true)
    const names = (list.payload?.characters as unknown[]).map((c: unknown) => (c as { name: string }).name)
    expect(names).toEqual(['Bastian', 'Aurelia'])
    expect(list.payload?.character?.name).toBe('Bastian')
  })

  it('returns an empty list for an identity with no characters', () => {
    const res = makeResponse()
    handlerFor('get', '/characters')(makeRequest({
      authContext: authContext('usr_nobody', false),
    }), res)

    expect(res.statusCode).toBe(200)
    expect(res.payload?.characters).toEqual([])
    expect(res.payload?.character).toBeNull()
  })

  it('refuses without an identity', () => {
    const res = makeResponse()
    handlerFor('get', '/characters')(makeRequest({
      authContext: null,
    }), res)

    expect(res.statusCode).toBe(401)
  })
})

describe('DELETE /auth/characters/:id — delete an owned character', () => {
  it('deletes a character the caller owns', () => {
    const r1 = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet({ name: 'Aurelia' }),
      authContext: authContext('usr_abc'),
    }), r1)
    const id = r1.payload?.character?.characterId as string

    const res = makeResponse()
    handlerFor('delete', `/characters/${id}`)(makeRequest({
      params: { id },
      authContext: authContext('usr_abc'),
    }), res)

    expect(res.statusCode).toBe(200)
    expect(res.payload?.ok).toBe(true)
    expect(res.payload?.deleted).toBe(id)
  })

  it('does not reveal whether an id belongs to another identity', () => {
    const victim = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet({ name: 'Victim' }),
      authContext: authContext('usr_victim'),
    }), victim)
    const victimId = victim.payload?.character?.characterId as string

    const res = makeResponse()
    handlerFor('delete', `/characters/${victimId}`)(makeRequest({
      params: { id: victimId },
      authContext: authContext('usr_attacker'),
    }), res)

    expect(res.statusCode).toBe(404)
    expect(res.payload?.ok).toBe(false)
  })

  it('refuses a malformed id', () => {
    const res = makeResponse()
    // The path matches the route pattern; the MALICIOUS id travels in the
    // params (what the handler actually reads). The old prefix matcher let
    // `/characters/../../etc/passwd` reach the handler through the path, but
    // express itself never routes an un-normalized traversal path — the
    // handler-level guard is what this case pins.
    handlerFor('delete', '/characters/chr_x')(makeRequest({
      params: { id: '../../etc/passwd' },
      authContext: authContext('usr_abc'),
    }), res)

    expect(res.statusCode).toBe(404)
  })

  it('refuses without an identity', () => {
    const res = makeResponse()
    handlerFor('delete', '/characters/chr_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')(makeRequest({
      params: { id: 'chr_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
      authContext: null,
    }), res)

    expect(res.statusCode).toBe(401)
  })
})

describe('POST /auth/characters/:id/spend — spend a skill point', () => {
  it('spends a skill point on an owned character', () => {
    const r1 = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet(),
      authContext: authContext('usr_abc'),
    }), r1)
    const id = r1.payload?.character?.characterId as string

    // Award 150 XP: enough to reach level 2 (threshold 100) and earn 1 skill credit.
    characterStoreRef.store!.awardXp(id, FRONTIER_ATTRIBUTE_POINTS * 10)

    const res = makeResponse()
    handlerFor('post', `/characters/${id}/spend`)(makeRequest({
      params: { id },
      body: { nodeId: 'vit_toughness' },
      authContext: authContext('usr_abc'),
    }), res)

    expect(res.statusCode).toBe(200)
    expect(res.payload?.ok).toBe(true)
    expect(res.payload?.character?.skills?.['vit_toughness']).toBe(1)
  })

  it('refuses when the character has no credits', () => {
    const r1 = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet(),
      authContext: authContext('usr_abc'),
    }), r1)
    const id = r1.payload?.character?.characterId as string

    const res = makeResponse()
    handlerFor('post', `/characters/${id}/spend`)(makeRequest({
      params: { id },
      body: { nodeId: 'vit_toughness' },
      authContext: authContext('usr_abc'),
    }), res)

    expect(res.statusCode).toBe(200)
    expect(res.payload?.ok).toBe(false)
    expect(res.payload?.refused).toBeDefined()
  })

  it('refuses a stranger\'s character', () => {
    const victim = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet(),
      authContext: authContext('usr_victim'),
    }), victim)
    const victimId = victim.payload?.character?.characterId as string

    const res = makeResponse()
    handlerFor('post', `/characters/${victimId}/spend`)(makeRequest({
      params: { id: victimId },
      body: { nodeId: 'vit_toughness' },
      authContext: authContext('usr_attacker'),
    }), res)

    expect(res.statusCode).toBe(200)
    expect(res.payload?.ok).toBe(false)
    expect(res.payload?.refused).toBe('Unknown character.')
  })

  it('requires a nodeId', () => {
    const r1 = makeResponse()
    handlerFor('post', '/characters')(makeRequest({
      body: sheet(),
      authContext: authContext('usr_abc'),
    }), r1)
    const id = r1.payload?.character?.characterId as string

    const res = makeResponse()
    handlerFor('post', `/characters/${id}/spend`)(makeRequest({
      params: { id },
      body: {},
      authContext: authContext('usr_abc'),
    }), res)

    expect(res.statusCode).toBe(400)
    expect(res.payload?.field).toBe('nodeId')
  })
})

describe('POST /auth/refresh — mint a new token from a session', () => {
  it('mints a fresh gameApiJwt from an authenticated session', () => {
    const res = makeResponse()
    handlerFor('post', '/refresh')(makeRequest({
      authContext: authContext('usr_abc', false),
    }), res)

    expect(res.statusCode).toBe(200)
    expect(res.payload?.ok).toBe(true)
    expect(typeof res.payload?.gameApiJwt).toBe('string')
    expect(res.payload?.expiresInSeconds).toBeGreaterThan(0)
  })

  it('refuses a guest — no session to refresh from', () => {
    const res = makeResponse()
    handlerFor('post', '/refresh')(makeRequest({
      authContext: authContext('guest_x', true),
    }), res)

    expect(res.statusCode).toBe(401)
    expect(res.payload?.ok).toBe(false)
  })

  it('refuses without any auth context', () => {
    const res = makeResponse()
    handlerFor('post', '/refresh')(makeRequest({
      authContext: null,
    }), res)

    expect(res.statusCode).toBe(401)
  })
})

describe('POST /auth/logout — clear the session', () => {
  it('clears the session and returns ok', () => {
    const res = makeResponse()
    handlerFor('post', '/logout')(makeRequest({
      authContext: authContext('usr_abc', false),
    }), res)

    expect(res.statusCode).toBe(200)
    expect(res.payload?.ok).toBe(true)
  })

  it('succeeds without an identity (idempotent)', () => {
    const res = makeResponse()
    handlerFor('post', '/logout')(makeRequest({
      authContext: null,
    }), res)

    expect(res.statusCode).toBe(200)
  })
})

describe('GET /auth/snapshot — return the resolved identity', () => {
  it('returns the identity snapshot', () => {
    const res = makeResponse()
    handlerFor('get', '/snapshot')(makeRequest({
      authContext: authContext('usr_abc', false),
    }), res)

    expect(res.statusCode).toBe(200)
    expect(res.payload?.ok).toBe(true)
    expect((res.payload?.identitySnapshot as { userId: string }).userId).toBe('usr_abc')
  })

  it('returns null without an identity', () => {
    const res = makeResponse()
    handlerFor('get', '/snapshot')(makeRequest({
      authContext: null,
    }), res)

    expect(res.statusCode).toBe(200)
    expect(res.payload?.identitySnapshot).toBeNull()
  })
})
