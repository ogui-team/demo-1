import { describe, expect, it } from 'vitest';
import { BalanceRuntime } from '../../server/src/gameplay/BalanceRuntime';
import { DEFAULT_BALANCE_OVERRIDES } from '../../server/src/gameplay/BalanceAndLedger';

function makeFs(initial: Record<string, string>) {
  const files = new Map<string, string>(Object.entries(initial));
  return {
    files,
    readFile: (p: string) => files.get(p) ?? (() => { throw new Error('ENOENT'); })(),
    writeFile: (p: string, data: string) => { files.set(p, data); },
  };
}

describe('BalanceRuntime (E16)', () => {
  it('loads valid overrides from disk and applies a new set', async () => {
    const fs = makeFs({ '/data/balance-overrides.json': JSON.stringify({ dropRateScale: 1.5, goldRateScale: 1, xpRateScale: 1, bossHpScale: 1, vendorTaxRate: 0.05, ahFeeRate: 0.08 }) });
    const rt = new BalanceRuntime(fs, '/data/balance-overrides.json');
    expect((await rt.reload()).ok).toBe(true);
    expect(rt.current.dropRateScale).toBe(1.5);

    const applied = await rt.apply({ ...DEFAULT_BALANCE_OVERRIDES, goldRateScale: 2 });
    expect(applied.ok).toBe(true);
    expect(rt.current.goldRateScale).toBe(2);
    // persisted
    expect(JSON.parse(fs.files.get('/data/balance-overrides.json')!).goldRateScale).toBe(2);
  });

  it('rejects negative/invalid apply and keeps the previous good set', async () => {
    const fs = makeFs({});
    const rt = new BalanceRuntime(fs, '/data/balance-overrides.json');
    await rt.reload(); // missing => defaults
    expect(rt.current.goldRateScale).toBe(1);
    const bad = await rt.apply({ ...DEFAULT_BALANCE_OVERRIDES, goldRateScale: -1 });
    expect(bad.ok).toBe(false);
    expect(rt.current.goldRateScale).toBe(1); // unchanged
  });

  it('keeps the previous good overrides when the file becomes invalid on reload', async () => {
    const fs = makeFs({ '/data/balance-overrides.json': JSON.stringify({ ...DEFAULT_BALANCE_OVERRIDES, ahFeeRate: 0.2 }) });
    const rt = new BalanceRuntime(fs, '/data/balance-overrides.json');
    await rt.reload();
    expect(rt.current.ahFeeRate).toBe(0.2);
    // corrupt the file
    fs.files.set('/data/balance-overrides.json', '{ not json');
    const reloaded = await rt.reload();
    expect(reloaded.ok).toBe(false);
    expect(rt.current.ahFeeRate).toBe(0.2); // last good set retained
  });
});
