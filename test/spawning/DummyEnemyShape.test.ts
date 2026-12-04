/**
 * `DummyEnemy` must have exactly ONE hidden class.
 *
 * THE PROBLEM THIS ENFORCES
 * -------------------------
 * Three spawn paths each built their own object literal, and the two blob paths
 * wrote a SHORTER shape than the single-spawn path — no `packRole`, `visualScale`,
 * `meleeCooldown`, `path`, `pathIndex`, `pathRefreshTimer`. So one `Map` held at
 * least two maps. On top of that, `DummyEnemyVisualSync.ensurePoiseBudget`
 * attached `__poiseInitFor` from OUTSIDE the literal via a cast, which is a third
 * shape, arrived at after construction.
 *
 * Every field read on the per-frame paths — `isDead`, `denseIndex`, `position`,
 * `hitFlashTimer`, `leash`, `spatialTier`, the four limb pivots, `visualMesh` — is
 * then a property load on a megamorphic receiver. V8 cannot inline the accessor
 * and emits a generic load. `DummyEnemySystem.update` walks `dummies` twice per
 * frame and the visual synchroniser walks it once more, so that is paid per mob,
 * per frame, per field.
 *
 * WHY THIS IS A TEST AND NOT A COMMENT
 * ------------------------------------
 * The obvious enforcement is "remember to use the factory". Comments do not
 * survive a refactor; this does. Two failures it catches:
 *
 *   1. Someone adds an object literal back. The shape forks again, silently.
 *   2. Someone adds a field to the `DummyEnemy` interface and forgets to
 *      initialise it. That reintroduces a second shape for exactly the new field,
 *      which is the easiest possible regression to miss because everything still
 *      works.
 *
 * CASE (2) IS THE ONE THAT MATTERS. A missing initialisation is not a crash — the
 * field reads `undefined`, every `??` handles it, and the mob behaves correctly.
 * The only symptom is that the shape forked, which is invisible until someone
 * profiles it.
 *
 * THE TWO LANDMINES, since they are the reason defaults are `undefined`
 * -----------------------------------------------------------------------
 * Both of these are `!==`-style reads rather than truthiness checks, so a
 * "reasonable default" silently inverts them:
 *
 *   `meleeCooldown`  →  `if (dummy.meleeCooldown !== 0) return;`
 *       Today the field is absent, `undefined !== 0` is TRUE, and the swing does
 *       not apply. Defaulting it to `0` makes `0 !== 0` false and lets the hit
 *       land: a gameplay change wearing a cleanup's clothes.
 *
 *   `lastVisX/Z`     →  `if (dummy.lastVisX !== undefined && ...)`
 *       Those comparisons ARE the "has this mob been seen before?" test. Default
 *       to `0` and the guard is true on the mob's first frame, giving
 *       `position - 0` and a bogus full-speed first step.
 *
 * The tests below pin both, so the factory cannot be "tidied" into initialising
 * them without this suite going red.
 */

import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { createDummyRecord } from '../../client/src/2-systems/gameplay/systems/spawning/DummyEnemySystem'

const SOURCE_PATH = path.resolve(
  __dirname,
  '../../client/src/2-systems/gameplay/systems/spawning/DummyEnemySystem.ts',
)

/**
 * Where the `DummyEnemy` interface LIVES.
 *
 * It is not in `DummyEnemySystem.ts` any more: the type was split out into
 * `DummyEnemyTypes.ts` during the spawn-path refactor. This guard kept reading
 * the old file, found no interface in it, and compared the factory's 75 written
 * fields against an EMPTY interface - which is exactly the "the scan matched
 * nothing" failure the case below exists to catch. It caught it, and the fix
 * was to point it at the right file.
 *
 * The two paths are separate on purpose: the factory and the interface are
 * different files, and a guard that reads them from one place would stop
 * noticing when one of them moves.
 */
const INTERFACE_PATH = path.resolve(
  __dirname,
  '../../client/src/2-systems/gameplay/systems/spawning/DummyEnemyTypes.ts',
)

/**
 * Every field of an instance, read from the real factory.
 *
 * `Object.keys` order is PROPERTY CREATION order, which is exactly what
 * determines the V8 hidden class. So this is not a set comparison dressed up as
 * one: reordering two initialisers produces a different map, and this list would
 * change.
 */
function factoryKeys(): string[] {
  const record = createDummyRecord({
    handle: 1,
    denseIndex: 0,
    position: [0, 0, 0],
    baseY: 0,
    createdAt: 0,
    enemyType: 'default',
    variantId: 'decay-husk' as never,
    level: 1,
  })
  return Object.keys(record)
}

/** Every property the factory literal writes, via the AST rather than a regex. */
function factoryInitialisedKeys(): string[] {
  const source = ts.createSourceFile(
    SOURCE_PATH,
    fs.readFileSync(SOURCE_PATH, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  )
  const keys: string[] = []
  const visit = (node: ts.Node): void => {
    if (
      ts.isFunctionDeclaration(node)
      && node.name?.text === 'createDummyRecord'
      && node.body
    ) {
      // The factory returns its literal directly rather than binding it to a
      // local, so the object is found by walking the body for a ReturnStatement.
      const collect = (inner: ts.Node): void => {
        if (
          ts.isReturnStatement(inner)
          && inner.expression
          && ts.isObjectLiteralExpression(inner.expression)
        ) {
          for (const property of inner.expression.properties) {
            if (ts.isPropertyAssignment(property)) {
              keys.push(property.name.getText(source).replace(/['"]/g, ''))
            }
          }
        }
        ts.forEachChild(inner, collect)
      }
      ts.forEachChild(node.body, collect)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return keys
}

/** Every `: DummyEnemy = {` literal outside the factory. There must be none. */
function strayConstructionSites(): number[] {
  const source = ts.createSourceFile(
    SOURCE_PATH,
    fs.readFileSync(SOURCE_PATH, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  )
  const sites: number[] = []
  const visit = (node: ts.Node): void => {
    if (
      ts.isObjectLiteralExpression(node)
      && node.parent
      && ts.isVariableDeclaration(node.parent)
      && node.parent.type
      && node.parent.type.getText(source) === 'DummyEnemy'
    ) {
      const start = source.getLineAndCharacterOfPosition(node.getStart(source))
      sites.push(start.line + 1)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return sites
}

/** Every field the `DummyEnemy` interface declares, in declaration order. */
function interfaceFields(): string[] {
  const source = ts.createSourceFile(
    INTERFACE_PATH,
    fs.readFileSync(INTERFACE_PATH, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  )
  const fields: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === 'DummyEnemy') {
      for (const member of node.members) {
        if (ts.isPropertySignature(member) && member.name) {
          fields.push(member.name.getText(source).replace(/['"]/g, ''))
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return fields
}

describe('DummyEnemy — one hidden class', () => {
  const interfaceNames = interfaceFields()
  const factoryNames = factoryInitialisedKeys()

  it('finds the interface and the factory', () => {
    // Guard against the parsers silently matching nothing, which would make every
    // comparison below pass by comparing two empty lists.
    expect(interfaceNames.length).toBeGreaterThan(60)
    expect(factoryNames.length).toBeGreaterThan(60)
  })

  it('has no duplicate fields in the interface', () => {
    expect(new Set(interfaceNames).size).toBe(interfaceNames.length)
  })

  it('initialises every field the interface declares', () => {
    const missing = interfaceNames.filter((name) => !factoryNames.includes(name))
    expect(
      missing,
      `interface declares fields the factory never writes: ${missing.join(', ')}. `
      + 'An uninitialised field reads as undefined and behaves correctly, so this '
      + 'is invisible except as a forked hidden class — exactly what this catches.',
    ).toEqual([])
  })

  it('writes no field the interface does not declare', () => {
    const extra = factoryNames.filter((name) => !interfaceNames.includes(name))
    expect(
      extra,
      `factory writes fields absent from the interface: ${extra.join(', ')}. `
      + 'Either the interface is behind or the factory has a typo.',
    ).toEqual([])
  })

  it('initialises each field exactly once', () => {
    // A duplicate key in an object literal is legal JavaScript and silently
    // last-wins — the same class of bug as the duplicate-key TS1117 already
    // documented in `spawnDummy`.
    expect(new Set(factoryNames).size).toBe(factoryNames.length)
  })

  it('produces one shape from the factory, in a fixed order', () => {
    const keys = factoryKeys()
    expect(keys).toEqual(factoryNames)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('is the ONLY place a DummyEnemy is built', () => {
    // The enforcement the whole refactor rests on. A literal added back forks the
    // hidden class again, and the symptom is a megamorphic load — invisible in
    // behaviour, measurable only in a profile.
    expect(
      strayConstructionSites(),
      'a `: DummyEnemy = { … }` literal has been reintroduced. Build mobs through '
      + '`createDummyRecord` so every mob has one hidden class.',
    ).toEqual([])
  })

  it('gives every mob the same shape regardless of what the spawn site passed', () => {
    // The whole point. A minimal spawn and a fully-specified one must differ in
    // VALUES only. If they differed in keys, the shape forked and the megamorphic
    // load came back — with the blob paths as the likely culprit, since they
    // historically wrote a shorter literal than `spawnDummy`.
    const minimal = createDummyRecord({
      handle: 1,
      denseIndex: 0,
      position: [0, 0, 0],
      baseY: 0,
      createdAt: 0,
      enemyType: 'default',
      variantId: 'decay-husk' as never,
      level: 1,
    })
    const maximal = createDummyRecord({
      handle: 2,
      denseIndex: 1,
      position: [1, 2, 3],
      baseY: 2,
      createdAt: 5,
      enemyType: 'flyingMask',
      variantId: 'decay-husk' as never,
      level: 7,
      sourceSpawnerId: 'spawner-1',
      packRole: 3,
      leash: { x: 0, z: 0, radius: 10 },
      visualScale: 2.5,
      orbitPhase: 1.2,
      orbitRadius: 4,
      shootTimer: 0.9,
    })

    expect(Object.keys(maximal)).toEqual(Object.keys(minimal))
  })

  it('gives two mobs built the same way the same shape', () => {
    const build = (handle: number) => createDummyRecord({
      handle,
      denseIndex: handle,
      position: [0, 0, 0],
      baseY: 0,
      createdAt: 0,
      enemyType: 'default' as const,
      variantId: 'decay-husk' as never,
      level: 1,
    })
    expect(Object.keys(build(3))).toEqual(Object.keys(build(4)))
  })
})

describe('DummyEnemy — the undefined defaults are load-bearing', () => {
  const build = () => createDummyRecord({
    handle: 1,
    denseIndex: 0,
    position: [0, 0, 0],
    baseY: 0,
    createdAt: 0,
    enemyType: 'default',
    variantId: 'decay-husk' as never,
    level: 1,
  })

  it('leaves meleeCooldown undefined, because the swing gate compares !== 0', () => {
    // `DummyEnemySystem` reads: `if (dummy.meleeCooldown !== 0) return;`
    // With the field absent, `undefined !== 0` is true and the swing does NOT
    // apply. Initialising it to 0 would flip that and let the hit land.
    const dummy = build()
    expect(dummy.meleeCooldown).toBeUndefined()
    expect(dummy.meleeCooldown !== 0).toBe(true)
    expect(0 !== 0).toBe(false)
  })

  it('leaves lastVisX/lastVisZ undefined, because the seen-test compares !== undefined', () => {
    // `DummyEnemyVisualSync` reads:
    //   if (dummy.lastVisX !== undefined && dummy.lastVisZ !== undefined && leanDt > 0)
    // Those comparisons ARE the "seen before?" test. A 0 default would make the
    // guard true on the mob's first frame, giving `position - 0`.
    const dummy = build()
    expect(dummy.lastVisX).toBeUndefined()
    expect(dummy.lastVisZ).toBeUndefined()
    expect(dummy.lastVisX !== undefined).toBe(false)
    expect(0 !== undefined).toBe(true)
  })

  it('leaves deathFlight absent, because its absence answers "is this a mob?"', () => {
    // The interface documents this: "the field is the record saying 'this body is
    // in flight', so its absence is the answer to 'is it still a mob?'".
    expect(build().deathFlight).toBeUndefined()
  })

  it('keeps packRole and sourceSpawnerId absent unless supplied', () => {
    // No `packRole` is a zone spawn, which the pack system reads as SWARMER.
    const zone = build()
    expect(zone.packRole).toBeUndefined()
    expect(zone.sourceSpawnerId).toBeUndefined()

    const templated = createDummyRecord({
      handle: 1,
      denseIndex: 0,
      position: [0, 0, 0],
      baseY: 0,
      createdAt: 0,
      enemyType: 'default',
      variantId: 'decay-husk' as never,
      level: 1,
      packRole: 4,
      sourceSpawnerId: 'pack-2',
    })
    expect(templated.packRole).toBe(4)
    expect(templated.sourceSpawnerId).toBe('pack-2')
  })

  it('defaults __poiseInitFor to -1, not 0, because 0 is a real dense index', () => {
    // `ensurePoiseBudget` compares `flagged.__poiseInitFor === denseIndex`. A
    // default of 0 would mean the first mob in the world arrives already budgeted
    // and silently skips its first grant.
    expect(build().__poiseInitFor).toBe(-1)
    expect(-1).not.toBe(0)
  })

  it('gives path a fresh array per mob', () => {
    // Shared mutable state would be a much worse bug than the megamorphic load:
    // two mobs would fight over one waypoint list.
    const a = build()
    const b = build()
    expect(a.path).not.toBe(b.path)
    ;(a.path as unknown as number[]).push(1)
    expect(b.path).toHaveLength(0)
  })

  it('gives position a fresh array per mob', () => {
    const a = build()
    const b = build()
    expect(a.position).not.toBe(b.position)
  })
})