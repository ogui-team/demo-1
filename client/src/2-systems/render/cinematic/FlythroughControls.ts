// File: client/src/2-systems/render/cinematic/FlythroughControls.ts
//
// THE BUTTON BAR
// --------------
// The fly-through was keyboard-only from the day it was written, which made the
// whole benchmark — shots, field size, flock, islands, both ladders — a desktop
// instrument. On a phone there was nothing to press at all, and the demo that is
// supposed to show the engine off could not be operated on the device most people
// would watch it on.
//
// ONE TABLE, RENDERED ONCE
// ------------------------
// Same reasoning as `FlythroughKeymap.ts`, and the same trap avoided: a second
// listing of the controls (the bar here, the key list in the HUD footer) drifts
// the moment either is edited. So the actions live here in data, the overlay
// renders buttons from them, and the camera system dispatches them. The keys
// still work — this ADDS a surface, it does not replace one — and a key that no
// longer has a button here is a bug in this table.
//
// WHAT A BUTTON IS ALLOWED TO DO
// ------------------------------
// Exactly what its key does, no more. Every action below maps to a method that
// already existed and was already reachable from the keyboard; the bar is a
// second route to the same behaviour, which is why nothing here contains a
// conditional the key handler does not. A button that quietly does something
// extra would make the two surfaces disagree, and the keyboard one is the one
// with the console history.

/** Everything a press on the bar can ask the camera system to do. */
export type FlythroughControlAction =
  | { readonly kind: 'togglePause' }
  | { readonly kind: 'previousShot' }
  | { readonly kind: 'nextShot' }
  | { readonly kind: 'restartShot' }
  | { readonly kind: 'speed'; readonly direction: 1 | -1 }
  | { readonly kind: 'toggleLooping' }
  | { readonly kind: 'cycleStage' }
  | { readonly kind: 'fieldSize'; readonly direction: 1 | -1 }
  | { readonly kind: 'resetField' }
  | { readonly kind: 'swarm'; readonly direction: 1 | -1 }
  | { readonly kind: 'islands'; readonly direction: 1 | -1 }
  | { readonly kind: 'dwellers'; readonly direction: 1 | -1 }
  | { readonly kind: 'trees'; readonly direction: 1 | -1 }
  | { readonly kind: 'rocks'; readonly direction: 1 | -1 }
  | { readonly kind: 'geometryBenchmark' }
  | { readonly kind: 'pipelineBenchmark' }
  | { readonly kind: 'toggleFreeCamera' }
  | { readonly kind: 'freeMove'; readonly axis: FreeCameraAxis; readonly held: boolean }
  | { readonly kind: 'freeSpeed'; readonly direction: 1 | -1 }
  | { readonly kind: 'freelook'; readonly direction: -1 | 1 }
  | { readonly kind: 'toggleHud' }
  | { readonly kind: 'toggleLetterbox' }
  | { readonly kind: 'toggleKeys' }
  | { readonly kind: 'toggleDay' }
  | { readonly kind: 'debug' }
  | { readonly kind: 'exit' };

/**
 * The axes a held button can push the free camera along.
 *
 * Declared here rather than imported from `FreeCamera` so this table stays a
 * leaf module: the overlay imports it, and the system imports the overlay.
 */
export type FreeCameraAxis = 'forward' | 'back' | 'left' | 'right' | 'up' | 'down' | 'sprint';

/** The live numbers a button label may need to read, pushed once per frame. */
export interface FlythroughControlReadout {
  readonly paused: boolean;
  readonly looping: boolean;
  readonly speedMultiplier: number;
  /** Short stage name, e.g. `showcase`. Not the HUD's sentence about it. */
  readonly stageName: string;
  readonly freeCamera: boolean;
  readonly sweepRunning: boolean;
  readonly dayMode: boolean;
}

export interface FlythroughControlButton {
  readonly id: string;
  /** Short face text. Glyphs where a word would not fit on a 390 px screen. */
  readonly label: string;
  /** Full name, for the tooltip and the accessible label. */
  readonly hint: string;
  readonly action: FlythroughControlAction;
  /**
   * A label that depends on live state (pause shows RESUME once paused).
   * Optional: a button with no function of this keeps its static label.
   */
  readonly labelFor?: (readout: FlythroughControlReadout) => string;
  /** Renders in its "on" styling — a toggle, not a one-shot. */
  readonly toggleFor?: (readout: FlythroughControlReadout) => boolean;
}

/** Separator inserted between button groups, not a button itself. */
export interface FlythroughControlSeparator {
  readonly separator: true;
}

export type FlythroughControlEntry = FlythroughControlButton | FlythroughControlSeparator;

function isSeparator(entry: FlythroughControlEntry): entry is FlythroughControlSeparator {
  return (entry as FlythroughControlSeparator).separator === true;
}

export { isSeparator };

function formatMultiplier(value: number): string {
  return `×${value.toFixed(2)}`;
}

/**
 * The main bar: everything the key map advertises, in the order the shots need
 * it. Playback first, because that is what someone reaching for a phone presses;
 * measurement last, because it is what a developer reaches for second.
 */
export const FLYTHROUGH_CONTROLS: readonly FlythroughControlEntry[] = [
  { id: 'prev_shot', label: '⏮', hint: 'Previous shot', action: { kind: 'previousShot' } },
  {
    id: 'pause',
    label: '⏸',
    hint: 'Pause / resume the shot',
    action: { kind: 'togglePause' },
    labelFor: (readout) => (readout.paused ? '▶' : '⏸'),
    toggleFor: (readout) => readout.paused,
  },
  { id: 'next_shot', label: '⏭', hint: 'Next shot', action: { kind: 'nextShot' } },
  { id: 'restart_shot', label: '↻', hint: 'Restart the current shot', action: { kind: 'restartShot' } },
  {
    id: 'loop',
    label: '🔁',
    hint: 'Loop the shot list',
    action: { kind: 'toggleLooping' },
    toggleFor: (readout) => readout.looping,
  },
  { id: 'speed_down', label: '−', hint: 'Slower, down to 0.25x', action: { kind: 'speed', direction: -1 } },
  {
    id: 'speed_up',
    label: '+',
    hint: 'Faster, up to 4x',
    action: { kind: 'speed', direction: 1 },
  },
  { separator: true },
  {
    id: 'stage',
    label: 'STAGE',
    hint: 'Cycle the stage: one mesh → streamed chunks → live world',
    action: { kind: 'cycleStage' },
  },
  { id: 'field_down', label: 'FIELD −', hint: 'Smaller field, 4.6 to 49 km', action: { kind: 'fieldSize', direction: -1 } },
  { id: 'field_up', label: 'FIELD +', hint: 'Bigger field, 4.6 to 49 km', action: { kind: 'fieldSize', direction: 1 } },
  { id: 'field_reset', label: '12 km', hint: 'Reset the field to 12 km', action: { kind: 'resetField' } },
  { separator: true },
  { id: 'birds_down', label: 'BIRDS −', hint: 'Fewer birds', action: { kind: 'swarm', direction: -1 } },
  { id: 'birds_up', label: 'BIRDS +', hint: 'More birds, up to 60 000', action: { kind: 'swarm', direction: 1 } },
  { id: 'islands_down', label: 'ISL −', hint: 'Fewer sky islands', action: { kind: 'islands', direction: -1 } },
  { id: 'islands_up', label: 'ISL +', hint: 'More sky islands', action: { kind: 'islands', direction: 1 } },
  { id: 'dwellers_down', label: 'DWELL −', hint: 'Fewer island dwellers, 128 at a time', action: { kind: 'dwellers', direction: -1 } },
  { id: 'dwellers', label: 'DWELL +', hint: 'More island dwellers, 128 at a time', action: { kind: 'dwellers', direction: 1 } },
  { id: 'trees_down', label: 'TREES −', hint: 'Fewer trees', action: { kind: 'trees', direction: -1 } },
  { id: 'trees', label: 'TREES +', hint: 'More trees', action: { kind: 'trees', direction: 1 } },
  { id: 'rocks_down', label: 'ROCKS −', hint: 'Fewer rocks', action: { kind: 'rocks', direction: -1 } },
  { id: 'rocks', label: 'ROCKS +', hint: 'More rocks', action: { kind: 'rocks', direction: 1 } },
  { separator: true },
  {
    id: 'geometry_benchmark',
    label: 'GEO ⏱',
    hint: 'Geometry benchmark ladder',
    action: { kind: 'geometryBenchmark' },
    labelFor: (readout) => (readout.sweepRunning ? 'GEO ■' : 'GEO ⏱'),
    toggleFor: (readout) => readout.sweepRunning,
  },
  {
    id: 'pipeline_benchmark',
    label: 'POST ⏱',
    hint: 'Post-processing benchmark ladder',
    action: { kind: 'pipelineBenchmark' },
    labelFor: (readout) => (readout.sweepRunning ? 'POST ■' : 'POST ⏱'),
    toggleFor: (readout) => readout.sweepRunning,
  },
  {
    id: 'free_camera',
    label: 'FREE CAM',
    hint: 'Take the camera, then drag to look and hold the pad to fly',
    action: { kind: 'toggleFreeCamera' },
    toggleFor: (readout) => readout.freeCamera,
  },
  {
    id: 'letterbox',
    label: 'BARS',
    hint: 'Show or hide the cinematic bars only',
    action: { kind: 'toggleLetterbox' },
  },
  {
    id: 'day',
    label: '☀️ DAY',
    hint: 'Force daylight on every shot — overrides the shot\'s time of day',
    action: { kind: 'toggleDay' },
    labelFor: (readout) => (readout.dayMode ? '🌙 NIGHT' : '☀️ DAY'),
    toggleFor: (readout) => readout.dayMode,
  },
  {
    id: 'keys',
    label: 'KEYS',
    hint: 'Show or hide the keyboard reference',
    action: { kind: 'toggleKeys' },
  },
  {
    id: 'hud',
    label: 'HUD',
    hint: 'Hide everything, for a clean screenshot',
    action: { kind: 'toggleHud' },
  },
  { id: 'exit', label: '✕ EXIT', hint: 'Leave the demo — the main menu re-opens', action: { kind: 'exit' } },
];

/**
 * The free camera's own pad, shown only while it holds the camera.
 *
 * HELD, NOT TAPPED. `held: true` on press and `held: false` on release is the
 * whole design: a one-shot tap would move the camera a fixed step and then stop,
 * which on a phone reads as a stutter rather than as flying. The overlay sends
 * both events from the same button, and releasing the pointer anywhere — including
 * after the finger has slid off the pad — releases the key, because a held flag
 * with no way to clear it is a camera that flies into the ground forever.
 */
export const FLYTHROUGH_FREE_CAMERA_CONTROLS: readonly FlythroughControlButton[] = [
  { id: 'fc_sprint', label: 'SPRINT', hint: 'Sprint, held', action: { kind: 'freeMove', axis: 'sprint', held: true } },
  { id: 'fc_up', label: '⤒', hint: 'Climb', action: { kind: 'freeMove', axis: 'up', held: true } },
  { id: 'fc_down', label: '⤓', hint: 'Descend', action: { kind: 'freeMove', axis: 'down', held: true } },
  { id: 'fc_forward', label: '▲', hint: 'Fly forward', action: { kind: 'freeMove', axis: 'forward', held: true } },
  { id: 'fc_back', label: '▼', hint: 'Fly back', action: { kind: 'freeMove', axis: 'back', held: true } },
  { id: 'fc_left', label: '◀', hint: 'Strafe left', action: { kind: 'freeMove', axis: 'left', held: true } },
  { id: 'fc_right', label: '▶', hint: 'Strafe right', action: { kind: 'freeMove', axis: 'right', held: true } },
  { id: 'fc_slow', label: 'SLOWER', hint: 'Free-camera speed down', action: { kind: 'freeSpeed', direction: -1 } },
  { id: 'fc_fast', label: 'FASTER', hint: 'Free-camera speed up', action: { kind: 'freeSpeed', direction: 1 } },
];

export { formatMultiplier };
