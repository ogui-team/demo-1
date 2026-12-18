import { describe, expect, it } from 'vitest';
import { shouldRestoreEditorWorld, type EditorOpenOptions } from '../../client/src/4-runtime/ui/UICompositionCoordinator';

describe('shouldRestoreEditorWorld (editor spawn/hub fix)', () => {
  it('restores the last active buffer by default', () => {
    expect(shouldRestoreEditorWorld({})).toBe(true);
    expect(shouldRestoreEditorWorld({ preserveActiveLevel: false })).toBe(true);
  });

  it('does NOT restore for a clean editor (the Map Editor button)', () => {
    // Regression: the map editor used to always restore the last buffer, which
    // could be the Aurelia hub, so the editor opened on the hub and Play spawned
    // there. A clean editor must skip the restore.
    expect(shouldRestoreEditorWorld({ restoreFromBuffer: false })).toBe(false);
  });

  it('does NOT restore when preserving the active level (OPEN IN EDITOR handoff)', () => {
    expect(shouldRestoreEditorWorld({ preserveActiveLevel: true })).toBe(false);
  });

  it('treats explicit restore-from-buffer as restoring', () => {
    const opts: EditorOpenOptions = { restoreFromBuffer: true };
    expect(shouldRestoreEditorWorld(opts)).toBe(true);
  });
});
