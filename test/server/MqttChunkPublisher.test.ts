import { describe, expect, it } from 'vitest';
import { buildChunkTopic } from '../../packages/shared-contracts/src/world/chunk-topics';
import {
  createMqttTopicPolicy,
  MqttGameGateway,
} from '../../server/src/mqtt/MqttGameGateway';
import { MqttChunkPublisher, type ChunkPublishSeam } from '../../server/src/mqtt/MqttChunkPublisher';

interface SeamCall {
  topic: string;
  payload: Buffer;
  qos: 0 | 1;
}

function makeSeam(ready: boolean): { seam: ChunkPublishSeam; calls: SeamCall[] } {
  const calls: SeamCall[] = [];
  return {
    calls,
    seam: {
      publish(topic: string, payload: Buffer, qos: 0 | 1): boolean {
        if (!ready) return false;
        calls.push({ topic, payload, qos });
        return true;
      },
    },
  };
}

describe('MqttChunkPublisher', () => {
  it('publishes onto exactly the topic the shared contract builds, with a text payload as UTF-8', () => {
    const { seam, calls } = makeSeam(true);
    const publisher = new MqttChunkPublisher(seam);

    const accepted = publisher.publishChunk('aurelia_frontier', 3, -2, 'snapshot', '{"tick":7}');

    expect(accepted).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].topic).toBe(buildChunkTopic('aurelia_frontier', 3, -2, 'snapshot'));
    expect(calls[0].topic).toBe('world/aurelia_frontier/chunk/3_-2/snapshot');
    expect(calls[0].payload.toString('utf8')).toBe('{"tick":7}');
    expect(calls[0].qos).toBe(0);
  });

  it('forwards an explicit qos and passes Buffer payloads through untouched', () => {
    const { seam, calls } = makeSeam(true);
    const publisher = new MqttChunkPublisher(seam);
    const body = Buffer.from([0x00, 0x01, 0xff]);

    publisher.publishChunk('whitebox', 0, 0, 'events', body, { qos: 1 });

    expect(calls[0].qos).toBe(1);
    expect(calls[0].payload).toBe(body);
  });

  it('drops (does not queue) when the transport is offline and counts the drop', () => {
    const { seam, calls } = makeSeam(false);
    const publisher = new MqttChunkPublisher(seam);

    expect(publisher.publishChunk('aurelia_frontier', 1, 1, 'snapshot', 'x')).toBe(false);
    expect(publisher.publishChunk('aurelia_frontier', 1, 1, 'snapshot', 'y')).toBe(false);

    expect(calls).toHaveLength(0);
    expect(publisher.stats).toEqual({ published: 0, dropped: 2 });
  });

  it('counts publishes separately from drops', () => {
    const publisher = new MqttChunkPublisher(makeSeam(true).seam);
    const offline = new MqttChunkPublisher(makeSeam(false).seam);

    publisher.publishChunk('m', 0, 0, 'chat', 'a');
    publisher.publishChunk('m', 0, 0, 'chat', 'b', { qos: 1 });
    offline.publishChunk('m', 0, 0, 'chat', 'c');

    expect(publisher.stats).toEqual({ published: 2, dropped: 0 });
    expect(offline.stats).toEqual({ published: 0, dropped: 1 });
  });

  it('treats malformed wire input as a caller bug, not a transport condition', () => {
    const { seam, calls } = makeSeam(true);
    const publisher = new MqttChunkPublisher(seam);

    expect(() => publisher.publishChunk('Bad Map', 0, 0, 'snapshot', 'x')).toThrow('map segment');
    expect(() => publisher.publishChunk('m', 0.5, 0, 'snapshot', 'x')).toThrow('integers');
    expect(() => publisher.publishChunk('m', 0, 0, 'private' as 'chat', 'x')).toThrow('channel');

    expect(calls).toHaveLength(0);
    expect(publisher.stats).toEqual({ published: 0, dropped: 0 });
  });
});

describe('createMqttTopicPolicy worldTopics option', () => {
  const username = `game_${'a'.repeat(36)}`;

  it('stays byte-identical to the legacy policy when worldTopics is not requested', () => {
    const legacy = createMqttTopicPolicy(username);
    const explicitOff = createMqttTopicPolicy(username, { worldTopics: false });

    expect(explicitOff.acls).toEqual(legacy.acls);
    expect(legacy.acls).toHaveLength(5);
    // The private topics must remain literal and free of wildcards.
    expect(legacy.acls.some(({ topic }) => topic.includes('+') || topic.includes('#'))).toBe(false);
  });

  it('adds one read-only pattern triple per chunk channel and never a publish grant on the world tree', () => {
    const policy = createMqttTopicPolicy(username, { worldTopics: true });

    const worldAcls = policy.acls.filter(({ topic }) => topic.startsWith('world/'));
    expect(worldAcls).toHaveLength(9); // 3 channels × (subscribePattern + publishClientReceive + unsubscribePattern)

    for (const channel of ['snapshot', 'events', 'chat'] as const) {
      const pattern = `world/+/chunk/+/${channel}`;
      expect(worldAcls.filter((entry) => entry.topic === pattern)).toEqual([
        { acltype: 'subscribePattern', topic: pattern, allow: true },
        { acltype: 'publishClientReceive', topic: pattern, allow: true },
        { acltype: 'unsubscribePattern', topic: pattern, allow: true },
      ]);
    }

    // Clients are consumers of authoritative world state, never producers:
    // no acltype on a world topic may let a player publish.
    expect(worldAcls.filter((entry) => entry.acltype === 'publishClientSend')).toHaveLength(0);
    // The private per-player topics are untouched.
    expect(policy.acls.filter(({ topic }) => topic.startsWith('game/'))).toHaveLength(5);
  });
});

describe('MQTT_CHUNK_TOPICS configuration gate', () => {
  const fullConfig = {
    MQTT_SERVER_URL: 'mqtt://127.0.0.1:1883',
    MQTT_PUBLIC_URL: 'ws://127.0.0.1:8080/mqtt',
    MQTT_ADMIN_USERNAME: 'service',
    MQTT_ADMIN_PASSWORD: 'secret',
  } as const;

  it('accepts only the exact values "1" and "0" and treats absence as off', () => {
    expect(new MqttGameGateway(fullConfig).enabled).toBe(true);
    expect(new MqttGameGateway({ ...fullConfig, MQTT_CHUNK_TOPICS: '1' }).enabled).toBe(true);
    expect(new MqttGameGateway({ ...fullConfig, MQTT_CHUNK_TOPICS: '0' }).enabled).toBe(true);

    // A typo must be a loud configuration error, not a silently disabled feature.
    expect(() => new MqttGameGateway({ ...fullConfig, MQTT_CHUNK_TOPICS: 'true' })).toThrow('MQTT_CHUNK_TOPICS');
    expect(() => new MqttGameGateway({ ...fullConfig, MQTT_CHUNK_TOPICS: 'on' })).toThrow('MQTT_CHUNK_TOPICS');
  });
});
