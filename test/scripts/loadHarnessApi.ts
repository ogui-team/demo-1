/**
 * A TYPED DOOR ONTO THE PLAIN-ESM HARNESS
 * =======================================
 *
 * The load harness is JavaScript: `node scripts/load-harness/index.mjs` has to run
 * without a build step, because `client/package.json` points three npm scripts at it
 * and a build step in the middle of a stress test is a build step that can fail.
 *
 * TypeScript therefore has no declarations for it, and importing it from a test is
 * TS7016. The test tree's type-check is a RATCHET (`scripts/validate-test-typecheck.mjs`:
 * the error count may fall, and it may not rise), so a new TS7016 is a new error and
 * the gate goes red.
 *
 * So the harness is imported HERE, once, and the shapes are declared here. The
 * declarations are a copy, and a copy can drift from the original — which is why
 * `assertShape` checks every declared member against the real module at load time.
 * A drift then FAILS the suite, loudly, instead of turning a test into a no-op that
 * passes because the thing it names is gone.
 */

// @ts-ignore -- the harness is plain ESM JavaScript; see the header.
import * as statsModule from '../../scripts/load-harness/stats.mjs';
// @ts-ignore -- the harness is plain ESM JavaScript; see the header.
import * as clientModule from '../../scripts/load-harness/client.mjs';
// @ts-ignore -- the harness is plain ESM JavaScript; see the header.
import * as protocolModule from '../../scripts/load-harness/protocol.mjs';
// @ts-ignore -- the harness is plain ESM JavaScript; see the header.
import * as scenariosModule from '../../scripts/load-harness/scenarios.mjs';
// @ts-ignore -- the harness is plain ESM JavaScript; see the header.
import * as serverMetricsModule from '../../scripts/load-harness/server-metrics.mjs';
// @ts-ignore -- the harness is plain ESM JavaScript; see the header.
import * as runModule from '../../scripts/load-harness/run.mjs';
// @ts-ignore -- the harness is plain ESM JavaScript; see the header.
import * as legacyModule from '../../scripts/load-harness/legacy.mjs';
// @ts-ignore -- the harness is plain ESM JavaScript; see the header.
import * as cliModule from '../../scripts/load-harness/cli.mjs';

export interface DurationSummary {
  count: number;
  min: number | null;
  p50: number | null;
  p95: number | null;
  max: number | null;
  mean: number | null;
}

export interface HandshakeProtocol {
  collisionAuthority: { version: number; checksum: string };
  snapshotSchemaVersion: number;
}

export interface StatsApi {
  percentile(values: number[], p: number): number | null;
  median(values: number[]): number | null;
  summarizeDurations(values: number[]): DurationSummary;
  summarizeCpu(values: number[]): DurationSummary;
  round(value: number | null | undefined): number | null;
  bytesPerSecond(bytes: number, seconds: number): number | null;
}

export interface ClassifiedFrame {
  type: string;
  parsed: Record<string, unknown> | null;
  tick: number | null;
  entityCount: number | null;
}

export interface SimulatedClientInstance {
  frames: Array<{ type: string; bytes: number; at: number; tick: number | null; entityCount?: number | null }>;
  summary(window: { start: number; end: number }): {
    frames: number;
    bytesReceived: number;
    stateFrames: number;
    stateBytes: number;
    lifetimeChannels: Array<{ type: string; frames: number; bytes: number }>;
    [key: string]: unknown;
  };
}

export interface ClientApi {
  classifyFrame(raw: unknown, isBinary: boolean, binaryReader?: unknown): ClassifiedFrame;
  byteLengthOf(raw: unknown): number;
  textOf(raw: unknown): string | null;
  toBytes(raw: unknown): Uint8Array | null;
  guestIdFor(index: number, runId: string): string;
  SimulatedClient: new (options: { url: string; index: number; runId: string; name?: string; inputHz?: number }) => SimulatedClientInstance;
}

export interface ProtocolApi {
  parseHandshake(text: string): HandshakeProtocol;
  compareHandshake(sent: unknown, received: unknown): { agreed: boolean; differences: string[] };
  computeChecksum(value: unknown): string;
  stableStringify(value: unknown): string;
  recomputeHandshakeLocally(options?: { repoRoot?: string }): Promise<{ protocol: HandshakeProtocol; provenance: string }>;
  readServerHandshake(options?: { repoRoot?: string }): Promise<{ protocol: HandshakeProtocol; provenance: string }>;
}

export interface LoadScenario {
  name: string;
  description: string;
  clients: number;
  seconds: number;
  map: string;
  mode: string;
  persistent: boolean;
  inputHz: number;
  requestedNpcCount: number | null;
}

export interface ScenariosApi {
  SCENARIOS: Record<string, LoadScenario>;
  resolveScenario(name: string | null | undefined): LoadScenario | null;
  listScenarioNames(): string[];
  applyOverrides(scenario: LoadScenario, overrides?: Record<string, unknown>): LoadScenario;
}

export interface PrometheusSample {
  labels: Record<string, string>;
  value: number;
}

export interface ServerMetricsApi {
  parsePrometheusText(text: string): Map<string, PrometheusSample[]>;
  parseLabels(text: string | undefined): Record<string, string>;
  findTickDurationMetrics(samples: Map<string, PrometheusSample[]>): {
    candidates: Array<{ name: string; samples: PrometheusSample[] }>;
    totalMetricNames: number;
    considered: string[];
  };
  readTickDuration(candidates: Array<{ name: string; samples: PrometheusSample[] }>): {
    p50: number | null;
    p95: number | null;
    max: number | null;
    shape: string;
    metricNames: string[];
    note: string;
  };
  quantileFromBuckets(buckets: Array<{ le: number; value: number }>, quantile: number): number | null;
}

export interface TickObservation {
  periods: number[];
  rateHz: number | null;
  framesUsed: number;
  source: string;
}

export interface RunApi {
  observeTickPeriod(frames: Array<{ at: number; tick: number | null; type: string }>, type?: string | null): TickObservation;
  observeTickStreams(frames: Array<{ at: number; tick: number | null; type: string }>): Array<TickObservation & { type: string }>;
  assessLoad(
    perClient: Array<{
      gameStarted: boolean;
      stateFrames: number;
      playerId: string | null;
      sessionPlayerId: string | null;
    }>,
    handshakeCheck: { agreed: boolean; differences: string[] } | null,
    headerChecks: Array<{ agreed: boolean; differences: string[] }>,
  ): {
    failures: string[];
    distinctAccounts: number;
    distinctSessionPlayers: number;
    startedClients: number;
    clientsWithState: number;
  };
}

export interface LegacyApi {
  mapLegacyArgs(args: string[]): { harnessArgs: string[]; error: string | null; inventoryOnly: boolean; scenario: string | null };
}

export interface CliApi {
  parseHarnessArgs(argv: string[]): { values: Record<string, unknown> | null; error: string | null };
  buildRunOptions(values: Record<string, unknown>): { options: Record<string, unknown> | null; error: string | null };
  scenarioInventory(): string;
}

function assertShape(moduleName: string, value: unknown, members: string[]): void {
  const record = (value ?? {}) as Record<string, unknown>;
  const missing = members.filter((member) => typeof record[member] !== 'function');
  if (missing.length > 0) {
    throw new Error(
      `the load harness module "${moduleName}" does not export ${missing.join(', ')}. `
      + 'The declarations in this file have drifted from the implementation, and a test '
      + 'that names a function the harness no longer has would pass without testing anything.',
    );
  }
}

assertShape('stats.mjs', statsModule, [
  'percentile',
  'median',
  'summarizeDurations',
  'summarizeCpu',
  'round',
  'bytesPerSecond',
]);
assertShape('client.mjs', clientModule, ['classifyFrame', 'byteLengthOf', 'textOf', 'toBytes', 'guestIdFor', 'SimulatedClient']);
assertShape('protocol.mjs', protocolModule, [
  'parseHandshake',
  'compareHandshake',
  'computeChecksum',
  'stableStringify',
  'recomputeHandshakeLocally',
  'readServerHandshake',
]);
assertShape('scenarios.mjs', scenariosModule, ['resolveScenario', 'listScenarioNames', 'applyOverrides']);
assertShape('server-metrics.mjs', serverMetricsModule, [
  'parsePrometheusText',
  'parseLabels',
  'findTickDurationMetrics',
  'readTickDuration',
  'quantileFromBuckets',
]);
assertShape('run.mjs', runModule, ['observeTickPeriod', 'observeTickStreams', 'assessLoad']);
assertShape('legacy.mjs', legacyModule, ['mapLegacyArgs']);
assertShape('cli.mjs', cliModule, ['parseHarnessArgs', 'buildRunOptions', 'scenarioInventory']);

export const stats = statsModule as unknown as StatsApi;
export const client = clientModule as unknown as ClientApi;
export const protocol = protocolModule as unknown as ProtocolApi;
export const scenarios = scenariosModule as unknown as ScenariosApi;
export const serverMetrics = serverMetricsModule as unknown as ServerMetricsApi;
export const run = runModule as unknown as RunApi;
export const legacy = legacyModule as unknown as LegacyApi;
export const cli = cliModule as unknown as CliApi;
