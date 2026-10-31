// @vitest-environment happy-dom
//
// The local player has no snapshot entry, so the authoritative equipment path
// that feeds `syncEquipmentMesh` never runs for them. The local avatar must
// therefore be equipped from the toolbar/combat layer that already knows the
// held item, and a local avatar rebuild must re-apply the last equipped item.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Read a source file by repository-relative path.
 */
const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

const PLAYER_MODEL_SYSTEM = '../../../../../client/src/2-systems/gameplay/game/PlayerModelSystem.ts';
const RUNTIME_AUXILIARY_ASSEMBLY = '../../../../../client/src/4-runtime/runtime/RuntimeAuxiliaryAssembly.ts';

/**
 * Strip comments so an assertion can only match CODE.
 */
const stripComments = (source: string): string =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, (line) => line.replace(/./g, ' '));

/** The body of a method, sliced from its signature to the brace that closes it. */
const methodBody = (source: string, signature: string): string => {
  const start = source.indexOf(signature);
  expect(start, `method not found: ${signature}`).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces after ${signature}`);
};

describe('The local avatar reflects the weapon the local player is holding', () => {
  it('exposes a local equip that reaches the same mesh builder as the remote path', () => {
    const source = stripComments(read(PLAYER_MODEL_SYSTEM));
    const body = methodBody(source, 'equipLocalAvatar(');

    expect(body).toMatch(/this\.localEquippedItemId = itemId \?\? null;/);
    expect(body).toMatch(/setAvatarEquippedItem\(/);
    expect(body).toMatch(/this\.localAvatarGroup/);
  });

  it('re-applies the last equipped item after a local avatar rebuild', () => {
    const source = stripComments(read(PLAYER_MODEL_SYSTEM));
    const body = methodBody(source, 'rebuildLocalAvatarGroup(): void');

    expect(body).toMatch(/this\.equipLocalAvatar\(this\.localEquippedItemId\);/);
  });

  it('the toolbar equip handler pushes the local equip through the combat layer', () => {
    const source = stripComments(read(RUNTIME_AUXILIARY_ASSEMBLY));

    const calls = source.match(/this\.playerModelSystem\.equipLocalAvatar\(slot\.itemId\);/g) ?? [];
    expect(calls.length).toBeGreaterThanOrEqual(2);
  });
});
