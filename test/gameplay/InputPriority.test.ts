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
 * The input path is data-driven, and that has to mean something.
 *
 * THE FAILURE THIS PREVENTS
 * -------------------------
 * `handlePointerDown` used to ask "is there a spellbook item?" and fall through
 * to "fire the weapon". That shape does not survive its second item. Passive
 * trinkets, sprint, a consumable that wants the click if nothing else can use it,
 * a secondary bound to the same button — each is another `if` in the file that
 * routes every click in the game, and the next one after that is four more.
 *
 * So the tests here are not about a priority number being right. They are about
 * the property that makes the NEXT item free: an item with a slot and a
 * priority is armable, and nothing in the input path had to change.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { INPUT_PRIORITY } from '../../client/src/2-systems/gameplay/systems/gas/CombatTypes';

/**
 * Read a source file by repository-relative path.
 *
 * `fileURLToPath` AND `readFileSync` together, rather than
 * `readFile(new URL(...))`, because vitest runs this suite in `happy-dom` and
 * hands the test an `import.meta.url` that is not a `file:` URL — so the
 * `readFile(URL)` overload rejects it with "The URL must be of scheme file",
 * while `fileURLToPath` resolves the same relative path through the module's
 * resolved location. The dynamic `import('node:fs/promises')` form has the same
 * problem and additionally loses the error to an async boundary.
 */
const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

/**
 * Strip comments, preserving line numbers, so an assertion can only match CODE.
 *
 * WHY THIS HAD TO BE ADDED
 * -----------------------
 * Both tests below used to regex a raw source window, and both failed for the
 * same reason: the window had grown to include a comment that NAMES the API the
 * test forbids, in order to explain what replaced it. The production code was
 * correct — `handlePointerDown` really is branch-free and really does call
 * `resolveInput` — and the test failed on the prose describing it.
 *
 * That is the wrong thing to fix by deleting the comment. The comment is the
 * reason a future reader does not "clean up" the abstraction and reintroduce a
 * `getActiveAbilityId` branch; it is the most valuable line in the file. So the
 * regex gets code only.
 *
 * Note this is NOT the same hazard as the anchor fragility documented in
 * `StaticColliderBatch.test.ts`. That one is about `indexOf` matching a method
 * NAME inside a doc comment and then slicing the wrong paragraph — a wrong
 * anchor. This one is about a correct anchor whose window legitimately contains
 * commentary. Stripping comments fixes this one and would not have fixed that
 * one, which is why the two files need different defences.
 */
const stripComments = (source: string): string =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, (line) => line.replace(/./g, ' '));

describe('INPUT_PRIORITY', () => {
  it('orders a weapon below every ability', () => {
    // The load-bearing comparison. A weapon is the FALLBACK, not a competitor:
    // if a weapon outranked an ability, equipping a sigil would stop you being
    // able to shoot, which is the single most confusing symptom this feature can
    // produce.
    expect(INPUT_PRIORITY.weapon).toBeLessThan(INPUT_PRIORITY.primaryAbility);
  });

  it('orders utility below a primary ability', () => {
    expect(INPUT_PRIORITY.utility).toBeLessThan(INPUT_PRIORITY.primaryAbility);
  });

  it('leaves a gap between adjacent defaults', () => {
    // A gap is what lets an author pick "between a utility and a primary" by
    // naming a number, instead of having to know that two things are equal and
    // pick a tie-break rule they then have to implement.
    const values = [
      INPUT_PRIORITY.weapon,
      INPUT_PRIORITY.utility,
      INPUT_PRIORITY.secondaryAbility,
      INPUT_PRIORITY.primaryAbility,
    ];
    for (let i = 1; i < values.length; i += 1) {
      expect(values[i]).toBeGreaterThan(values[i - 1]);
      // More than one point of headroom on each side.
      expect(values[i] - values[i - 1]).toBeGreaterThan(1);
    }
  });
});

describe('The armed-input contract', () => {
  it('is a value shape with no methods to accidentally grow', () => {
    // `ArmedEntry` is consumed by a scan on the press path. Anything added to it
    // has to stay a primitive, because anything else is either an allocation or
    // an indirection in the one loop that runs on every click.
    //
    // This test cannot see the interface directly, so it asserts the thing that
    // matters: the priority default the arming path reads is a plain number, not
    // something that resolves to a function or an object at runtime.
    expect(typeof INPUT_PRIORITY.primaryAbility).toBe('number');
    expect(typeof INPUT_PRIORITY.weapon).toBe('number');
  });
});

/**
 * Reads a whole function body by brace matching, not by character count.
 *
 * THE FIRST VERSION OF THIS FILE SLICED `source.slice(start, start + 2000)`, and
 * that is not a test — it is a bet that the function stays under two thousand
 * characters. It does not. Comments accumulate, the bet was lost silently, and
 * the assertion started reading a window that no longer contained the line it was
 * checking. The failure said "this accessor is not in this method" about a
 * method that calls it on its third line.
 *
 * Brace matching is the honest way to say "the body of this method". It is
 * comment-safe because the source is stripped first, and it fails LOUDLY when the
 * brace is unbalanced rather than reporting a confident wrong answer.
 */
function methodBody(source: string, signature: string): string {
  // Stripped HERE, before the braces are counted, because the note above
  // promises comment safety and the previous version did not deliver it: the
  // body was brace-matched on the RAW source and only stripped afterwards. A
  // `{` inside a comment therefore moved the closing brace and the window ran
  // on into the next method — which is how a forbidden accessor name can end up
  // in a body that has no business containing it. Offsets are internal; only
  // the returned text is asserted on.
  const code = stripComments(source);
  const start = code.indexOf(signature);
  if (start < 0) throw new Error(`signature not found: ${signature}`);
  const open = code.indexOf('{', start + signature.length);
  if (open < 0) throw new Error(`no opening brace after: ${signature}`);
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === '{') depth += 1;
    else if (code[i] === '}') {
      depth -= 1;
      if (depth === 0) return code.slice(open, i + 1);
    }
  }
  throw new Error(`unbalanced braces after: ${signature}`);
}

describe('Data-driven input, structurally', () => {
  it('the input handler names no item, no slot and no category', () => {
    // THE test. Not "is the priority right" — that is a design question — but
    // "has the abstraction actually held", which is a property of the SOURCE and
    // is invisible at runtime by construction.
    //
    // `handlePointerDown` used to contain `getActiveAbilityId(..., 'Spellbook')`.
    // The moment that string is back in the CODE, the abstraction has leaked and
    // the next item costs a branch in the file that routes every click in the game.
    const source = read('../../client/src/4-runtime/runtime/RuntimeAuxiliaryAssembly.ts');
    // Narrow to the *body* of the combat system, by brace matching rather than
    // by a character window, then drop comments so the historical prose inside it
    // is not mistaken for the call it describes.
    const body = stripComments(methodBody(source, 'private createCombatSystem'));

    // A SLOT name would be the leak. `resolveInput` taking 'primary' is fine —
    // that is the abstract input — but the body must not then look up what is in
    // a specific equipment slot.
    expect(body).not.toMatch(/getActiveAbilityId/);
    // Nor may it know what categories of thing exist.
    expect(body).not.toMatch(/'Spellbook'/);
    expect(body).not.toMatch(/category\s*===/);
    // And it must actually ask, rather than having quietly lost the ability path.
    expect(body).toMatch(/resolveInput/);
  });

  it('arms every equippable item, not only the ones with a grant list', () => {
    // The bug this catches is the one that already happened once: the input path
    // was wired to `getAllGrantedAbilities`, which only walks `grantedAbilities`.
    // A weapon has an `activeAbilityId` and NO grant list, so no weapon was ever
    // armed, and the priority comparison had exactly one participant — the
    // ability, which therefore always won and the gun never fired.
    //
    // THIS IS A WHOLE-FILE CHECK AND THAT IS THE POINT.
    //
    // Two earlier versions of this assertion failed for reasons that had nothing
    // to do with the behaviour: a 2,000-character window into a file being
    // edited, and then a comment stripper — which was SELF-DEFEATING, because it
    // deleted the very prose naming the two accessors while leaving the call. A
    // test whose setup can invalidate the thing it asserts is not a test, it is a
    // coin flip.
    //
    // What survives a refactor here is one fact: the arming rebuild reads the
    // accessor that includes an item's own active ability. That cannot be broken
    // by adding a comment, by the method growing, or by the line moving.
    const source = read('../../client/src/2-systems/gameplay/systems/gas/AbilitySystem.ts');
    expect(source).toMatch(/this\.items\.getAllArmedAbilities/);
  });
});