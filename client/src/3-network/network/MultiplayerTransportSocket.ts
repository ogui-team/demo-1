import type { MqttClient } from 'mqtt';

export interface MultiplayerTransportSocket {
  readonly readyState: number;
  binaryType: BinaryType;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  send(data: string): void;
  close(): void;
}

export interface MqttTransportCredential {
  url: string;
  username: string;
  password: string;
  clientId: string;
  inputTopic: string;
  outputTopic: string;
  disconnectTopic: string;
}

export class WebSocketTransportSocket implements MultiplayerTransportSocket {
  private readonly socket: WebSocket;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(url: string) {
    this.socket = new WebSocket(url);
    this.socket.onopen = (event) => this.onopen?.(event);
    this.socket.onmessage = (event) => this.onmessage?.(event);
    this.socket.onclose = (event) => this.onclose?.(event);
    this.socket.onerror = (event) => this.onerror?.(event);
  }

  get readyState(): number {
    return this.socket.readyState;
  }

  get binaryType(): BinaryType {
    return this.socket.binaryType;
  }

  set binaryType(value: BinaryType) {
    this.socket.binaryType = value;
  }

  send(data: string): void {
    this.socket.send(data);
  }

  close(): void {
    this.socket.close();
  }
}

export class MqttTransportSocket implements MultiplayerTransportSocket {
  private readonly client: MqttClient;
  private readonly inputTopic: string;
  private readonly disconnectTopic: string;
  private readonly receivedPacketIds = new Map<number, number>();
  private state: number = WebSocket.CONNECTING;
  private disconnectSent = false;
  private closeCode = 1006;
  binaryType: BinaryType = 'arraybuffer';
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  private constructor(credential: MqttTransportCredential, client: MqttClient) {
    this.inputTopic = credential.inputTopic;
    this.disconnectTopic = credential.disconnectTopic;
    this.client = client;

    this.client.on('connect', () => {
      this.client.subscribe(credential.outputTopic, { qos: 1 }, (error) => {
        if (error) {
          this.fail(error);
          return;
        }
        if (this.state !== WebSocket.CONNECTING) return;
        this.state = WebSocket.OPEN;
        this.onopen?.(new Event('open'));
      });
    });
    this.client.on('message', (topic, payload, packet) => {
      if (topic !== credential.outputTopic || this.state !== WebSocket.OPEN || payload.length === 0) return;
      const now = Date.now();
      for (const [id, receivedAt] of this.receivedPacketIds) {
        if (now - receivedAt > 60_000) this.receivedPacketIds.delete(id);
      }
      if (packet.messageId !== undefined) {
        const previous = this.receivedPacketIds.get(packet.messageId);
        if (packet.dup && previous !== undefined) return;
        this.receivedPacketIds.set(packet.messageId, now);
      }
      if (payload[0] === 2) {
        this.state = WebSocket.CLOSING;
        this.closeCode = payload.length >= 3 ? payload.readUInt16BE(1) : 1006;
        this.client.end(true);
        return;
      }
      if (payload[0] !== 0 && payload[0] !== 1) return;
      const body = payload.subarray(1);
      if (payload[0] === 1) {
        const copy = new Uint8Array(body.byteLength);
        copy.set(body);
        this.onmessage?.(new MessageEvent('message', { data: copy.buffer }));
        return;
      }
      this.onmessage?.(new MessageEvent('message', { data: new TextDecoder().decode(body) }));
    });
    this.client.on('error', (error) => this.fail(error));
    this.client.on('close', () => this.finishClose());
  }

  static async create(credential: MqttTransportCredential): Promise<MqttTransportSocket> {
    const mqtt = await import('mqtt');
    const client = mqtt.connect(credential.url, {
      protocolVersion: 5,
      clean: true,
      connectTimeout: 5000,
      reconnectPeriod: 0,
      clientId: credential.clientId,
      username: credential.username,
      password: credential.password,
      will: {
        topic: credential.disconnectTopic,
        payload: '',
        qos: 1,
        retain: false,
      },
    });
    return new MqttTransportSocket(credential, client);
  }

  get readyState(): number {
    return this.state;
  }

  send(data: string): void {
    if (this.state !== WebSocket.OPEN) throw new Error('Cannot send through a closed MQTT transport.');
    this.client.publish(this.inputTopic, data, { qos: 1 }, (error) => {
      if (error) this.fail(error);
    });
  }

  close(): void {
    if (this.state === WebSocket.CLOSED || this.state === WebSocket.CLOSING) return;
    this.state = WebSocket.CLOSING;
    this.closeCode = 1000;
    if (!this.disconnectTopic || this.disconnectSent || !this.client.connected) {
      this.client.end(true);
      return;
    }
    this.disconnectSent = true;
    this.client.publish(this.disconnectTopic, '', { qos: 1 }, () => {
      this.client.end(true);
    });
  }

  private fail(_error: Error): void {
    if (this.state === WebSocket.CLOSED || this.state === WebSocket.CLOSING) return;
    this.state = WebSocket.CLOSING;
    this.closeCode = 1006;
    this.onerror?.(new Event('error'));
    this.client.end(true);
  }

  private finishClose(): void {
    if (this.state === WebSocket.CLOSED) return;
    this.state = WebSocket.CLOSED;
    this.onclose?.(new CloseEvent('close', {
      code: this.closeCode,
      reason: 'mqtt_connection_closed',
      wasClean: this.closeCode === 1000,
    }));
  }
}
