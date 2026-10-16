/**
 * The admin slider's default visibility must match the world's.
 *
 * WHY THIS TEST EXISTS
 * --------------------
 * `AureliaEnvironmentController.AURELIA_DEFAULT_ENVIRONMENT.visibilityMeters` decides
 * the world's starting fog, and `AdminPanelController.worldVisibilityMeters` decides
 * where the editor's Visibility slider sits. They are the same fact about the same
 * world, in two files, and the two cannot be connected by an import: this side is
 * `2-systems`, the owner is `4-runtime`, and wiring them together is an upward layer
 * violation that `validate:architecture` correctly rejects.
 *
 * So the copy is real and permanent until the runtime pushes its state into the
 * mirror at startup. What is not acceptable is the copy SILENTLY diverging — and it
 * did: the panel said `120` while the world said something else, so the slider
 * described a scene that did not exist and the first drag moved the fog further than
 * the operator asked. Nothing failed, because nothing asserted the relationship.
 *
 * This is the `duplicate-mapping-ownership` doctrine shape with a UI costume: two
 * owners of one mapping, disagreeing, and a caller that cannot tell which is right.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { AURELIA_DEFAULT_ENVIRONMENT } from '@engine/4-runtime/runtime/coordinators/AureliaEnvironmentController';
import { visibilityToFogDensity } from '@engine/4-runtime/runtime/coordinators/AureliaEnvironmentController';

const PANEL = path.resolve(
  process.cwd(),
  'client/src/2-systems/editor/admin/AdminPanelController.ts',
);

function readPanelField(field: string): number {
  const source = fs.readFileSync(PANEL, 'utf8');
  // Anchored on the declaration, not the first `120` in the file: the clamp bounds
  // and the `getWorldVisibilityMeters` accessor both mention numbers, and a scan
  // that grabbed the wrong one would pass while asserting nothing.
  const match = source.match(new RegExp(`private ${field}\\s*=\\s*([\\d.]+)\\s*;`));
  const raw = match?.[1];
  if (raw === undefined) {
    throw new Error(
      `could not read ${field} from ${PANEL} — the declaration changed shape, so this guard no longer tests anything`,
    );
  }
  return Number(raw);
}

describe('admin environment mirror defaults', () => {
  it('finds the declaration — a scan that matched nothing would pass on anything', () => {
    expect(Number.isFinite(readPanelField('worldVisibilityMeters'))).toBe(true);
    expect(Number.isFinite(readPanelField('worldDarkness'))).toBe(true);
  });

  it('agrees with the world on starting visibility', () => {
    expect(readPanelField('worldVisibilityMeters')).toBe(
      AURELIA_DEFAULT_ENVIRONMENT.visibilityMeters,
    );
  });

  it('agrees with the world on starting darkness', () => {
    expect(readPanelField('worldDarkness')).toBe(AURELIA_DEFAULT_ENVIRONMENT.darkness);
  });

  it('leaves the starting visibility inside the range the slider clamps to', () => {
    // `setWorldEnvironment` clamps to 10..600. A default outside that range would be
    // silently rewritten the first time the slider is read, which is a value that
    // disagrees with itself depending on who looked at it.
    expect(AURELIA_DEFAULT_ENVIRONMENT.visibilityMeters).toBeGreaterThanOrEqual(10);
    expect(AURELIA_DEFAULT_ENVIRONMENT.visibilityMeters).toBeLessThanOrEqual(600);
  });

  it('actually produces the transmittance it claims at the requested distance', () => {
    // `FogExp2` attenuates by `exp(-(d · density)^2)`. The whole point of deriving a
    // density from a visibility distance is that the distance MEANS something, so the
    // claim is that transmittance at exactly `visibilityMeters` equals the cutoff.
    //
    // This failed until the missing square root was fixed. `-ln(T) / V` is
    // `sqrt(-ln T)` — 1.978 — times too dense at every setting, and because it is a
    // constant factor the slider still responded, so nothing looked broken. The
    // module's own docblock had the model right and the algebra wrong, which is why
    // reading the comment did not catch it.
    const v = AURELIA_DEFAULT_ENVIRONMENT.visibilityMeters;
    const density = visibilityToFogDensity(v);
    expect(Math.exp(-Math.pow(v * density, 2))).toBeCloseTo(0.02, 6);
  });

  it('is monotonic — a larger visibility distance really does mean thinner fog', () => {
    // The property that makes the slider usable, and the one a constant factor could
    // never have broken on its own. Stated separately so a future change to the
    // cutoff constant has to satisfy it.
    expect(visibilityToFogDensity(600)).toBeLessThan(visibilityToFogDensity(300));
    expect(visibilityToFogDensity(300)).toBeLessThan(visibilityToFogDensity(120));
  });
});