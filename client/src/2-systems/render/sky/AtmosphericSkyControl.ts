import type { WeatherPresetId } from './AtmosphericSkyContract';
import type { AtmosphericSkyCoordinator } from './AtmosphericSkyCoordinator';

/**
 * AtmosphericSkyControl — the ONE owner of the atmosphere's time-of-day and weather.
 *
 * WHY THIS EXISTS
 * ---------------
 * The atmospheric sky has always had a time-of-day, but it had no OWNER: the
 * value was a `const` captured at start-up inside `startAtmosphericSky`, copied
 * into the dome once (`coordinator.setTimeOfDay(timeOfDay)`) and into the
 * world-lighting tandem as a captured option (`startWorldAtmosphere({ timeOfDay })`).
 *
 * A captured value cannot be moved at runtime. There was therefore NO place a
 * developer could ask "make it noon" and have the answer stick — the question
 * had no owner to answer it.
 *
 * AND THE TRAP
 * -------------
 * The obvious fix — write the time into the dome and hope — does nothing,
 * because the world-lighting tandem re-applies its own captured time EVERY
 * FRAME (`sampleDayNight(options.timeOfDay)` inside its `onUpdate`). The dome
 * would move and the world would snap straight back: **a control that changes
 * something a later frame undoes is a control that does nothing.**
 *
 * So the time has to be read LIVE, every frame, by both halves of the tandem.
 * That is what this class is for: it holds the value, and it hands out a LIVE
 * reader (`timeSource()`) rather than a snapshot.
 *
 * ONE OWNER, NOT TWO
 * ------------------
 * The sky dome (`AtmosphericSkyCoordinator`) and the world lighting (the
 * tandem) are two consumers of ONE number. Neither of them owns it. They
 * subscribe as SINKS, and the control pushes into them. A third writer of
 * "what time is it" would be the bug this class exists to prevent.
 *
 * DETERMINISM
 * -----------
 * No wall clock, no `Math.random`, no frame counting: the value is whatever
 * the operator (or the world that started the sky) asked for, and it only
 * changes when somebody changes it.
 *
 * LAYER
 * -----
 * 2-systems, below every consumer: the admin panel (2-systems) and the sky
 * runtime (4-runtime) both sit above it, and the dome (2-systems) sits beside
 * it. Nothing here imports three.js, so it stays cheap and testable.
 */

/**
 * A consumer the control pushes the current time/weather into.
 *
 * The dome is one. The world-lighting tandem does NOT subscribe: it READS the
 * live value every frame instead, because it re-derives the whole scene
 * lighting from the time on every frame rather than from a pushed event.
 */
export interface AtmosphericSkySink {
  applyTimeOfDay(timeOfDay: number): void;
  applyWeather(weather: WeatherPresetId): void;
  applyEclipse?(amount: number): void;
}

/** The weather preset ids the control accepts, in the order the panel shows them. */
export const ATMOSPHERE_WEATHER_IDS: readonly WeatherPresetId[] = [
  'clear_day',
  'clear_night',
  'overcast_mist',
  'storm_front',
  'lunar_eclipse',
  'golden_hour',
  'dawn_drama',
  'heavy_overcast',
  'tropical_cumulus',
  'dusky',
];

/** Human labels for the preset buttons. The ids stay the wire/gameplay value. */
export const ATMOSPHERE_WEATHER_LABELS: Readonly<Record<WeatherPresetId, string>> = {
  clear_day: 'CLEAR DAY',
  clear_night: 'CLEAR NIGHT',
  overcast_mist: 'OVERCAST',
  storm_front: 'STORM',
  lunar_eclipse: 'ECLIPSE',
  golden_hour: 'GOLDEN HOUR',
  dawn_drama: 'DAWN DRAMA',
  heavy_overcast: 'HEAVY OVERCAST',
  tropical_cumulus: 'TROPICAL CUMULUS',
  dusky: 'DUSKY',
};

export class AtmosphericSkyControl {
  /**
   * The time of day, as a fraction of a full cycle:
   * 0 = midnight, 0.25 = sunrise, 0.5 = noon, 0.75 = sunset.
   *
   * Held as [0, 1] rather than [0, 1): `1` is the END of the day and reads as
   * midnight through the same `euclideanModulo` the shared direction model
   * uses, so the slider can sit at its maximum without the value jumping back
   * to zero under the operator's finger.
   */
  private timeOfDay = 0;

  private weather: WeatherPresetId = 'clear_night';
  private eclipse = 0;

  private readonly sinks = new Set<AtmosphericSkySink>();

  /**
   * The LIVE time reader. ONE closure, created once, so a consumer can hold it
   * for the whole session and always read the CURRENT value.
   */
  private readonly liveTimeSource = (): number => this.timeOfDay;

  getTimeOfDay(): number {
    return this.timeOfDay;
  }

  getWeather(): WeatherPresetId {
    return this.weather;
  }

  getEclipse(): number {
    return this.eclipse;
  }

  /**
   * True while something is actually consuming this control.
   *
   * A control that reads nothing is a field that lies (AGENTS.md §3, the
   * 2026-10-14 settings entry), so the panel asks this before it offers a
   * slider: with the sky disabled (`?sky=0`) nothing would read the value, and
   * the panel says so instead of pretending.
   */
  isActive(): boolean {
    return this.sinks.size > 0;
  }

  /**
   * Move the time of day. Clamped to [0, 1]; a non-finite value is ignored
   * (it would silently become NaN and take the sun's direction with it).
   *
   * Every sink is notified, so the dome's half of the sky follows the same
   * number as the world's half.
   */
  setTimeOfDay(value: number): void {
    if (!Number.isFinite(value)) return;
    const next = Math.min(1, Math.max(0, value));
    if (next === this.timeOfDay) return;
    this.timeOfDay = next;
    for (const sink of this.sinks) sink.applyTimeOfDay(next);
  }

  /** Apply a whole weather preset by id. Unknown ids are ignored. */
  setWeather(preset: WeatherPresetId): void {
    if (!ATMOSPHERE_WEATHER_IDS.includes(preset)) return;
    this.weather = preset;
    this.eclipse = preset === 'lunar_eclipse' ? 1 : 0;
    for (const sink of this.sinks) {
      sink.applyWeather(preset);
      sink.applyEclipse?.(this.eclipse);
    }
  }

  /**
   * Subscribe a consumer. Returns the unsubscribe function.
   *
   * The sink is given the CURRENT values immediately, so a consumer that
   * attaches late (the sky starting after the panel was built) is never left
   * showing the previous world's sky.
   */
  attach(sink: AtmosphericSkySink): () => void {
    this.sinks.add(sink);
    sink.applyTimeOfDay(this.timeOfDay);
    sink.applyWeather(this.weather);
    sink.applyEclipse?.(this.eclipse);
    return () => {
      this.sinks.delete(sink);
    };
  }

  /**
   * The LIVE time-of-day reader.
   *
   * This is the whole point of the class: the consumer calls it EVERY FRAME
   * and gets the value as it is NOW, not as it was when the consumer was
   * built. The world-lighting tandem used to read a captured `timeOfDay`
   * option every frame, which is why a runtime control could never survive
   * the frame after it was set.
   */
  timeSource(): () => number {
    return this.liveTimeSource;
  }
}

/**
 * The process-wide control.
 *
 * WHY A SINGLETON: the developer box (the admin panel) lives in `2-systems`
 * and the sky runtime lives in `4-runtime`, and the composition root between
 * them (`phase5-ui.ts`) is LEAD-ONLY. A module-level instance is the one way
 * both sides can reach the SAME owner without a second instance and without a
 * second owner of "what time is it". The alternative — the panel constructing
 * its own copy — is precisely the bug this class exists to prevent.
 *
 * It is seeded by whoever starts the sky (`startAtmosphericSky`), and it is
 * read by whoever wants to move it (the admin panel).
 */
let instance: AtmosphericSkyControl | null = null;

export function getAtmosphericSkyControl(): AtmosphericSkyControl {
  if (!instance) instance = new AtmosphericSkyControl();
  return instance;
}

/**
 * Drop the process-wide control. Test/teardown seam only — a session must NOT
 * call this, because a second session would then start from a different
 * "current time" than the one the panel is showing.
 */
export function resetAtmosphericSkyControl(): void {
  instance = null;
}

/**
 * The options the world-lighting tandem reads, with a LIVE `timeOfDay`.
 *
 * `timeOfDay` is a GETTER, not a value. The tandem reads `options.timeOfDay`
 * on every frame, so a getter is what turns a captured snapshot into a live
 * read — and a live read is the only thing that lets a runtime control
 * survive the next frame instead of being overwritten by it.
 *
 * The type is structural on purpose: this module must not depend on the
 * 4-runtime seam's own interface, or the owner would sit ABOVE its consumer.
 */
export interface LiveAtmosphereOptions {
  readonly timeOfDay: number;
  readonly coordinator?: AtmosphericSkyCoordinator | null;
  readonly reportDarkness?: (darkness: number) => void;
}

/**
 * Build the live options object for the world-lighting tandem.
 *
 * THE DEFECT THIS SHAPE EXISTS TO PREVENT: passing `timeOfDay: <a number>`
 * reads fine, compiles fine, and produces a control that changes the sky for
 * exactly one frame.
 */
export function createLiveAtmosphereOptions(
  control: AtmosphericSkyControl,
  extra?: {
    coordinator?: AtmosphericSkyCoordinator | null;
    reportDarkness?: (darkness: number) => void;
  },
): LiveAtmosphereOptions {
  return {
    get timeOfDay(): number {
      return control.getTimeOfDay();
    },
    coordinator: extra?.coordinator,
    reportDarkness: extra?.reportDarkness,
  };
}

/**
 * The time of day as a wall clock, for the panel's readout.
 *
 * Pure and deterministic: 0 is midnight, 0.5 is noon, 1 is the end of the day
 * (which reads as midnight again, because that is what it is).
 */
export function formatTimeOfDay(timeOfDay: number): string {
  if (!Number.isFinite(timeOfDay)) return '--:--';
  const totalMinutes = Math.round(timeOfDay * 24 * 60) % (24 * 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}
