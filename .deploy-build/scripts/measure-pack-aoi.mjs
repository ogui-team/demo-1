/**
 * Measure what the point-7 area-of-interest filter actually saves.
 *
 * WHY A SCRIPT AND NOT A CLAIM
 * ----------------------------
 * `/status` is unauthenticated and already carries the two numbers this compares.
 * Before it did not: the UNFILTERED sender's `bytesPerSecond` had no reader
 * anywhere in the tree, so the only way to compare the two paths was to reason
 * about them. This samples the endpoint instead.
 *
 *   FRONTIER_PACK_AOI unset  -> `frontierPackSender.bytesPerSecond` is the truth,
 *                                `frontierPackAoi.enabled` is false
 *   FRONTIER_PACK_AOI=1      -> `frontierPackAoi.estimatedBytes` grows per player,
 *                                `frontierPackSender` is flat at zero
 *
 * So the script reports both and computes the per-player ratio, which is the only
 * comparison that means anything: with two players the filtered total is expected
 * to be HIGHER than the unfiltered single stream if neither of them is being
 * filtered, and lower once they stand far enough apart.
 *
 * USAGE
 *   node scripts/measure-pack-aoi.mjs --seconds 30
 *   node scripts/measure-pack-aoi.mjs --url http://127.0.0.1:3001/status --seconds 30
 *
 * It prints JSON on stdout so two runs can be diffed:
 *   node scripts/measure-pack-aoi.mjs --seconds 30 > aoi-off.json
 *   # restart the server with FRONTIER_PACK_AOI=1
 *   node scripts/measure-pack-aoi.mjs --seconds 30 > aoi-on.json
 *   node scripts/compare-pack-aoi.mjs aoi-off.json aoi-on.json
 */

import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: process.env.KILO_STATUS_URL ?? 'http://127.0.0.1:3001/status' },
    seconds: { type: 'string', default: '20' },
    intervalMs: { type: 'string', default: '1000' },
  },
});

const url = values.url;
const durationMs = Number(values.seconds) * 1000;
const intervalMs = Number(values.intervalMs);

if (!Number.isFinite(durationMs) || durationMs <= 0) {
  console.error(`--seconds must be a positive number, got ${values.seconds}`);
  process.exit(2);
}

/** The first session that carries a frontier pack, which is the one that matters. */
function pickPackSession(body) {
  const sessions = body?.sessionDiagnostics ?? [];
  return sessions.find((session) => session?.frontierPack) ?? null;
}

async function sample() {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} -> HTTP ${response.status}`);
  const body = await response.json();
  const session = pickPackSession(body);
  if (!session) throw new Error('no session with frontierPack diagnostics — is a frontier session running?');

  const aoi = session.frontierPackAoi ?? {};
  return {
    at: Date.now(),
    players: body.clients ?? 0,
    aoiEnabled: aoi.enabled === true,
    // Unfiltered path: a real per-second rate already, no differencing needed.
    unfilteredBytesPerSecond: session.frontierPackSender?.bytesPerSecond ?? null,
    unfilteredSent: session.frontierPackSender?.sent ?? null,
    // Filtered path: a running total, so the caller has to difference it.
    aoiSent: aoi.sends ?? null,
    aoiDeliveredRecords: aoi.deliveredMobRecords ?? null,
    aoiWithheldRecords: aoi.withheldMobRecords ?? null,
    aoiDeliveredRatio: aoi.deliveredRatio ?? null,
    aoiEstimatedBytes: aoi.estimatedBytes ?? null,
    aoiMembershipForcedFulls: aoi.membershipForcedFulls ?? null,
    aoiGlobalForcedFulls: aoi.globalForcedFulls ?? null,
    aoiTrackedRecipients: aoi.trackedRecipients ?? null,
    aoiRadiusMetres: aoi.radiusMetres ?? null,
    aoiSnapshotHz: aoi.snapshotHz ?? null,
  };
}

async function main() {
  const samples = [];
  const deadline = Date.now() + durationMs;

  while (Date.now() < deadline) {
    samples.push(await sample());
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(intervalMs, remaining)));
  }

  if (samples.length < 2) {
    console.error('only one sample — raise --seconds so a rate can be differenced');
    process.exit(1);
  }

  const first = samples[0];
  const last = samples[samples.length - 1];
  const elapsedSeconds = (last.at - first.at) / 1000;

  const perPlayerAoiBytesPerSecond = first.aoiEnabled && last.aoiEstimatedBytes !== null && elapsedSeconds > 0
    ? (last.aoiEstimatedBytes - first.aoiEstimatedBytes) / elapsedSeconds
    : null;

  const result = {
    url,
    samples: samples.length,
    elapsedSeconds: Number(elapsedSeconds.toFixed(2)),
    players: last.players,
    aoiEnabled: first.aoiEnabled,
    // The headline comparison. `null` on the run that cannot produce it, which is
    // the point: a run with the filter on has no unfiltered rate to divide by.
    unfilteredBytesPerSecond: first.unfilteredBytesPerSecond,
    aoiBytesPerSecondAllPlayers: perPlayerAoiBytesPerSecond === null
      ? null
      : Number(perPlayerAoiBytesPerSecond.toFixed(1)),
    aoiBytesPerSecondPerPlayer: perPlayerAoiBytesPerSecond === null || last.players === 0
      ? null
      : Number((perPlayerAoiBytesPerSecond / last.players).toFixed(1)),
    deliveredRatio: last.aoiDeliveredRatio,
    membershipForcedFulls: last.aoiMembershipForcedFulls,
    globalForcedFulls: last.aoiGlobalForcedFulls,
    trackedRecipients: last.aoiTrackedRecipients,
    radiusMetres: last.aoiRadiusMetres,
    snapshotHz: last.aoiSnapshotHz,
    caveat: 'm25_mob_count_agrees in multiplayer-scorecard.mjs compares two clients\' mob counts and will report fail under the filter, because per-player filtered counts legitimately differ. That stage is not a desync signal in this mode.',
  };

  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error(`measure-pack-aoi: ${error.message}`);
  process.exit(1);
});