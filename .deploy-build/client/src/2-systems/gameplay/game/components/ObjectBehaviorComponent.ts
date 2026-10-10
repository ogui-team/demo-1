/**
 * ObjectBehaviorComponent
 * ======================
 * Data-driven behaviour/effect payload for authored world objects.
 *
 * Design decision: NO user script execution.
 * --------------------------------------------
 * The engine already ships a `ScriptingSystem` with a sandboxed `ScriptAPI`,
 * but it is unbound (never driven by the runtime loop) and wiring it to
 * map-authored data would mean a saved map can execute arbitrary JS.
 * Instead, an object stores a declarative list of effects. A single runtime
 * system interprets them. That keeps everything:
 *   - serializable (SaveLoadManager / SceneSerializationSystem handle it),
 *   - undo/redo-able (EditorAuthorityCoordinator already diffs components),
 *   - safe (no code from data files),
 *   - consistent with the existing `triggerVolume` / `health` components.
 */

/** Continuous rotation around an axis, e.g. a slowly turning idol. */
export interface RotateEffect {
  kind: 'rotate';
  /** Which axis spins: 'x' | 'y' | 'z'. Defaults to 'y'. */
  axis: 'x' | 'y' | 'z';
  /** Degrees per second. Negative reverses the direction. */
  speedDegPerSec: number;
  /** When false the object keeps its authored rotation and just stops. */
  enabled: boolean;
}

/** Rock/obstacle burning: area damage over time plus a fire visual. */
export interface BurnEffect {
  kind: 'burn';
  /** Damage per second dealt to anything standing inside the radius. */
  damagePerSecond: number;
  /** Effect radius in metres. */
  radius: number;
  /** How long the object keeps burning; <= 0 means indefinitely. */
  durationSec: number;
  /** Visual flicker amplitude for the emissive fire colour. */
  glowIntensity: number;
  enabled: boolean;
}

/** Generic knockback / radial impulse applied on a timer. */
export interface DamageZoneEffect {
  kind: 'damageZone';
  damagePerSecond: number;
  radius: number;
  /** Which entity classes are affected. */
  affect: 'player' | 'enemies' | 'all';
  enabled: boolean;
}

export type ObjectEffect = RotateEffect | BurnEffect | DamageZoneEffect;

export interface ObjectBehaviorComponentData {
  type: 'objectBehavior';
  effects: ObjectEffect[];
}

export function createObjectBehaviorComponent(effects: ObjectEffect[] = []): ObjectBehaviorComponentData {
  return { type: 'objectBehavior', effects };
}

/** Runtime-only bookkeeping; never serialized back into the component. */
export interface ObjectBehaviorRuntimeState {
  /** Seconds this object has been burning. */
  burnElapsed: number;
  /** Accumulator for discrete damage ticks so DoT is frame-rate independent. */
  damageAccumulator: number;
  /** Rotation angle currently applied on top of the authored rotation. */
  spinAngleRad: number;
  /** True once burnDurationSec elapsed (only for finite burns). */
  burnFinished: boolean;
}

export function createObjectBehaviorRuntimeState(): ObjectBehaviorRuntimeState {
  return {
    burnElapsed: 0,
    damageAccumulator: 0,
    spinAngleRad: 0,
    burnFinished: false,
  };
}

/** Normalizes whatever is in `component.data.effects` into a safe list. */
export function normalizeObjectEffects(raw: unknown): ObjectEffect[] {
  if (!Array.isArray(raw)) return [];

  const out: ObjectEffect[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const kind = (entry as { kind?: unknown }).kind;
    if (kind === 'rotate') {
      const axisRaw = (entry as { axis?: unknown }).axis;
      const axis: RotateEffect['axis'] = axisRaw === 'x' || axisRaw === 'z' ? axisRaw : 'y';
      out.push({
        kind: 'rotate',
        axis,
        speedDegPerSec: clampFinite((entry as { speedDegPerSec?: unknown }).speedDegPerSec, 30, -720, 720),
        enabled: (entry as { enabled?: unknown }).enabled !== false,
      });
      continue;
    }
    if (kind === 'burn') {
      out.push({
        kind: 'burn',
        damagePerSecond: clampFinite((entry as { damagePerSecond?: unknown }).damagePerSecond, 8, 0, 200),
        radius: clampFinite((entry as { radius?: unknown }).radius, 3, 0.1, 60),
        durationSec: clampFinite((entry as { durationSec?: unknown }).durationSec, 10, 0, 3600),
        glowIntensity: clampFinite((entry as { glowIntensity?: unknown }).glowIntensity, 1.6, 0, 20),
        enabled: (entry as { enabled?: unknown }).enabled !== false,
      });
      continue;
    }
    if (kind === 'damageZone') {
      const affectRaw = (entry as { affect?: unknown }).affect;
      const affect: DamageZoneEffect['affect'] =
        affectRaw === 'player' || affectRaw === 'enemies' ? affectRaw : 'all';
      out.push({
        kind: 'damageZone',
        damagePerSecond: clampFinite((entry as { damagePerSecond?: unknown }).damagePerSecond, 5, 0, 200),
        radius: clampFinite((entry as { radius?: unknown }).radius, 3, 0.1, 60),
        affect,
        enabled: (entry as { enabled?: unknown }).enabled !== false,
      });
    }
  }
  return out;
}

function clampFinite(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}
