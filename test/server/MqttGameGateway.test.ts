import { describe, expect, it } from 'vitest';
import { createMqttTopicPolicy, MqttGameGateway } from '../../server/src/mqtt/MqttGameGateway';

describe('MqttGameGateway configuration and topic isolation', () => {
  it('keeps MQTT optional and refuses credentials when it is not configured', async () => {
    const gateway = new MqttGameGateway({});

    expect(gateway.enabled).toBe(false);
    await expect(gateway.start()).resolves.toBeUndefined();
    await expect(gateway.issueCredentials({
      userId: 'guest_test',
      isGuest: true,
      permissions: ['play'],
      provider: 'guest',
      sessionId: null,
    })).rejects.toThrow('Authenticated MQTT transport is unavailable.');
  });

  it('rejects partial broker configuration instead of silently disabling authentication', () => {
    expect(() => new MqttGameGateway({
      MQTT_SERVER_URL: 'mqtt://127.0.0.1:1883',
    })).toThrow('requires MQTT_SERVER_URL, MQTT_PUBLIC_URL');
  });

  it('requires TLS for non-loopback broker credentials and public production transport', () => {
    expect(() => new MqttGameGateway({
      NODE_ENV: 'production',
      MQTT_SERVER_URL: 'mqtt://broker.example:1883',
      MQTT_PUBLIC_URL: 'wss://game.example/mqtt',
      MQTT_ADMIN_USERNAME: 'service',
      MQTT_ADMIN_PASSWORD: 'secret',
    })).toThrow('must use mqtts:// unless the broker is on loopback');

    expect(() => new MqttGameGateway({
      NODE_ENV: 'production',
      MQTT_SERVER_URL: 'mqtt://127.0.0.1:1883',
      MQTT_PUBLIC_URL: 'ws://game.example/mqtt',
      MQTT_ADMIN_USERNAME: 'service',
      MQTT_ADMIN_PASSWORD: 'secret',
    })).toThrow('must use wss:// in production');
  });

  it('grants each credential only its own input, output, and disconnect topics', () => {
    const username = `game_${'a'.repeat(36)}`;
    const policy = createMqttTopicPolicy(username);

    expect(policy.inputTopic).toBe(`game/in/${username}`);
    expect(policy.outputTopic).toBe(`game/out/${username}`);
    expect(policy.disconnectTopic).toBe(`game/disconnect/${username}`);
    expect(policy.acls).toEqual([
      { acltype: 'publishClientSend', topic: policy.inputTopic, allow: true },
      { acltype: 'publishClientSend', topic: policy.disconnectTopic, allow: true },
      { acltype: 'subscribeLiteral', topic: policy.outputTopic, allow: true },
      { acltype: 'publishClientReceive', topic: policy.outputTopic, allow: true },
      { acltype: 'unsubscribe', topic: policy.outputTopic, allow: true },
    ]);
    expect(policy.acls.some(({ topic }) => topic.includes('+') || topic.includes('#'))).toBe(false);
    expect(() => createMqttTopicPolicy('guest-control')).toThrow('opaque identifiers');
  });
});
