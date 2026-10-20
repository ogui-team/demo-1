/**
 * THE LOAD RUN
 * =============
 *
 * Open N simulated players against a real server, hold them there for a window, and
 * report what was observed. The orchestration lives here; the CLI is in `index.mjs`.
 *
 * WHAT "THE LOAD HAPPENED" MEANS, AND HOW IT IS PROVED
 * ------------------------------------------------------
 * A harness that reports zeros after a run where nothing happened has produced a
 * number nobody observed. So the run ends with a VERDICT, and the verdict is built
 * from facts the run collected:
 *
 *   · at least one client received a `GAME_START` — the session really started;
 *   · at least one client received a state frame — the world really was replicated;
 *   · the server issued as many distinct player ids as there were clients — the
 *     guest-id collapse did not happen (see `client.mjs`);
 *   · the handshake the server answered with is the handshake that was sent.
 *
 * When any of those is false, `verdict.ok` is false and the CLI exits non-zero. A run
 * that could not happen is a FAILURE, not a measurement of zero.
 *
 * THE TICK OBSERVATION, AND WHAT IT IS NOT
 * -----------------------------------------
 * From the wire the harness can measure the server's tick PERIOD: the `tick` field of
 * each state frame and the time it arrived. That is a real measurement, taken from
 * outside the server, and it is what the report calls `observedTickPeriodMs`.
 *
 * It is NOT the server's tick DURATION — how long the server's own work takes. Only
 * the server can measure that, on its own route. So the two are separate fields with
 * separate provenance, and the tick duration is `null` with a reason when there is no
 * `/metrics` route to read it from.
 */

import { SimulatedClient } from './client.mjs';
import { createBinarySnapshotReader } from './binary-snapshot.mjs';
import { machineSpec, ProcessSampler, SystemCpuSampler, discoverPidOnPort } from './process.mjs';
import { compareHandshake, resolveHandshake } from './protocol.mjs';
import { readStatus, scrapeMetrics, packSenderRate } from './server-metrics.mjs';
import { spawnServer } from './spawn-server.mjs';
import { bytesPerSecond, percentile, round, summarizeDurations } from './stats.mjs';

const CONNECT_TIMEOUT_MS = 20_000;
const GAME_START_TIMEOUT_MS = 60_000;
const SETTLE_MS = 1_500;

/**
 * Wait for a condition, polling.
 *
 * @param {() => boolean} condition
 * @param {string} what
 * @param {number} timeoutMs
 * @returns {Promise<void>}
 */
export function waitFor(condition, what, timeoutMs = CONNECT_TIMEOUT_MS) {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      let satisfied = false;
      try {
        satisfied = condition();
      } catch {
        satisfied = false;
      }
      if (satisfied) return resolve();
      if (Date.now() - startedAt > timeoutMs) {
        return reject(new Error(`timed out after ${timeoutMs}ms waiting for ${what}`));
      }
      setTimeout(poll, 25);
    };
    poll();
  });
}

/**
 * Connect `count` clients with a bounded concurrency.
 *
 * @param {number} count
 * @param {number} concurrency
 * @param {(index: number) => Promise<SimulatedClient>} factory
 * @returns {Promise<SimulatedClient[]>}
 */
export async function connectClients(count, concurrency, factory) {
  const clients = [];
  let next = 0;
  const worker = async () => {
    while (next < count) {
      const index = next;
      next += 1;
      clients.push(await factory(index));
    }
  };
  const workers = Array.from({ length: Math.min(concurrency, count) }, () => worker());
  await Promise.all(workers);
  return clients.sort((left, right) => left.index - right.index);
}

/**
 * The tick period the server's own frames imply, as seen from the wire.
 *
 * ONE STREAM AT A TIME. The world has more than one stream on it, and more than one
 * of them carries the server's tick: `TICK_SYNC` is the server's tick clock (one per
 * tick) and `WORLD_DELTA` carries the same tick on the snapshot stream (which does
 * not run at the tick rate). Timing the gaps of both together measures the gap
 * between two DIFFERENT streams — the first version of this harness reported a 10 ms
 * p50 and a 100 Hz "tick rate" on a 60 Hz server, because it was timing the
 * interleaving of a 60 Hz clock and a 30 Hz snapshot.
 *
 * The period is the wall-clock gap between two frames DIVIDED BY the number of server
 * ticks between them. Using the tick delta rather than the raw gap matters when the
 * server coalesced two ticks into one frame: the raw gap would then read as two tick
 * periods and report a tick rate half of the real one.
 *
 * @param {Array<{at: number, tick: number|null, type: string}>} frames
 * @param {string|null} type The message type to measure, or null for every ticked frame.
 * @returns {{periods: number[], rateHz: number|null, source: string, framesUsed: number}}
 */
export function observeTickPeriod(frames, type = null) {
  const tickFrames = frames.filter(
    (frame) => typeof frame.tick === 'number' && (type === null || frame.type === type),
  );
  const periods = [];
  for (let index = 1; index < tickFrames.length; index += 1) {
    const previous = tickFrames[index - 1];
    const current = tickFrames[index];
    const gapMs = current.at - previous.at;
    if (gapMs <= 0) continue;
    const tickDelta = current.tick - previous.tick;
    if (tickDelta > 1) {
      periods.push(gapMs / tickDelta);
    } else {
      periods.push(gapMs);
    }
  }
  if (periods.length === 0) {
    return {
      periods: [],
      rateHz: null,
      framesUsed: tickFrames.length,
      source: tickFrames.length === 0
        ? `no "${type ?? 'any'}" frame in the window carried a server tick, so the tick period was not observed`
        : `one "${type ?? 'any'}" frame carried a tick, so no interval could be measured`,
    };
  }
  const median = percentile(periods, 50);
  return {
    periods,
    rateHz: median && median > 0 ? round(1000 / median) : null,
    framesUsed: tickFrames.length,
    source: 'the gap between consecutive server frames, divided by the server tick delta when there was one',
  };
}

/**
 * The tick-carrying streams, measured separately.
 *
 * @param {Array<{at: number, tick: number|null, type: string}>} frames
 * @returns {Array<{type: string, periods: number[], rateHz: number|null, framesUsed: number, source: string}>}
 */
export function observeTickStreams(frames) {
  const types = [...new Set(frames.filter((frame) => typeof frame.tick === 'number').map((frame) => frame.type))];
  return types.map((type) => ({ type, ...observeTickPeriod(frames, type) }));
}

/**
 * THE VERDICT
 * ============
 *
 * Whether the load HAPPENED, judged from what the run collected. A run that could not
 * happen is a FAILURE and not a measurement of zero — a report that says "0 bytes
 * received" after a run where nothing connected reads as a finding, and it is not.
 *
 * TWO IDENTITIES, AND THE DIFFERENCE MATTERS
 * ------------------------------------------
 * `playerId` is the server-side ACCOUNT — the identity the inventory file, the
 * scoreboard row and the gold balance are keyed on. `sessionPlayerId` is the id the
 * running session keys the player by, and the server derives a distinct one per
 * connection when two connections claim the same account.
 *
 * So a load can have N session players and ONE account. The session load is real (N
 * players are being simulated), but every one of them is writing the same inventory
 * file and the same scoreboard row, which is not the load a real N-player session is.
 * The harness asks for distinct accounts, and the run FAILS when it does not get them
 * — because "3 clients" in the report has to mean three players, not three
 * connections to one player.
 *
 * @param {Array<{gameStarted: boolean, stateFrames: number, playerId: string|null, sessionPlayerId: string|null}>} perClient
 * @param {{agreed: boolean, differences: string[]}|null} handshakeCheck
 * @param {Array<{agreed: boolean, differences: string[]}>} headerChecks
 * @returns {{failures: string[], distinctAccounts: number, distinctSessionPlayers: number, startedClients: number, clientsWithState: number}}
 */
export function assessLoad(perClient, handshakeCheck, headerChecks) {
  const failures = [];
  const startedClients = perClient.filter((client) => client.gameStarted);
  const clientsWithState = perClient.filter((client) => client.stateFrames > 0);
  const distinctAccounts = new Set(perClient.map((client) => client.playerId).filter(Boolean));
  const distinctSessionPlayers = new Set(perClient.map((client) => client.sessionPlayerId).filter(Boolean));

  if (perClient.length === 0) failures.push('no client connected');
  if (startedClients.length === 0) failures.push('no client received a GAME_START, so the session never started');
  if (clientsWithState.length === 0) failures.push('no client received a state frame, so no world was replicated');
  if (perClient.length > 0 && distinctAccounts.size < perClient.length) {
    failures.push(
      `the server issued ${distinctAccounts.size} distinct account(s) for ${perClient.length} clients — `
      + 'the clients collapsed onto one identity, so the per-player work (inventory, scoreboard, '
      + 'quests) was NOT exercised per client and the load is smaller than the report says',
    );
  }
  if (perClient.length > 0 && distinctSessionPlayers.size < perClient.length) {
    failures.push(
      `the server issued ${distinctSessionPlayers.size} distinct session player id(s) for ${perClient.length} clients`,
    );
  }

  if (handshakeCheck && !handshakeCheck.agreed) {
    failures.push(`the server's handshake disagreed with the one sent: ${handshakeCheck.differences.join('; ')}`);
  }

  // The cheap header read of the binary snapshot stream is checked against the shared
  // codec's decode. A disagreement means the harness is reading the wire wrong, and
  // every tick number it would publish would be a number nothing observed.
  const disagreed = (headerChecks ?? []).filter((check) => !check.agreed);
  if (disagreed.length > 0) {
    failures.push(
      'the harness\'s binary snapshot header read disagreed with the shared codec\'s own decode: '
      + disagreed.flatMap((check) => check.differences).join('; '),
    );
  }

  return {
    failures,
    distinctAccounts: distinctAccounts.size,
    distinctSessionPlayers: distinctSessionPlayers.size,
    startedClients: startedClients.length,
    clientsWithState: clientsWithState.length,
  };
}

/**
 * Run the load and produce the report.
 *
 * @param {{
 *   scenario: object,
 *   wsUrl: string,
 *   httpUrl: string,
 *   port: number,
 *   serverPid: number|null,
 *   spawn: boolean,
 *   repoRoot: string,
 *   label: string,
 *   runId: string,
 *   concurrency: number,
 *   processSampleMs: number,
 *   command: string,
 * }} options
 * @returns {Promise<object>}
 */
export async function runLoad(options) {
  const scenario = options.scenario;
  const startedAt = new Date();
  const failures = [];

  const handshake = await resolveHandshake({ repoRoot: options.repoRoot });

  let spawned = null;
  let serverPid = options.serverPid ?? null;
  let httpUrl = options.httpUrl;
  let wsUrl = options.wsUrl;
  try {
    if (options.spawn) {
      spawned = await spawnServer({ repoRoot: options.repoRoot, port: options.port });
      serverPid = spawned.pid;
      httpUrl = spawned.baseUrl;
      wsUrl = `ws://127.0.0.1:${spawned.port}`;
    } else if (serverPid === null && Number.isInteger(options.port)) {
      serverPid = await discoverPidOnPort(options.port);
    }
  } catch (error) {
    return failedReport(options, handshake, error.message, startedAt);
  }

  const sampler = new ProcessSampler(serverPid, options.processSampleMs);
  sampler.start();
  const harnessSampler = new ProcessSampler(process.pid, options.processSampleMs);
  harnessSampler.start();
  // The whole machine's load, so the server's CPU number can be read in context.
  const systemSampler = new SystemCpuSampler(options.processSampleMs);
  systemSampler.start();

  const clients = [];
  let window = { start: 0, end: 0 };
  let status = null;
  let metrics = null;
  const binaryReader = createBinarySnapshotReader();

  try {
    const connected = await connectClients(scenario.clients, options.concurrency, async (index) => {
      const client = new SimulatedClient({
        url: wsUrl,
        index,
        runId: options.runId,
        inputHz: scenario.inputHz,
        binaryReader,
      });
      await client.connect();
      return client;
    });
    clients.push(...connected);

    const host = clients[0];
    host.host({
      protocol: handshake.protocol,
      map: scenario.map,
      mode: scenario.mode,
      maxPlayers: Math.max(scenario.clients, 8),
      persistent: scenario.persistent,
      name: `load-harness-${options.runId}`,
    });
    await waitFor(() => host.roomId !== null, 'the host JOIN_ACK');
    const roomId = host.roomId;

    for (const joiner of clients.slice(1)) {
      joiner.join({ protocol: handshake.protocol, roomId });
      await waitFor(() => joiner.roomId !== null, `the JOIN_ACK of ${joiner.name}`);
    }

    for (const client of clients) client.ready();
    await waitFor(() => clients.some((client) => client.gameStarted), 'GAME_START', GAME_START_TIMEOUT_MS);

    // The inputs start BEFORE the window opens, so the players are already moving when
    // the first measured second begins.
    for (const client of clients) client.startInput();
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

    const windowStart = Date.now();
    await new Promise((resolve) => setTimeout(resolve, scenario.seconds * 1000));
    const windowEnd = Date.now();
    window = { start: windowStart, end: windowEnd };

    status = await readStatus(httpUrl, roomId);
    metrics = await scrapeMetrics(httpUrl);
  } catch (error) {
    failures.push(`the run failed before the measurement window closed: ${error.message}`);
  } finally {
    sampler.stop();
    harnessSampler.stop();
    systemSampler.stop();
    for (const client of clients) client.close();
    if (spawned) await spawned.stop();
  }

  const windowSeconds = Math.max(0.001, (window.end - window.start) / 1000);
  const perClient = clients.map((client) => client.summary(window));

  // ── THE VERDICT ────────────────────────────────────────────────────────────
  const answeredHandshake = clients.find((client) => client.joinAckProtocol)?.joinAckProtocol ?? null;
  const handshakeCheck = compareHandshake(handshake.protocol, answeredHandshake);
  const headerChecks = perClient
    .map((client) => client.binaryHeaderCheck)
    .filter((check) => check !== null && check !== undefined);
  const verdict = assessLoad(perClient, answeredHandshake ? handshakeCheck : null, headerChecks);
  failures.push(...verdict.failures);
  const { distinctAccounts, distinctSessionPlayers } = verdict;

  // ── THE OBSERVATIONS ───────────────────────────────────────────────────────
  const stateFrames = perClient.flatMap((client) => client.windowFrames);
  // The tick period is measured PER CLIENT and PER STREAM, and the periods are then
  // pooled.
  //
  // Flattening every client's frames into one sequence and timing the gaps would
  // measure the gap between two DIFFERENT clients' frames — three clients at 60 Hz
  // produce a 5.5 ms gap that says nothing about the server's tick. Each client's
  // frames are its own sampling of the same server tick, so each is measured on its
  // own and the periods are pooled.
  const perClientStreams = perClient.map((client) => observeTickStreams(client.windowFrames));
  const streamTypes = [...new Set(perClientStreams.flatMap((streams) => streams.map((stream) => stream.type)))];
  const tickStreams = streamTypes.map((type) => {
    const periods = perClientStreams.flatMap(
      (streams) => streams.find((stream) => stream.type === type)?.periods ?? [],
    );
    const framesUsed = perClientStreams.reduce(
      (total, streams) => total + (streams.find((stream) => stream.type === type)?.framesUsed ?? 0),
      0,
    );
    const median = percentile(periods, 50);
    return {
      type,
      framesUsed,
      rateHz: median && median > 0 ? round(1000 / median) : null,
      // The rate the frames actually arrived at, which is the same number as the
      // inverse of the MEAN period. It is reported next to the median-derived rate
      // because the two disagree when the distribution is skewed — and a tick loop
      // that misses ticks IS a skewed distribution.
      framesPerSecondPerClient: perClient.length > 0
        ? round((framesUsed / perClient.length) / windowSeconds)
        : null,
      periodMs: summarizeDurations(periods),
    };
  });
  // The headline is the server's own tick clock when it is on the wire.
  const headlineStream = tickStreams.find((stream) => stream.type === 'TICK_SYNC') ?? tickStreams[0] ?? null;
  const snapshotFrameSizes = stateFrames
    .filter((frame) => frame.type === 'WORLD_DELTA' || frame.type === 'FULL_SYNC_DATA')
    .map((frame) => frame.bytes);
  const packFrameSizes = stateFrames
    .filter((frame) => frame.type === 'FRONTIER_PACK_SNAPSHOT')
    .map((frame) => frame.bytes);

  const totalBytesReceived = perClient.reduce((total, client) => total + client.bytesReceived, 0);
  const totalBytesSent = perClient.reduce((total, client) => total + client.bytesSent, 0);
  const aggregate = {
    clientsReporting: perClient.length,
    clientsStarted: verdict.startedClients,
    distinctAccounts,
    distinctSessionPlayers,
    bytesReceived: totalBytesReceived,
    bytesReceivedPerSecond: bytesPerSecond(totalBytesReceived, windowSeconds),
    bytesSent: totalBytesSent,
    bytesSentPerSecond: bytesPerSecond(totalBytesSent, windowSeconds),
    bytesReceivedPerClientPerSecond: perClient.length > 0
      ? round(totalBytesReceived / windowSeconds / perClient.length)
      : null,
    perClientBytesPerSecond: perClient.map((client) => client.bytesReceivedPerSecond),
  };

  const serverProcess = sampler.summary();
  const harnessProcess = harnessSampler.summary();
  const frontierPack = status?.frontierPack ?? null;
  const packCeiling = typeof frontierPack?.maxActors === 'number' ? frontierPack.maxActors : null;
  const packPopulation = typeof frontierPack?.mobCount === 'number'
    ? frontierPack.mobCount
    : (typeof frontierPack?.activeMobs === 'number' ? frontierPack.activeMobs : null);

  const report = {
    schema: 'load-harness/report@1',
    generatedAt: new Date().toISOString(),
    label: options.label,
    command: options.command,
    machine: machineSpec(),
    scenario: {
      name: scenario.name,
      description: scenario.description,
      requestedClients: scenario.clients,
      startedClients: verdict.startedClients,
      map: scenario.map,
      mode: scenario.mode,
      persistent: scenario.persistent,
      inputHz: scenario.inputHz,
      windowSeconds: round(windowSeconds),
      requestedNpcCount: scenario.requestedNpcCount,
      observedPackActors: packPopulation,
      packActorCeiling: packCeiling,
      npcTargetReached: scenario.requestedNpcCount === null
        ? null
        : (typeof packPopulation === 'number' && packPopulation >= scenario.requestedNpcCount),
      npcNote: scenario.requestedNpcCount === null
        ? null
        : `the scenario asks for ${scenario.requestedNpcCount} NPCs; the server's pack pool carried ${packPopulation ?? 'an unknown number'} `
          + `(ceiling ${packCeiling ?? 'unknown'}), so the request was NOT met and the numbers below describe the population that actually existed`,
    },
    server: {
      url: httpUrl,
      wsUrl,
      pid: serverPid,
      launchMode: spawned?.launchMode ?? 'attached',
      launchNote: spawned?.launchMode === 'ts-node'
        ? 'the server ran under ts-node, so its resident set includes the TypeScript compiler and is NOT a production memory figure'
        : (spawned?.launchMode === 'built'
          ? 'the server ran the built bundle in server/dist, the same shape a deployment runs'
          : 'the harness attached to a server it did not start'),
      process: serverProcess,
      statusAvailable: status?.available ?? false,
      statusReason: status?.reason ?? null,
      connectedClients: status?.clients ?? null,
      sessionCount: status?.sessions ?? null,
      tickRate: status?.tickRate ?? null,
      snapshotBytes: status?.snapshotBytes ?? null,
      frontierPack: status?.frontierPack ?? null,
      packSender: packSenderRate(status?.packSender ?? null),
    },
    harness: {
      pid: process.pid,
      process: harnessProcess,
      note: 'the load generator shares the machine with the server it is measuring; its own cpu is the load it added to the box',
    },
    machineLoad: systemSampler.summary(),
    tick: {
      observedPeriodMs: headlineStream
        ? { ...headlineStream.periodMs, source: 'the gap between consecutive server frames of one message type, divided by the server tick delta when there was one' }
        : { ...summarizeDurations([]), source: 'no frame in the window carried a server tick' },
      observedRateHz: headlineStream?.rateHz ?? null,
      observedStreamType: headlineStream?.type ?? null,
      streams: tickStreams,
      binarySnapshotStream: {
        available: binaryReader.available,
        reason: binaryReader.reason,
        headerChecks: headerChecks.length,
        headerChecksAgreed: headerChecks.filter((check) => check.agreed).length,
      },
      serverDurationMs: metrics?.tickDuration ?? {
        p50: null,
        p95: null,
        max: null,
        shape: 'unknown',
        metricNames: [],
        note: 'not measured: no /metrics route was available to read the server\'s own tick duration from',
      },
      metricsRoute: metrics?.route ?? null,
    },
    bandwidth: {
      aggregate,
      perClient: perClient.map((client, index) => ({
        name: client.name,
        playerId: client.playerId,
        sessionPlayerId: client.sessionPlayerId,
        gameStarted: client.gameStarted,
        errorMessage: client.errorMessage,
        closedReason: client.closedReason,
        frames: client.frames,
        bytesReceived: client.bytesReceived,
        bytesReceivedPerSecond: client.bytesReceivedPerSecond,
        stateFrames: client.stateFrames,
        stateBytes: client.stateBytes,
        stateBytesPerSecond: client.stateBytesPerSecond,
        bytesSent: client.bytesSent,
        channels: client.channels,
        lifetimeChannels: client.lifetimeChannels,
        binaryHeaderCheck: client.binaryHeaderCheck,
        tickStreams: perClientStreams[index].map((stream) => ({
          type: stream.type,
          rateHz: stream.rateHz,
          periodMs: summarizeDurations(stream.periods),
        })),
      })),
    },
    snapshotBytes: {
      worldDeltaAndFullSync: summarizeDurations(snapshotFrameSizes),
      frontierPack: summarizeDurations(packFrameSizes),
      note: 'the byte size of the frames the clients actually received, per frame type',
    },
    handshake: {
      provenance: handshake.provenance,
      serverAttemptError: handshake.serverAttemptError,
      agreedWithServer: answeredHandshake ? handshakeCheck.agreed : null,
      differences: handshakeCheck.differences,
      sent: handshake.protocol,
      received: answeredHandshake,
    },
    verdict: {
      ok: failures.length === 0,
      failures,
    },
  };

  return report;
}

/**
 * A report for a run that never started.
 *
 * @param {object} options
 * @param {object} handshake
 * @param {string} reason
 * @param {Date} startedAt
 * @returns {object}
 */
function failedReport(options, handshake, reason, startedAt) {
  return {
    schema: 'load-harness/report@1',
    generatedAt: new Date().toISOString(),
    label: options.label,
    command: options.command,
    machine: machineSpec(),
    scenario: {
      name: options.scenario.name,
      description: options.scenario.description,
      requestedClients: options.scenario.clients,
      startedClients: 0,
      map: options.scenario.map,
      mode: options.scenario.mode,
      persistent: options.scenario.persistent,
      inputHz: options.scenario.inputHz,
      windowSeconds: 0,
      requestedNpcCount: options.scenario.requestedNpcCount,
      observedPackActors: null,
      packActorCeiling: null,
      npcTargetReached: null,
      npcNote: null,
    },
    server: { url: options.httpUrl, wsUrl: options.wsUrl, pid: null, process: null },
    harness: { pid: process.pid, process: null },
    tick: {
      observedPeriodMs: summarizeDurations([]),
      observedRateHz: null,
      serverDurationMs: { p50: null, p95: null, max: null, shape: 'unknown', metricNames: [], note: 'not measured: the run never started' },
      metricsRoute: null,
    },
    bandwidth: { aggregate: null, perClient: [] },
    snapshotBytes: { worldDeltaAndFullSync: summarizeDurations([]), frontierPack: summarizeDurations([]), note: 'not measured: the run never started' },
    handshake: { provenance: handshake.provenance, serverAttemptError: handshake.serverAttemptError, agreedWithServer: null, differences: [], sent: handshake.protocol, received: null },
    verdict: { ok: false, failures: [`the run never started: ${reason}`] },
    startedAt: startedAt.toISOString(),
  };
}
