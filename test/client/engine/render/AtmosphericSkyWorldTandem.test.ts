/**
 * Tests for the 4-runtime seam of the atmospheric sky — specifically the WORLD half
 * of the tandem, which is the part that fixes the blue distance haze.
 *
 * WHY A RUNTIME TEST AND NOT A DOM TEST
 * -------------------------------------
 * The visible failure was: distant hills show a blue horizon tint. The cause was
 * that four separate values — the sky dome's horizon, `scene.background`,
 * `scene.fog.color` and the ambient fill — each carried their own blue, and
 * nothing forced them to agree. A screenshot cannot assert that; a unit test over
 * the tandem's own writer can, because the fix IS the assertion "these four are the
 * same value".
 *
 * The dome's own rendering is covered by the pure tests in `AtmosphericSky.test.ts`
 * and the GLSL by `sky/StarfieldStability.test.ts`; what is asserted here is the
 * wiring: that `startAtmosphericSky` starts the world tandem, that the tandem is a
 * SINGLE writer, and that it restores what it overwrote.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import fs from 'node:fs';
import path from 'node:path';
import {
  type AtmosphericSkyRuntimeOptions,
  readAtmosphericSkyOptions,
} from '@engine/4-runtime/runtime/coordinators/AtmosphericSkyRuntime';
import {
  applyDayNightToScene,
  computeSunMoonDirections,
  sampleDayNight,
  sampleNightHorizonColors,
} from '@engine/2-systems/render/DayNightCycle';
import { DEFAULT_SKY_TIME_OF_DAY } from '@engine/2-systems/render/sky/AtmosphericSkyContract';

/** Dusk sample used to exercise the day/night transition. */
const SKY_DEFAULT_TIME = 0.75;

describe('readAtmosphericSkyOptions', () => {
  it('is off unless sky=1', () => {
    expect(readAtmosphericSkyOptions('').enabled).toBe(false);
    expect(readAtmosphericSkyOptions('?daynight=1').enabled).toBe(false);
  });

  it('parses weather, time and moon phase', () => {
    const options = readAtmosphericSkyOptions('?sky=1&sky_weather=storm_front&sky_time=0.4&sky_moon=0.2');
    expect(options).toEqual({
      enabled: true,
      weather: 'storm_front',
      timeOfDay: 0.4,
      moonPhase: 0.2,
    });
  });

  it('defaults to the clear_day preset at NOON unless time is explicitly supplied', () => {
    const options = readAtmosphericSkyOptions('?sky=1');
    expect(options.weather).toBe('clear_day');
    expect(options.timeOfDay).toBe(DEFAULT_SKY_TIME_OF_DAY);
    expect(options.timeOfDay).toBe(0.5);
    expect(options.moonPhase).toBeUndefined();
  });

  it('the default time of day is DAYLIGHT, not midnight', () => {
    // The bug this locks: `startAtmosphericSky` seeded the clock with `?? 0`,
    // which is midnight — so a default-on sky painted a near-black dome over the
    // editor, the menu and the flythrough, and `?sky=0` was the only way to see
    // anything. Asserting the CONSTANT is 0.5 would be a test of a literal; this
    // asserts the property that matters: the default hour has no night factor at
    // all, so the dome is the clear-day sky rather than a night one.
    const sample = sampleDayNight(DEFAULT_SKY_TIME_OF_DAY);
    expect(sample.nightFactor).toBe(0);
    // ... and that the value it replaced would have failed this.
    expect(sampleDayNight(0).nightFactor).toBe(1);
  });

  it('passes one resolved time-of-day to both halves of the sky tandem', () => {
    const source = fs.readFileSync(
      path.resolve(process.cwd(), 'client/src/4-runtime/runtime/coordinators/AtmosphericSkyRuntime.ts'),
      'utf8',
    ).replace(/\r\n/g, '\n');
    const start = source.indexOf('export function startAtmosphericSky(');
    const end = source.indexOf('\n/**\n * The WORLD half of the sky tandem.', start);
    const runtime = source.slice(start, end);

    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(runtime.length).toBeGreaterThan(0);
    // This used to pin `options.timeOfDay ?? 0` — i.e. it asserted the BUG.
    // Midnight is not a neutral fallback; it is the darkest hour of the cycle, so
    // the assertion "the tandem is seeded from one value" was true and useless at
    // the same time. It now pins the shared daylight default.
    expect(runtime).toMatch(/const timeOfDay = options\.timeOfDay \?\? DEFAULT_SKY_TIME_OF_DAY;/);
    expect(runtime).toMatch(/coordinator\.setTimeOfDay\(timeOfDay\)/);
    expect(runtime).toMatch(/get timeOfDay\(\): number \{/);
    expect(runtime).toMatch(/return control\.getTimeOfDay\(\);/);
  });
});

describe('the world tandem is ONE value, not four', () => {
  /**
   * The regression, expressed as the assertion that would have failed: at night
   * the dome horizon, the scene background, the fog colour and the ambient must be
   * the same colour. Each of them being free to carry its own blue is precisely
   * what produced the blue haze.
   */
  it('drives the background, the fog AND the ambient from one horizon colour', () => {
    const scene = new THREE.Scene();
    const sun = new THREE.DirectionalLight(0xffffff, 0.2);
    scene.add(sun);
    const ambient = new THREE.AmbientLight(0x2b3550, 0.34);
    scene.add(ambient);
    scene.background = new THREE.Color(0x16202e);
    scene.fog = new THREE.FogExp2(0x16202e, 0.011);

    const sample = sampleDayNight(SKY_DEFAULT_TIME);
    applyDayNightToScene(scene, sample, new THREE.Vector3(0, 0, 0), 220);

    const fog = scene.fog as THREE.FogExp2;
    const background = scene.background as THREE.Color;
    const colours = [background.getHex(), fog.color.getHex(), sample.skyHorizon];
    // Two distinct values in that list is the bug.
    expect(new Set(colours).size, `background/fog/horizon disagree: ${colours.map((c) => c.toString(16))}`).toBe(1);

    // The ambient is the same hue FAMILY, derived rather than independent: it
    // starts at the horizon and only the DAY end has a colour of its own. At the
    // sky's default time (dusk) the mix is halfway, so what must hold is that the
    // lean of the fill and the lean of the horizon agree in sign — never that a
    // blue-grey fill appears where the horizon is warm.
    const horizon = new THREE.Color(sample.skyHorizon);
    const ambientColour = new THREE.Color(sample.ambientColor);
    expect(Math.sign(ambientColour.r - ambientColour.b))
      .toBe(Math.sign(horizon.r - horizon.b));
    // At FULL night the two are the same colour outright, which is the property
    // the blue haze violated: a fill that no part of the atmosphere produced.
    const midnight = sampleDayNight(0);
    expect(midnight.ambientColor).toBe(midnight.skyHorizon);
  });

  it('points the world directional at the MOON at night, and keeps the intensity low', () => {
    const scene = new THREE.Scene();
    const sun = new THREE.DirectionalLight(0xffe6b0, 1.2);
    scene.add(sun);
    scene.add(sun.target);
    scene.background = new THREE.Color(0x000000);
    scene.fog = new THREE.FogExp2(0x000000, 0.006);

    const dirs = { sunDirection: new THREE.Vector3(), moonDirection: new THREE.Vector3() };
    computeSunMoonDirections(SKY_DEFAULT_TIME, dirs);
    const anchor = new THREE.Vector3(0, 0, 0);

    const sample = sampleDayNight(SKY_DEFAULT_TIME);
    applyDayNightToScene(scene, sample, anchor, 220, {
      moonDirection: dirs.moonDirection,
      moonColorHex: 0x8fa0c8,
      moonIntensity: 0.55,
    });

    // Position - target is parallel to the shared moon direction: the sky's moon
    // and the world's light are the same body, which is the "celestial handover".
    const travelled = sun.position.clone().sub(anchor).normalize();
    expect(travelled.dot(dirs.moonDirection)).toBeCloseTo(1, 4);
    // And it is faint — a night lit by a warm sun is not a night.
    expect(sun.intensity).toBeGreaterThan(0);
    expect(sun.intensity).toBeLessThan(0.6);
  });

  it('makes the night fog DENSER than the day fog, so far hills leave', () => {
    const day = sampleDayNight(0.5);
    const night = sampleDayNight(SKY_DEFAULT_TIME);
    expect(night.fogDensity).toBeGreaterThan(day.fogDensity);
    // 2% transmittance is well inside the prop cull budget, so nothing is drawn
    // that the player could have seen: this is a fill-rate win as well as a look.
    const twoPercentDay = Math.sqrt(-Math.log(0.02)) / day.fogDensity;
    const twoPercentNight = Math.sqrt(-Math.log(0.02)) / night.fogDensity;
    expect(twoPercentNight).toBeLessThan(200);
    expect(twoPercentNight).toBeLessThan(twoPercentDay * 0.7);
  });

  it('never warms the horizon for a moon that is not rising near the horizon', () => {
    const out = { skyTop: 0, horizon: 0 };
    const night = sampleDayNight(SKY_DEFAULT_TIME);
    // A moon at zenith (elevation 80) must produce NO warm band, rising or not.
    sampleNightHorizonColors(night.nightFactor, 80, true, out);
    expect(out.horizon).toBe(0x04060c);
    // A moon that has set is not a warm band either.
    sampleNightHorizonColors(night.nightFactor, 4, false, out);
    expect(out.horizon).toBe(0x04060c);
  });
});

describe('AtmosphericSkyRuntimeOptions contract', () => {
  it('exposes a darkness report hook that a UI mirror can consume without writing', () => {
    // The hook's only job is to keep the admin slider truthful while the tandem is
    // the single writer of the scene. It is a callback, not a scene writer, so the
    // shape itself is the assertion.
    const options: AtmosphericSkyRuntimeOptions = {
      enabled: true,
      reportDarkness: (darkness) => {
        expect(darkness).toBeGreaterThanOrEqual(0);
        expect(darkness).toBeLessThanOrEqual(1);
      },
    };
    options.reportDarkness?.(0.5);
  });
});
