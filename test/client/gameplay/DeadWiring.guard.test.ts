// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

/**
 * THE DEAD-WIRING GUARD — ROUND TWO.
 * ═════════════════════════════════
 *
 * The first round found poise: a complete feature whose storage was attached to
 * nothing and whose tier was read by nobody. This is the same audit applied to
 * the rest of the feel stack, and it found four more chains of the identical
 * shape — every one of them authored, documented, tested at its own layer, and
 * unreachable from the game.
 *
 * | Chain              | Was complete            | Was dead because                       |
 * |--------------------|-------------------------|----------------------------------------|
 * | Hitstop (read)     | requested + decayed     | `isFrozen` had no production caller     |
 * | Loot landing cue   | bounce integrated       | the collision announced nothing         |
 * | Crit (design 21)   | crit rolled + applied   | the BOOLEAN was computed and dropped    |
 * | Super armour       | `applyDamagePoise` ok   | `setSuperArmor` was called only by tests|
 *
 * WHAT THIS FILE CAN AND CANNOT DO
 * -------------------------------
 * Three of the four are facts about CALL SITES, and no behavioural test reaches
 * them: a `FeelCoordinator` whose storage is attached but never read behaves
 * exactly like a working one until a bullet lands, and a store that is written
 * but never consulted looks identical to one that is not wired at all. So the
 * scans below assert the source. The fourth — crit — is a pure function and gets
 * a real behavioural assertion instead.
 *
 * Every extraction first proves it FOUND its marker. That is not decoration: a
 * region extraction whose start marker vanished would return `''`, and every
 * `toContain` on an empty string passes. A guard that cannot fail is worse than
 * no guard, because it buys the reading.
 *
 * Each block was mutation-checked — see the notes at the bottom of each
 * `describe`.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FeelCoordinator } from '@engine/2-systems/gameplay/systems/feel/FeelCoordinator'
import { ImpactKind, ticksForImpactKind } from '@engine/2-systems/gameplay/systems/feel/ImpactEvent'

// `__dirname` is `test/client/gameplay`, so the repo root is three levels up.
const ROOT = resolve(__dirname, '../../..')
const read = (relative: string) => readFileSync(resolve(ROOT, relative), 'utf8')

const VISUAL_SYNC = 'client/src/2-systems/gameplay/systems/spawning/DummyEnemyVisualSync.ts'
const DUMMY = 'client/src/2-systems/gameplay/systems/spawning/DummyEnemySystem.ts'
const FEEL = 'client/src/2-systems/gameplay/systems/feel/FeelCoordinator.ts'
const TYPES = 'client/src/1-kernel/core/types.ts'
const DROP = 'client/src/2-systems/gameplay/systems/frontier/FrontierGroundDropSystem.ts'
const BINDINGS = 'client/src/4-runtime/runtime/bootstrap/runtimeVfxBindings.ts'
const BOOTSTRAP = 'client/src/4-runtime/runtime/bootstrapClientRuntime.ts'
const ABILITY = 'client/src/2-systems/gameplay/systems/gas/AbilitySystem.ts'
const HEALTH = 'client/src/2-systems/gameplay/systems/HealthSystem.ts'
const PHASE3 = 'client/src/4-runtime/runtime/bootstrap/phase3-gameplay.ts'

/**
 * Slice `[from, to)`, failing loudly if either marker is missing.
 *
 * The failure messages are part of the contract, not prose: without them a
 * renamed marker turns every assertion below into a vacuous pass, and the suite
 * would report success for the one change that made it stop checking.
 */
function region(src: string, from: string, to: string, label: string): string {
  const a = src.indexOf(from)
  expect(a, `${label}: start marker not found — extraction would pass vacuously`).toBeGreaterThan(-1)
  const b = src.indexOf(to, a + from.length)
  expect(b, `${label}: end marker not found — extraction would pass vacuously`).toBeGreaterThan(a + from.length - 1)
  return src.slice(a + from.length, b)
}

/** The whole of a method, brace-balanced, so a nested `}` cannot cut it short. */
function methodBody(src: string, signature: string, label: string): string {
  const at = src.indexOf(signature)
  expect(at, `${label}: method signature not found`).toBeGreaterThan(-1)
  const open = src.indexOf('{', at)
  expect(open, `${label}: opening brace not found`).toBeGreaterThan(-1)
  let depth = 0
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1
    else if (src[i] === '}') {
      depth -= 1
      if (depth === 0) return src.slice(at, i + 1)
    }
  }
  throw new Error(`${label}: unbalanced braces`)
}

// ────────────────────────────────────────────────────────────────────────────

describe('hitstop — the freeze is read, not only decremented', () => {
  const src = read(VISUAL_SYNC)

  it('has a production reader for isFrozen', () => {
    expect(src.length, 'DummyEnemyVisualSync.ts read as empty').toBeGreaterThan(10000)
    expect(
      src,
      'nothing consults HitstopStorage.isFrozen any more — the ticks are requested and decayed and then discarded, which is the original defect returning',
    ).toContain('this.kernel.hitstops?.isFrozen(denseIndex) === true')
  })

  it('checks BEFORE the transform write, so a frozen mob actually holds', () => {
    const gate = src.indexOf('isFrozen(denseIndex) === true')
    const write = src.indexOf('transform.position.x = readPosBuffer[basePos];')
    expect(gate, 'gate marker missing').toBeGreaterThan(-1)
    expect(write, 'transform write marker missing').toBeGreaterThan(-1)
    expect(
      gate,
      'the gate sits after the transform write — a frozen mob would still be moved, then reported as held',
    ).toBeLessThan(write)
  })

  it('exits the frame on a closed gate instead of falling through', () => {
    const body = region(
      src,
      'isFrozen(denseIndex) === true) {',
      'const transform = dummy.visualEntity.getTransform();',
      'hitstop gate block',
    )
    expect(
      body,
      'the gate does not `continue` — it would comment about holding the frame advance and then run it',
    ).toContain('continue;')
  })

  it('still decays every tick, so the reader has something to read', () => {
    const feel = read(FEEL)
    expect(feel.length, 'FeelCoordinator.ts read as empty').toBeGreaterThan(10000)
    expect(
      feel,
      'hitstop.tick() is gone — without it isFrozen never clears and the first heavy hit would freeze a mob for the rest of the session',
    ).toContain('this.hitstop.tick()')
  })
})

// ────────────────────────────────────────────────────────────────────────────

describe('loot landing cue (design Nr. 14)', () => {
  it('declares the event on the typed bus', () => {
    const types = read(TYPES)
    expect(types.length, 'types.ts read as empty').toBeGreaterThan(10000)
    expect(
      types,
      'the event is not on GameEvents — an untyped emit would not compile and a missing one silences the cue entirely',
    ).toContain('LOOT_DROP_IMPACT: {')
  })

  it('emits from the collision site, where the height test succeeds', () => {
    const spills = methodBody(read(DROP), 'private stepSpills(', 'stepSpills')
    expect(spills.length, 'stepSpills extracted as empty').toBeGreaterThan(200)
    expect(
      spills,
      'the bounce no longer announces itself — a bag of gold would clatter down a hillside in silence',
    ).toContain("gameBus.emit('LOOT_DROP_IMPACT'")
  })

  it('does NOT emit from restDrop, which three non-collisions reach', () => {
    const rest = methodBody(read(DROP), 'private restDrop(', 'restDrop')
    expect(rest.length, 'restDrop extracted as empty').toBeGreaterThan(100)
    expect(
      rest,
      'restDrop emits the cue — the NaN guard and the lifetime timeout both call it, so a broken terrain sample would clatter',
    ).not.toContain('LOOT_DROP_IMPACT')
  })

  it('is bound on the live bootstrap, and unsubscribed on teardown', () => {
    const bootstrap = read(BOOTSTRAP)
    // Reachability first: `bootstrapClientRuntime.ts` is only a live path if the
    // function that wires everything is actually invoked from it.
    expect(
      bootstrap.indexOf('completePhase6CoordinatorWiring('),
      'the live bootstrap no longer calls the function that installs runtime wiring',
    ).toBeGreaterThan(-1)
    expect(
      bootstrap,
      'the binding is defined but never registered — an event with a handler nobody subscribes is the same defect one layer up',
    ).toContain('wireLootDropAudioBinding(audioSystem)')

    const bindings = methodBody(read(BINDINGS), 'export function wireLootDropAudioBinding', 'wireLootDropAudioBinding')
    expect(bindings.length, 'wireLootDropAudioBinding extracted as empty').toBeGreaterThan(200)
    expect(
      bindings,
      'the binding never unsubscribes — every boot would stack another handler and the cue would play N times after N reloads',
    ).toContain("gameBus.off('LOOT_DROP_IMPACT'")
  })
})

// ────────────────────────────────────────────────────────────────────────────

describe('crit reaches classify (design Nr. 21)', () => {
  it('_applyCrit reports the boolean it already rolled', () => {
    const ability = read(ABILITY)
    expect(ability.length, 'AbilitySystem.ts read as empty').toBeGreaterThan(50000)
    expect(
      ability,
      '_applyCrit returns a bare number again — the caller cannot tell a crit from a non-crit, so the flag is computed and dropped on every ability hit',
    ).toContain('): { damage: number; isCrit: boolean } {')
  })

  it('forwards it from all four damage sites', () => {
    const ability = read(ABILITY)
    const paired = ability.match(/\{ damage: finalDamage, isCrit \} = this\._applyCrit\(/g) ?? []
    expect(
      paired.length,
      `expected 4 paired destructurings of _applyCrit, found ${paired.length} — a site left behind reports damage but silently unclassifies the impact`,
    ).toBe(4)
  })

  it('carries it across the impact sink', () => {
    const health = read(HEALTH)
    const sink = region(health, 'export type HealthImpactSink = (', ') => void;', 'HealthImpactSink')
    expect(sink.length, 'HealthImpactSink extracted as empty').toBeGreaterThan(50)
    expect(sink, 'the sink has no crit parameter — phase3 cannot see a crit it is never told about').toContain('isCrit: boolean')
    expect(health, 'the sink call drops the flag it was given').toContain('opts.isCrit === true')
  })

  it('passes it to classify instead of a literal false', () => {
    const phase3 = read(PHASE3)
    expect(phase3.length, 'phase3-gameplay.ts read as empty').toBeGreaterThan(10000)
    // The sink now publishes the raw hit on the AppEventBus and the feel
    // adapter classifies from the payload — the crit flag must survive BOTH
    // hops (sink emit carries isCrit; adapter forwards hit.isCrit), or
    // ImpactKind.Crit stays unreachable and bullet time stays dead.
    expect(
      phase3,
      'classify is still called with a literal false — ImpactKind.Crit stays unreachable and bullet time stays dead',
    ).toContain('classify(hit.damage, hit.isCrit, hit.isKill)')
    expect(phase3, 'a literal false still reaches classify somewhere').not.toContain('classify(hit.damage, false')
    expect(phase3, 'a literal false still reaches classify somewhere').not.toContain('classify(effective, false')
    expect(
      phase3,
      "the combat:hit emit dropped the crit flag — the adapter cannot classify what the payload does not carry",
    ).toContain("appEventBus.emit('combat:hit'")
  })

  it('behaviour: a crit classifies as Crit at any damage', () => {
    // The point of the flag is that it OVERRIDES the damage threshold. A light
    // jab that crits must not be filed as Light, because Light spends zero poise
    // and would never stagger — which is exactly the branch that was unreachable.
    expect(FeelCoordinator.classify(5, true, false)).toBe(ImpactKind.Crit)
    expect(FeelCoordinator.classify(5, false, false)).toBe(ImpactKind.Light)
    expect(FeelCoordinator.classify(60, false, false)).toBe(ImpactKind.Heavy)

    // A kill outranks a crit: `classify` checks isKill first, and the bullet-time
    // gate reads BOTH (`impact.isCrit && impact.isKill`), so this ordering is
    // load-bearing rather than incidental.
    expect(FeelCoordinator.classify(60, true, true)).toBe(ImpactKind.Finisher)
  })

  it('behaviour: reaching Crit actually buys something', () => {
    // If a Crit classified identically to Heavy, wiring the flag would change
    // nothing observable and the whole chain would be decoration.
    expect(
      ticksForImpactKind(ImpactKind.Crit),
      'a crit freezes for no longer than a light hit — the branch exists but is worth nothing',
    ).toBeGreaterThan(ticksForImpactKind(ImpactKind.Light))
  })
})

// ────────────────────────────────────────────────────────────────────────────

describe('super armour — a production write site, not only a test one', () => {
  const src = read(DUMMY)

  it('is written by the live mob tick', () => {
    expect(src.length, 'DummyEnemySystem.ts read as empty').toBeGreaterThan(100000)
    expect(
      src,
      'setSuperArmor has no production caller again — applyDamagePoise can return "ignored" and nothing can raise the flag, so every mob is interruptible mid-swing',
    ).toContain('this.kernel.poise.setSuperArmor(')
  })

  it('derives it from the wind-up phases, and from those alone', () => {
    const args = region(
      src,
      'this.kernel.poise.setSuperArmor(',
      ');',
      'setSuperArmor call',
    )
    expect(args.length, 'setSuperArmor arguments extracted as empty').toBeGreaterThan(20)
    expect(
      args,
      'the flag is not derived from the attack wind-up — see setSuperArmor\'s own docblock: the swing being wound up is what must not be cancellable',
    ).toContain('dummy.attackPhase === ATTACK_WIND_UP')
    expect(args, 'the cast cycle is not covered, so a caster is knockable out of its own cast').toContain(
      'dummy.castPhase === CAST_WIND_UP',
    )

    const phases = args.match(/===\s*ATTACK_\w+|===\s*CAST_\w+/g) ?? []
    expect(
      phases,
      `expected exactly the two wind-up comparisons, found: ${phases.join(', ')} — armour held into recovery would cover the punish window the player earned`,
    ).toHaveLength(2)
  })

  it('runs inside the live tick, before the spatial-tier early-outs', () => {
    const update = src.indexOf('update(dt: number): void {')
    const write = src.indexOf('this.kernel.poise.setSuperArmor(')
    const dormant = src.indexOf("if (spatialTier === 'dormant')")
    expect(update, 'update() not found').toBeGreaterThan(-1)
    expect(write, 'super-armour write not found').toBeGreaterThan(-1)
    expect(dormant, 'dormant early-out not found').toBeGreaterThan(-1)

    expect(write, 'the write is not inside update() — it would run from some other, possibly dead, path').toBeGreaterThan(update)
    expect(
      write,
      'the write comes after the tier early-outs — a parked or reduced mob would keep the flag left behind by the previous tenant of its dense slot',
    ).toBeLessThan(dormant)
  })
})

// ────────────────────────────────────────────────────────────────────────────
//
// MUTATION CHECK (run before this file was trusted)
//
//   hitstop gate removed           -> 3 failures ("hitstop — the freeze is read")
//   emit moved into restDrop       -> 2 failures ("loot landing cue")
//   _applyCrit returns number      -> 4 failures ("crit reaches classify")
//   setSuperArmor call deleted     -> 3 failures ("super armour")
//
// The behavioural assertions were checked by hand against ImpactKind: Crit is 2,
// Finisher 3, Light 0, Heavy 1, and `classify` orders kill before crit.
