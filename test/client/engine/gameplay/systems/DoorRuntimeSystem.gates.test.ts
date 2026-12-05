import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- .mjs validator entry point has no type declarations
import { collectDoctrineFindings } from '../../../../../scripts/validate-agent-doctrine.mjs';
// @ts-expect-error -- .mjs validator entry point has no type declarations
import { validateZeroAllocation } from '../../../../../scripts/validate-zero-allocation.mjs';

/**
 * Regression guard for the two RED gates on DoorRuntimeSystem:
 *  - a per-frame `new THREE.Vector3(...)` inside update() (zero-allocation), and
 *  - `box.applyMatrix4(...)` mutating a `const` Box3 in place (in-place-vector).
 *
 * The assertions drive the REAL validator entry points against the REAL source
 * file, so reintroducing either pattern fails here — a test can only fail if the
 * thing it names can change.
 */

const sourcePath = fileURLToPath(
  new URL(
    '../../../../../client/src/2-systems/gameplay/systems/world/DoorRuntimeSystem.ts',
    import.meta.url,
  ),
);
const source = readFileSync(sourcePath, 'utf8');
const relPath = 'client/src/2-systems/gameplay/systems/world/DoorRuntimeSystem.ts';

describe('DoorRuntimeSystem — doctrine gates', () => {
  it('allocates no THREE math object inside update()', () => {
    const findings = validateZeroAllocation(source, relPath);
    expect(findings).toEqual([]);
  });

  it('does not mutate a const vector/box in place', () => {
    const findings = collectDoctrineFindings(relPath, source).filter(
      (finding: { rule: string }) => finding.rule === 'in-place-vector-mutation',
    );
    expect(findings).toEqual([]);
  });

  it('reuses the preallocated scratch vector and clones before applyMatrix4', () => {
    expect(source).toContain('this.scratchPlayerLocal.set(player.x, player.y, player.z)');
    expect(source).toContain('box.clone().applyMatrix4(');
  });
});