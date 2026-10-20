/**
 * What is allowed to leave the client.
 *
 * The service records `playerId`, `entityId`, `groupId`, `itemId` and a
 * `position` — they are the identifiers the gameplay code has to hand around.
 * None of them may cross the network boundary, so the policy is the place
 * that decides, and these cases pin it.
 *
 * The redaction also REPORTS what it dropped. A filter that silently
 * discards an unknown key is the black-hole classifier (AGENT_DOCTRINE §1):
 * the caller cannot tell "nothing to send" from "everything was thrown
 * away".
 */

import { describe, expect, it } from 'vitest';

import { loadAnalyticsModules } from './analyticsTestHarness';

describe('AnalyticsOutboundPolicy — what leaves the client', () => {
  it('builds nothing at all while the consent is denied', async () => {
    const { policy } = await loadAnalyticsModules();

    const batch = policy.buildAnalyticsOutboundBatch(
      'denied',
      'sess_1',
      [{ name: 'enemy_spawned', timestamp: 1, wallTime: 2, data: { type: 'stalker' } }],
      3,
    );

    expect(batch).toBeNull();
  });

  it('keeps the gameplay aggregate and drops every identifier', async () => {
    const { policy } = await loadAnalyticsModules();

    const batch = policy.buildAnalyticsOutboundBatch(
      'granted',
      'sess_1',
      [
        {
          name: 'item_used',
          timestamp: 10,
          wallTime: 20,
          data: { playerId: 'usr_abc123', itemId: 'wrench_7', type: 'tool' },
          playerId: 'usr_abc123',
        },
        {
          name: 'enemy_alerted',
          timestamp: 11,
          wallTime: 21,
          data: { entityId: 'mob_42', groupId: 'pack_3', by: 'sound' },
        },
      ],
      30,
    );

    expect(batch).not.toBeNull();
    const payload = batch!.payload;

    expect(payload.schemaVersion).toBe(policy.ANALYTICS_OUTBOUND_SCHEMA_VERSION);
    expect(payload.sessionId).toBe('sess_1');
    expect(payload.events).toHaveLength(2);

    expect(payload.events[0].data).toEqual({ type: 'tool' });
    expect(payload.events[1].data).toEqual({ by: 'sound' });

    // The event's own player id is not part of the outbound shape at all.
    expect((payload.events[0] as unknown as { playerId?: string }).playerId).toBeUndefined();

    // And nothing that identifies anybody is anywhere in the serialised body.
    const serialised = JSON.stringify(payload);
    expect(serialised).not.toContain('usr_abc123');
    expect(serialised).not.toContain('wrench_7');
    expect(serialised).not.toContain('mob_42');
    expect(serialised).not.toContain('pack_3');
  });

  it('reports what it dropped, so an unknown key is visible instead of silent', async () => {
    const { policy } = await loadAnalyticsModules();

    const batch = policy.buildAnalyticsOutboundBatch(
      'granted',
      'sess_1',
      [
        { name: 'a', timestamp: 1, wallTime: 1, data: { entityId: 'mob_1' } },
        { name: 'b', timestamp: 2, wallTime: 2, data: { entityId: 'mob_2' } },
      ],
      3,
    );

    expect(batch).not.toBeNull();
    expect(batch!.redaction.droppedKeys.entityId).toBe(2);
    expect(batch!.redaction.droppedValues).toBe(2);
  });

  it('redacts a nested bag, not just the top level', async () => {
    const { policy } = await loadAnalyticsModules();

    const batch = policy.buildAnalyticsOutboundBatch(
      'granted',
      'sess_1',
      [
        {
          name: 'nested',
          timestamp: 1,
          wallTime: 1,
          data: { meta: { playerId: 'usr_x', weapon: 'pistol' }, list: [{ entityId: 'mob_9' }] },
        },
      ],
      2,
    );

    expect(batch).not.toBeNull();
    const data = batch!.payload.events[0].data as Record<string, unknown>;
    expect((data.meta as Record<string, unknown>).weapon).toBe('pistol');
    expect((data.meta as Record<string, unknown>).playerId).toBeUndefined();
    expect(JSON.stringify(batch!.payload)).not.toContain('usr_x');
    expect(JSON.stringify(batch!.payload)).not.toContain('mob_9');
  });

  it('drops a value that cannot be serialised instead of sending a placeholder', async () => {
    const { policy } = await loadAnalyticsModules();

    const batch = policy.buildAnalyticsOutboundBatch(
      'granted',
      'sess_1',
      [
        {
          name: 'weird',
          timestamp: 1,
          wallTime: 1,
          data: { fn: (() => undefined) as unknown, num: Number.NaN, ok: 'fine' },
        },
      ],
      2,
    );

    expect(batch).not.toBeNull();
    expect(batch!.payload.events[0].data).toEqual({ ok: 'fine' });
    expect(batch!.redaction.droppedValues).toBe(2);
  });

  it('does not mistake an ordinary word that ends in "id" for an identifier', async () => {
    const { policy } = await loadAnalyticsModules();

    expect(policy.isDeniedAnalyticsDataKey('playerId')).toBe(true);
    expect(policy.isDeniedAnalyticsDataKey('entityId')).toBe(true);
    expect(policy.isDeniedAnalyticsDataKey('valid')).toBe(false);
    expect(policy.isDeniedAnalyticsDataKey('grid')).toBe(false);
    expect(policy.isDeniedAnalyticsDataKey('type')).toBe(false);
    expect(policy.isDeniedAnalyticsDataKey('ammoLeft')).toBe(false);
  });
});
