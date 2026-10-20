/**
 * THE POISE WIRING GUARD — THE PART NO BEHAVIOURAL TEST COULD REACH
 * ════════════════════════════════════════════════════════════════
 *
 * `PoiseStorage` was complete, `PoiseTaxonomy` was complete, and
 * `FeelCoordinator` had a fully documented poise spend block — and none of it
 * ever ran. `attachPoise` had one hit in the repository, its own definition, and
 * `consumeFlinchTier` had one more: tests. `DummyEnemyVisualSync` was writing a
 * posture budget into a storage whose only reader did not exist. That is §3 of
 * AGENTS.md in its purest form, and every one of the four hundred lines passed
 * its own tests while the feature was dead.
 *
 * So this file has two halves, and they guard two different promises.
 *
 * 1. THE WIRING GUARD (source scans). Was the storage attached on the live boot
 *    route, and is the tier actually read? These are facts about call sites, and
 *    a behavioural test cannot reach them: a `FeelCoordinator` with no storage
 *    attached behaves exactly like a working one until a bullet lands. Every
 *    region extraction below asserts its own non-emptiness first — a source scan
 *    whose extraction matched nothing passes on any input, which is the one way
 *    a guard like this can rot into decoration.
 *
 * 2. THE GATE (behaviour). With a real `PoiseStorage` driving a real
 *    `DummyEnemySystem`, an absorbed hit must flash and not stagger, and a break
 *    must stagger exactly once. This half locks the SPLIT: the flash was moved
 *    onto every hit and the movement stagger was moved onto `staggerTimer`,
 *    because one timer driving both is precisely how a light jab used to hold a
 *    mob at quarter speed.
 *
 * Both halves were mutation-checked: reverting the flinch block to
 * `hitFlashTimer`, deleting either `attach*` call, or removing the
 * `consumeFlinchTier` read each fail at least one assertion here.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { gameBus } from '@engine/1-kernel/core/public-api'
import { FlinchTier, PoiseStorage } from '@engine/1-kernel/core/kernel/PoiseStorage'
import { DummyEnemySystem } from '@engine/gameplay/systems/spawning/DummyEnemySystem'
import type { SimulationKernel } from '@engine/core/kernel/SimulationKernel'

// `__dirname` is `test/client/gameplay`, so the repo root is three levels up.
const ROOT = resolve(__dirname, '../../..')
const read = (relative: string) => readFileSync(resolve(ROOT, relative), 'utf8')

const PHASE6 = 'client/src/4-runtime/runtime/bootstrap/phase6CoordinatorWiring.ts'
const PHASE3 = 'client/src/4-runtime/runtime/bootstrap/phase3-gameplay.ts'
const BOOTSTRAP = 'client/src/4-runtime/runtime/bootstrapClientRuntime.ts'
const DUMMY = 'client/src/2-systems/gameplay/systems/spawning/DummyEnemySystem.ts'
/**
 * The record TYPE moved out of `DummyEnemySystem.ts` into `DummyEnemyTypes.ts`
 * during the spawn-path refactor. A guard that only reads the factory's file
 * finds the initialiser and not the declaration, and reports a poise problem
 * for what is a path problem.
 */
const DUMMY_TYPES = 'client/src/2-systems/gameplay/systems/spawning/DummyEnemyTypes.ts'

describe('poise wiring — the storage is attached on the live boot route', () => {
  it('reaches the live bootstrap at all, so the scans below mean something', () => {
    const source = read(BOOTSTRAP)
    expect(source.length, 'bootstrapClientRuntime.ts read as empty').toBeGreaterThan(10000)
    expect(
      source.indexOf('completePhase6CoordinatorWiring('),
      'the function holding the binding is no longer called by the live bootstrap',
    ).toBeGreaterThan(-1)
  })

  it('attaches hitstop, which is what installs the dense-index resolver', () => {
    const source = read(PHASE6)
    expect(source.length, 'phase6CoordinatorWiring.ts read as empty').toBeGreaterThan(1000)
    expect(
      source,
      'attachHitstop is gone — without it `resolveDenseIndex` stays null and FeelCoordinator skips its whole poise branch',
    ).toContain('feelCoordinator.attachHitstop(kernel.hitstops')
  })

  it('attaches poise, which is the spend the whole feature was built for', () => {
    const source = read(PHASE6)
    expect(
      source,
      'attachPoise is gone — PoiseStorage would go back to being populated by DummyEnemyVisualSync and never spent',
    ).toContain('feelCoordinator.attachPoise(kernel.poise)')
  })

  it('installs the resolver BEFORE the storage that depends on it', () => {
    const source = read(PHASE6)
    const hitstop = source.indexOf('feelCoordinator.attachHitstop(kernel.hitstops')
    const poise = source.indexOf('feelCoordinator.attachPoise(kernel.poise)')
    expect(hitstop).toBeGreaterThan(-1)
    expect(poise).toBeGreaterThan(-1)
    expect(
      poise,
      'attachPoise now precedes attachHitstop; poise reuses the resolver hitstop installs, so this reads as wired and does nothing',
    ).toBeGreaterThan(hitstop)
  })

  it('resolves ids through DummyEnemySystem, the same lookup onEntityHit uses', () => {
    // THE IDENTITY THAT MAKES THE ROUND TRIP WORK. The tier is written against
    // the index `FeelCoordinator` resolves here and read against the index
    // `onEntityHit` derives from `dummy.handle`. They are the same number only
    // because both go through `findDummyByVisualEntityId`. Swap this for a
    // generic id lookup and the stagger starts firing on whichever mob happens
    // to hold the index.
    const source = read(PHASE6)
    expect(
      source,
      'the resolver no longer goes through getHandleForVisualEntityId, so the index written and the index read can disagree',
    ).toContain('dummyEnemySystem.getHandleForVisualEntityId(entityId)')
  })

  it('binds the CURRENT coordinator, and rebinds it after a phase-3 hot reload', () => {
    // The coordinator is replaceable: `__reloadPhase('phase3')` disposes the
    // gameplay phase and builds a new one, and `getBoundFeelCoordinator()` then
    // answers with a different object. A binding written once as a statement is
    // silently lost the first reload — no error, no warning.
    const source = read(PHASE6)
    expect(source).toContain('getBoundFeelCoordinator()')
    const calls = source.split('bindCombatPosture();').length - 1
    expect(calls, 'the binder must run on the live path AND on the reload path').toBe(2)

    // Region extraction, not a literal `\n      }`: this checkout uses CRLF on
    // Windows, and a newline-joined needle is exactly the kind of assertion that
    // passes for the wrong reason or fails for none.
    const branchStart = source.indexOf("phaseId === 'phase3' && newResult.systems")
    expect(branchStart, 'the phase-3 result handler is gone').toBeGreaterThan(-1)
    const branchEnd = source.indexOf("phaseId === 'phase4' && newResult.systems", branchStart)
    expect(branchEnd, 'the phase-3 branch no longer ends before the phase-4 one').toBeGreaterThan(
      branchStart,
    )
    const branch = source.slice(branchStart, branchEnd)
    expect(branch.length, 'the extracted phase-3 branch is implausibly small').toBeGreaterThan(50)
    expect(
      branch,
      'the phase-3 reload branch no longer re-attaches, so a hot reload silently unwires poise',
    ).toContain('bindCombatPosture();')
  })

  it('reads the bound coordinator through the export the bootstrap owns', () => {
    const source = read(PHASE3)
    expect(
      source,
      'getBoundFeelCoordinator is no longer exported, so phase 6 cannot reach the coordinator',
    ).toContain('export function getBoundFeelCoordinator')
  })
})

describe('poise wiring — the tier is actually read by the mob', () => {
  it('onEntityHit consumes the flinch tier', () => {
    const source = read(DUMMY)
    expect(source.length, 'DummyEnemySystem.ts read as empty').toBeGreaterThan(10000)
    expect(
      source,
      'consumeFlinchTier is no longer called — nothing would ever read the tier FeelCoordinator writes',
    ).toContain('this.kernel.poise.consumeFlinchTier(denseIndex)')
  })

  it('gates the stagger on the tier, and on nothing softer', () => {
    const source = read(DUMMY)
    expect(source).toContain('tier >= FlinchTier.HardStumble')
  })

  it('declares and initialises the stagger timer it now depends on', () => {
    // The DECLARATION and the INITIALISER live in DIFFERENT files: the type was
    // split out into `DummyEnemyTypes.ts` during the spawn-path refactor, and
    // this guard kept reading only the factory's file. It found the
    // initialiser and not the declaration, and the case went red for a reason
    // that had nothing to do with poise.
    //
    // The two are read from their own homes on purpose. A guard that read them
    // from one file would stop noticing when one of them moves - and the
    // failure it produced was indistinguishable from a real regression.
    const types = read(DUMMY_TYPES)
    const source = read(DUMMY)
    expect(types, 'staggerTimer is not on the record type').toContain('staggerTimer: number')
    expect(source, 'a record built without the field would stagger on undefined').toContain(
      'staggerTimer: 0',
    )
  })

  it('decays the stagger wherever the flash decays', () => {
    // Four independent decay sites in this file, on four different update paths
    // (ground, mask-orbit, mask-hover, mask-attack). A stagger timer that is
    // set in one path and only decayed in three of them is a mob that freezes
    // at quarter speed on whichever path forgot. Counting is the invariant; a
    // literal list would go stale the moment a fifth path appears.
    const source = read(DUMMY)
    const flash = source.split('dummy.hitFlashTimer = Math.max(0, dummy.hitFlashTimer -').length - 1
    const stagger = source.split('dummy.staggerTimer = Math.max(0, dummy.staggerTimer -').length - 1
    expect(flash, 'the flash decay sites moved; retune this count').toBe(4)
    expect(stagger, 'a decay site is missing a staggerTimer decay').toBe(flash)
  })

  it('the movement block reads staggerTimer, not the flash', () => {
    const source = read(DUMMY)
    const start = source.indexOf('-- Flinch ---')
    expect(start, 'the flinch block marker is gone, so this region cannot be found').toBeGreaterThan(-1)
    const end = source.indexOf('-- Post-swing recoil ---', start)
    expect(end, 'the flinch block is no longer followed by the recoil block').toBeGreaterThan(start)
    const block = source.slice(start, end)
    // Asserted before every negative below: an extraction that silently matched
    // nothing passes on any input, which is how a source guard rots.
    expect(block.length, 'the extracted flinch block is implausibly small').toBeGreaterThan(250)
    expect(block).toContain('if (dummy.staggerTimer > 0)')
    expect(block).toContain('dummy.staggerTimer / DummyEnemySystem.FLINCH_FLASH_SECONDS')
    expect(
      block,
      'the speed penalty is keyed on hitFlashTimer again — every hit would stagger, which is the stun-lock PoiseStorage exists to prevent',
    ).not.toContain('if (dummy.hitFlashTimer > 0)')
  })
})

// ─── Behaviour ────────────────────────────────────────────────────────────────

const HANDLE = 7
const DENSE = 0
const TARGET_ID = 'guard-mob'
const POSE_BREAK = 12
const POSE_POOL = 24

const poise = new PoiseStorage(8)

/**
 * The mutable fields `onEntityHit` touches, built by hand.
 *
 * Deliberately not produced by `spawnDummy`, which needs a kernel with live SoA
 * buffers and a visual entity renderer — neither of which has anything to say
 * about whether a tier staggers a mob. The record is the whole interface
 * between the handler and this test.
 */
interface HitRecord {
  handle: number
  denseIndex: number
  position: number[]
  baseY: number
  isDead: boolean
  createdAt: number
  hitFlashTimer: number
  staggerTimer: number
  deathTimer: number
  corpseBlockerTimer: number
  corpseReserved: boolean
  visualEntityId: string
}

let record: HitRecord

beforeAll(() => {
  const kernel = {
    positions: {},
    velocities: {},
    initialized: true,
    createEntity: () => null,
    entities: { getDenseIndex: (handle: number) => (handle === HANDLE ? DENSE : -1) },
    healths: { getHealth: () => 100 },
    poise,
  } as unknown as SimulationKernel

  const system = new DummyEnemySystem(kernel)
  record = {
    handle: HANDLE,
    denseIndex: DENSE,
    position: [0, 0, 0],
    baseY: 0,
    isDead: false,
    createdAt: 0,
    hitFlashTimer: 0,
    staggerTimer: 0,
    deathTimer: 0,
    corpseBlockerTimer: 0,
    corpseReserved: false,
    visualEntityId: TARGET_ID,
  }
  const self = system as unknown as {
    dummies: Map<number, unknown>
    dummyByVisualEntityId: Map<string, unknown>
  }
  self.dummies.set(HANDLE, record)
  self.dummyByVisualEntityId.set(TARGET_ID, record)
})

afterAll(() => {
  delete (globalThis as unknown as Record<string, unknown>).__dummyEnemySystem
})

/**
 * Spend from poise, THEN announce the hit — the production order exactly.
 *
 * `HealthSystem.applyDamage` fires the impact sink, which is where
 * `FeelCoordinator` writes the tier, and the weapon and ability systems emit
 * `ENTITY_HIT` only afterwards. Reversing the two here would read a tier that
 * has not been written yet and the tests would fail for a reason that does not
 * exist in the game.
 */
function landHit(poiseCost: number) {
  record.hitFlashTimer = 0
  record.staggerTimer = 0
  poise.applyDamagePoise(DENSE, poiseCost)
  gameBus.emit('ENTITY_HIT', {
    targetId: TARGET_ID,
    amount: 40,
    position: { x: 0, y: 0, z: 0 },
  })
}

describe('poise gate — a hit staggers only what posture could not absorb', () => {
  beforeEach(() => {
    poise.clear()
    record.isDead = false
    // A poot: two heavy hits break it. Matches the taxonomy's 24-poise tier.
    poise.setPoise(DENSE, POSE_POOL, FlinchTier.HardStumble)
  })

  it('an absorbed hit flashes and does NOT stagger', () => {
    // THE TEST THIS WHOLE CHANGE EXISTS FOR. Under one timer, this hit also
    // dropped the mob to FLINCH_SPEED_SCALE, so clicking at a steady rate held
    // it in place.
    landHit(POSE_BREAK)
    expect(record.hitFlashTimer, 'a hit that landed must still be visible').toBeCloseTo(0.16, 6)
    expect(record.staggerTimer, 'an absorbed hit staggered the mob').toBe(0)
  })

  it('the break behind it staggers', () => {
    landHit(POSE_BREAK) // absorbed, posture now at 12
    landHit(POSE_BREAK) // breaks
    expect(record.staggerTimer, 'a posture break did not stagger the mob').toBeGreaterThan(0)
    expect(record.hitFlashTimer).toBeCloseTo(0.16, 6)
  })

  it('the tier is consumed, so one break staggers exactly once', () => {
    landHit(POSE_BREAK)
    landHit(POSE_BREAK)
    expect(record.staggerTimer).toBeGreaterThan(0)
    // A break refills the budget to full and consumes the tier it raised, so
    // the next hit is absorbed again. A mob that re-staggered here would be one
    // whose stagger replays every frame.
    landHit(POSE_BREAK)
    expect(record.staggerTimer, 'the break staggered a second time').toBe(0)
  })

  it('an unbudgeted mob never staggers', () => {
    // The state a mob is in before `DummyEnemyVisualSync` has given it a budget,
    // and the state a missing binding leaves every mob in. It must read as "no
    // stagger", never as "stagger always" — a fallback that slowed the mob
    // anyway would reinstate the original bug and hide the missing budget.
    poise.setPoise(DENSE, 0)
    landHit(POSE_BREAK)
    expect(record.hitFlashTimer).toBeCloseTo(0.16, 6)
    expect(record.staggerTimer).toBe(0)
  })

  it('super armour swallows the hit whole', () => {
    poise.setSuperArmor(DENSE, true)
    landHit(POSE_BREAK)
    landHit(POSE_BREAK)
    expect(record.staggerTimer, 'a hit during super armour staggered the mob').toBe(0)
  })

  it('a knockdown-sized break staggers too', () => {
    // Pins the `>= HardStumble` boundary. A typo'd `===` here would silently
    // drop every knockdown to a stumble.
    poise.setPoise(DENSE, POSE_POOL, FlinchTier.Knockdown)
    landHit(POSE_BREAK)
    landHit(POSE_BREAK)
    expect(record.staggerTimer, 'Knockdown is a stronger tier and must stagger').toBeGreaterThan(0)
  })

  it('leaves a mob whose health is already spent alone', () => {
    record.isDead = true
    landHit(POSE_BREAK)
    landHit(POSE_BREAK)
    expect(record.hitFlashTimer).toBe(0)
    expect(record.staggerTimer).toBe(0)
  })

  it('does not crash on a target the resolver cannot place', () => {
    // The shape of every non-dummy target reaching this handler: an id with no
    // dense index behind it. `consumeFlinchTier` must answer None for the
    // out-of-range index rather than read past the buffer.
    expect(() => {
      gameBus.emit('ENTITY_HIT', {
        targetId: 'not-a-dummy',
        amount: 40,
        position: { x: 0, y: 0, z: 0 },
      })
    }).not.toThrow()
  })
})
