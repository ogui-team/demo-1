import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';

export interface SpawnDiagnosticContext {
  spawnDiagnosticLogTimes: Map<string, number>;
}

export function shouldEmitSpawnDiagnostic(
  context: SpawnDiagnosticContext,
  level: 'info' | 'warn',
  message: string,
  details: Record<string, unknown>,
): boolean {
  const detailTokens = [
    typeof details.source === 'string' ? details.source : '',
    typeof details.playerId === 'string' ? details.playerId : '',
    typeof details.entityId === 'string' ? details.entityId : '',
    typeof details.reason === 'string' ? details.reason : '',
  ];
  const key = `${level}:${message}:${detailTokens.join(':')}`;
  const now = Engine.time.now();
  const throttleMs = message === 'PLAYER SPAWN REQUEST' || message === 'LOCAL PLAYER VISUAL STATE'
    ? 1500
    : 400;
  const lastLoggedAt = context.spawnDiagnosticLogTimes.get(key) ?? 0;
  if (now - lastLoggedAt < throttleMs) {
    return false;
  }

  context.spawnDiagnosticLogTimes.set(key, now);
  if (context.spawnDiagnosticLogTimes.size > 256) {
    const cutoff = now - Math.max(throttleMs * 8, 8000);
    for (const [entryKey, entryTime] of context.spawnDiagnosticLogTimes.entries()) {
      if (entryTime < cutoff) {
        context.spawnDiagnosticLogTimes.delete(entryKey);
      }
    }
  }

  return true;
}

export function logSpawnDiagnostic(
  context: SpawnDiagnosticContext,
  message: string,
  details: Record<string, unknown> = {},
): void {
  if (!shouldEmitSpawnDiagnostic(context, 'info', message, details)) {
    return;
  }
  console.log(`[SpawnDiagnostics] ${message}`, details);
}

export function warnSpawnDiagnostic(
  context: SpawnDiagnosticContext,
  message: string,
  details: Record<string, unknown> = {},
): void {
  if (!shouldEmitSpawnDiagnostic(context, 'warn', message, details)) {
    return;
  }
  console.warn(`[SpawnDiagnostics] ${message}`, details);
}
