import { randomBytes } from 'node:crypto';
import mqtt, { type MqttClient } from 'mqtt';
import WebSocket, { type RawData } from 'ws';
import { JWT_SECRET, JWT_TTL_SECONDS, buildRequestAuthContext } from '../auth/request-auth';
import type { IdentitySnapshot } from '../auth/types';
import { CHUNK_TOPIC_CHANNELS } from '../../../packages/shared-contracts/src/world/chunk-topics';
import { MqttChunkPublisher } from './MqttChunkPublisher';

const CONTROL_TOPIC = '$CONTROL/dynamic-security/v1';
const CONTROL_RESPONSE_TOPIC = `${CONTROL_TOPIC}/response`;
const GAME_INPUT_TOPIC = 'game/in/+';
const GAME_DISCONNECT_TOPIC = 'game/disconnect/+';
const GAME_OUTPUT_TOPIC = 'game/out/';
const MAX_QUEUED_MESSAGES = 32;
const MAX_QUEUED_BYTES = 256 * 1024;
const CONTROL_TIMEOUT_MS = 5000;
/** Spatial topic pattern served to players, one wildcard level per axis. */
const CHUNK_WORLD_TOPIC_PATTERN = 'world/+/chunk/+/';


export interface MqttGameCredentials {
  url: string;
  username: string;
  password: string;
  clientId: string;
  inputTopic: string;
  outputTopic: string;
  disconnectTopic: string;
  expiresAt: number;
}

export interface MqttTopicPolicy {
  inputTopic: string;
  outputTopic: string;
  disconnectTopic: string;
  acls: Array<{
    acltype: 'publishClientSend' | 'subscribeLiteral' | 'publishClientReceive' | 'unsubscribe'
      | 'subscribePattern' | 'unsubscribePattern';
    topic: string;
    allow: true;
  }>;
}

interface MqttGatewayConfig {
  brokerUrl: string;
  publicUrl: string;
  username: string;
  password: string;
  internalWebSocketUrl: string;
  internalWebSocketOrigin: string;
  credentialTtlMs: number;
  /** Spatial chunk topics (MQTT_CHUNK_TOPICS=1): gateway publishes world/{map}/chunk/… and player roles receive the matching read-only ACLs. */
  worldTopicsEnabled: boolean;
}

interface GameChannel {
  username: string;
  roleName: string;
  gameApiJwt: string;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
  socket: WebSocket | null;
  queuedMessages: Buffer[];
  queuedBytes: number;
  receivedPacketIds: Map<number, number>;
}

function readConfig(env: NodeJS.ProcessEnv): MqttGatewayConfig | null {
  const brokerUrl = env.MQTT_SERVER_URL?.trim();
  const publicUrl = env.MQTT_PUBLIC_URL?.trim();
  const username = env.MQTT_ADMIN_USERNAME?.trim();
  const password = env.MQTT_ADMIN_PASSWORD;
  if (!brokerUrl && !publicUrl && !username && !password) return null;
  if (!brokerUrl || !publicUrl || !username || !password) {
    throw new Error('MQTT transport requires MQTT_SERVER_URL, MQTT_PUBLIC_URL, MQTT_ADMIN_USERNAME and MQTT_ADMIN_PASSWORD together.');
  }
  const parsedBrokerUrl = new URL(brokerUrl);
  const loopbackBroker = parsedBrokerUrl.protocol === 'mqtt:'
    && (parsedBrokerUrl.hostname === 'localhost'
      || parsedBrokerUrl.hostname === '127.0.0.1'
      || parsedBrokerUrl.hostname === '[::1]');
  if (parsedBrokerUrl.protocol !== 'mqtts:' && !loopbackBroker) {
    throw new Error('MQTT_SERVER_URL must use mqtts:// unless the broker is on loopback.');
  }
  if (!/^wss?:\/\//i.test(publicUrl)) {
    throw new Error('MQTT_PUBLIC_URL must use ws:// or wss://.');
  }
  if (env.NODE_ENV === 'production' && !/^wss:\/\//i.test(publicUrl)) {
    throw new Error('MQTT_PUBLIC_URL must use wss:// in production.');
  }
  const credentialTtlMs = Number(env.MQTT_CREDENTIAL_TTL_MS ?? 600_000);
  if (!Number.isInteger(credentialTtlMs) || credentialTtlMs < 60_000 || credentialTtlMs > 600_000) {
    throw new Error('MQTT_CREDENTIAL_TTL_MS must be an integer from 60000 through 600000.');
  }
  const chunkTopicsRaw = env.MQTT_CHUNK_TOPICS?.trim();
  if (chunkTopicsRaw !== undefined && chunkTopicsRaw !== '0' && chunkTopicsRaw !== '1') {
    throw new Error('MQTT_CHUNK_TOPICS must be "1" (spatial chunk topics on) or "0" (off).');
  }
  const port = Number(env.PORT ?? 8080);
  return {
    brokerUrl,
    publicUrl,
    username,
    password,
    internalWebSocketUrl: env.MQTT_INTERNAL_WEBSOCKET_URL?.trim() || `ws://127.0.0.1:${port}/`,
    internalWebSocketOrigin: env.MQTT_INTERNAL_WEBSOCKET_ORIGIN?.trim() || 'http://localhost:8080',
    credentialTtlMs,
    worldTopicsEnabled: chunkTopicsRaw === '1',
  };
}

function channelName(): string {
  return `game_${randomBytes(18).toString('hex')}`;
}

function roleName(username: string): string {
  return `role_${username}`;
}

export function createMqttTopicPolicy(
  username: string,
  options: { worldTopics?: boolean } = {},
): MqttTopicPolicy {
  if (!/^game_[a-f0-9]{36}$/.test(username)) {
    throw new Error('MQTT game channel names must be generated opaque identifiers.');
  }
  const inputTopic = `game/in/${username}`;
  const outputTopic = `${GAME_OUTPUT_TOPIC}${username}`;
  const disconnectTopic = `${GAME_DISCONNECT_TOPIC.slice(0, -1)}${username}`;
  const acls: MqttTopicPolicy['acls'] = [
    { acltype: 'publishClientSend', topic: inputTopic, allow: true },
    { acltype: 'publishClientSend', topic: disconnectTopic, allow: true },
    { acltype: 'subscribeLiteral', topic: outputTopic, allow: true },
    { acltype: 'publishClientReceive', topic: outputTopic, allow: true },
    { acltype: 'unsubscribe', topic: outputTopic, allow: true },
  ];
  if (options.worldTopics) {
    // Read-only spatial interest: a player may RECEIVE world chunks on any
    // map, but may never publish onto the world tree (clients are consumers
    // of authoritative world state, never producers). Same ACL triple as the
    // private output topic, with patterns instead of literals. One entry per
    // channel keeps the grant enumerable and lets an operator revoke a
    // single channel without touching the others.
    for (const channel of CHUNK_TOPIC_CHANNELS) {
      const pattern = `${CHUNK_WORLD_TOPIC_PATTERN}${channel}`;
      acls.push(
        { acltype: 'subscribePattern', topic: pattern, allow: true },
        { acltype: 'publishClientReceive', topic: pattern, allow: true },
        { acltype: 'unsubscribePattern', topic: pattern, allow: true },
      );
    }
  }
  return {
    inputTopic,
    outputTopic,
    disconnectTopic,
    acls,
  };
}

function asBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  throw new TypeError('Unsupported WebSocket frame type in the MQTT bridge.');
}

/**
 * Issues per-connection Mosquitto Dynamic Security credentials and bridges
 * their private topics to the existing, authoritative WebSocket game handler.
 */
export class MqttGameGateway {
  private readonly config: MqttGatewayConfig | null;
  private controlClient: MqttClient | null = null;
  private relayClient: MqttClient | null = null;
  private readonly channels = new Map<string, GameChannel>();
  private readonly pendingRevocations = new Map<string, string>();
  private readonly pendingControl = new Map<string, {
    resolve: (response: Record<string, unknown>) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();
  private started = false;
  private stopping = false;
  private chunkPublisher: MqttChunkPublisher | null = null;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.config = readConfig(env);
  }

  get enabled(): boolean {
    return this.config !== null;
  }

  get ready(): boolean {
    return this.started && this.controlClient?.connected === true && this.relayClient?.connected === true;
  }

  /** Publishes spatial chunk topics when MQTT_CHUNK_TOPICS=1; null while disabled or not started. */
  getChunkPublisher(): MqttChunkPublisher | null {
    return this.chunkPublisher;
  }

  async start(): Promise<void> {
    if (!this.config || this.started) return;
    const options = {
      protocolVersion: 5 as const,
      clean: true,
      reconnectPeriod: 1000,
      connectTimeout: 5000,
      username: this.config.username,
      password: this.config.password,
    };
    this.controlClient = mqtt.connect(this.config.brokerUrl, {
      ...options,
      clientId: `game-control-${randomBytes(8).toString('hex')}`,
    });
    this.relayClient = mqtt.connect(this.config.brokerUrl, {
      ...options,
      clientId: `game-relay-${randomBytes(8).toString('hex')}`,
    });

    for (const [name, client] of [['control', this.controlClient], ['relay', this.relayClient]] as const) {
      client.on('error', (error) => {
        console.error(`[MQTT] ${name} connection error:`, error.message);
      });
    }

    this.controlClient.on('message', (_topic, payload, packet) => {
      const correlationData = packet.properties?.correlationData;
      if (!correlationData) return;
      const key = correlationData.toString('hex');
      const pending = this.pendingControl.get(key);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pendingControl.delete(key);
      try {
        const response = JSON.parse(payload.toString()) as Record<string, unknown>;
        const responses = response.responses;
        if (!Array.isArray(responses) || responses.length === 0) {
          throw new Error('Mosquitto Dynamic Security returned an invalid control response.');
        }
        const failed = responses.find((entry) => (
          typeof entry === 'object'
          && entry !== null
          && typeof (entry as Record<string, unknown>).error === 'string'
        )) as Record<string, unknown> | undefined;
        if (failed) {
          throw new Error(`Mosquitto Dynamic Security command failed: ${String(failed.error)}`);
        }
        pending.resolve(response);
      } catch (error) {
        pending.reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    this.controlClient.on('connect', () => {
      void this.flushPendingRevocations();
    });

    this.relayClient.on('message', (topic, payload, packet) => {
      const segments = topic.split('/');
      const username = segments[segments.length - 1];
      const channel = this.channels.get(username);
      if (!channel) return;
      if (topic.startsWith('game/disconnect/')) {
        this.closeBridge(channel);
        return;
      }
      if (topic !== `game/in/${username}`) return;
      this.forwardToGame(channel, payload, packet.messageId, packet.dup);
    });

    await Promise.all([
      this.waitUntilConnected(this.controlClient, 'control'),
      this.waitUntilConnected(this.relayClient, 'relay'),
    ]);
    await this.controlClient.subscribeAsync(CONTROL_RESPONSE_TOPIC, { qos: 1 });
    await this.relayClient.subscribeAsync([GAME_INPUT_TOPIC, GAME_DISCONNECT_TOPIC], { qos: 1 });
    if (this.config.worldTopicsEnabled && this.relayClient) {
      const relay = this.relayClient;
      // The admin relay client is unfiltered by broker ACLs, so chunk topics
      // go out on the same connection that bridges the per-player streams.
      // No callback: a broker-side delivery failure surfaces as a 'error'
      // event (logged above) rather than a dropped caller. The boolean the
      // seam returns is strictly "was handed to the connected transport".
      this.chunkPublisher = new MqttChunkPublisher({
        publish: (topic, payload, qos) => {
          if (!relay.connected) return false;
          relay.publish(topic, payload, { qos });
          return true;
        },
      });
    }
    this.started = true;
  }

  async issueCredentials(identity: IdentitySnapshot): Promise<MqttGameCredentials> {
    const config = this.config;
    if (!config || !this.ready || !this.controlClient) {
      throw new Error('Authenticated MQTT transport is unavailable.');
    }
    const username = channelName();
    const role = roleName(username);
    const password = randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + Math.min(config.credentialTtlMs, JWT_TTL_SECONDS * 1000);
    const policy = createMqttTopicPolicy(username, { worldTopics: config.worldTopicsEnabled });

    await this.control({
      commands: [{
        command: 'createRole',
        rolename: role,
        acls: policy.acls,
      }],
    });

    try {
      await this.control({
        commands: [{
          command: 'createClient',
          username,
          password,
          roles: [{ rolename: role, priority: 1 }],
        }],
      });
    } catch (error) {
      await this.deleteRole(role);
      throw error;
    }

    const context = buildRequestAuthContext(identity);
    const channel: GameChannel = {
      username,
      roleName: role,
      gameApiJwt: context.gameApiJwt,
      expiresAt,
      timer: setTimeout(() => {
        void this.revoke(username).catch((error: unknown) => {
          console.error('[MQTT] Could not revoke expired game credentials:', error);
        });
      }, expiresAt - Date.now()),
      socket: null,
      queuedMessages: [],
      queuedBytes: 0,
      receivedPacketIds: new Map<number, number>(),
    };
    this.channels.set(username, channel);
    return {
      url: config.publicUrl,
      username,
      password,
      clientId: username,
      inputTopic: policy.inputTopic,
      outputTopic: policy.outputTopic,
      disconnectTopic: policy.disconnectTopic,
      expiresAt,
    };
  }

  async stop(): Promise<void> {
    this.stopping = true;
    let cleanupFailure: Error | null = null;
    for (const username of [...this.channels.keys()]) {
      try {
        await this.revoke(username);
      } catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error));
        cleanupFailure ??= failure;
        console.error('[MQTT] Could not revoke a game credential during shutdown:', failure);
      }
    }
    for (const pending of this.pendingControl.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('MQTT gateway stopped before the control response arrived.'));
    }
    this.pendingControl.clear();
    this.controlClient?.end(true);
    this.relayClient?.end(true);
    this.controlClient = null;
    this.relayClient = null;
    this.started = false;
    if (cleanupFailure) throw cleanupFailure;
  }

  private waitUntilConnected(client: MqttClient, name: string): Promise<void> {
    if (client.connected) return Promise.resolve();
    return new Promise((resolve) => {
      client.once('connect', () => {
        console.info(`[MQTT] ${name} client connected.`);
        resolve();
      });
    });
  }

  private control(command: Record<string, unknown>): Promise<Record<string, unknown>> {
    const client = this.controlClient;
    if (!client?.connected) return Promise.reject(new Error('MQTT control connection is not ready.'));
    const correlationData = randomBytes(16);
    const key = correlationData.toString('hex');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingControl.delete(key);
        reject(new Error('Timed out waiting for Mosquitto Dynamic Security.'));
      }, CONTROL_TIMEOUT_MS);
      this.pendingControl.set(key, { resolve, reject, timer });
      client.publish(
        CONTROL_TOPIC,
        JSON.stringify(command),
        {
          qos: 1,
          properties: {
            responseTopic: CONTROL_RESPONSE_TOPIC,
            correlationData,
          },
        },
        (error) => {
          if (!error) return;
          clearTimeout(timer);
          this.pendingControl.delete(key);
          reject(error);
        },
      );
    });
  }

  private async deleteRole(role: string): Promise<void> {
    await this.control({ commands: [{ command: 'deleteRole', rolename: role }] });
  }

  private async revoke(username: string): Promise<void> {
    const channel = this.channels.get(username);
    const role = channel?.roleName ?? this.pendingRevocations.get(username);
    if (!role) return;
    if (channel) {
      clearTimeout(channel.timer);
      this.closeBridge(channel);
    }
    if (!this.controlClient?.connected) {
      this.pendingRevocations.set(username, role);
      throw new Error(`Cannot revoke MQTT credentials for ${username}: broker control connection is offline.`);
    }
    try {
      await this.control({ commands: [{ command: 'deleteClient', username }] });
      await this.deleteRole(role);
    } catch (error) {
      this.pendingRevocations.set(username, role);
      throw error;
    }
    this.pendingRevocations.delete(username);
    this.channels.delete(username);
  }

  private async flushPendingRevocations(): Promise<void> {
    for (const username of this.pendingRevocations.keys()) {
      try {
        await this.revoke(username);
      } catch (error) {
        console.error('[MQTT] Could not finish a queued credential revocation:', error);
      }
    }
  }

  private forwardToGame(channel: GameChannel, payload: Buffer, packetId?: number, duplicate = false): void {
    if (channel.expiresAt <= Date.now()) {
      void this.revoke(channel.username).catch((error: unknown) => {
        console.error('[MQTT] Could not revoke expired game credentials:', error);
      });
      return;
    }
    const now = Date.now();
    for (const [id, receivedAt] of channel.receivedPacketIds) {
      if (now - receivedAt > 60_000) channel.receivedPacketIds.delete(id);
    }
    if (packetId !== undefined) {
      const previous = channel.receivedPacketIds.get(packetId);
      if (duplicate && previous !== undefined) return;
      channel.receivedPacketIds.set(packetId, now);
    }
    let socket = channel.socket;
    if (!socket) {
      socket = this.openBridge(channel);
      channel.socket = socket;
    }
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(payload);
      return;
    }
    if (channel.queuedMessages.length >= MAX_QUEUED_MESSAGES
      || channel.queuedBytes + payload.length > MAX_QUEUED_BYTES) {
      console.warn('[MQTT] Dropping an over-budget startup queue and closing the game bridge.', {
        username: channel.username,
        queuedMessages: channel.queuedMessages.length,
        queuedBytes: channel.queuedBytes,
        incomingBytes: payload.length,
      });
      this.closeBridge(channel);
      channel.socket = null;
      channel.queuedMessages = [];
      channel.queuedBytes = 0;
      return;
    }
    channel.queuedMessages.push(Buffer.from(payload));
    channel.queuedBytes += payload.length;
  }

  private openBridge(channel: GameChannel): WebSocket {
    const config = this.config;
    if (!config) throw new Error('Cannot open a game bridge without MQTT configuration.');
    const url = new URL(config.internalWebSocketUrl);
    url.searchParams.set('token', channel.gameApiJwt);
    const socket = new WebSocket(url.toString(), { origin: config.internalWebSocketOrigin });
    socket.on('open', () => {
      for (const payload of channel.queuedMessages) socket.send(payload);
      channel.queuedMessages = [];
      channel.queuedBytes = 0;
    });
    socket.on('message', (data, isBinary) => {
      if (channel.expiresAt <= Date.now() || !this.relayClient?.connected) return;
      this.relayClient.publish(
        `${GAME_OUTPUT_TOPIC}${channel.username}`,
        Buffer.concat([Buffer.from([isBinary ? 1 : 0]), asBuffer(data)]),
        { qos: isBinary ? 0 : 1, retain: false },
        (error) => {
          if (error) console.error('[MQTT] Could not relay a game message:', error.message);
        },
      );
    });
    socket.on('close', (code, reason) => {
      if (channel.socket !== socket) return;
      channel.socket = null;
      channel.queuedMessages = [];
      channel.queuedBytes = 0;
      if (this.relayClient?.connected) {
        const reasonBytes = Buffer.from(reason.toString(), 'utf8').subarray(0, 120);
        const closeFrame = Buffer.allocUnsafe(3 + reasonBytes.length);
        closeFrame[0] = 2;
        closeFrame.writeUInt16BE(code, 1);
        reasonBytes.copy(closeFrame, 3);
        this.relayClient.publish(
          `${GAME_OUTPUT_TOPIC}${channel.username}`,
          closeFrame,
          { qos: 1, retain: false },
          (error) => {
            if (error) console.error('[MQTT] Could not relay a game close frame:', error.message);
          },
        );
      }
      if (!this.stopping && code !== 1000 && code !== 1001) {
        console.warn('[MQTT] Game bridge closed unexpectedly', {
          username: channel.username,
          code,
          reason: reason.toString(),
        });
      }
    });
    socket.on('error', (error) => {
      console.error('[MQTT] Game bridge error:', error.message);
    });
    return socket;
  }

  private closeBridge(channel: GameChannel): void {
    const socket = channel.socket;
    if (!socket) return;
    channel.socket = null;
    channel.queuedMessages = [];
    channel.queuedBytes = 0;
    if (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN) {
      socket.close(1000, 'MQTT client disconnected');
    }
  }
}
