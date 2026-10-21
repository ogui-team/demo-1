/**
 * THE ANIMATION FEATURE FLAG — OFF by default.
 *
 * ── WHY A FLAG AT ALL ────────────────────────────────────────────────────────
 *
 * The render path is the source of half the entries in AGENTS.md §3: the
 * composite prefab colours that collapsed into one, the selection outline that
 * stopped following, the rotate gizmo that drifted off its object. Every one of
 * them was a builder doing the right thing and a later pass undoing it, and
 * every one of them was invisible until a player looked at the screen.
 *
 * An animation system is exactly that shape of change: it writes transforms
 * into bones that other code also writes, on a path nobody has an authored
 * model for yet. Every model in this repository is a procedurally built
 * `THREE.Group`; there are no model files. So the animation path has no
 * production subject today, and shipping it enabled would be shipping an
 * untested transform writer into every character in the game.
 *
 * Hence: OFF. The system is constructed, registered and ticked either way —
 * so the wiring is proven — but with the flag off it does not touch a single
 * transform. That is the difference between "a feature nobody turned on" and
 * "a feature that is off".
 *
 * ── WHY IT IS NOT IN THE CENTRAL `FeatureManager` ────────────────────────────
 *
 * `client/src/1-kernel/core/FeatureManager.ts` is the engine's feature-flag
 * registry, and its key set is a closed union (`FeatureConfig`). Adding an
 * `animation` key to it means editing a file this wave does not own, so the
 * flag lives here, in the module that owns the behaviour, and a REQUEST is
 * filed for the central registration. When the key lands there, this module
 * becomes a thin adapter over it and nothing else changes.
 *
 * ── THE PERSISTED OVERRIDE ───────────────────────────────────────────────────
 *
 * The flag is read from `localStorage` so a developer can turn the animation
 * on in a running client without a rebuild. The read is guarded: there is no
 * `localStorage` in a node test environment, and a missing one must not throw
 * inside a render loop.
 */

const STORAGE_KEY = 'engine_feature_animation';

/** The default. OFF — see the file header for why. */
export const ANIMATION_FEATURE_DEFAULT = false;

let override: boolean | null = null;
let storageRead = false;

function readStorage(): boolean | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return null;
    return raw === '1' || raw === 'true';
  } catch {
    // A storage that throws (private mode, blocked cookies) is not an error
    // worth propagating: the flag simply keeps its default.
    return null;
  }
}

function writeStorage(enabled: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // As above: a storage that cannot be written leaves the in-memory value
    // authoritative, which is what the caller asked for.
  }
}

/**
 * Whether the animation system is allowed to touch anything.
 *
 * The value is resolved once per call, so a developer can flip it in the
 * console and see the next frame change.
 */
export function isAnimationEnabled(): boolean {
  if (override !== null) return override;
  if (!storageRead) {
    storageRead = true;
    override = readStorage();
  }
  return override ?? ANIMATION_FEATURE_DEFAULT;
}

/**
 * Turns the animation system on or off.
 *
 * Persisted, so the choice survives a reload. Returns the value now in force.
 */
export function setAnimationEnabled(enabled: boolean): boolean {
  override = enabled;
  storageRead = true;
  writeStorage(enabled);
  return override;
}

/**
 * Forgets the override and the persisted value, returning the flag to its
 * default.
 *
 * The tests use this: a flag that leaks between test files is a flag whose
 * default is not really the default.
 */
export function resetAnimationFeatureFlag(): void {
  override = null;
  storageRead = false;
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to do: there is no persisted value to remove.
  }
}
