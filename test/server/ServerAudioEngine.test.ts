import { describe, expect, it, vi } from 'vitest';
import { ServerAudioEngine } from '../../server/src/gameplay/audio/ServerAudioEngine';

function makeEngine(opts: {
  sessionId?: string;
  isAureliaFrontier?: boolean;
  playerCount?: number;
  weather?: { type: 'clear' | 'cloudy' | 'rainy' | 'stormy'; intensity: number };
  timeOfDay?: number;
}): { engine: ServerAudioEngine; broadcast: ReturnType<typeof vi.fn>; positions: Map<string, { x: number; y: number; z: number }> } {
  const broadcast = vi.fn();
  const positions = new Map<string, { x: number; y: number; z: number }>();
  for (let i = 0; i < (opts.playerCount ?? 1); i += 1) {
    positions.set(`player_${i}`, { x: 100 + i * 10, y: 1, z: 100 + i * 10 });
  }
  const engine = new ServerAudioEngine({
    sessionId: opts.sessionId ?? 'test-session',
    broadcast,
    getPlayerPositions: () => positions,
    isAureliaFrontier: () => opts.isAureliaFrontier ?? true,
    getWeather: () => opts.weather ?? { type: 'clear', intensity: 0 },
    getTimeOfDay: () => opts.timeOfDay ?? 0.5,
  });
  return { engine, broadcast, positions };
}

function stripTimestamp(e: unknown): unknown {
  const ev = e as Record<string, unknown>;
  const { timestamp, ...rest } = ev;
  return rest;
}

function collectAudioEvents(broadcast: ReturnType<typeof vi.fn>): unknown[] {
  return broadcast.mock.calls
    .filter((args) => args[0]?.type === 'AUDIO_EVENT')
    .map((args) => stripTimestamp(args[0]));
}

describe('ServerAudioEngine (Aurelia Frontier Mode)', () => {
  it('emits no audio events when not in aurelia frontier mode', () => {
    const { engine, broadcast } = makeEngine({ isAureliaFrontier: false });
    for (let i = 0; i < 1000; i += 1) {
      engine.tick(1);
    }
    expect(collectAudioEvents(broadcast)).toHaveLength(0);
  });

  it('schedules wind in seconds, not ticks: no gust in the first 10 s of clear weather at 60 Hz', () => {
    // Regression: intervals were tick counts authored for a ~20 Hz tick but
    // the session ticks at 60 Hz, so clear-weather wind fired every 2–5 s —
    // the rhythmic bloop heard at hub spawn. At step=1/60 the first gust
    // must not arrive before 22 s.
    const { engine, broadcast } = makeEngine({ isAureliaFrontier: true });
    for (let i = 0; i < 600; i += 1) engine.tick(1 / 60); // 10 seconds
    const windEvents = collectAudioEvents(broadcast).filter((e) => (e as any).subType === 'wind');
    expect(windEvents).toHaveLength(0);

    // ...and it does eventually arrive once the clear-weather window opens.
    for (let i = 0; i < 60 * 40; i += 1) engine.tick(1 / 60);
    expect(collectAudioEvents(broadcast).filter((e) => (e as any).subType === 'wind').length).toBeGreaterThan(0);
  });

  it('emits ambient_start after 600 ticks in aurelia mode', () => {
    const { engine, broadcast } = makeEngine({ isAureliaFrontier: true });
    for (let i = 0; i < 600; i += 1) {
      engine.tick(1);
    }
    const events = collectAudioEvents(broadcast);
    const ambientStart = events.find((e) => (e as any).subType === 'ambient_start');
    expect(ambientStart).toBeDefined();
    expect((ambientStart as any).soundKey).toBe('ambient_aurelia_bed');
    expect((ambientStart as any).category).toBe('ambient');
    expect((ambientStart as any).loop).toBe(true);
  });

  it('is deterministic: same sessionId produces same event sequence', () => {
    const a = makeEngine({ sessionId: 'deterministic-test' });
    const b = makeEngine({ sessionId: 'deterministic-test' });
    const eventsA: unknown[] = [];
    const eventsB: unknown[] = [];
    for (let i = 0; i < 2000; i += 1) {
      a.engine.tick(1);
      b.engine.tick(1);
      eventsA.push(...collectAudioEvents(a.broadcast));
      eventsB.push(...collectAudioEvents(b.broadcast));
      a.broadcast.mockClear();
      b.broadcast.mockClear();
    }
    expect(eventsA).toEqual(eventsB);
  });

  it('different sessionId produces different wind timing', () => {
    const a = makeEngine({ sessionId: 'session-a' });
    const b = makeEngine({ sessionId: 'session-b' });
    const windA: number[] = [];
    const windB: number[] = [];
    for (let i = 0; i < 5000; i += 1) {
      a.engine.tick(1);
      b.engine.tick(1);
      for (const call of a.broadcast.mock.calls) {
        const e = call[0] as any;
        if (e?.type === 'AUDIO_EVENT' && e.subType === 'wind') windA.push(e.timestamp);
      }
      for (const call of b.broadcast.mock.calls) {
        const e = call[0] as any;
        if (e?.type === 'AUDIO_EVENT' && e.subType === 'wind') windB.push(e.timestamp);
      }
      a.broadcast.mockClear();
      b.broadcast.mockClear();
    }
    expect(windA.length).toBeGreaterThan(0);
    expect(windB.length).toBeGreaterThan(0);
    expect(windA).not.toEqual(windB);
  });

  it('swapMusic emits music_swap and music_stop for previous track', () => {
    const { engine, broadcast } = makeEngine({ isAureliaFrontier: true });
    engine.swapMusic('track_a');
    broadcast.mockClear();
    engine.swapMusic('track_b');
    const events = collectAudioEvents(broadcast);
    const subTypes = events.map((e) => (e as any).subType);
    expect(subTypes).toContain('music_stop');
    expect(subTypes).toContain('music_swap');
    const swapEvent = events.find((e) => (e as any).subType === 'music_swap');
    expect((swapEvent as any).trackId).toBe('track_b');
  });

  it('stopMusic emits music_stop and clears active track', () => {
    const { engine, broadcast } = makeEngine({ isAureliaFrontier: true });
    engine.swapMusic('track_a');
    broadcast.mockClear();
    engine.stopMusic();
    const events = collectAudioEvents(broadcast);
    const musicStop = events.find((e) => (e as any).subType === 'music_stop');
    expect(musicStop).toBeDefined();
  });

  it('stopAmbient emits ambient_stop and clears ambient', () => {
    const { engine, broadcast } = makeEngine({ isAureliaFrontier: true });
    for (let i = 0; i < 600; i += 1) {
      engine.tick(1);
    }
    broadcast.mockClear();
    engine.stopAmbient();
    const events = collectAudioEvents(broadcast);
    const ambientStop = events.find((e) => (e as any).subType === 'ambient_stop');
    expect(ambientStop).toBeDefined();
  });

  it('emits footstep events only for players who are actually moving', () => {
    const { engine, broadcast, positions } = makeEngine({ playerCount: 3, isAureliaFrontier: true });
    // Stationary players: no footsteps at all (the old timer-only gate
    // thudded every ~45 ticks for a player standing still in the hub).
    for (let i = 0; i < 200; i += 1) engine.tick(1);
    let footstepEvents = collectAudioEvents(broadcast).filter((e) => (e as any).subType === 'footstep');
    expect(footstepEvents).toHaveLength(0);

    // One player walks; the other two stay put.
    broadcast.mockClear();
    for (let i = 0; i < 200; i += 1) {
      const p = positions.get('player_0')!;
      positions.set('player_0', { x: p.x + 0.25, y: p.y, z: p.z });
      engine.tick(1);
    }
    footstepEvents = collectAudioEvents(broadcast).filter((e) => (e as any).subType === 'footstep');
    expect(footstepEvents.length).toBeGreaterThan(0);
    const entityIds = new Set(footstepEvents.map((e) => (e as any).entityId));
    expect(entityIds).toEqual(new Set(['player_0']));
  });

  it('emits wind and lightning events at world positions', () => {
    const { engine, broadcast } = makeEngine({ isAureliaFrontier: true });
    for (let i = 0; i < 10000; i += 1) {
      engine.tick(1);
    }
    const events = collectAudioEvents(broadcast);
    const windEvents = events.filter((e) => (e as any).subType === 'wind');
    const lightningEvents = events.filter((e) => (e as any).subType === 'lightning');
    expect(windEvents.length).toBeGreaterThan(0);
    expect(lightningEvents.length).toBeGreaterThan(0);
    for (const event of windEvents) {
      expect((event as any).position).toMatchObject({
        x: expect.any(Number),
        y: expect.any(Number),
        z: expect.any(Number),
      });
      expect((event as any).category).toBe('ambient');
    }
    for (const event of lightningEvents) {
      expect((event as any).position).toMatchObject({
        x: expect.any(Number),
        y: expect.any(Number),
        z: expect.any(Number),
      });
      expect((event as any).category).toBe('weapon');
    }
  });

  it('sendActiveAudioTo re-sends the active music and ambient beds to one late joiner', () => {
    // The persistent hub: the session's one broadcast music_swap predates
    // most joiners. The late joiner must be handed the SAME beds (id +
    // volume) on their own socket, and nobody else must be re-broadcast to.
    const { engine, broadcast } = makeEngine({ isAureliaFrontier: true });
    engine.swapMusic('ambient_aurelia_drone', 0.3);
    for (let i = 0; i < 600; i += 1) engine.tick(1);
    broadcast.mockClear();

    const sent: unknown[] = [];
    engine.sendActiveAudioTo((message) => sent.push(message));

    const subTypes = sent.map((m) => (m as any).subType);
    expect(subTypes).toEqual(['music_swap', 'ambient_start']);
    expect(sent[0]).toMatchObject({ type: 'AUDIO_EVENT', trackId: 'ambient_aurelia_drone', volume: 0.3, loop: true });
    expect(sent[1]).toMatchObject({ type: 'AUDIO_EVENT', soundKey: 'ambient_aurelia_bed', loop: true });
    expect(collectAudioEvents(broadcast)).toHaveLength(0);
  });

  it('sendActiveAudioTo sends nothing when no bed is active, and no music after stopMusic', () => {
    const { engine } = makeEngine({ isAureliaFrontier: true });
    const sent: unknown[] = [];
    engine.sendActiveAudioTo((message) => sent.push(message));
    expect(sent).toHaveLength(0);

    engine.swapMusic('track_a');
    engine.stopMusic();
    engine.sendActiveAudioTo((message) => sent.push(message));
    expect(sent).toHaveLength(0);
  });

  it('dispose clears all state', () => {
    const { engine, broadcast } = makeEngine({ isAureliaFrontier: true });
    engine.swapMusic('track_a');
    for (let i = 0; i < 600; i += 1) {
      engine.tick(1);
    }
    engine.dispose();
    broadcast.mockClear();
    engine.tick(1000);
    expect(collectAudioEvents(broadcast)).toHaveLength(0);
  });

  it('stormy weather produces more wind and lightning than clear weather', () => {
    const clear = makeEngine({ sessionId: 'storm-test-clear', weather: { type: 'clear', intensity: 0 } });
    const storm = makeEngine({ sessionId: 'storm-test-storm', weather: { type: 'stormy', intensity: 1 } });
    let clearWind = 0;
    let clearLightning = 0;
    let stormWind = 0;
    let stormLightning = 0;
    for (let i = 0; i < 10000; i += 1) {
      clear.engine.tick(1);
      storm.engine.tick(1);
      for (const call of clear.broadcast.mock.calls) {
        const e = call[0] as any;
        if (e?.type === 'AUDIO_EVENT' && e.subType === 'wind') clearWind += 1;
        if (e?.type === 'AUDIO_EVENT' && e.subType === 'lightning') clearLightning += 1;
      }
      for (const call of storm.broadcast.mock.calls) {
        const e = call[0] as any;
        if (e?.type === 'AUDIO_EVENT' && e.subType === 'wind') stormWind += 1;
        if (e?.type === 'AUDIO_EVENT' && e.subType === 'lightning') stormLightning += 1;
      }
      clear.broadcast.mockClear();
      storm.broadcast.mockClear();
    }
    expect(stormWind).toBeGreaterThan(clearWind);
    expect(stormLightning).toBeGreaterThan(clearLightning);
  });

  it('night time produces louder ambient than noon', () => {
    const noon = makeEngine({ sessionId: 'ambient-noon', timeOfDay: 0.5 });
    const night = makeEngine({ sessionId: 'ambient-night', timeOfDay: 0.0 });
    let noonAmbientVolume = 0;
    let nightAmbientVolume = 0;
    for (let i = 0; i < 1200; i += 1) {
      noon.engine.tick(1);
      night.engine.tick(1);
      for (const call of noon.broadcast.mock.calls) {
        const e = call[0] as any;
        if (e?.type === 'AUDIO_EVENT' && e.subType === 'ambient_start') noonAmbientVolume = e.volume;
      }
      for (const call of night.broadcast.mock.calls) {
        const e = call[0] as any;
        if (e?.type === 'AUDIO_EVENT' && e.subType === 'ambient_start') nightAmbientVolume = e.volume;
      }
      noon.broadcast.mockClear();
      night.broadcast.mockClear();
    }
    expect(noonAmbientVolume).toBeGreaterThan(0);
    expect(nightAmbientVolume).toBeGreaterThan(noonAmbientVolume);
  });
});
